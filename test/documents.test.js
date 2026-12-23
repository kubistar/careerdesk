import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { Library, ValidationError } from '../src/core/store.js';
import {
  addVersion, listVersions, readVersion, updateVersion, submitVersion, createPostingCopy, latestVersion,
  normalizeItems, documentTree, coverLetterItems, LockedError, MAX_ATTACH_BYTES,
} from '../src/core/documents.js';
import { newId } from '../src/core/ids.js';

async function setup() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cd-doc-'));
  const lib = new Library(path.join(dir, 'Library'));
  await lib.init();
  const doc = await lib.create('document', { kind: 'resume', title: '공통 이력서' });
  return { dir, lib, doc, done: () => fs.rm(dir, { recursive: true, force: true }) };
}
const writeSrc = async (dir, name, data = 'hello') => {
  const p = path.join(dir, name);
  await fs.writeFile(p, data);
  return p;
};

test('버전 번호는 v001 부터 순서대로 늘고, 폴더·version.json 이 만들어진다', async () => {
  const t = await setup();
  const a = await addVersion(t.lib, t.doc.id, { format: 'markdown', content: '첫 글', note: '처음' });
  const b = await addVersion(t.lib, t.doc.id, { format: 'markdown', content: '둘째 글\r\n줄2', basedOn: a.version.id });
  assert.deepEqual([a.number, b.number], [1, 2]);
  assert.match(a.version.id, /^ver_/);
  assert.equal(b.version.basedOn, a.version.id);
  const dirs = await fs.readdir(path.join(t.lib.root, 'documents', t.doc.id, 'versions'));
  assert.deepEqual(dirs.sort(), ['v001', 'v002']);
  const full = await readVersion(t.lib, t.doc.id, 2);
  assert.equal(full.content, '둘째 글\n줄2');
  assert.equal(full.version.submitted, false);
  assert.equal(full.version.origin, 'user');
  assert.deepEqual((await listVersions(t.lib, t.doc.id)).map((v) => v.number), [1, 2]);
  await t.done();
});

test('만드는 중(version.json 없음)인 빈 폴더는 목록에서 빠지고, 다음 번호는 건너뛴다', async () => {
  const t = await setup();
  await addVersion(t.lib, t.doc.id, { format: 'markdown', content: 'a' });
  await fs.mkdir(path.join(t.lib.root, 'documents', t.doc.id, 'versions', 'v002'));
  assert.equal((await listVersions(t.lib, t.doc.id)).length, 1);
  assert.equal((await addVersion(t.lib, t.doc.id, { format: 'markdown', content: 'b' })).number, 3);
  await assert.rejects(() => readVersion(t.lib, t.doc.id, 2), /찾을 수 없습니다/);
  await t.done();
});

test('잘못된 입력: 형식·본문·문서 ID', async () => {
  const t = await setup();
  await assert.rejects(() => addVersion(t.lib, t.doc.id, { format: 'docx' }), ValidationError);
  await assert.rejects(() => addVersion(t.lib, t.doc.id, { format: 'markdown', content: 5 }), ValidationError);
  await assert.rejects(() => addVersion(t.lib, t.doc.id, { format: 'markdown', content: 'x'.repeat(1_000_001) }), ValidationError);
  await assert.rejects(() => addVersion(t.lib, 'doc_20260101_aaaaaaaa', { format: 'markdown', content: 'x' }), /찾을 수 없습니다/);
  await assert.rejects(() => addVersion(t.lib, '../x', { format: 'markdown', content: 'x' }), /올바르지 않은/);
  await assert.rejects(() => addVersion(t.lib, t.doc.id, { format: 'markdown', content: 'x', attachments: [{ sourcePath: 'a.pdf' }] }), ValidationError);
  assert.equal((await listVersions(t.lib, t.doc.id)).length, 0, '실패한 시도가 빈 폴더를 남기지 않는다');
  await assert.rejects(() => readVersion(t.lib, t.doc.id, 0), /번호/);
  await assert.rejects(() => readVersion(t.lib, t.doc.id, 1.5), /번호/);
  await t.done();
});

test('제출본 잠금: 제출하면 고칠 수 없고 새 버전만 가능, 제출 표시는 되돌릴 수 없다', async () => {
  const t = await setup();
  await addVersion(t.lib, t.doc.id, { format: 'markdown', content: '제출할 글' });
  const edited = await updateVersion(t.lib, t.doc.id, 1, { content: '고친 글', note: '메모' });
  assert.equal(edited.note, '메모');
  assert.equal((await readVersion(t.lib, t.doc.id, 1)).content, '고친 글');
  const sub = await submitVersion(t.lib, t.doc.id, 1);
  assert.equal(sub.submitted, true);
  assert.equal((await submitVersion(t.lib, t.doc.id, 1)).submitted, true, '다시 불러도 같은 결과');
  await assert.rejects(() => updateVersion(t.lib, t.doc.id, 1, { content: '몰래 수정' }), LockedError);
  await assert.rejects(() => updateVersion(t.lib, t.doc.id, 1, { note: '메모만' }), (e) => e.code === 'LOCKED');
  assert.equal((await readVersion(t.lib, t.doc.id, 1)).content, '고친 글', '내용이 그대로');
  const v2 = await addVersion(t.lib, t.doc.id, { format: 'markdown', content: '새 글', basedOn: sub.id });
  assert.equal(v2.version.submitted, false);
  assert.equal((await updateVersion(t.lib, t.doc.id, 2, { content: '새 글 수정' })).submitted, false);
  await t.done();
});

