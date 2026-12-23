// 공고·홈페이지 수집과 기업분석 답 저장. Electron 을 쓰지 않아 테스트에서 가짜 fetcher 로 돌릴 수 있다.
import crypto from 'node:crypto';
import path from 'node:path';
import { extractPastedPosting, guessSection, MAX_TEXT } from '../core/extract.js';
import { isolatedExtractor } from '../core/extractWorker.js';
import { normalizeUrl, parseHttpUrl, siteName, domainAllowed, domainAllowedExact, domainFromHomepage } from '../core/urls.js';
import { verifyEvidence } from '../core/evidence.js';
import { buildRoleReport } from '../core/roleReport.js';
import { atomicWrite, sha256 } from '../core/fsutil.js';
import { ENUMS } from '../core/schema.js';
import { isId } from '../core/ids.js';

const PREVIEW_TTL_MS = 10 * 60_000;
const PREVIEW_MAX = 10;

export const QUESTION_TEXT = {
  mission: '이 회사는 무엇을 하고 싶은 회사인가?',
  values: '이 회사가 추구하는 가치는 무엇인가?',
};

class UserError extends Error {
  constructor(message, code = 'INVALID', errors) {
    super(message);
    this.code = code;
    if (errors) this.errors = errors;
  }
}

const str = (v, max = 300) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const strList = (v, maxItems = 50, maxLen = 300) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').map((x) => x.trim().slice(0, maxLen)).filter(Boolean).slice(0, maxItems) : []);
const idOrNull = (v, prefix) => (isId(v, prefix) ? v : null);

