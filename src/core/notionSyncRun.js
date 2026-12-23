// 노션 동기화 실행: 계획(notionSync.buildPlan)을 만들고, 사용자가 확인한 뒤 라이브러리·노션에 반영한다.
// client 는 {queryAll, createPage, updatePage} 를 가진 객체(실제로는 main/notion/client.js). 이 파일은 네트워크를 직접 쓰지 않는다.
// 지우지 않는다: 어느 쪽에서든 없어진 항목은 연결만 끊고 기록해 둔다. 노션 페이지를 보관(archive)하는 호출은 없다.
import { ENUMS } from './schema.js';
import { siteName } from './urls.js';
import { changeStage, updateApplication, syncApplicationDeadlines } from './applications.js';
import {
  FIELDS, FIELD_LABELS, MEMO_LIMIT, coerceUrl, isoForDate, buildPlan, parseNotionPage, appFieldValues, snapKey, labelToState,
  normalizeCompany, firstInterview, toNotionProperties, dateOf,
} from './notionSync.js';
import { loadNotionState, saveNotionState, backupMemo } from './notionLinks.js';

const TITLE_MAX = 300;
const NOTE = '노션 동기화';

const errMsg = (e) => String(e?.message ?? e).slice(0, 300);
const isoDate = (d) => (d ? isoForDate(d) : null);

/** 노션에서 온 값을 앱에 넣기 전 검사·정리. 통과하면 {ok:true, value}. */
export function sanitizeIncoming(field, value) {
  const v = String(value ?? '');
  switch (field) {
    case 'title': {
      const t = v.replace(/\s+/g, ' ').trim();
      if (!t) return { ok: false, message: '공고명이 비어 있습니다.' };
      if (t.length > TITLE_MAX) return { ok: false, message: `공고명이 너무 깁니다 (최대 ${TITLE_MAX}자).` };
      return { ok: true, value: t };
    }
    case 'company': {
      const t = v.replace(/\s+/g, ' ').trim();
      if (t.length > TITLE_MAX) return { ok: false, message: `회사명이 너무 깁니다 (최대 ${TITLE_MAX}자).` };
      return { ok: true, value: t };
    }
    case 'url': {
      const t = v.trim();
      if (!t) return { ok: true, value: '' };
      const href = coerceUrl(t); // 스킴 없는 주소(www.…)는 https:// 를 붙여 본다
      if (!href) return { ok: false, message: '공고 링크가 http/https 주소가 아닙니다.' };
      return { ok: true, value: href };
    }
    case 'deadline': case 'applied': case 'interview': {
      const d = dateOf(v);
      if (v && !d) return { ok: false, message: `${FIELD_LABELS[field]} 형식이 올바르지 않습니다.` };
      return { ok: true, value: d };
    }
    case 'memo': {
      const t = v.replace(/\r\n?/g, '\n').trim();
      if (t.length > 1_000_000) return { ok: false, message: '메모가 너무 깁니다.' };
      return { ok: true, value: t };
    }
    case 'status': {
      const t = v.replace(/\s+/g, ' ').trim() || '관심';
      if (!labelToState(t)) return { ok: false, message: `알 수 없는 지원 상태입니다: ${t.slice(0, 30)}` };
      return { ok: true, value: t };
    }
    default: return { ok: false, message: '알 수 없는 필드입니다.' };
  }
}

// ---------------------------------------------------------------- 계획 만들기

/** 노션 행을 읽고 계획을 만든다(아무것도 쓰지 않는다). */
export async function computePlan({ library, client, dataSourceId, settings, schemaTypes, statusOptions = null, resolutions = {}, onProgress }) {
  const state = await loadNotionState(library, dataSourceId);
  state.dataSourceId = dataSourceId;
  const pages = await client.queryAll(dataSourceId, { onProgress });
  const linkCount = Object.keys(state.links).length;
  // 읽기가 이상하게 비었을 때 연결을 끊어 버리지 않는다.
  if (pages.length === 0 && linkCount >= 5) throw new Error('노션에서 행을 하나도 읽지 못했습니다. DB 공유(연결) 상태를 확인하세요. 아무것도 바꾸지 않았습니다.');
  const postings = await library.list('posting');
  const applications = await library.list('application');
  const plan = buildPlan({ pages, postings, applications, state, settings, schemaTypes, statusOptions, resolutions });
  return { plan, state, postings, applications };
}

