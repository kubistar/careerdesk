// 노션 동기화 순수 로직: 상태 매핑, 값 비교, 짝 맞추기, 3-way 계획, 가져오기 범위. (네트워크·파일 없음)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withDefaults } from '../src/core/schema.js';
import {
  labelToState, stateToLabel, STATUS_LABELS, snapKey, normalizeCompany, enabledFields, parseNotionPage, appFieldValues,
  decideFields, buildPlan, toNotionProperties, DEFAULT_MAPPING, FIELDS,
} from '../src/core/notionSync.js';
import { extractNotionId } from '../src/main/notion/client.js';
import { notionPage, uid, SCHEMA_TYPES, settings } from './notionHelpers.js';

let seq = 0;
const pid = () => `pst_20260101_${String(++seq).padStart(8, '0')}`;
const posting = (over = {}) => ({ id: pid(), kind: 'posting', data: withDefaults('posting', { title: '백엔드', companyName: '가나다', url: '', ...over }), body: '' });
const application = (postingId, over = {}, body = '') => ({ id: `app_20260101_${String(++seq).padStart(8, '0')}`, kind: 'application', data: withDefaults('application', { postingId, ...over }), body });
const ENABLED = enabledFields(DEFAULT_MAPPING, SCHEMA_TYPES);
const emptyState = () => ({ links: {}, tombstones: { pages: {}, postings: {} } });

test('상태 매핑 노션 → 앱', () => {
  assert.deepEqual(labelToState('관심'), { stage: 'interested', result: 'pending' });
  assert.deepEqual(labelToState('지원예정'), { stage: 'preparing', result: 'pending' });
  assert.deepEqual(labelToState('서류제출'), { stage: 'submitted', result: 'pending' });
  assert.deepEqual(labelToState('코테/과제'), { stage: 'doc_passed', result: 'pending' });
  assert.deepEqual(labelToState('면접'), { stage: 'interview', result: 'pending' });
  assert.deepEqual(labelToState('최종합격'), { stage: 'final', result: 'passed' });
  assert.deepEqual(labelToState('불합격'), { stage: null, result: 'failed' });
  assert.deepEqual(labelToState('마감/포기'), { stage: null, result: 'withdrawn' });
  assert.equal(labelToState('없는 상태'), null);
  assert.equal(labelToState('toString'), null);
  assert.equal(STATUS_LABELS.length, 8);
});

test('상태 매핑 앱 → 노션 (역방향 규칙)', () => {
  assert.equal(stateToLabel('submitted', 'failed'), '불합격');
  assert.equal(stateToLabel('interview', 'withdrawn'), '마감/포기');
  assert.equal(stateToLabel('final', 'passed'), '최종합격');
  assert.equal(stateToLabel('final', 'pending'), '면접');
  assert.equal(stateToLabel('interested', 'pending'), '관심');
  assert.equal(stateToLabel('preparing', 'pending'), '지원예정');
  assert.equal(stateToLabel('doc_passed', 'pending'), '코테/과제');
  assert.equal(stateToLabel('interview', 'passed'), '면접');
  // 되돌려 읽어도 같은 이름
  for (const l of ['관심', '지원예정', '서류제출', '코테/과제', '면접', '최종합격']) {
    const s = labelToState(l);
    assert.equal(stateToLabel(s.stage, s.result), l);
  }
});

test('값 비교 키: 회사명 정규화, URL 추적 파라미터, 메모는 해시', () => {
  assert.equal(normalizeCompany('(주) 가나다'), normalizeCompany('주식회사가나다'));
  assert.equal(normalizeCompany('㈜가나다'), '가나다');
  assert.equal(snapKey('url', 'https://a.com/x?utm_source=1'), snapKey('url', 'https://a.com/x'));
  assert.match(snapKey('memo', '비밀 메모'), /^sha256:[0-9a-f]{64}$/);
  assert.ok(!snapKey('memo', '비밀 메모').includes('비밀'));
  assert.equal(snapKey('status', ''), '관심');
  assert.equal(snapKey('deadline', '2026-03-01T10:00:00+09:00'), '2026-03-01');
});