// extractor: HTML 분석기. 기본값은 worker 로 격리된 것(5초 제한·중첩 깊이 제한). 테스트만 다른 것을 넣는다.
export function createCollector({ getState, fetcher, now = () => new Date(), extractor = isolatedExtractor }) {
  const previews = new Map();
  const lib = () => getState().library;
  const boundaries = () => getState().config.levelBoundaries;

  function remember(entry) {
    const token = crypto.randomBytes(9).toString('hex');
    previews.set(token, { ...entry, at: Date.now() });
    while (previews.size > PREVIEW_MAX) previews.delete(previews.keys().next().value);
    return token;
  }
  function recall(token) {
    if (!token) return null;
    const e = previews.get(token);
    if (!e) return null;
    if (Date.now() - e.at > PREVIEW_TTL_MS) { previews.delete(token); return null; }
    return e;
  }

  async function findDuplicate(urls) {
    const set = new Set(urls.map((u) => normalizeUrl(u)).filter(Boolean));
    if (!set.size) return null;
    for (const p of await lib().list('posting')) {
      if (p.data.url && set.has(normalizeUrl(p.data.url))) return { kind: 'posting', id: p.id, title: p.data.title };
    }
    for (const i of await lib().list('inbox')) {
      if (i.data.status === 'new' && (set.has(i.data.normalizedUrl) || set.has(normalizeUrl(i.data.url)))) return { kind: 'inbox', id: i.id, title: i.data.title };
    }
    return null;
  }

  async function matchCompany(name) {
    const n = str(name).toLowerCase();
    if (!n) return null;
    for (const c of await lib().list('company')) {
      if (c.data.name.toLowerCase() === n || (c.data.aliases ?? []).some((a) => a.toLowerCase() === n)) return c.id;
    }
    return null;
  }

  const previewShape = async (ex, extra) => ({
    ...extra,
    preview: { ...ex },
    companyId: await matchCompany(ex.companyName),
  });

  async function previewUrl(url) {
    if (!parseHttpUrl(url)) throw new UserError('주소는 http:// 또는 https:// 로 시작해야 합니다.');
    const res = await fetcher.fetchText(url);
    const ex = await extractor.posting(res.html, { url: res.finalUrl, now: now(), boundaries: boundaries() });
    const duplicateOf = await findDuplicate([url, res.finalUrl]);
    const token = remember({ html: res.html, url: res.finalUrl, fetchedAt: now().toISOString() });
    return previewShape(ex, { token, url: res.finalUrl, duplicateOf, captureMethod: 'url' });
  }

  async function previewPaste({ text, title, companyName, url } = {}) {
    const t = typeof text === 'string' ? text : '';
    if (t.trim().length < 20) throw new UserError('붙여넣은 내용이 너무 짧습니다.');
    if (t.length > MAX_TEXT) throw new UserError('붙여넣은 내용이 너무 깁니다.');
    const u = url && parseHttpUrl(url) ? parseHttpUrl(url).href : '';
    const ex = extractPastedPosting(t, { title: str(title), companyName: str(companyName), url: u, now: now(), boundaries: boundaries() });
    const duplicateOf = u ? await findDuplicate([u]) : null;
    return previewShape(ex, { token: null, url: u, duplicateOf, captureMethod: 'paste' });
  }

  async function savePosting({ token, fields, body, allowDuplicate } = {}) {
    const f = fields && typeof fields === 'object' ? fields : {};
    const pv = recall(token);
    const text = typeof body === 'string' ? body : '';
    if (!str(f.title)) throw new UserError('공고 제목을 입력하세요.');
    if (text.length > MAX_TEXT) throw new UserError('공고 본문이 너무 깁니다.');
    const url = pv ? pv.url : (parseHttpUrl(f.url)?.href ?? '');
    if (!allowDuplicate && url) {
      const dup = await findDuplicate([url]);
      if (dup) throw new UserError('이미 저장했거나 추천함에 있는 공고입니다.', 'DUPLICATE', [`${dup.kind}:${dup.id}`]);
    }
    const companyId = idOrNull(f.companyId, 'cmp');
    if (companyId) await lib().get(companyId);
    const roleId = idOrNull(f.roleId, 'rol');
    if (roleId) await lib().get(roleId);
    const nowIso = now().toISOString();
    const data = {
      url, sourceSite: url ? siteName(url) : '', companyId, companyName: str(f.companyName), title: str(f.title, 200), roleId,
      level: ENUMS.LEVELS.includes(f.level) ? f.level : 'unknown', levelText: str(f.levelText, 60),
      year: Number.isInteger(f.year) ? f.year : now().getFullYear(),
      postedAt: /^\d{4}-\d{2}-\d{2}$/.test(f.postedAt ?? '') ? f.postedAt : null,
      deadline: /^\d{4}-\d{2}-\d{2}$/.test(f.deadline ?? '') ? f.deadline : null,
      deadlineType: ENUMS.DEADLINE_TYPES.includes(f.deadlineType) ? f.deadlineType : 'unknown',
      relation: ENUMS.POSTING_RELATIONS.includes(f.relation) ? f.relation : 'target',
      duties: strList(f.duties), requirements: strList(f.requirements), preferred: strList(f.preferred), keywords: strList(f.keywords, 40, 40),
      captureMethod: pv ? 'url' : 'paste', fetchedAt: nowIso, contentHash: sha256(text), tags: strList(f.tags, 20, 40),
    };
    if (data.deadline && data.deadlineType !== 'date') data.deadlineType = 'date';
    if (!data.deadline && data.deadlineType === 'date') data.deadlineType = 'unknown';
    const rec = await lib().create('posting', data, text);
    if (pv?.html) {
      await atomicWrite(path.join(path.dirname(rec.path), 'source.html.txt'), pv.html, { tmpDir: lib().tmpDir });
      previews.delete(token);
    }
    return rec;
  }

  async function companyForCapture(companyId) {
    if (!isId(companyId, 'cmp')) throw new UserError('회사를 찾을 수 없습니다.');
    const c = await lib().get(companyId);
    let allowed = c.data.allowedDomains ?? [];
    if (!allowed.length) {
      const d = domainFromHomepage(c.data.homepageUrl);
      if (!d) throw new UserError('먼저 개요 탭에서 홈페이지 주소를 입력하세요.', 'NO_HOMEPAGE');
      allowed = [d];
    }
    return { company: c, allowed };
  }

  async function createPage(company, { url, finalUrl, title, section, text, html, extra = {} }) {
    const nowIso = now().toISOString();
    const body = text.slice(0, MAX_TEXT);
    const rec = await lib().create('companyPage', {
      companyId: company.id, url, finalUrl, title: str(title, 200), section: ENUMS.SECTIONS.includes(section) ? section : 'other',
      fetchedAt: nowIso, contentHash: sha256(body), charCount: body.length, ...extra,
    }, body);
    if (html) await atomicWrite(rec.path.replace(/\.md$/, '.source.html.txt'), html, { tmpDir: lib().tmpDir });
    return rec;
  }

  // internal 은 IPC 로 받은 값이 아니라 호출한 코드(MCP 도구)가 정한다: aiFields 는 처음부터 AI 출처로 만든다,
  // strictHosts 는 하위 도메인을 자동 허용하지 않는다(리다이렉트·robots.txt 요청에도 같은 검사).
  async function capturePage({ companyId, url, section } = {}, { aiFields, strictHosts = false } = {}) {
    const { company, allowed } = await companyForCapture(companyId);
    if (!parseHttpUrl(url)) throw new UserError('주소는 http:// 또는 https:// 로 시작해야 합니다.');
    const okHost = strictHosts ? (u) => domainAllowedExact(u, allowed) : (u) => domainAllowed(u, allowed);
    if (!okHost(url)) throw new UserError(`허용된 도메인(${allowed.join(', ')}) 밖의 주소입니다. 개요 탭의 허용 도메인을 확인하세요.`, 'DOMAIN_NOT_ALLOWED');
    const res = await fetcher.fetchText(url, { hostFilter: okHost });
    const ex = await extractor.companyPage(res.html, { url: res.finalUrl });
    if (!ex.text.trim()) throw new UserError('페이지에서 읽을 수 있는 글이 없습니다. 내용을 복사해서 붙여넣기로 저장하세요.', 'EMPTY_PAGE');
    const rec = await createPage(company, { url: res.url, finalUrl: res.finalUrl, title: ex.title, section: ENUMS.SECTIONS.includes(section) ? section : ex.section, text: ex.text, html: res.html, extra: aiFields ?? {} });
    return { page: rec, warnings: ex.warnings };
  }

  // 등록된 채용 페이지(careersUrl) 하나만 불러와 공고로 보이는 링크 후보를 돌려준다. 사용자가 버튼을 눌렀을 때만 호출된다.
  // 후보 링크는 보여 주기만 하고 가져오지 않는다. 고른 것은 추천함/공고 추가 흐름(그때 다시 robots·간격 규칙)으로 간다.
  async function checkCareers({ companyId } = {}) {
    const { company, allowed } = await companyForCapture(companyId);
    const careersUrl = company.data.careersUrl;
    if (!parseHttpUrl(careersUrl)) throw new UserError('먼저 개요 탭에 채용 페이지 주소(http:// 또는 https://)를 입력하고 저장하세요.', 'NO_CAREERS_URL');
    if (!domainAllowed(careersUrl, allowed)) throw new UserError(`채용 페이지가 허용된 도메인(${allowed.join(', ')}) 밖에 있습니다. 개요 탭의 허용 도메인에 추가하세요.`, 'DOMAIN_NOT_ALLOWED');
    const res = await fetcher.fetchText(careersUrl, { hostFilter: (u) => domainAllowed(u, allowed) });
    if (typeof extractor.links !== 'function') throw new UserError('링크 분석기를 쓸 수 없습니다.', 'EXTRACT_FAILED');
    const found = await extractor.links(res.html, { url: res.finalUrl });
    const candidates = [];
    for (const c of found.candidates ?? []) {
      const dup = await findDuplicate([c.url]);
      candidates.push({ url: c.url, text: str(c.text, 120), duplicateOf: dup });
    }
    return { careersUrl: res.finalUrl, companyName: company.data.name, totalLinks: found.totalLinks ?? candidates.length, candidates };
  }

  async function savePastedPage({ companyId, title, text, url, section } = {}) {
    const { company } = await companyForCapture(companyId).catch(async (e) => {
      if (e.code === 'NO_HOMEPAGE') return { company: await lib().get(companyId) }; // 붙여넣기는 홈페이지 주소가 없어도 가능
      throw e;
    });
    const t = typeof text === 'string' ? text.replace(/\r\n?/g, '\n').trim() : '';
    if (t.length < 20) throw new UserError('붙여넣은 내용이 너무 짧습니다.');
    const u = url && parseHttpUrl(url) ? parseHttpUrl(url).href : '';
    const rec = await createPage(company, { url: u, finalUrl: u, title: str(title, 200) || '붙여넣은 페이지', section: ENUMS.SECTIONS.includes(section) ? section : guessSection(u, title), text: t });
    return { page: rec, warnings: [] };
  }

  async function saveAnswer({ id, companyId, question, questionText, answer, evidence, proposedValues, baseHash } = {}) {
    if (!isId(companyId, 'cmp')) throw new UserError('회사를 찾을 수 없습니다.');
    const company = await lib().get(companyId);
    if (!ENUMS.QUESTIONS.includes(question)) throw new UserError('질문 종류가 올바르지 않습니다.');
    const body = typeof answer === 'string' ? answer.trim() : '';
    if (!body) throw new UserError('답을 입력하세요.');
    if (body.length > 20000) throw new UserError('답이 너무 깁니다.');
    const ids = [...new Set((Array.isArray(evidence) ? evidence : []).map((e) => e?.pageId).filter((x) => isId(x, 'pg')))];
    const pages = new Map();
    for (const pid of ids) { try { pages.set(pid, await lib().get(pid)); } catch { /* verifyEvidence 가 '없음'으로 처리 */ } }
    const v = verifyEvidence(evidence, { companyId: company.id, getPage: (pid) => pages.get(pid) ?? null });
    if (!v.ok) {
      throw new UserError('저장된 페이지 본문에서 찾지 못한 인용문이 있습니다.', 'EVIDENCE_NOT_FOUND', v.missing.map((m) => `${m.reason} — "${m.quote}"`));
    }
    const fields = {
      companyId: company.id, question,
      questionText: str(questionText, 200) || QUESTION_TEXT[question] || '',
      proposedValues: strList(proposedValues, 20, 60), evidence: v.evidence,
    };
    if (id) {
      if (!isId(id, 'ans')) throw new UserError('답 ID가 올바르지 않습니다.');
      return lib().update(id, fields, { baseHash, body });
    }
    return lib().create('companyAnswer', fields, body);
  }

  async function roleReport({ roleId, years } = {}) {
    if (!isId(roleId, 'rol')) throw new UserError('직무를 선택하세요.');
    await lib().get(roleId);
    const y = Number.isInteger(years) ? years : 5;
    return buildRoleReport({ postings: await lib().list('posting'), roleId, years: y, now: now() });
  }

  return { extractor, previewUrl, previewPaste, savePosting, capturePage, checkCareers, savePastedPage, saveAnswer, roleReport, _previews: previews };
}
