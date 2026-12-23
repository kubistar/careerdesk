// 노션 연결: 대시보드 페이지 주소를 넣어도 그 안의 공고 DB 를 찾는다. 127.0.0.1 모의 서버만 쓴다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Library } from '../src/core/store.js';
import { STATUS_LABELS } from '../src/core/notionSync.js';
import { createNotionClient } from '../src/main/notion/client.js';
import { createNotionService } from '../src/main/notion/service.js';
import { DEFAULT_CONFIG } from '../src/main/config.js';
import { uid } from './notionHelpers.js';

const FAKE_TOKEN = 'ntn_FAKETOKENFORTESTSONLY0123456789abcdef';
const hex = (id) => id.replace(/-/g, '');

const JOB_PROPS = {
  공고명: { type: 'title' }, 회사: { type: 'rich_text' }, 공고링크: { type: 'url' }, 마감일: { type: 'date' }, 지원일: { type: 'date' },
  면접일: { type: 'date' }, 메모: { type: 'rich_text' }, 지원상태: { type: 'status', status: { options: STATUS_LABELS.map((name) => ({ name })) } },
};
const ESSAY_PROPS = { 제목: { type: 'title' }, 버전: { type: 'select' }, 메모: { type: 'rich_text' } };
const QUESTION_PROPS = { 공고명: { type: 'title' }, 답변: { type: 'rich_text' } }; // 제목 이름만 같고 나머지는 다른 DB

/**
 * world: { pages: {id: true}, children: {blockId: [blocks]}, databases: {id: {title, ds: [dsId]}}, sources: {dsId: props} }
 * 없는 것은 404.
 */