test('extractNotionId: 주소·ID 에서 DB ID 를 뽑고 보기(v=) ID 는 무시', () => {
  const id = '0123456789abcdef0123456789abcdef';
  const dashed = '01234567-89ab-cdef-0123-456789abcdef';
  assert.equal(extractNotionId(`https://www.notion.so/ws/공고-${id}?v=ffffffffffffffffffffffffffffffff`), dashed);
  assert.equal(extractNotionId(`https://app.notion.com/p/${id}`), dashed);
  assert.equal(extractNotionId(id), dashed);
  assert.equal(extractNotionId(dashed), dashed);
  assert.equal(extractNotionId(`https://evil.example.com/${id}`), null);
  assert.equal(extractNotionId(`http://www.notion.so/${id}`), null);
  assert.equal(extractNotionId('안녕'), null);
});

test('enabledFields: 매핑한 속성이 없거나 종류가 틀리면 제외', () => {
  const m = { ...DEFAULT_MAPPING, 지원일: 'x', memo: '없는속성', deadline: '공고링크', applied: '' };
  const en = enabledFields(m, SCHEMA_TYPES);
  assert.ok(en.has('title') && en.has('status') && en.has('url'));
  assert.ok(!en.has('memo') && !en.has('deadline') && !en.has('applied'));
});

test('parseNotionPage / toNotionProperties', () => {
  const p = parseNotionPage(notionPage(1, { title: '제목', company: '회사', url: 'https://a.com/1', deadline: '2026-05-01', status: '면접' }), DEFAULT_MAPPING, ENABLED);
  assert.deepEqual(p.fields, { title: '제목', company: '회사', url: 'https://a.com/1', deadline: '2026-05-01', applied: '', interview: '', memo: '', status: '면접' });
  const props = toNotionProperties({ title: 'T', deadline: '', status: '면접', url: 'https://a.com' }, DEFAULT_MAPPING, SCHEMA_TYPES);
  assert.deepEqual(props.공고명, { title: [{ type: 'text', text: { content: 'T' } }] });
  assert.deepEqual(props.마감일, { date: null });
  assert.deepEqual(props.지원상태, { status: { name: '면접' } });
});

function decide(app, notion, base, extra = {}) {
  const full = (o) => Object.fromEntries(FIELDS.map((f) => [f, o[f] ?? (f === 'status' ? '관심' : '')]));
  const a = full(app); const n = full(notion);
  const b = base ? Object.fromEntries(Object.entries(base).map(([f, v]) => [f, snapKey(f, v)])) : undefined;
  return decideFields({ app: a, notion: n, base: b, enabled: ENABLED, pairId: 'P', ...extra });
}

test('3-way: 노션만 바뀌면 앱에, 앱만 바뀌면 노션에', () => {
  const base = { title: 'A', company: 'C' };
  let d = decide({ title: 'A', company: 'C' }, { title: 'A 수정', company: 'C' }, base);
  assert.deepEqual(d.toApp.map((c) => c.field), ['title']);
  assert.equal(d.toNotion.length + d.conflicts.length, 0);
  d = decide({ title: 'A', company: 'C 수정' }, { title: 'A', company: 'C' }, base);
  assert.deepEqual(d.toNotion.map((c) => c.field), ['company']);
  assert.equal(d.toApp.length + d.conflicts.length, 0);
});

test('3-way: 양쪽이 다르게 바뀌면 충돌로만 보고하고 건드리지 않는다', () => {
  const d = decide({ title: '앱 수정' }, { title: '노션 수정' }, { title: '원래' });
  assert.equal(d.conflicts.length, 1);
  assert.equal(d.conflicts[0].id, 'P:title');
  assert.equal(d.toApp.length + d.toNotion.length, 0);
});

test('충돌: 사용자가 고른 쪽으로 해결', () => {
  const d1 = decide({ title: '앱' }, { title: '노션' }, { title: '원래' }, { resolutions: { 'P:title': 'notion' } });
  assert.deepEqual(d1.toApp, [{ field: 'title', to: '노션' }]);
  const d2 = decide({ title: '앱' }, { title: '노션' }, { title: '원래' }, { resolutions: { 'P:title': 'app' } });
  assert.deepEqual(d2.toNotion, [{ field: 'title', to: '앱' }]);
});

test('양쪽이 같은 값으로 바뀌었으면 아무 일도 없다', () => {
  const d = decide({ title: '같음' }, { title: '같음' }, { title: '원래' });
  assert.equal(d.toApp.length + d.toNotion.length + d.conflicts.length, 0);
});

test('첫 연결(스냅숏 없음): 빈 쪽을 채우고, 둘 다 값이 다르면 충돌', () => {
  const d = decide({ title: 'T', company: '', deadline: '2026-01-02' }, { title: 'T', company: '노션회사', deadline: '' }, undefined);
  assert.deepEqual(d.toApp, [{ field: 'company', to: '노션회사' }]);
  assert.deepEqual(d.toNotion, [{ field: 'deadline', to: '2026-01-02' }]);
  const c = decide({ title: 'T1' }, { title: 'T2' }, undefined);
  assert.equal(c.conflicts.length, 1);
});

