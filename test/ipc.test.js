// IPC 핸들러의 방어: 발신 프레임 검사, 전용 저장 기능 강제, 인자 검증. (Electron 없이 가짜 ipcMain 사용)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Library } from '../src/core/store.js';
import { registerIpc } from '../src/main/ipc.js';
import { createCollector } from '../src/main/collect.js';
import { DEFAULT_CONFIG } from '../src/main/config.js';

async function setup() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cd-ipc-'));
  const library = new Library(path.join(root, 'Library'));
  await library.init();
  const state = { library, libraryPath: library.root, config: structuredClone(DEFAULT_CONFIG) };
  const fetched = [];
  const fetcher = { fetchText: async (u) => { fetched.push(u); throw new Error('네트워크 호출이 나가면 안 되는 테스트'); } };
  const handlers = new Map();
  const opened = [];
  const picker = { next: null };
  const previewed = [];
  registerIpc({
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) },
    shell: { openExternal: async (u) => { opened.push(u); }, openPath: async () => '' },
    getState: () => state, isAppUrl: (u) => u === 'app://careerdesk/index.html',
    collector: createCollector({ getState: () => state, fetcher }),
    pickFile: async () => picker.next,
    previewPdf: async (abs, title) => { previewed.push({ abs, title }); },
  });
  const call = (ch, ...args) => handlers.get(ch)({ senderFrame: { url: 'app://careerdesk/index.html' } }, ...args);
  return { library, handlers, call, fetched, opened, picker, previewed, root, done: () => fs.rm(root, { recursive: true, force: true }) };
}

test('앱 밖 프레임에서 온 요청은 모든 채널에서 거부', async () => {
  const t = await setup();
  assert.ok(t.handlers.size >= 32);
  for (const [ch, fn] of t.handlers) {
    const r = await fn({ senderFrame: { url: 'https://evil.com/' } }, {});
    assert.equal(r.ok, false, ch);
    assert.equal(r.error.code, 'FORBIDDEN', ch);
  }
  const noFrame = await t.handlers.get('entity:list')({ senderFrame: null }, 'role');
  assert.equal(noFrame.ok, false);
  assert.equal(t.fetched.length, 0);
  await t.done();
});

test('posting/companyPage/companyAnswer 는 일반 create 로 만들 수 없다', async () => {
  const t = await setup();
  for (const kind of ['posting', 'companyPage', 'companyAnswer']) {
    const r = await t.call('entity:create', kind, { title: 'x' }, '');
    assert.equal(r.ok, false, kind);
  }
  assert.equal((await t.call('entity:create', 'role', { name: '백엔드' }, '')).ok, true);
  await t.done();
});

test('companyPage/companyAnswer 는 일반 update 로 고칠 수 없다', async () => {
  const t = await setup();
  const c = await t.library.create('company', { name: 'A' });
  const pg = await t.library.create('companyPage', { companyId: c.id }, '본문 본문 본문 본문');
  const r = await t.call('entity:update', pg.id, { title: '바꿈' }, {});
  assert.equal(r.ok, false);
  assert.equal((await t.library.get(pg.id)).data.title, '');
  await t.done();
});

test('잘못된 인자 모양은 오류로 돌려준다 (예외로 새지 않음)', async () => {
  const t = await setup();
  assert.equal((await t.call('entity:get', '../x')).ok, false);
  assert.equal((await t.call('entity:list', '../x')).ok, false);
  assert.equal((await t.call('entity:create', 'role', 'string', '')).ok, false);
  assert.equal((await t.call('entity:create', 'role', [], '')).ok, false);
  assert.equal((await t.call('posting:previewUrl', { a: 1 })).ok, false);
  assert.equal((await t.call('posting:previewUrl', 'x'.repeat(5000))).ok, false);
  assert.equal((await t.call('role:report', null)).ok, false);
  assert.equal((await t.call('company:saveAnswer', 5)).ok, false);
  assert.equal(t.fetched.length, 0);
  await t.done();
});