// ---------------------------------------------------------------- 앱에 반영

async function makeCompanyMatcher(library) {
  const companies = await library.list('company');
  return (name) => {
    const n = normalizeCompany(name);
    if (!n) return null;
    for (const c of companies) {
      if (normalizeCompany(c.data.name) === n || (c.data.aliases ?? []).some((a) => normalizeCompany(a) === n)) return c.id;
    }
    return null;
  };
}

async function applyStatus(library, appId, label, { isNewApp, keepSubmittedAt = false }) {
  const st = labelToState(label);
  if (!st) throw new Error('알 수 없는 지원 상태입니다.');
  let cur = await library.get(appId);
  let stage = st.stage;
  if (stage === null) stage = isNewApp && label === '불합격' ? 'submitted' : cur.data.stage;
  if (!ENUMS.STAGES.includes(stage)) throw new Error('단계가 올바르지 않습니다.');
  const submittedBefore = cur.data.submittedAt ?? null;
  if (cur.data.stage !== stage) await changeStage(library, appId, stage, { note: NOTE });
  cur = await library.get(appId);
  // changeStage 는 서류제출로 바꿀 때 지원일을 "지금"으로 채운다. 노션에서 온 상태 변경은 지원일을 건드리지 않는다(지원일은 노션 값으로만 맞춘다).
  if (keepSubmittedAt && (cur.data.submittedAt ?? null) !== submittedBefore) {
    await library.update(appId, { submittedAt: submittedBefore });
    cur = await library.get(appId);
  }
  if (cur.data.result !== st.result) await updateApplication(library, appId, { result: st.result });
}

async function applyInterview(library, appId, date) {
  const cur = await library.get(appId);
  const list = Array.isArray(cur.data.interviews) ? [...cur.data.interviews] : [];
  const fi = firstInterview(cur);
  if (!date) {
    if (fi) list.splice(fi.index, 1);
  } else if (fi) {
    list[fi.index] = { ...list[fi.index], at: date };
  } else {
    list.unshift({ round: 1, at: date, format: '', note: '노션 면접일' });
  }
  await updateApplication(library, appId, { interviews: list });
}

/**
 * 노션 → 앱 변경 적용. changes: [{field, to}]. 필드마다 따로 시도해서 한 필드가 실패해도 나머지는 반영한다.
 * 반환 {applied:Set, failed:[{field, message}], appId}
 */
