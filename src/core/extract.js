// HTML·붙여넣기 텍스트에서 공고·홈페이지 내용을 뽑는다. 결과는 모두 "텍스트"이며 HTML 을 렌더하지 않는다.
import { load } from 'cheerio';
import { siteName } from './urls.js';

const DEFAULT_BOUNDARIES = { entryMaxYears: 0, juniorMaxYears: 3, midMaxYears: 7 };
const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'svg', 'template', 'iframe', 'head', 'canvas', 'object', 'embed']);
const BLOCK_TAGS = new Set(['p', 'div', 'section', 'article', 'main', 'header', 'footer', 'aside', 'nav', 'ul', 'ol', 'li', 'table', 'tr',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'dl', 'dt', 'dd', 'form', 'fieldset', 'figure', 'figcaption', 'details', 'summary', 'address']);

export const MAX_TEXT = 300_000;

/** 공백 정규화: 줄 안 공백을 하나로, 빈 줄은 최대 하나. */
export function tidyText(s) {
  return String(s ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u00a0\u200b\u2000-\u200a\u3000]/g, ' ')
    .split('\n').map((l) => l.replace(/[ \t]+/g, ' ').trim()).join('\n')
    .replace(/\n{3,}/g, '\n\n').trim();
}

export const MAX_NODE_DEPTH = 500; // 텍스트를 뽑을 때 따라 내려가는 최대 깊이(더 깊은 가지는 버린다)

/**
 * cheerio 노드 → 줄바꿈이 살아 있는 텍스트. 재귀 없이 명시적 스택으로 돈다(깊은 HTML 로 호출 스택이 터지지 않게).
 * 스택 항목: 노드, 또는 닫을 때 줄바꿈을 내는 표시({close:true}).
 */
function nodeText(root, out, opts) {
  const stack = [{ node: root, depth: 0 }];
  while (stack.length) {
    const item = stack.pop();
    if (item.closeBlock) { out.push('\n'); continue; }
    const { node, depth } = item;
    if (node.type === 'text') { out.push(node.data); continue; }
    if (node.type !== 'tag') continue;
    if (depth > MAX_NODE_DEPTH) continue;
    const name = node.name.toLowerCase();
    if (SKIP_TAGS.has(name)) continue;
    if (opts.dropChrome && (name === 'nav' || name === 'footer' || name === 'aside')) continue;
    if (name === 'br') { out.push('\n'); continue; }
    const block = BLOCK_TAGS.has(name);
    if (block) out.push('\n');
    if (name === 'li') out.push('• ');
    if (name === 'td' || name === 'th') out.push(' ');
    if (block) stack.push({ closeBlock: true });
    const kids = node.children ?? [];
    for (let i = kids.length - 1; i >= 0; i--) stack.push({ node: kids[i], depth: depth + 1 });
  }
}

export function htmlFragmentToText(html, opts = {}) {
  const $ = load(String(html ?? ''), null, false);
  const out = [];
  for (const n of $.root().contents().toArray()) nodeText(n, out, opts);
  return tidyText(out.join(''));
}

function bodyText($, opts) {
  const root = $('body').get(0) ?? $.root().get(0);
  const out = [];
  for (const c of root.children ?? []) nodeText(c, out, opts);
  return tidyText(out.join(''));
}

// ---------------------------------------------------------------- 섹션 분리

