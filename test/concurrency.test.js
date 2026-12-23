// 동시성: 자식 프로세스 5개가 같은 문서에 동시에 addVersion 해도 번호가 겹치지 않는다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Library } from '../src/core/store.js';
import { listVersions, readVersion } from '../src/core/documents.js';

const child = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'add-version-child.js');

function run(root, docId, count, tag) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [child, root, docId, String(count), tag], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve(JSON.parse(out.trim().split('\n').at(-1))) : reject(new Error(`자식 프로세스 실패(${code}): ${err}`))));
  });
}

test('자식 프로세스 5개가 같은 문서에 동시에 addVersion 해도 번호 중복이 없다', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cd-conc-'));
  const lib = new Library(path.join(dir, 'Library'));
  await lib.init();
  const doc = await lib.create('document', { kind: 'resume', title: '동시성' });
  const PROCS = 5;
  const EACH = 6;
  const results = await Promise.all(Array.from({ length: PROCS }, (_, i) => run(lib.root, doc.id, EACH, `p${i}`)));
  const all = results.flatMap((r) => r.numbers);
  assert.equal(all.length, PROCS * EACH);
  assert.equal(new Set(all).size, all.length, `번호 중복: ${all.sort((a, b) => a - b).join(',')}`);
  assert.deepEqual([...all].sort((a, b) => a - b), Array.from({ length: PROCS * EACH }, (_, i) => i + 1), '번호가 빈틈없이 이어진다');
  const versions = await listVersions(lib, doc.id);
  assert.equal(versions.length, PROCS * EACH);
  // 각 버전은 자기 프로세스가 쓴 내용을 그대로 갖고 있다 (서로 덮어쓰지 않음)
  for (const r of results) {
    for (let i = 0; i < r.numbers.length; i++) {
      assert.equal((await readVersion(lib, doc.id, r.numbers[i])).content, `${r.tag}-${i}`);
    }
  }
  assert.equal(new Set(versions.map((v) => v.id)).size, versions.length, '버전 ID 도 겹치지 않는다');
  await fs.rm(dir, { recursive: true, force: true });
});

function runInbox(root, count, tag, same) {
  return new Promise((resolve, reject) => {
    const script = path.resolve(path.dirname(child), 'add-inbox-child.js');
    const p = spawn(process.execPath, [script, root, String(count), tag, ...(same ? ['same'] : [])], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve(JSON.parse(out.trim().split('\n').at(-1))) : reject(new Error(`자식 프로세스 실패(${code}): ${err}`))));
  });
}

test('추천함에 5개 프로세스가 동시에 20건을 추가해도 하나도 잃지 않는다', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cd-conc-inbox-'));
  const lib = new Library(path.join(dir, 'Library'));
  await lib.init();
  // 4건씩 5개 프로세스 = 20건
  const results = await Promise.all(Array.from({ length: 5 }, (_, i) => runInbox(lib.root, 4, `p${i}`)));
  const ids = results.flatMap((r) => r.results.map((x) => x.id));
  assert.equal(ids.length, 20);
  assert.ok(ids.every(Boolean), '모든 호출이 id 를 받았다');
  assert.equal(new Set(ids).size, 20, 'ID 가 겹치지 않는다');
  const items = await lib.list('inbox');
  assert.equal(items.length, 20, '파일 20개가 모두 읽힌다');
  assert.deepEqual(new Set(items.map((i) => i.id)), new Set(ids));
  assert.deepEqual(new Set(items.map((i) => i.data.title)), new Set(results.flatMap((r, p) => Array.from({ length: 4 }, (_, i) => `p${p}-${i}`))));
  await fs.rm(dir, { recursive: true, force: true });
});

test('같은 URL 을 여러 프로세스가 동시에 추천해도 한 건만 저장된다', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cd-conc-inbox2-'));
  const lib = new Library(path.join(dir, 'Library'));
  await lib.init();
  const results = await Promise.all(Array.from({ length: 4 }, (_, i) => runInbox(lib.root, 3, `q${i}`, true)));
  const all = results.flatMap((r) => r.results);
  assert.equal(all.filter((x) => x.id).length, 1, '새로 만든 것은 정확히 1건');
  assert.equal(all.filter((x) => x.duplicateOf).length, 11);
  assert.equal((await lib.list('inbox')).length, 1);
  await fs.rm(dir, { recursive: true, force: true });
});
