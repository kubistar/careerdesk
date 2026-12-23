// 4단계 IPC·보조 모듈: 스니펫, 활동 로그, 앱 IPC(채택·버리기·로그·스니펫 복사), 허용 도메인 공용 접미사 검사.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Library, ValidationError } from '../src/core/store.js';
import { registerIpc } from '../src/main/ipc.js';
import { createCollector } from '../src/main/collect.js';
import { DEFAULT_CONFIG } from '../src/main/config.js';
import { buildSnippets } from '../src/main/snippets.js';
import { createActivityLog, readRecentActivity } from '../src/core/activity.js';
import { addInboxItem } from '../src/core/inbox.js';
import { isPublicSuffixDomain } from '../src/core/schema.js';

async function setup(extra = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cd-ipcai-'));
  const library = new Library(path.join(root, 'Library'));
  await library.init();
  const state = { library, libraryPath: library.root, config: structuredClone(DEFAULT_CONFIG), configPath: path.join(root, 'config.json'), librarySource: 'argv', env: { APPDATA: path.join(root, 'appdata'), HOME: root, USERPROFILE: root } };
  const handlers = new Map();
  const copied = [];
  registerIpc({
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) }, shell: { openExternal: async () => {}, openPath: async () => '' },
    getState: () => state, isAppUrl: (u) => u === 'app://careerdesk/index.html', collector: createCollector({ getState: () => state, fetcher: {} }),
    clipboard: { writeText: (t) => copied.push(t) }, appInfo: { execPath: 'C:\\Apps\\CareerDesk\\CareerDesk.exe', appPath: 'C:\\app', isPackaged: true, repoRoot: null },
    pickFolder: async () => extra.picked ?? null,
  });
  const call = (ch, ...args) => handlers.get(ch)({ senderFrame: { url: 'app://careerdesk/index.html' } }, ...args);
  return { library, call, copied, state, root, done: () => fs.rm(root, { recursive: true, force: true }) };
}

test('스니펫: Claude Code·Desktop·Codex 가 실제 실행 파일 경로로 만들어진다', () => {
  const s = buildSnippets({ execPath: 'C:\\Program Files\\CareerDesk\\CareerDesk.exe', appPath: 'C:\\x', isPackaged: true });
  assert.equal(s.claudeCode, 'claude mcp add --scope user careerdesk -- "C:\\Program Files\\CareerDesk\\CareerDesk.exe" --mcp');
  const desktop = JSON.parse(s.claudeDesktop);
  assert.deepEqual(desktop.mcpServers.careerdesk, { command: 'C:\\Program Files\\CareerDesk\\CareerDesk.exe', args: ['--mcp'] });
  assert.equal(s.codex, "[mcp_servers.careerdesk]\ncommand = 'C:\\Program Files\\CareerDesk\\CareerDesk.exe'\nargs = ['--mcp']");
  assert.equal(s.devNode, null);
  const dev = buildSnippets({ execPath: 'C:\\e\\electron.exe', appPath: 'C:\\repo', isPackaged: false, repoRoot: 'C:\\repo' });
  assert.match(dev.claudeCode, /"C:\\e\\electron\.exe" "C:\\repo" --mcp$/);
  assert.equal(dev.devNode, 'claude mcp add --scope user careerdesk-dev -- node "C:/repo/src/mcp/standalone.js"');
});

test('활동 로그: 파일 이름 규칙, ID 만 남김, 최신순으로 읽기', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cd-act-'));
  const logs = path.join(dir, '.logs');
  const t = [new Date('2026-03-01T10:00:00'), new Date('2026-03-01T10:00:05')];
  let i = 0;
  const mcp = createActivityLog({ logsDir: logs, source: 'mcp', pid: 4242, now: () => t[i++ % 2] });
  await mcp.log({ agent: 'Claude Code', tool: 'cd_add_inbox', ids: ['inb_20260301_abcdefgh', '본문에 가까운 긴 글 비밀', '../x'], ok: true });
  const app = createActivityLog({ logsDir: logs, source: 'app', now: () => new Date('2026-03-01T11:00:00') });
  await app.log({ tool: 'draft.adopt', ids: ['exp_20260301_abcdefgh'] });
  const names = (await fs.readdir(logs)).sort();
  assert.deepEqual(names, ['app-20260301.jsonl', 'mcp-20260301-4242.jsonl']);
  const text = await fs.readFile(path.join(logs, 'mcp-20260301-4242.jsonl'), 'utf8');
  assert.ok(!text.includes('비밀'));
  const recent = await readRecentActivity(logs, { limit: 10 });
  assert.equal(recent.length, 2);
  assert.equal(recent[0].tool, 'draft.adopt');
  assert.equal(recent[1].agent, 'Claude Code');
  assert.deepEqual(recent[1].ids, ['inb_20260301_abcdefgh']);
  assert.equal((await readRecentActivity(logs, { source: 'mcp' })).length, 1);
  await fs.writeFile(path.join(logs, 'mcp-20260301-1.jsonl'), 'not json\n{"at":"x"}\n');
  assert.equal((await readRecentActivity(logs)).length, 2, '깨진 줄은 건너뛴다');
  await fs.rm(dir, { recursive: true, force: true });
});

