// 표시용 문자열 도우미 (한국어).
export const KIND_LABELS = {
  company: '기업', companyPage: '홈페이지 자료', companyAnswer: '기업분석 답', role: '직무',
  posting: '공고', postingAnalysis: 'AI 공고 분석', experience: '경험', interviewQuestion: '면접 질문',
  document: '서류', application: '지원', inbox: '추천',
};

export function formatDate(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-';
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 마감일(YYYY-MM-DD)까지 남은 날수(오늘이면 0, 지났으면 음수). 날짜 형식이 아니면 null. 로컬 날짜 기준. */
export function daysUntil(dateStr, today = new Date()) {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
  const [y, m, d] = dateStr.split('-').map(Number);
  const target = Date.UTC(y, m - 1, d);
  const base = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  return Math.round((target - base) / 86400000);
}

/** 마감일(YYYY-MM-DD) 기준 D-day 문자열. 지났으면 '마감됨'. */
export function dDay(dateStr, today = new Date()) {
  const diff = daysUntil(dateStr, today);
  if (diff === null) return '-';
  if (diff < 0) return '마감됨';
  return diff === 0 ? 'D-day' : `D-${diff}`;
}

export function plural(n, unit) {
  return `${n}${unit}`;
}

export const LEVEL_LABELS = { entry: '신입', junior: '주니어', mid: '미들', senior: '시니어', unknown: '미정' };
export const RELATION_LABELS = { target: '지원 대상', competitor: '경쟁사', reference: '참고', interest: '관심' };
export const COMPANY_RELATION_LABELS = { target: '지원 대상', competitor: '경쟁사', interest: '관심' };
export const DEADLINE_TYPE_LABELS = { date: '날짜 지정', rolling: '상시 채용', until_filled: '채용 시 마감', unknown: '알 수 없음' };
export const SECTION_LABELS = { about: '회사 소개', vision: '비전·미션', culture: '문화·인재상', business: '사업·서비스', careers: '채용', ir: 'IR', other: '기타' };
export const QUESTION_LABELS = {
  mission: '이 회사는 무엇을 하고 싶은 회사인가?',
  values: '이 회사가 추구하는 가치는 무엇인가?',
};

/** 오늘 날짜(YYYY-MM-DD, 로컬). */
export function todayStr(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 공고 마감 표시. */
export function deadlineText(p, today = new Date()) {
  if (p.deadlineType === 'rolling') return '상시 채용';
  if (p.deadlineType === 'until_filled') return '채용 시 마감';
  if (p.deadline) return `${p.deadline} (${dDay(p.deadline, today)})`;
  return '-';
}

/** "마감됨"은 저장하지 않고 화면에서 계산한다. */
export function isClosed(p, today = new Date()) {
  return p.deadlineType === 'date' && Boolean(p.deadline) && p.deadline < todayStr(today);
}

export function formatDateTime(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-';
  const p = (n) => String(n).padStart(2, '0');
  return `${formatDate(iso)} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// ---------------------------------------------------------------- 글자 수

/**
 * 글자 수 세기 (자소서용).
 *  - 줄바꿈은 \r\n, \r, \n 모두 한 번의 줄바꿈으로 본다.
 *  - with_spaces(공백 포함): 공백·탭은 1자씩, 줄바꿈은 1자로 센다. (사이트에 따라 줄바꿈을 2자로 세는 곳도 있어 제출 전 해당 사이트에서 한 번 더 확인하세요.)
 *  - without_spaces(공백 제외): 공백·탭·줄바꿈을 모두 뺀 글자만 센다.
 *  - 이모지처럼 UTF-16 으로 두 칸을 차지하는 글자도 1자로 센다 (코드 포인트 기준).
 */
export function countChars(text, mode = 'with_spaces') {
  const t = String(text ?? '').replace(/\r\n?/g, '\n');
  const s = mode === 'without_spaces' ? t.replace(/\s+/gu, '') : t;
  let n = 0;
  for (const _ of s) n += 1; // eslint-disable-line no-unused-vars
  return n;
}

export const COUNT_MODE_LABELS = { with_spaces: '공백 포함', without_spaces: '공백 제외' };

/** 문항 하나의 글자 수 상태: {count, limit, over, remaining}. */
export function itemCount(item) {
  const count = countChars(item.answer, item.countMode);
  const limit = Number.isInteger(item.charLimit) && item.charLimit > 0 ? item.charLimit : null;
  return { count, limit, over: limit !== null && count > limit, remaining: limit === null ? null : limit - count };
}

// ---------------------------------------------------------------- 라벨

export const SCOPE_LABELS = { common: '공통', company: '회사', posting: '공고' };
export const CATEGORY_LABELS = { personality: '인성', job: '직무', tech: '기술', company: '회사', experience: '경험', other: '기타' };
export const DOC_KIND_LABELS = { resume: '이력서', cover_letter: '자소서', portfolio: '포트폴리오' };
export const STAGE_LABELS = { interested: '관심', preparing: '준비 중', submitted: '제출', doc_passed: '서류 합격', interview: '면접', final: '최종' };
export const RESULT_LABELS = { pending: '진행 중', passed: '합격', failed: '불합격', withdrawn: '지원 철회' };
export const FORMAT_LABELS = { markdown: '글', cover_letter: '자소서 문항', file: '파일' };

/** 버전 폴더 이름: 1 -> v001 */
export const versionDirName = (n) => `v${String(n).padStart(3, '0')}`;

// ---------------------------------------------------------------- 활동 기록 (.logs)
export const TOOL_LABELS = {
  cd_overview: '개요 읽기', cd_list: '목록 읽기', cd_get: '항목 읽기', cd_search: '검색', cd_company_bundle: '기업 묶음 읽기',
  cd_role_report: '직무 보고서 읽기', cd_read_version: '서류 버전 읽기', cd_add_inbox: '공고 추천 추가', cd_add_company: '회사 초안 추가',
  cd_capture_company_page: '홈페이지 페이지 저장', cd_add_company_answer: '기업분석 답 초안 추가', cd_add_posting_analysis: '공고 분석 초안 추가',
  cd_add_experience: '경험 초안 추가', cd_add_interview_question: '면접 질문 초안 추가', cd_add_document_version: '서류 버전 초안 추가',
  'draft.adopt': 'AI 초안 채택', 'draft.dismiss': 'AI 초안 버림', 'inbox.accept': '추천 공고 저장', 'inbox.dismiss': '추천 무시', 'settings.library': '라이브러리 위치 변경',
};

/** 활동 기록 한 줄을 사람이 읽는 문장으로. */
export function activityText(e) {
  const who = e.source === 'mcp' ? `AI(${e.agent ?? '알 수 없음'})` : '내가';
  return `${who} · ${TOOL_LABELS[e.tool] ?? e.tool}${e.ok === false ? ' (실패)' : ''}`;
}

export const AI_VISIBILITY_LABELS = {
  company: '기업 (홈페이지 자료·기업분석 포함)', role: '직무', posting: '공고 (분석 초안 포함)', experience: '경험',
  interviewQuestion: '면접 질문', document: '서류 (이력서·자소서)', application: '지원 현황', inbox: '추천함',
};

// ---------------------------------------------------------------- 지원 상태(공고 목록·대시보드 공용)
/** 지원 기록 하나 → 화면에 보일 상태 {key, label}. key 는 필터·색 구분용. 지원 기록이 없으면 'none'. */
export function applicationStatus(app) {
  if (!app) return { key: 'none', label: '-' };
  const d = app.data ?? app;
  if (d.result === 'failed') return { key: 'failed', label: '불합격' };
  if (d.result === 'withdrawn') return { key: 'closed', label: '마감·포기' };
  if (d.result === 'passed') return { key: 'passed', label: '합격' };
  if (d.stage === 'interested') return { key: 'interested', label: '관심' };
  if (d.stage === 'preparing') return { key: 'preparing', label: '지원 예정' };
  if (d.stage === 'submitted') return { key: 'submitted', label: '서류 제출' };
  return { key: 'progress', label: STAGE_LABELS[d.stage] ?? '진행 중' };
}
export const STATUS_FILTERS = [
  ['interested', '관심'], ['preparing', '지원 예정'], ['submitted', '서류 제출'], ['progress', '서류 합격 이후'],
  ['passed', '합격'], ['failed', '불합격'], ['closed', '마감·포기'], ['none', '지원 기록 없음'],
];

/** 공고별로 가장 최근에 고친 지원 기록. */
export function latestApplicationByPosting(apps) {
  const m = new Map();
  for (const a of apps) {
    const k = a.data.postingId;
    if (!k) continue;
    const cur = m.get(k);
    if (!cur || String(a.data.updatedAt ?? '') > String(cur.data.updatedAt ?? '')) m.set(k, a);
  }
  return m;
}


/** 지원 상태 고르기 칸(노션 지원상태와 같은 8가지). 값은 main 의 APPLICATION_STATUSES 와 같다. */
export const STATUS_SELECT = [
  ['interested', '관심'], ['preparing', '지원 예정'], ['submitted', '서류 제출'], ['doc_passed', '코테·과제'],
  ['interview', '면접'], ['final_passed', '최종 합격'], ['failed', '불합격'], ['withdrawn', '마감·포기'],
];
/** 지원 기록 → 고르기 칸 값. 기록이 없으면 ''. */
export function statusSelectValue(app) {
  const d = app?.data;
  if (!d) return '';
  if (d.result === 'failed' || d.result === 'withdrawn') return d.result;
  if (d.result === 'passed') return 'final_passed';
  return d.stage;
}
