import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newId, isId, parseId, kindOfId, ymd, parseValueRef, PREFIXES } from '../src/core/ids.js';

test('newId 형식과 날짜', () => {
  const id = newId('cmp', new Date(2026, 0, 5));
  assert.match(id, /^cmp_20260105_[a-z0-9]{8}$/);
  assert.equal(ymd(new Date(2026, 11, 3)), '20261203');
});

test('모든 접두사로 만들고 종류를 알아낸다', () => {
  for (const [p, kind] of Object.entries(PREFIXES)) {
    const id = newId(p);
    assert.ok(isId(id, p));
    assert.equal(kindOfId(id), kind);
    assert.equal(parseId(id).prefix, p);
  }
});

test('알 수 없는 접두사는 거부', () => {
  assert.throws(() => newId('xxx'));
  assert.equal(parseId('xxx_20260101_abcd1234'), null);
});

test('나쁜 ID 거부: 경로 조각·대문자·길이·타입', () => {
  const bad = ['../x', 'cmp_20260101_abcd123', 'cmp_20260101_ABCD1234', 'cmp_2026010_abcd1234', 'cmp_20260101_abcd1234/..',
    'cmp_20260101_abcd1234\0', '', null, undefined, 42, {}, ' cmp_20260101_abcd1234'];
  for (const b of bad) assert.equal(isId(b), false, String(b));
});

test('접두사 지정 검사', () => {
  assert.equal(isId('cmp_20260101_abcd1234', 'pst'), false);
  assert.equal(isId('cmp_20260101_abcd1234', 'cmp'), true);
});

test('1000개 생성해도 중복 없음', () => {
  const s = new Set(Array.from({ length: 1000 }, () => newId('inb')));
  assert.equal(s.size, 1000);
});

test('valueRef 파싱', () => {
  assert.deepEqual(parseValueRef('cmp_20260101_abcd1234#customer-first'), { companyId: 'cmp_20260101_abcd1234', valueKey: 'customer-first' });
  assert.equal(parseValueRef('cmp_20260101_abcd1234'), null);
  assert.equal(parseValueRef('../x#a'), null);
});
