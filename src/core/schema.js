// 엔티티 기본값·정규화·검증. 오류 메시지는 한국어.
import { KIND_TO_PREFIX, isId, parseValueRef } from './ids.js';

export const KINDS = Object.keys(KIND_TO_PREFIX);

const LEVELS = ['entry', 'junior', 'mid', 'senior', 'unknown'];
const DEADLINE_TYPES = ['date', 'rolling', 'until_filled', 'unknown'];
const POSTING_RELATIONS = ['target', 'competitor', 'reference'];
const COMPANY_RELATIONS = ['target', 'competitor', 'interest'];
const SECTIONS = ['about', 'vision', 'culture', 'business', 'careers', 'ir', 'other'];
const QUESTIONS = ['mission', 'values', 'custom'];
const SCOPES = ['common', 'company', 'posting'];
const CATEGORIES = ['personality', 'job', 'tech', 'company', 'experience', 'other'];
const DOC_KINDS = ['resume', 'cover_letter', 'portfolio'];
const STAGES = ['interested', 'preparing', 'submitted', 'doc_passed', 'interview', 'final'];
const RESULTS = ['pending', 'passed', 'failed', 'withdrawn'];
const INBOX_STATUS = ['new', 'accepted', 'dismissed'];

export const ENUMS = {
  LEVELS, DEADLINE_TYPES, POSTING_RELATIONS, COMPANY_RELATIONS, SECTIONS, QUESTIONS,
  SCOPES, CATEGORIES, DOC_KINDS, STAGES, RESULTS, INBOX_STATUS,
};

// 허용 도메인으로 쓸 수 없는 공용 접미사(최소 목록). 이런 도메인을 허용하면 아무 사이트나 수집·전송 대상이 된다.
export const PUBLIC_SUFFIXES = new Set([
  'com', 'net', 'org', 'edu', 'gov', 'io', 'dev', 'app', 'co', 'me', 'info', 'biz', 'xyz', 'site', 'online',
  'kr', 'co.kr', 'or.kr', 'ac.kr', 'go.kr', 'ne.kr', 're.kr', 'pe.kr', 'hs.kr', 'ms.kr', 'es.kr', 'sc.kr', 'mil.kr', 'seoul.kr', 'busan.kr',
  'jp', 'co.jp', 'or.jp', 'ne.jp', 'cn', 'com.cn', 'uk', 'co.uk', 'org.uk', 'us', 'eu',
  'github.io', 'githubusercontent.com', 'pages.dev', 'workers.dev', 'vercel.app', 'netlify.app', 'notion.site', 'notion.so',
  'herokuapp.com', 'web.app', 'firebaseapp.com', 'appspot.com', 'blogspot.com', 'wordpress.com', 'tistory.com',
  'amazonaws.com', 'cloudfront.net', 'azurewebsites.net', 'onrender.com', 'fly.dev', 'surge.sh', 'gitlab.io', 'wixsite.com',
  // 호스팅·사이트 빌더·터널: 하위 도메인을 아무나 만들 수 있어서 통째로 허용하면 남의 사이트까지 허용하게 된다.
  'oopy.io', 'imweb.me', 'cafe24.com', 'greetinghr.com', 'ninehire.site', 'ngrok-free.app', 'ngrok.io', 'ngrok.app', 'trycloudflare.com',
  'webflow.io', 'framer.app', 'framer.website', 'carrd.co', 'myshopify.com', 'weebly.com', 'tumblr.com',
  'blog.naver.com', 'cafe.naver.com', 'post.naver.com', 'm.blog.naver.com', 'm.cafe.naver.com', 'blog.daum.net', 'cafe.daum.net', 'brunch.co.kr',
]);

/** 허용 도메인 한 줄을 비교용으로 정리 (소문자, 앞의 *. 와 www. 제거). */
export function normalizeAllowedDomain(d) {
  return String(d ?? '').trim().toLowerCase().replace(/^\*?\./, '').replace(/^www\./, '');
}

/** 공용 접미사이거나 점이 없는 한 단어 도메인이면 true. */
export function isPublicSuffixDomain(d) {
  const n = normalizeAllowedDomain(d);
  return !n || !n.includes('.') || PUBLIC_SUFFIXES.has(n);
}

