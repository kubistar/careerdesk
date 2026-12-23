import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Library, ConflictError, ValidationError, NotFoundError } from '../src/core/store.js';
import { sha256 } from '../src/core/fsutil.js';

async function lib() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cd-lib-'));
  const l = new Library(path.join(root, 'Library'));
  await l.init();
  return { l, root, done: () => fs.rm(root, { recursive: true, force: true }) };
}

test('init: library.json 생성, 다시 불러도 그대로', async () => {
  const { l, done } = await lib();
  const info = JSON.parse(await fs.readFile(path.join(l.root, 'library.json'), 'utf8'));
  assert.equal(info.schemaVersion, 1);
  assert.ok(info.createdAt);
  await l.init();
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(l.root, 'library.json'), 'utf8')), info);
  await done();
});

test('init: 더 새로운 schemaVersion 은 거부', async () => {
  const { l, done } = await lib();
  await fs.writeFile(path.join(l.root, 'library.json'), JSON.stringify({ schemaVersion: 99 }));
  await assert.rejects(() => new Library(l.root).init(), /새로운 버전/);
  await done();
});

test('create/get/list: 회사는 company.md 폴더에 저장', async () => {
  const { l, done } = await lib();
  const c = await l.create('company', { name: '테스트(주)', relation: 'competitor' }, '메모');
  assert.match(c.id, /^cmp_/);
  assert.ok(c.path.endsWith(path.join(c.id, 'company.md')));
  const got = await l.get(c.id);
  assert.equal(got.data.name, '테스트(주)');
  assert.equal(got.body, '메모');
  assert.equal((await l.list('company')).length, 1);
  await done();
});

test('create: 한글·특수문자 왕복, 파일은 LF·BOM 없음', async () => {
  const { l, done } = await lib();
  const r = await l.create('role', { name: '백엔드 개발자 "신입"' }, '줄1\r\n줄2');
  const raw = await fs.readFile(r.path, 'utf8');
  assert.ok(!raw.includes('\r'));
  assert.notEqual(raw.charCodeAt(0), 0xfeff);
  assert.equal((await l.get(r.id)).body, '줄1\n줄2');
  await done();
});

test('create: 검증 실패는 ValidationError, 파일 안 생김', async () => {
  const { l, done } = await lib();
  await assert.rejects(() => l.create('company', { name: '' }), ValidationError);
  assert.equal((await l.list('company')).length, 0);
  await done();
});

test('create: 입력의 id 는 무시하고 새로 만든다', async () => {
  const { l, done } = await lib();
  const r = await l.create('role', { id: '../../evil', name: 'x' });
  assert.notEqual(r.id, '../../evil');
  await done();
});

test('하위 종류: 공고 분석은 공고 폴더 아래, get 으로 상위 ID 없이 찾는다', async () => {
  const { l, done } = await lib();
  const p = await l.create('posting', { title: '백엔드 신입', companyName: 'A' }, '공고 본문');
  const a = await l.create('postingAnalysis', { postingId: p.id, duties: ['API 개발'], origin: 'ai', aiAgent: 'tester', draft: true }, '요약');
  assert.ok(a.path.includes(path.join(p.id, 'analyses')));
  const got = await l.get(a.id);
  assert.deepEqual(got.data.duties, ['API 개발']);
  assert.equal((await l.list('postingAnalysis')).length, 1);
  await assert.rejects(() => l.create('postingAnalysis', { postingId: 'pst_20260101_zzzzzzzz' }), NotFoundError);
  await done();
});

