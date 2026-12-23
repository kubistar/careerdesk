import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildRoleReport } from '../src/core/roleReport.js';

const now = new Date(2026, 5, 1);
const P = (id, o) => ({ id, data: { roleId: 'rol_20260101_aaaaaaaa', year: 2026, level: 'entry', relation: 'target', keywords: [], duties: [], ...o } });

test('연도×연차 공고 수와 빈 칸(gaps)', () => {
  const r = buildRoleReport({
    now, roleId: 'rol_20260101_aaaaaaaa',
    postings: [P('a', {}), P('b', { relation: 'competitor' }), P('c', { year: 2024, level: 'senior' }), P('d', { roleId: 'rol_20260101_bbbbbbbb' })],
  });
  assert.deepEqual(r.years, [2026, 2025, 2024, 2023, 2022]);
  assert.equal(r.table[2026].entry.total, 2);
  assert.equal(r.table[2026].entry.competitor, 1);
  assert.equal(r.table[2024].senior.total, 1);
  assert.equal(r.totals.postings, 3);
  assert.ok(r.gaps.some((g) => g.year === 2025 && g.level === 'junior'));
  assert.ok(!r.gaps.some((g) => g.year === 2026 && g.level === 'entry'));
  assert.equal(r.gaps.length, 5 * 4 - 2);
});

test('범위 밖 연도는 세지 않고 outOfRange 로', () => {
  const r = buildRoleReport({ now, roleId: 'rol_20260101_aaaaaaaa', postings: [P('a', { year: 2015 }), P('b', { year: 2030 })] });
  assert.equal(r.totals.postings, 0);
  assert.equal(r.totals.outOfRange, 2);
});

test('level 이 unknown 이면 별도 칸', () => {
  const r = buildRoleReport({ now, roleId: 'rol_20260101_aaaaaaaa', postings: [P('a', { level: 'unknown' }), P('b', { level: 'weird' })] });
  assert.equal(r.table[2026].unknown.total, 2);
  assert.equal(r.gaps.length, 20);
});

test('키워드 빈도: 공고당 한 번, 연차별 분리, 대소문자 무시', () => {
  const r = buildRoleReport({
    now, roleId: 'rol_20260101_aaaaaaaa',
    postings: [P('a', { keywords: ['SQL', 'sql', 'React'] }), P('b', { keywords: ['sql'], level: 'junior' }), P('c', { keywords: ['aws'], level: 'junior' })],
  });
  const sql = r.keywords.find((k) => k.keyword === 'sql');
  assert.equal(sql.total, 2);
  assert.equal(sql.entry, 1);
  assert.equal(sql.junior, 1);
  assert.equal(r.keywords[0].keyword, 'sql');
});

test('연차별 업무 줄: 같은 줄은 합치고 개수·공고 ID 기록', () => {
  const r = buildRoleReport({
    now, roleId: 'rol_20260101_aaaaaaaa',
    postings: [P('a', { duties: ['API 개발', 'DB  설계'] }), P('b', { duties: ['api 개발'] }), P('c', { level: 'mid', duties: ['API 개발'] })],
  });
  assert.equal(r.duties.entry[0].count, 2);
  assert.deepEqual(r.duties.entry[0].postingIds, ['a', 'b']);
  assert.equal(r.duties.entry.length, 2);
  assert.equal(r.duties.mid[0].count, 1);
});

test('공고가 없어도 동작', () => {
  const r = buildRoleReport({ now, roleId: 'rol_20260101_aaaaaaaa', postings: [] });
  assert.equal(r.totals.postings, 0);
  assert.equal(r.gaps.length, 20);
  assert.deepEqual(r.keywords, []);
});

test('years 인자: 3개년', () => {
  assert.deepEqual(buildRoleReport({ now, roleId: 'x', postings: [], years: 3 }).years, [2026, 2025, 2024]);
});