const SECTION_KEYWORDS = {
  duties: ['주요 업무', '주요업무', '담당 업무', '담당업무', '이런 일을 해요', '이런 일을 합니다', '하는 일', '업무 내용', '업무내용', '직무 소개', '직무소개', '업무 소개', '맡게 될 업무', '합류하면 함께 할 업무', 'responsibilities', 'responsibility', "what you'll do", 'what you will do', 'job description', 'duties'],
  requirements: ['자격 요건', '자격요건', '지원 자격', '지원자격', '필수 요건', '필수요건', '필수 자격', '이런 분을 찾아요', '이런 분을 찾습니다', '이런 분이면 좋아요', '필요 역량', 'requirements', 'requirement', 'qualifications', 'must have', "what you'll need", 'basic qualifications'],
  preferred: ['우대 사항', '우대사항', '우대 조건', '우대조건', '우대 요건', '이런 분이면 더 좋아요', '이런 분이라면 더 좋아요', '이런 분이면 더 좋습니다', 'preferred qualifications', 'preferred', 'nice to have', 'nice-to-have', 'bonus', 'plus'],
  other: ['혜택 및 복지', '혜택', '복지', '근무 조건', '근무조건', '근무 환경', '전형 절차', '전형절차', '채용 절차', '채용절차', '접수 기간', '접수기간', '접수 방법', '지원 방법', '지원방법', '제출 서류', '제출서류', '기업 소개', '회사 소개', '회사소개', '유의 사항', '유의사항', '기타', '문의', 'benefits', 'perks', 'how to apply', 'about us', 'about the company', 'hiring process', 'process'],
};

const BULLET_RE = /^[\s■□▶▷▲△●○◆◇▪▫◦•·※★☆✔✓➢➤\-–—*#>\[\]()【】「」『』<>]+/;
const HEAD_PAD = /^[\s■□▶▷▲△●○◆◇▪▫◦•·※★☆✔✓➢➤\-–—*#>\[【「『(<]*/;

/** 한 줄이 섹션 제목이면 {section, rest}. 제목 뒤에 콜론이 있거나 줄이 끝나야 제목으로 본다. */
export function matchHeading(line) {
  const stripped = line.replace(HEAD_PAD, '');
  const lower = stripped.toLowerCase();
  for (const [section, words] of Object.entries(SECTION_KEYWORDS)) {
    for (const w of words) {
      if (!lower.startsWith(w)) continue;
      const bracketed = /[\[【「『(<]\s*$/.test(line.slice(0, line.length - stripped.length));
      let rest = stripped.slice(w.length);
      const closed = /^\s*[\]】」』)>]/.test(rest);
      rest = rest.replace(/^[\s\]】」』)>]*/, '');
      if (rest === '' || /^[:：]/.test(rest) || (bracketed && closed)) {
        rest = rest.replace(/^[:：]\s*/, '').trim();
        return { section, rest };
      }
    }
  }
  return null;
}

function cleanItem(line) {
  return line.replace(/^[\s•·▪●○◦■□▶▷◆◇※★☆✔✓➢➤\-–—*]+/, '').replace(/^\(?\d{1,2}[.)]\s+/, '').trim();
}

/** 텍스트 → {duties, requirements, preferred}. 각 항목은 한 줄씩. */
export function splitSections(text) {
  const result = { duties: [], requirements: [], preferred: [] };
  let cur = null;
  for (const raw of String(text ?? '').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const head = line.length <= 60 ? matchHeading(line) : null;
    if (head) {
      cur = head.section === 'other' ? null : head.section;
      if (cur && head.rest) pushItem(result[cur], head.rest);
      continue;
    }
    if (cur) pushItem(result[cur], cleanItem(line));
  }
  return result;
}

function pushItem(arr, item) {
  const s = item.trim();
  if (s.length < 2 || arr.length >= 50) return;
  const clipped = s.length > 300 ? `${s.slice(0, 297)}...` : s;
  if (!arr.includes(clipped)) arr.push(clipped);
}

// ---------------------------------------------------------------- 마감일

const pad = (n) => String(n).padStart(2, '0');

function validYmd(y, m, d) {
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1990 || y > 2100) return null;
  const dt = new Date(y, m - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

const DATE_RES = [
  /(\d{4})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})\s*일?/g,
];

const YEARLESS_PAST_DAYS = 60;

/**
 * 문자열 안의 모든 날짜(YYYY-MM-DD)를 순서대로. 연도 없는 "M월 D일", "M/D" 는 refYear 로 보충한다.
 * 연도 없는 날짜의 해 결정 (기준일 now 주입 가능):
 *  - 같은 문자열에서 바로 앞 날짜보다 월이 줄면(예: "12월 26일 ~ 1월 9일") 앞 날짜의 다음 해.
 *  - 앞 날짜가 없고 refYear 가 now 의 해일 때, 기준일보다 60일 넘게 과거면 다음 해 (12월에 본 "1월 5일 마감").
 */
