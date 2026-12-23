// 노션 동기화의 순수 로직: 속성 읽기·쓰기 모양, 상태 매핑, 짝 맞추기, 3-way 비교로 "계획" 만들기.
// 네트워크·파일을 쓰지 않는다. 계획을 실행하는 쪽은 notionSyncRun.js.
import crypto from 'node:crypto';
import { normalizeUrl, parseHttpUrl } from './urls.js';

export const FIELDS = ['title', 'company', 'url', 'deadline', 'applied', 'interview', 'memo', 'status'];
export const FIELD_LABELS = {
  title: '공고명', company: '회사', url: '공고 링크', deadline: '마감일', applied: '지원일', interview: '면접일', memo: '메모', status: '지원 상태',
};
export const DEFAULT_MAPPING = {
  title: '공고명', company: '회사', url: '공고링크', deadline: '마감일', applied: '지원일', interview: '면접일', memo: '메모', status: '지원상태',
};
// 앱 필드별로 받아들이는 노션 속성 종류.
export const EXPECTED_TYPES = {
  title: ['title'], company: ['rich_text', 'select'], url: ['url'], deadline: ['date'], applied: ['date'],
  interview: ['date'], memo: ['rich_text'], status: ['status', 'select'],
};
export const SCOPES = ['all', 'exclude_closed', 'active'];
export const SCOPE_LABELS = { all: '전부', exclude_closed: '마감·포기 빼고', active: '진행 중만' };

export const STATUS_LABELS = ['관심', '지원예정', '서류제출', '코테/과제', '면접', '최종합격', '불합격', '마감/포기'];
const ACTIVE_LABELS = new Set(['관심', '지원예정', '서류제출', '코테/과제', '면접']);
// 노션 상태 → 앱 단계/결과. stage 가 null 이면 기존 단계를 유지한다.
const LABEL_STATE = {
  '관심': { stage: 'interested', result: 'pending' },
  '지원예정': { stage: 'preparing', result: 'pending' },
  '서류제출': { stage: 'submitted', result: 'pending' },
  '코테/과제': { stage: 'doc_passed', result: 'pending' },
  '면접': { stage: 'interview', result: 'pending' },
  '최종합격': { stage: 'final', result: 'passed' },
  '불합격': { stage: null, result: 'failed' },
  '마감/포기': { stage: null, result: 'withdrawn' },
};
const STAGE_LABEL = { interested: '관심', preparing: '지원예정', submitted: '서류제출', doc_passed: '코테/과제', interview: '면접', final: '면접' };

export const MEMO_MAX = 2000; // 노션 rich_text 한 조각의 글자 한도. 더 길면 조각을 나눠 쓴다.
export const MEMO_LIMIT = MEMO_MAX * 100; // 노션은 rich_text 를 최대 100조각까지 받는다. 이보다 긴 메모는 동기화하지 않는다.

// ---------------------------------------------------------------- 시간대
// 날짜 비교·표시는 앱이 도는 컴퓨터의 시간대로 한다(한국이면 Asia/Seoul). 테스트에서는 setSyncTimeZone 으로 고정한다.
let syncTimeZone = null;
export function setSyncTimeZone(tz) { syncTimeZone = tz || null; }
const zone = () => syncTimeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
function dateInZone(d) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: zone(), year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d);
  const g = (t) => parts.find((p) => p.type === t)?.value;
  return `${g('year')}-${g('month')}-${g('day')}`;
}
/** 날짜 문자열(YYYY-MM-DD)을 그 시간대의 같은 날짜가 되는 UTC ISO 시각으로(한낮 기준). */
export function isoForDate(date) {
  if (!date) return null;
  for (const hh of [12, 0, 23, 6, 18]) {
    const iso = `${date}T${String(hh).padStart(2, '0')}:00:00.000Z`;
    if (dateInZone(new Date(iso)) === date) return iso;
  }
  return `${date}T12:00:00.000Z`;
}

/** 노션 상태 이름 → {stage, result}. 모르는 이름이면 null. */
export function labelToState(label) {
  return Object.hasOwn(LABEL_STATE, label) ? LABEL_STATE[label] : null;
}

/** 앱의 단계·결과 → 노션 상태 이름. */
export function stateToLabel(stage, result) {
  if (result === 'failed') return '불합격';
  if (result === 'withdrawn') return '마감/포기';
  if (stage === 'final' && result === 'passed') return '최종합격';
  return STAGE_LABEL[stage] ?? '관심';
}