async function applyToApp({ library, matchCompany, postingId, appId, changes, isNewApp = false }) {
  const applied = new Set();
  const failed = [];
  const fail = (field, message) => failed.push({ field, message: `${FIELD_LABELS[field]}: ${message}` });

  // 공고 쪽
  const patch = {}; const patchFields = [];
  for (const c of changes) {
    if (!['title', 'company', 'url', 'deadline'].includes(c.field)) continue;
    const s = sanitizeIncoming(c.field, c.to);
    if (!s.ok) { fail(c.field, s.message); continue; }
    patchFields.push(c.field);
    if (c.field === 'title') patch.title = s.value;
    if (c.field === 'company') { patch.companyName = s.value; patch.companyId = matchCompany(s.value); }
    if (c.field === 'url') { patch.url = s.value; patch.sourceSite = s.value ? siteName(s.value) : ''; }
    if (c.field === 'deadline') { patch.deadline = s.value || null; patch.deadlineType = s.value ? 'date' : 'unknown'; }
  }
  if (patchFields.length) {
    try {
      const before = await library.get(postingId);
      if (patch.deadlineType === 'unknown' && before.data.deadlineType !== 'date') { delete patch.deadline; delete patch.deadlineType; }
      const after = await library.update(postingId, patch);
      await syncApplicationDeadlines(library, postingId, before, after).catch(() => {});
      for (const f of patchFields) applied.add(f);
    } catch (e) {
      for (const f of patchFields) fail(f, errMsg(e));
    }
  }

  // 지원 기록 쪽
  let id = appId;
  const appChanges = changes.filter((c) => ['status', 'applied', 'interview', 'memo'].includes(c.field));
  if (appChanges.length) {
    const needsApp = appChanges.some((c) => (c.field === 'status' ? snapKey('status', c.to) !== '관심' : Boolean(String(c.to ?? '').trim())));
    if (!id && needsApp) {
      try {
        const posting = await library.get(postingId);
        const p = posting.data;
        const now = library._now().toISOString();
        const rec = await library.create('application', {
          postingId, companyId: p.companyId ?? null, stage: 'interested', result: 'pending',
          deadline: p.deadlineType === 'date' ? p.deadline : null, events: [{ stage: 'interested', at: now, note: '' }],
        }, '');
        id = rec.id;
        isNewApp = true;
      } catch (e) {
        for (const c of appChanges) fail(c.field, errMsg(e));
        return { applied, failed, appId };
      }
    }
    if (id) {
      for (const f of ['status', 'applied', 'interview', 'memo']) {
        const c = appChanges.find((x) => x.field === f);
        if (!c) continue;
        const s = sanitizeIncoming(f, c.to);
        if (!s.ok) { fail(f, s.message); continue; }
        try {
          if (f === 'status') await applyStatus(library, id, s.value, { isNewApp, keepSubmittedAt: true });
          else if (f === 'applied') await library.update(id, { submittedAt: isoDate(s.value) });
          else if (f === 'interview') await applyInterview(library, id, s.value);
          else {
            const cur = await library.get(id);
            if (cur.body && cur.body.trim() !== s.value) await backupMemo(library, { postingId, appId: id, body: cur.body, at: library._now().toISOString() });
            await library.update(id, {}, { body: s.value });
          }
          applied.add(f);
        } catch (e) { fail(f, errMsg(e)); }
      }
    } else {
      for (const c of appChanges) applied.add(c.field); // 지원 기록이 없고 넣을 값도 없음(= 이미 같은 상태)
    }
  }
  return { applied, failed, appId: id ?? appId };
}

// ---------------------------------------------------------------- 실행

/** 두 쪽의 현재 값으로 스냅숏을 새로 만든다: 같아진 필드는 그 값, 아직 다른 필드는 이전 값 유지(없으면 비워 둠). */
function buildSnapshot({ app, notion, enabled, prev = {} }) {
  const snap = {};
  for (const f of enabled) {
    if (f === 'memo' && app.memo.length > MEMO_LIMIT) continue;
    const ka = snapKey(f, app[f]); const kn = snapKey(f, notion[f] ?? '');
    if (ka === kn) snap[f] = ka;
    else if (prev[f] !== undefined) snap[f] = prev[f];
  }
  return snap;
}

/**
 * 계획 실행. 반환 결과 요약. conflicts 는 plan 만들 때 이미 resolutions 로 걸러졌고, 풀리지 않은 것은 건드리지 않는다.
 */