export function findDates(s, refYear, { now } = {}) {
  const found = []; // {at, date?, month?, day?}
  const text = String(s);
  for (const re of DATE_RES) {
    for (const m of text.matchAll(re)) {
      const v = validYmd(Number(m[1]), Number(m[2]), Number(m[3]));
      if (v) found.push({ at: m.index, date: v });
    }
  }
  // 연도 없는 표기 (이미 연도가 있는 부분은 건너뜀)
  const withoutYear = /(?<![\d.-])(\d{1,2})\s*월\s*(\d{1,2})\s*일/g;
  for (const m of text.matchAll(withoutYear)) {
    if (/\d{4}\s*[-./년]\s*$/.test(text.slice(Math.max(0, m.index - 8), m.index))) continue;
    if (!found.some((f) => Math.abs(f.at - m.index) < 8)) found.push({ at: m.index, month: Number(m[1]), day: Number(m[2]) });
  }
  const slash = /(?<![\d./-])(\d{1,2})\/(\d{1,2})(?![\d/])/g;
  for (const m of text.matchAll(slash)) {
    if (!found.some((f) => Math.abs(f.at - m.index) < 8)) found.push({ at: m.index, month: Number(m[1]), day: Number(m[2]) });
  }
  found.sort((a, b) => a.at - b.at);
  const nowDate = now instanceof Date && !Number.isNaN(now.getTime()) ? now : null;
  const out = [];
  let prev = null; // {y, m}
  for (const f of found) {
    let date = f.date ?? null;
    if (!date) {
      let y = refYear;
      if (prev) {
        y = Math.max(refYear, prev.y);
        if (f.month < prev.m) y = prev.y + 1;
      } else if (nowDate && refYear === nowDate.getFullYear()) {
        const cand = validYmd(refYear, f.month, f.day);
        if (cand) {
          const [cy, cm, cd] = cand.split('-').map(Number);
          if ((nowDate.getTime() - new Date(cy, cm - 1, cd).getTime()) / 86_400_000 > YEARLESS_PAST_DAYS) y = refYear + 1;
        }
      }
      date = validYmd(y, f.month, f.day);
    }
    if (!date) continue;
    out.push(date);
    prev = { y: Number(date.slice(0, 4)), m: Number(date.slice(5, 7)) };
  }
  return out;
}

const ROLLING_RE = /(상시\s*(채용|모집)|수시\s*(채용|모집)|상시\s*지원)/;
const UNTIL_FILLED_RE = /(채용\s*시\s*(까지|마감)|충원\s*시|인원\s*충족\s*시|선발\s*시\s*(까지|마감)|채용완료\s*시|마감\s*시\s*까지)/;
const DEADLINE_LINE_RE = /(마감|접수\s*기간|모집\s*기간|지원\s*기간|접수\s*일정|공고\s*기간|채용\s*기간|deadline|apply\s*by|closing)/i;

/** 마감일 추정. {deadline, deadlineType}. */
export function extractDeadline(text, { now = new Date(), refYear } = {}) {
  const year = refYear ?? now.getFullYear();
  const lines = String(text).split('\n');
  const candidates = lines.filter((l) => DEADLINE_LINE_RE.test(l) && l.length < 200);
  for (const l of candidates) {
    if (UNTIL_FILLED_RE.test(l)) return { deadline: null, deadlineType: 'until_filled' };
    if (ROLLING_RE.test(l)) return { deadline: null, deadlineType: 'rolling' };
    const dates = findDates(l, year, { now });
    if (dates.length) return { deadline: dates[dates.length - 1], deadlineType: 'date' };
  }
  const whole = String(text);
  if (UNTIL_FILLED_RE.test(whole)) return { deadline: null, deadlineType: 'until_filled' };
  if (ROLLING_RE.test(whole)) return { deadline: null, deadlineType: 'rolling' };
  return { deadline: null, deadlineType: 'unknown' };
}