test('previewUrl: file:/메타데이터 주소는 fetcher 에 닿기 전에 막힌다', async () => {
  const t = await setup();
  const r = await t.call('posting:previewUrl', 'file:///C:/Windows/win.ini');
  assert.equal(r.ok, false);
  assert.equal(t.fetched.length, 0);
  await t.done();
});

test('openExternal 은 http/https 만', async () => {
  const t = await setup();
  assert.equal((await t.call('shell:openExternal', 'https://example.com/a')).ok, true);
  for (const bad of ['file:///C:/x', 'javascript:alert(1)', 'ms-msdt:/id', 'not a url', 5]) assert.equal((await t.call('shell:openExternal', bad)).ok, false, String(bad));
  assert.deepEqual(t.opened, ['https://example.com/a']);
  await t.done();
});

test('openLibraryFile 은 라이브러리 안의 허용 확장자만', async () => {
  const t = await setup();
  for (const bad of ['../x.pdf', 'C:\\Windows\\win.ini', '/etc/passwd', 'a.exe', 'a.bat', '']) assert.equal((await t.call('shell:openLibraryFile', bad)).ok, false, bad);
  assert.equal((await t.call('shell:openLibraryFile', 'documents/a.pdf')).ok, true);
  await t.done();
});

test('서류 IPC: 버전 저장은 markdown/cover_letter 만, 파일 형식·잘못된 인자는 거부', async () => {
  const t = await setup();
  const doc = (await t.call('entity:create', 'document', { kind: 'resume', title: '이력서', baseDocId: 'doc_20260101_aaaaaaaa', postingId: 'pst_20260101_aaaaaaaa' }, '')).value;
  assert.equal(doc.data.baseDocId, null, '일반 create 로는 원본/사본 관계를 정할 수 없다');
  assert.equal(doc.data.postingId, null);
  const r1 = await t.call('document:addVersion', doc.id, { format: 'markdown', content: '내용', note: '메모' });
  assert.equal(r1.ok, true);
  assert.equal(r1.value.number, 1);
  assert.equal((await t.call('document:addVersion', doc.id, { format: 'file', attachments: [{ sourcePath: 'C:\\Windows\\win.ini' }] })).ok, false);
  assert.equal((await t.call('document:addVersion', doc.id, { format: 'markdown', content: 5 })).ok, false);
  assert.equal((await t.call('document:addVersion', '../x', { format: 'markdown', content: 'x' })).ok, false);
  assert.equal((await t.call('document:addVersion', doc.id, { format: 'markdown', content: 'x', basedOn: 'nope' })).ok, false);
  assert.equal((await t.call('document:addVersion', doc.id, 'str')).ok, false);
  assert.equal((await t.call('document:readVersion', doc.id, '1')).ok, false);
  assert.equal((await t.call('document:readVersion', doc.id, 1)).value.content, '내용');
  const renamed = await t.call('entity:update', doc.id, { title: '새 이름', baseDocId: 'doc_20260101_bbbbbbbb' }, {});
  assert.equal(renamed.value.data.title, '새 이름');
  assert.equal(renamed.value.data.baseDocId, null);
  // 제출 후에는 덮어쓰기 거부
  assert.equal((await t.call('document:submitVersion', doc.id, 1)).ok, true);
  const locked = await t.call('document:updateVersion', doc.id, 1, { content: '몰래' });
  assert.equal(locked.ok, false);
  assert.equal(locked.error.code, 'LOCKED');
  assert.equal((await t.call('document:addVersion', doc.id, { format: 'markdown', content: '새 글' })).value.number, 2);
  await t.done();
});

