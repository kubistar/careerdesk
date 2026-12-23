// 대시보드: 다가오는 마감, 단계별 지원 수, 근거 없는 기업분석 답 경고, 최근 활동.
import { h } from '../ui/dom.js';
import { card, emptyState, badge, table } from '../ui/components.js';
import { api } from '../api.js';
import {
  KIND_LABELS, STAGE_LABELS, QUESTION_LABELS, formatDateTime, activityText, applicationStatus, latestApplicationByPosting,
} from '../ui/format.js';
import { upcomingDeadlines, stageCounts, answersWithoutEvidence, recentActivity } from '../ui/dashboardData.js';

export async function render(ctx) {
  const kinds = ['company', 'posting', 'experience', 'interviewQuestion', 'document', 'application', 'companyAnswer'];
  const [info, summary, logs, ...lists] = await Promise.all([api.libraryInfo(), api.draftSummary(), api.recentActivity(10), ...kinds.map((k) => api.list(k))]);
  const byKind = Object.fromEntries(kinds.map((k, i) => [k, lists[i]]));
  const { company: companies, posting: postings, application: applications, companyAnswer: answers } = byKind;

  const deadlines = upcomingDeadlines({ applications, postings, limit: 8 });
  const appOf = latestApplicationByPosting(applications);
  const counts = stageCounts(applications);
  const maxCount = Math.max(1, ...counts.stages.map((s) => s.count));
  const noEvidence = answersWithoutEvidence(answers, companies);
  const recent = recentActivity(byKind, { limit: 10, ctx: { postings, companies } });

  const stats = h('div', { class: 'stats' }, Object.entries(info.counts).filter(([k]) => k !== 'inbox' && k !== 'postingAnalysis').map(([k, n]) => h('div', { class: 'stat' },
    h('div', { class: 'stat-num' }, String(n)), h('div', { class: 'stat-label' }, KIND_LABELS[k] ?? k))));

  const deadlineCard = card('다가오는 마감', deadlines.length
    ? table(['남은 날', '공고', '회사', '상태'], deadlines.map((d) => {
      const st = applicationStatus(appOf.get(d.postingId));
      return h('tr', { class: 'clickable', dataset: { deadline: d.deadline }, onclick: () => ctx.navigate(d.kind === 'application' ? '#/documents/applications' : `#/postings/${d.postingId}`) },
        h('td', { class: 'nowrap' }, h('span', { class: `dday${d.days <= 3 ? ' dday-soon' : ''}` }, d.label), h('div', { class: 'muted' }, d.deadline)),
        h('td', { class: 'title-cell' }, h('a', { href: `#/postings/${d.postingId}`, onclick: (e) => e.stopPropagation() }, d.title)),
        h('td', null, d.company || '-'),
        h('td', { class: 'nowrap' }, st.key === 'none' ? badge(d.kind === 'application' ? '지원 현황' : '공고') : h('span', { class: `status-badge s-${st.key}` }, st.label)));
    }))
    : emptyState('다가오는 마감이 없습니다.', '날짜가 지정된 공고나 마감일이 있는 지원 현황이 여기에 모입니다.'));

  const stageCard = card('단계별 지원 수',
    counts.total === 0 ? emptyState('지원 현황이 없습니다.', '공고 상세에서 "지원 현황 만들기"를 눌러 시작하세요.') : h('div', null,
      counts.stages.map((s) => h('div', { class: 'bar-row', dataset: { stage: s.stage } }, h('span', null, STAGE_LABELS[s.stage]),
        h('div', { class: 'bar-track' }, h('div', { class: 'bar-fill', style: { width: `${Math.round((s.count / maxCount) * 100)}%` } })), h('strong', null, String(s.count)))),
      counts.withdrawn ? h('p', { class: 'muted' }, `지원 철회 ${counts.withdrawn}건은 위 막대에서 제외했습니다.`) : null));

  const warnCard = card('근거 없는 기업분석 답', noEvidence.length
    ? h('div', null,
      h('p', { class: 'muted' }, '홈페이지 인용(근거)이 없는 답입니다. 면접·자소서에 쓰기 전에 근거를 붙이세요.'),
      h('ul', { class: 'list-plain' }, noEvidence.map((a) => h('li', null, h('a', { href: `#/companies/${a.companyId}/analysis` }, `${a.companyName} · ${QUESTION_LABELS[a.question] ?? '직접 쓴 질문'}`), a.text ? ` — ${a.text}` : ''))))
    : h('p', { class: 'muted' }, '근거 없는 답이 없습니다.'));

  const aiCard = card('추천함·AI 초안', h('div', { class: 'stats' },
    h('a', { class: 'stat', href: '#/inbox', dataset: { stat: 'inbox-new' } }, h('div', { class: 'stat-num' }, String(summary.inboxNew)), h('div', { class: 'stat-label' }, '추천함 새 항목')),
    h('a', { class: 'stat', href: '#/inbox/drafts', dataset: { stat: 'drafts' } }, h('div', { class: 'stat-num' }, String(summary.drafts)), h('div', { class: 'stat-label' }, '검토 대기 초안'))),
  h('p', { class: 'hint' }, 'AI 가 추가한 것은 모두 여기서 검토한 뒤에만 내 자료가 됩니다.'));

  const logList = logs.length
    ? h('div', null, h('div', { class: 'section-title' }, 'AI 도구·앱 사용 기록'),
      h('ul', { class: 'list-plain', dataset: { role: 'activity-log' } }, logs.map((l) => h('li', null, h('span', { class: 'muted' }, `${formatDateTime(l.at)} · `), activityText(l)))))
    : null;
  const activityCard = card('최근 활동', logList, recent.length
    ? h('div', null, h('div', { class: 'section-title' }, '최근 수정한 항목'), h('ul', { class: 'list-plain' }, recent.map((r) => h('li', null, h('span', { class: 'muted' }, `${formatDateTime(r.at)} · ${KIND_LABELS[r.kind] ?? r.kind} · `), h('a', { href: r.href }, r.title.slice(0, 60)), r.origin === 'ai' ? ` (AI${r.aiAgent ? `: ${r.aiAgent}` : ''})` : ''))))
    : (logList ? null : emptyState('아직 활동이 없습니다.')),
  h('p', { class: 'hint' }, '사용 기록은 도구 이름과 ID 만 남기며 본문은 기록하지 않습니다.'));

  return {
    title: '대시보드', sub: '다가오는 마감과 지원 현황을 한눈에 봅니다.',
    node: h('div', { class: 'stack' }, card('내 라이브러리', stats), h('div', { class: 'dash-grid' }, deadlineCard, stageCard), h('div', { class: 'dash-grid' }, warnCard, aiCard), activityCard),
  };
}
