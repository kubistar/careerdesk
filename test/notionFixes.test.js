// 노션 동기화 리뷰·보안 점검 지적 재현 테스트. 임시 폴더·가짜 노션·127.0.0.1 모의 서버만 쓴다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Library } from '../src/core/store.js';
import { computePlan, executePlan } from '../src/core/notionSyncRun.js';
import { loadNotionState, saveNotionState, notionLinkUrls } from '../src/core/notionLinks.js';
import {
  STATUS_LABELS, setSyncTimeZone, dateOf, isoForDate, coerceUrl, snapKey, isNotionUrl, parseNotionPage, enabledFields, DEFAULT_MAPPING,
  toNotionProperties, appFieldValues, planDigest,
} from '../src/core/notionSync.js';
import { updateApplication } from '../src/core/applications.js';
import { createNotionClient } from '../src/main/notion/client.js';
import { createNotionService } from '../src/main/notion/service.js';
import { createTokenStore } from '../src/main/notion/tokenStore.js';
import { DEFAULT_CONFIG } from '../src/main/config.js';
import { notionPage, fakeClient, uid, SCHEMA_TYPES, settings } from './notionHelpers.js';

setSyncTimeZone('Asia/Seoul');
const DS = uid(999);
const FAKE_TOKEN = 'ntn_FAKETOKENFORTESTSONLY0123456789abcdef';

async function setup(pages = [], { statusOptions = new Set(STATUS_LABELS) } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cd-nfix-'));
  const library = new Library(path.join(root, 'Library'));
  await library.init();
  const client = fakeClient(pages);
  const events = [];
  const run = async ({ resolutions = {}, over = {}, apply = true } = {}) => {
    const args = { library, client, dataSourceId: DS, settings: settings(over), schemaTypes: SCHEMA_TYPES, statusOptions, resolutions };
    const { plan, state } = await computePlan(args);
    const result = apply ? await executePlan({ ...args, plan, state, onProgress: (p) => events.push(p) }) : null;
    return { plan, state, result };
  };
  const app = async (postingId) => (await library.list('application')).find((a) => a.data.postingId === postingId);
  return { root, library, client, run, app, events, done: () => fs.rm(root, { recursive: true, force: true }) };
}
const mkPosting = (lib, over = {}) => lib.create('posting', { title: '백엔드', companyName: '가나다', url: '', year: 2026, ...over }, '');
const zero = (s) => s.updateApp.length + s.updateNotion.length + s.conflicts.length + s.createInApp.length + s.createInNotion.length + s.unlink.length;

// ---- 1
test('1: 노션에서 온 상태 변경이 지원일을 오늘로 채우지 않고, 다시 계획하면 변경 0', async () => {
  const t = await setup([notionPage(1, { title: 'T', company: 'C', url: 'https://x.com/1', status: '관심' })]);
  const p = await mkPosting(t.library, { title: 'T', companyName: 'C', url: 'https://x.com/1' });
  await t.run();
  t.client.pages.get(uid(1)).properties.지원상태 = { type: 'status', status: { name: '서류제출' } };
  await t.run();
  const a = await t.app(p.id);
  assert.equal(a.data.stage, 'submitted');
  assert.equal(a.data.submittedAt, null);
  const again = await t.run({ apply: false });
  assert.equal(zero(again.plan.summary), 0, JSON.stringify(again.plan.summary));
  assert.equal(t.client.calls.update.length, 0);
  await t.done();
});

test('1: 새로 가져오는 불합격·서류제출도 지원일은 노션 값 그대로(빈 값이면 null)', async () => {
  const t = await setup([
    notionPage(1, { title: '탈락', company: 'A', status: '불합격' }),
    notionPage(2, { title: '제출', company: 'B', status: '서류제출', applied: '2026-05-03' }),
    notionPage(3, { title: '제출 날짜 없음', company: 'C', status: '서류제출' }),
  ]);
  await t.run();
  const byTitle = async (title) => t.app((await t.library.list('posting')).find((p) => p.data.title === title).id);
  assert.equal((await byTitle('탈락')).data.submittedAt, null);
  assert.equal((await byTitle('제출')).data.submittedAt.slice(0, 10), '2026-05-03');
  assert.equal((await byTitle('제출 날짜 없음')).data.submittedAt, null);
  assert.equal(zero((await t.run({ apply: false })).plan.summary), 0);
  await t.done();
});

