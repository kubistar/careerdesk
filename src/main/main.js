// 진입점. --mcp 가 있으면 창 없이 MCP 모드로, 아니면 앱 창을 연다.
import { app, BrowserWindow, ipcMain, shell, session, dialog, clipboard, protocol, safeStorage } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';

import { APP_PRIVILEGED_SCHEMES } from './security.js';

const argv = process.argv.slice(1);

// 주의: 최상위 await 로 app.whenReady() 를 기다리면 Electron 이 ESM 진입점 평가가 끝나길 기다리느라 ready 가 영영 오지 않는다.
// 그래서 여기서는 await 하지 않고 시작만 시킨다.
let currentLibraryPath = null; // 시작 실패 안내에 보여 줄 라이브러리 위치(알게 된 뒤부터)
const fatal = (e) => {
  console.error('[치명적 오류]', e);
  app.exit(1);
};

// 앱(창) 모드의 시작 실패: 아무 표시 없이 꺼지지 않고 이유를 보여 준다. --smoke 는 기존처럼 콘솔로만 알리고 끝낸다.
async function onStartupFailure(e) {
  if (argv.includes('--smoke')) return fatal(e);
  try {
    const { handleStartupFailure } = await import('./startupFailure.js');
    const { defaultLibraryPath } = await import('../core/paths.js');
    await handleStartupFailure({ app, dialog, err: e, libraryPath: currentLibraryPath, defaultLibrary: defaultLibraryPath({ env: process.env }), argv });
  } catch (inner) {
    console.error('[시작 실패 처리 오류]', inner);
    app.exit(1);
  }
  return undefined;
}

if (argv.includes('--mcp')) {
  import('./mcpMode.js').then((m) => m.runMcpMode({ argv, env: process.env })).catch(fatal);
} else {
  // app:// 는 ready 전에 동기로 등록해야 한다 (최상위 await 아님).
  protocol.registerSchemesAsPrivileged(APP_PRIVILEGED_SCHEMES);
  runApp().catch(onStartupFailure);
}

