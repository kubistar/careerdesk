// 웹 페이지 HTML 추출을 별도 스레드(worker_threads)에서 돌리는 래퍼.
// 이유: cheerio 의 하위 의존성(parse5·domutils)은 아주 깊게 중첩된 HTML 에서 수십 초 걸리거나 멈출 수 있다(DoS).
// 그래서 (1) 파싱 전에 태그 중첩 깊이를 간이 계산해 너무 깊으면 거부하고, (2) 파싱은 worker 에서 하며 5초를 넘으면 terminate 한다.
// 앱 main(src/main/collect.js)과 MCP(src/mcp/tools.js runPageCapture → collector)가 모두 이 래퍼를 쓴다.
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';

export const EXTRACT_TIMEOUT_MS = 5000;
export const MAX_TAG_DEPTH = 1000;
const WORKER_MAX_OLD_GEN_MB = 256;

export class ExtractError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ExtractError';
    this.code = code;
  }
}

const PASTE_HINT = '내용을 복사해서 붙여넣기로 저장하는 것을 권장합니다.';

// 닫는 태그를 생략할 수 있어(파서가 알아서 닫는다) 깊이 계산에서 뺀다.
const OPTIONAL_END = new Set(['p', 'li', 'dt', 'dd', 'tr', 'td', 'th', 'option', 'optgroup', 'thead', 'tbody', 'tfoot', 'colgroup', 'caption', 'rb', 'rt', 'rp', 'rtc']);
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr', 'basefont', 'bgsound', 'frame', 'keygen']);

const isNameChar = (c) => (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || (c >= 48 && c <= 57) || c === 58 || c === 45; // a-z A-Z 0-9 : -
const isAlpha = (c) => (c >= 97 && c <= 122) || (c >= 65 && c <= 90);

/**
 * 태그 중첩 깊이의 최댓값을 대략 센다 (파싱하지 않고 한 번 훑는다. 주석·스크립트 안의 태그 모양도 세므로 약간 넉넉하게 나온다).
 * 정규식(`[^>]*?` 가 있는 것)은 '>' 없이 '<a' 만 반복되는 입력에서 제곱 시간이 걸려 메인 스레드를 막았다.
 * 그래서 한 글자씩 훑으며 '<' → (선택) '/' → 영문자로 시작하는 이름 → 다음 '>' 까지를 한 번만 본다. 입력 길이에 비례한다.
 */
export function maxTagDepth(html) {
  const text = String(html ?? '');
  const n = text.length;
  let depth = 0;
  let max = 0;
  let i = 0;
  while (i < n) {
    const lt = text.indexOf('<', i);
    if (lt < 0) break;
    let p = lt + 1;
    const closing = text.charCodeAt(p) === 47; // '/'
    if (closing) p++;
    if (p >= n || !isAlpha(text.charCodeAt(p))) { i = lt + 1; continue; }
    const nameStart = p;
    while (p < n && isNameChar(text.charCodeAt(p))) p++;
    const gt = text.indexOf('>', p);
    if (gt < 0) break; // 뒤에 '>' 가 하나도 없으면 이후의 '<' 도 태그가 될 수 없다
    const name = text.slice(nameStart, p).toLowerCase();
    const selfClosing = text.charCodeAt(gt - 1) === 47 && gt - 1 >= p; // '/>'
    i = gt + 1;
    if (VOID.has(name) || OPTIONAL_END.has(name) || selfClosing) continue;
    if (closing) { if (depth > 0) depth--; continue; }
    depth++;
    if (depth > max) max = depth;
  }
  return max;
}

/** 너무 깊게 중첩된 HTML 이면 ExtractError. */
export function assertNotTooDeep(html, maxDepth = MAX_TAG_DEPTH) {
  if (maxTagDepth(html) > maxDepth) {
    throw new ExtractError('EXTRACT_TOO_DEEP', `페이지 구조가 비정상적으로 깊어 읽지 않았습니다. ${PASTE_HINT}`);
  }
}

/**
 * Worker 스크립트 위치. new URL('./x.js', import.meta.url) 방식이라 개발·패키징 모두에서 이 파일 옆을 가리킨다.
 * 5단계 확인 결과: 패키징본(app.asar)에서도 Worker 가 asar 안의 스크립트와 cheerio 를 그대로 읽어 동작한다(asarUnpack 불필요,
 * dist/win-unpacked/CareerDesk.exe --mcp 로 cd_capture_company_page 확인). 아래 unpacked 우선 탐색은 asarUnpack 을 쓰게 될 때를 위한 안전장치로 남겨 둔다.
 */
export function defaultWorkerUrl() {
  const url = new URL('./extractWorkerScript.js', import.meta.url);
  const p = fileURLToPath(url);
  const unpacked = p.replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2');
  if (unpacked !== p) {
    try { if (fs.existsSync(unpacked)) return pathToFileURL(unpacked); } catch { /* asar 안의 것을 그대로 쓴다 */ }
  }
  return url;
}

/**
 * fn: 'posting' | 'company' | 'fragment' | 'links'. html 과 opts 는 structured clone 으로 worker 에 간다(Date 가능).
 * 5초 안에 못 끝나면 worker 를 terminate 하고 ExtractError('EXTRACT_TIMEOUT').
 */
export function runExtract(fn, html, opts = {}, { timeoutMs = EXTRACT_TIMEOUT_MS, workerUrl, maxDepth = MAX_TAG_DEPTH } = {}) {
  const text = String(html ?? '');
  try { assertNotTooDeep(text, maxDepth); } catch (e) { return Promise.reject(e); }
  return new Promise((resolve, reject) => {
    let done = false;
    let worker;
    const finish = (settle, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      worker?.terminate().catch(() => {});
      settle(value);
    };
    const timer = setTimeout(() => {
      finish(reject, new ExtractError('EXTRACT_TIMEOUT', `페이지 분석이 ${Math.round(timeoutMs / 1000)}초 안에 끝나지 않아 중단했습니다. ${PASTE_HINT}`));
    }, timeoutMs);
    try {
      worker = new Worker(workerUrl ?? defaultWorkerUrl(), { resourceLimits: { maxOldGenerationSizeMb: WORKER_MAX_OLD_GEN_MB } });
    } catch {
      finish(reject, new ExtractError('EXTRACT_FAILED', `페이지 분석기를 시작하지 못했습니다. ${PASTE_HINT}`));
      return;
    }
    worker.once('message', (m) => {
      if (m?.ok) finish(resolve, m.value);
      else finish(reject, new ExtractError('EXTRACT_FAILED', `페이지를 분석하지 못했습니다. ${PASTE_HINT}`));
    });
    worker.once('error', () => finish(reject, new ExtractError('EXTRACT_FAILED', `페이지를 분석하지 못했습니다(메모리 부족 등). ${PASTE_HINT}`)));
    worker.once('exit', (code) => finish(reject, new ExtractError('EXTRACT_FAILED', `페이지 분석이 중간에 끝났습니다(코드 ${code}). ${PASTE_HINT}`)));
    worker.postMessage({ fn, html: text, opts });
  });
}

/** collector 가 쓰는 기본 추출기. 테스트는 같은 모양의 가짜를 주입할 수 있다. */
export const isolatedExtractor = {
  isolated: true,
  posting: (html, opts) => runExtract('posting', html, opts),
  companyPage: (html, opts) => runExtract('company', html, opts),
  links: (html, opts) => runExtract('links', html, opts),
};
