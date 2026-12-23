// MCP 도구 15개. 핸들러는 core 만 부른다. 쓰기 도구는 새 파일만 추가하고 삭제·수정·제출 도구는 없다.
// 웹에서 온 글(공고·홈페이지 본문 등)은 출력에서 untrusted_web_text 필드로 분리한다 (지시가 아니라 자료).
import { z } from 'zod';
import { kindOfId } from '../core/ids.js';
import { SUPPORTED_KINDS, ValidationError } from '../core/store.js';
import { verifyEvidence } from '../core/evidence.js';
import { buildRoleReport } from '../core/roleReport.js';
import { addVersion, listVersions, readVersion } from '../core/documents.js';
import { addInboxItem } from '../core/inbox.js';
import { listDrafts } from '../core/drafts.js';
import { domainAllowedExact, domainFromHomepage, hostOf, parseHttpUrl } from '../core/urls.js';
import { QUESTION_TEXT } from '../main/collect.js';

export const PRIVATE_MESSAGE = '비공개 설정됨';
const CAPTURE_MAX_PATH = 120; // 경로에 데이터를 실어 보내는 통로를 좁히려고 짧게 둔다
const CAPTURE_MAX_URL = 500;

// 종류 → config.aiVisibility 키
const VISIBILITY_KEY = {
  company: 'company', companyPage: 'company', companyAnswer: 'company', role: 'role', posting: 'posting', postingAnalysis: 'posting',
  experience: 'experience', interviewQuestion: 'interviewQuestion', document: 'document', application: 'application', inbox: 'inbox',
};
// 웹에서 온 글이 들어 있는 필드
const WEB_FIELDS = {
  posting: ['title', 'companyName', 'levelText', 'duties', 'requirements', 'preferred', 'keywords'],
  companyPage: ['title'],
  inbox: ['title', 'companyName', 'roleGuess', 'levelGuess', 'yearGuess', 'deadlineGuess', 'reason'],
  companyAnswer: ['evidence'],
};
const WEB_BODY_KINDS = new Set(['posting', 'companyPage', 'inbox']);
// origin:'ai' 레코드(AI 가 쓴 초안)의 자유 텍스트 필드. 사용자가 확인한 내용이 아니므로 지시가 아니라 자료로 보게 untrusted_ai_text 로 분리한다.
const AI_TEXT_FIELDS = {
  company: ['name'],
  companyAnswer: ['questionText', 'proposedValues'],
  postingAnalysis: ['duties', 'requirements', 'preferred', 'keywords'],
  experience: ['title', 'org', 'myRole', 'skills', 'star', 'metrics', 'links'],
  interviewQuestion: ['question', 'keywords', 'followUps', 'valueRefs'],
};
const isAiRecord = (rec) => rec?.data?.origin === 'ai';
/** AI 출처 레코드면 자유 텍스트 필드를 rest 에서 빼 ai 로 모은다. */
function splitAiFields(kind, data, isAi) {
  const rest = {};
  const ai = {};
  const keys = isAi ? AI_TEXT_FIELDS[kind] ?? [] : [];
  for (const [k, v] of Object.entries(data)) (keys.includes(k) ? ai : rest)[k] = v;
  return { rest, ai };
}

class ToolError extends Error {
  constructor(code, message, errors) {
    super(message);
    this.code = code;
    if (errors) this.errors = errors;
  }
}

/** 프로세스당 쓰기 시간당 N건 제한. */
export function createWriteLimiter({ max = 200, windowMs = 3_600_000, now = () => Date.now() } = {}) {
  let stamps = [];
  return {
    take() {
      const t = now();
      stamps = stamps.filter((s) => t - s < windowMs);
      if (stamps.length >= max) throw new ToolError('RATE_LIMIT', `쓰기 제한: 이 프로세스는 시간당 ${max}건까지만 추가할 수 있습니다. 잠시 뒤 다시 시도하세요.`);
      stamps.push(t);
    },
  };
}

const result = (obj) => ({ content: [{ type: 'text', text: JSON.stringify(obj) }] });
const failure = (code, message, errors) => ({ isError: true, content: [{ type: 'text', text: JSON.stringify({ error: { code, message, ...(errors ? { errors } : {}) } }) }] });

function toFailure(e) {
  if (e instanceof ToolError || e instanceof ValidationError || ['NOT_FOUND', 'CONFLICT', 'LOCKED', 'INVALID'].includes(e?.code)) {
    return failure(e.code ?? 'ERROR', String(e.message).slice(0, 500), e.errors);
  }
  if (e?.name === 'FetchError') return failure(e.code ?? 'FETCH_ERROR', String(e.message).slice(0, 300));
  if (['DOMAIN_NOT_ALLOWED', 'EMPTY_PAGE', 'NO_HOMEPAGE', 'LIBRARY_UNAVAILABLE', 'EXTRACT_TIMEOUT', 'EXTRACT_TOO_DEEP', 'EXTRACT_FAILED'].includes(e?.code)) return failure(e.code, String(e.message).slice(0, 300));
  // 경로 등이 섞일 수 있는 예상 밖 오류는 내용을 숨긴다.
  console.error('[mcp] 예상 밖 오류:', e?.stack ?? e);
  return failure('INTERNAL', '내부 오류가 났습니다. 입력을 확인하고 다시 시도하세요.');
}

