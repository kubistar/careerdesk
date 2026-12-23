// 실시간 반영: 경로 → 종류, 300ms 디바운스, .tmp/.logs 무시.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { kindFromPath, createWatcher } from '../src/core/watch.js';
import { Library } from '../src/core/store.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('kindFromPath: 첫 경로 조각으로 종류를 판단하고 .tmp/.logs/.trash 는 무시', () => {
  const cases = [
    ['inbox/inb_20260101_abcdefgh.md', 'inbox'], ['inbox\\inb_20260101_abcdefgh.md', 'inbox'],
    ['postings/pst_20260101_abcdefgh/posting.md', 'posting'], ['postings/pst_20260101_abcdefgh/analyses/pan_20260101_abcdefgh.md', 'postingAnalysis'],
    ['companies/cmp_20260101_abcdefgh/company.md', 'company'], ['companies/cmp_20260101_abcdefgh/pages/pg_20260101_abcdefgh.md', 'companyPage'],
    ['companies/cmp_20260101_abcdefgh/answers/ans_20260101_abcdefgh.md', 'companyAnswer'],
    ['experiences/exp_20260101_abcdefgh.md', 'experience'], ['interview/qst_20260101_abcdefgh.md', 'interviewQuestion'],
    ['documents/doc_20260101_abcdefgh/versions/v001/version.json', 'document'], ['applications/app_20260101_abcdefgh.md', 'application'], ['roles/rol_20260101_abcdefgh.md', 'role'],
  ];
  for (const [p, k] of cases) assert.equal(kindFromPath(p), k, p);
  for (const p of ['.tmp/1.tmp', '.logs/mcp-20260101-1.jsonl', '.trash/20260101/inbox/x.md', 'library.json', '', null, 'inbox/x.lock']) assert.equal(kindFromPath(p), null, String(p));
});

function fakeWatch() {
  const handle = new EventEmitter();
  handle.closed = false;
  handle.close = () => { handle.closed = true; };
  const fn = (_root, _opts, cb) => { handle.cb = cb; return handle; };
  return { fn, handle };
}

test('디바운스: 짧은 시간의 여러 이벤트를 한 번의 library:changed 로 묶고 종류를 합친다', async () => {
  const { fn, handle } = fakeWatch();
  const calls = [];
  const w = createWatcher({ root: '/x', watchFn: fn, debounceMs: 80, onChange: (k) => calls.push([Date.now(), k]) });
  const t0 = Date.now();
  handle.cb('rename', 'inbox/inb_20260101_aaaaaaaa.md');
  await sleep(30);
  handle.cb('change', 'inbox/inb_20260101_aaaaaaaa.md');
  handle.cb('change', 'experiences/exp_20260101_aaaaaaaa.md');
  handle.cb('change', '.tmp/9-1-ab.tmp'); // 무시
  handle.cb('change', '.logs/mcp-20260101-1.jsonl'); // 무시
  assert.equal(calls.length, 0, '디바운스 시간 전에는 알리지 않는다');
  await sleep(200);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0][1], ['experience', 'inbox']);
  assert.ok(calls[0][0] - t0 >= 100, `마지막 이벤트 뒤 ${80}ms 이상 기다린다`);
  // 무시할 경로만 오면 아무것도 알리지 않는다
  handle.cb('change', '.tmp/a.tmp');
  handle.cb('change', '.logs/a.jsonl');
  await sleep(150);
  assert.equal(calls.length, 1);
  // 닫으면 더 알리지 않는다
  handle.cb('change', 'inbox/inb_20260101_bbbbbbbb.md');
  w.close();
  await sleep(150);
  assert.equal(calls.length, 1);
  assert.equal(handle.closed, true);
});

test('기본 디바운스는 300ms', async () => {
  const { fn, handle } = fakeWatch();
  const calls = [];
  createWatcher({ root: '/x', watchFn: fn, onChange: (k) => calls.push(k) });
  handle.cb('change', 'roles/rol_20260101_aaaaaaaa.md');
  await sleep(200);
  assert.equal(calls.length, 0);
  await sleep(250);
  assert.equal(calls.length, 1);
});

test('실제 fs.watch(recursive): 다른 곳에서 파일을 만들면 종류가 알려지고 .tmp/.logs 는 무시된다', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cd-watch-'));
  const lib = new Library(path.join(dir, 'Library'));
  await lib.init();
  const got = [];
  const w = createWatcher({ root: lib.root, onChange: (k) => got.push(k), debounceMs: 100 });
  await sleep(100);
  await fs.writeFile(path.join(lib.logsDir, 'mcp-20260101-1.jsonl'), '{}\n');
  await sleep(300);
  assert.equal(got.length, 0, '로그 쓰기는 알리지 않는다');
  await lib.create('inbox', { url: 'https://jobs.example.com/watch-1', title: 't' }, '');
  for (let i = 0; i < 40 && got.length === 0; i++) await sleep(50);
  w.close();
  assert.equal(got.length >= 1, true);
  assert.deepEqual(got[0], ['inbox'], '.tmp 의 임시 파일은 종류에 섞이지 않는다');
  await fs.rm(dir, { recursive: true, force: true });
});
