// Library 읽기 캐시·목록 기억: 빨라져도 바뀐 내용을 놓치지 않는지 확인한다. 임시 폴더만 쓴다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Library } from '../src/core/store.js';
import * as fm from '../src/core/frontmatter.js';

async function mk() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cd-cache-'));
  const lib = new Library(path.join(root, 'Library'));
  await lib.init();
  return { lib, done: () => fs.rm(root, { recursive: true, force: true }) };
}

// 다른 프로세스(MCP·편집기)가 파일을 직접 고친 상황
async function editOnDisk(rec, title) {
  const raw = await fs.readFile(rec.path, 'utf8');
  const { data, body } = fm.parse(raw);
  await fs.writeFile(rec.path, fm.stringify({ ...data, title }, body));
}

test('읽기 캐시: 다른 곳에서 파일을 고치면 get·list 가 새 내용을 읽는다', async () => {
  const t = await mk();
  const a = await t.lib.create('posting', { title: '처음 제목' });
  assert.equal((await t.lib.get(a.id)).data.title, '처음 제목');
  await editOnDisk(a, '밖에서 바꾼 제목입니다');
  assert.equal((await t.lib.get(a.id)).data.title, '밖에서 바꾼 제목입니다');
  assert.equal((await t.lib.list('posting'))[0].data.title, '밖에서 바꾼 제목입니다');
  await t.done();
});

test('읽기 캐시: 돌려준 객체를 고쳐도 캐시는 오염되지 않는다', async () => {
  const t = await mk();
  const a = await t.lib.create('posting', { title: '원래' });
  const r1 = await t.lib.get(a.id);
  r1.data.title = '호출한 쪽이 고침';
  assert.equal((await t.lib.get(a.id)).data.title, '원래');
  t.lib.enableListCache();
  const l1 = await t.lib.list('posting');
  l1[0].data.title = '목록을 고침';
  assert.equal((await t.lib.list('posting'))[0].data.title, '원래');
  await t.done();
});

test('목록 기억: 같은 객체로 만들기·고치기·휴지통 하면 바로 반영된다', async () => {
  const t = await mk();
  t.lib.enableListCache();
  assert.equal((await t.lib.list('posting')).length, 0);
  const a = await t.lib.create('posting', { title: 'A' });
  assert.equal((await t.lib.list('posting')).length, 1);
  await t.lib.update(a.id, { title: 'A2' });
  assert.equal((await t.lib.list('posting'))[0].data.title, 'A2');
  await t.lib.trash(a.id);
  assert.equal((await t.lib.list('posting')).length, 0);
  await t.done();
});

test('목록 기억: 밖에서 고친 것은 invalidate 나 유효 시간이 지나면 반영된다', async () => {
  const t = await mk();
  let clock = 0;
  t.lib.enableListCache({ ttlMs: 1000, now: () => clock });
  const a = await t.lib.create('posting', { title: '처음' });
  await t.lib.list('posting');
  await editOnDisk(a, '밖에서 고침');
  assert.equal((await t.lib.list('posting'))[0].data.title, '처음'); // 아직 기억한 목록
  t.lib.invalidate(['posting']);
  assert.equal((await t.lib.list('posting'))[0].data.title, '밖에서 고침');
  await editOnDisk(a, '또 고침');
  clock = 5000; // 유효 시간 지남
  assert.equal((await t.lib.list('posting'))[0].data.title, '또 고침');
  await t.done();
});

test('목록 기억: 읽는 도중 쓰기가 끼면 그 결과는 기억하지 않는다', async () => {
  const t = await mk();
  t.lib.enableListCache();
  await t.lib.create('posting', { title: 'A' });
  const reading = t.lib.list('posting');
  t.lib.invalidate(); // 읽는 사이 다른 곳에서 씀
  await reading;
  await t.lib.create('posting', { title: 'B' });
  assert.equal((await t.lib.list('posting')).length, 2);
  await t.done();
});

test('onError 를 넘기면 기억한 목록 대신 폴더를 읽어 오류를 알린다', async () => {
  const t = await mk();
  t.lib.enableListCache();
  const a = await t.lib.create('posting', { title: 'A' });
  await t.lib.list('posting');
  await fs.writeFile(a.path, '---\n{깨진 json\n---\n');
  const errors = [];
  const items = await t.lib.list('posting', { onError: (e) => errors.push(e) });
  assert.equal(items.length, 0);
  assert.equal(errors.length, 1);
  await t.done();
});

test('목록 순서는 동시에 읽어도 폴더 순서 그대로다', async () => {
  const t = await mk();
  for (let i = 0; i < 40; i++) await t.lib.create('experience', { title: `경험 ${i}` });
  const names = (await fs.readdir(t.lib.kindDir('experience'))).filter((n) => n.endsWith('.md')).map((n) => n.slice(0, -3));
  assert.deepEqual((await t.lib.list('experience')).map((r) => r.id), names);
  await t.done();
});