// ---------------------------------------------------------------- 연차

/** 연차(년) → 단계. */
export function levelFromYears(years, boundaries = DEFAULT_BOUNDARIES) {
  const b = { ...DEFAULT_BOUNDARIES, ...boundaries };
  if (years <= b.entryMaxYears) return 'entry';
  if (years <= b.juniorMaxYears) return 'junior';
  if (years <= b.midMaxYears) return 'mid';
  return 'senior';
}

/** 텍스트 한 조각에서 요구 최소 연차를 찾는다. {years, text} 또는 null. */
export function parseExperience(s) {
  const t = String(s);
  const hits = [];
  const range = /(\d{1,2})\s*[~\-–]\s*(\d{1,2})\s*년/g;
  for (const m of t.matchAll(range)) hits.push({ years: Number(m[1]), text: m[0] });
  const atLeast = /(\d{1,2})\s*년\s*(이상|↑|\+|차\s*이상)/g;
  for (const m of t.matchAll(atLeast)) hits.push({ years: Number(m[1]), text: m[0] });
  const career = /경력\s*[:：]?\s*(\d{1,2})\s*년/g;
  for (const m of t.matchAll(career)) hits.push({ years: Number(m[1]), text: m[0] });
  const plain = /(?<![\d~-])(\d{1,2})\s*년\s*차/g;
  for (const m of t.matchAll(plain)) hits.push({ years: Number(m[1]), text: m[0] });
  if (/신입|인턴|new\s*grad|entry[\s-]*level|junior\s*level/i.test(t)) hits.push({ years: 0, text: /신입|인턴|new\s*grad|entry[\s-]*level/i.exec(t)?.[0] ?? '신입' });
  if (/경력\s*무관|무관/.test(t) && /경력|연차|신입/.test(t)) hits.push({ years: 0, text: '경력무관' });
  if (!hits.length) return null;
  hits.sort((a, b) => a.years - b.years);
  return hits[0];
}

/**
 * 연차 추정: JSON-LD 경력 요구 > "경력:" 줄 > 제목 > 자격요건 줄 > 본문 앞부분.
 * 반환 {level, levelText}.
 */
export function extractLevel({ text = '', title = '', experienceHint = '', requirements = [] }, boundaries) {
  const sources = [];
  if (experienceHint) sources.push(experienceHint);
  const labelLines = String(text).split('\n').filter((l) => /^(경력|경력\s*(사항|구분|조건)|모집\s*경력|요구\s*경력|Experience)\s*[:：]/i.test(l.trim())).slice(0, 3);
  sources.push(...labelLines);
  if (title) sources.push(title);
  sources.push(...requirements.slice(0, 6));
  sources.push(String(text).slice(0, 1500));
  for (const s of sources) {
    const hit = parseExperience(s);
    if (hit) {
      return { level: levelFromYears(hit.years, boundaries), levelText: hit.text.trim() };
    }
  }
  return { level: 'unknown', levelText: '' };
}

// ---------------------------------------------------------------- 키워드(간단 사전)

const KEYWORD_DICT = [
  'java', 'kotlin', 'python', 'javascript', 'typescript', 'node.js', 'react', 'vue', 'angular', 'next.js', 'spring', 'spring boot',
  'django', 'flask', 'fastapi', 'express', 'nestjs', 'go', 'rust', 'c++', 'c#', '.net', 'swift', 'flutter', 'android', 'ios',
  'sql', 'mysql', 'postgresql', 'oracle', 'mongodb', 'redis', 'elasticsearch', 'kafka', 'rabbitmq', 'aws', 'gcp', 'azure',
  'docker', 'kubernetes', 'terraform', 'jenkins', 'git', 'linux', 'graphql', 'rest api', 'ci/cd', 'tensorflow', 'pytorch',
  'pandas', 'spark', 'hadoop', 'tableau', 'figma', 'photoshop', 'excel', 'sap', 'erp', 'seo', 'ga4', 'sql', 'jira',
  'ai', 'llm', 'machine learning', '머신러닝', '딥러닝', '데이터 분석', '데이터분석', '마케팅', '영업', '기획', '회계', '재무', '인사', '총무', '디자인', 'qa', '테스트 자동화', '보안',
];

