// MCP 스모크: `electron.exe . --mcp --library <임시폴더>` 를 띄워 v2 클라이언트로 tools/list(15개)와 cd_overview, cd_add_inbox 를 확인한다.
// 실행: npm run smoke:mcp  (실제 사용자 폴더는 쓰지 않는다)
// 패키징본 확인: node scripts/smoke-mcp.js --exe dist/win-unpacked/CareerDesk.exe [--worker]
//   --exe     실행 파일을 직접 지정 (앱 경로 인자 없이 `<exe> --mcp --library <임시>`)
//   --worker  추출 Worker(asar 안에서 뜨는지)까지 확인: 사용자 회사(허용 도메인 example.com)를 미리 만들고 cd_capture_company_page 로
//             https://example.com/ 을 한 번 불러온다. 사설 IP 는 차단되므로 공개 사이트 하나(IANA 예약 도메인)에 GET 1회가 나간다.
// APPDATA·HOME 도 임시 폴더로 바꿔 실제 사용자 폴더를 건드리지 않는다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const argOf = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : null; };
const exeArg = argOf('--exe');
const checkWorker = argv.includes('--worker');
const electronExe = exeArg ? path.resolve(exeArg) : require('electron'); // node 에서 require 하면 exe 경로 문자열
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-smoke-mcp-'));
const lib = path.join(tmp, 'Library');

const EXPECTED = 15;
const out = { ok: false, steps: {} };
const started = Date.now();
let workerCompanyId = null;
if (checkWorker) {
  const { Library } = await import('../src/core/store.js');
  const pre = new Library(lib);
  await pre.init();
  workerCompanyId = (await pre.create('company', { name: '워커확인(주)', homepageUrl: 'https://example.com', allowedDomains: ['example.com'], relation: 'interest' }, '')).id;
}
const fakeHome = path.join(tmp, 'home');
fs.mkdirSync(path.join(fakeHome, 'AppData', 'Roaming'), { recursive: true });
const transport = new StdioClientTransport({
  command: electronExe,
  args: exeArg ? ['--mcp', '--library', lib] : [root, '--mcp', '--library', lib],
  env: { ELECTRON_ENABLE_LOGGING: '', APPDATA: path.join(fakeHome, 'AppData', 'Roaming'), HOME: fakeHome, USERPROFILE: fakeHome },
  stderr: 'pipe',
});
let stderr = '';
transport.stderr?.on('data', (d) => { stderr += d; });
const client = new Client({ name: 'smoke-mcp-client', version: '1.0.0' });
let exited = null;
try {
  await client.connect(transport);
  out.steps.connectMs = Date.now() - started;
  out.steps.server = client.getServerVersion?.();
  const tools = (await client.listTools()).tools.map((t) => t.name);
  out.steps.toolCount = tools.length;
  const overview = JSON.parse((await client.callTool({ name: 'cd_overview', arguments: {} })).content[0].text);
  out.steps.overviewLibrary = overview.libraryPath;
  out.steps.exe = electronExe;
  const add = JSON.parse((await client.callTool({ name: 'cd_add_inbox', arguments: { url: 'https://jobs.example.com/smoke-mcp-1', title: 'MCP 스모크', reason: '확인용' } })).content[0].text);
  const dup = JSON.parse((await client.callTool({ name: 'cd_add_inbox', arguments: { url: 'https://jobs.example.com/smoke-mcp-1?utm_source=x', title: '같은 공고' } })).content[0].text);
  const file = add.id ? path.join(lib, 'inbox', `${add.id}.md`) : null;
  const text = file && fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  out.steps.addInbox = { id: add.id, fileWritten: Boolean(text), aiAgent: /"aiAgent": "smoke-mcp-client"/.test(text), draft: /"draft": true/.test(text), duplicateDetected: dup.duplicateOf?.id === add.id };
  if (checkWorker) {
    const r = await client.callTool({ name: 'cd_capture_company_page', arguments: { companyId: workerCompanyId, url: 'https://example.com/' } });
    const body = JSON.parse(r.content[0].text);
    out.steps.workerCapture = { isError: Boolean(r.isError), pageId: body.pageId, charCount: body.charCount, error: body.error ?? body.code ?? null, message: r.isError ? String(body.message ?? '').slice(0, 200) : undefined };
  }
  const logs = fs.readdirSync(path.join(lib, '.logs')).filter((n) => n.startsWith('mcp-'));
  out.steps.logFiles = logs.length;
  out.ok = tools.length === EXPECTED && overview.libraryPath === lib && out.steps.addInbox.fileWritten && out.steps.addInbox.aiAgent && out.steps.addInbox.draft
    && out.steps.addInbox.duplicateDetected && logs.length === 1
    && (!checkWorker || (out.steps.workerCapture.isError === false && out.steps.workerCapture.charCount > 20));
} catch (e) {
  out.error = e.message;
}
const pid = transport.pid;
await client.close().catch(() => {});
// stdin 이 닫히면 프로세스가 스스로 끝나야 한다.
for (let i = 0; i < 80 && pid && isAlive(pid); i++) await new Promise((r) => setTimeout(r, 100));
exited = !(pid && isAlive(pid));
if (!exited) { try { process.kill(pid); } catch { /* 이미 끝남 */ } }
out.exitedAfterClose = exited;
function isAlive(p) { try { process.kill(p, 0); return true; } catch { return false; } }
fs.rmSync(tmp, { recursive: true, force: true });
console.log(JSON.stringify(out, null, 2));
if (stderr.trim() && !out.ok) console.log('--- stderr ---\n' + stderr.trim().slice(0, 1500));
console.log(out.ok && exited ? 'SMOKE MCP: SUCCESS' : 'SMOKE MCP: FAIL');
process.exit(out.ok && exited ? 0 : 1);