test('update: 병합·updatedAt 갱신·id/createdAt 보호·본문 유지', async () => {
  const { l, done } = await lib();
  let n = 0;
  l._now = () => new Date(2026, 0, 1, 0, 0, n++);
  const r = await l.create('role', { name: '백엔드' }, '본문');
  const u = await l.update(r.id, { name: '서버', id: 'rol_20260101_hacked00', createdAt: '2000-01-01T00:00:00.000Z' });
  assert.equal(u.id, r.id);
  assert.equal(u.data.createdAt, r.data.createdAt);
  assert.equal(u.data.name, '서버');
  assert.notEqual(u.data.updatedAt, r.data.updatedAt);
  assert.equal(u.body, '본문');
  assert.equal((await l.update(r.id, {}, { body: '새 본문' })).body, '새 본문');
  await done();
});

test('update: baseHash 가 다르면 ConflictError, 파일은 그대로', async () => {
  const { l, done } = await lib();
  const r = await l.create('role', { name: 'a' });
  const stale = r.contentHash;
  const u1 = await l.update(r.id, { name: 'b' }, { baseHash: stale });
  await assert.rejects(() => l.update(r.id, { name: 'c' }, { baseHash: stale }), ConflictError);
  const after = await fs.readFile(u1.path, 'utf8');
  assert.equal(sha256(after), u1.contentHash);
  assert.equal((await l.get(r.id)).data.name, 'b');
  await l.update(r.id, { name: 'd' }, { baseHash: u1.contentHash });
  await done();
});

test('update: 검증 실패면 파일을 건드리지 않는다', async () => {
  const { l, done } = await lib();
  const r = await l.create('role', { name: 'a' });
  const before = await fs.readFile(r.path, 'utf8');
  await assert.rejects(() => l.update(r.id, { name: '' }), ValidationError);
  assert.equal(await fs.readFile(r.path, 'utf8'), before);
  await done();
});

test('깨진 프론트매터 파일은 목록에서 건너뛰며 파일은 건드리지 않는다', async () => {
  const { l, done } = await lib();
  const ok = await l.create('role', { name: 'ok' });
  const badPath = path.join(l.kindDir('role'), 'rol_20260101_badbad00.md');
  await fs.writeFile(badPath, '---\n{ 깨짐\n---\n');
  const errs = [];
  const items = await l.list('role', { onError: (e) => errs.push(e) });
  assert.deepEqual(items.map((i) => i.id), [ok.id]);
  assert.equal(errs.length, 1);
  assert.equal(await fs.readFile(badPath, 'utf8'), '---\n{ 깨짐\n---\n');
  await assert.rejects(() => l.update('rol_20260101_badbad00', { name: 'x' }));
  assert.equal(await fs.readFile(badPath, 'utf8'), '---\n{ 깨짐\n---\n');
  await done();
});

test('trash: 휴지통으로 이동, 폴더 엔티티는 폴더째', async () => {
  const { l, done } = await lib();
  const c = await l.create('company', { name: 'A' });
  const dest = await l.trash(c.id);
  assert.ok(dest.includes('.trash'));
  assert.equal((await l.list('company')).length, 0);
  await assert.rejects(() => l.get(c.id), NotFoundError);
  assert.ok((await fs.stat(path.join(dest, 'company.md'))).isFile());
  await assert.rejects(() => l.trash(c.id), NotFoundError);
  await done();
});

test('ID·경로 방어: 나쁜 ID 는 파일 접근 전에 거부', async () => {
  const { l, done } = await lib();
  for (const bad of ['../x', '..\\x', 'rol_20260101_abcd1234/../../x', '/abs', 'C:\\x', 'rol_20260101_abcd1234\0']) {
    await assert.rejects(() => l.get(bad), undefined, bad);
    await assert.rejects(() => l.update(bad, {}), undefined, bad);
    await assert.rejects(() => l.trash(bad), undefined, bad);
  }
  await assert.rejects(() => l.list('../etc'));
  await done();
});

test('빈 라이브러리의 list 는 빈 배열', async () => {
  const { l, done } = await lib();
  for (const k of ['company', 'posting', 'experience', 'interviewQuestion', 'document', 'application', 'inbox']) assert.deepEqual(await l.list(k), []);
  await done();
});