test('상태: 알 수 없는 노션 상태는 건너뛰고, 옵션이 없는 상태는 노션에 쓰지 않는다', () => {
  let d = decide({ status: '관심' }, { status: '이상한상태' }, { status: '관심' });
  assert.equal(d.toApp.length, 0);
  assert.match(d.warnings.join(), /알 수 없는 지원 상태/);
  d = decide({ status: '면접' }, { status: '관심' }, { status: '관심' }, { statusOptions: new Set(['관심']) });
  assert.equal(d.toNotion.length, 0);
  assert.match(d.warnings.join(), /옵션이 없어/);
  d = decide({ status: '면접' }, { status: '관심' }, { status: '관심' }, { statusOptions: new Set(['관심', '면접']) });
  assert.deepEqual(d.toNotion, [{ field: 'status', to: '면접' }]);
});

test('상태: 지원 기록이 없는 앱 공고와 노션 "관심"/빈 값은 같은 것으로 본다', () => {
  const p = posting();
  assert.equal(appFieldValues(p, null).status, '관심');
  const d = decide({ status: '관심' }, { status: '' }, { status: '관심' });
  assert.equal(d.toApp.length + d.toNotion.length, 0);
});

test('메모가 20만자(2000자×100조각)를 넘으면 메모는 맞추지 않는다', () => {
  const d = decide({ memo: 'x'.repeat(200_001) }, { memo: '' }, { memo: '' });
  assert.equal(d.toNotion.length, 0);
  assert.match(d.warnings.join(), /메모/);
});

function plan({ pages = [], postings = [], applications = [], state = emptyState(), over = {} } = {}) {
  return buildPlan({ pages, postings, applications, state, settings: settings(over), schemaTypes: SCHEMA_TYPES, statusOptions: new Set(STATUS_LABELS) });
}

test('짝 맞추기: 정규화한 URL 이 같으면 같은 공고', () => {
  const p = posting({ url: 'https://jobs.example.com/1?utm_source=x', title: '다른 이름', companyName: '다른 회사' });
  const r = plan({ postings: [p], pages: [notionPage(1, { title: '노션 이름', company: '노션 회사', url: 'https://jobs.example.com/1/' })] });
  assert.equal(r.ops.pairs.length, 1);
  assert.equal(r.ops.pairs[0].postingId, p.id);
  assert.equal(r.summary.createInApp.length, 0);
  assert.equal(r.summary.createInNotion.length, 0);
});

test('짝 맞추기: URL 이 없으면 회사명((주) 제거)+공고명이 같을 때', () => {
  const p = posting({ title: '백엔드  개발자', companyName: '(주)가나다' });
  const r = plan({ postings: [p], pages: [notionPage(1, { title: '백엔드 개발자', company: '주식회사 가나다' })] });
  assert.equal(r.ops.pairs.length, 1);
  // 회사만 같고 공고명이 다르면 다른 공고
  const r2 = plan({ postings: [p], pages: [notionPage(1, { title: '프론트엔드', company: '가나다' })] });
  assert.equal(r2.ops.pairs.length, 0);
  assert.equal(r2.summary.createInApp.length, 1);
  assert.equal(r2.summary.createInNotion.length, 1);
});

test('짝 맞추기: 노션 행 하나는 한 공고에만 붙는다', () => {
  const a = posting({ url: 'https://x.com/1' }); const b = posting({ url: 'https://x.com/1/' });
  const r = plan({ postings: [a, b], pages: [notionPage(1, { title: 't', url: 'https://x.com/1' })] });
  assert.equal(r.ops.pairs.length, 1);
  assert.equal(r.summary.createInNotion.length, 1);
});

test('가져오기 범위: 전부 / 마감·포기 빼고 / 진행 중만', () => {
  const statuses = ['관심', '지원예정', '서류제출', '코테/과제', '면접', '최종합격', '불합격', '마감/포기'];
  const pages = statuses.map((s, i) => notionPage(i + 1, { title: `공고${i}`, company: `회사${i}`, status: s }));
  const names = (over) => plan({ pages, over }).summary.createInApp.map((c) => c.status);
  assert.equal(names({ scope: 'all' }).length, 8);
  assert.deepEqual(names({ scope: 'exclude_closed' }), statuses.filter((s) => s !== '마감/포기'));
  assert.deepEqual(names({ scope: 'active' }), ['관심', '지원예정', '서류제출', '코테/과제', '면접']);
  assert.equal(plan({ pages, over: { scope: 'active' } }).summary.skippedScope, 3);
});

