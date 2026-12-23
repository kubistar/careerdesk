import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkQuote, verifyEvidence, normalizeQuoteText } from '../src/core/evidence.js';

const body = '우리는   고객의 내일을\n만듭니다. 정직과 신뢰를 가장 중요한 가치로 생각합니다.';

test('공백·줄바꿈 차이는 무시하고 본문에 포함되면 통과', () => {
  const r = checkQuote('고객의 내일을 만듭니다.', body);
  assert.equal(r.ok, true);
  assert.equal(r.quote, '고객의 내일을 만듭니다.');
});

test('10자 미만, 500자 초과, 본문에 없는 문장은 거부', () => {
  assert.equal(checkQuote('짧은 말', body).ok, false);
  assert.equal(checkQuote('가'.repeat(501), '가'.repeat(600)).ok, false);
  const r = checkQuote('이 문장은 본문에 없습니다 정말로', body);
  assert.equal(r.ok, false);
  assert.match(r.reason, /찾지 못/);
});

test('글자가 하나라도 다르면 거부 (바꿔 쓰기 방지)', () => {
  assert.equal(checkQuote('정직과 신뢰를 가장 중요한 가치라고 생각합니다.', body).ok, false);
});

test('정규화: NFC, 연속 공백', () => {
  assert.equal(normalizeQuoteText('  a \n\t b\u00a0c  '), 'a b c');
  assert.equal(normalizeQuoteText('\u1112\u1161\u11ab'), '한');
});

const page = { id: 'pg_20260101_aaaaaaaa', data: { companyId: 'cmp_20260101_aaaaaaaa', url: 'https://a.com/about' }, body };

test('verifyEvidence: 통과하면 url 을 페이지에서 채운다', () => {
  const r = verifyEvidence([{ pageId: page.id, quote: '정직과 신뢰를 가장 중요한 가치로 생각합니다.' }], { companyId: page.data.companyId, getPage: () => page });
  assert.equal(r.ok, true);
  assert.equal(r.evidence[0].url, 'https://a.com/about');
});

test('verifyEvidence: 찾지 못한 인용문 목록을 돌려준다', () => {
  const r = verifyEvidence(
    [{ pageId: page.id, quote: '정직과 신뢰를 가장 중요한 가치로 생각합니다.' }, { pageId: page.id, quote: '본문에 없는 아주 긴 문장입니다' }, { pageId: 'pg_20260101_zzzzzzzz', quote: 'x'.repeat(20) }],
    { companyId: page.data.companyId, getPage: (id) => (id === page.id ? page : null) },
  );
  assert.equal(r.ok, false);
  assert.equal(r.evidence.length, 1);
  assert.equal(r.missing.length, 2);
});

test('verifyEvidence: 다른 회사의 페이지는 거부', () => {
  const r = verifyEvidence([{ pageId: page.id, quote: '정직과 신뢰를 가장 중요한 가치로 생각합니다.' }], { companyId: 'cmp_20260101_bbbbbbbb', getPage: () => page });
  assert.equal(r.ok, false);
});
