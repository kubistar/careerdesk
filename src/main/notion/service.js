// 노션 연동 서비스(main 전용): 토큰 보관, DB 연결 확인, 미리보기·동기화, 자동 동기화 타이머.
// Electron 에 직접 기대지 않는다(safeStorage·경로·client 만들기는 밖에서 주입) — 테스트에서 가짜로 바꿀 수 있다.
import { createNotionClient, extractNotionId, NotionError } from './client.js';
import { createTokenStore } from './tokenStore.js';
import { saveConfig } from '../config.js';
import {
  FIELDS, FIELD_LABELS, EXPECTED_TYPES, STATUS_LABELS, planCounts, planDigest,
} from '../../core/notionSync.js';
import { computePlan, executePlan } from '../../core/notionSyncRun.js';
import { loadNotionState, saveNotionState, notionLinkUrls } from '../../core/notionLinks.js';

const PREVIEW_TTL_MS = 30 * 60_000;
export const AUTO_SYNC_MS = 30 * 60_000;
const LIST_CAP = 300;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const validDsId = (v) => (typeof v === 'string' && UUID_RE.test(v.toLowerCase()) ? v.toLowerCase() : null);

class UserError extends Error {
  constructor(message, code = 'INVALID') { super(message); this.code = code; }
}

const clip = (v, n = 120) => { const s = String(v ?? ''); return s.length > n ? `${s.slice(0, n)}…` : s; };

function schemaInfo(ds, mapping) {
  const props = ds?.properties && typeof ds.properties === 'object' ? ds.properties : {};
  const schemaTypes = {};
  for (const [name, p] of Object.entries(props)) if (p && typeof p.type === 'string') schemaTypes[name] = p.type;
  const statusName = mapping.status;
  const sp = props[statusName];
  let statusOptions = null;
  if (sp?.type === 'status' || sp?.type === 'select') {
    const opts = sp[sp.type]?.options;
    if (Array.isArray(opts)) statusOptions = new Set(opts.map((o) => o?.name).filter((x) => typeof x === 'string'));
  }
  const report = FIELDS.map((f) => {
    const name = mapping[f] ?? '';
    const type = Object.hasOwn(schemaTypes, name) ? schemaTypes[name] : null;
    const ok = Boolean(name) && type !== null && EXPECTED_TYPES[f].includes(type);
    let note = '';
    if (!name) note = '매핑 이름이 비어 있어 이 항목은 맞추지 않습니다.';
    else if (type === null) note = '노션 DB 에 이 이름의 속성이 없습니다.';
    else if (!ok) note = `종류가 맞지 않습니다 (${type}). ${EXPECTED_TYPES[f].join(' 또는 ')} 이어야 합니다.`;
    return { field: f, label: FIELD_LABELS[f], name, type, ok, note };
  });
  const missingStatus = statusOptions ? STATUS_LABELS.filter((l) => !statusOptions.has(l)) : [];
  return { schemaTypes, statusOptions, report, missingStatus };
}