async function setup(world) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'cd-npage-'));
  const library = new Library(path.join(base, 'Library'));
  await library.init();
  const state = { library, libraryPath: library.root, config: structuredClone(DEFAULT_CONFIG), configPath: path.join(base, 'config.json'), librarySource: 'argv', env: { APPDATA: base, HOME: base, USERPROFILE: base } };
  const seen = [];
  const json = (res, status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  const server = http.createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    req.resume();
    req.on('end', () => {
      const u = new URL(req.url, 'http://x');
      let m;
      if ((m = u.pathname.match(/^\/v1\/databases\/([0-9a-f-]+)$/)) && world.databases[m[1]]) {
        const d = world.databases[m[1]];
        return json(res, 200, { id: m[1], title: [{ plain_text: d.title }], data_sources: d.ds.map((id) => ({ id, name: d.title })) });
      }
      if ((m = u.pathname.match(/^\/v1\/data_sources\/([0-9a-f-]+)$/)) && world.sources[m[1]]) return json(res, 200, { id: m[1], title: [], properties: world.sources[m[1]] });
      if ((m = u.pathname.match(/^\/v1\/data_sources\/([0-9a-f-]+)\/query$/)) && world.sources[m[1]]) return json(res, 200, { results: [], has_more: false });
      if ((m = u.pathname.match(/^\/v1\/pages\/([0-9a-f-]+)$/)) && world.pages[m[1]]) return json(res, 200, { id: m[1], object: 'page' });
      if ((m = u.pathname.match(/^\/v1\/blocks\/([0-9a-f-]+)\/children$/)) && world.children[m[1]]) return json(res, 200, { results: world.children[m[1]], has_more: false });
      if (u.pathname.startsWith('/v1/databases/') && world.pages[u.pathname.split('/')[3]]) return json(res, 400, { code: 'validation_error', message: 'is a page, not a database' });
      return json(res, 404, { code: 'object_not_found', message: 'nf' });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const testBase = `http://127.0.0.1:${server.address().port}`;
  const safe = { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(s), decryptString: (b) => Buffer.from(b).toString() };
  const notion = createNotionService({
    getState: () => state, safeStorage: safe, userDataDir: path.join(base, 'userData'),
    makeClient: (getToken) => createNotionClient({ getToken, testBaseUrl: testBase, minIntervalMs: 0 }),
  });
  await notion.setToken(FAKE_TOKEN);
  return {
    state, notion, seen,
    done: async () => { notion.stopAuto(); await new Promise((r) => { server.closeAllConnections?.(); server.close(r); }); await fs.rm(base, { recursive: true, force: true }); },
  };
}

const PAGE = uid(1); const COLS = uid(2); const COL = uid(3);
const JOB_DB = uid(10); const ESSAY_DB = uid(11); const Q_DB = uid(12); const LINKED = uid(13);
const JOB_DS = uid(20); const ESSAY_DS = uid(21); const Q_DS = uid(22);

function dashboard() {
  return {
    pages: { [PAGE]: true },
    children: {
      [PAGE]: [
        { id: COLS, type: 'column_list', has_children: true },
        { id: LINKED, type: 'child_database', has_children: false }, // 연결된 보기: API 로는 못 읽음(404)
        { id: ESSAY_DB, type: 'child_database', has_children: false },
        { id: Q_DB, type: 'child_database', has_children: false },
        { id: uid(30), type: 'child_page', has_children: true }, // 하위 페이지는 들어가지 않는다
      ],
      [COLS]: [{ id: COL, type: 'column', has_children: true }],
      [COL]: [{ id: JOB_DB, type: 'child_database', has_children: false }],
      [uid(30)]: [{ id: uid(31), type: 'child_database', has_children: false }],
    },
    databases: {
      [JOB_DB]: { title: '📋 공고 DB', ds: [JOB_DS] },
      [ESSAY_DB]: { title: '✍️ 자소서 DB', ds: [ESSAY_DS] },
      [Q_DB]: { title: '🗣 면접 질문 DB', ds: [Q_DS] },
    },
    sources: { [JOB_DS]: JOB_PROPS, [ESSAY_DS]: ESSAY_PROPS, [Q_DS]: QUESTION_PROPS },
  };
}

test('대시보드 페이지 주소를 넣으면 열 속에 있는 공고 DB 를 찾아 연결한다', async () => {
  const t = await setup(dashboard());
  const r = await t.notion.connect(`https://app.notion.com/p/DevOps-${hex(PAGE)}?pvs=12`);
  assert.equal(t.state.config.notion.dataSourceId, JOB_DS);
  assert.equal(r.databaseTitle, '📋 공고 DB');
  assert.ok(r.warnings.some((w) => /페이지 주소를 받아/.test(w)), r.warnings.join('\n'));
  assert.ok(!t.seen.some((s) => s.includes(`/blocks/${uid(30)}/`)), '하위 페이지 안은 읽지 않는다');
  assert.ok(t.seen.every((s) => s.startsWith('GET ') || s.includes('/query')), '연결 확인은 읽기만 한다');
  await t.done();
});

test('공고 DB 주소를 바로 넣으면 페이지 탐색 없이 연결한다', async () => {
  const t = await setup(dashboard());
  await t.notion.connect(`https://app.notion.com/p/${hex(JOB_DB)}`);
  assert.equal(t.state.config.notion.dataSourceId, JOB_DS);
  assert.ok(!t.seen.some((s) => s.includes('/blocks/')));
  await t.done();
});

test('통합이 연결되지 않은 주소(페이지도 DB 도 404)는 연결 방법을 알려 준다', async () => {
  const t = await setup(dashboard());
  await assert.rejects(() => t.notion.connect(`https://app.notion.com/p/${hex(uid(99))}`),
    (e) => e.code === 'NOT_FOUND' && /연결에 이 통합을 추가/.test(e.message));
  assert.equal(t.state.config.notion.dataSourceId, '');
  await t.done();
});

test('페이지 안에 공고 DB 로 보이는 것이 없으면 DB 이름을 보여 주고 연결하지 않는다', async () => {
  const w = dashboard();
  w.children[COL] = [];
  const t = await setup(w);
  await assert.rejects(() => t.notion.connect(hex(PAGE)), (e) => e.code === 'NO_DATABASE' && /자소서 DB/.test(e.message) && /면접 질문 DB/.test(e.message));
  assert.equal(t.state.config.notion.dataSourceId, '');
  await t.done();
});

test('DB 가 하나도 없는 페이지는 공고 DB 주소를 넣으라고 안내한다', async () => {
  const t = await setup({ pages: { [PAGE]: true }, children: { [PAGE]: [{ id: uid(5), type: 'paragraph', has_children: false }] }, databases: {}, sources: {} });
  await assert.rejects(() => t.notion.connect(hex(PAGE)), (e) => e.code === 'NO_DATABASE' && /공고 DB 를 열었을 때의 주소/.test(e.message));
  await t.done();
});
