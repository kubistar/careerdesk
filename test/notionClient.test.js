// 노션 클라이언트(127.0.0.1 임시 모의 서버), 토큰 보관, 서비스·IPC 의 토큰 비노출. 실제 api.notion.com 은 부르지 않는다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createNotionClient, NotionError, redactSecrets, NOTION_VERSION } from '../src/main/notion/client.js';
import { createTokenStore, TokenStoreError } from '../src/main/notion/tokenStore.js';
import { createNotionService } from '../src/main/notion/service.js';
import { registerIpc } from '../src/main/ipc.js';
import { createCollector } from '../src/main/collect.js';
import { Library } from '../src/core/store.js';
import { DEFAULT_CONFIG, mergeConfig } from '../src/main/config.js';
import { uid } from './notionHelpers.js';

const FAKE_TOKEN = 'ntn_FAKETOKENFORTESTSONLY0123456789abcdef';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function mockServer(handler) {
  const seen = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    const rec = { method: req.method, url: req.url, headers: req.headers, body: body ? JSON.parse(body) : null };
    seen.push(rec);
    await handler(rec, res, seen);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, seen, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}
const json = (res, status, obj, headers = {}) => { res.writeHead(status, { 'Content-Type': 'application/json', ...headers }); res.end(JSON.stringify(obj)); };
const mk = (base, over = {}) => createNotionClient({ getToken: () => FAKE_TOKEN, testBaseUrl: base, minIntervalMs: 0, ...over });

test('클라이언트: 페이지네이션(100개씩, 커서 이어받기)과 헤더', async () => {
  const srv = await mockServer((req, res) => {
    const cursor = req.body.start_cursor;
    if (!cursor) json(res, 200, { results: [{ id: 'a' }, { id: 'b' }], has_more: true, next_cursor: 'c1' });
    else if (cursor === 'c1') json(res, 200, { results: [{ id: 'c' }], has_more: true, next_cursor: 'c2' });
    else json(res, 200, { results: [{ id: 'd' }], has_more: false, next_cursor: null });
  });
  const rows = await mk(srv.base).queryAll(uid(1));
  assert.deepEqual(rows.map((r) => r.id), ['a', 'b', 'c', 'd']);
  assert.equal(srv.seen.length, 3);
  assert.equal(srv.seen[0].method, 'POST');
  assert.equal(srv.seen[0].url, `/v1/data_sources/${uid(1)}/query`);
  assert.equal(srv.seen[0].body.page_size, 100);
  assert.equal(srv.seen[0].headers['notion-version'], NOTION_VERSION);
  assert.equal(srv.seen[0].headers.authorization, `Bearer ${FAKE_TOKEN}`);
  assert.equal(srv.seen[2].body.start_cursor, 'c2');
  await srv.close();
});

test('클라이언트: 429 는 Retry-After 만큼 기다렸다가 다시 시도', async () => {
  let n = 0;
  const srv = await mockServer((_req, res) => {
    if (++n <= 2) json(res, 429, { code: 'rate_limited', message: 'slow' }, { 'Retry-After': '3' });
    else json(res, 200, { results: [], has_more: false });
  });
  const waits = [];
  const c = mk(srv.base, { sleep: async (ms) => { waits.push(ms); } });
  await c.queryAll(uid(1));
  assert.equal(n, 3);
  assert.deepEqual(waits.filter((w) => w >= 1000), [3000, 3000]);
  await srv.close();
});

test('클라이언트: 429 가 계속되면 포기하고, 쓰기 요청은 5xx 에서 다시 보내지 않는다', async () => {
  let n = 0;
  const srv = await mockServer((_req, res) => { n++; json(res, 429, { code: 'rate_limited' }, { 'Retry-After': '1' }); });
  await assert.rejects(() => mk(srv.base, { sleep: async () => {}, maxRetries: 2 }).queryAll(uid(1)), (e) => e.code === 'RATE_LIMITED');
  assert.equal(n, 3);
  await srv.close();
  let posts = 0;
  const srv2 = await mockServer((_req, res) => { posts++; json(res, 502, { code: 'bad_gateway', message: 'x' }); });
  await assert.rejects(() => mk(srv2.base, { sleep: async () => {} }).createPage(uid(1), {}), NotionError);
  assert.equal(posts, 1);
  await srv2.close();
});

