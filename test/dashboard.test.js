import { test } from 'node:test';
import assert from 'node:assert/strict';
import { upcomingDeadlines, stageCounts, answersWithoutEvidence, recentActivity } from '../src/renderer/ui/dashboardData.js';
import { daysUntil, dDay } from '../src/renderer/ui/format.js';

const today = new Date(2026, 11, 23, 15, 30); // 2026-12-23 오후 (로컬)
const P = (id, o = {}) => ({ id, data: { title: id, companyName: 'A', deadline: null, deadlineType: 'unknown', relation: 'target', ...o } });
const A = (id, postingId, o = {}) => ({ id, data: { postingId, stage: 'interested', result: 'pending', deadline: null, ...o } });

test('daysUntil/dDay: 시각과 무관하게 날짜만 비교', () => {
  assert.equal(daysUntil('2026-12-23', today), 0);
  assert.equal(daysUntil('2026-12-24', today), 1);
  assert.equal(daysUntil('2026-12-22', today), -1);
  assert.equal(daysUntil('2027-01-01', today), 9);
  assert.equal(daysUntil('2028-02-29', new Date(2028, 1, 28)), 1);
  assert.equal(daysUntil('', today), null);
  assert.equal(daysUntil('2026/12/24', today), null);
  assert.equal(dDay('2026-12-23', today), 'D-day');
  assert.equal(dDay('2026-12-30', today), 'D-7');
  assert.equal(dDay('2026-12-01', today), '마감됨');
  assert.equal(daysUntil('2026-12-24', new Date(2026, 11, 23, 0, 0, 1)), 1);
  assert.equal(daysUntil('2026-12-24', new Date(2026, 11, 23, 23, 59, 59)), 1);
});

test('다가오는 마감: D-day 가 가까운 순, 지난 것·제출 후·경쟁사는 제외', () => {
  const postings = [
    P('pst_far', { deadline: '2027-02-01', deadlineType: 'date' }),
    P('pst_soon', { deadline: '2026-12-25', deadlineType: 'date' }),
    P('pst_today', { deadline: '2026-12-23', deadlineType: 'date' }),
    P('pst_past', { deadline: '2026-12-01', deadlineType: 'date' }),
    P('pst_rolling', { deadlineType: 'rolling', deadline: '2026-12-24' }),
    P('pst_comp', { deadline: '2026-12-24', deadlineType: 'date', relation: 'competitor' }),
    P('pst_app1', { deadline: '2026-12-31', deadlineType: 'date' }),
    P('pst_app2', { deadline: '2027-03-01', deadlineType: 'date' }),
    P('pst_sub', { deadline: '2026-12-24', deadlineType: 'date' }),
    P('pst_done', { deadline: '2026-12-24', deadlineType: 'date' }),
  ];
  const applications = [
    A('app_1', 'pst_app1', { stage: 'preparing', deadline: '2026-12-24' }), // 공고가 날짜 마감이면 공고 값이 우선(12-31)
    A('app_2', 'pst_app2', { stage: 'interested' }), // 마감일이 없으면 공고 것
    A('app_3', 'pst_sub', { stage: 'submitted' }),
    A('app_4', 'pst_done', { stage: 'interested', result: 'withdrawn' }),
  ];
  const got = upcomingDeadlines({ applications, postings, today, limit: 0 });
  assert.deepEqual(got.map((d) => `${d.kind}:${d.id}:${d.days}`), [
    'posting:pst_today:0', 'posting:pst_soon:2', 'application:app_1:8', 'posting:pst_far:40', 'application:app_2:68',
  ]);
  assert.deepEqual(got.map((d) => d.days), [...got.map((d) => d.days)].sort((a, b) => a - b));
  assert.equal(got[0].label, 'D-day');
  assert.equal(got[2].label, 'D-8');
  assert.equal(got.find((d) => d.id === 'pst_app1'), undefined, '지원 현황이 있는 공고는 공고로 또 나오지 않는다');
  assert.equal(upcomingDeadlines({ applications, postings, today, limit: 2 }).length, 2);
});

test('같은 날 마감이면 지원 현황이 공고보다 먼저, 그다음 제목순', () => {
  const postings = [P('pst_b', { title: '나', deadline: '2026-12-30', deadlineType: 'date' }), P('pst_a', { title: '가', deadline: '2026-12-30', deadlineType: 'date' }), P('pst_c', { title: '다', deadline: '2026-12-30', deadlineType: 'date' })];
  const got = upcomingDeadlines({ postings, applications: [A('app_1', 'pst_c')], today });
  assert.deepEqual(got.map((d) => d.id), ['app_1', 'pst_a', 'pst_b']);
});

test('단계별 지원 수: 철회는 따로 센다', () => {
  const c = stageCounts([A('1', 'p', { stage: 'interview' }), A('2', 'p', { stage: 'interview' }), A('3', 'p', { stage: 'submitted', result: 'failed' }), A('4', 'p', { stage: 'preparing', result: 'withdrawn' })]);
  assert.deepEqual(c.stages.map((s) => s.count), [0, 0, 1, 0, 2, 0]);
  assert.equal(c.withdrawn, 1);
  assert.equal(c.total, 4);
  assert.deepEqual(stageCounts([]).stages.map((s) => s.count), [0, 0, 0, 0, 0, 0]);
});

test('근거 없는 기업분석 답: AI 초안은 제외', () => {
  const ans = (id, evidence, draft = false) => ({ id, body: '답 본문', data: { companyId: 'cmp_1', question: 'mission', evidence, draft } });
  const got = answersWithoutEvidence([ans('a', []), ans('b', [{ pageId: 'pg_1' }]), ans('c', [], true)], [{ id: 'cmp_1', data: { name: 'A사' } }]);
  assert.deepEqual(got.map((x) => x.id), ['a']);
  assert.equal(got[0].companyName, 'A사');
});

test('최근 활동: updatedAt 최신순 10개', () => {
  const mk = (id, at, extra = {}) => ({ id, data: { title: id, name: id, question: id, updatedAt: at, origin: 'user', aiAgent: null, ...extra } });
  const byKind = {
    experience: Array.from({ length: 8 }, (_, i) => mk(`e${i}`, `2026-12-${String(10 + i).padStart(2, '0')}T00:00:00.000Z`)),
    interviewQuestion: Array.from({ length: 5 }, (_, i) => mk(`q${i}`, `2026-12-${String(1 + i).padStart(2, '0')}T00:00:00.000Z`)),
    document: [mk('d1', '2026-12-20T00:00:00.000Z', { origin: 'ai', aiAgent: 'claude' })],
    weird: [mk('x', '2030-01-01T00:00:00.000Z')],
  };
  const r = recentActivity(byKind, { limit: 10 });
  assert.equal(r.length, 10);
  assert.equal(r[0].id, 'd1');
  assert.equal(r[0].origin, 'ai');
  assert.equal(r[0].href, '#/documents/d1');
  assert.ok(!r.some((x) => x.id === 'x'), '모르는 종류는 무시');
  assert.deepEqual(r.slice(1, 4).map((x) => x.id), ['e7', 'e6', 'e5']);
});