const COMMON_KEYS = ['id', 'createdAt', 'updatedAt', 'origin', 'aiAgent', 'draft', 'draftFor', 'adoptedAt', 'tags'];

const nowIso = () => new Date().toISOString();

function commonDefaults(now) {
  return {
    createdAt: now, updatedAt: now,
    origin: 'user', aiAgent: null, draft: false, draftFor: null, adoptedAt: null, tags: [],
  };
}

const strArr = () => [];
const KIND_DEFAULTS = {
  company: () => ({
    name: '', aliases: strArr(), homepageUrl: '', allowedDomains: strArr(), industry: '',
    relation: 'target', competitorOfIds: strArr(), values: [],
    pinnedAnswers: { mission: null, values: null }, careersUrl: null,
  }),
  companyPage: () => ({
    companyId: '', url: '', finalUrl: '', title: '', section: 'other', fetchedAt: null, contentHash: '', charCount: 0,
  }),
  companyAnswer: () => ({
    companyId: '', question: 'custom', questionText: '', proposedValues: [], evidence: [],
  }),
  role: () => ({ name: '', aliases: strArr() }),
  posting: () => ({
    url: '', sourceSite: '', companyId: null, companyName: '', title: '', roleId: null,
    level: 'unknown', levelText: '', year: null, postedAt: null, deadline: null, deadlineType: 'unknown',
    relation: 'target', duties: [], requirements: [], preferred: [], keywords: [],
    captureMethod: 'paste', fetchedAt: null, contentHash: '',
  }),
  postingAnalysis: () => ({
    postingId: '', duties: [], requirements: [], preferred: [], keywords: [], levelGuess: 'unknown',
  }),
  experience: () => ({
    title: '', org: '', period: { start: '', end: null }, myRole: '', teamSize: null, skills: [],
    star: { situation: '', task: '', action: '', result: '' }, metrics: [],
    links: { valueRefs: [], keywords: [], postingIds: [] },
  }),
  interviewQuestion: () => ({
    scope: 'common', companyId: null, postingId: null, category: 'other', question: '',
    evidenceExperienceIds: [], valueRefs: [], keywords: [], followUps: [],
    practice: { count: 0, lastAt: null }, confidence: null,
  }),
  document: () => ({ kind: 'resume', title: '', baseDocId: null, postingId: null }),
  version: () => ({
    docId: '', number: 0, format: 'markdown', files: [], note: '', basedOn: null, submitted: false,
  }),
  application: () => ({
    postingId: '', companyId: null, stage: 'interested', result: 'pending', deadline: null,
    submittedAt: null, submittedVersionIds: [], events: [], interviews: [],
  }),
  inbox: () => ({
    url: '', normalizedUrl: '', title: '', companyName: '', companyId: null, roleGuess: '', levelGuess: '',
    yearGuess: '', deadlineGuess: '', reason: '', sourceAgent: '', status: 'new', acceptedPostingId: null, decidedAt: null,
  }),
};

/** 새 엔티티의 기본값(공통 필드 포함, id 제외)에 입력을 덮어쓴 객체. */
export function withDefaults(kind, input = {}, now = nowIso()) {
  if (!KIND_DEFAULTS[kind]) throw new Error(`알 수 없는 종류: ${kind}`);
  return { ...commonDefaults(now), ...KIND_DEFAULTS[kind](), ...input };
}

const isStr = (v) => typeof v === 'string';
const isIso = (v) => isStr(v) && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(v);
const isDate = (v) => isStr(v) && /^\d{4}-\d{2}-\d{2}$/.test(v);
const isStrArr = (v) => Array.isArray(v) && v.every(isStr);
const isIdArr = (v, p) => Array.isArray(v) && v.every((x) => isId(x, p));

const MAX = { short: 300, text: 20000 };

/**
 * 정규화: 문자열 줄바꿈 정리, 앞뒤 공백 제거, 배열 안 빈 문자열·중복 제거, 키워드 소문자.
 * 입력 객체는 건드리지 않고 새 객체를 돌려준다.
 */