// ---- 2
test('2: 양쪽이 손으로 같아졌으면 스냅숏만 갱신해서 이후 거짓 충돌이 나지 않는다', async () => {
  const t = await setup([notionPage(1, { title: 'A', company: 'C', url: 'https://x.com/1' })]);
  const p = await mkPosting(t.library, { title: 'A', companyName: 'C', url: 'https://x.com/1' });
  await t.run();
  await t.library.update(p.id, { title: 'B' });
  t.client.pages.get(uid(1)).properties.공고명 = { type: 'title', title: [{ plain_text: 'B' }] };
  const r = await t.run();
  assert.equal(zero(r.plan.summary), 0);
  assert.equal((await loadNotionState(t.library, DS)).links[p.id].snapshot.title, 'B');
  t.client.pages.get(uid(1)).properties.공고명 = { type: 'title', title: [{ plain_text: 'C' }] };
  const next = await t.run({ apply: false });
  assert.equal(next.plan.summary.conflicts.length, 0);
  assert.equal(next.plan.summary.updateApp.length, 1);
  await t.done();
});

// ---- 3
test('3: 2000자가 넘는 메모는 조각으로 나눠 쓰고, 노션에서 긴 메모를 고쳐도 반영된다', async () => {
  const long = '가'.repeat(4500);
  const props = toNotionProperties({ memo: long }, DEFAULT_MAPPING, SCHEMA_TYPES);
  assert.deepEqual(props.메모.rich_text.map((x) => x.text.content.length), [2000, 2000, 500]);
  const over = toNotionProperties({ memo: 'x'.repeat(250_000) }, DEFAULT_MAPPING, SCHEMA_TYPES);
  assert.equal(over.메모.rich_text.length, 100);

  const t = await setup([notionPage(1, { title: 'T', company: 'C', url: 'https://x.com/1', status: '지원예정', memo: '짧은 메모' })]);
  const p = await mkPosting(t.library, { title: 'T', companyName: 'C', url: 'https://x.com/1' });
  await t.run();
  const ap = await t.app(p.id);
  await updateApplication(t.library, ap.id, {}, { body: long });
  const r = await t.run();
  assert.equal(r.result.failed.length, 0);
  assert.equal(t.client.pages.get(uid(1)).properties.메모.rich_text.map((x) => x.plain_text).join(''), long);
  // 노션에서 긴 메모를 고치면 앱에 반영
  t.client.pages.get(uid(1)).properties.메모 = { type: 'rich_text', rich_text: [{ plain_text: '나'.repeat(2000) }, { plain_text: '다'.repeat(2000) }, { plain_text: '라' }] };
  await t.run();
  assert.equal((await t.app(p.id)).body, '나'.repeat(2000) + '다'.repeat(2000) + '라');
  await t.done();
});

// ---- 4
test('4: 스킴 없는 공고링크는 https:// 를 붙이고 왕복이 안정적이다', async () => {
  assert.equal(coerceUrl('www.saramin.co.kr/zf_user/a?idx=1'), 'https://www.saramin.co.kr/zf_user/a?idx=1');
  assert.equal(coerceUrl('https://a.com/x'), 'https://a.com/x');
  for (const bad of ['javascript:alert(1)', 'abc', 'a b.com', 'ftp://a.com/x', 'file:///c:/x', 'mailto:a@b.com', '']) assert.equal(coerceUrl(bad), null, bad);
  assert.equal(snapKey('url', 'www.saramin.co.kr/a'), snapKey('url', 'https://www.saramin.co.kr/a'));
  const t = await setup([notionPage(1, { title: 'T', company: 'C', url: 'www.saramin.co.kr/a' })]);
  const p = await mkPosting(t.library, { title: 'T', companyName: 'C', url: 'https://www.saramin.co.kr/a' });
  const r = await t.run();
  assert.equal(r.plan.summary.newLinks, 1);
  assert.equal(zero(r.plan.summary), 0);
  assert.equal(zero((await t.run({ apply: false })).plan.summary), 0);
  assert.equal(t.client.calls.update.length, 0);
  const t2 = await setup([notionPage(1, { title: '스킴 없음', company: 'C2', url: 'www.jobs.example.com/1' })]);
  await t2.run();
  assert.equal((await t2.library.list('posting'))[0].data.url, 'https://www.jobs.example.com/1');
  void p;
  await t.done(); await t2.done();
});