export async function executePlan({ library, client, dataSourceId, settings, schemaTypes, statusOptions = null, plan, state, now = () => new Date(), onProgress }) {
  const { ops } = plan;
  const mapping = settings.mapping;
  const enabled = ops.enabled;
  const matchCompany = await makeCompanyMatcher(library);
  const res = {
    createdInApp: 0, createdInNotion: 0, updatedApp: 0, updatedNotion: 0, unlinked: 0, newLinks: 0,
    conflictsLeft: plan.summary.conflicts.length, failed: [], warnings: [],
  };
  // 진행률: 처리할 항목 수(연결 끊기 + 할 일이 있는 쌍 + 새로 만들 것)와 지금까지 처리한 수.
  const total = ops.unlinkOps.length + ops.pairs.filter((p) => p.d.toApp.length || p.d.toNotion.length || p.isNew).length + ops.createInApp.length + ops.createInNotion.length;
  let done = 0;
  const tick = () => { done++; try { onProgress?.({ phase: 'sync', done, total }); } catch { /* 표시용 */ } };
  try { onProgress?.({ phase: 'sync', done: 0, total }); } catch { /* 표시용 */ }
  const stamp = () => now().toISOString();
  const noteFail = (title, list) => { for (const f of list) res.failed.push({ title, message: f.message ?? f }); };
  let sinceSave = 0;
  const maybeSave = async () => { if (++sinceSave >= 100) { sinceSave = 0; await saveNotionState(library, state); } };

  const link = (postingId, page, snapshot) => {
    state.links[postingId] = {
      pageId: page.pageId, url: page.url, snapshot, linkedAt: state.links[postingId]?.linkedAt ?? stamp(), syncedAt: stamp(),
    };
  };

  try {
    // 1) 연결 끊기 (지우지 않음)
    for (const u of ops.unlinkOps) {
      delete state.links[u.postingId];
      if (u.tombstone === 'page') state.tombstones.pages[u.pageId] = { title: u.title, at: stamp() };
      else state.tombstones.postings[u.postingId] = { title: u.title, at: stamp() };
      res.unlinked++;
      tick();
    }

    // 2) 짝이 있는 것: 양방향 반영
    for (const pr of ops.pairs) {
      const { d, posting, application, page } = pr;
      const hasWork = d.toApp.length || d.toNotion.length || pr.isNew;
      if (!hasWork) {
        // 할 일이 없어도 양쪽이 손으로 같아졌으면 스냅숏만 갱신한다(다음에 거짓 충돌이 나지 않게).
        const prev = state.links[posting.id]?.snapshot ?? {};
        const snap = buildSnapshot({ app: appFieldValues(posting, application), notion: page.fields, enabled, prev });
        if (JSON.stringify(snap) !== JSON.stringify(prev) && state.links[posting.id]) {
          state.links[posting.id] = { ...state.links[posting.id], snapshot: snap, syncedAt: stamp() };
          await maybeSave();
        }
        continue;
      }
      const title = posting.data.title;
      let appId = application?.id ?? null;
      let notionFields = page.fields;
      let notionPage = page;
      if (d.toApp.length) {
        const r = await applyToApp({ library, matchCompany, postingId: posting.id, appId, changes: d.toApp });
        appId = r.appId ?? appId;
        if (r.applied.size) res.updatedApp++;
        noteFail(title, r.failed);
      }
      if (d.toNotion.length) {
        const cur = appFieldValues(await library.get(posting.id), appId ? await library.get(appId) : null);
        const values = Object.fromEntries(d.toNotion.map((c) => [c.field, cur[c.field] ?? c.to]));
        const props = toNotionProperties(values, mapping, schemaTypes);
        if (Object.keys(props).length) {
          try {
            const updated = await client.updatePage(pr.pageId, props);
            notionPage = parseNotionPage(updated, mapping, enabled);
            if (!notionPage.url) notionPage.url = page.url;
            notionFields = notionPage.fields;
            res.updatedNotion++;
          } catch (e) { noteFail(title, [{ message: `노션에 쓰지 못했습니다: ${errMsg(e)}` }]); }
        }
      }
      const appNow = appFieldValues(await library.get(posting.id), appId ? await library.get(appId) : null);
      link(posting.id, notionPage, buildSnapshot({ app: appNow, notion: notionFields, enabled, prev: pr.isNew ? {} : (state.links[posting.id]?.snapshot ?? {}) }));
      if (pr.isNew) res.newLinks++;
      tick();
      await maybeSave();
    }

    // 3) 노션 → 앱 새로 만들기
    const yearOf = (v) => { const m = /^(\d{4})-/.exec(String(v ?? '')); const y = m ? Number(m[1]) : NaN; return y >= 1990 && y <= 2100 ? y : null; };
    for (const c of ops.createInApp) {
      const f = c.page.fields;
      const title = f.title;
      const t = sanitizeIncoming('title', f.title);
      if (!t.ok) { noteFail(title, [{ message: t.message }]); continue; }
      const co = sanitizeIncoming('company', f.company ?? '');
      const url = sanitizeIncoming('url', f.url ?? '');
      const dl = sanitizeIncoming('deadline', f.deadline ?? '');
      const problems = [];
      if (!co.ok) problems.push(co.message);
      // 쓸 수 없는 링크는 링크 없이 만들고 경고만 남긴다.
      if (!url.ok) { url.value = ''; res.warnings.push({ title, message: `공고 링크를 쓸 수 없어 링크 없이 만들었습니다: ${String(f.url).slice(0, 60)}` }); }
      if (!dl.ok) problems.push(dl.message);
      if (problems.length) { noteFail(title, problems.map((message) => ({ message }))); continue; }
      let posting;
      try {
        posting = await library.create('posting', {
          url: url.value, sourceSite: url.value ? siteName(url.value) : '', companyId: matchCompany(co.value), companyName: co.value,
          title: t.value, year: yearOf(dl.value) ?? yearOf(dateOf(f.applied)) ?? yearOf(c.page.createdTime) ?? now().getFullYear(), deadline: dl.value || null, deadlineType: dl.value ? 'date' : 'unknown',
          relation: 'target', captureMethod: 'paste', fetchedAt: stamp(),
        }, '');
      } catch (e) { noteFail(title, [{ message: `앱에 저장하지 못했습니다: ${errMsg(e)}` }]); continue; }
      res.createdInApp++;
      const changes = FIELDS.filter((x) => ['status', 'applied', 'interview', 'memo'].includes(x) && enabled.has(x))
        .map((x) => ({ field: x, to: f[x] ?? '' }));
      // 지원 기록은 항상 만든다(공고 + 지원 기록).
      let appId = null;
      try {
        const rec = await library.create('application', {
          postingId: posting.id, companyId: posting.data.companyId ?? null, stage: 'interested', result: 'pending',
          deadline: posting.data.deadlineType === 'date' ? posting.data.deadline : null, events: [{ stage: 'interested', at: stamp(), note: '' }],
        }, '');
        appId = rec.id;
      } catch (e) { noteFail(title, [{ message: `지원 기록을 만들지 못했습니다: ${errMsg(e)}` }]); }
      if (appId) {
        const r = await applyToApp({ library, matchCompany, postingId: posting.id, appId, changes, isNewApp: true });
        noteFail(title, r.failed);
      }
      const appNow = appFieldValues(await library.get(posting.id), appId ? await library.get(appId) : null);
      link(posting.id, c.page, buildSnapshot({ app: appNow, notion: f, enabled, prev: {} }));
      tick();
      await maybeSave();
    }

    // 4) 앱 → 노션 새로 만들기
    for (const c of ops.createInNotion) {
      const posting = await library.get(c.postingId).catch(() => null);
      if (!posting) continue;
      const application = c.application ? await library.get(c.application.id).catch(() => null) : null;
      const vals = appFieldValues(posting, application);
      const values = {};
      for (const f of FIELDS) {
        if (!enabled.has(f)) continue;
        if (f === 'memo' && vals.memo.length > MEMO_LIMIT) continue;
        if (f === 'status') {
          // 지원 기록이 없으면 "관심"을 명시(옵션이 있을 때만). 노션에 없는 옵션이면 상태만 빼고 만든다.
          const label = application ? vals.status : '관심';
          if (!statusOptions || !statusOptions.has(label)) continue;
          values.status = label;
          continue;
        }
        values[f] = vals[f];
      }
      const props = toNotionProperties(values, mapping, schemaTypes);
      try {
        const created = await client.createPage(dataSourceId, props);
        const parsed = parseNotionPage(created, mapping, enabled);
        res.createdInNotion++;
        link(posting.id, parsed, buildSnapshot({ app: vals, notion: parsed.fields, enabled, prev: {} }));
      } catch (e) { noteFail(posting.data.title, [{ message: `노션에 만들지 못했습니다: ${errMsg(e)}` }]); }
      tick();
      await maybeSave();
    }
  } finally {
    state.lastSync = {
      at: stamp(), ok: res.failed.length === 0,
      counts: {
        createdInApp: res.createdInApp, createdInNotion: res.createdInNotion, updatedApp: res.updatedApp, updatedNotion: res.updatedNotion,
        unlinked: res.unlinked, newLinks: res.newLinks, conflictsLeft: res.conflictsLeft, failed: res.failed.length,
      },
    };
    await saveNotionState(library, state);
  }
  return res;
}