export function normalize(kind, data) {
  const out = { ...data };
  const clean = (v) => (isStr(v) ? v.replace(/\r\n?/g, '\n').trim() : v);
  const uniq = (arr) => [...new Set(arr.map(clean).filter((x) => isStr(x) && x.length > 0))];
  for (const [k, v] of Object.entries(out)) {
    if (isStr(v)) out[k] = clean(v);
    else if (isStrArr(v)) out[k] = uniq(v);
  }
  if (Array.isArray(out.tags)) out.tags = uniq(out.tags);
  if (kind === 'posting' || kind === 'postingAnalysis' || kind === 'interviewQuestion') {
    if (Array.isArray(out.keywords)) out.keywords = [...new Set(out.keywords.map((x) => String(x).trim().toLowerCase()).filter(Boolean))];
  }
  if (kind === 'company' && isStr(out.homepageUrl)) out.homepageUrl = out.homepageUrl.trim();
  return out;
}

function checkEnum(errors, label, v, list) {
  if (!list.includes(v)) errors.push(`${label}은(는) ${list.join(', ')} 중 하나여야 합니다.`);
}

function checkLen(errors, label, v, max = MAX.short) {
  if (isStr(v) && v.length > max) errors.push(`${label}이(가) 너무 깁니다 (최대 ${max}자).`);
}