// ---- 5
test('5: 시각이 있는 날짜는 시간대를 반영해 날짜로 바꾼다', () => {
  assert.equal(dateOf('2026-11-12'), '2026-11-12');
  assert.equal(dateOf('2026-11-12 08:00:00Z'), '2026-11-12');
  assert.equal(dateOf('2026-11-12T20:00:00.000Z'), '2026-11-13');
  assert.equal(dateOf('2026-11-12T23:30:00.000+09:00'), '2026-11-12');
  assert.equal(dateOf('2026-11-12T00:30:00.000+09:00'), '2026-11-12');
  assert.equal(dateOf('2026-11-12 16:00:00+00:00'), '2026-11-13');
  assert.equal(dateOf('2026-11-12T10:00:00'), '2026-11-12');
  assert.equal(dateOf('이상함'), '');
  // 앱의 UTC ISO 시각도 같은 규칙
  assert.equal(dateOf('2026-05-01T16:00:00.000Z'), '2026-05-02');
  for (const d of ['2026-05-02', '2026-01-01', '2026-12-31']) assert.equal(dateOf(isoForDate(d)), d);
  setSyncTimeZone('America/Los_Angeles');
  for (const d of ['2026-05-02', '2026-01-01']) assert.equal(dateOf(isoForDate(d)), d);
  setSyncTimeZone('Asia/Seoul');
});

test('5: 앱 지원일(UTC 시각)은 한국 날짜로 노션에 나가고 왕복이 안정적이다', async () => {
  const t = await setup([notionPage(1, { title: 'T', company: 'C', url: 'https://x.com/1', status: '서류제출', applied: '2026-05-02' })]);
  const p = await mkPosting(t.library, { title: 'T', companyName: 'C', url: 'https://x.com/1' });
  await t.run();
  const ap = await t.app(p.id);
  assert.equal(dateOf(ap.data.submittedAt), '2026-05-02');
  await t.library.update(ap.id, { submittedAt: '2026-05-04T16:00:00.000Z' }); // 한국 시각 5/5 01:00
  await t.run();
  assert.equal(t.client.pages.get(uid(1)).properties.지원일.date.start, '2026-05-05');
  assert.equal(zero((await t.run({ apply: false })).plan.summary), 0);
  await t.done();
});

// ---- 6
test('6: 회사가 양쪽 다 비어 있으면 공고명만으로 짝을 맞춘다(한쪽만 비면 맞추지 않음)', async () => {
  const t = await setup([notionPage(1, { title: '회사 없는 공고' }), notionPage(2, { title: '회사 있는 공고', company: 'X' })]);
  const a = await mkPosting(t.library, { title: '회사 없는 공고', companyName: '' });
  const b = await mkPosting(t.library, { title: '회사 있는 공고', companyName: '' });
  const r = await t.run({ apply: false });
  assert.deepEqual(r.plan.ops.pairs.map((p) => p.postingId), [a.id]);
  assert.equal(r.plan.summary.createInNotion.length, 1);
  void b;
  // 같은 키의 노션 행이 앱에 이미 있으면 중복으로 가져오지 않는다
  const t2 = await setup([notionPage(1, { title: '중복 공고' }), notionPage(2, { title: '중복 공고' })]);
  await mkPosting(t2.library, { title: '중복 공고', companyName: '' });
  const r2 = await t2.run({ apply: false });
  assert.equal(r2.plan.summary.createInApp.length, 0);
  await t.done(); await t2.done();
});