test('앱에 이미 같은 URL 이 있는데 짝이 안 된 노션 행(중복)은 가져오지 않는다', () => {
  const p = posting({ url: 'https://x.com/1' });
  const pages = [notionPage(1, { title: 'a', url: 'https://x.com/1' }), notionPage(2, { title: 'b', url: 'https://x.com/1' })];
  const r = plan({ postings: [p], pages });
  assert.equal(r.summary.createInApp.length, 0);
  assert.match(r.summary.warnings.join(), /이미 있어/);
});

test('pushNew 를 끄면 노션에 새 행을 만들지 않고, 경쟁사·제목 없는 공고는 제외', () => {
  const a = posting({ title: '새 공고' }); const c = posting({ title: '경쟁사', relation: 'competitor' });
  assert.equal(plan({ postings: [a, c] }).summary.createInNotion.length, 1);
  assert.equal(plan({ postings: [a, c], over: { pushNew: false } }).summary.createInNotion.length, 0);
});

test('삭제는 연결만 끊는다: 앱 공고가 휴지통으로, 노션 행이 사라졌을 때', () => {
  const kept = posting({ url: 'https://x.com/kept' });
  const gone = posting({ url: 'https://x.com/gone' }); // 노션에서 사라짐
  const state = emptyState();
  state.links[kept.id] = { pageId: uid(1), snapshot: {} };
  state.links[gone.id] = { pageId: uid(2), snapshot: {} };
  state.links['pst_20260101_zzzzzzzz'] = { pageId: uid(3), snapshot: {} }; // 앱에서 사라짐
  const r = plan({ postings: [kept, gone], state, pages: [notionPage(1, { title: kept.data.title, url: 'https://x.com/kept' }), notionPage(3, { title: '앱에서 지운 공고', company: 'Z' })] });
  assert.equal(r.summary.unlink.length, 2);
  assert.deepEqual(r.ops.unlinkOps.map((u) => u.tombstone).sort(), ['page', 'posting']);
  // 앱에서 지운 공고의 노션 행은 다시 가져오지 않는다
  assert.equal(r.summary.createInApp.length, 0);
  assert.equal(r.summary.createInNotion.length, 0);
});

test('노션 휴지통·보관 행은 없는 것으로 본다', () => {
  const pg = notionPage(1, { title: '보관됨', company: 'C' });
  pg.archived = true;
  const r = plan({ pages: [pg] });
  assert.equal(r.summary.createInApp.length, 0);
});

test('앱에서 바뀐 공고는 노션 수정으로, 충돌은 충돌로 계획에 나온다', () => {
  const p = posting({ url: 'https://x.com/1', title: '앱에서 바꾼 제목' });
  const state = emptyState();
  const snap = Object.fromEntries(FIELDS.map((f) => [f, f === 'status' ? '관심' : '']));
  state.links[p.id] = { pageId: uid(1), snapshot: { ...snap, title: '원래', url: snapKey('url', 'https://x.com/1'), company: snapKey('company', '가나다') } };
  let r = plan({ postings: [p], state, pages: [notionPage(1, { title: '원래', company: '가나다', url: 'https://x.com/1' })] });
  assert.equal(r.summary.updateNotion.length, 1);
  assert.deepEqual(r.summary.updateNotion[0].fields, ['title']);
  r = plan({ postings: [p], state, pages: [notionPage(1, { title: '노션에서도 바꿈', company: '가나다', url: 'https://x.com/1' })] });
  assert.equal(r.summary.conflicts.length, 1);
  assert.equal(r.summary.updateApp.length + r.summary.updateNotion.length, 0);
});

test('지원 기록이 있는 공고의 필드 값 읽기', () => {
  const p = posting({ deadline: '2026-04-01', deadlineType: 'date' });
  const a = application(p.id, { stage: 'interview', result: 'pending', submittedAt: '2026-03-02T01:00:00.000Z', interviews: [{ round: 1, at: '2026-03-20', format: '', note: '' }] }, '메모 내용');
  assert.deepEqual(appFieldValues(p, a), {
    title: '백엔드', company: '가나다', url: '', deadline: '2026-04-01', applied: '2026-03-02', interview: '2026-03-20', memo: '메모 내용', status: '면접',
  });
});