async function runApp() {
  const { loadConfig } = await import('./config.js');
  const { Library } = await import('../core/store.js');
  const { createFetcher } = await import('../core/fetcher.js');
  const { createCollector } = await import('./collect.js');
  const sec = await import('./security.js');
  const { registerIpc } = await import('./ipc.js');
  const { createWatcher } = await import('../core/watch.js');

  // --smoke 는 개발 실행에서만 쓴다(설치본에서는 무시). --library 가 없으면 항상 새 임시 폴더를 쓴다.
  const smoke = argv.includes('--smoke') && !app.isPackaged;
  let loadArgv = argv;
  if (smoke && !argv.some((a) => a === '--library' || a.startsWith('--library='))) {
    loadArgv = [...argv, '--library', path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'careerdesk-smoke-')), 'Library')];
  }
  const state = await loadConfig({ argv: loadArgv, env: smoke ? {} : process.env });
  currentLibraryPath = state.libraryPath;
  state.appVersion = app.getVersion();
  state.library = new Library(state.libraryPath);
  state.library.enableListCache();

  if (smoke) {
    // 스모크는 실제 사용자 폴더·세션을 건드리지 않도록 userData 도 임시 위치로 옮긴다.
    app.setPath('userData', path.join(path.dirname(state.libraryPath), 'userData'));
  } else if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }

  const fetcher = createFetcher({
    userAgent: `CareerDesk/${app.getVersion()}`,
    getSettings: () => ({ minIntervalSec: state.config.crawl.minIntervalSec, blockedHosts: state.config.crawl.blockedHosts }),
  });
  const collector = createCollector({ getState: () => state, fetcher });

  let win = null;
  let readyInfo = null;
  let loaded = false;
  let smokeIds = null;
  const consoleErrors = [];
  let smokeStarted = false;
  let realtime = null;

  const finish = (code) => app.exit(code);
  const maybeFinishSmoke = async () => {
    if (!smoke || smokeStarted || !loaded || !readyInfo || !win || !smokeIds) return;
    smokeStarted = true;
    try {
      const { smokeScript, makeSmokePdfs } = await import('./smoke.js');
      // 첨부용 한글 PDF 두 개(대화상자 대신 순서대로 고른 것으로 친다). 주 창이 뜬 뒤에 만든다(숨은 창만 남았다 닫히면 앱이 꺼지므로).
      smokePicks.push(...await makeSmokePdfs({ BrowserWindow, dir: path.join(path.dirname(state.libraryPath), 'smoke-files') }));
      const res = await win.webContents.executeJavaScript(smokeScript(smokeIds));
      await new Promise((r) => setTimeout(r, 200)); // 마지막 콘솔 메시지가 도착할 시간
      const rt = await (await import('./smoke.js')).runRealtimeCheck({ win, libraryPath: state.libraryPath, execPath: process.execPath });
      res.checks.push(['실시간 반영 1초 이내', rt.ok]);
      // 추출 worker(worker_threads)가 Electron main 에서 실제로 뜨는지, 깊은 HTML 은 거부하는지
      const { isolatedExtractor } = await import('../core/extractWorker.js');
      const wk = await isolatedExtractor.companyPage('<html><head><title>워커</title></head><body><p>안녕하세요 워커 확인</p></body></html>', { url: 'https://a.example/' }).catch(() => null);
      const deep = await isolatedExtractor.posting('<div>'.repeat(5000), {}).then(() => 'ok', (e) => e.code);
      res.checks.push(['추출 worker 동작·깊은 HTML 거부', Boolean(wk) && wk.text.includes('워커 확인') && deep === 'EXTRACT_TOO_DEEP']);
      realtime = rt;
      // 개발용: SMOKE_SHOT_DIR 이 있으면 주요 화면을 PNG 로 남긴다(창은 띄우지 않은 채 그린다).
      if (process.env.SMOKE_SHOT_DIR) {
        win.setContentSize(1372, 860);
        const shots = { dashboard: 'dashboard', postings: 'postings', ...(res.shotRoutes ?? {}) };
        for (const [name, r] of Object.entries(shots)) {
          await win.webContents.executeJavaScript(`(async () => { location.hash = '#/${r}'; const c = document.getElementById('content');
            for (let i = 0; i < 300 && !(c.dataset.route === '#/${r}' && c.dataset.state === 'ready'); i++) await new Promise((x) => setTimeout(x, 30));
            c.scrollTop = 0; await new Promise((x) => setTimeout(x, 300)); return { hash: location.hash, route: c.dataset.route, state: c.dataset.state }; })()`).then((x) => console.log('SMOKE SHOT', JSON.stringify(x)));
          win.webContents.invalidate();
          await new Promise((x) => setTimeout(x, 800));
          fs.writeFileSync(path.join(process.env.SMOKE_SHOT_DIR, `${name}.png`), (await win.webContents.capturePage()).toPNG());
        }
      }
      // PDF 미리보기 창이 실제로 PDF 를 열었는지(렌더러에서는 볼 수 없어서 여기서 확인)
      res.checks.push(['PDF 미리보기 창', Boolean(lastPreview?.loaded) && !lastPreview?.error && /\.pdf$/i.test(decodeURIComponent(lastPreview.win.webContents.getURL()))]);
      if (process.env.SMOKE_SHOT_DIR && lastPreview?.loaded) {
        await new Promise((x) => setTimeout(x, 1500));
        lastPreview.win.webContents.invalidate();
        await new Promise((x) => setTimeout(x, 500));
        fs.writeFileSync(path.join(process.env.SMOKE_SHOT_DIR, 'pdf-preview.png'), (await lastPreview.win.webContents.capturePage()).toPNG());
      }
      const bad = res.routes.filter((r) => r.state !== 'ready' || !r.title);
      const failedChecks = res.checks.filter(([, ok]) => !ok).map(([n]) => n);
      const libOk = fs.existsSync(path.join(state.libraryPath, 'library.json'));
      const ok = res.menuCount === 8 && bad.length === 0 && failedChecks.length === 0 && consoleErrors.length === 0 && libOk && readyInfo.moduleLoaded === true;
      console.log(`SMOKE ROUTES ${res.routes.map((r) => `${r.hash}=${r.ms}ms`).join(' ')}`);
      if (ok) {
        console.log(`SMOKE OK library=${state.libraryPath} menus=${res.menuCount} routes=${res.routes.length} checks=${res.checks.length} realtimeMs=${realtime?.latencyMs} slowestRoute=${(() => { const r = [...res.routes].sort((x, y) => (y.ms ?? 0) - (x.ms ?? 0))[0]; return r ? `${r.hash}:${r.ms}ms` : '-'; })()} consoleErrors=0 moduleLoaded=true url=${win.webContents.getURL()}`);
        finish(0);
      } else {
        console.log(`SMOKE FAIL menus=${res.menuCount} badRoutes=${JSON.stringify(bad)} failedChecks=${JSON.stringify(failedChecks)} consoleErrors=${JSON.stringify(consoleErrors)} libraryJson=${libOk}`);
        finish(1);
      }
    } catch (e) {
      console.log(`SMOKE FAIL ${e.message}`);
      finish(1);
    }
  };

  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  app.on('window-all-closed', () => app.quit());

  await app.whenReady();
  await state.library.init();
  sec.hardenSession(session.defaultSession);
  // 렌더러 파일은 app://careerdesk/ 로만 내려 준다 (renderer 폴더 안의 파일만, 경로 탈출 거부).
  const { readFile } = await import('node:fs/promises');
  const appHandler = sec.createAppProtocolHandler({ readFile });
  const pdfRegistry = sec.createPdfPreviewRegistry({ readFile, randomToken: () => crypto.randomBytes(24).toString('base64url') });
  protocol.handle(sec.APP_SCHEME, (req) => (pdfRegistry.isPdfUrl(req.url) ? pdfRegistry.handle(req) : appHandler(req)));

  const smokePicks = []; // 스모크: 파일 대화상자 대신 미리 만든 파일을 순서대로 돌려준다
  if (smoke) {
    const { seedSmokeData } = await import('./smoke.js');
    smokeIds = await seedSmokeData({ library: state.library, collector });
  }

  // 노션 연동: 시크릿은 userData 아래 safeStorage 암호화 파일에만 둔다(라이브러리·config.json 에는 두지 않는다).
  const { createNotionService } = await import('./notion/service.js');
  const notion = createNotionService({ getState: () => state, safeStorage, userDataDir: app.getPath('userData'),
    // 진행률(읽은 행 수·처리한 항목 수)을 화면에 알린다. 내용 없이 숫자만 보낸다.
    onProgress: (p) => { if (win && !win.isDestroyed()) win.webContents.send('notion:progress', { phase: p.phase, done: p.done, total: p.total ?? null }); },
  });
  notion.refreshAuto();
  app.on('will-quit', () => notion.stopAuto());

  // PDF 미리보기: 크로뮴 내장 PDF 뷰어가 있는 별도 창. 그 PDF 파일 말고 다른 곳으로는 이동·새 창을 막는다.
  const previews = new Set();
  let lastPreview = null;
  const previewPdf = async (abs, title) => {
    const { token, url: target } = pdfRegistry.register(abs);
    const pw = new BrowserWindow({
      width: 920, height: 1080, show: !smoke, autoHideMenuBar: true, backgroundColor: '#525659', title: `${title} · 미리보기`,
      webPreferences: { plugins: true, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, spellcheck: false, webviewTag: false },
    });
    pw.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    pw.webContents.on('will-navigate', (e, url) => { if (url !== target) e.preventDefault(); });
    pw.webContents.on('will-redirect', (e) => e.preventDefault());
    pw.webContents.on('will-attach-webview', (e) => e.preventDefault());
    pw.on('page-title-updated', (e) => e.preventDefault());
    previews.add(pw);
    pw.on('closed', () => { previews.delete(pw); pdfRegistry.unregister(token); });
    const rec = { win: pw, loaded: false, error: null };
    lastPreview = rec;
    pw.webContents.on('did-fail-load', (_e, code, desc) => { rec.error = `${code} ${desc}`; });
    await pw.loadURL(target).then(() => { rec.loaded = true; }, (e) => { rec.error = e.message; throw new Error('PDF 미리보기를 열지 못했습니다.'); });
  };

  registerIpc({
    ipcMain, shell, collector, notion, previewPdf,
    getState: () => state,
    isAppUrl: sec.isAppUrl,
    // 첨부 파일 선택: 파일 경로는 이 대화상자에서만 얻는다 (렌더러가 경로를 보내지 못함).
    pickFile: async () => {
      if (smoke) return smokePicks.shift() ?? null;
      const r = await dialog.showOpenDialog(win, {
        title: '첨부할 파일 선택', properties: ['openFile'],
        filters: [{ name: '문서 (pdf, docx, doc, hwp, hwpx, md, txt)', extensions: ['pdf', 'docx', 'doc', 'hwp', 'hwpx', 'md', 'txt'] }],
      });
      return r.canceled || r.filePaths.length === 0 ? null : r.filePaths[0];
    },
    pickFolder: async () => {
      const r = await dialog.showOpenDialog(win, { title: '라이브러리 폴더 선택', properties: ['openDirectory', 'createDirectory'] });
      return r.canceled || r.filePaths.length === 0 ? null : r.filePaths[0];
    },
    clipboard,
    appInfo: { execPath: process.execPath, appPath: app.getAppPath(), isPackaged: app.isPackaged, repoRoot: app.isPackaged ? null : app.getAppPath() },
    onReady: (info) => { readyInfo = info; maybeFinishSmoke(); },
  });

  // 다른 프로세스(MCP 등)가 라이브러리 파일을 바꾸면 화면에 알린다.
  const watcher = createWatcher({
    root: state.libraryPath,
    onChange: (kinds) => {
      state.library?.invalidate?.();
      if (win && !win.isDestroyed()) win.webContents.send('library:changed', { kinds });
    },
    onError: (e) => console.error('[watch]', e?.message ?? e),
  });
  app.on('will-quit', () => watcher.close());

  const winOpts = sec.windowOptions();
  // 스모크 창은 화면에 띄우지 않으므로 배경 스로틀을 꺼서 타이머가 늦어지지 않게 한다.
  if (smoke) winOpts.webPreferences = { ...winOpts.webPreferences, backgroundThrottling: false };
  win = new BrowserWindow(winOpts);
  sec.hardenWindow(win);
  win.on('closed', () => { for (const p of previews) if (!p.isDestroyed()) p.destroy(); });
  win.once('ready-to-show', () => { if (!smoke) win.show(); });
  win.webContents.on('did-finish-load', () => { loaded = true; maybeFinishSmoke(); });
  win.webContents.on('did-fail-load', (_e, code, desc, url) => {
    console.error(`[load 실패] ${code} ${desc} ${url}`);
    if (smoke) { console.log(`SMOKE FAIL load ${desc}`); finish(1); }
  });
  win.webContents.on('console-message', (e) => {
    if (!smoke) return;
    // 렌더러가 보낸 AI 출처 시딩 요청은 main 이 core 로 직접 처리한다 (IPC 로는 만들 수 없다).
    if (typeof e.message === 'string' && e.message.startsWith('SMOKE_SEED ')) {
      import('./smoke.js').then((sm) => sm.handleSeedMessage({ message: e.message, library: state.library, win })).catch(() => {});
      return;
    }
    console.error(`[renderer:${e.level}] ${e.message ?? ''}`);
    if (e.level === 'error') consoleErrors.push(String(e.message ?? '').slice(0, 300));
  });
  await win.loadURL(sec.INDEX_URL());

  if (smoke) setTimeout(() => { console.log('SMOKE FAIL timeout'); finish(1); }, Number(process.env.SMOKE_TIMEOUT_MS) || 60000).unref();
}
