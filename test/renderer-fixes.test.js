// 수정 B: 렌더러 순수 함수 (새로고침 정책, 경험 연결 조회, 마감 우선순위, 초안 비교·채택 안내).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decideRefresh, SELF_WRITE_WINDOW_MS } from '../src/renderer/ui/refreshPolicy.js';
import { experiencesOfPosting, experiencesOfKeyword } from '../src/renderer/ui/links.js';
import { effectiveDeadline, upcomingDeadlines } from '../src/renderer/ui/dashboardData.js';
import { compareKeys, draftRows, adoptSummary, FIELD_LABELS } from '../src/renderer/ui/draftFields.js';

test('M3 새로고침 정책: 상관없는 종류·빈 목록은 무시, 편집 중·모달은 띠, 그 외는 다시 그림', () => {
  assert.equal(decideRefresh({ watch: ['posting'], kinds: ['experience'] }), 'ignore');
  assert.equal(decideRefresh({ watch: [], kinds: ['posting'] }), 'ignore');
  assert.equal(decideRefresh({ watch: ['posting'], kinds: ['posting'], dirty: true }), 'banner');
  assert.equal(decideRefresh({ watch: null, kinds: ['x'], modalOpen: true }), 'banner');
  assert.equal(decideRefresh({ watch: null, kinds: ['x'] }), 'render');
});

test('M3: 연습 화면 등 보호된 화면은 내 저장 직후 알림을 무시하고, 다른 곳의 변경은 띠만 보인다', () => {
  const base = { watch: ['interviewQuestion'], kinds: ['interviewQuestion'], protectedView: true };
  assert.equal(decideRefresh({ ...base, msSinceSelfWrite: 100 }), 'ignore');
  assert.equal(decideRefresh({ ...base, msSinceSelfWrite: SELF_WRITE_WINDOW_MS + 1 }), 'banner');
  assert.equal(decideRefresh({ ...base }), 'banner');
  // 보호된 화면은 편집 중이 아니어도 절대 자동으로 다시 그리지 않는다
  assert.notEqual(decideRefresh({ ...base, dirty: false, msSinceSelfWrite: 99999 }), 'render');
});

const E = (id, o = {}) => ({ id, data: { title: id, links: { valueRefs: [], keywords: [], postingIds: [] }, ...o } });

test('M5: 공고·키워드에 연결한 경험 조회', () => {
  const exps = [
    E('exp_1', { links: { valueRefs: [], keywords: ['spring', '성능 최적화'], postingIds: ['pst_a'] } }),
    E('exp_2', { links: { valueRefs: [], keywords: ['Spring '], postingIds: ['pst_b', 'pst_a'] } }),
    E('exp_3', { links: undefined }),
  ];
  assert.deepEqual(experiencesOfPosting('pst_a', exps).map((e) => e.id), ['exp_1', 'exp_2']);
  assert.deepEqual(experiencesOfPosting('pst_b', exps).map((e) => e.id), ['exp_2']);
  assert.deepEqual(experiencesOfPosting('pst_none', exps), []);
  assert.deepEqual(experiencesOfKeyword('SPRING', exps).map((e) => e.id), ['exp_1', 'exp_2'], '대소문자·공백 무시');
  assert.deepEqual(experiencesOfKeyword('성능 최적화', exps).map((e) => e.id), ['exp_1']);
  assert.deepEqual(experiencesOfKeyword('', exps), []);
  assert.deepEqual(experiencesOfKeyword('java', []), []);
});

test('L2: 공고가 날짜 마감이면 공고 값 우선, 아니면 지원 기록 값', () => {
  const app = (d) => ({ id: 'app_1', data: { postingId: 'pst_1', stage: 'preparing', result: 'pending', deadline: d } });
  const pst = (type, d) => ({ id: 'pst_1', data: { title: 't', companyName: 'c', deadlineType: type, deadline: d, relation: 'target' } });
  assert.deepEqual(effectiveDeadline(app('2026-01-01'), pst('date', '2026-02-02')), { deadline: '2026-02-02', source: 'posting' });
  assert.deepEqual(effectiveDeadline(app('2026-01-01'), pst('rolling', null)), { deadline: '2026-01-01', source: 'application' });
  assert.deepEqual(effectiveDeadline(app(null), pst('unknown', null)), { deadline: null, source: null });
  assert.deepEqual(effectiveDeadline(app('2026-01-01'), undefined), { deadline: '2026-01-01', source: 'application' });
  // 공고 마감을 고치면 지원 현황 마감도 따라간다
  const today = new Date(2026, 0, 10);
  const got = upcomingDeadlines({ applications: [app('2026-01-12')], postings: [pst('date', '2026-01-20')], today });
  assert.equal(got[0].deadline, '2026-01-20');
});

test('H2 화면: 비교 칸에 COPY_FIELDS 전부, 기본 체크용 라벨, 채택 결과 안내', () => {
  const qCopy = ['body', 'question', 'category', 'scope', 'companyId', 'postingId', 'evidenceExperienceIds', 'valueRefs', 'keywords', 'followUps'];
  const keys = compareKeys('interviewQuestion', qCopy);
  for (const k of qCopy) assert.ok(keys.includes(k), `${k} 표시`);
  assert.equal(new Set(keys).size, keys.length, '중복 없음');
  const eKeys = compareKeys('experience', ['body', 'title', 'teamSize', 'tags', 'links']);
  assert.ok(eKeys.includes('teamSize') && eKeys.includes('tags'));
  const rows = draftRows('experience', { data: { title: 't', teamSize: 5, tags: ['a', 'b'] }, body: '' }, eKeys);
  assert.equal(rows.find((r) => r.key === 'teamSize').text, '5');
  assert.equal(rows.find((r) => r.key === 'tags').text, 'a\nb');
  for (const k of [...qCopy, 'teamSize', 'tags']) assert.ok(FIELD_LABELS[k], `${k} 라벨`);

  const s = adoptSummary({ adopted: 'x', copiedInto: 'y', fields: ['title', 'tags'], skipped: ['teamSize'], backup: '.trash/x' });
  assert.deepEqual(s.skipped, ['팀 규모']);
  assert.match(s.message, /제목, 태그/);
  assert.match(s.message, /건너뜀: 팀 규모/);
  assert.match(s.message, /휴지통/);
  const s2 = adoptSummary({ adopted: 'x', fields: ['title'], skipped: [] });
  assert.equal(s2.skipped.length, 0);
  assert.doesNotMatch(s2.message, /건너뜀/);
});
