import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { atomicWrite, safeJoin, mkdirUnique, withLock, moveToTrash, sha256, sanitizeFilename, isInside } from '../src/core/fsutil.js';

const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'cd-test-'));

test('safeJoin: 정상 경로', async () => {
  const root = await tmp();
  assert.equal(safeJoin(root, 'companies', 'cmp_20260101_abcd1234', 'company.md'), path.join(root, 'companies', 'cmp_20260101_abcd1234', 'company.md'));
  await fs.rm(root, { recursive: true });
});

test('safeJoin: 경로 탈출·절대경로·NUL 거부', () => {
  const root = path.resolve('some-root');
  const bad = ['..', '../x', '..\\x', 'a/b', 'a\\b', '/etc/passwd', 'C:\\Windows', 'C:', '\\\\server\\share', 'a\0b', '', '.', 'x.', 'x '];
  for (const b of bad) assert.throws(() => safeJoin(root, b), undefined, JSON.stringify(b));
  assert.throws(() => safeJoin(root, 'ok', '..'));
});

test('isInside', () => {
  assert.equal(isInside('/a/b', '/a/b/c'), true);
  assert.equal(isInside('/a/b', '/a/bc'), false);
  assert.equal(isInside('/a/b', '/a'), false);
});

test('atomicWrite: 쓰고 덮어쓰며 .tmp 에 찌꺼기를 남기지 않는다', async () => {
  const root = await tmp();
  const f = path.join(root, 'x', 'a.md');
  await atomicWrite(f, '안녕', { tmpDir: path.join(root, '.tmp') });
  await atomicWrite(f, '다시');
  assert.equal(await fs.readFile(f, 'utf8'), '다시');
  assert.deepEqual(await fs.readdir(path.join(root, '.tmp')), []);
  await fs.rm(root, { recursive: true });
});

test('atomicWrite: 동시에 여러 번 써도 항상 온전한 내용', async () => {
  const root = await tmp();
  const f = path.join(root, 'a.txt');
  await Promise.all(Array.from({ length: 20 }, (_, i) => atomicWrite(f, `내용-${i}`.repeat(1000), { tmpDir: path.join(root, '.tmp') })));
  const text = await fs.readFile(f, 'utf8');
  assert.match(text, /^(내용-\d+)+$/);
  assert.ok(new Set(text.match(/내용-\d+/g)).size === 1);
  await fs.rm(root, { recursive: true });
});

test('mkdirUnique: 동시에 불러도 번호가 겹치지 않는다', async () => {
  const root = await tmp();
  const res = await Promise.all(Array.from({ length: 10 }, () => mkdirUnique(root, 'v')));
  const nums = res.map((r) => r.number).sort((a, b) => a - b);
  assert.deepEqual(nums, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.equal(res[0].name.length, 4);
  await fs.rm(root, { recursive: true });
});

test('withLock: 동시 실행이 겹치지 않고, 오래된 잠금은 지운다', async () => {
  const root = await tmp();
  const lock = path.join(root, 'l.lock');
  let running = 0, max = 0;
  await Promise.all(Array.from({ length: 5 }, () => withLock(lock, async () => {
    running++; max = Math.max(max, running);
    await new Promise((r) => setTimeout(r, 10));
    running--;
  })));
  assert.equal(max, 1);
  await fs.writeFile(lock, 'dead');
  const old = new Date(Date.now() - 60_000);
  await fs.utimes(lock, old, old);
  assert.equal(await withLock(lock, async () => 'ok', { staleMs: 1000 }), 'ok');
  await fs.rm(root, { recursive: true });
});

test('moveToTrash: 상대 경로를 보존하고 같은 이름은 번호를 붙인다', async () => {
  const root = await tmp();
  const f = path.join(root, 'roles', 'a.md');
  await fs.mkdir(path.dirname(f), { recursive: true });
  await fs.writeFile(f, '1');
  const d1 = await moveToTrash(root, f, new Date(2026, 0, 2));
  assert.equal(d1, path.join(root, '.trash', '20260102', 'roles', 'a.md'));
  await fs.writeFile(f, '2');
  const d2 = await moveToTrash(root, f, new Date(2026, 0, 2));
  assert.notEqual(d1, d2);
  assert.equal(await fs.readFile(d1, 'utf8'), '1');
  await assert.rejects(() => moveToTrash(root, path.join(os.tmpdir(), 'outside.txt')));
  await assert.rejects(() => moveToTrash(root, root));
  await fs.rm(root, { recursive: true });
});

test('sha256', () => {
  assert.equal(sha256('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('sanitizeFilename', () => {
  assert.equal(sanitizeFilename('내 이력서<>:"|?*.pdf'), '내 이력서.pdf');
  assert.equal(sanitizeFilename('../../etc/passwd.txt'), 'passwd.txt');
  assert.equal(sanitizeFilename('CON.pdf'), '_CON.pdf');
  assert.equal(sanitizeFilename('a.PDF'), 'a.pdf');
  assert.equal(sanitizeFilename('보고서.docx...'.replace('docx...', 'docx')), '보고서.docx');
  assert.throws(() => sanitizeFilename('run.exe'));
  assert.throws(() => sanitizeFilename('noext'));
  assert.throws(() => sanitizeFilename('x.pdf.exe'));
  assert.throws(() => sanitizeFilename(123));
});
