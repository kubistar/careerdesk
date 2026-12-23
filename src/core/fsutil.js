// 파일 유틸: 원자적 쓰기, 안전한 경로 결합, 번호 폴더 선점, 잠금, 휴지통, 해시.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { isId } from './ids.js';

const RETRY_DELAYS = [50, 100, 200, 400, 800];
const RETRYABLE = new Set(['EPERM', 'EBUSY', 'EACCES']);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

/** 경로 조각 검증 후 root 아래 절대 경로를 돌려준다. 탈출하면 오류. */
export function safeJoin(root, ...parts) {
  if (typeof root !== 'string' || !root) throw new Error('루트 경로가 없습니다.');
  const rootAbs = path.resolve(root);
  let cur = rootAbs;
  for (const part of parts) {
    if (typeof part !== 'string' || part.length === 0) throw new Error('경로 조각이 비어 있습니다.');
    if (part.includes('\0')) throw new Error('경로에 NUL 문자가 있습니다.');
    if (path.isAbsolute(part) || path.win32.isAbsolute(part) || path.posix.isAbsolute(part)) {
      throw new Error('절대 경로는 쓸 수 없습니다.');
    }
    if (part.length > 200) throw new Error('경로 조각이 너무 깁니다.');
    // 조각 하나에 구분자나 .. 가 들어가는 것을 막는다. 하위 폴더는 조각을 나눠서 넘긴다.
    if (/[\\/]/.test(part) || part === '.' || part === '..' || /[. ]$/.test(part)) {
      throw new Error('경로 조각에 쓸 수 없는 문자가 있습니다.');
    }
    if (/^[a-zA-Z]:/.test(part)) throw new Error('드라이브 문자는 쓸 수 없습니다.');
    cur = path.resolve(cur, part);
  }
  const rel = path.relative(rootAbs, cur);
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('라이브러리 밖의 경로입니다.');
  return cur;
}

/** ID 정규식을 먼저 통과시킨 뒤 safeJoin. idIndexes: ID로 검사할 조각 위치. */
export function safeJoinWithIds(root, parts, idIndexes = []) {
  for (const i of idIndexes) {
    if (!isId(parts[i])) throw new Error('올바르지 않은 ID입니다.');
  }
  return safeJoin(root, ...parts);
}

/** abs 가 root 안(같거나 아래)인지. */
export function isInside(root, abs) {
  const rel = path.relative(path.resolve(root), path.resolve(abs));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

async function withRetry(fn) {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (!RETRYABLE.has(e.code) || i >= RETRY_DELAYS.length) throw e;
      await sleep(RETRY_DELAYS[i]);
    }
  }
}

/**
 * .tmp/ 에 쓰고 rename. tmpDir 은 대상과 같은 볼륨이어야 한다(보통 Library/.tmp).
 * data 는 문자열(UTF-8, BOM 없음) 또는 Buffer.
 */
export async function atomicWrite(target, data, { tmpDir } = {}) {
  const dir = path.dirname(target);
  const tdir = tmpDir ?? path.join(dir, '.tmp');
  await fsp.mkdir(dir, { recursive: true });
  await fsp.mkdir(tdir, { recursive: true });
  const tmp = path.join(tdir, `${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.tmp`);
  const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
  const fh = await fsp.open(tmp, 'w');
  try {
    await fh.writeFile(buf);
    await fh.sync();
  } finally {
    await fh.close();
  }
  try {
    await withRetry(() => fsp.rename(tmp, target));
  } catch (e) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
}

/**
 * parent 아래 `<prefix>NNN` (3자리 이상) 폴더를 mkdir(recursive:false)로 선점한다.
 * 번호는 이미 있는 `<prefix>NNN` 의 최댓값 + 1 부터 시작한다(중간에 휴지통으로 간 번호가 있어도 빈 자리를 다시 쓰지 않는다).
 * 동시에 부르면 mkdir 이 EEXIST 로 막아 주므로 서로 다음 번호로 넘어간다.
 */