export function suggestKeywords(text, limit = 15) {
  const lower = ` ${String(text).toLowerCase()} `;
  const out = [];
  for (const k of KEYWORD_DICT) {
    if (out.includes(k)) continue;
    const ascii = /^[\x20-\x7e]+$/.test(k);
    const re = ascii
      ? new RegExp(`(?<![a-z0-9+#.])${k.replace(/[.+*?^${}()|[\]\\/]/g, '\\$&')}(?![a-z0-9+#])`, 'i')
      : null;
    if (ascii ? re.test(lower) : lower.includes(k)) out.push(k);
    if (out.length >= limit) break;
  }
  return out;
}

// ---------------------------------------------------------------- JSON-LD / og

function findJobPosting(node) {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const n of node) { const r = findJobPosting(n); if (r) return r; }
    return null;
  }
  const type = node['@type'];
  const types = Array.isArray(type) ? type : [type];
  if (types.some((t) => typeof t === 'string' && t.toLowerCase() === 'jobposting')) return node;
  if (node['@graph']) return findJobPosting(node['@graph']);
  return null;
}

function readJsonLd($) {
  for (const el of $('script[type="application/ld+json"]').toArray()) {
    const raw = $(el).contents().text();
    try {
      const jp = findJobPosting(JSON.parse(raw));
      if (jp) return jp;
    } catch { /* 깨진 JSON-LD 는 건너뜀 */ }
  }
  return null;
}

const strOf = (v) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');

function jsonLdExperience(jp) {
  const e = jp.experienceRequirements;
  if (!e) return '';
  if (typeof e === 'string') return e;
  const months = Number((Array.isArray(e) ? e[0] : e)?.monthsOfExperience);
  if (Number.isFinite(months)) return months === 0 ? '신입' : `경력 ${Math.floor(months / 12)}년`;
  return '';
}

function metaContent($, selector) {
  return ($(selector).first().attr('content') ?? '').trim();
}

// ---------------------------------------------------------------- 공고

function finishPosting(base, { text, now, boundaries, url }) {
  const sections = splitSections(text);
  const dl = extractDeadline(text, { now, refYear: base.refYear });
  const lv = extractLevel({ text, title: base.title, experienceHint: base.experienceHint, requirements: sections.requirements }, boundaries);
  const deadline = base.deadline ?? dl.deadline;
  const deadlineType = base.deadline ? 'date' : dl.deadlineType;
  const year = Number((base.postedAt ?? '').slice(0, 4)) || Number((deadline ?? '').slice(0, 4)) || now.getFullYear();
  return {
    title: base.title ?? '',
    companyName: base.companyName ?? '',
    sourceSite: url ? siteName(url) : '',
    text,
    duties: sections.duties,
    requirements: sections.requirements,
    preferred: sections.preferred,
    keywords: suggestKeywords(text),
    level: lv.level,
    levelText: lv.levelText,
    year,
    postedAt: base.postedAt ?? null,
    deadline,
    deadlineType,
    method: base.method,
    spa: Boolean(base.spa),
    warnings: base.warnings ?? [],
  };
}

/** 깨진 퍼센트 인코딩(%E0%A4%A 등)이 있어도 예외 없이 원문을 돌려준다. */
function safeDecode(s) {
  try { return decodeURIComponent(s); } catch { return String(s); }
}