const str = (max, min = 0) => z.string().min(min).max(max);
const idArr = (prefix, max = 50) => z.array(z.string().regex(new RegExp(`^${prefix}_\\d{8}_[a-z0-9]{8}$`))).max(max);
const strArr = (itemMax = 300, max = 50) => z.array(str(itemMax)).max(max);
const ID = (prefix) => z.string().regex(new RegExp(`^${prefix}_\\d{8}_[a-z0-9]{8}$`), `${prefix}_YYYYMMDD_xxxxxxxx 형식의 ID여야 합니다.`);
const ANY_ID = z.string().max(40).regex(/^[a-z]{2,3}_\d{8}_[a-z0-9]{8}$/, 'ID 형식이 올바르지 않습니다.');
const LEVELS = ['entry', 'junior', 'mid', 'senior', 'unknown'];
const YM = /^(\d{4}-(0[1-9]|1[0-2]))?$/;

function summarize(rec) {
  const d = rec.data;
  const base = { id: rec.id, kind: rec.kind, createdAt: d.createdAt, updatedAt: d.updatedAt, origin: d.origin, aiAgent: d.aiAgent, draft: d.draft };
  let fields = {};
  let web = null;
  switch (rec.kind) {
    case 'company': fields = { name: d.name, relation: d.relation, homepageUrl: d.homepageUrl }; break;
    case 'companyPage': fields = { companyId: d.companyId, url: d.url, section: d.section, charCount: d.charCount }; web = { title: d.title }; break;
    case 'companyAnswer': fields = { companyId: d.companyId, question: d.question, evidenceCount: d.evidence.length, draftFor: d.draftFor }; break;
    case 'role': fields = { name: d.name }; break;
    case 'posting': fields = { url: d.url, companyId: d.companyId, roleId: d.roleId, level: d.level, year: d.year, deadline: d.deadline, deadlineType: d.deadlineType, relation: d.relation }; web = { title: d.title, companyName: d.companyName }; break;
    case 'postingAnalysis': fields = { postingId: d.postingId, levelGuess: d.levelGuess }; break;
    case 'experience': fields = { title: d.title, org: d.org }; break;
    case 'interviewQuestion': fields = { question: d.question.slice(0, 200), scope: d.scope, category: d.category, companyId: d.companyId, postingId: d.postingId }; break;
    case 'document': fields = { kind: d.kind, title: d.title, baseDocId: d.baseDocId, postingId: d.postingId }; break;
    case 'application': fields = { postingId: d.postingId, companyId: d.companyId, stage: d.stage, result: d.result, deadline: d.deadline }; break;
    case 'inbox': fields = { url: d.url, status: d.status, acceptedPostingId: d.acceptedPostingId }; web = { title: d.title, companyName: d.companyName, roleGuess: d.roleGuess, deadlineGuess: d.deadlineGuess }; break;
    default: break;
  }
  const { rest, ai } = splitAiFields(rec.kind, fields, isAiRecord(rec));
  return { ...base, ...rest, ...(web ? { untrusted_web_text: web } : {}), ...(Object.keys(ai).length ? { untrusted_ai_text: ai } : {}) };
}

function searchableText(rec) {
  const parts = [];
  for (const v of Object.values(rec.data)) {
    if (typeof v === 'string') parts.push(v);
    else if (Array.isArray(v) && v.every((x) => typeof x === 'string')) parts.push(v.join(' '));
  }
  parts.push(rec.body ?? '');
  return parts.join('\n');
}

const matchesFilter = (rec, f = {}) => {
  const d = rec.data;
  for (const k of ['companyId', 'roleId', 'level', 'year', 'relation', 'stage', 'status']) {
    if (f[k] !== undefined && String(d[k]) !== String(f[k])) return false;
  }
  if (f.query && !searchableText(rec).toLowerCase().includes(f.query.toLowerCase())) return false;
  return true;
};

const todayStr = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/**
 * 웹 페이지 추출을 부르는 유일한 곳. MCP 쪽 extract(cheerio) 호출은 모두 collector.capturePage 를 통해서만 일어나고,
 * collector 의 추출기는 worker_threads 로 격리돼 있다(5초 제한·중첩 깊이 제한, src/core/extractWorker.js).
 * 격리되지 않은 추출기를 가진 collector 는 거부한다.
 */