test('AI 초안은 제출본으로 표시할 수 없다', async () => {
  const t = await setup();
  await addVersion(t.lib, t.doc.id, { format: 'markdown', content: '초안', origin: 'ai', aiAgent: 'x', draft: true });
  await assert.rejects(() => submitVersion(t.lib, t.doc.id, 1), ValidationError);
  assert.equal(await latestVersion(t.lib, t.doc.id), null, '초안은 최신(채택된) 버전에서 제외');
  assert.equal((await latestVersion(t.lib, t.doc.id, { includeDrafts: true })).number, 1);
  await t.done();
});

test('첨부: 파일명 정리·확장자 허용 목록·sha256·크기 제한·이름 충돌', async () => {
  const t = await setup();
  const src = await writeSrc(t.dir, 'resume.pdf', 'PDFDATA');
  const r = await addVersion(t.lib, t.doc.id, { format: 'file', attachments: [{ sourcePath: src }] });
  assert.equal(r.version.format, 'file');
  assert.deepEqual(r.version.files, [{ name: 'resume.pdf', size: 7, sha256: crypto.createHash('sha256').update('PDFDATA').digest('hex') }]);
  assert.equal(await fs.readFile(path.join(t.lib.root, 'documents', t.doc.id, 'versions', 'v001', 'resume.pdf'), 'utf8'), 'PDFDATA');
  assert.equal(await fs.readFile(src, 'utf8'), 'PDFDATA', '원본은 그대로');

  // 위험한 이름은 정리
  const odd = await writeSrc(t.dir, 'x.docx', 'D');
  const r2 = await addVersion(t.lib, t.doc.id, { format: 'file', attachments: [{ sourcePath: odd, name: '..\\..\\나쁜:이름?.docx' }, { sourcePath: odd, name: 'CON.txt' }, { sourcePath: odd, name: '나쁜이름.docx' }] });
  assert.deepEqual(r2.version.files.map((f) => f.name), ['나쁜이름.docx', '_CON.txt', '나쁜이름 (2).docx']);

  // 확장자 거부
  for (const bad of ['a.exe', 'a.bat', 'a.js', 'a.html', 'a.lnk', 'noext']) {
    const p = await writeSrc(t.dir, bad);
    await assert.rejects(() => addVersion(t.lib, t.doc.id, { format: 'file', attachments: [{ sourcePath: p }] }), /허용되지 않는|확장자/, bad);
  }
  // 예약된 파일명(content.md 는 허용 확장자지만 이름이 겹치면 번호가 붙는다)
  const md = await writeSrc(t.dir, 'content.md', 'x');
  const r3 = await addVersion(t.lib, t.doc.id, { format: 'file', attachments: [{ sourcePath: md }] });
  assert.equal(r3.version.files[0].name, 'content (2).md');
  // 폴더·없는 파일·크기
  await assert.rejects(() => addVersion(t.lib, t.doc.id, { format: 'file', attachments: [{ sourcePath: t.dir }] }), /일반 파일/);
  await assert.rejects(() => addVersion(t.lib, t.doc.id, { format: 'file', attachments: [{ sourcePath: path.join(t.dir, '없음.pdf') }] }));
  await assert.rejects(() => addVersion(t.lib, t.doc.id, { format: 'file', attachments: [] }), ValidationError);
  const big = path.join(t.dir, 'big.pdf');
  const fh = await fs.open(big, 'w');
  await fh.truncate(MAX_ATTACH_BYTES + 1);
  await fh.close();
  await assert.rejects(() => addVersion(t.lib, t.doc.id, { format: 'file', attachments: [{ sourcePath: big }] }), /너무 큽니다/);
  assert.equal((await listVersions(t.lib, t.doc.id)).length, 3, '실패한 첨부는 버전을 남기지 않는다');
  const read = await readVersion(t.lib, t.doc.id, 1);
  assert.equal(read.files[0].relPath, `documents/${t.doc.id}/versions/v001/resume.pdf`);
  await t.done();
});

