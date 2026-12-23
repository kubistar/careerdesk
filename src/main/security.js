// 창·세션 보안 기본값. 앱 파일 외의 이동·권한·새 창을 모두 막는다.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-src 'none'",
  "form-action 'none'",
].join('; ');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const RENDERER_DIR = path.resolve(__dirname, '..', 'renderer');
export const PRELOAD_PATH = path.resolve(__dirname, '..', 'preload', 'preload.cjs');

// 렌더러는 file:// 대신 app://careerdesk/ 로 불러온다 (main.js 가 protocol.handle 로 처리).
// file:// 이면 fuse(GrantFileProtocolExtraPrivileges)를 켜야 하고 경로 검사도 어려워서 옮겼다.
export const APP_SCHEME = 'app';
export const APP_HOST = 'careerdesk';
export const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`;
// 필요한 만큼만: 표준 URL(상대 경로·'self' 해석), 보안 컨텍스트(ES 모듈·CSP), fetch(모듈 로딩). 우회·스트림·서비스워커 등은 주지 않는다.
export const APP_SCHEME_PRIVILEGES = { standard: true, secure: true, supportFetchAPI: true };
export const APP_PRIVILEGED_SCHEMES = [{ scheme: APP_SCHEME, privileges: APP_SCHEME_PRIVILEGES }];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
};

/** app:// 주소인지 (호스트까지 확인). 앱 파일 여부는 isAppUrl 이 본다. */
function parseAppUrl(url) {
  if (typeof url !== 'string' || url === '' || url.length > 2000) return null;
  let u;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== `${APP_SCHEME}:` || u.hostname !== APP_HOST) return null;
  if (u.username || u.password || u.port) return null;
  return u;
}

/**
 * app:// 요청 주소를 renderer 폴더 안의 실제 파일로 바꾼다. 허용되지 않으면 null.
 * 디코딩한 경로에 '..'·역슬래시·NUL·드라이브 문자가 있으면 거부하고, 최종 경로가 renderer 폴더 밖이면 거부한다.
 */
export function resolveAppFile(url, rendererDir = RENDERER_DIR) {
  const u = parseAppUrl(url);
  if (!u) return null;
  let rel;
  try { rel = decodeURIComponent(u.pathname); } catch { return null; }
  if (rel === '/' || rel === '') rel = '/index.html';
  if (rel.includes('\0') || rel.includes('\\') || rel.includes(':')) return null;
  const parts = rel.split('/').filter((x) => x !== '');
  if (parts.some((x) => x === '..' || x === '.')) return null;
  const file = path.resolve(rendererDir, ...parts);
  const within = path.relative(rendererDir, file);
  if (within === '' || within.startsWith('..') || path.isAbsolute(within)) return null;
  const mime = MIME[path.extname(file).toLowerCase()];
  if (!mime) return null;
  return { file, mime };
}

/** Response 를 돌려주는 protocol.handle 핸들러. readFile 은 테스트에서 바꿀 수 있다. */
export function createAppProtocolHandler({ readFile, rendererDir = RENDERER_DIR }) {
  const headers = (mime) => ({ 'content-type': mime, 'x-content-type-options': 'nosniff', 'content-security-policy': CSP, 'cache-control': 'no-store' });
  return async (request) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('허용되지 않은 요청', { status: 405 });
    const hit = resolveAppFile(request.url, rendererDir);
    if (!hit) return new Response('없는 파일', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
    try {
      return new Response(await readFile(hit.file), { status: 200, headers: headers(hit.mime) });
    } catch {
      return new Response('없는 파일', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
    }
  };
}

/** 앱 화면(app://careerdesk/…) 주소인지. 파일이 실제로 있는지는 보지 않는다. */
export function isAppUrl(url) {
  return resolveAppFile(url) !== null;
}

export const INDEX_URL = () => `${APP_ORIGIN}/index.html`;

export function windowOptions() {
  return {
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 600,
    show: false,
    backgroundColor: '#f6f7f9',
    title: 'CareerDesk',
    autoHideMenuBar: true,
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
      allowRunningInsecureContent: false,
      webviewTag: false,
    },
  };
}

/** 세션·창에 보안 핸들러를 건다. */
export function hardenSession(session) {
  session.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  session.setPermissionCheckHandler(() => false);
}

export function hardenWindow(win, { isApp = isAppUrl } = {}) {
  const wc = win.webContents;
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  const block = (event, url) => {
    if (!isApp(url)) event.preventDefault();
  };
  wc.on('will-navigate', block);
  wc.on('will-redirect', block);
  wc.on('will-attach-webview', (e) => e.preventDefault());
}
