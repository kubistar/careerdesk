import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withDefaults, normalize, validate, KINDS } from '../src/core/schema.js';
import { newId, KIND_TO_PREFIX } from '../src/core/ids.js';

const make = (kind, extra = {}) => ({ id: newId(KIND_TO_PREFIX[kind]), ...withDefaults(kind, extra) });

test('모든 종류의 기본값에 공통 필드가 있다', () => {
  for (const kind of KINDS) {
    const d = withDefaults(kind);
    for (const k of ['createdAt', 'updatedAt', 'origin', 'aiAgent', 'draft', 'draftFor', 'adoptedAt', 'tags']) assert.ok(k in d, `${kind}.${k}`);
  }
});

test('회사: 이름 없으면 한국어 오류, 있으면 통과', () => {
  assert.ok(validate('company', make('company')).some((m) => m.includes('회사 이름')));
  assert.deepEqual(validate('company', make('company', { name: '테스트(주)' })), []);
});

test('회사: 홈페이지 주소·가치 key 검증', () => {
  assert.ok(validate('company', make('company', { name: 'a', homepageUrl: 'ftp://x' })).length);
  assert.ok(validate('company', make('company', { name: 'a', values: [{ key: '한글', label: 'x', answerId: null }] })).length);
  assert.deepEqual(validate('company', make('company', { name: 'a', values: [{ key: 'trust', label: '신뢰', answerId: null }] })), []);
});

test('공고: 열거값·마감일·연도', () => {
  assert.deepEqual(validate('posting', make('posting', { title: 't' })), []);
  assert.ok(validate('posting', make('posting', { level: 'boss' })).length);
  assert.ok(validate('posting', make('posting', { deadline: '2026/01/01' })).length);
  assert.ok(validate('posting', make('posting', { year: 1800 })).length);
});

test('기업분석 답: AI 답은 근거 필수, 인용문 길이 10~500자', () => {
  const base = { companyId: newId('cmp'), question: 'mission' };
  assert.ok(validate('companyAnswer', make('companyAnswer', { ...base, origin: 'ai', aiAgent: 'x', draft: true })).some((m) => m.includes('근거')));
  assert.deepEqual(validate('companyAnswer', make('companyAnswer', base)), []);
  const ev = (quote) => [{ pageId: newId('pg'), url: 'https://a.com', quote }];
  assert.ok(validate('companyAnswer', make('companyAnswer', { ...base, evidence: ev('짧다') })).length);
  assert.deepEqual(validate('companyAnswer', make('companyAnswer', { ...base, origin: 'ai', draft: true, evidence: ev('열 글자가 넘는 인용문입니다.') })), []);
});

test('경험: 기간 형식·STAR', () => {
  assert.deepEqual(validate('experience', make('experience', { title: 'a', period: { start: '2025-03', end: null } })), []);
  assert.ok(validate('experience', make('experience', { title: 'a', period: { start: '2025-13', end: null } })).length);
  assert.ok(validate('experience', make('experience', { title: '' })).length);
});

test('면접 질문: 자신감 1~5', () => {
  assert.ok(validate('interviewQuestion', make('interviewQuestion', { question: 'q', confidence: 6 })).length);
  assert.deepEqual(validate('interviewQuestion', make('interviewQuestion', { question: 'q', confidence: 3 })), []);
});

test('추천함: URL 필수', () => {
  assert.ok(validate('inbox', make('inbox', { url: 'javascript:alert(1)' })).length);
  assert.deepEqual(validate('inbox', make('inbox', { url: 'https://a.com/x' })), []);
});

test('id 접두사가 종류와 다르면 오류', () => {
  const d = make('role', { name: '백엔드' });
  assert.ok(validate('posting', { ...withDefaults('posting'), id: d.id }).length);
});

test('normalize: 공백·중복·키워드 소문자, 원본 불변', () => {
  const src = { name: '  a\r\nb ', tags: ['x', ' x ', '', 'y'], keywords: ['React', 'react ', 'SQL'] };
  const out = normalize('posting', src);
  assert.equal(out.name, 'a\nb');
  assert.deepEqual(out.tags, ['x', 'y']);
  assert.deepEqual(out.keywords, ['react', 'sql']);
  assert.equal(src.name, '  a\r\nb ');
});

test('경험: 기간·팀 규모·수치 성과·공고 연결 검증', () => {
  assert.deepEqual(validate('experience', make('experience', { title: '프로젝트' })), []);
  assert.ok(validate('experience', make('experience', { title: 't', period: { start: '2024-13', end: null } })).length);
  assert.ok(validate('experience', make('experience', { title: 't', teamSize: 0 })).length);
  assert.ok(validate('experience', make('experience', { title: 't', metrics: [{ label: '', value: '1' }] })).length);
  assert.ok(validate('experience', make('experience', { title: 't', links: { valueRefs: [], keywords: [], postingIds: ['x'] } })).length);
});

test('면접 질문: 범위별 필수 연결, 근거 경험·가치 형식, 연습 기록', () => {
  const company = newId('cmp');
  assert.deepEqual(validate('interviewQuestion', make('interviewQuestion', { question: '자기소개' })), []);
  assert.ok(validate('interviewQuestion', make('interviewQuestion', { question: 'q', scope: 'company' })).some((m) => m.includes('회사')));
  assert.deepEqual(validate('interviewQuestion', make('interviewQuestion', { question: 'q', scope: 'company', companyId: company })), []);
  assert.ok(validate('interviewQuestion', make('interviewQuestion', { question: 'q', scope: 'posting' })).some((m) => m.includes('공고')));
  assert.ok(validate('interviewQuestion', make('interviewQuestion', { question: 'q', evidenceExperienceIds: ['bad'] })).length);
  assert.ok(validate('interviewQuestion', make('interviewQuestion', { question: 'q', valueRefs: ['no-hash'] })).length);
  assert.ok(validate('interviewQuestion', make('interviewQuestion', { question: 'q', practice: { count: -1, lastAt: null } })).length);
  assert.ok(validate('interviewQuestion', make('interviewQuestion', { question: 'q', confidence: 6 })).length);
});

test('서류·버전·지원: 연결 ID, 단계 기록 형식', () => {
  assert.ok(validate('document', make('document', { title: 'x', baseDocId: 'bad' })).length);
  assert.deepEqual(validate('document', make('document', { title: 'x' })), []);
  assert.ok(validate('version', make('version', { docId: newId('doc'), number: 0 })).length);
  assert.deepEqual(validate('version', make('version', { docId: newId('doc'), number: 1 })), []);
  assert.ok(validate('version', make('version', { docId: newId('doc'), number: 1, files: [{ name: 'a.pdf', size: 1, sha256: 'x' }] })).length);
  const base = { postingId: newId('pst') };
  assert.deepEqual(validate('application', make('application', base)), []);
  assert.ok(validate('application', make('application', { ...base, events: [{ stage: 'nope', at: new Date().toISOString() }] })).length);
  assert.ok(validate('application', make('application', { ...base, submittedVersionIds: ['x'] })).length);
  assert.ok(validate('application', make('application', { ...base, deadline: '2026/1/1' })).length);
});
