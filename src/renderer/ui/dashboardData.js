// 대시보드 계산 (순수 함수, DOM 없음).
import { daysUntil, dDay } from './format.js';

const OPEN_STAGES = ['interested', 'preparing'];
export const STAGE_ORDER = ['interested', 'preparing', 'submitted', 'doc_passed', 'interview', 'final'];

/**
 * 지원 기록의 실제 마감일. 공고가 날짜 마감(deadlineType==='date')이면 공고 값이 우선(공고에서 날짜를 고쳐도 따라가게),
 * 아니면 지원 기록에 직접 적은 값. 반환 {deadline, source:'posting'|'application'|null}.
 */
export function effectiveDeadline(application, posting) {
  if (posting?.data?.deadlineType === 'date' && posting.data.deadline) return { deadline: posting.data.deadline, source: 'posting' };
  const own = application?.data?.deadline ?? null;
  return { deadline: own, source: own ? 'application' : null };
}

/**
 * 다가오는 마감. 오늘(D-day) 포함, 지난 것은 뺀다. 남은 날수 오름차순 → 같은 날이면 지원 현황이 먼저 → 제목순.
 *  - 지원 현황: 결과가 진행 중이고 아직 제출 전(관심·준비 중) 단계인 것. 마감일은 공고의 날짜 마감이 우선, 아니면 지원 기록의 마감일.
 *  - 공고: 날짜 지정 마감이 있고 지원 대상(target)이며 지원 현황이 아직 없는 것.
 */
export function upcomingDeadlines({ applications = [], postings = [], today = new Date(), limit = 10 } = {}) {
  const byPosting = new Map(postings.map((p) => [p.id, p]));
  const items = [];
  const covered = new Set();
  for (const a of applications) {
    covered.add(a.data.postingId);
    if (a.data.result !== 'pending' || !OPEN_STAGES.includes(a.data.stage)) continue;
    const p = byPosting.get(a.data.postingId);
    const { deadline } = effectiveDeadline(a, p);
    const days = daysUntil(deadline, today);
    if (days === null || days < 0) continue;
    items.push({ kind: 'application', id: a.id, postingId: a.data.postingId, title: p?.data.title ?? '(삭제된 공고)', company: p?.data.companyName ?? '', deadline, days, label: dDay(deadline, today) });
  }
  for (const p of postings) {
    if (covered.has(p.id) || p.data.deadlineType !== 'date' || p.data.relation !== 'target') continue;
    const days = daysUntil(p.data.deadline, today);
    if (days === null || days < 0) continue;
    items.push({ kind: 'posting', id: p.id, postingId: p.id, title: p.data.title, company: p.data.companyName ?? '', deadline: p.data.deadline, days, label: dDay(p.data.deadline, today) });
  }
  items.sort((x, y) => x.days - y.days || (x.kind === y.kind ? 0 : x.kind === 'application' ? -1 : 1) || x.title.localeCompare(y.title, 'ko'));
  return limit ? items.slice(0, limit) : items;
}

/** 단계별 지원 수. 지원 철회(withdrawn)는 따로 센다. */
export function stageCounts(applications = []) {
  const counts = Object.fromEntries(STAGE_ORDER.map((s) => [s, 0]));
  let withdrawn = 0;
  for (const a of applications) {
    if (a.data.result === 'withdrawn') { withdrawn += 1; continue; }
    if (a.data.stage in counts) counts[a.data.stage] += 1;
  }
  return { stages: STAGE_ORDER.map((stage) => ({ stage, count: counts[stage] })), withdrawn, total: applications.length };
}

/** 근거(인용)가 없는 기업분석 답. AI 초안은 제외(검토 전). */
export function answersWithoutEvidence(answers = [], companies = []) {
  return answers
    .filter((a) => !a.data.draft && (a.data.evidence ?? []).length === 0)
    .map((a) => ({ id: a.id, companyId: a.data.companyId, companyName: companies.find((c) => c.id === a.data.companyId)?.data.name ?? '(삭제된 기업)', question: a.data.question, text: (a.body ?? '').slice(0, 60) }));
}

const TITLE = {
  company: (r) => r.data.name,
  posting: (r) => r.data.title,
  experience: (r) => r.data.title,
  interviewQuestion: (r) => r.data.question,
  document: (r) => r.data.title,
  application: (r, ctx) => ctx.postings?.find((p) => p.id === r.data.postingId)?.data.title ?? '지원 기록',
  companyAnswer: (r, ctx) => `${ctx.companies?.find((c) => c.id === r.data.companyId)?.data.name ?? ''} 기업분석 답`.trim(),
};
export const ACTIVITY_KINDS = Object.keys(TITLE);

const HREF = {
  company: (r) => `#/companies/${r.id}`,
  posting: (r) => `#/postings/${r.id}`,
  experience: (r) => `#/experiences/${r.id}`,
  interviewQuestion: (r) => `#/interview/${r.id}`,
  document: (r) => `#/documents/${r.id}`,
  application: () => '#/documents/applications',
  companyAnswer: (r) => `#/companies/${r.data.companyId}/analysis`,
};

/** 최근 활동: updatedAt 이 최근인 순. byKind: {kind: records[]}. (로그 기반 활동은 4단계) */
export function recentActivity(byKind, { limit = 10, ctx = {} } = {}) {
  const all = [];
  for (const [kind, recs] of Object.entries(byKind)) {
    if (!TITLE[kind]) continue;
    for (const r of recs ?? []) all.push({ kind, id: r.id, title: TITLE[kind](r, ctx) || '(제목 없음)', at: r.data.updatedAt, origin: r.data.origin, aiAgent: r.data.aiAgent, href: HREF[kind](r) });
  }
  all.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  return all.slice(0, limit);
}
