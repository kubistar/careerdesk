// 버전 비교 diff: 결과를 다시 합치면 원문이 되는지, 바뀐 곳만 짚는지 확인한다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffArrays, diffText, diffWords, foldRows, diffItems, tokenize } from '../src/renderer/ui/diff.js';

const rebuild = (ops, side) => ops.filter((o) => o.op === 'eq' || o.op === (side === 'a' ? 'del' : 'ins')).map((o) => (side === 'a' ? o.a : o.b));

test('diffArrays: 양쪽 원문을 그대로 되살리고, 편집 수가 최소다', () => {
  const cases = [['abcabba', 'cbabac'], ['', 'abc'], ['abc', ''], ['same', 'same'], ['kitten', 'sitting']];
  for (const [x, y] of cases) {
    const ops = diffArrays([...x], [...y]);
    assert.equal(rebuild(ops, 'a').join(''), x);
    assert.equal(rebuild(ops, 'b').join(''), y);
  }
  assert.equal(diffArrays([...'abcabba'], [...'cbabac']).filter((o) => o.op !== 'eq').length, 5);
});

test('diffArrays: 무작위 입력에서도 원문이 되살아난다', () => {
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  for (let t = 0; t < 200; t++) {
    const a = Array.from({ length: Math.floor(rnd() * 30) }, () => 'abcd'[Math.floor(rnd() * 4)]);
    const b = Array.from({ length: Math.floor(rnd() * 30) }, () => 'abcd'[Math.floor(rnd() * 4)]);
    const ops = diffArrays(a, b);
    assert.deepEqual(rebuild(ops, 'a'), a);
    assert.deepEqual(rebuild(ops, 'b'), b);
  }
});

test('diffArrays: 너무 다르면 null', () => {
  assert.equal(diffArrays([...'aaaaaaaaaa'], [...'bbbbbbbbbb'], { maxD: 5 }), null);
});

test('tokenize 는 이어 붙이면 원문이 된다', () => {
  const s = '저는 "백엔드" 개발자입니다. Spring·JPA로 API를 만들었고, 응답 시간을 30% 줄였습니다!';
  assert.equal(tokenize(s).join(''), s);
});

test('diffWords: 바뀐 어절만 표시한다', () => {
  const parts = diffWords('응답 시간을 30% 줄였습니다.', '응답 시간을 45% 줄였습니다.');
  assert.deepEqual(parts.filter((p) => p.op !== 'eq').map((p) => [p.op, p.text]), [['del', '30%'], ['ins', '45%']]);
});

test('diffText: 같은 줄·바뀐 줄·추가·삭제와 글자 수', () => {
  const before = '홍길동\n백엔드 개발자\nJava, Spring\n삭제될 줄';
  const after = '홍길동\n백엔드·DevOps 개발자\nJava, Spring\nKubernetes 경험';
  const { rows, stats } = diffText(before, after);
  assert.equal(rows[0].type, 'same');
  assert.equal(rows[1].type, 'change');
  assert.equal(rows[2].type, 'same');
  assert.ok(rows.some((r) => r.type === 'del' && r.text === '삭제될 줄'));
  assert.ok(rows.some((r) => r.type === 'ins' && r.text === 'Kubernetes 경험'));
  assert.ok(stats.added > 0 && stats.removed > 0);
  assert.equal(diffText('같다', '같다').stats.identical, true);
});

test('foldRows: 바뀐 곳 주변만 남기고 접는다', () => {
  const before = Array.from({ length: 30 }, (_, i) => `줄 ${i}`).join('\n');
  const after = before.replace('줄 15', '줄 열다섯');
  const { rows } = diffText(before, after);
  const folded = foldRows(rows, 2);
  const folds = folded.filter((r) => r.type === 'fold');
  assert.equal(folds.length, 2);
  assert.equal(folds[0].count + folds[1].count + folded.filter((r) => r.type !== 'fold').length, rows.length);
  assert.ok(folded.length < 10);
});

test('diffItems: 질문이 같은 문항끼리 짝짓고, 추가·삭제·변경을 구분한다', () => {
  const before = [{ question: '지원 동기', answer: '처음 답', charLimit: 500 }, { question: '성장 과정', answer: '그대로' }, { question: '빠질 문항', answer: 'x' }];
  const after = [{ question: '성장 과정', answer: '그대로' }, { question: '지원 동기', answer: '고친 답', charLimit: 700 }, { question: '새 문항', answer: '새 답' }];
  const r = diffItems(before, after);
  const by = Object.fromEntries(r.map((x) => [x.question, x]));
  assert.equal(by['성장 과정'].status, 'same');
  assert.equal(by['지원 동기'].status, 'changed');
  assert.equal(by['지원 동기'].limitBefore, 500);
  assert.equal(by['지원 동기'].limitAfter, 700);
  assert.equal(by['새 문항'].status, 'added');
  assert.equal(by['빠질 문항'].status, 'removed');
  // 질문을 살짝 고치고 답도 비슷하면 같은 문항으로 본다
  const r2 = diffItems([{ question: '지원 동기를 쓰세요', answer: '저는 백엔드 개발자로 성장하고 싶습니다' }], [{ question: '지원 동기와 포부', answer: '저는 백엔드 개발자로 크게 성장하고 싶습니다' }]);
  assert.equal(r2.length, 1);
  assert.equal(r2[0].status, 'changed');
  assert.equal(r2[0].questionBefore, '지원 동기를 쓰세요');
});

test('diffText: 큰 글도 빨리 끝난다', () => {
  const big = Array.from({ length: 3000 }, (_, i) => `문단 ${i} 내용입니다. 여러 어절이 있습니다.`).join('\n');
  const t = performance.now();
  const { stats } = diffText(big, big.replace('문단 1500 내용', '문단 1500 바뀐 내용'));
  assert.ok(performance.now() - t < 2000);
  assert.equal(stats.changedLines, 1);
});
