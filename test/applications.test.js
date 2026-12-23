import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Library, ValidationError } from '../src/core/store.js';
import { addVersion, readVersion, updateVersion, LockedError } from '../src/core/documents.js';
import { createApplication, changeStage, updateApplication, linkSubmittedVersion, unlinkSubmittedVersion } from '../src/core/applications.js';

async function setup() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cd-app-'));
  const lib = new Library(path.join(dir, 'Library'));
  await lib.init();
  const company = await lib.create('company', { name: 'A사' });
  const posting = await lib.create('posting', { title: '백엔드', companyId: company.id, deadline: '2099-05-01', deadlineType: 'date' }, '');
  return { dir, lib, company, posting, done: () => fs.rm(dir, { recursive: true, force: true }) };
}

test('지원 현황은 공고 하나에 하나: 두 번 만들면 기존 것을 돌려준다', async () => {
  const t = await setup();
  const [a, b] = await Promise.all([createApplication(t.lib, t.posting.id), createApplication(t.lib, t.posting.id)]);
  assert.equal([a, b].filter((x) => x.created).length, 1);
  assert.equal(a.record.id, b.record.id);
  assert.equal(a.record.data.companyId, t.company.id);
  assert.equal(a.record.data.deadline, '2099-05-01');
  assert.equal(a.record.data.stage, 'interested');
  assert.equal(a.record.data.events.length, 1);
  assert.equal((await t.lib.list('application')).length, 1);
  await assert.rejects(() => createApplication(t.lib, 'pst_20260101_aaaaaaaa'), /찾을 수 없습니다/);
  await t.done();
});

test('단계 변경은 events 에 기록되고 제출 단계는 submittedAt 을 남긴다', async () => {
  const t = await setup();
  const { record } = await createApplication(t.lib, t.posting.id);
  const r1 = await changeStage(t.lib, record.id, 'preparing', { note: '자소서 쓰는 중' });
  assert.equal(r1.data.stage, 'preparing');
  assert.deepEqual(r1.data.events.map((e) => e.stage), ['interested', 'preparing']);
  assert.equal(r1.data.events[1].note, '자소서 쓰는 중');
  assert.equal(r1.data.submittedAt, null);
  const same = await changeStage(t.lib, record.id, 'preparing');
  assert.equal(same.data.events.length, 2, '같은 단계로는 기록을 늘리지 않는다');
  const r2 = await changeStage(t.lib, record.id, 'submitted');
  assert.ok(r2.data.submittedAt);
  const r3 = await changeStage(t.lib, record.id, 'interview');
  assert.equal(r3.data.submittedAt, r2.data.submittedAt);
  await assert.rejects(() => changeStage(t.lib, record.id, 'boss'), ValidationError);
  await assert.rejects(() => changeStage(t.lib, record.id, 'final', { baseHash: 'a'.repeat(64) }), (e) => e.code === 'CONFLICT');
  await t.done();
});

test('updateApplication 은 결과·마감만 고치고 단계·제출 버전은 건드리지 못한다', async () => {
  const t = await setup();
  const { record } = await createApplication(t.lib, t.posting.id);
  const r = await updateApplication(t.lib, record.id, { result: 'passed', deadline: '2099-06-01', stage: 'final', submittedVersionIds: ['ver_20260101_aaaaaaaa'] });
  assert.equal(r.data.result, 'passed');
  assert.equal(r.data.deadline, '2099-06-01');
  assert.equal(r.data.stage, 'interested');
  assert.deepEqual(r.data.submittedVersionIds, []);
  await assert.rejects(() => updateApplication(t.lib, record.id, { result: 'maybe' }), ValidationError);
  await assert.rejects(() => updateApplication(t.lib, record.id, { deadline: '내일' }), ValidationError);
  await t.done();
});

test('제출 버전을 연결하면 그 버전이 잠기고, 연결을 풀어도 잠금은 그대로다', async () => {
  const t = await setup();
  const doc = await t.lib.create('document', { kind: 'resume', title: '이력서' });
  await addVersion(t.lib, doc.id, { format: 'markdown', content: 'v1' });
  const { record } = await createApplication(t.lib, t.posting.id);
  const linked = await linkSubmittedVersion(t.lib, record.id, doc.id, 1);
  const ver = (await readVersion(t.lib, doc.id, 1)).version;
  assert.equal(ver.submitted, true);
  assert.deepEqual(linked.data.submittedVersionIds, [ver.id]);
  assert.equal((await linkSubmittedVersion(t.lib, record.id, doc.id, 1)).data.submittedVersionIds.length, 1, '중복 연결 없음');
  await assert.rejects(() => updateVersion(t.lib, doc.id, 1, { content: 'x' }), LockedError);
  const un = await unlinkSubmittedVersion(t.lib, record.id, ver.id);
  assert.deepEqual(un.data.submittedVersionIds, []);
  assert.equal((await readVersion(t.lib, doc.id, 1)).version.submitted, true);
  await assert.rejects(() => linkSubmittedVersion(t.lib, record.id, doc.id, 7), /찾을 수 없습니다/);
  await t.done();
});