/** 공고 HTML 분석. */
export function extractPosting(html, { url = '', now = new Date(), boundaries } = {}) {
  const $ = load(String(html ?? ''));
  const jp = readJsonLd($);
  const warnings = [];
  if (jp) {
    const desc = strOf(jp.description);
    const text = tidyText(htmlFragmentToText(desc.includes('<') ? desc : desc.replace(/\n/g, '<br>'))) || bodyText($, { dropChrome: true });
    const org = jp.hiringOrganization;
    const valid = strOf(jp.validThrough);
    const posted = strOf(jp.datePosted).slice(0, 10);
    const base = {
      method: 'jsonld',
      title: strOf(jp.title) || strOf($('title').first().text()),
      companyName: strOf(typeof org === 'string' ? org : org?.name),
      postedAt: /^\d{4}-\d{2}-\d{2}/.test(posted) ? posted : null,
      deadline: /^\d{4}-\d{2}-\d{2}/.test(valid) ? valid.slice(0, 10) : null,
      experienceHint: jsonLdExperience(jp),
      refYear: Number(posted.slice(0, 4)) || now.getFullYear(),
      warnings,
    };
    return finishPosting(base, { text, now, boundaries, url });
  }
  const og = {
    title: metaContent($, 'meta[property="og:title"]') || strOf($('title').first().text()),
    desc: metaContent($, 'meta[property="og:description"]') || metaContent($, 'meta[name="description"]'),
    site: metaContent($, 'meta[property="og:site_name"]'),
  };
  const body = bodyText($, { dropChrome: true });
  const hasNoscript = $('noscript').length > 0;
  const spa = body.length < 200 && !jp;
  let text = body;
  if (spa) {
    text = tidyText([og.desc, body].filter(Boolean).join('\n'));
    warnings.push('페이지에서 공고 내용을 거의 읽지 못했습니다 (스크립트로 그려지는 페이지일 수 있습니다). 공고 내용을 복사해서 붙여넣기로 저장하는 것을 권장합니다.');
    if (hasNoscript) warnings.push('이 페이지는 브라우저에서만 내용이 만들어지는 것 같습니다.');
  } else if (og.desc && !text.includes(og.desc.slice(0, 30))) {
    text = tidyText(`${og.desc}\n\n${text}`);
  }
  const base = {
    method: og.title || og.desc ? 'og' : 'body',
    title: og.title,
    companyName: og.site,
    spa,
    refYear: now.getFullYear(),
    warnings,
  };
  const res = finishPosting(base, { text, now, boundaries, url });
  if (!res.duties.length && !res.requirements.length && !res.preferred.length && !spa) {
    res.warnings.push('업무·자격요건·우대사항을 자동으로 나누지 못했습니다. 아래에서 직접 정리해 주세요.');
  }
  return res;
}

/** 붙여넣은 텍스트 분석. */
export function extractPastedPosting(pasted, { title = '', companyName = '', url = '', now = new Date(), boundaries } = {}) {
  const text = tidyText(pasted);
  const firstLine = text.split('\n').find((l) => l.trim()) ?? '';
  const base = {
    method: 'paste',
    title: title.trim() || (firstLine.length <= 100 ? firstLine : firstLine.slice(0, 100)),
    companyName: companyName.trim(),
    refYear: now.getFullYear(),
    warnings: [],
  };
  const res = finishPosting(base, { text, now, boundaries, url });
  if (!res.duties.length && !res.requirements.length && !res.preferred.length) {
    res.warnings.push('업무·자격요건·우대사항을 자동으로 나누지 못했습니다. 아래에서 직접 정리해 주세요.');
  }
  return res;
}

// ---------------------------------------------------------------- 회사 홈페이지

const SECTION_HINTS = [
  ['ir', /(\/|^)(ir|investor|investors|disclosure|공시|투자정보)(\/|$|-)/i],
  ['careers', /(career|careers|recruit|job|jobs|hiring|채용|인재영입|join)/i],
  ['vision', /(vision|mission|비전|미션|철학|philosophy|story)/i],
  ['culture', /(culture|value|values|people|talent|인재상|문화|핵심가치|가치|core-value|principle)/i],
  ['business', /(business|service|services|product|products|solution|solutions|사업|서비스|제품|brand)/i],
  ['about', /(about|company|intro|overview|who-we-are|회사|소개|기업)/i],
];

export function guessSection(url, title = '') {
  let path = '';
  try { path = decodeURIComponent(new URL(url).pathname); } catch { /* 무시 */ }
  const hay = `${path} ${title}`;
  for (const [name, re] of SECTION_HINTS) if (re.test(hay)) return name;
  return 'other';
}

