// AI 초안 채택·버리기, 추천함 수락·무시 (앱에서만 쓰는 core/drafts.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Library } from '../src/core/store.js';
import { addVersion, createDocument, listVersions } from '../src/core/documents.js';
import { listDrafts, draftSummary, adoptDraft, dismissDraft, acceptInbox, markInboxAccepted, dismissInbox } from '../src/core/drafts.js';
import { addInboxItem } from '../src/core/inbox.js';

async function setup() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cd-drafts-'));
  const lib = new Library(path.join(dir, 'Library'));
  await lib.init();
  return { dir, lib, done: () => fs.rm(dir, { recursive: true, force: true }) };
}
const AI = { origin: 'ai', aiAgent: 'test-ai', draft: true };
const exists = (p) => fs.access(p).then(() => true, () => false);

test('listDrafts: 모든 종류의 검토 대기 초안(서류 버전 포함)을 모으고 채택한 것은 뺀다', async () => {
  const { lib, done } = await setup();
  const exp = await lib.create('experience', { title: '초안 경험', ...AI }, '');
  const mine = await lib.create('experience', { title: '내 경험' }, '');
  const co = await lib.create('company', { name: '초안회사', ...AI }, '');
  const doc = await createDocument(lib, { kind: 'resume', title: '이력서' });
  await addVersion(lib, doc.id, { format: 'markdown', content: '사람', note: '' });
  const v = await addVersion(lib, doc.id, { format: 'markdown', content: 'AI', origin: 'ai', aiAgent: 'test-ai', draft: true });
  await addInboxItem(lib, { url: 'https://jobs.example.com/a', title: '추천' }, { agent: 'test-ai' });
  const list = await listDrafts(lib);
  assert.deepEqual(new Set(list.map((d) => d.id)), new Set([exp.id, co.id, v.version.id]));
  assert.ok(!list.some((d) => d.id === mine.id));
  assert.equal(list.find((d) => d.kind === 'version').docId, doc.id);
  assert.deepEqual(await draftSummary(lib), { inboxNew: 1, drafts: 3 });
  await adoptDraft(lib, exp.id);
  assert.equal((await listDrafts(lib)).length, 2);
  assert.deepEqual(await draftSummary(lib), { inboxNew: 1, drafts: 2 });
  await done();
});