test('클라이언트: 리다이렉트는 따라가지 않고 거부한다(다른 서버로 토큰이 새지 않음)', async () => {
  const other = await mockServer((_req, res) => json(res, 200, { results: [], has_more: false }));
  const srv = await mockServer((_req, res) => { res.writeHead(307, { Location: `${other.base}/stolen` }); res.end(); });
  await assert.rejects(() => mk(srv.base).queryAll(uid(1)), (e) => e.code === 'REDIRECT');
  assert.equal(other.seen.length, 0);
  await srv.close(); await other.close();
});

test('클라이언트: 간격 제한(평균 초당 3회 이하), 시간 초과', async () => {
  const srv = await mockServer((_req, res) => json(res, 200, { object: 'database' }));
  const c = mk(srv.base, { minIntervalMs: 120 });
  const t0 = Date.now();
  await Promise.all([c.retrieveDatabase(uid(1)), c.retrieveDatabase(uid(1)), c.retrieveDatabase(uid(1))]);
  assert.ok(Date.now() - t0 >= 220, `간격이 지켜지지 않음 ${Date.now() - t0}ms`);
  await srv.close();
  const slow = await mockServer(() => { /* 응답 안 함 */ });
  await assert.rejects(() => mk(slow.base, { timeoutMs: 100 }).retrieveDatabase(uid(1)), (e) => e.code === 'TIMEOUT');
  await slow.close();
});

test('클라이언트: 오류 메시지에 토큰이 나오지 않는다', async () => {
  const srv = await mockServer((_req, res) => json(res, 400, { code: 'validation_error', message: `bad token ${FAKE_TOKEN} here` }));
  await assert.rejects(() => mk(srv.base).createPage(uid(1), {}), (e) => !e.message.includes(FAKE_TOKEN) && !e.message.includes('ntn_FAKE') && e.status === 400);
  const unauthorized = await mockServer((_req, res) => json(res, 401, { code: 'unauthorized', message: `invalid ${FAKE_TOKEN}` }));
  await assert.rejects(() => mk(unauthorized.base).retrieveDatabase(uid(1)), (e) => !e.message.includes(FAKE_TOKEN) && /토큰/.test(e.message));
  assert.ok(!redactSecrets(`x ${FAKE_TOKEN} y secret_abcDEF123`, FAKE_TOKEN).match(/ntn_|secret_/));
  await srv.close(); await unauthorized.close();
});

test('클라이언트: 호스트 고정. 테스트용 baseUrl 은 로컬 http 주소만 받고, 앱 코드는 쓰지 않는다', async () => {
  const calls = [];
  const fetchImpl = async (url) => { calls.push(String(url)); return new Response(JSON.stringify({ results: [], has_more: false }), { status: 200 }); };
  for (const bad of ['https://evil.example.com', 'http://evil.example.com', 'http://127.0.0.1.evil.com', 'file:///x']) {
    await createNotionClient({ getToken: () => FAKE_TOKEN, testBaseUrl: bad, fetchImpl, minIntervalMs: 0 }).queryAll(uid(1));
  }
  await createNotionClient({ getToken: () => FAKE_TOKEN, fetchImpl, minIntervalMs: 0 }).queryAll(uid(1));
  assert.ok(calls.every((u) => u.startsWith('https://api.notion.com/v1/')), calls.join('\n'));
  // 앱 실행 경로(src)에서 testBaseUrl 을 넘기는 곳이 없다
  for (const f of ['src/main/main.js', 'src/main/notion/service.js', 'src/main/ipcNotion.js']) {
    assert.ok(!(await fs.readFile(path.join(root, f), 'utf8')).includes('testBaseUrl'), f);
  }
  // 보관(archive)·삭제 호출이 클라이언트에 없다
  const c = createNotionClient({ getToken: () => FAKE_TOKEN, fetchImpl });
  assert.deepEqual(Object.keys(c).sort(), ['createPage', 'listChildren', 'queryAll', 'retrieveDataSource', 'retrieveDatabase', 'retrievePage', 'updatePage']);
  const src = await fs.readFile(path.join(root, 'src/main/notion/client.js'), 'utf8');
  assert.ok(!/archived|in_trash|DELETE/.test(src));
});