export async function mkdirUnique(parent, prefix = 'v', { start = 1, pad = 3 } = {}) {
  await fsp.mkdir(parent, { recursive: true });
  const re = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\d+)$`);
  let max = start - 1;
  for (const n of await fsp.readdir(parent).catch(() => [])) {
    const m = re.exec(n);
    if (m && Number(m[1]) > max) max = Number(m[1]);
  }
  for (let n = max + 1; n < max + 1 + 100000; n++) {
    const name = `${prefix}${String(n).padStart(pad, '0')}`;
    const full = path.join(parent, name);
    try {
      await fsp.mkdir(full, { recursive: false });
      return { path: full, name, number: n };
    } catch (e) {
      if (e.code === 'EEXIST') continue;
      throw e;
    }
  }
  throw new Error('사용 가능한 번호를 찾지 못했습니다.');
}

/** fs.open(path,'wx') 잠금. staleMs 가 지난 잠금은 지운다. */
export async function withLock(lockPath, fn, { staleMs = 10000, timeoutMs = 15000 } = {}) {
  const start = Date.now();
  await fsp.mkdir(path.dirname(lockPath), { recursive: true });
  let handle;
  for (;;) {
    try {
      handle = await fsp.open(lockPath, 'wx');
      break;
    } catch (e) {
      // Windows 에서는 다른 프로세스가 막 지우는 중인 잠금 파일을 열면 EEXIST 대신 EPERM/EBUSY 가 난다. 잠깐 뒤 다시 시도한다.
      if (e.code !== 'EEXIST' && !RETRYABLE.has(e.code)) throw e;
      if (e.code !== 'EEXIST') {
        if (Date.now() - start > timeoutMs) throw e;
        await sleep(10 + Math.floor(Math.random() * 20));
        continue;
      }
      try {
        const st = await fsp.stat(lockPath);
        if (Date.now() - st.mtimeMs > staleMs) {
          await fsp.rm(lockPath, { force: true });
          continue;
        }
      } catch {
        continue; // 그 사이 사라짐
      }
      if (Date.now() - start > timeoutMs) throw new Error('잠금을 얻지 못했습니다.');
      await sleep(25 + Math.floor(Math.random() * 25));
    }
  }
  // 내 잠금을 구분하는 토큰. 오래 걸리는 작업 중 stale 로 오해받아 남이 잠금을 뺏었다면, 내가 끝날 때 남의 잠금을 지우지 않는다.
  const token = `${process.pid}-${crypto.randomBytes(8).toString('hex')}`;
  // 작업이 오래 걸려도 stale 로 보이지 않게 잠금 파일의 수정 시각을 주기적으로 갱신한다.
  const keepAlive = setInterval(() => {
    const now = new Date();
    fsp.utimes(lockPath, now, now).catch(() => {});
  }, Math.max(50, Math.floor(staleMs / 3)));
  keepAlive.unref?.();
  try {
    await handle.writeFile(token);
    return await fn();
  } finally {
    clearInterval(keepAlive);
    await handle.close().catch(() => {});
    try {
      if ((await fsp.readFile(lockPath, 'utf8')) === token) await fsp.rm(lockPath, { force: true });
    } catch { /* 이미 없거나 남의 잠금 */ }
  }
}

/** 파일·폴더를 Library/.trash/<YYYYMMDD>/<원래 상대경로> 로 옮긴다. 같은 이름이 있으면 숫자를 붙인다. */
export async function moveToTrash(root, abs, date = new Date()) {
  const rootAbs = path.resolve(root);
  if (!isInside(rootAbs, abs) || path.resolve(abs) === rootAbs) throw new Error('라이브러리 밖이거나 루트입니다.');
  const rel = path.relative(rootAbs, path.resolve(abs));
  if (rel.split(path.sep)[0] === '.trash') throw new Error('이미 휴지통 안에 있습니다.');
  const y = String(date.getFullYear()).padStart(4, '0');
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  let dest = path.join(rootAbs, '.trash', `${y}${m}${d}`, rel);
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  for (let i = 1; fs.existsSync(dest); i++) {
    dest = path.join(rootAbs, '.trash', `${y}${m}${d}`, `${rel}.${i}`);
  }
  await withRetry(() => fsp.rename(abs, dest));
  return dest;
}

/**
 * 파일을 지우지 않고 사본을 Library/.trash/<YYYYMMDD>/<원래 상대경로>.<tag> 로 남긴다 (AI 초안 채택 직전 원본 보관 등).
 * 같은 이름이 있으면 숫자를 붙인다. .trash 는 목록에 나오지 않는다.
 */
export async function copyToTrash(root, abs, date = new Date(), tag = 'backup') {
  const rootAbs = path.resolve(root);
  if (!isInside(rootAbs, abs) || path.resolve(abs) === rootAbs) throw new Error('라이브러리 밖이거나 루트입니다.');
  const rel = path.relative(rootAbs, path.resolve(abs));
  if (rel.split(path.sep)[0] === '.trash') throw new Error('이미 휴지통 안에 있습니다.');
  const day = `${String(date.getFullYear()).padStart(4, '0')}${String(date.getMonth() + 1).padStart(2, '0')}${String(date.getDate()).padStart(2, '0')}`;
  const base = path.join(rootAbs, '.trash', day, `${rel}.${tag}`);
  await fsp.mkdir(path.dirname(base), { recursive: true });
  let dest = base;
  for (let i = 1; ; i++) {
    try {
      await fsp.copyFile(abs, dest, fs.constants.COPYFILE_EXCL);
      return dest;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      dest = `${base}.${i}`;
    }
  }
}

// Windows 예약 장치 이름. COM0·LPT0, 위첨자(COM¹²³), CONIN$·CONOUT$ 도 포함한다.
const RESERVED = new Set([
  'con', 'prn', 'aux', 'nul', 'conin$', 'conout$', 'clock$',
  ...Array.from({ length: 10 }, (_, i) => `com${i}`),
  ...Array.from({ length: 10 }, (_, i) => `lpt${i}`),
  'com\u00b9', 'com\u00b2', 'com\u00b3', 'lpt\u00b9', 'lpt\u00b2', 'lpt\u00b3',
]);

export const ATTACH_EXTENSIONS = new Set(['.pdf', '.docx', '.doc', '.hwp', '.hwpx', '.md', '.txt']);

/** 첨부 파일명 정리. 허용 확장자가 아니면 오류. */
export function sanitizeFilename(name, { allowedExt = ATTACH_EXTENSIONS } = {}) {
  if (typeof name !== 'string') throw new Error('파일 이름이 올바르지 않습니다.');
  let base = name.split(/[\\/]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex
  base = base.replace(/[<>:"/\\|?*\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').normalize('NFC'); // 제어문자·양방향 제어문자(확장자 위장) 제거
  base = base.replace(/[. ]+$/g, '').replace(/^[. ]+/, '');
  const ext = path.extname(base).toLowerCase();
  if (!ext || !allowedExt.has(ext)) throw new Error(`허용되지 않는 파일 형식입니다: ${ext || '(확장자 없음)'}`);
  let stem = base.slice(0, base.length - ext.length).replace(/[. ]+$/g, '');
  if (!stem) stem = 'file';
  if (RESERVED.has(stem.split('.')[0].trimEnd().toLowerCase())) stem = `_${stem}`; // CON.tar.txt 처럼 첫 마디가 예약어인 경우도 포함
  if (stem.length > 120) stem = stem.slice(0, 120);
  return stem + ext;
}