test('서류 IPC: 파일 가져오기는 대화상자가 고른 경로만 쓰고 허용 확장자만 받는다', async () => {
  const t = await setup();
  const doc = (await t.call('entity:create', 'document', { kind: 'portfolio', title: '포트폴리오' }, '')).value;
  assert.equal((await t.call('document:importFile', doc.id, { path: 'C:\\x.pdf' })).value, null, '렌더러가 경로를 보내도 무시 (대화상자 취소 = null)');
  const good = path.join(t.root, 'p.pdf');
  await fs.writeFile(good, 'PDF');
  t.picker.next = good;
  const r = await t.call('document:importFile', doc.id, { note: '첨부' });
  assert.equal(r.ok, true);
  assert.equal(r.value.version.format, 'file');
  assert.equal(r.value.version.files[0].name, 'p.pdf');
  const bad = path.join(t.root, 'run.exe');
  await fs.writeFile(bad, 'MZ');
  t.picker.next = bad;
  assert.equal((await t.call('document:importFile', doc.id)).ok, false);
  assert.equal((await t.call('document:importFile', 'nope')).ok, false);
  await t.done();
});

test('지원 현황 IPC: 일반 create/update 로는 못 만들고, 전용 채널로 단계가 기록된다', async () => {
  const t = await setup();
  const posting = await t.library.create('posting', { title: '공고' }, '');
  assert.equal((await t.call('entity:create', 'application', { postingId: posting.id }, '')).ok, false);
  const app = (await t.call('application:create', posting.id)).value;
  assert.equal(app.created, true);
  assert.equal((await t.call('application:create', posting.id)).value.created, false);
  assert.equal((await t.call('entity:update', app.record.id, { stage: 'final' }, {})).ok, false);
  assert.equal((await t.call('application:setStage', app.record.id, 'preparing', { note: '시작' })).value.data.events.length, 2);
  assert.equal((await t.call('application:setStage', app.record.id, 'boss')).ok, false);
  assert.equal((await t.call('application:setStage', '../x', 'final')).ok, false);
  assert.equal((await t.call('application:update', app.record.id, { result: 'passed' })).value.data.result, 'passed');
  assert.equal((await t.call('application:update', app.record.id, { result: 'x' })).ok, false);
  assert.equal((await t.call('application:update', app.record.id, { deadline: '내일' })).ok, false);
  assert.equal((await t.call('application:create', 'pst_x')).ok, false);
  await t.done();
});

test('서류 IPC: PDF로 서류 시작·글자 뽑기·미리보기는 버전에 있는 파일만, 대화상자가 고른 파일만', async () => {
  const t = await setup();
  const { makePdf } = await import('./helpers/pdf.js');
  // 취소하면 아무것도 만들지 않는다
  assert.equal((await t.call('document:createFromFile', { kind: 'resume', title: '' })).value, null);
  assert.equal((await t.library.list('document')).length, 0);
  const pdf = path.join(t.root, '내 이력서 2026.pdf');
  await fs.writeFile(pdf, makePdf([['Hong Gildong', 'Backend developer']]));
  t.picker.next = pdf;
  const r = await t.call('document:createFromFile', { kind: 'resume', title: '' });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  assert.equal(r.value.document.data.title, '내 이력서 2026', '제목이 비면 파일 이름');
  assert.equal(r.value.number, 1);
  const docId = r.value.document.id;
  const tx = await t.call('document:fileText', docId, 1, '내 이력서 2026.pdf');
  assert.equal(tx.ok, true, JSON.stringify(tx.error));
  assert.match(tx.value.text, /Backend developer/);
  assert.equal(tx.value.pages, 1);
  // 버전에 없는 이름·경로 탈출·잘못된 번호는 거부
  assert.equal((await t.call('document:fileText', docId, 1, '../../library.json')).ok, false);
  assert.equal((await t.call('document:fileText', docId, 1, 'version.json')).ok, false);
  assert.equal((await t.call('document:fileText', docId, 0, '내 이력서 2026.pdf')).ok, false);
  // 미리보기: PDF 만, 라이브러리 안 사본 경로로
  assert.equal((await t.call('document:previewFile', docId, 1, '내 이력서 2026.pdf')).ok, true);
  assert.equal(t.previewed.length, 1);
  assert.ok(t.previewed[0].abs.startsWith(t.library.root), '원본이 아니라 라이브러리 사본을 연다');
  const txt = path.join(t.root, 'memo.txt');
  await fs.writeFile(txt, '메모');
  t.picker.next = txt;
  const r2 = await t.call('document:createFromFile', { kind: 'portfolio', title: '메모 문서' });
  assert.equal((await t.call('document:previewFile', r2.value.document.id, 1, 'memo.txt')).ok, false, 'PDF 가 아니면 미리보기 거부');
  assert.equal((await t.call('document:fileText', r2.value.document.id, 1, 'memo.txt')).value.text, '메모');
  // 허용하지 않는 파일이면 빈 서류를 남기지 않는다
  const bad = path.join(t.root, 'run.exe');
  await fs.writeFile(bad, 'MZ');
  t.picker.next = bad;
  const before = (await t.library.list('document')).length;
  assert.equal((await t.call('document:createFromFile', { kind: 'resume', title: 'x' })).ok, false);
  assert.equal((await t.library.list('document')).length, before);
  assert.equal((await t.call('document:createFromFile', { kind: 'boss' })).ok, false);
  await t.done();
});