test('클라이언트: 잘못된 ID 는 요청 전에 거부', async () => {
  const c = createNotionClient({ getToken: () => FAKE_TOKEN, fetchImpl: async () => { throw new Error('호출되면 안 됨'); }, minIntervalMs: 0 });
  await assert.rejects(() => c.retrieveDatabase('../../users/me'), (e) => e.code === 'BAD_ID');
  await assert.rejects(() => c.updatePage('x', {}), (e) => e.code === 'BAD_ID');
});

// ---------------------------------------------------------------- 토큰 보관

const fakeSafe = (over = {}) => ({
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(`ENC:${[...s].reverse().join('')}`),
  decryptString: (b) => [...Buffer.from(b).toString().slice(4)].reverse().join(''),
  ...over,
});

test('토큰 보관: 암호화해서 지정 폴더에만 저장, 평문이 파일에 없음', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cd-tok-'));
  const store = createTokenStore({ safeStorage: fakeSafe(), dir });
  assert.deepEqual(await store.status(), { available: true, reason: null, connected: false });
  await store.set(`  ${FAKE_TOKEN}  `);
  const raw = await fs.readFile(store.file, 'utf8');
  assert.ok(!raw.includes(FAKE_TOKEN));
  assert.equal(await store.get(), FAKE_TOKEN);
  assert.equal((await store.status()).connected, true);
  await store.clear();
  assert.equal(await store.get(), null);
  assert.equal((await store.status()).connected, false);
  await fs.rm(dir, { recursive: true, force: true });
});

test('토큰 보관: safeStorage 를 못 쓰면 저장을 거부하고 이유를 알려 준다', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cd-tok-'));
  for (const safe of [null, {}, fakeSafe({ isEncryptionAvailable: () => false }), fakeSafe({ getSelectedStorageBackend: () => 'basic_text' })]) {
    const store = createTokenStore({ safeStorage: safe, dir });
    await assert.rejects(() => store.set(FAKE_TOKEN), (e) => e instanceof TokenStoreError && e.code === 'TOKEN_UNAVAILABLE' && !e.message.includes(FAKE_TOKEN));
    assert.equal((await store.status()).available, false);
    await assert.rejects(() => fs.access(store.file));
  }
  const store = createTokenStore({ safeStorage: fakeSafe(), dir });
  for (const bad of ['', '짧음', 'a b c d e f g h i j k l m n o p q r s', 'x'.repeat(500)]) {
    await assert.rejects(() => store.set(bad), (e) => e.code === 'TOKEN_EMPTY' || e.code === 'TOKEN_SHAPE');
  }
  await fs.rm(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------- 서비스·IPC

async function appSetup() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'cd-nsvc-'));
  const library = new Library(path.join(base, 'Library'));
  await library.init();
  const state = {
    library, libraryPath: library.root, config: structuredClone(DEFAULT_CONFIG), configPath: path.join(base, 'config.json'),
    librarySource: 'argv', env: { APPDATA: path.join(base, 'appdata'), HOME: path.join(base, 'home'), USERPROFILE: path.join(base, 'home') },
  };
  const userData = path.join(base, 'userData');
  const dbId = uid(50); const dsId = uid(60);
  const server = await mockServer((req, res) => {
    if (req.url === `/v1/databases/${dbId}`) json(res, 200, { object: 'database', id: dbId, title: [{ plain_text: '공고 DB' }], data_sources: [{ id: dsId, name: 'x' }] });
    else if (req.url === `/v1/data_sources/${dsId}`) json(res, 200, { object: 'data_source', id: dsId, properties: { 공고명: { type: 'title' }, 회사: { type: 'rich_text' }, 지원상태: { type: 'status', status: { options: [{ name: '관심' }, { name: '면접' }] } } } });
    else if (req.url === `/v1/data_sources/${dsId}/query`) json(res, 200, { results: [{ id: uid(1), properties: {} }], has_more: false });
    else json(res, 404, { code: 'object_not_found', message: 'nf' });
  });
  const notion = createNotionService({
    getState: () => state, safeStorage: fakeSafe(), userDataDir: userData,
    makeClient: (getToken) => createNotionClient({ getToken, testBaseUrl: server.base, minIntervalMs: 0 }),
  });
  const handlers = new Map();
  registerIpc({
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) }, shell: {}, getState: () => state, isAppUrl: (u) => u === 'app://careerdesk/index.html',
    collector: createCollector({ getState: () => state, fetcher: { fetchText: async () => { throw new Error('no'); } } }), notion,
  });
  const call = (ch, ...a) => handlers.get(ch)({ senderFrame: { url: 'app://careerdesk/index.html' } }, ...a);
  return { base, state, notion, handlers, call, server, dbId, dsId, userData, done: async () => { await server.close(); await fs.rm(base, { recursive: true, force: true }); } };
}