test('채택(draftFor 없음): draft:false 와 adoptedAt 만 기록, 파일은 그대로 남는다', async () => {
  const { lib, done } = await setup();
  const exp = await lib.create('experience', { title: '초안 경험', ...AI }, '메모');
  const r = await adoptDraft(lib, exp.id);
  assert.equal(r.adopted, exp.id);
  const after = await lib.get(exp.id);
  assert.equal(after.data.draft, false);
  assert.match(after.data.adoptedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(after.data.origin, 'ai');
  assert.equal(after.body, '메모');
  await assert.rejects(() => adoptDraft(lib, exp.id), /검토 대기/, '두 번 채택할 수 없다');
  const user = await lib.create('experience', { title: '내 것' }, '');
  await assert.rejects(() => adoptDraft(lib, user.id), /검토 대기/);
  await done();
});

test('채택(draftFor 있음): 고른 필드만 원본에 복사하고 초안은 휴지통으로', async () => {
  const { lib, done } = await setup();
  const orig = await lib.create('experience', { title: '원래 제목', org: '원래 소속', star: { situation: '원래 상황', task: '', action: '', result: '' } }, '원래 메모');
  const draft = await lib.create('experience', { title: 'AI 제목', org: 'AI 소속', star: { situation: 'AI 상황', task: '', action: 'AI 행동', result: '' }, draftFor: orig.id, ...AI }, 'AI 메모');
  const r = await adoptDraft(lib, draft.id, { fields: ['title', 'star'] });
  assert.equal(r.copiedInto, orig.id);
  const after = await lib.get(orig.id);
  assert.equal(after.data.title, 'AI 제목');
  assert.equal(after.data.star.action, 'AI 행동');
  assert.equal(after.data.org, '원래 소속', '고르지 않은 필드는 그대로');
  assert.equal(after.body, '원래 메모', '본문도 고르지 않았으니 그대로');
  assert.equal(after.data.origin, 'user');
  assert.equal(after.data.draft, false);
  await assert.rejects(() => lib.get(draft.id), /찾을 수 없/);
  const trashed = path.join(lib.trashDir);
  assert.ok(await exists(trashed));
  // 본문 포함해서 전부 복사
  const d2 = await lib.create('experience', { title: '두번째', draftFor: orig.id, ...AI }, '두번째 메모');
  await adoptDraft(lib, d2.id);
  const a2 = await lib.get(orig.id);
  assert.equal(a2.data.title, '두번째');
  assert.equal(a2.body, '두번째 메모');
  // 복사할 수 없는 필드·종류가 다른 원본은 거부
  const d3 = await lib.create('experience', { title: '세번째', draftFor: orig.id, ...AI }, '');
  await assert.rejects(() => adoptDraft(lib, d3.id, { fields: ['id'] }), /복사할 수 없는/);
  await assert.rejects(() => adoptDraft(lib, d3.id, { fields: ['origin', 'draft'] }), /복사할 수 없는/);
  await done();
});

test('채택(기업분석 답, draftFor): 근거와 본문을 고른 대로 원본 답에 복사', async () => {
  const { lib, done } = await setup();
  const co = await lib.create('company', { name: '회사' }, '');
  const page = await lib.create('companyPage', { companyId: co.id, url: 'https://a.com/x', title: 't' }, '우리는 고객의 내일을 만듭니다.');
  const mine = await lib.create('companyAnswer', { companyId: co.id, question: 'mission', questionText: '질문', evidence: [] }, '내 답');
  const ev = [{ pageId: page.id, url: 'https://a.com/x', quote: '우리는 고객의 내일을 만듭니다.' }];
  const ai = await lib.create('companyAnswer', { companyId: co.id, question: 'mission', questionText: '질문', evidence: ev, proposedValues: ['신뢰'], draftFor: mine.id, ...AI }, 'AI 답');
  await adoptDraft(lib, ai.id, { fields: ['body', 'evidence'] });
  const after = await lib.get(mine.id);
  assert.equal(after.body, 'AI 답');
  assert.equal(after.data.evidence.length, 1);
  assert.deepEqual(after.data.proposedValues, [], '고르지 않은 필드');
  await done();
});

test('채택(PostingAnalysis): 원본 공고의 배열에 합집합, 분석 초안은 채택 처리', async () => {
  const { lib, done } = await setup();
  const p = await lib.create('posting', { url: 'https://a.com/1', title: '공고', duties: ['A', 'B'], requirements: ['R1'], keywords: ['java'] }, '본문');
  const an = await lib.create('postingAnalysis', { postingId: p.id, duties: ['B', 'C'], requirements: ['R2'], preferred: ['P1'], keywords: ['Java', 'spring'], levelGuess: 'junior', ...AI }, '요약');
  const r = await adoptDraft(lib, an.id);
  assert.equal(r.mergedInto, p.id);
  const after = await lib.get(p.id);
  assert.deepEqual(after.data.duties, ['A', 'B', 'C']);
  assert.deepEqual(after.data.requirements, ['R1', 'R2']);
  assert.deepEqual(after.data.preferred, ['P1']);
  assert.deepEqual(after.data.keywords, ['java', 'spring'], '키워드는 소문자로 정규화돼 합쳐진다');
  assert.equal(after.data.level, 'junior', '연차가 미정이었으면 추정값을 쓴다');
  assert.equal(after.body, '본문');
  const anAfter = await lib.get(an.id);
  assert.equal(anAfter.data.draft, false);
  assert.ok(anAfter.data.adoptedAt);
  // 이미 정한 연차는 덮어쓰지 않는다
  const an2 = await lib.create('postingAnalysis', { postingId: p.id, levelGuess: 'senior', ...AI }, '');
  await adoptDraft(lib, an2.id);
  assert.equal((await lib.get(p.id)).data.level, 'junior');
  await done();
});

test('채택(서류 버전): 버전 메타만 바뀌고 내용은 그대로, 버리면 버전 폴더가 휴지통으로', async () => {
  const { lib, done } = await setup();
  const doc = await createDocument(lib, { kind: 'cover_letter', title: '자소서' });
  const v1 = await addVersion(lib, doc.id, { format: 'markdown', content: 'AI 버전 1', origin: 'ai', aiAgent: 'test-ai', draft: true });
  const v2 = await addVersion(lib, doc.id, { format: 'markdown', content: 'AI 버전 2', origin: 'ai', aiAgent: 'test-ai', draft: true });
  await adoptDraft(lib, v1.version.id);
  const vs = await listVersions(lib, doc.id);
  assert.equal(vs[0].draft, false);
  assert.ok(vs[0].adoptedAt);
  assert.equal(vs[1].draft, true);
  assert.equal(await fs.readFile(path.join(lib.root, 'documents', doc.id, 'versions', 'v001', 'content.md'), 'utf8'), 'AI 버전 1');
  await dismissDraft(lib, v2.version.id);
  assert.equal((await listVersions(lib, doc.id)).length, 1);
  assert.equal(await exists(path.join(lib.root, 'documents', doc.id, 'versions', 'v002')), false);
  const day = (await fs.readdir(lib.trashDir))[0];
  assert.ok(await exists(path.join(lib.trashDir, day, 'documents', doc.id, 'versions', 'v002', 'content.md')));
  await assert.rejects(() => dismissDraft(lib, v1.version.id), /검토 대기/, '채택한 버전은 버릴 수 없다');
  await done();
});

test('버리기: 휴지통으로 옮기고(되살릴 수 있음) 사용자가 만든 것은 거부', async () => {
  const { lib, done } = await setup();
  const exp = await lib.create('experience', { title: '초안', ...AI }, '');
  const mine = await lib.create('experience', { title: '내 경험' }, '');
  await dismissDraft(lib, exp.id);
  assert.equal((await lib.list('experience')).length, 1);
  assert.equal((await fs.readdir(lib.trashDir)).length, 1);
  await assert.rejects(() => dismissDraft(lib, mine.id), /검토 대기/);
  assert.equal((await lib.list('experience')).length, 1);
  await assert.rejects(() => dismissDraft(lib, '../x'), /ID/);
  await done();
});

test('추천함: 수락하면 공고가 만들어지고 accepted, 무시하면 dismissed 로 남는다', async () => {
  const { lib, done } = await setup();
  const a = await addInboxItem(lib, { url: 'https://jobs.example.com/a?utm_source=x', title: '백엔드 신입', companyName: '가나다(주)', levelGuess: 'entry', yearGuess: '2026', deadlineGuess: '2099-05-31', reason: '맞음', snippet: '발췌 본문' }, { agent: 'test-ai' });
  const posting = await acceptInbox(lib, a.id);
  assert.equal(posting.data.title, '백엔드 신입');
  assert.equal(posting.data.companyName, '가나다(주)');
  assert.equal(posting.data.level, 'entry');
  assert.equal(posting.data.year, 2026);
  assert.equal(posting.data.deadline, '2099-05-31');
  assert.equal(posting.data.deadlineType, 'date');
  assert.equal(posting.data.captureMethod, 'inbox');
  assert.equal(posting.data.origin, 'user', '수락한 공고는 사용자의 공고');
  assert.equal(posting.body, '발췌 본문');
  const item = await lib.get(a.id);
  assert.equal(item.data.status, 'accepted');
  assert.equal(item.data.acceptedPostingId, posting.id);
  assert.ok(item.data.decidedAt);
  assert.equal(item.data.draft, false);
  await assert.rejects(() => acceptInbox(lib, a.id), /이미 처리/);

  const b = await addInboxItem(lib, { url: 'https://jobs.example.com/b', title: '무시할 것' }, { agent: 'test-ai' });
  await dismissInbox(lib, b.id);
  assert.equal((await lib.get(b.id)).data.status, 'dismissed');
  assert.deepEqual(await draftSummary(lib), { inboxNew: 0, drafts: 0 });
  // 무시한 주소·저장한 주소를 다시 추천받지 않는다
  assert.ok((await addInboxItem(lib, { url: 'https://jobs.example.com/b' }, { agent: 'x' })).duplicateOf);
  assert.ok((await addInboxItem(lib, { url: 'https://jobs.example.com/a' }, { agent: 'x' })).duplicateOf);

  // "공고로 저장" 화면 흐름: 이미 만든 공고와 연결
  const c = await addInboxItem(lib, { url: 'https://jobs.example.com/c', title: 'c' }, { agent: 'test-ai' });
  const saved = await lib.create('posting', { url: 'https://jobs.example.com/c', title: '사용자가 고친 제목' }, '');
  await markInboxAccepted(lib, c.id, saved.id);
  assert.equal((await lib.get(c.id)).data.acceptedPostingId, saved.id);
  await assert.rejects(() => markInboxAccepted(lib, c.id, saved.id), /이미 처리/);
  await done();
});

test('추천함 항목은 채택/버리기 경로로 처리할 수 없다 (전용 함수만)', async () => {
  const { lib, done } = await setup();
  const a = await addInboxItem(lib, { url: 'https://jobs.example.com/z' }, { agent: 'x' });
  await assert.rejects(() => adoptDraft(lib, a.id), /공고로 저장/);
  await assert.rejects(() => dismissDraft(lib, a.id), /무시/);
  await done();
});