// ---- 7
test('7: 노션에 없는 상태 옵션이면 상태만 빼고 새 행을 만들고, 지원 기록 없는 공고는 관심으로 명시', async () => {
  const t = await setup([], { statusOptions: new Set(['관심']) });
  const a = await mkPosting(t.library, { title: '기록 없음', companyName: 'A' });
  const b = await mkPosting(t.library, { title: '면접 중', companyName: 'B' });
  const { createApplication, changeStage } = await import('../src/core/applications.js');
  const { record } = await createApplication(t.library, b.id);
  await changeStage(t.library, record.id, 'interview');
  await t.run();
  const created = t.client.calls.create;
  assert.equal(created.length, 2);
  const byTitle = Object.fromEntries(created.map((c) => [c.공고명.title[0].text.content, c]));
  assert.equal(byTitle['기록 없음'].지원상태.status.name, '관심');
  assert.ok(!('지원상태' in byTitle['면접 중']), '옵션이 없는 상태는 빼고 만든다');
  void a;
  await t.done();
});

// ---- 10
test('10: 가져온 공고의 연도는 마감일 → 지원일 → 노션 created_time 순', async () => {
  const mk = (n, o, created) => ({ ...notionPage(n, o), created_time: created });
  const t = await setup([
    mk(1, { title: 'd', company: 'a', deadline: '2027-02-01', applied: '2026-05-01' }, '2025-01-01T00:00:00.000Z'),
    mk(2, { title: 'p', company: 'b', applied: '2026-05-01' }, '2025-01-01T00:00:00.000Z'),
    mk(3, { title: 'c', company: 'c' }, '2025-03-01T00:00:00.000Z'),
  ]);
  await t.run();
  const year = async (title) => (await t.library.list('posting')).find((p) => p.data.title === title).data.year;
  assert.equal(await year('d'), 2027);
  assert.equal(await year('p'), 2026);
  assert.equal(await year('c'), 2025);
  await t.done();
});

// ---- 11
test('11: 실행 중 진행률(처리 n/전체)이 알려진다', async () => {
  const t = await setup([1, 2, 3].map((n) => notionPage(n, { title: `공고${n}`, company: `회사${n}`, status: '면접' })));
  await mkPosting(t.library, { title: '앱 공고', companyName: 'Z' });
  await t.run();
  const sync = t.events.filter((e) => e.phase === 'sync');
  assert.deepEqual(sync[0], { phase: 'sync', done: 0, total: 4 });
  assert.deepEqual(sync.at(-1), { phase: 'sync', done: 4, total: 4 });
  await t.done();
});

