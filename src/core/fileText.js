// 첨부 파일에서 글자만 뽑는다(버전 비교용). PDF 는 pdf.js 로, md·txt 는 그대로 읽는다. 그 밖(docx·hwp)은 지원하지 않는다.
// 결과는 파일 내용의 sha256 으로 <라이브러리>/.cache/text/ 에 저장해 두고 다시 쓴다(버전 폴더는 건드리지 않음, 폴더 감시 대상도 아님).
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { atomicWrite } from './fsutil.js';

export const TEXT_EXTENSIONS = new Set(['.pdf', '.md', '.txt']);
export const MAX_TEXT_CHARS = 300_000;
export const MAX_PDF_PAGES = 100;
const PDF_TIMEOUT_MS = 20_000;
const CACHE_VERSION = 1;

export class UnsupportedFileError extends Error {
  constructor(name) { super(`"${name}"은(는) 글자를 뽑을 수 없는 형식입니다. PDF·md·txt 만 비교할 수 있습니다.`); this.code = 'UNSUPPORTED'; }
}

const cacheDir = (library) => path.join(library.root, '.cache', 'text');

/**
 * PDF 바이트 → 글자. 페이지마다 줄을 다시 만든다(같은 줄 높이의 조각은 이어 붙이고, 줄이 바뀌면 줄바꿈).
 * 반환 {text, pages, truncated}. 암호가 걸렸거나 깨진 PDF 는 오류.
 */
export async function pdfToText(bytes, { maxPages = MAX_PDF_PAGES, timeoutMs = PDF_TIMEOUT_MS } = {}) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const cMapDir = await cMapPath();
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes), isEvalSupported: false, disableFontFace: true, useSystemFonts: false, stopAtErrors: false,
    cMapUrl: cMapDir ?? undefined, cMapPacked: true, verbosity: 0,
  });
  let timer;
  const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('PDF 글자를 뽑는 데 너무 오래 걸립니다.')), timeoutMs); });
  try {
    const run = (async () => {
      const doc = await task.promise;
      const pages = Math.min(doc.numPages, maxPages);
      const out = [];
      let total = 0;
      for (let i = 1; i <= pages; i++) {
        const page = await doc.getPage(i);
        const tc = await page.getTextContent();
        const lines = [];
        let line = ''; let lastY = null;
        for (const it of tc.items) {
          if (typeof it.str !== 'string') continue;
          const y = Array.isArray(it.transform) ? Math.round(it.transform[5]) : lastY;
          if (lastY !== null && y !== null && Math.abs(y - lastY) > 2) { lines.push(line); line = ''; }
          line += it.str;
          if (it.hasEOL) { lines.push(line); line = ''; lastY = null; continue; }
          lastY = y;
        }
        if (line) lines.push(line);
        page.cleanup();
        const text = lines.map((l) => l.replace(/[ \t\u00a0]+/g, ' ').trim()).filter((l, k, arr) => l || (k > 0 && arr[k - 1])).join('\n').trim();
        out.push(text);
        total += text.length;
        if (total > MAX_TEXT_CHARS) break;
      }
      await doc.cleanup?.();
      let text = out.join('\n\n');
      const truncated = text.length > MAX_TEXT_CHARS || doc.numPages > maxPages;
      if (text.length > MAX_TEXT_CHARS) text = text.slice(0, MAX_TEXT_CHARS);
      return { text, pages: doc.numPages, truncated };
    })();
    return await Promise.race([run, timeout]);
  } catch (e) {
    if (e?.name === 'PasswordException') throw new Error('암호가 걸린 PDF 라 글자를 읽을 수 없습니다.');
    if (e?.name === 'InvalidPDFException') throw new Error('PDF 파일이 깨졌거나 PDF 가 아닙니다.');
    throw e;
  } finally {
    clearTimeout(timer);
    task.destroy?.().catch?.(() => {});
  }
}

/** 한글 같은 CID 글꼴 PDF 에 필요한 cmaps 폴더(Node 에서는 파일 경로, 끝에 구분자). 없으면 null. */
let cMapCache;
async function cMapPath() {
  if (cMapCache !== undefined) return cMapCache;
  try {
    const pkg = fileURLToPath(import.meta.resolve('pdfjs-dist/package.json'));
    const dir = `${path.join(path.dirname(pkg), 'cmaps').split(path.sep).join('/')}/`;
    cMapCache = (await fsp.stat(dir)).isDirectory() ? dir : null;
  } catch { cMapCache = null; }
  return cMapCache;
}

/**
 * 라이브러리 안 파일의 글자. absPath 는 호출하는 쪽이 라이브러리 안인지 확인한 경로.
 * 반환 {text, pages?, truncated, cached}.
 */
export async function fileText(library, absPath, { name = path.basename(absPath) } = {}) {
  const ext = path.extname(name).toLowerCase();
  if (!TEXT_EXTENSIONS.has(ext)) throw new UnsupportedFileError(name);
  const bytes = await fsp.readFile(absPath);
  const sha = crypto.createHash('sha256').update(bytes).digest('hex');
  const cachePath = path.join(cacheDir(library), `${sha}.json`);
  try {
    const hit = JSON.parse(await fsp.readFile(cachePath, 'utf8'));
    if (hit?.v === CACHE_VERSION && typeof hit.text === 'string') return { text: hit.text, pages: hit.pages ?? null, truncated: Boolean(hit.truncated), cached: true };
  } catch { /* 없거나 깨진 캐시는 다시 만든다 */ }
  let r;
  if (ext === '.pdf') r = await pdfToText(bytes);
  else {
    let text = bytes.toString('utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    const truncated = text.length > MAX_TEXT_CHARS;
    if (truncated) text = text.slice(0, MAX_TEXT_CHARS);
    r = { text, pages: null, truncated };
  }
  try {
    await fsp.mkdir(cacheDir(library), { recursive: true });
    await atomicWrite(cachePath, JSON.stringify({ v: CACHE_VERSION, ...r }), { tmpDir: library.tmpDir });
  } catch { /* 캐시 저장 실패는 무시 */ }
  return { ...r, cached: false };
}
