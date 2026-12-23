// 앱에서 지원 상태 바꾸기(setPostingStatus): 노션 지원상태와 같은 8가지를 단계·결과로 저장한다. 임시 폴더만 쓴다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Library } from '../src/core/store.js';
import { setPostingStatus, statusOf, statusToPatch, APPLICATION_STATUSES } from '../src/core/applications.js';

async function mk() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cd-status-'));
  const lib = new Library(path.join(root, 'Library'));
  await lib.init();
  lib.enableListCache();
  const posting = await lib.create('posting', { title: '백엔드 신입', companyName: 'A' });
  return { lib, posting, done: () => fs.rm(root, { recursive: true, force: true }) };
}

test('지원 기록이 없으면 만들고 상태를 저장한다', async () => {
  const t = await mk();
  const r = await setPostingStatus(t.lib, t.posting.id, 'preparing');
  assert.equal(r.data.postingId, t.posting.id);
  assert.equal(r.data.stage, 'preparing');
  assert.equal(r.data.result, 'pending');
  assert.deepEqual(r.data.events.map((e) => e.stage), ['interested', 'preparing']);
  assert.equal((await t.lib.list('application')).length, 1);
  await t.done();
});

test('서류 제출로 바꾸면 제출일을 적고, 같은 상태로 다시 바꾸면 아무것도 쓰지 않는다', async () => {
  const t = await mk();
  const r = await setPostingStatus(t.lib, t.posting.id, 'submitted');
  assert.ok(r.data.submittedAt);
  const again = await setPostingStatus(t.lib, t.posting.id, 'submitted');
  assert.equal(again.contentHash, r.contentHash);
  await t.done();
});

test('불합격·마감포기는 단계를 두고 결과만, 다시 진행 상태로 돌리면 결과가 진행 중으로', async () => {
  const t = await mk();
  await setPostingStatus(t.lib, t.posting.id, 'interview');
  const failed = await setPostingStatus(t.lib, t.posting.id, 'failed');
  assert.equal(failed.data.stage, 'interview');
  assert.equal(failed.data.result, 'failed');
  assert.equal(statusOf(failed.data), 'failed');
  const back = await setPostingStatus(t.lib, t.posting.id, 'interview');
  assert.equal(back.data.result, 'pending');
  assert.equal(back.data.events.filter((e) => e.stage === 'interview').length, 1, '단계가 같으면 기록을 늘리지 않는다');
  const fin = await setPostingStatus(t.lib, t.posting.id, 'final_passed');
  assert.deepEqual([fin.data.stage, fin.data.result], ['final', 'passed']);
  assert.equal(statusOf(fin.data), 'final_passed');
  await t.done();
});

test('모든 상태가 저장 후 같은 상태로 읽힌다(왕복)', async () => {
  const t = await mk();
  for (const s of APPLICATION_STATUSES) {
    const r = await setPostingStatus(t.lib, t.posting.id, s);
    assert.equal(statusOf(r.data), s, s);
  }
  await t.done();
});

test('잘못된 상태·공고는 거부한다', async () => {
  const t = await mk();
  assert.equal(statusToPatch('boss'), null);
  await assert.rejects(() => setPostingStatus(t.lib, t.posting.id, 'boss'), /지원 상태/);
  await assert.rejects(() => setPostingStatus(t.lib, '../x', 'interested'));
  assert.equal((await t.lib.list('application')).length, 0);
  await t.done();
});

test('앱에서 고른 상태는 노션 지원상태 이름과 하나씩 맞고, 노션에서 다시 읽어도 같은 상태가 된다', async () => {
  const { stateToLabel, labelToState, STATUS_LABELS } = await import('../src/core/notionSync.js');
  const labels = APPLICATION_STATUSES.map((s) => { const p = statusToPatch(s); return stateToLabel(p.stage ?? 'interview', p.result); });
  assert.deepEqual(new Set(labels), new Set(STATUS_LABELS));
  for (const s of APPLICATION_STATUSES) {
    const p = statusToPatch(s);
    const back = labelToState(stateToLabel(p.stage ?? 'interview', p.result));
    assert.equal(statusOf(back), s, s);
  }
});