test('자소서 문항: 번호 재부여·검증·왕복', async () => {
  const t = await setup();
  const cl = await t.lib.create('document', { kind: 'cover_letter', title: '자소서' });
  const exp = newId('exp');
  const r = await addVersion(t.lib, cl.id, { format: 'cover_letter', items: [
    { no: 9, question: ' 지원동기 ', charLimit: 500, countMode: 'without_spaces', answer: '답\r\n변', evidenceExperienceIds: [exp, exp] },
    { question: '장점', answer: '' },
  ] });
  const full = await readVersion(t.lib, cl.id, r.number);
  assert.deepEqual(full.items.map((i) => i.no), [1, 2]);
  assert.equal(full.items[0].question, '지원동기');
  assert.equal(full.items[0].answer, '답\n변');
  assert.deepEqual(full.items[0].evidenceExperienceIds, [exp]);
  assert.equal(full.items[1].charLimit, null);
  assert.equal(full.items[1].countMode, 'with_spaces');
  assert.throws(() => normalizeItems('x'), ValidationError);
  assert.throws(() => normalizeItems([{ question: 'q', charLimit: -1 }]), /글자 수 제한/);
  assert.throws(() => normalizeItems([{ question: 'q', countMode: 'weird' }]), /글자 수 방식/);
  assert.throws(() => normalizeItems([{ question: 'q', evidenceExperienceIds: ['../x'] }]), /근거 경험/);
  assert.throws(() => normalizeItems(Array.from({ length: 51 }, () => ({}))), /최대/);
  // 문항 수정은 제출 전까지만
  await updateVersion(t.lib, cl.id, 1, { items: [{ question: '바뀐 문항', answer: 'a' }] });
  assert.equal((await readVersion(t.lib, cl.id, 1)).items[0].question, '바뀐 문항');
  await assert.rejects(() => updateVersion(t.lib, cl.id, 1, { content: 'x' }), /본문을 고칠 수 없습니다/);
  await submitVersion(t.lib, cl.id, 1);
  await assert.rejects(() => updateVersion(t.lib, cl.id, 1, { items: [] }), LockedError);
  const cover = await coverLetterItems(t.lib);
  assert.equal(cover.length, 1);
  assert.equal(cover[0].items[0].question, '바뀐 문항');
  await t.done();
});

test('공고용 사본: 원본 최신 버전을 v001 로 복사, 중복 방지, 사본의 사본은 원본으로 거슬러 감', async () => {
  const t = await setup();
  const posting = await t.lib.create('posting', { title: '백엔드', companyName: 'A사' }, '본문');
  const posting2 = await t.lib.create('posting', { title: '프론트', companyName: 'B사' }, '본문');
  await addVersion(t.lib, t.doc.id, { format: 'markdown', content: '원본 v1' });
  const v2 = await addVersion(t.lib, t.doc.id, { format: 'markdown', content: '원본 v2' });
  await addVersion(t.lib, t.doc.id, { format: 'markdown', content: 'AI 초안', origin: 'ai', draft: true });

  const c = await createPostingCopy(t.lib, t.doc.id, posting.id);
  assert.equal(c.created, true);
  assert.equal(c.document.data.baseDocId, t.doc.id);
  assert.equal(c.document.data.postingId, posting.id);
  assert.equal(c.document.data.kind, 'resume');
  assert.match(c.document.data.title, /공통 이력서 - A사 백엔드/);
  assert.equal(c.version.number, 1);
  assert.equal(c.version.basedOn, v2.version.id);
  assert.equal(c.version.submitted, false);
  assert.equal((await readVersion(t.lib, c.document.id, 1)).content, '원본 v2', '초안이 아닌 최신 버전을 복사');
  // 원본은 그대로
  assert.equal((await listVersions(t.lib, t.doc.id)).length, 3);

  const again = await createPostingCopy(t.lib, t.doc.id, posting.id);
  assert.equal(again.created, false);
  assert.equal(again.document.id, c.document.id);
  const viaCopy = await createPostingCopy(t.lib, c.document.id, posting2.id, { title: '직접 정한 제목' });
  assert.equal(viaCopy.document.data.baseDocId, t.doc.id, '사본의 사본은 원본에 연결');
  assert.equal(viaCopy.document.data.title, '직접 정한 제목');
  await assert.rejects(() => createPostingCopy(t.lib, t.doc.id, 'pst_20260101_aaaaaaaa'), /찾을 수 없습니다/);

  const tree = await documentTree(t.lib);
  assert.equal(tree.length, 3);
  assert.equal(tree.find((d) => d.id === t.doc.id).versions.length, 3);

  // 버전이 없는 원본의 사본은 빈 서류
  const empty = await t.lib.create('document', { kind: 'portfolio', title: '빈 서류' });
  const ec = await createPostingCopy(t.lib, empty.id, posting.id);
  assert.equal(ec.version, null);
  await t.done();
});

test('파일 버전의 사본은 첨부를 함께 복사한다', async () => {
  const t = await setup();
  const posting = await t.lib.create('posting', { title: 'P' }, '');
  await addVersion(t.lib, t.doc.id, { format: 'file', attachments: [{ sourcePath: await writeSrc(t.dir, 'cv.pdf', 'PDF!') }] });
  const c = await createPostingCopy(t.lib, t.doc.id, posting.id);
  const full = await readVersion(t.lib, c.document.id, 1);
  assert.equal(full.files[0].name, 'cv.pdf');
  assert.equal(await fs.readFile(path.join(t.lib.root, ...full.files[0].relPath.split('/')), 'utf8'), 'PDF!');
  await t.done();
});