test('지원 상태 IPC: 공고 ID 와 상태 하나로 저장하고, 잘못된 값은 거부한다', async () => {
  const t = await setup();
  t.library.enableListCache();
  const posting = await t.library.create('posting', { title: '공고' }, '');
  assert.equal((await t.call('entity:list', 'application')).value.length, 0);
  const r = await t.call('application:setStatus', posting.id, 'failed');
  assert.equal(r.ok, true);
  assert.equal(r.value.data.result, 'failed');
  assert.equal((await t.call('entity:list', 'application')).value[0].data.result, 'failed', '목록 기억이 있어도 바로 보인다');
  assert.equal((await t.call('application:setStatus', posting.id, 'boss')).ok, false);
  assert.equal((await t.call('application:setStatus', '../x', 'interested')).ok, false);
  assert.equal((await t.call('application:setStatus', posting.id, { toString: () => 'interested' })).ok, false);
  await t.done();
});

test('entity:create: origin/aiAgent/draft/adoptedAt 입력은 무시하고 항상 사용자 것으로 만든다', async () => {
  const t = await setup();
  const r = await t.call('entity:create', 'experience', { title: '내 경험', origin: 'ai', aiAgent: 'evil-ai', draft: true, adoptedAt: '2020-01-01T00:00:00.000Z' }, '메모');
  assert.equal(r.ok, true);
  assert.equal(r.value.data.origin, 'user');
  assert.equal(r.value.data.aiAgent, null);
  assert.equal(r.value.data.draft, false);
  assert.equal(r.value.data.adoptedAt, null);
  const onDisk = await t.library.get(r.value.id);
  assert.equal(onDisk.data.origin, 'user');
  assert.equal(onDisk.data.draft, false);
  const inbox = await t.call('entity:create', 'inbox', { url: 'https://x.example/1', title: 'a', origin: 'ai', draft: true, aiAgent: 'x' }, '');
  assert.equal(inbox.value.data.origin, 'user');
  assert.equal(inbox.value.data.draft, false);
  await t.done();
});

test('company:checkCareers 채널: 발신 프레임 검사를 거치고 회사 없이는 오류', async () => {
  const t = await setup();
  assert.ok(t.handlers.has('company:checkCareers'));
  assert.equal((await t.call('company:checkCareers', 'x')).ok, false);
  assert.equal((await t.call('company:checkCareers', { companyId: 'cmp_20260101_aaaaaaaa' })).ok, false);
  assert.equal(t.fetched.length, 0);
  await t.done();
});
