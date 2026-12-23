import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse, stringify, FrontmatterError } from '../src/core/frontmatter.js';

test('왕복: 한글 본문과 프론트매터', () => {
  const data = { id: 'exp_20260101_abcd1234', title: '동아리 프로젝트', tags: ['가', 'b'] };
  const body = '# 제목\n\n본문입니다.\n';
  const out = parse(stringify(data, body));
  assert.deepEqual(out.data, data);
  assert.equal(out.body, body);
});

test('쓸 때는 LF·BOM 없음, 들여쓰기 2칸', () => {
  const text = stringify({ a: 1 }, '줄1\r\n줄2');
  assert.ok(!text.includes('\r'));
  assert.notEqual(text.charCodeAt(0), 0xfeff);
  assert.ok(text.startsWith('---\n{\n  "a": 1\n}\n---\n'));
});

test('CRLF 와 BOM 이 있는 파일도 읽는다', () => {
  const raw = '\ufeff---\r\n{\r\n  "a": 1\r\n}\r\n---\r\n\r\n본문\r\n';
  const { data, body } = parse(raw);
  assert.equal(data.a, 1);
  assert.equal(body, '본문\n');
});

test('빈 본문 왕복', () => {
  const t = stringify({ a: 1 }, '');
  assert.equal(parse(t).body, '');
  assert.equal(stringify(parse(t).data, parse(t).body), t);
});

test('본문이 개행·--- 로 시작해도 보존', () => {
  for (const body of ['\n앞 빈줄', '---\n표', 'x\n---\ny']) {
    assert.equal(parse(stringify({ a: 1 }, body)).body, body);
  }
});

test('프론트매터 값에 --- 나 개행이 있어도 안전', () => {
  const data = { memo: 'a\n---\nb' };
  assert.deepEqual(parse(stringify(data, 'x')).data, data);
});

test('깨진 JSON·시작이 { 아님·닫힘 없음은 오류', () => {
  assert.throws(() => parse('---\n{ "a": \n---\n'), FrontmatterError);
  assert.throws(() => parse('---\na: 1\n---\n'), FrontmatterError);
  assert.throws(() => parse('---\n{"a":1}\n'), FrontmatterError);
  assert.throws(() => parse('그냥 글'), FrontmatterError);
  assert.throws(() => parse('---\n[1]\n---\n'), FrontmatterError);
});