// ---- A
test('A: 노션 값이 비었다는 이유로 앱 값을 비우지 않고 충돌로 돌린다. 직접 고르면 비우되 메모는 백업', async () => {
  const t = await setup([notionPage(1, {
    title: 'T', company: 'C', url: 'https://x.com/1', status: '면접', deadline: '2026-06-01', applied: '2026-05-01', interview: '2026-05-20', memo: '소중한 메모',
  })]);
  const p = await mkPosting(t.library, { title: 'T', companyName: 'C', url: 'https://x.com/1' });
  await t.run();
  const a0 = await t.app(p.id);
  assert.equal(a0.body, '소중한 메모');
  const pg = t.client.pages.get(uid(1));
  pg.properties.메모 = { type: 'rich_text', rich_text: [] };
  pg.properties.면접일 = { type: 'date', date: null };
  pg.properties.마감일 = { type: 'date', date: null };
  pg.properties.공고링크 = { type: 'url', url: null };
  pg.properties.지원일 = { type: 'date', date: null };
  const r = await t.run();
  assert.equal(r.plan.summary.updateApp.length, 0);
  assert.deepEqual(r.plan.summary.conflicts.map((c) => c.field).sort(), ['applied', 'deadline', 'interview', 'memo', 'url']);
  assert.ok(r.plan.summary.conflicts.every((c) => c.emptied));
  const a1 = await t.app(p.id);
  assert.equal(a1.body, '소중한 메모');
  assert.equal(a1.data.interviews.length, 1);
  assert.equal((await t.library.get(p.id)).data.deadline, '2026-06-01');
  assert.equal((await t.library.get(p.id)).data.url, 'https://x.com/1');
  // 자동 동기화처럼 선택 없이 여러 번 돌려도 그대로
  await t.run(); await t.run();
  assert.equal((await t.app(p.id)).body, '소중한 메모');
  // 사용자가 "노션 값으로"를 고르면 비우고, 메모는 백업
  await t.run({ resolutions: { [`${p.id}:memo`]: 'notion', [`${p.id}:interview`]: 'notion' } });
  const a2 = await t.app(p.id);
  assert.equal(a2.body, '');
  assert.equal(a2.data.interviews.length, 0);
  const backup = (await fs.readFile(path.join(t.library.root, '.sync', 'notion-memo-backup.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(backup.at(-1).body, '소중한 메모');
  assert.equal(backup.at(-1).postingId, p.id);
  await t.done();
});

test('A: 메모 백업은 최근 200개만 유지', async () => {
  const t = await setup();
  const { backupMemo } = await import('../src/core/notionLinks.js');
  for (let i = 0; i < 205; i++) await backupMemo(t.library, { postingId: 'pst_20260101_00000001', appId: 'app_20260101_00000001', body: `m${i}`, at: 'x' });
  const lines = (await fs.readFile(path.join(t.library.root, '.sync', 'notion-memo-backup.jsonl'), 'utf8')).trim().split('\n');
  assert.equal(lines.length, 200);
  assert.equal(JSON.parse(lines.at(-1)).body, 'm204');
  await t.done();
});

// ---- C
test('C: 노션 페이지 주소는 공식 도메인만(*.notion.site 제외)', async () => {
  for (const ok of ['https://notion.so/a', 'https://www.notion.so/a', 'https://app.notion.com/p/a', 'https://notion.com/a', 'https://www.notion.com/a']) assert.equal(isNotionUrl(ok), true, ok);
  for (const bad of ['https://x.notion.site/a', 'https://evil.notion.so.example.com/a', 'http://www.notion.so/a', 'https://u:p@www.notion.so/a', 'javascript:alert(1)', 'https://notion.so.evil.com/']) assert.equal(isNotionUrl(bad), false, bad);
  const en = enabledFields(DEFAULT_MAPPING, SCHEMA_TYPES);
  const pg = notionPage(1, { title: 't' }); pg.url = 'https://x.notion.site/a';
  assert.equal(parseNotionPage(pg, DEFAULT_MAPPING, en).url, '');
  assert.deepEqual(notionLinkUrls({ links: { a: { url: 'https://x.notion.site/a' }, b: { url: 'https://www.notion.so/b' } } }), { b: 'https://www.notion.so/b' });
});

// ---- 9
test('planDigest: 같은 계획은 같고, 항목이 달라지면 다르며, 충돌을 풀어도 같다', async () => {
  const t = await setup([notionPage(1, { title: '노션 제목', company: 'C', url: 'https://x.com/1' })]);
  const p = await mkPosting(t.library, { title: '앱 제목', companyName: 'C', url: 'https://x.com/1' });
  const a = await t.run({ apply: false });
  const b = await t.run({ apply: false });
  assert.equal(planDigest(a.plan.summary), planDigest(b.plan.summary));
  const resolved = await t.run({ apply: false, resolutions: { [`${p.id}:title`]: 'notion' } });
  assert.equal(planDigest(resolved.plan.summary), planDigest(a.plan.summary));
  await mkPosting(t.library, { title: '새 공고', companyName: 'Q' });
  const c = await t.run({ apply: false });
  assert.notEqual(planDigest(c.plan.summary), planDigest(a.plan.summary));
  void appFieldValues;
  await t.done();
});

// ---------------------------------------------------------------- 클라이언트 (D)

async function mockServer(handler) {
  const server = http.createServer((req, res) => { handler(req, res); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}

test('D: content-length 가 상한을 넘으면 본문을 읽기 전에, 길이 없는 스트림은 상한에 닿으면 끊는다', async () => {
  const mk = (base) => createNotionClient({ getToken: () => FAKE_TOKEN, testBaseUrl: base, minIntervalMs: 0 });
  const big = await mockServer((_req, res) => { res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': 30_000_000 }); res.write('{"a":'); });
  await assert.rejects(() => mk(big.base).retrieveDatabase(uid(1)), (e) => e.code === 'TOO_LARGE');
  await big.close();
  let sent = 0;
  const stream = await mockServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    const chunk = Buffer.alloc(1024 * 1024, 0x61);
    const pump = () => { while (sent < 40) { sent++; if (!res.write(chunk)) { res.once('drain', pump); return; } } res.end(); };
    pump();
  });
  await assert.rejects(() => mk(stream.base).retrieveDatabase(uid(1)), (e) => e.code === 'TOO_LARGE');
  assert.ok(sent < 40, `상한에서 끊지 못함 ${sent}`);
  await stream.close();
});

test('토큰 보관: 연결한 DB 묶기와 clear 가 임시 파일까지 지운다', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cd-tok-'));
  const safe = { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(s), decryptString: (b) => Buffer.from(b).toString() };
  const store = createTokenStore({ safeStorage: safe, dir });
  await store.set(FAKE_TOKEN);
  await store.bind(uid(60));
  assert.equal(await store.bound(), uid(60));
  await fs.mkdir(path.join(dir, '.tmp'), { recursive: true });
  await fs.writeFile(path.join(dir, '.tmp', '1-2-abcd.tmp'), FAKE_TOKEN);
  await store.clear();
  assert.equal(await store.bound(), null);
  assert.deepEqual(await fs.readdir(path.join(dir, '.tmp')), []);
  await fs.rm(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------- 서비스 (B, E, 8, 9)

async function svcSetup({ dsResponseId } = {}) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'cd-nsvc2-'));
  const library = new Library(path.join(base, 'Library'));
  await library.init();
  const state = { library, libraryPath: library.root, config: structuredClone(DEFAULT_CONFIG), configPath: path.join(base, 'config.json'), librarySource: 'argv', env: { APPDATA: base, HOME: base, USERPROFILE: base } };
  const dbId = uid(50); const dsId = uid(60);
  const rows = [];
  const flags = { queryFails: false, creates: 0 };
  const jsonOut = (res, status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  const server = await mockServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (req.url === `/v1/databases/${dbId}`) jsonOut(res, 200, { id: dbId, title: [{ plain_text: 'DB' }], data_sources: [{ id: dsResponseId ?? dsId, name: 'x' }] });
      else if (req.url === `/v1/data_sources/${dsId}`) jsonOut(res, 200, { id: dsId, properties: { 공고명: { type: 'title' }, 회사: { type: 'rich_text' }, 지원상태: { type: 'status', status: { options: STATUS_LABELS.map((name) => ({ name })) } } } });
      else if (req.url === `/v1/data_sources/${dsId}/query`) { if (flags.queryFails) jsonOut(res, 500, { code: 'internal_server_error', message: 'x' }); else jsonOut(res, 200, { results: rows, has_more: false }); }
      else if (req.url === '/v1/pages' && req.method === 'POST') {
        flags.creates++;
        const props = JSON.parse(body).properties;
        const id = uid(2000 + flags.creates);
        const page = { id, url: `https://www.notion.so/${id.replace(/-/g, '')}`, properties: { 공고명: { type: 'title', title: props.공고명.title.map((t) => ({ plain_text: t.text.content })) }, 회사: { type: 'rich_text', rich_text: [] }, 지원상태: { type: 'status', status: props.지원상태?.status ?? null } } };
        rows.push(page);
        jsonOut(res, 200, page);
      } else jsonOut(res, 404, { code: 'object_not_found', message: 'nf' });
    });
  });
  const progress = [];
  const safe = { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(s), decryptString: (b) => Buffer.from(b).toString() };
  const notion = createNotionService({
    getState: () => state, safeStorage: safe, userDataDir: path.join(base, 'userData'),
    makeClient: (getToken) => createNotionClient({ getToken, testBaseUrl: server.base, minIntervalMs: 0 }),
    onProgress: (p) => progress.push(p),
  });
  return { base, library, state, notion, server, dbId, dsId, rows, flags, progress, done: async () => { notion.stopAuto(); await server.close(); await fs.rm(base, { recursive: true, force: true }); } };
}

test('E: 노션이 돌려준 데이터 소스 ID 가 UUID 가 아니면 저장하지 않는다', async () => {
  const t = await svcSetup({ dsResponseId: '../../etc/passwd' });
  await t.notion.setToken(FAKE_TOKEN);
  await assert.rejects(() => t.notion.connect(t.dbId), /데이터 소스 ID/);
  assert.equal(t.state.config.notion.dataSourceId, '');
  await t.done();
});

test('B: 설정의 DB 가 연결 확인 때와 다르면 수동 동작은 오류, 자동 동기화는 멈춘다', async () => {
  const t = await svcSetup();
  await t.notion.setToken(FAKE_TOKEN);
  await t.notion.connect(t.dbId);
  await t.notion.runPreview(); // 정상
  // config.json 의 DB 를 몰래 바꾼 상황
  t.state.config.notion.dataSourceId = uid(77);
  await assert.rejects(() => t.notion.runPreview(), (e) => e.code === 'RECONNECT');
  await assert.rejects(() => t.notion.runSync({}), (e) => e.code === 'RECONNECT' || e.code === 'NEED_PREVIEW');
  t.state.config.notion.autoSync = true;
  await saveNotionState(t.library, { ...(await loadNotionState(t.library, uid(77))), lastSync: { at: 'x', ok: true, counts: {} } });
  const before = t.flags.creates;
  await t.notion.autoTick();
  assert.equal(t.state.config.notion.autoSync, false);
  assert.equal(t.flags.creates, before);
  await t.done();
});

test('9: 미리보기 이후 계획이 바뀌면 동기화를 거부하고, 다시 미리보기하면 실행된다', async () => {
  const t = await svcSetup();
  await t.notion.setToken(FAKE_TOKEN);
  await t.notion.connect(t.dbId);
  await mkPosting(t.library, { title: '첫 공고', companyName: 'A' });
  const pv = await t.notion.runPreview();
  assert.equal(pv.counts.createInNotion, 1);
  await mkPosting(t.library, { title: '미리보기 뒤에 추가', companyName: 'B' });
  await assert.rejects(() => t.notion.runSync({}), (e) => e.code === 'PLAN_CHANGED' && /다시 미리보기/.test(e.message));
  assert.equal(t.flags.creates, 0);
  await assert.rejects(() => t.notion.runSync({}), (e) => e.code === 'NEED_PREVIEW');
  const pv2 = await t.notion.runPreview();
  assert.equal(pv2.counts.createInNotion, 2);
  const res = await t.notion.runSync({});
  assert.equal(res.createdInNotion, 2);
  assert.equal(t.flags.creates, 2);
  assert.ok(t.progress.some((p) => p.phase === 'read'));
  assert.ok(t.progress.some((p) => p.phase === 'sync' && p.done === p.total));
  await t.done();
});

test('8: 자동 동기화가 실패하면 연결 기록을 보존한 채 실패만 기록하고, 작업 중이면 조용히 넘어간다', async () => {
  const t = await svcSetup();
  await t.notion.setToken(FAKE_TOKEN);
  await t.notion.connect(t.dbId);
  await mkPosting(t.library, { title: '공고', companyName: 'A' });
  await t.notion.runPreview();
  await t.notion.runSync({});
  await t.notion.saveSettings({ autoSync: true });
  t.notion.stopAuto();
  const linksBefore = Object.keys((await loadNotionState(t.library, t.dsId)).links);
  assert.equal(linksBefore.length, 1);
  t.flags.queryFails = true;
  await t.notion.autoTick();
  const st = await loadNotionState(t.library, t.dsId);
  assert.equal(st.lastSync.ok, false);
  assert.equal(st.lastSync.auto, true);
  assert.deepEqual(Object.keys(st.links), linksBefore);
  // 수동 작업(미리보기)이 진행 중이면 자동은 아무것도 하지 않는다
  t.flags.queryFails = false;
  const slowPreview = t.notion.runPreview();
  await t.notion.autoTick();
  await slowPreview;
  assert.equal(t.flags.creates, 1);
  await t.done();
});