/** 검증. 오류 문자열 배열을 돌려준다(비어 있으면 통과). */
export function validate(kind, data) {
  const e = [];
  if (!KIND_DEFAULTS[kind]) return [`알 수 없는 종류: ${kind}`];
  if (!data || typeof data !== 'object') return ['데이터가 객체가 아닙니다.'];
  const prefix = KIND_TO_PREFIX[kind];
  if (!isId(data.id, prefix)) e.push(`id가 올바르지 않습니다 (${prefix}_YYYYMMDD_xxxxxxxx 형식).`);
  if (!isIso(data.createdAt)) e.push('createdAt은 ISO 날짜 문자열이어야 합니다.');
  if (!isIso(data.updatedAt)) e.push('updatedAt은 ISO 날짜 문자열이어야 합니다.');
  checkEnum(e, 'origin', data.origin, ['user', 'ai']);
  if (data.aiAgent !== null && !isStr(data.aiAgent)) e.push('aiAgent는 문자열 또는 null이어야 합니다.');
  if (typeof data.draft !== 'boolean') e.push('draft는 true/false여야 합니다.');
  if (data.draftFor !== null && !isId(data.draftFor)) e.push('draftFor는 ID 또는 null이어야 합니다.');
  if (data.adoptedAt !== null && !isIso(data.adoptedAt)) e.push('adoptedAt은 ISO 날짜 또는 null이어야 합니다.');
  if (!isStrArr(data.tags)) e.push('tags는 문자열 목록이어야 합니다.');

  switch (kind) {
    case 'company':
      if (!isStr(data.name) || !data.name.trim()) e.push('회사 이름을 입력하세요.');
      checkLen(e, '회사 이름', data.name);
      checkEnum(e, 'relation', data.relation, COMPANY_RELATIONS);
      if (!isStrArr(data.aliases)) e.push('aliases는 문자열 목록이어야 합니다.');
      if (!isStrArr(data.allowedDomains)) e.push('allowedDomains는 문자열 목록이어야 합니다.');
      else {
        const bad = data.allowedDomains.filter(isPublicSuffixDomain);
        if (bad.length) e.push(`허용 도메인에 쓸 수 없는 값이 있습니다 (${bad.slice(0, 3).join(', ')}): 회사 고유 도메인(예: example.com)을 넣으세요.`);
      }
      if (!isIdArr(data.competitorOfIds, 'cmp')) e.push('competitorOfIds는 회사 ID 목록이어야 합니다.');
      if (!Array.isArray(data.values) || !data.values.every((v) => v && isStr(v.key) && /^[a-z0-9_-]{1,40}$/.test(v.key) && isStr(v.label))) {
        e.push('values는 {key,label,answerId} 목록이어야 하고 key는 영소문자·숫자·_-만 쓸 수 있습니다.');
      }
      if (data.homepageUrl && !/^https?:\/\//i.test(data.homepageUrl)) e.push('홈페이지 주소는 http:// 또는 https:// 로 시작해야 합니다.');
      break;
    case 'companyPage':
      if (!isId(data.companyId, 'cmp')) e.push('companyId가 올바르지 않습니다.');
      checkEnum(e, 'section', data.section, SECTIONS);
      break;
    case 'companyAnswer':
      if (!isId(data.companyId, 'cmp')) e.push('companyId가 올바르지 않습니다.');
      checkEnum(e, 'question', data.question, QUESTIONS);
      if (!Array.isArray(data.evidence)) e.push('evidence는 목록이어야 합니다.');
      else {
        for (const ev of data.evidence) {
          if (!ev || !isId(ev.pageId, 'pg')) e.push('근거의 pageId가 올바르지 않습니다.');
          else if (!isStr(ev.quote) || ev.quote.length < 10 || ev.quote.length > 500) e.push('근거 인용문은 10~500자여야 합니다.');
        }
        if (data.origin === 'ai' && data.evidence.length < 1) e.push('AI가 쓴 답에는 근거가 1개 이상 필요합니다.');
      }
      break;
    case 'role':
      if (!isStr(data.name) || !data.name.trim()) e.push('직무 이름을 입력하세요.');
      break;
    case 'posting':
      checkEnum(e, 'level', data.level, LEVELS);
      checkEnum(e, 'deadlineType', data.deadlineType, DEADLINE_TYPES);
      checkEnum(e, 'relation', data.relation, POSTING_RELATIONS);
      checkEnum(e, 'captureMethod', data.captureMethod, ['url', 'paste', 'inbox']);
      if (data.deadline !== null && !isDate(data.deadline)) e.push('마감일은 YYYY-MM-DD 형식이어야 합니다.');
      if (data.year !== null && !(Number.isInteger(data.year) && data.year >= 1990 && data.year <= 2100)) e.push('연도가 올바르지 않습니다.');
      if (data.roleId !== null && !isId(data.roleId, 'rol')) e.push('roleId가 올바르지 않습니다.');
      if (data.companyId !== null && !isId(data.companyId, 'cmp')) e.push('companyId가 올바르지 않습니다.');
      for (const k of ['duties', 'requirements', 'preferred', 'keywords']) if (!isStrArr(data[k])) e.push(`${k}는 문자열 목록이어야 합니다.`);
      break;
    case 'postingAnalysis':
      if (!isId(data.postingId, 'pst')) e.push('postingId가 올바르지 않습니다.');
      checkEnum(e, 'levelGuess', data.levelGuess, LEVELS);
      break;
    case 'experience':
      if (!isStr(data.title) || !data.title.trim()) e.push('경험 제목을 입력하세요.');
      if (!data.period || typeof data.period !== 'object') e.push('기간 정보가 없습니다.');
      else {
        const ok = (v) => v === '' || /^\d{4}-(0[1-9]|1[0-2])$/.test(v);
        if (!ok(data.period.start)) e.push('시작 시기는 YYYY-MM 형식이어야 합니다.');
        if (data.period.end !== null && !ok(data.period.end)) e.push('끝 시기는 YYYY-MM 형식이어야 합니다.');
      }
      if (!data.star || !['situation', 'task', 'action', 'result'].every((k) => isStr(data.star[k]))) e.push('STAR 네 칸이 모두 문자열이어야 합니다.');
      if (data.links && Array.isArray(data.links.valueRefs) && !data.links.valueRefs.every((r) => parseValueRef(r))) e.push('회사 가치 연결 형식이 올바르지 않습니다.');
      if (!data.links || !isStrArr(data.links.keywords ?? []) || !isIdArr(data.links.postingIds ?? [], 'pst')) e.push('경험의 키워드·공고 연결 형식이 올바르지 않습니다.');
      if (!Array.isArray(data.metrics) || !data.metrics.every((m) => m && typeof m === 'object' && isStr(m.label) && m.label.trim())) e.push('수치 성과는 이름(label)이 있는 항목 목록이어야 합니다.');
      if (data.teamSize !== null && !(Number.isInteger(data.teamSize) && data.teamSize >= 1 && data.teamSize <= 100000)) e.push('팀 규모는 1 이상의 정수여야 합니다.');
      if (!isStrArr(data.skills)) e.push('skills는 문자열 목록이어야 합니다.');
      checkLen(e, '경험 제목', data.title);
      break;
    case 'interviewQuestion':
      checkEnum(e, 'scope', data.scope, SCOPES);
      checkEnum(e, 'category', data.category, CATEGORIES);
      if (!isStr(data.question) || !data.question.trim()) e.push('질문을 입력하세요.');
      if (data.confidence !== null && !(Number.isInteger(data.confidence) && data.confidence >= 1 && data.confidence <= 5)) e.push('자신감은 1~5 정수여야 합니다.');
      if (data.companyId !== null && !isId(data.companyId, 'cmp')) e.push('companyId가 올바르지 않습니다.');
      if (data.postingId !== null && !isId(data.postingId, 'pst')) e.push('postingId가 올바르지 않습니다.');
      if (data.scope === 'company' && data.companyId === null) e.push('회사 질문에는 회사를 골라야 합니다.');
      if (data.scope === 'posting' && data.postingId === null) e.push('공고 질문에는 공고를 골라야 합니다.');
      if (!isIdArr(data.evidenceExperienceIds, 'exp')) e.push('근거 경험 연결이 올바르지 않습니다.');
      if (!Array.isArray(data.valueRefs) || !data.valueRefs.every((r) => parseValueRef(r))) e.push('회사 가치 연결 형식이 올바르지 않습니다.');
      if (!isStrArr(data.followUps)) e.push('꼬리 질문은 문자열 목록이어야 합니다.');
      if (!data.practice || !Number.isInteger(data.practice.count) || data.practice.count < 0 || (data.practice.lastAt !== null && !isIso(data.practice.lastAt))) e.push('연습 기록이 올바르지 않습니다.');
      checkLen(e, '질문', data.question, 1000);
      break;
    case 'document':
      checkEnum(e, 'kind', data.kind, DOC_KINDS);
      if (!isStr(data.title) || !data.title.trim()) e.push('문서 제목을 입력하세요.');
      checkLen(e, '문서 제목', data.title);
      if (data.baseDocId !== null && !isId(data.baseDocId, 'doc')) e.push('baseDocId가 올바르지 않습니다.');
      if (data.postingId !== null && !isId(data.postingId, 'pst')) e.push('postingId가 올바르지 않습니다.');
      break;
    case 'version':
      if (!isId(data.docId, 'doc')) e.push('docId가 올바르지 않습니다.');
      checkEnum(e, 'format', data.format, ['markdown', 'cover_letter', 'file']);
      if (!Number.isInteger(data.number) || data.number < 1) e.push('버전 번호가 올바르지 않습니다.');
      if (data.basedOn !== null && !isId(data.basedOn, 'ver')) e.push('basedOn이 올바르지 않습니다.');
      if (typeof data.submitted !== 'boolean') e.push('submitted는 true/false여야 합니다.');
      if (!Array.isArray(data.files) || !data.files.every((f) => f && isStr(f.name) && Number.isInteger(f.size) && /^[0-9a-f]{64}$/.test(f.sha256 ?? ''))) e.push('첨부 파일 목록이 올바르지 않습니다.');
      checkLen(e, '버전 메모', data.note, 1000);
      break;
    case 'application':
      if (!isId(data.postingId, 'pst')) e.push('postingId가 올바르지 않습니다.');
      checkEnum(e, 'stage', data.stage, STAGES);
      checkEnum(e, 'result', data.result, RESULTS);
      if (data.companyId !== null && !isId(data.companyId, 'cmp')) e.push('companyId가 올바르지 않습니다.');
      if (data.deadline !== null && !isDate(data.deadline)) e.push('마감일은 YYYY-MM-DD 형식이어야 합니다.');
      if (data.submittedAt !== null && !isIso(data.submittedAt)) e.push('submittedAt은 ISO 날짜 또는 null이어야 합니다.');
      if (!isIdArr(data.submittedVersionIds, 'ver')) e.push('제출 버전 목록이 올바르지 않습니다.');
      if (!Array.isArray(data.events) || !data.events.every((ev) => ev && STAGES.includes(ev.stage) && isIso(ev.at))) e.push('단계 기록(events)이 올바르지 않습니다.');
      if (!Array.isArray(data.interviews)) e.push('interviews는 목록이어야 합니다.');
      break;
    case 'inbox':
      checkEnum(e, 'status', data.status, INBOX_STATUS);
      if (!isStr(data.url) || !/^https?:\/\//i.test(data.url)) e.push('추천 URL은 http:// 또는 https:// 여야 합니다.');
      break;
    default:
      break;
  }
  return e;
}

export { COMMON_KEYS };