// ---------------------------------------------------------------- 값 정리

const cleanText = (v) => String(v ?? '').replace(/\r\n?/g, '\n').trim();
const cleanLine = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
/** 노션·앱 날짜 값 → YYYY-MM-DD. 시각이 있으면(T 또는 공백 뒤 시각) 시간대를 반영해 그 지역의 날짜로 바꾼다. */
export const dateOf = (v) => {
  const s = String(v ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)\s*(Z|[+-]\d{2}(?::?\d{2})?)?$/i.exec(s);
  if (!m) { const d = /^(\d{4}-\d{2}-\d{2})/.exec(s); return d ? d[1] : ''; }
  if (!m[3]) return m[1]; // 시간대 표시가 없으면 이미 그 지역의 날짜로 본다
  let tz = m[3].toUpperCase();
  if (/^[+-]\d{2}$/.test(tz)) tz += ':00';
  else if (/^[+-]\d{4}$/.test(tz)) tz = `${tz.slice(0, 3)}:${tz.slice(3)}`;
  const t = new Date(`${m[1]}T${m[2].length === 5 ? `${m[2]}:00` : m[2]}${tz}`);
  return Number.isNaN(t.getTime()) ? m[1] : dateInZone(t);
};

// 스킴 없이 적은 주소(www.example.com/...)는 도메인처럼 보이면 https:// 를 붙인다.
export function coerceUrl(raw) {
  const t = String(raw ?? '').trim();
  if (!t) return null;
  const direct = parseHttpUrl(t);
  if (direct) return direct.href;
  if (/\s/.test(t) || /^[a-z][a-z0-9+.-]*:\/\//i.test(t) || /^(javascript|data|file|mailto|vbscript):/i.test(t)) return null;
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?([/?#]|$)/i.test(t)) return null;
  return parseHttpUrl(`https://${t}`)?.href ?? null;
}

// 노션 페이지 주소로 쓸 수 있는 호스트(공식 노션 도메인만. 사용자 공개 사이트(*.notion.site)는 제외).
const NOTION_HOSTS = new Set(['notion.so', 'www.notion.so', 'app.notion.com', 'notion.com', 'www.notion.com']);
export function isNotionUrl(u) {
  try {
    const x = new URL(u);
    return x.protocol === 'https:' && !x.username && !x.password && NOTION_HOSTS.has(x.hostname);
  } catch { return false; }
}

/** 회사명 비교용: (주)·㈜·주식회사·공백 제거, 소문자. */
export function normalizeCompany(name) {
  return String(name ?? '').toLowerCase().replace(/\(\s*주\s*\)|㈜|주식회사/g, '').replace(/\s+/g, '');
}
const normalizeTitle = (t) => String(t ?? '').toLowerCase().replace(/\s+/g, '');

/** 필드 값을 비교·스냅숏용 문자열로. 메모는 해시만 남긴다(스냅숏 파일에 본문 사본을 두지 않음). */
export function snapKey(field, v) {
  switch (field) {
    case 'title': case 'company': return cleanLine(v);
    case 'url': { const s = String(v ?? '').trim(); if (!s) return ''; const c = coerceUrl(s); return c ? (normalizeUrl(c) ?? c) : s; }
    case 'deadline': case 'applied': case 'interview': return dateOf(v);
    case 'memo': { const t = cleanText(v); return t ? `sha256:${crypto.createHash('sha256').update(t).digest('hex')}` : ''; }
    case 'status': { const s = cleanLine(v); return s || '관심'; }
    default: return String(v ?? '');
  }
}
const isEmptyKey = (field, key) => key === '' || (field === 'status' && key === '관심');

// ---------------------------------------------------------------- 노션 쪽 읽기·쓰기

const plain = (arr) => (Array.isArray(arr) ? arr.map((x) => x?.plain_text ?? '').join('') : '');

function readProp(prop) {
  if (!prop || typeof prop !== 'object') return '';
  switch (prop.type) {
    case 'title': return plain(prop.title);
    case 'rich_text': return plain(prop.rich_text);
    case 'url': return typeof prop.url === 'string' ? prop.url : '';
    case 'date': return dateOf(prop.date?.start);
    case 'status': return prop.status?.name ?? '';
    case 'select': return prop.select?.name ?? '';
    default: return '';
  }
}

/** 사용할 수 있는 필드: 매핑한 속성이 DB 에 있고 종류가 맞는 것. schemaTypes: {속성이름: 종류} */
export function enabledFields(mapping, schemaTypes) {
  const out = new Set();
  for (const f of FIELDS) {
    const name = mapping?.[f];
    if (name && Object.hasOwn(schemaTypes ?? {}, name) && EXPECTED_TYPES[f].includes(schemaTypes[name])) out.add(f);
  }
  return out;
}

/** 노션 페이지 객체 → {pageId, url, inTrash, fields}. enabled 에 없는 필드는 읽지 않는다. */
export function parseNotionPage(page, mapping, enabled) {
  const props = page?.properties ?? {};
  const fields = {};
  for (const f of enabled) fields[f] = readProp(props[mapping[f]]);
  if (enabled.has('title')) fields.title = cleanLine(fields.title);
  if (enabled.has('company')) fields.company = cleanLine(fields.company);
  if (enabled.has('status')) fields.status = cleanLine(fields.status);
  return {
    pageId: String(page?.id ?? ''), url: isNotionUrl(page?.url) ? page.url : '',
    createdTime: typeof page?.created_time === 'string' ? page.created_time : '',
    inTrash: Boolean(page?.archived || page?.in_trash), fields,
  };
}

// 2000자씩 잘라 여러 조각으로(최대 100조각).
const rich = (s) => {
  const out = [];
  for (let i = 0; i < s.length && out.length < 100; i += MEMO_MAX) out.push({ type: 'text', text: { content: s.slice(i, i + MEMO_MAX) } });
  return out;
};

/** 앱 값들 → 노션 properties 조각. values: {필드: 값}. 쓸 수 없는 필드(종류 불일치)는 건너뛴다. */
export function toNotionProperties(values, mapping, schemaTypes) {
  const props = {};
  for (const [f, v] of Object.entries(values)) {
    const name = mapping?.[f];
    const type = schemaTypes?.[name];
    if (!name || !type) continue;
    const s = String(v ?? '');
    if (type === 'title') props[name] = { title: rich(s.slice(0, MEMO_MAX)) };
    else if (type === 'rich_text') props[name] = { rich_text: rich(s.slice(0, MEMO_LIMIT)) };
    else if (type === 'url') props[name] = { url: s ? s : null };
    else if (type === 'date') props[name] = { date: s ? { start: s } : null };
    else if (type === 'status') { if (s) props[name] = { status: { name: s } }; }
    else if (type === 'select') props[name] = { select: s ? { name: s } : null };
  }
  return props;
}

// ---------------------------------------------------------------- 앱 쪽 읽기

const isDraftRec = (rec) => rec?.data?.draft === true && !rec.data.adoptedAt;

/** 첫 면접 일정(날짜가 있는 첫 항목)의 위치와 날짜. */
export function firstInterview(application) {
  const list = Array.isArray(application?.data?.interviews) ? application.data.interviews : [];
  for (let i = 0; i < list.length; i++) {
    const d = dateOf(list[i]?.at);
    if (d) return { index: i, date: d };
  }
  return null;
}

export function appStatusLabel(application) {
  return application ? stateToLabel(application.data.stage, application.data.result) : '관심';
}

/** 공고·지원 기록 → 필드 값. */
export function appFieldValues(posting, application) {
  const p = posting.data;
  return {
    title: cleanLine(p.title), company: cleanLine(p.companyName), url: p.url ?? '',
    deadline: p.deadlineType === 'date' ? (p.deadline ?? '') : '',
    applied: application ? dateOf(application.data.submittedAt) : '',
    interview: application ? (firstInterview(application)?.date ?? '') : '',
    memo: application ? cleanText(application.body) : '',
    status: appStatusLabel(application),
  };
}

// ---------------------------------------------------------------- 계획

// 노션에서 값이 비었다는 이유만으로 앱 값을 지우지 않는 필드.
const PROTECT_EMPTY = new Set(['url', 'deadline', 'applied', 'interview', 'memo']);

/** 한 쌍(앱 공고 ↔ 노션 행)의 필드별 3-way 비교. base: 마지막으로 맞춘 스냅숏(없으면 undefined). */
export function decideFields({ app, notion, base, enabled, resolutions = {}, pairId = '', statusOptions = null }) {
  const toApp = []; const toNotion = []; const conflicts = []; const warnings = []; const resolved = [];
  for (const f of FIELDS) {
    if (!enabled.has(f)) continue;
    let a = app[f]; const n = notion[f];
    if (f === 'memo' && a.length > MEMO_LIMIT) { warnings.push(`메모가 ${MEMO_LIMIT}자를 넘어 메모는 맞추지 않습니다.`); continue; }
    const ka = snapKey(f, a); const kn = snapKey(f, n);
    if (ka === kn) continue;
    if (f === 'status' && n && !labelToState(n)) { warnings.push(`알 수 없는 지원 상태 "${n}"은(는) 건너뜁니다.`); continue; }
    const kb = base ? base[f] : undefined;
    let dir; // 'app'(노션 값을 앱에) | 'notion'(앱 값을 노션에) | 'conflict'
    if (kb === undefined) {
      if (isEmptyKey(f, ka)) dir = 'app';
      else if (isEmptyKey(f, kn)) dir = 'notion';
      else dir = 'conflict';
    } else if (ka === kb) dir = 'app';
    else if (kn === kb) dir = 'notion';
    else dir = 'conflict';
    // 노션 값이 비어 있는 변경으로 앱 값을 비우지는 않는다: 충돌로 돌려 사용자가 직접 "노션 값으로"를 고를 때만 비운다.
    let emptied = false;
    if (dir === 'app' && PROTECT_EMPTY.has(f) && isEmptyKey(f, kn) && !isEmptyKey(f, ka)) { dir = 'conflict'; emptied = true; }
    if (dir === 'conflict') {
      const id = `${pairId}:${f}`;
      const pick = resolutions[id];
      if (pick === 'notion') { dir = 'app'; resolved.push(id); }
      else if (pick === 'app') { dir = 'notion'; resolved.push(id); }
      else { conflicts.push({ id, field: f, fieldLabel: FIELD_LABELS[f], app: a, notion: n, emptied }); continue; }
    }
    if (dir === 'app') {
      if (f === 'title' && !n) { warnings.push('노션의 공고명이 비어 있어 앱 공고명은 바꾸지 않습니다.'); continue; }
      toApp.push({ field: f, to: n });
    } else {
      if (f === 'title' && !a) continue;
      if (f === 'status') {
        if (statusOptions && !statusOptions.has(a)) { warnings.push(`노션 지원상태에 "${a}" 옵션이 없어 상태는 노션에 쓰지 않습니다.`); continue; }
      }
      toNotion.push({ field: f, to: a });
    }
  }
  return { toApp, toNotion, conflicts, warnings, resolved };
}

function inScope(scope, label) {
  if (scope === 'all') return true;
  const l = label || '관심';
  if (scope === 'active') return ACTIVE_LABELS.has(l);
  return l !== '마감/포기';
}

/**
 * 계획 만들기.
 * 입력: pages(노션 API 페이지 객체 목록), postings/applications(라이브러리 레코드 목록), state(연결 기록),
 *       settings {mapping, scope, pushNew}, schemaTypes, statusOptions(Set|null), resolutions
 * 출력: 화면에 보여 줄 요약 + ops(실행용).
 */
export function buildPlan({ pages, postings, applications, state, settings, schemaTypes, statusOptions = null, resolutions = {} }) {
  const mapping = settings.mapping;
  const enabled = enabledFields(mapping, schemaTypes);
  if (!enabled.has('title')) throw new Error('노션 DB 에서 "공고명"에 해당하는 제목 속성을 찾지 못했습니다. 매핑을 확인하세요.');
  const warnings = [];
  const parsed = [];
  for (const pg of pages) {
    const p = parseNotionPage(pg, mapping, enabled);
    if (p.pageId && !p.inTrash) parsed.push(p);
  }
  const pageById = new Map(parsed.map((p) => [p.pageId, p]));
  const appByPosting = new Map();
  for (const a of applications) if (!appByPosting.has(a.data.postingId)) appByPosting.set(a.data.postingId, a);
  const postingById = new Map(postings.filter((p) => !isDraftRec(p)).map((p) => [p.id, p]));

  const links = state.links ?? {};
  const tomb = state.tombstones ?? { pages: {}, postings: {} };
  const unlink = [];
  const unlinkOps = [];
  const pairs = []; // {postingId, pageId, isNew}
  const usedPages = new Set();
  const usedPostings = new Set();

  for (const [postingId, link] of Object.entries(links)) {
    const posting = postingById.get(postingId);
    const page = pageById.get(link.pageId);
    if (!posting) {
      unlink.push({ postingId, pageId: link.pageId, title: page?.fields.title ?? '(알 수 없음)', reason: '앱에서 공고가 없어졌습니다(휴지통). 노션 행은 그대로 둡니다.' });
      unlinkOps.push({ postingId, pageId: link.pageId, tombstone: 'page', title: page?.fields.title ?? '' });
      usedPages.add(link.pageId);
      continue;
    }
    if (!page) {
      unlink.push({ postingId, pageId: link.pageId, title: posting.data.title, reason: '노션에서 행이 없어졌습니다(삭제·휴지통·공유 해제). 앱 공고는 그대로 둡니다.' });
      unlinkOps.push({ postingId, pageId: link.pageId, tombstone: 'posting', title: posting.data.title });
      usedPostings.add(postingId);
      continue;
    }
    pairs.push({ postingId, pageId: link.pageId, isNew: false });
    usedPages.add(link.pageId); usedPostings.add(postingId);
  }

  // 첫 연결: 연결 안 된 공고와 노션 행을 URL → 회사+공고명 순으로 짝 맞춘다.
  const freePages = parsed.filter((p) => !usedPages.has(p.pageId) && !tomb.pages?.[p.pageId]);
  const freePostings = [...postingById.values()].filter((p) => !usedPostings.has(p.id) && !tomb.postings?.[p.id])
    .sort((a, b) => String(a.data.createdAt).localeCompare(String(b.data.createdAt)));
  const byUrl = new Map(); const byKey = new Map();
  const keyOf = (company, title) => {
    const c = normalizeCompany(company); const t = normalizeTitle(title);
    return t ? `${c}\u0000${t}` : ''; // 회사가 양쪽 다 비어 있으면 공고명만으로 같은 키가 된다
  };
  for (const p of freePages) {
    const u = p.fields.url ? normalizeUrl(p.fields.url) : null;
    if (u) { if (!byUrl.has(u)) byUrl.set(u, []); byUrl.get(u).push(p); }
    const k = keyOf(p.fields.company, p.fields.title);
    if (k) { if (!byKey.has(k)) byKey.set(k, []); byKey.get(k).push(p); }
  }
  const takePage = (list) => (list ?? []).find((p) => !usedPages.has(p.pageId));
  for (const posting of freePostings) {
    const u = posting.data.url ? normalizeUrl(posting.data.url) : null;
    let page = u ? takePage(byUrl.get(u)) : null;
    if (!page) { const k = keyOf(posting.data.companyName, posting.data.title); page = k ? takePage(byKey.get(k)) : null; }
    if (page) {
      pairs.push({ postingId: posting.id, pageId: page.pageId, isNew: true });
      usedPages.add(page.pageId); usedPostings.add(posting.id);
    }
  }

  // 쌍마다 비교
  const updateApp = []; const updateNotion = []; const conflicts = []; const resolvedIds = [];
  let unchanged = 0; let newLinks = 0;
  const pairOps = [];
  for (const pr of pairs) {
    const posting = postingById.get(pr.postingId);
    const application = appByPosting.get(pr.postingId) ?? null;
    const page = pageById.get(pr.pageId);
    const base = pr.isNew ? undefined : (links[pr.postingId]?.snapshot ?? {});
    const app = appFieldValues(posting, application);
    const d = decideFields({
      app, notion: page.fields, base: base === undefined ? undefined : base, enabled, resolutions, pairId: pr.postingId, statusOptions,
    });
    for (const w of d.warnings) warnings.push(`${posting.data.title}: ${w}`);
    if (pr.isNew) newLinks++;
    const title = posting.data.title || page.fields.title;
    if (d.toApp.length) updateApp.push({ postingId: pr.postingId, pageId: pr.pageId, title, fields: d.toApp.map((c) => c.field) });
    if (d.toNotion.length) updateNotion.push({ postingId: pr.postingId, pageId: pr.pageId, title, fields: d.toNotion.map((c) => c.field) });
    for (const c of d.conflicts) conflicts.push({ ...c, postingId: pr.postingId, pageId: pr.pageId, title });
    resolvedIds.push(...d.resolved);
    if (!d.toApp.length && !d.toNotion.length && !d.conflicts.length && !pr.isNew) unchanged++;
    pairOps.push({ ...pr, d, posting, application, page });
  }

  // 앱에 새로 만들 것: 짝이 없는 노션 행(범위 안, 공고명 있음, 같은 URL 이 앱에 없음)
  const createInApp = [];
  const knownUrls = new Set(postings.map((p) => (p.data.url ? normalizeUrl(p.data.url) : null)).filter(Boolean));
  const knownKeys = new Set(postings.map((p) => keyOf(p.data.companyName, p.data.title)).filter(Boolean));
  let skippedScope = 0; let skippedDup = 0; let skippedNoTitle = 0;
  for (const p of parsed) {
    if (usedPages.has(p.pageId) || tomb.pages?.[p.pageId]) continue;
    if (!p.fields.title) { skippedNoTitle++; continue; }
    if (!inScope(settings.scope, p.fields.status)) { skippedScope++; continue; }
    const u = p.fields.url ? normalizeUrl(p.fields.url) : null;
    const k = keyOf(p.fields.company, p.fields.title);
    if ((u && knownUrls.has(u)) || (k && knownKeys.has(k))) { skippedDup++; continue; }
    if (u) knownUrls.add(u);
    if (k) knownKeys.add(k);
    createInApp.push({ pageId: p.pageId, title: p.fields.title, company: p.fields.company ?? '', status: p.fields.status || '관심', page: p });
  }
  if (skippedDup) warnings.push(`앱에 같은 공고가 이미 있어 가져오지 않은 노션 행이 ${skippedDup}개 있습니다.`);
  if (skippedNoTitle) warnings.push(`공고명이 비어 있어 건너뛴 노션 행이 ${skippedNoTitle}개 있습니다.`);

  // 노션에 새로 만들 것
  const createInNotion = [];
  if (settings.pushNew) {
    for (const posting of freePostings) {
      if (usedPostings.has(posting.id)) continue;
      if (posting.data.relation === 'competitor' || !cleanLine(posting.data.title)) continue;
      createInNotion.push({ postingId: posting.id, title: posting.data.title, posting, application: appByPosting.get(posting.id) ?? null });
    }
  }

  const strip = (o) => { const { page: _p, posting: _s, application: _a, ...rest } = o; return rest; };
  return {
    summary: {
      createInApp: createInApp.map(strip), createInNotion: createInNotion.map(strip), updateApp, updateNotion, conflicts, unlink,
      newLinks, unchanged, skippedScope, warnings, resolvedIds,
      enabledFields: [...enabled],
    },
    ops: { pairs: pairOps, createInApp, createInNotion, unlinkOps, enabled },
  };
}

/** 계획 요약의 개수만. */
export function planCounts(summary) {
  return {
    createInApp: summary.createInApp.length, createInNotion: summary.createInNotion.length,
    updateApp: summary.updateApp.length, updateNotion: summary.updateNotion.length,
    conflicts: summary.conflicts.length, unlink: summary.unlink.length, newLinks: summary.newLinks, unchanged: summary.unchanged,
  };
}

export { parseHttpUrl };

/**
 * 계획의 요약 해시: 종류별 항목 ID 목록. 충돌을 사용자가 풀었는지(resolutions)와 상관없이 같은 값이 나오게,
 * 풀린 충돌은 "충돌"로 세고 수정 목록에서는 뺀다. 미리보기 때 저장했다가 동기화 직전의 계획과 비교한다.
 */
export function planDigest(summary) {
  const resolved = new Set(summary.resolvedIds ?? []);
  const fieldsOf = (x) => x.fields.filter((f) => !resolved.has(`${x.postingId}:${f}`));
  const upd = (list) => list.map((x) => [x.postingId, fieldsOf(x).sort().join(',')]).filter(([, fl]) => fl).map((x) => x.join(':')).sort();
  const data = {
    createInApp: summary.createInApp.map((x) => x.pageId).sort(),
    createInNotion: summary.createInNotion.map((x) => x.postingId).sort(),
    updateApp: upd(summary.updateApp), updateNotion: upd(summary.updateNotion),
    conflicts: [...summary.conflicts.map((x) => x.id), ...resolved].sort(),
    unlink: summary.unlink.map((x) => `${x.postingId}:${x.pageId}`).sort(),
  };
  return crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex');
}