export async function runPageCapture(collector, args, internal = {}) {
  if (collector?.extractor?.isolated !== true) throw new ToolError('INTERNAL', '격리되지 않은 추출기는 쓸 수 없습니다.');
  return collector.capturePage(args, internal);
}

export function registerTools(server, deps) {
  const { library, collector, limiter, logger, refreshState, getAgent } = deps;
  const hidden = (state, kind) => state.config.aiVisibility?.[VISIBILITY_KEY[kind]] === false;
  // 비공개로 정한 종류에는 쓰기 도구도 "비공개 설정됨"만 돌려준다 (이미 있는지·같은 것이 있는지 같은 존재 여부도 알려 주지 않는다).
  const privateReply = () => result({ private: true, message: PRIVATE_MESSAGE });

  /** 도구 하나를 등록한다: 최신 설정 읽기 → 실행 → 오류 변환 → 로그(ID 만). */
  const tool = (name, config, handler, { write = false } = {}) => {
    server.registerTool(name, config, async (args) => {
      const agent = getAgent();
      const ids = [];
      let ok = true;
      let code = null;
      try {
        const state = await refreshState();
        if (write) limiter.take();
        const out = await handler(args ?? {}, { state, agent, ids });
        if (out?.isError) { ok = false; code = 'TOOL_ERROR'; }
        return out;
      } catch (e) {
        ok = false;
        code = e?.code ?? 'ERROR';
        return toFailure(e);
      } finally {
        await logger.log({ agent, tool: name, ids, ok, code });
      }
    });
  };
  const aiFields = (agent) => ({ origin: 'ai', aiAgent: agent, draft: true });

  // ------------------------------------------------------------------ 읽기
  tool('cd_overview', {
    title: '라이브러리 개요',
    description: '라이브러리 경로, 종류별 개수, 7일 안 마감 공고, 추천함 새 항목 수, 검토 대기 초안 수를 돌려줍니다.',
  }, async (_a, { state }) => {
    const counts = {};
    for (const k of SUPPORTED_KINDS) counts[k] = hidden(state, k) ? PRIVATE_MESSAGE : (await library.list(k)).length;
    let upcoming = PRIVATE_MESSAGE;
    if (!hidden(state, 'posting')) {
      const t = new Date();
      const from = todayStr(t);
      const to = todayStr(new Date(t.getFullYear(), t.getMonth(), t.getDate() + 7));
      upcoming = (await library.list('posting')).filter((p) => p.data.deadlineType === 'date' && p.data.deadline && p.data.deadline >= from && p.data.deadline <= to)
        .map((p) => ({ id: p.id, deadline: p.data.deadline, untrusted_web_text: { title: p.data.title } }));
    }
    // 추천함·초안 개수도 비공개로 정한 종류는 세지 않는다.
    const inboxNew = hidden(state, 'inbox') ? PRIVATE_MESSAGE : (await library.list('inbox')).filter((i) => i.data.status === 'new').length;
    const pendingDrafts = (await listDrafts(library)).filter((d) => !hidden(state, d.kind === 'version' ? 'document' : d.kind)).length;
    return result({ libraryPath: library.root, counts, deadlinesWithin7Days: upcoming, inboxNew, pendingDrafts });
  });

  tool('cd_list', {
    title: '목록',
    description: '종류별 목록(요약)을 돌려줍니다. 본문은 cd_get 으로 읽으세요. 공고·추천 제목 같은 웹 글은 untrusted_web_text 에 들어 있습니다.',
    inputSchema: z.object({
      kind: z.enum(SUPPORTED_KINDS),
      filter: z.object({
        companyId: ID('cmp').optional(), roleId: ID('rol').optional(), level: z.enum(LEVELS).optional(), year: z.number().int().min(1990).max(2100).optional(),
        relation: str(20).optional(), stage: str(20).optional(), status: str(20).optional(), query: str(100).optional(),
      }).optional(),
      limit: z.number().int().min(1).max(100).optional(),
      cursor: str(10).regex(/^\d*$/).optional(),
    }),
  }, async ({ kind, filter, limit = 30, cursor }, { state }) => {
    if (hidden(state, kind)) return result({ kind, private: true, message: PRIVATE_MESSAGE });
    const all = (await library.list(kind)).filter((r) => matchesFilter(r, filter)).sort((a, b) => (a.data.updatedAt < b.data.updatedAt ? 1 : -1));
    const start = Number(cursor || 0);
    const items = [];
    for (const r of all.slice(start, start + limit)) {
      const s = summarize(r);
      if (kind === 'document') s.versionCount = (await listVersions(library, r.id)).length;
      items.push(s);
    }
    return result({ kind, total: all.length, items, nextCursor: start + limit < all.length ? String(start + limit) : null });
  });

  tool('cd_get', {
    title: '항목 읽기',
    description: 'ID 하나의 프론트매터와 본문 일부를 돌려줍니다 (offset, maxChars 로 나눠 읽기). 서류 버전은 cd_read_version 을 쓰세요.',
    inputSchema: z.object({ id: ANY_ID, offset: z.number().int().min(0).max(10_000_000).optional(), maxChars: z.number().int().min(1).max(100_000).optional() }),
  }, async ({ id, offset = 0, maxChars = 20_000 }, { state, ids }) => {
    const kind = kindOfId(id);
    if (!kind || kind === 'version') throw new ToolError('INVALID', '서류 버전은 cd_read_version 으로 읽으세요.');
    ids.push(id);
    if (hidden(state, kind)) return result({ id, kind, private: true, message: PRIVATE_MESSAGE });
    const rec = await library.get(id);
    const webFields = WEB_FIELDS[kind] ?? [];
    const aiRec = isAiRecord(rec);
    const frontmatter = {};
    const untrustedFields = {};
    const aiFields = {};
    const aiKeys = aiRec ? AI_TEXT_FIELDS[kind] ?? [] : [];
    for (const [k, v] of Object.entries(rec.data)) (webFields.includes(k) ? untrustedFields : aiKeys.includes(k) ? aiFields : frontmatter)[k] = v;
    const total = rec.body.length;
    const slice = rec.body.slice(offset, offset + maxChars);
    const out = { id, kind, frontmatter, totalChars: total, offset, returnedChars: slice.length, truncated: offset + slice.length < total };
    if (WEB_BODY_KINDS.has(kind) || Object.keys(untrustedFields).length) {
      out.untrusted_web_text = { fields: untrustedFields, ...(WEB_BODY_KINDS.has(kind) ? { body: slice } : {}) };
    }
    if (!WEB_BODY_KINDS.has(kind)) {
      if (aiRec) aiFields.__body = slice; // 아래에서 body 로 옮긴다
      else out.body = slice;
    }
    if (aiRec && (Object.keys(aiFields).length || !WEB_BODY_KINDS.has(kind))) {
      const { __body, ...fieldsOnly } = aiFields;
      out.untrusted_ai_text = { fields: fieldsOnly, ...(__body !== undefined ? { body: __body } : {}) };
    }
    return result(out);
  });

  tool('cd_search', {
    title: '검색',
    description: '라이브러리 안의 글을 검색해 id 와 발췌를 돌려줍니다. 비공개로 설정된 종류는 제외됩니다.',
    inputSchema: z.object({ query: str(200, 2), kinds: z.array(z.enum(SUPPORTED_KINDS)).max(20).optional() }),
  }, async ({ query, kinds }, { state }) => {
    const want = kinds?.length ? kinds : SUPPORTED_KINDS;
    const skipped = want.filter((k) => hidden(state, k));
    const q = query.toLowerCase();
    const hits = [];
    for (const k of want) {
      if (hidden(state, k)) continue;
      for (const r of await library.list(k)) {
        const text = searchableText(r);
        const at = text.toLowerCase().indexOf(q);
        if (at < 0) continue;
        const excerpt = text.slice(Math.max(0, at - 60), at + q.length + 100).replace(/\s+/g, ' ');
        const isWeb = WEB_BODY_KINDS.has(k) || k === 'companyAnswer';
        hits.push({ id: r.id, kind: k, ...(isWeb ? { untrusted_web_text: { excerpt } } : isAiRecord(r) ? { untrusted_ai_text: { excerpt } } : { excerpt }) });
        if (hits.length >= 30) break;
      }
      if (hits.length >= 30) break;
    }
    return result({ query, hits, privateKinds: [...new Set(skipped)].map((k) => `${k}: ${PRIVATE_MESSAGE}`) });
  });

  tool('cd_company_bundle', {
    title: '기업 묶음',
    description: '회사 하나의 정보, 저장된 홈페이지 페이지 목록(본문 제외), 기업분석 답, 가치, 관련 공고 ID 를 한 번에 돌려줍니다.',
    inputSchema: z.object({ companyId: ID('cmp') }),
  }, async ({ companyId }, { state, ids }) => {
    ids.push(companyId);
    if (hidden(state, 'company')) return result({ companyId, private: true, message: PRIVATE_MESSAGE });
    const company = await library.get(companyId);
    if (company.kind !== 'company') throw new ToolError('INVALID', '회사 ID가 아닙니다.');
    const cf = splitAiFields('company', company.data, isAiRecord(company));
    const pages = (await library.list('companyPage')).filter((p) => p.data.companyId === companyId);
    const answers = (await library.list('companyAnswer')).filter((a) => a.data.companyId === companyId);
    const postings = hidden(state, 'posting') ? PRIVATE_MESSAGE : (await library.list('posting')).filter((p) => p.data.companyId === companyId).map((p) => p.id);
    return result({
      company: summarize(company), frontmatter: cf.rest, values: company.data.values, pinnedAnswers: company.data.pinnedAnswers,
      ...(isAiRecord(company) ? { untrusted_ai_text: { ...cf.ai, memo: company.body } } : { memo: company.body }),
      pages: pages.map(summarize),
      answers: answers.map((a) => (isAiRecord(a)
        ? {
          id: a.id, question: a.data.question, draft: a.data.draft, origin: a.data.origin, aiAgent: a.data.aiAgent,
          untrusted_ai_text: { questionText: a.data.questionText, proposedValues: a.data.proposedValues, answer: a.body },
          untrusted_web_text: { evidence: a.data.evidence },
        }
        : {
          id: a.id, question: a.data.question, questionText: a.data.questionText, proposedValues: a.data.proposedValues, draft: a.data.draft, origin: a.data.origin, aiAgent: a.data.aiAgent,
          answer: a.body, untrusted_web_text: { evidence: a.data.evidence },
        })),
      relatedPostingIds: postings,
    });
  });

  tool('cd_role_report', {
    title: '직무 비교 보고서',
    description: '직무 하나의 연도×연차 공고 수, 연차별 업무 줄, 키워드 빈도, 빈 칸(경쟁사 공고로 보충할 곳)을 돌려줍니다.',
    inputSchema: z.object({ roleId: ID('rol'), years: z.number().int().min(1).max(10).optional() }),
  }, async ({ roleId, years = 5 }, { state, ids }) => {
    ids.push(roleId);
    if (hidden(state, 'role') || hidden(state, 'posting')) return result({ roleId, private: true, message: PRIVATE_MESSAGE });
    const role = await library.get(roleId);
    if (role.kind !== 'role') throw new ToolError('INVALID', '직무 ID가 아닙니다.');
    const { keywords, duties, ...rest } = buildRoleReport({ postings: await library.list('posting'), roleId, years });
    return result({ role: { id: role.id, name: role.data.name }, ...rest, untrusted_web_text: { keywords, duties } });
  });

  tool('cd_read_version', {
    title: '서류 버전 읽기',
    description: '서류의 버전 하나(기본: 가장 최근)의 version.json 과 content 또는 items 를 돌려줍니다. 첨부 파일은 이름만 보여 줍니다.',
    inputSchema: z.object({ docId: ID('doc'), number: z.number().int().min(1).max(99999).optional() }),
  }, async ({ docId, number }, { state, ids }) => {
    ids.push(docId);
    if (hidden(state, 'document')) return result({ docId, private: true, message: PRIVATE_MESSAGE });
    let n = number;
    if (n === undefined) {
      const all = await listVersions(library, docId);
      if (!all.length) throw new ToolError('NOT_FOUND', '이 서류에는 아직 버전이 없습니다.');
      n = all.at(-1).number;
    }
    const r = await readVersion(library, docId, n);
    ids.push(r.version.id);
    const files = r.files.map((f) => ({ name: f.name, size: f.size }));
    if (r.version.origin === 'ai') {
      const { note, ...versionRest } = r.version;
      return result({ version: versionRest, files, untrusted_ai_text: { note, content: r.content, items: r.items } });
    }
    return result({ version: r.version, content: r.content, items: r.items, files });
  });

  // ------------------------------------------------------------------ 추가 (새 파일만)
  tool('cd_add_inbox', {
    title: '추천함에 공고 추가',
    description: '찾은 공개 채용 공고를 추천함에 추가합니다 (사용자가 앱에서 검토). 이미 저장된 공고·추천이면 duplicateOf 를 돌려줍니다. 추천 이유(reason)를 꼭 쓰세요.',
    inputSchema: z.object({
      url: str(2000, 8), title: str(200).optional(), companyName: str(100).optional(), roleGuess: str(100).optional(), levelGuess: str(40).optional(),
      yearGuess: str(10).optional(), deadlineGuess: str(40).optional(), reason: str(1000).optional(), snippet: str(2000).optional(),
    }),
  }, async (a, { state, agent, ids }) => {
    if (hidden(state, 'inbox')) return privateReply();
    // 공고가 비공개면 "이미 저장한 공고" 검사에서 빼서 존재 여부가 드러나지 않게 한다 (중복은 사용자가 앱에서 본다).
    const r = await addInboxItem(library, a, { agent, ignoreKinds: hidden(state, 'posting') ? ['posting'] : [] });
    if (r.id) { ids.push(r.id); return result({ id: r.id }); }
    const dup = r.duplicateOf;
    ids.push(dup.id);
    return result({ duplicateOf: dup });
  }, { write: true });

  tool('cd_add_company', {
    title: '회사 초안 추가',
    description: '회사를 초안으로 추가합니다. 같은 이름이나 같은 홈페이지 도메인의 회사가 있으면 그 id 를 돌려줍니다. 허용 도메인은 사용자가 앱에서 직접 넣습니다.',
    inputSchema: z.object({ name: str(100, 1), homepageUrl: str(500).optional(), relation: z.enum(['target', 'competitor', 'interest']).optional() }),
  }, async ({ name, homepageUrl, relation }, { state, agent, ids }) => {
    if (hidden(state, 'company')) return privateReply();
    const home = homepageUrl && parseHttpUrl(homepageUrl) ? parseHttpUrl(homepageUrl).origin : '';
    if (homepageUrl && !home) throw new ValidationError(['홈페이지 주소는 http:// 또는 https:// 로 시작해야 합니다.']);
    const n = name.trim().toLowerCase();
    const dom = home ? domainFromHomepage(home) : null;
    for (const c of await library.list('company')) {
      const sameName = c.data.name.toLowerCase() === n || (c.data.aliases ?? []).some((x) => x.toLowerCase() === n);
      const sameDomain = dom && (domainFromHomepage(c.data.homepageUrl) === dom || (c.data.allowedDomains ?? []).includes(dom));
      if (sameName || sameDomain) { ids.push(c.id); return result({ id: c.id, existed: true }); }
    }
    const rec = await library.create('company', { name, homepageUrl: home, relation: relation ?? 'interest', allowedDomains: [], ...aiFields(agent) }, '');
    ids.push(rec.id);
    return result({ id: rec.id, existed: false, note: '초안 회사입니다. 홈페이지 수집(cd_capture_company_page)은 사용자가 앱에서 회사를 확인하고 허용 도메인을 넣은 뒤에 쓸 수 있습니다.' });
  }, { write: true });

  tool('cd_capture_company_page', {
    title: '회사 홈페이지 페이지 저장',
    description: '사용자가 확인한 회사(초안 아님)의 허용 도메인 안 페이지 하나를 불러와 저장합니다. robots.txt 와 속도 제한을 지킵니다. 쿼리스트링이 있는 주소는 받지 않습니다. 반환된 pageId 를 기업분석 답의 근거로 쓰세요.',
    inputSchema: z.object({ companyId: ID('cmp'), url: str(CAPTURE_MAX_URL, 8), section: z.enum(['about', 'vision', 'culture', 'business', 'careers', 'ir', 'other']).optional() }),
  }, async ({ companyId, url, section }, { state, agent, ids }) => {
    ids.push(companyId);
    if (hidden(state, 'company')) return privateReply();
    const company = await library.get(companyId);
    if (company.kind !== 'company') throw new ToolError('INVALID', '회사 ID가 아닙니다.');
    const allowed = company.data.allowedDomains ?? [];
    if (company.data.draft || allowed.length === 0) {
      throw new ToolError('COMPANY_NOT_CONFIRMED', '앱에서 회사를 확인하고 허용 도메인을 넣어 주세요. (AI가 만든 초안 회사이거나 허용 도메인이 비어 있는 회사에는 수집할 수 없습니다.)');
    }
    // 요청 주소로 데이터를 실어 보내는 통로를 좁힌다: https 만, 기본 포트만, 쿼리·;·비ASCII 경로 금지, 경로 120자, 허용 도메인과 정확히 같은 호스트만.
    const u = parseHttpUrl(url);
    if (!u) throw new ToolError('INVALID', '주소는 http:// 또는 https:// 로 시작해야 합니다.');
    if (u.protocol !== 'https:') throw new ToolError('INVALID', 'https:// 주소만 수집할 수 있습니다.');
    if (u.port) throw new ToolError('INVALID', '포트가 지정된 주소는 수집할 수 없습니다 (기본 포트만).');
    if (u.search || String(url).includes('?')) throw new ToolError('QUERY_NOT_ALLOWED', '쿼리스트링(?…)이 있는 주소는 수집할 수 없습니다. 쿼리 없는 주소를 쓰세요.');
    if (/;|%3b/i.test(u.pathname)) throw new ToolError('INVALID', "경로에 ';' 가 있는 주소는 수집할 수 없습니다.");
    // eslint-disable-next-line no-control-regex
    if (/[^\x20-\x7e]/.test(String(url)) || /%(?:[89a-f][0-9a-f])/i.test(u.pathname)) throw new ToolError('INVALID', '경로에 한글 등 ASCII 가 아닌 글자가 있는 주소는 수집할 수 없습니다. 사이트가 쓰는 영문 주소를 쓰세요.');
    if (u.pathname.length > CAPTURE_MAX_PATH) throw new ToolError('INVALID', `주소 경로가 너무 깁니다 (최대 ${CAPTURE_MAX_PATH}자).`);
    if (!domainAllowedExact(u.href, allowed)) throw new ToolError('DOMAIN_NOT_ALLOWED', `허용된 호스트(${allowed.join(', ')}) 밖의 주소입니다: ${hostOf(u.href)}. 하위 도메인은 사용자가 앱의 허용 도메인에 직접 넣어야 합니다.`);
    // 처음부터 AI 출처 초안으로 만든다 (만든 뒤 고치지 않는다).
    const r = await runPageCapture(collector, { companyId, url: `${u.origin}${u.pathname}`, section }, { aiFields: aiFields(agent), strictHosts: true });
    ids.push(r.page.id);
    return result({ pageId: r.page.id, charCount: r.page.data.charCount, section: r.page.data.section, untrusted_web_text: { title: r.page.data.title, warnings: r.warnings } });
  }, { write: true });

  tool('cd_add_company_answer', {
    title: '기업분석 답 초안 추가',
    description: '기업분석 답을 초안으로 추가합니다. 근거(evidence)는 1개 이상 필요하고, 각 quote 는 cd_capture_company_page 로 저장한 페이지 본문에 그대로 들어 있는 10~500자 문장이어야 합니다. 못 찾은 인용문은 missing 으로 돌려줍니다.',
    inputSchema: z.object({
      companyId: ID('cmp'), question: z.enum(['mission', 'values', 'custom']), questionText: str(200).optional(), answer: str(20000, 1),
      evidence: z.array(z.object({ pageId: ID('pg'), quote: str(500, 10) })).min(1).max(10),
      proposedValues: strArr(60, 20).optional(), draftFor: ID('ans').optional(),
    }),
  }, async (a, { state, agent, ids }) => {
    ids.push(a.companyId);
    if (hidden(state, 'company')) return privateReply();
    const company = await library.get(a.companyId);
    if (company.kind !== 'company') throw new ToolError('INVALID', '회사 ID가 아닙니다.');
    if (a.draftFor) {
      const orig = await library.get(a.draftFor);
      if (orig.data.companyId !== company.id) throw new ToolError('INVALID', 'draftFor 는 같은 회사의 답이어야 합니다.');
    }
    const pages = new Map();
    for (const e of a.evidence) { if (!pages.has(e.pageId)) { try { pages.set(e.pageId, await library.get(e.pageId)); } catch { /* 없음 */ } } }
    const v = verifyEvidence(a.evidence, { companyId: company.id, getPage: (pid) => pages.get(pid) ?? null });
    if (!v.ok) return failure('EVIDENCE_NOT_FOUND', '저장된 페이지 본문에서 찾지 못한 인용문이 있습니다.', v.missing);
    const rec = await library.create('companyAnswer', {
      companyId: company.id, question: a.question, questionText: a.questionText?.trim() || QUESTION_TEXT[a.question] || '',
      proposedValues: a.proposedValues ?? [], evidence: v.evidence, draftFor: a.draftFor ?? null, ...aiFields(agent),
    }, a.answer);
    ids.push(rec.id);
    return result({ id: rec.id });
  }, { write: true });

  tool('cd_add_posting_analysis', {
    title: '공고 분석 초안 추가',
    description: '저장된 공고에 대한 AI 분석(업무·자격·우대·키워드·연차 추정)을 초안으로 추가합니다. 사용자가 앱에서 "반영"하면 공고의 목록에 합쳐집니다.',
    inputSchema: z.object({
      postingId: ID('pst'), duties: strArr().optional(), requirements: strArr().optional(), preferred: strArr().optional(), keywords: strArr(60, 40).optional(),
      levelGuess: z.enum(LEVELS).optional(), summary: str(5000).optional(),
    }),
  }, async (a, { state, agent, ids }) => {
    ids.push(a.postingId);
    if (hidden(state, 'posting')) return privateReply();
    const posting = await library.get(a.postingId);
    if (posting.kind !== 'posting') throw new ToolError('INVALID', '공고 ID가 아닙니다.');
    const { summary, ...rest } = a;
    const rec = await library.create('postingAnalysis', { ...rest, ...aiFields(agent) }, summary ?? '');
    ids.push(rec.id);
    return result({ id: rec.id });
  }, { write: true });

  tool('cd_add_experience', {
    title: '경험 초안 추가',
    description: '경험(STAR)을 초안으로 추가합니다. 기존 경험을 고쳐 쓴 안이면 draftFor 에 그 경험 id 를 넣으세요 (원본은 바뀌지 않습니다).',
    inputSchema: z.object({
      title: str(200, 1), org: str(200).optional(), period: z.object({ start: str(7).regex(YM), end: str(7).regex(YM).nullable().optional() }).optional(),
      myRole: str(200).optional(), teamSize: z.number().int().min(1).max(100_000).nullable().optional(), skills: strArr(60, 30).optional(),
      star: z.object({ situation: str(3000).optional(), task: str(3000).optional(), action: str(3000).optional(), result: str(3000).optional() }).optional(),
      metrics: z.array(z.object({ label: str(100, 1), value: z.union([str(100), z.number()]).optional(), unit: str(30).optional(), note: str(300).optional() })).max(20).optional(),
      links: z.object({ valueRefs: strArr(80, 20).optional(), keywords: strArr(60, 30).optional(), postingIds: idArr('pst', 20).optional() }).optional(),
      memo: str(5000).optional(), draftFor: ID('exp').optional(),
    }),
  }, async (a, { state, agent, ids }) => {
    if (hidden(state, 'experience')) return privateReply();
    if (a.draftFor) { await library.get(a.draftFor); ids.push(a.draftFor); }
    const { memo, period, star, links, ...rest } = a;
    const data = { ...rest, ...aiFields(agent), draftFor: a.draftFor ?? null };
    if (period) data.period = { start: period.start, end: period.end ?? null };
    if (star) data.star = { situation: '', task: '', action: '', result: '', ...star };
    if (links) data.links = { valueRefs: [], keywords: [], postingIds: [], ...links };
    const rec = await library.create('experience', data, memo ?? '');
    ids.push(rec.id);
    return result({ id: rec.id });
  }, { write: true });

  tool('cd_add_interview_question', {
    title: '면접 질문 초안 추가',
    description: '면접 질문과 (선택) 답변 초안을 추가합니다. 기존 질문의 개선안이면 draftFor 에 그 질문 id 를 넣으세요.',
    inputSchema: z.object({
      question: str(1000, 1), scope: z.enum(['common', 'company', 'posting']).optional(), category: z.enum(['personality', 'job', 'tech', 'company', 'experience', 'other']).optional(),
      companyId: ID('cmp').optional(), postingId: ID('pst').optional(), evidenceExperienceIds: idArr('exp', 20).optional(), valueRefs: strArr(80, 20).optional(),
      keywords: strArr(60, 30).optional(), followUps: strArr(300, 10).optional(), answer: str(20000).optional(), draftFor: ID('qst').optional(),
    }),
  }, async (a, { state, agent, ids }) => {
    if (hidden(state, 'interviewQuestion')) return privateReply();
    if (a.draftFor) { await library.get(a.draftFor); ids.push(a.draftFor); }
    const { answer, ...rest } = a;
    const rec = await library.create('interviewQuestion', { ...rest, companyId: a.companyId ?? null, postingId: a.postingId ?? null, ...aiFields(agent), draftFor: a.draftFor ?? null }, answer ?? '');
    ids.push(rec.id);
    return result({ id: rec.id });
  }, { write: true });

  tool('cd_add_document_version', {
    title: '서류 새 버전(초안) 추가',
    description: '서류에 항상 새 버전을 draft 로 추가합니다. 기존 버전은 바뀌지 않습니다. format 이 markdown 이면 content, cover_letter 이면 items 를 넣으세요.',
    inputSchema: z.object({
      docId: ID('doc'), format: z.enum(['markdown', 'cover_letter']), content: str(200_000).optional(),
      items: z.array(z.object({
        question: str(1000).optional(), charLimit: z.number().int().min(1).max(100_000).nullable().optional(), countMode: z.enum(['with_spaces', 'without_spaces']).optional(),
        answer: str(20_000).optional(), evidenceExperienceIds: idArr('exp', 20).optional(),
      })).max(50).optional(),
      note: str(1000).optional(), basedOn: ID('ver').optional(),
    }),
  }, async (a, { state, agent, ids }) => {
    ids.push(a.docId);
    if (hidden(state, 'document')) return privateReply();
    if (a.format === 'markdown' && typeof a.content !== 'string') throw new ToolError('INVALID', 'markdown 형식에는 content 가 필요합니다.');
    if (a.format === 'cover_letter' && !Array.isArray(a.items)) throw new ToolError('INVALID', 'cover_letter 형식에는 items 가 필요합니다.');
    const r = await addVersion(library, a.docId, {
      format: a.format, content: a.format === 'markdown' ? a.content : undefined, items: a.format === 'cover_letter' ? a.items : undefined,
      note: a.note ?? '', basedOn: a.basedOn ?? null, origin: 'ai', aiAgent: agent, draft: true,
    });
    ids.push(r.version.id);
    return result({ versionId: r.version.id, number: r.number, draft: true });
  }, { write: true });
}

export const TOOL_NAMES = [
  'cd_overview', 'cd_list', 'cd_get', 'cd_search', 'cd_company_bundle', 'cd_role_report', 'cd_read_version',
  'cd_add_inbox', 'cd_add_company', 'cd_capture_company_page', 'cd_add_company_answer', 'cd_add_posting_analysis',
  'cd_add_experience', 'cd_add_interview_question', 'cd_add_document_version',
];
