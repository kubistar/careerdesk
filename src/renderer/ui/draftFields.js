// AI 초안을 사람이 읽는 줄(라벨, 글)로 바꾼다 (순수 함수, DOM 없음).
import { LEVEL_LABELS, SECTION_LABELS, SCOPE_LABELS, CATEGORY_LABELS, DOC_KIND_LABELS, FORMAT_LABELS } from './format.js';

export const DRAFT_KIND_LABELS = {
  company: '회사', companyPage: '홈페이지 자료', companyAnswer: '기업분석 답', role: '직무', posting: '공고', postingAnalysis: '공고 분석',
  experience: '경험', interviewQuestion: '면접 질문', document: '서류', version: '서류 버전',
};

export const FIELD_LABELS = {
  body: '본문', name: '이름', homepageUrl: '홈페이지', industry: '업종', aliases: '다른 이름', tags: '태그', title: '제목', url: '주소', section: '구분',
  questionText: '질문', proposedValues: '정리한 가치', evidence: '근거(인용)', companyName: '회사', level: '연차', levelText: '연차 원문', deadline: '마감',
  duties: '주요 업무', requirements: '자격 요건', preferred: '우대 사항', keywords: '키워드', levelGuess: '연차 추정', org: '소속', period: '기간', myRole: '역할',
  teamSize: '팀 규모', skills: '기술', star: 'STAR', metrics: '수치 성과', links: '연결', question: '질문', category: '분류', scope: '범위',
  companyId: '회사 ID', postingId: '공고 ID', evidenceExperienceIds: '근거 경험', valueRefs: '회사 가치 연결', followUps: '꼬리 질문', kind: '종류', format: '형식', note: '메모',
  deadlineType: '마감 방식', valueRefs: '회사 가치 연결', postingIds: '연결한 공고', followUps: '꼬리 질문',
};

// 종류별로 화면에 보여 줄 필드 순서
export const SHOW_FIELDS = {
  company: ['name', 'homepageUrl', 'relation', 'industry', 'aliases', 'tags', 'body'],
  companyPage: ['title', 'url', 'section', 'body'],
  companyAnswer: ['questionText', 'body', 'proposedValues', 'evidence'],
  role: ['name', 'aliases', 'body'],
  posting: ['title', 'companyName', 'level', 'levelText', 'deadlineType', 'deadline', 'duties', 'requirements', 'preferred', 'keywords', 'body'],
  postingAnalysis: ['body', 'duties', 'requirements', 'preferred', 'keywords', 'levelGuess'],
  experience: ['title', 'org', 'period', 'myRole', 'teamSize', 'skills', 'tags', 'star', 'metrics', 'links', 'body'],
  interviewQuestion: ['question', 'category', 'scope', 'companyId', 'postingId', 'evidenceExperienceIds', 'valueRefs', 'body', 'followUps', 'keywords'],
  document: ['title', 'kind'],
  version: ['format', 'note', 'body'],
};

const ENUM_LABELS = { level: LEVEL_LABELS, levelGuess: LEVEL_LABELS, section: SECTION_LABELS, scope: SCOPE_LABELS, category: CATEGORY_LABELS, kind: DOC_KIND_LABELS, format: FORMAT_LABELS };

/** 값 하나를 글로. 객체·배열도 줄로 풀어 준다. */
export function formatValue(v, key) {
  if (v === null || v === undefined || v === '') return '';
  if (typeof v === 'string') return ENUM_LABELS[key]?.[v] ?? v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) {
    if (v.every((x) => typeof x === 'string')) return v.join('\n');
    return v.map((x) => (x && typeof x === 'object' && 'quote' in x ? `“${x.quote}”` : formatValue(x))).join('\n');
  }
  if (typeof v === 'object') return Object.entries(v).map(([k, x]) => `${FIELD_LABELS[k] ?? k}: ${formatValue(x, k)}`).filter((l) => !l.endsWith(': ')).join('\n');
  return String(v);
}

/** 나란히 비교할 칸: 종류별 표시 칸 + 원본에 옮길 수 있는 칸(copyFields) 전부. 중복 없이 표시 순서대로. */
export function compareKeys(kind, copyFields = []) {
  return [...new Set([...(SHOW_FIELDS[kind] ?? ['body']), ...copyFields])];
}

/** [{key,label,text}] — 비어 있는 줄은 뺀다. rec: {data, body}. keys 를 주면 그 칸들만(없으면 종류별 기본 칸). */
export function draftRows(kind, rec, keys = SHOW_FIELDS[kind] ?? ['body']) {
  return keys.map((key) => {
    const raw = key === 'body' ? rec.body : rec.data[key];
    return { key, label: FIELD_LABELS[key] ?? key, text: formatValue(raw, key) };
  }).filter((r) => r.text);
}

/**
 * draft:adopt 결과 {adopted, copiedInto, fields, skipped, backup} 를 사람이 읽는 안내로.
 * 반환 {message, skipped:[라벨...]}. skipped 가 있으면 "옮길 내용이 없어 건너뜀" 을 덧붙인다.
 */
export function adoptSummary(res, labels = FIELD_LABELS) {
  const name = (k) => labels[k] ?? k;
  const done = (res?.fields ?? []).map(name);
  const skipped = (res?.skipped ?? []).map(name);
  let message = `원본에 반영했습니다${done.length ? ` (${done.join(', ')})` : ''}.`;
  if (skipped.length) message += ` 옮길 새 내용이 없어 건너뜀: ${skipped.join(', ')}.`;
  if (res?.backup) message += ' 채택 전 원본은 휴지통에 사본으로 남았습니다.';
  return { message, skipped };
}

/** 초안 한 장의 제목. */
export function draftTitle(d) {
  const x = d.data;
  switch (d.kind) {
    case 'company': case 'role': return x.name;
    case 'companyPage': case 'posting': case 'experience': case 'document': return x.title;
    case 'companyAnswer': return x.questionText || '기업분석 답';
    case 'postingAnalysis': return '공고 분석';
    case 'interviewQuestion': return x.question;
    case 'version': return `${d.docTitle ?? '서류'} v${String(x.number).padStart(3, '0')}`;
    default: return d.id;
  }
}
