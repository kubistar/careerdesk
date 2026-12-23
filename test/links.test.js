import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeValueRef, splitValueRef, usageOfValue, resolveValueRefs, experienceUsage, companiesOfExperience, valueOptions, filterExperiences } from '../src/renderer/ui/links.js';

const C = (id, name, values = []) => ({ id, data: { name, values } });
const E = (id, o = {}) => ({ id, data: { title: id, skills: [], tags: [], links: { valueRefs: [], keywords: [], postingIds: [] }, ...o } });
const Q = (id, o = {}) => ({ id, data: { question: id, evidenceExperienceIds: [], valueRefs: [], ...o } });

const companies = [C('cmp_a', 'A사', [{ key: 'trust', label: '신뢰', answerId: null }, { key: 'growth', label: '성장', answerId: null }]), C('cmp_b', 'B사', [{ key: 'fun', label: '재미', answerId: null }])];

test('valueRef 만들기·쪼개기', () => {
  assert.equal(makeValueRef('cmp_a', 'trust'), 'cmp_a#trust');
  assert.deepEqual(splitValueRef('cmp_a#trust'), { companyId: 'cmp_a', key: 'trust' });
  assert.equal(splitValueRef('nohash'), null);
  assert.equal(splitValueRef(5), null);
});

test('경험 ↔ 가치 양방향: 한쪽에만 저장해도 반대쪽에서 찾는다', () => {
  const experiences = [E('e1', { links: { valueRefs: ['cmp_a#trust'], keywords: [], postingIds: [] } }), E('e2', { links: { valueRefs: ['cmp_a#trust', 'cmp_b#fun'], keywords: [], postingIds: [] } }), E('e3')];
  const questions = [Q('q1', { valueRefs: ['cmp_a#trust'] }), Q('q2', { valueRefs: ['cmp_a#growth'] })];
  const trust = usageOfValue('cmp_a', 'trust', { experiences, questions });
  assert.deepEqual(trust.experiences.map((x) => x.id), ['e1', 'e2']);
  assert.deepEqual(trust.questions.map((x) => x.id), ['q1']);
  assert.deepEqual(usageOfValue('cmp_a', 'growth', { experiences, questions }).experiences, []);
  assert.deepEqual(usageOfValue('cmp_b', 'fun', { experiences, questions }).experiences.map((x) => x.id), ['e2']);
  // 반대 방향
  const r = resolveValueRefs(experiences[1].data.links.valueRefs, companies);
  assert.deepEqual(r.map((x) => `${x.companyName}/${x.label}`), ['A사/신뢰', 'B사/재미']);
  const gone = resolveValueRefs(['cmp_a#removed', 'cmp_z#x'], companies);
  assert.deepEqual(gone.map((x) => x.missing), [true, true]);
  assert.equal(gone[1].companyName, '(삭제된 기업)');
});

test('경험이 쓰이는 곳: 면접 질문과 자소서 문항', () => {
  const questions = [Q('q1', { evidenceExperienceIds: ['e1'] }), Q('q2', { evidenceExperienceIds: ['e2'] }), Q('q3', { evidenceExperienceIds: ['e1', 'e2'] })];
  const coverItems = [{ docId: 'doc_1', title: '자소서', number: 2, items: [{ no: 1, question: '동기', evidenceExperienceIds: ['e1'] }, { no: 2, question: '장점', evidenceExperienceIds: [] }] }];
  const use = experienceUsage('e1', { questions, coverItems });
  assert.deepEqual(use.questions.map((q) => q.id), ['q1', 'q3']);
  assert.deepEqual(use.items, [{ docId: 'doc_1', docTitle: '자소서', number: 2, no: 1, question: '동기' }]);
  assert.deepEqual(experienceUsage('e9', { questions, coverItems }), { questions: [], items: [] });
  assert.deepEqual(experienceUsage('e1', {}), { questions: [], items: [] });
});

test('경험과 연결된 회사: 가치 연결 + 공고 연결, 필터', () => {
  const postings = [{ id: 'pst_1', data: { companyId: 'cmp_b' } }, { id: 'pst_2', data: { companyId: null } }];
  const e1 = E('e1', { skills: ['java'], tags: ['팀'], links: { valueRefs: ['cmp_a#trust'], keywords: [], postingIds: ['pst_1', 'pst_2'] } });
  const e2 = E('e2', { skills: ['react'] });
  assert.deepEqual(companiesOfExperience(e1, { companies, postings }).map((c) => c.id), ['cmp_a', 'cmp_b']);
  assert.deepEqual(companiesOfExperience(e2, { companies, postings }), []);
  const ctx = { companies, postings };
  assert.deepEqual(filterExperiences([e1, e2], { skill: 'java' }, ctx).map((e) => e.id), ['e1']);
  assert.deepEqual(filterExperiences([e1, e2], { tag: '팀' }, ctx).map((e) => e.id), ['e1']);
  assert.deepEqual(filterExperiences([e1, e2], { companyId: 'cmp_b' }, ctx).map((e) => e.id), ['e1']);
  assert.deepEqual(filterExperiences([e1, e2], { companyId: 'cmp_a', skill: 'react' }, ctx), []);
  assert.equal(filterExperiences([e1, e2], {}, ctx).length, 2);
});

test('가치 고르기 목록: 선호 회사를 앞에', () => {
  assert.deepEqual(valueOptions(companies), [['cmp_a#trust', 'A사 · 신뢰'], ['cmp_a#growth', 'A사 · 성장'], ['cmp_b#fun', 'B사 · 재미']]);
  assert.equal(valueOptions(companies, 'cmp_b')[0][0], 'cmp_b#fun');
});