test('IPC: 앱 밖 프레임은 모든 notion 채널에서 거부', async () => {
  const t = await appSetup();
  const chans = [...t.handlers.keys()].filter((c) => c.startsWith('notion:'));
  assert.ok(chans.length >= 9);
  for (const ch of chans) {
    const r = await t.handlers.get(ch)({ senderFrame: { url: 'https://evil.com/' } }, {});
    assert.equal(r.error?.code, 'FORBIDDEN', ch);
  }
  assert.equal(t.server.seen.length, 0);
  await t.done();
});

test('토큰 흐름: 저장 → 연결 확인 → 설정 저장, 어디에도 토큰이 돌아오거나 config/라이브러리에 남지 않는다', async () => {
  const t = await appSetup();
  const set = await t.call('notion:setToken', FAKE_TOKEN);
  assert.equal(set.ok, true);
  assert.equal(set.value.tokenSaved, true);
  assert.ok(!JSON.stringify(set).includes(FAKE_TOKEN));
  const conn = await t.call('notion:connect', `https://www.notion.so/ws/공고-${t.dbId.replace(/-/g, '')}?v=${uid(7).replace(/-/g, '')}`);
  assert.equal(conn.ok, true, JSON.stringify(conn));
  assert.equal(conn.value.databaseTitle, '공고 DB');
  assert.equal(conn.value.rowCount, 1);
  assert.equal(conn.value.mapping.find((m) => m.field === 'title').ok, true);
  assert.equal(conn.value.mapping.find((m) => m.field === 'memo').ok, false);
  assert.match(conn.value.warnings.join(), /코테\/과제/);
  assert.equal(t.server.seen[0].headers.authorization, `Bearer ${FAKE_TOKEN}`);
  assert.equal(t.state.config.notion.dataSourceId, t.dsId);
  const st = await t.call('notion:status');
  assert.equal(st.value.databaseConnected, true);
  assert.ok(!JSON.stringify(st).includes(FAKE_TOKEN));
  assert.ok(!JSON.stringify((await t.call('settings:get')).value).includes(FAKE_TOKEN));

  // 토큰 파일은 userData 에만, 라이브러리·설정 폴더 어디에도 토큰 문자열이 없다
  const grep = async (dir) => {
    for (const e of await fs.readdir(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) await grep(p);
      else if (p.startsWith(t.userData)) assert.ok(!(await fs.readFile(p, 'utf8')).includes(FAKE_TOKEN), `암호화 안 됨 ${p}`);
      else assert.ok(!(await fs.readFile(p, 'utf8')).includes(FAKE_TOKEN), `토큰이 새어 나감 ${p}`);
    }
  };
  await grep(t.base);
  await fs.access(path.join(t.userData, 'notion-token.json'));

  // settings:set 으로는 노션 설정을 바꿀 수 없다
  await t.call('settings:set', { notion: { dataSourceId: uid(77), autoSync: true } });
  assert.equal(t.state.config.notion.dataSourceId, t.dsId);
  assert.equal(t.state.config.notion.autoSync, false);

  const saved = await t.call('notion:saveSettings', { scope: 'active', pushNew: false, mapping: { memo: '비고' }, evil: 1 });
  assert.equal(saved.ok, true);
  assert.equal(t.state.config.notion.scope, 'active');
  assert.equal(t.state.config.notion.mapping.memo, '비고');
  assert.equal(t.state.config.notion.mapping.title, '공고명');

  const cleared = await t.call('notion:clearToken');
  assert.equal(cleared.value.tokenSaved, false);
  await assert.rejects(() => fs.access(path.join(t.userData, 'notion-token.json')));
  const p = await t.call('notion:preview');
  assert.equal(p.ok, false);
  assert.ok(!JSON.stringify(p).includes(FAKE_TOKEN));
  await t.done();
});