test('앱 IPC: 초안 목록·채택·버리기·추천 처리·활동 기록·스니펫 복사', async () => {
  const t = await setup();
  const exp = await t.library.create('experience', { title: 'AI 경험', origin: 'ai', aiAgent: 'x-ai', draft: true }, '');
  const inb = await addInboxItem(t.library, { url: 'https://jobs.example.com/ipc', title: '추천' }, { agent: 'x-ai' });
  const sum = await t.call('drafts:summary');
  assert.deepEqual(sum.value, { inboxNew: 1, drafts: 1 });
  const list = await t.call('drafts:list');
  assert.equal(list.value.length, 1);
  assert.equal(list.value[0].id, exp.id);
  assert.ok(list.value[0].copyFields.includes('title'));
  assert.equal((await t.call('draft:adopt', 'bad id')).ok, false);
  assert.equal((await t.call('draft:adopt', exp.id, { fields: 'x' })).ok, true, '모양이 틀린 옵션은 무시하고 기본 채택');
  assert.equal((await t.library.get(exp.id)).data.draft, false);
  const acc = await t.call('inbox:accept', inb.id);
  assert.equal(acc.ok, true);
  assert.equal(acc.value.data.captureMethod, 'inbox');
  assert.equal((await t.call('inbox:dismiss', inb.id)).ok, false, '이미 처리한 추천');
  const act = await t.call('activity:recent', 10);
  assert.deepEqual(act.value.map((e) => e.tool).sort(), ['draft.adopt', 'inbox.accept']);
  const cp = await t.call('mcp:copySnippet', 'claudeCode');
  assert.equal(cp.ok, true);
  assert.match(t.copied[0], /^claude mcp add --scope user careerdesk -- "C:\\Apps\\CareerDesk\\CareerDesk\.exe" --mcp$/);
  assert.equal((await t.call('mcp:copySnippet', '; rm -rf')).ok, false);
  assert.equal((await t.call('mcp:copySnippet', 'devNode')).ok, false, '이 환경에 없는 스니펫');
  // 설정: 공개 범위 저장, 라이브러리 위치 변경(폴더 선택은 대화상자에서만)
  assert.equal((await t.call('settings:chooseLibrary')).value, null);
  await t.done();
});

test('앱 IPC: 폴더를 고르면 설정 파일에 저장하고 재시작 필요를 알린다', async () => {
  const t = await setup({ picked: path.join(os.tmpdir(), 'cd-picked-library') });
  const r = await t.call('settings:chooseLibrary');
  assert.equal(r.ok, true);
  assert.equal(r.value.restartRequired, true);
  assert.equal(r.value.overridden, true, '--library 로 띄운 상태라 지금은 그 값이 우선');
  const saved = JSON.parse(await fs.readFile(t.state.configPath, 'utf8'));
  assert.equal(saved.libraryPath, path.join(os.tmpdir(), 'cd-picked-library'));
  await fs.rm(path.join(os.tmpdir(), 'cd-picked-library'), { recursive: true, force: true });
  await t.done();
});

test('허용 도메인에 공용 접미사·한 단어 도메인은 넣을 수 없다 (앱·MCP 공통 검증)', async () => {
  for (const d of ['co.kr', 'or.kr', 'ac.kr', 'go.kr', 'com', 'net', 'org', 'kr', 'github.io', 'pages.dev', 'vercel.app', 'netlify.app', 'notion.site', '*.co.kr', 'WWW.COM', 'localhost', '']) {
    assert.equal(isPublicSuffixDomain(d), true, d);
  }
  for (const d of ['example.com', 'careers.example.com', 'naver.com', 'my-corp.co.kr', 'acme.github.io']) assert.equal(isPublicSuffixDomain(d), false, d);
  const t = await setup();
  await assert.rejects(() => t.library.create('company', { name: 'A', allowedDomains: ['co.kr'] }), (e) => e instanceof ValidationError && /허용 도메인/.test(e.message));
  await assert.rejects(() => t.library.create('company', { name: 'B', allowedDomains: ['example.com', 'com'] }), /허용 도메인/);
  const ok = await t.library.create('company', { name: 'C', allowedDomains: ['example.com'] });
  await assert.rejects(() => t.library.update(ok.id, { allowedDomains: ['pages.dev'] }), /허용 도메인/);
  // 앱 IPC 경로로도 같은 검증
  const r = await t.call('entity:update', ok.id, { allowedDomains: ['github.io'] });
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'INVALID');
  await t.done();
});
