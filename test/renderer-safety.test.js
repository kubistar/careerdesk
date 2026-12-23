// 렌더러 코드 안전 검사: 위험한 API 사용 금지, CSP·창 보안 기본값 확인.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rendererDir = path.join(root, 'src', 'renderer');

async function walk(dir) {
  const out = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(p)));
    else out.push(p);
  }
  return out;
}

const FORBIDDEN = [
  [/\binnerHTML\b/, 'innerHTML'],
  [/\bouterHTML\b/, 'outerHTML'],
  [/\binsertAdjacentHTML\b/, 'insertAdjacentHTML'],
  [/\bdocument\.write(ln)?\b/, 'document.write'],
  [/\beval\s*\(/, 'eval'],
  [/\bnew\s+Function\b/, 'new Function'],
  [/\bsetTimeout\s*\(\s*['"`]/, '문자열 setTimeout'],
  [/\bsetInterval\s*\(\s*['"`]/, '문자열 setInterval'],
  [/\bsrcdoc\b/, 'srcdoc'],
  [/\brequire\s*\(/, 'require'],
  [/\bDOMParser\b/, 'DOMParser'],
  [/\bcreateContextualFragment\b/, 'createContextualFragment'],
];

test('렌더러 JS 에는 위험한 API 가 없다', async () => {
  const files = (await walk(rendererDir)).filter((f) => f.endsWith('.js'));
  assert.ok(files.length >= 5);
  for (const f of files) {
    // 주석은 제외하고 검사
    const code = (await fs.readFile(f, 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    for (const [re, name] of FORBIDDEN) {
      assert.ok(!re.test(code), `${path.relative(root, f)} 에서 ${name} 사용`);
    }
  }
});

test('index.html: CSP 메타가 계획서 값과 같고 인라인 스크립트·핸들러가 없다', async () => {
  const html = await fs.readFile(path.join(rendererDir, 'index.html'), 'utf8');
  const m = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html);
  assert.ok(m, 'CSP 메타 없음');
  const { CSP } = await import('../src/main/security.js');
  assert.equal(m[1], CSP);
  assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), '인라인 스크립트');
  assert.ok(!/\son[a-z]+\s*=/i.test(html), '인라인 이벤트 핸들러');
  assert.ok(!/\sstyle\s*=/i.test(html), '인라인 style');
  assert.ok(!/https?:\/\//i.test(html.replace(/http-equiv|<!doctype/gi, '')), '외부 주소');
});

test('CSS 에 외부 주소 로드가 없다', async () => {
  const css = await fs.readFile(path.join(rendererDir, 'styles.css'), 'utf8');
  assert.ok(!/@import|url\(\s*['"]?https?:/i.test(css));
});

test('창 보안 옵션', async () => {
  const { windowOptions } = await import('../src/main/security.js');
  const wp = windowOptions().webPreferences;
  assert.equal(wp.contextIsolation, true);
  assert.equal(wp.nodeIntegration, false);
  assert.equal(wp.sandbox, true);
  assert.equal(wp.webSecurity, true);
  assert.equal(wp.spellcheck, false);
});

test('isAppUrl: app://careerdesk/ 아래 renderer 파일 주소만 허용', async () => {
  const { isAppUrl, INDEX_URL } = await import('../src/main/security.js');
  assert.equal(INDEX_URL(), 'app://careerdesk/index.html');
  assert.equal(isAppUrl(INDEX_URL()), true);
  assert.equal(isAppUrl(INDEX_URL() + '#/settings'), true);
  assert.equal(isAppUrl('app://careerdesk/'), true);
  assert.equal(isAppUrl('app://careerdesk/views/postings.js'), true);
  for (const u of ['https://example.com', 'file:///C:/Windows/win.ini', 'file:///C:/Users/x/careerdesk/src/renderer/index.html', 'javascript:alert(1)',
    'data:text/html,x', '', null, 'app://x', 'app://evil/index.html', 'app://careerdesk:8080/index.html', 'app://u:p@careerdesk/index.html',
    'app://careerdesk/a/..%2fb.js', 'app://careerdesk/x\\..\\main.js',
    'app://careerdesk/C:/Windows/win.ini', 'app://careerdesk/index.html%00.js', 'app://careerdesk/secret.exe', 'https://careerdesk/index.html']) {
    assert.equal(isAppUrl(u), false, String(u));
  }
});

test('app 프로토콜 핸들러: renderer 파일만, 올바른 MIME, 경로 탈출 404', async () => {
  const { createAppProtocolHandler, resolveAppFile, RENDERER_DIR, APP_PRIVILEGED_SCHEMES } = await import('../src/main/security.js');
  assert.deepEqual(APP_PRIVILEGED_SCHEMES, [{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
  const handler = createAppProtocolHandler({ readFile: fs.readFile });
  const get = (url, method = 'GET') => handler({ url, method });
  const idx = await get('app://careerdesk/');
  assert.equal(idx.status, 200);
  assert.match(idx.headers.get('content-type'), /^text\/html/);
  assert.match(idx.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(idx.headers.get('x-content-type-options'), 'nosniff');
  assert.ok((await idx.text()).includes('<div id="app"'));
  const js = await get('app://careerdesk/views/postings.js');
  assert.match(js.headers.get('content-type'), /^text\/javascript/);
  assert.match((await get('app://careerdesk/styles.css')).headers.get('content-type'), /^text\/css/);
  for (const u of ['app://careerdesk/../main/main.js', 'app://careerdesk/%2e%2e/main/main.js', 'app://careerdesk/..%5cmain%5cmain.js',
    'app://careerdesk/nope.js', 'app://careerdesk/index.html%00', 'file:///C:/Windows/win.ini', 'app://other/index.html', 'app://careerdesk/views/']) {
    assert.equal((await get(u)).status, 404, u);
  }
  assert.equal((await get('app://careerdesk/index.html', 'POST')).status, 405);
  // 해석 결과는 항상 renderer 폴더 안
  for (const f of ['index.html', 'app.js', 'ui/dom.js']) {
    const r = resolveAppFile('app://careerdesk/' + f);
    assert.ok(r.file.startsWith(RENDERER_DIR + path.sep));
  }
  // 모든 renderer 정적 파일이 지원하는 MIME 으로 열린다
  const walk = async (d) => (await fs.readdir(d, { withFileTypes: true })).flatMap((e) => (e.isDirectory() ? [] : [e.name]));
  for (const n of await walk(rendererDir)) assert.ok(resolveAppFile('app://careerdesk/' + n), n);
});

test('main.js: app 스킴을 ready 전에 등록하고 file:// 로드를 쓰지 않는다', async () => {
  const src = await fs.readFile(path.join(root, 'src', 'main', 'main.js'), 'utf8');
  assert.ok(src.includes('registerSchemesAsPrivileged(APP_PRIVILEGED_SCHEMES)'));
  assert.ok(src.includes('protocol.handle('));
  assert.ok(!/pathToFileURL|file:\/\//.test(src));
  assert.ok(src.indexOf('registerSchemesAsPrivileged') < src.indexOf('await app.whenReady'));
});

test('preload: 고정 함수만 노출하고 임의 채널 invoke 는 노출하지 않는다', async () => {
  const src = await fs.readFile(path.join(root, 'src', 'preload', 'preload.cjs'), 'utf8');
  assert.ok(!/exposeInMainWorld\([^)]*ipcRenderer\s*[,)]/.test(src));
  assert.ok(!/\binvoke\s*:/.test(src) && !/\bsend\s*:/.test(src));
  const channels = [...src.matchAll(/call\('([^']+)'\)/g)].map((m) => m[1]);
  assert.ok(channels.length >= 10);
});

test('ipc: 모든 핸들러는 secure() 래퍼를 거친다', async () => {
  const src = await fs.readFile(path.join(root, 'src', 'main', 'ipc.js'), 'utf8');
  assert.equal((src.match(/ipcMain\.handle\(/g) ?? []).length, 1, 'ipcMain.handle 직접 호출은 secure 안에서만');
  assert.ok(src.includes('isAppUrl(url)'));
});

test('ui/dom.js h(): 위험한 속성 거부 (소스 검사)', async () => {
  const src = await fs.readFile(path.join(rendererDir, 'ui', 'dom.js'), 'utf8');
  assert.ok(src.includes('safeUrl'));
  assert.ok(src.includes('createTextNode'));
});

test('PDF 미리보기 주소: 등록한 토큰의 파일만, GET 만, 앱 화면 주소로는 보지 않는다', async () => {
  const { createPdfPreviewRegistry, isAppUrl } = await import('../src/main/security.js');
  const reads = [];
  const reg = createPdfPreviewRegistry({ readFile: async (p) => { reads.push(p); return Buffer.from('%PDF-1.4'); }, randomToken: () => 'A'.repeat(32) });
  const { token, url } = reg.register('C:\\lib\\documents\\a.pdf');
  assert.equal(url, `app://pdf/${token}.pdf`);
  assert.equal(isAppUrl(url), false, '앱 창이 이 주소로 이동할 수 없다');
  assert.equal(reg.isPdfUrl(url), true);
  assert.equal(reg.isPdfUrl('app://careerdesk/index.html'), false);
  const ok = await reg.handle(new Request(url));
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('content-type'), 'application/pdf');
  for (const bad of [`app://pdf/${'B'.repeat(32)}.pdf`, `app://pdf/${token}.pdf?x=1`, 'app://pdf/../index.html', `app://pdf/${token}`, `app://careerdesk/${token}.pdf`]) {
    assert.equal((await reg.handle(new Request(bad))).status, 404, bad);
  }
  assert.equal((await reg.handle(new Request(url, { method: 'POST', body: 'x' }))).status, 405);
  reg.unregister(token);
  assert.equal((await reg.handle(new Request(url))).status, 404, '창을 닫으면 더 못 읽는다');
  assert.deepEqual(reads, ['C:\\lib\\documents\\a.pdf']);
  assert.throws(() => createPdfPreviewRegistry({ readFile: async () => null, randomToken: () => 'short' }).register('x'));
});