test('IPC: 잘못된 토큰·주소 인자와 safeStorage 불가 상황의 오류에 토큰이 없다', async () => {
  const t = await appSetup();
  assert.equal((await t.call('notion:setToken', 5)).ok, false);
  assert.equal((await t.call('notion:setToken', 'x')).ok, false);
  assert.equal((await t.call('notion:connect', 'https://evil.example.com/abc')).ok, false);
  assert.equal((await t.call('notion:connect', 5)).ok, false);
  assert.equal((await t.call('notion:saveSettings', 'x')).ok, false);
  assert.equal((await t.call('notion:sync', 'x')).ok, false);
  const noSafe = await t.call('notion:connect', t.dbId); // 토큰 없음
  assert.equal(noSafe.ok, false);
  assert.equal(t.server.seen.length, 0);
  await t.done();
});

test('동기화는 미리보기 뒤에만 실행된다', async () => {
  const t = await appSetup();
  await t.call('notion:setToken', FAKE_TOKEN);
  await t.call('notion:connect', t.dbId);
  const early = await t.call('notion:sync', { resolutions: {} });
  assert.equal(early.ok, false);
  assert.equal(early.error.code, 'NEED_PREVIEW');
  const bad = await t.call('notion:sync', { resolutions: { x: 'both' } });
  assert.equal(bad.ok, false);
  await t.done();
});

test('config: 노션 설정 병합은 값을 검증한다', () => {
  const m = mergeConfig(DEFAULT_CONFIG, { notion: { scope: 'weird', dataSourceId: 'not-a-uuid', autoSync: 'yes', mapping: { title: 5, memo: ' 비고 ' }, pushNew: false } });
  assert.equal(m.notion.scope, 'exclude_closed');
  assert.equal(m.notion.dataSourceId, '');
  assert.equal(m.notion.autoSync, false);
  assert.equal(m.notion.mapping.title, '공고명');
  assert.equal(m.notion.mapping.memo, '비고');
  assert.equal(m.notion.pushNew, false);
});

test('MCP 와 렌더러에는 노션 호출·토큰이 없다', async () => {
  const walk = async (d) => (await fs.readdir(d, { withFileTypes: true })).flatMap((e) => (e.isDirectory() ? [] : [path.join(d, e.name)]));
  for (const f of await walk(path.join(root, 'src', 'mcp'))) {
    assert.ok(!/notion/i.test(await fs.readFile(f, 'utf8')), f);
  }
  for (const f of await walk(path.join(root, 'src', 'renderer', 'views'))) {
    const s = await fs.readFile(f, 'utf8');
    assert.ok(!/api\.notion\.com|safeStorage/.test(s), f);
  }
});

test('토큰 보관: Electron 의 비동기 safeStorage API 를 우선 쓴다', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cd-tok-'));
  const used = [];
  const safe = {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async (s) => { used.push('enc'); return Buffer.from(`A:${s.split('').reverse().join('')}`); },
    decryptStringAsync: async (b) => { used.push('dec'); return { shouldReEncrypt: false, result: Buffer.from(b).toString().slice(2).split('').reverse().join('') }; },
    isEncryptionAvailable: () => { throw new Error('지원 중단된 동기 API 를 부르면 안 됨'); },
  };
  const store = createTokenStore({ safeStorage: safe, dir });
  await store.set(FAKE_TOKEN);
  assert.equal(await store.get(), FAKE_TOKEN);
  assert.deepEqual(used, ['enc', 'dec']);
  await fs.rm(dir, { recursive: true, force: true });
});