/** 홈페이지 한 페이지의 본문 텍스트 추출. */
export function extractCompanyPage(html, { url = '' } = {}) {
  const $ = load(String(html ?? ''));
  const title = (metaContent($, 'meta[property="og:title"]') || strOf($('title').first().text())).replace(/\s+/g, ' ');
  let text = bodyText($, { dropChrome: true });
  const desc = metaContent($, 'meta[property="og:description"]') || metaContent($, 'meta[name="description"]');
  const warnings = [];
  const spa = text.length < 200;
  if (spa) {
    if (desc) text = tidyText(`${desc}\n${text}`);
    warnings.push('페이지에서 읽은 내용이 거의 없습니다 (스크립트로 그려지는 페이지일 수 있습니다). 내용을 복사해서 붙여넣기로 저장하는 것을 권장합니다.');
  }
  if (text.length > MAX_TEXT) text = text.slice(0, MAX_TEXT);
  return { title, text, section: guessSection(url, title), spa, warnings };
}

// ---------------------------------------------------------------- 채용 페이지의 공고 링크 후보

const JOB_TEXT_RE = /(채용\s*공고|모집\s*공고|공고|모집|지원하기|지원\s*하기|입사\s*지원|신입|경력|인턴|수시\s*채용|상시\s*채용|개발자|엔지니어|디자이너|기획자|매니저|연구원|담당자|recruit|hiring|opening|position|apply|intern|engineer|developer|designer|manager)/i;
const JOB_HREF_RE = /(recruit|career|careers|job|jobs|posting|position|opening|notice|apply|채용|공고|모집)/i;
const JOB_ID_RE = /(\/|=)\d{3,}(\/|$|&|\?)/;
const NOT_JOB_RE = /(login|signin|sign-in|signup|logout|privacy|terms|policy|cookie|sitemap|로그인|회원가입|개인정보|이용약관|사이트맵|문의|contact|faq|sns|youtube|facebook|instagram|twitter)/i;
export const MAX_CAREER_CANDIDATES = 50;

/**
 * 채용 페이지 HTML 에서 공고로 보이는 링크 후보를 뽑는다 (텍스트만 돌려준다).
 * 링크 글자나 주소에 채용 관련 낱말이 있거나 주소에 숫자 ID 가 있으면 후보. 점수가 높은 순으로 최대 50개.
 */
export function extractJobLinks(html, { url = '' } = {}) {
  const $ = load(String(html ?? ''));
  let base = null;
  try { base = new URL(url); } catch { /* 상대 링크는 건너뛴다 */ }
  const seen = new Map();
  let total = 0;
  $('a[href]').each((_i, el) => {
    const href = String($(el).attr('href') ?? '').trim();
    if (!href || href.startsWith('#') || /^(javascript|mailto|tel|data):/i.test(href)) return;
    let u;
    try { u = base ? new URL(href, base) : new URL(href); } catch { return; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return;
    if (u.username || u.password) return;
    u.hash = '';
    if (base && u.href === base.href) return;
    total++;
    const text = tidyText($(el).text()).replace(/\s+/g, ' ').trim().slice(0, 120);
    const hay = `${text} ${safeDecode(u.pathname)}${u.search}`;
    if (NOT_JOB_RE.test(hay)) return;
    let score = 0;
    if (JOB_TEXT_RE.test(text)) score += 2;
    if (JOB_HREF_RE.test(u.pathname + u.search)) score += 1;
    if (JOB_ID_RE.test(u.pathname + u.search)) score += 1;
    if (text.length < 2 && score < 2) return;
    if (score < 2) return;
    const prev = seen.get(u.href);
    if (!prev || (!prev.text && text)) seen.set(u.href, { url: u.href, text, score });
  });
  const candidates = [...seen.values()].sort((a, b) => b.score - a.score).slice(0, MAX_CAREER_CANDIDATES);
  return { candidates, totalLinks: total };
}
