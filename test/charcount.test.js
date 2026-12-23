import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countChars, itemCount } from '../src/renderer/ui/format.js';

test('공백 포함: 공백·탭 1자씩, 줄바꿈(CRLF 포함)은 1자', () => {
  assert.equal(countChars('가나 다'), 4);
  assert.equal(countChars('가\n나'), 3);
  assert.equal(countChars('가\r\n나'), 3);
  assert.equal(countChars('가\r나'), 3);
  assert.equal(countChars('가\t나'), 3);
  assert.equal(countChars('   '), 3);
  assert.equal(countChars(''), 0);
  assert.equal(countChars(null), 0);
  assert.equal(countChars(undefined, 'without_spaces'), 0);
});

test('공백 제외: 공백·탭·줄바꿈·전각 공백을 모두 뺀다', () => {
  assert.equal(countChars('가나 다', 'without_spaces'), 3);
  assert.equal(countChars('가 \n\r\n 나\t다', 'without_spaces'), 3);
  assert.equal(countChars('가\u3000나\u00a0다', 'without_spaces'), 3);
  assert.equal(countChars('   ', 'without_spaces'), 0);
});

test('이모지·조합형 한글은 코드 포인트 기준으로 센다', () => {
  assert.equal(countChars('😀😀'), 2);
  assert.equal('😀😀'.length, 4);
  assert.equal(countChars('한글🙂 좋아', 'without_spaces'), 5);
});

test('두 방식은 같은 글에서 다른 값을 낸다', () => {
  const t = '안녕하세요. 저는 지원자입니다.\n잘 부탁드립니다.';
  assert.equal(countChars(t, 'with_spaces'), 27);
  assert.equal(countChars(t, 'without_spaces'), 23);
});

test('itemCount: 제한 초과 표시', () => {
  assert.deepEqual(itemCount({ answer: '가나다라마', charLimit: 5, countMode: 'with_spaces' }), { count: 5, limit: 5, over: false, remaining: 0 });
  assert.deepEqual(itemCount({ answer: '가나다라마바', charLimit: 5, countMode: 'with_spaces' }), { count: 6, limit: 5, over: true, remaining: -1 });
  assert.equal(itemCount({ answer: '가 나 다 라 마 바', charLimit: 6, countMode: 'without_spaces' }).over, false);
  assert.equal(itemCount({ answer: '가 나 다 라 마 바', charLimit: 6, countMode: 'with_spaces' }).over, true);
  assert.deepEqual(itemCount({ answer: 'abc', charLimit: null, countMode: 'with_spaces' }), { count: 3, limit: null, over: false, remaining: null });
});