export function createNotionService({
  getState, safeStorage, userDataDir, makeClient, now = () => new Date(), setTimer = setInterval, clearTimer = clearInterval, onChanged, onProgress,
}) {
  const tokens = createTokenStore({ safeStorage, dir: userDataDir });
  const client = (makeClient ?? ((getToken) => createNotionClient({ getToken })))(() => tokens.get());
  let preview = null; // {at}
  let busy = false;
  let timer = null;
  let schemaCache = null; // {dataSourceId, mappingKey, info}
  let lastProgressAt = 0;
  // 진행률은 0.2초에 한 번만 화면으로 보낸다(처음·끝은 항상).
  const progress = (p) => {
    const t = Date.now();
    const edge = p.total !== undefined && (p.done === 0 || p.done === p.total);
    if (!edge && t - lastProgressAt < 200) return;
    lastProgressAt = t;
    try { onProgress?.(p); } catch { /* 표시용 */ }
  };

  const lib = () => getState().library;
  const cfg = () => getState().config.notion;

  async function exclusive(fn) {
    if (busy) throw new UserError('다른 노션 작업이 진행 중입니다. 끝난 뒤 다시 시도하세요.', 'BUSY');
    busy = true;
    try { return await fn(); } finally { busy = false; }
  }

  async function requireConnected() {
    const c = cfg();
    if (!c.dataSourceId) throw new UserError('먼저 노션 DB 주소를 입력하고 연결을 확인하세요.', 'NOT_CONNECTED');
    if (!(await tokens.get())) throw new UserError('노션 시크릿이 저장돼 있지 않습니다.', 'NO_TOKEN');
    // 연결 확인 때 토큰과 함께 묶어 둔 DB 와 설정의 DB 가 다르면(설정 파일이 바뀜) 쓰지 않는다.
    if ((await tokens.bound()) !== c.dataSourceId) throw new UserError('저장된 노션 DB 설정이 연결 확인 때와 다릅니다. "연결 확인"을 다시 하세요.', 'RECONNECT');
    return c;
  }

  async function loadSchema(c, { force = false } = {}) {
    const key = JSON.stringify(c.mapping);
    if (!force && schemaCache && schemaCache.dataSourceId === c.dataSourceId && schemaCache.mappingKey === key && now() - schemaCache.at < 5 * 60_000) return schemaCache.info;
    const ds = await client.retrieveDataSource(c.dataSourceId);
    const info = schemaInfo(ds, c.mapping);
    schemaCache = { dataSourceId: c.dataSourceId, mappingKey: key, info, at: now() };
    return info;
  }

  async function status() {
    const t = await tokens.status();
    const c = cfg();
    const state = c.dataSourceId ? await loadNotionState(lib(), c.dataSourceId) : null;
    return {
      tokenAvailable: t.available, tokenReason: t.reason, tokenSaved: t.connected,
      settings: structuredClone(c), databaseConnected: Boolean(c.dataSourceId),
      linkCount: state ? Object.keys(state.links).length : 0,
      lastSync: state?.lastSync ?? null,
      previewReady: Boolean(preview && now() - preview.at < PREVIEW_TTL_MS),
    };
  }

  async function setToken(raw) {
    await tokens.set(raw);
    schemaCache = null;
    return status();
  }

  async function clearToken() {
    await tokens.clear();
    preview = null; schemaCache = null;
    stopAuto();
    if (cfg().autoSync) await saveConfig(getState(), { notion: { autoSync: false } });
    return status();
  }

  /** DB 주소를 받아 데이터 소스를 찾고 이름·행 수·매핑을 확인한다. 성공하면 설정에 저장한다. */
  async function connect(databaseUrl) {
    const id = extractNotionId(databaseUrl);
    if (!id) throw new UserError('노션 DB 주소에서 ID 를 찾지 못했습니다. 노션 DB 페이지의 주소(notion.so 또는 app.notion.com)를 그대로 붙여 넣으세요.');
    if (!(await tokens.get())) throw new UserError('먼저 노션 시크릿을 저장하세요.', 'NO_TOKEN');
    return exclusive(async () => {
      let dataSourceId = null; let title = '';
      const warnings = [];
      try {
        const db = await client.retrieveDatabase(id);
        const list = Array.isArray(db.data_sources) ? db.data_sources.filter((d) => typeof d?.id === 'string') : [];
        if (!list.length) throw new UserError('이 DB 에서 데이터 소스를 찾지 못했습니다.');
        dataSourceId = validDsId(list[0].id);
        if (!dataSourceId) throw new UserError('노션이 돌려준 데이터 소스 ID 형식이 올바르지 않습니다.');
        if (list.length > 1) warnings.push(`이 DB 에는 데이터 소스가 ${list.length}개 있습니다. 첫 번째("${clip(list[0].name, 40)}")를 씁니다.`);
        title = Array.isArray(db.title) ? db.title.map((t) => t?.plain_text ?? '').join('') : '';
      } catch (e) {
        if (!(e instanceof NotionError) || e.status !== 404 && e.status !== 400) throw e;
        // 주소의 ID 가 데이터 소스 ID 일 수도 있다.
        const ds = await client.retrieveDataSource(id);
        dataSourceId = validDsId(ds.id ?? id);
        if (!dataSourceId) throw new UserError('노션이 돌려준 데이터 소스 ID 형식이 올바르지 않습니다.');
      }
      const ds = await client.retrieveDataSource(dataSourceId);
      if (!title) title = Array.isArray(ds.title) ? ds.title.map((t) => t?.plain_text ?? '').join('') : '';
      const info = schemaInfo(ds, cfg().mapping);
      if (ds.id !== undefined && validDsId(ds.id) !== dataSourceId) throw new UserError('노션이 돌려준 데이터 소스 ID 가 요청과 다릅니다.');
      const rows = await client.queryAll(dataSourceId, { onProgress: progress });
      const patch = { databaseUrl: String(databaseUrl).trim().slice(0, 2000), dataSourceId, databaseTitle: clip(title, 300) };
      await saveConfig(getState(), { notion: patch });
      await tokens.bind(dataSourceId);
      schemaCache = null; preview = null;
      if (!info.report.find((r) => r.field === 'title')?.ok) warnings.push('"공고명" 제목 속성을 찾지 못했습니다. 아래 매핑을 고치세요.');
      if (info.missingStatus.length) warnings.push(`노션 지원상태에 없는 옵션: ${info.missingStatus.join(', ')} (앱 → 노션으로 그 상태를 쓸 수 없습니다)`);
      return { databaseTitle: clip(title, 300), rowCount: rows.length, mapping: info.report, warnings };
    });
  }

  async function saveSettings(patch) {
    const p = patch && typeof patch === 'object' ? patch : {};
    const allowed = {};
    for (const k of ['mapping', 'scope', 'pushNew', 'autoSync']) if (k in p) allowed[k] = p[k];
    await saveConfig(getState(), { notion: allowed });
    schemaCache = null; preview = null;
    refreshAuto();
    return status();
  }

  async function mappingReport() {
    const c = await requireConnected();
    const info = await loadSchema(c, { force: true });
    return { mapping: info.report, missingStatus: info.missingStatus };
  }

  async function planFor(c, resolutions = {}) {
    const info = await loadSchema(c);
    return computePlan({
      library: lib(), client, dataSourceId: c.dataSourceId,
      settings: { mapping: c.mapping, scope: c.scope, pushNew: c.pushNew }, schemaTypes: info.schemaTypes, statusOptions: info.statusOptions, resolutions,
      onProgress: progress,
    });
  }

  const present = (summary) => {
    const cap = (list) => ({ total: list.length, items: list.slice(0, LIST_CAP) });
    return {
      counts: planCounts(summary),
      createInApp: cap(summary.createInApp.map((x) => ({ title: x.title, company: x.company, status: x.status }))),
      createInNotion: cap(summary.createInNotion.map((x) => ({ title: x.title }))),
      updateApp: cap(summary.updateApp.map((x) => ({ title: x.title, fields: x.fields.map((f) => FIELD_LABELS[f]) }))),
      updateNotion: cap(summary.updateNotion.map((x) => ({ title: x.title, fields: x.fields.map((f) => FIELD_LABELS[f]) }))),
      conflicts: cap(summary.conflicts.map((x) => ({ id: x.id, title: x.title, fieldLabel: x.fieldLabel, app: clip(x.app), notion: clip(x.notion), emptied: Boolean(x.emptied) }))),
      unlink: cap(summary.unlink.map((x) => ({ title: x.title, reason: x.reason }))),
      skippedScope: summary.skippedScope,
      warnings: summary.warnings.slice(0, 50),
    };
  };

  async function runPreview() {
    return exclusive(async () => {
      const c = await requireConnected();
      const { plan } = await planFor(c);
      preview = { at: now(), digest: planDigest(plan.summary) };
      return present(plan.summary);
    });
  }

  function checkResolutions(r) {
    if (r === undefined || r === null) return {};
    if (typeof r !== 'object' || Array.isArray(r)) throw new UserError('충돌 선택 값이 올바르지 않습니다.');
    const out = {};
    const keys = Object.keys(r);
    if (keys.length > 5000) throw new UserError('충돌 선택이 너무 많습니다.');
    for (const k of keys) {
      if (typeof k !== 'string' || k.length > 100 || (r[k] !== 'notion' && r[k] !== 'app')) throw new UserError('충돌 선택 값이 올바르지 않습니다.');
      out[k] = r[k];
    }
    return out;
  }

  async function doSync(resolutions, { expectDigest = null } = {}) {
    const c = await requireConnected();
    const { plan, state } = await planFor(c, resolutions);
    // 미리보기 때와 계획이 달라졌으면(그 사이 앱·노션이 바뀜) 실행하지 않고 다시 미리보기를 요구한다. 자동 동기화는 예외.
    if (expectDigest && planDigest(plan.summary) !== expectDigest) {
      preview = null;
      throw new UserError('미리보기 이후 앱이나 노션의 내용이 바뀌었습니다. 다시 미리보기를 하세요.', 'PLAN_CHANGED');
    }
    const info = await loadSchema(c);
    const result = await executePlan({
      library: lib(), client, dataSourceId: c.dataSourceId, settings: { mapping: c.mapping, scope: c.scope, pushNew: c.pushNew },
      schemaTypes: info.schemaTypes, statusOptions: info.statusOptions, plan, state, now, onProgress: progress,
    });
    preview = null;
    onChanged?.();
    return { ...result, failed: result.failed.slice(0, 50), warnings: result.warnings.slice(0, 50), counts: state.lastSync.counts, at: state.lastSync.at };
  }

  async function runSync(resolutions) {
    const res = checkResolutions(resolutions);
    if (!preview || now() - preview.at >= PREVIEW_TTL_MS) throw new UserError('먼저 "미리보기"로 바뀔 내용을 확인하세요.', 'NEED_PREVIEW');
    return exclusive(() => doSync(res, { expectDigest: preview.digest }));
  }

  async function resetLinks() {
    return exclusive(async () => {
      const c = cfg();
      const st = await loadNotionState(lib(), c.dataSourceId);
      st.links = {}; st.tombstones = { pages: {}, postings: {} }; st.lastSync = null;
      await saveNotionState(lib(), st);
      preview = null;
      return status();
    });
  }

  async function links() {
    const c = cfg();
    if (!c.dataSourceId) return {};
    return notionLinkUrls(await loadNotionState(lib(), c.dataSourceId));
  }

  // ---- 자동 동기화(앱이 켜져 있는 동안 30분마다). 수동 동기화를 한 번 해 본 뒤에만 돈다. 충돌은 건드리지 않는다.
  async function autoTick() {
    try {
      const c = cfg();
      if (!c.autoSync || busy || !(await tokens.get())) return;
      // 설정의 DB 가 연결 확인 때와 다르면 자동 동기화를 멈춘다.
      if ((await tokens.bound()) !== c.dataSourceId) {
        stopAuto();
        await saveConfig(getState(), { notion: { autoSync: false } });
        return;
      }
      const st = await loadNotionState(lib(), c.dataSourceId);
      if (!st.lastSync) return;
      await exclusive(() => doSync({}));
    } catch (e) {
      if (e?.code === 'BUSY') return; // 다른 작업 중이면 조용히 넘어간다
      try {
        // 실패 기록은 다른 작업과 겹치지 않을 때만(연결 기록을 옛것으로 덮지 않게).
        await exclusive(async () => {
          const st = await loadNotionState(lib(), cfg().dataSourceId);
          st.lastSync = { at: now().toISOString(), ok: false, auto: true, message: clip(e?.message, 200), counts: st.lastSync?.counts ?? {} };
          await saveNotionState(lib(), st);
        });
      } catch { /* 기록 실패는 무시 */ }
    }
  }
  function stopAuto() { if (timer) { clearTimer(timer); timer = null; } }
  function refreshAuto() {
    stopAuto();
    if (cfg().autoSync && cfg().dataSourceId) {
      timer = setTimer(autoTick, AUTO_SYNC_MS);
      timer.unref?.();
    }
  }

  return { status, setToken, clearToken, connect, saveSettings, mappingReport, runPreview, runSync, resetLinks, links, refreshAuto, stopAuto, autoTick, _tokens: tokens };
}
