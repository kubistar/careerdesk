// 노션 통합 시크릿 보관. Electron safeStorage(OS 키체인/DPAPI)로 암호화해 userData 아래 별도 파일에 둔다.
// config.json·라이브러리 폴더에는 절대 쓰지 않는다. 렌더러에는 토큰을 돌려주지 않는다(연결 여부만).
import fsp from 'node:fs/promises';
import path from 'node:path';
import { atomicWrite } from '../../core/fsutil.js';

const FILE_NAME = 'notion-token.json';
const BINDING_NAME = 'notion-binding.json';

export class TokenStoreError extends Error {
  constructor(message, code = 'TOKEN_STORE') {
    super(message);
    this.code = code;
  }
}

/** 붙여 넣은 시크릿의 모양 검사(길이·문자). 내용은 오류 메시지에 싣지 않는다. */
export function validateTokenShape(raw) {
  const t = typeof raw === 'string' ? raw.trim() : '';
  if (!t) throw new TokenStoreError('시크릿을 붙여 넣으세요.', 'TOKEN_EMPTY');
  if (t.length < 20 || t.length > 400 || !/^[A-Za-z0-9_\-.]+$/.test(t)) {
    throw new TokenStoreError('시크릿 형식이 올바르지 않습니다. 노션 내부 통합의 "내부 통합 시크릿"을 그대로 복사하세요.', 'TOKEN_SHAPE');
  }
  return t;
}

/**
 * safeStorage: Electron 의 safeStorage 와 같은 모양({isEncryptionAvailable, encryptString, decryptString, getSelectedStorageBackend?}).
 * dir: 보통 app.getPath('userData').
 */
export function createTokenStore({ safeStorage, dir }) {
  if (!dir) throw new Error('저장 폴더가 필요합니다.');
  const file = path.join(dir, FILE_NAME);
  const bindingFile = path.join(dir, BINDING_NAME);

  // Electron 45 는 동기 API 를 지원 중단했다. 비동기 API(isAsyncEncryptionAvailable 등)가 있으면 그것을, 없으면(테스트용 가짜) 동기 API 를 쓴다.
  const hasAsync = () => Boolean(safeStorage) && typeof safeStorage.isAsyncEncryptionAvailable === 'function';
  const unavailableReason = async () => {
    if (!safeStorage || (!hasAsync() && typeof safeStorage.isEncryptionAvailable !== 'function')) return '이 환경에서는 안전한 저장소(safeStorage)를 쓸 수 없습니다.';
    let ok = false;
    try { ok = hasAsync() ? await safeStorage.isAsyncEncryptionAvailable() : safeStorage.isEncryptionAvailable(); } catch { ok = false; }
    if (!ok) return '이 컴퓨터의 안전한 저장소(Windows 사용자 암호화·macOS 키체인 등)를 쓸 수 없어 시크릿을 저장하지 않습니다.';
    // 리눅스에서 키링이 없으면 평문과 다름없는 backend 가 선택된다.
    try {
      if (typeof safeStorage.getSelectedStorageBackend === 'function' && safeStorage.getSelectedStorageBackend() === 'basic_text') {
        return '안전한 키 저장소가 없어(basic_text) 시크릿을 저장하지 않습니다.';
      }
    } catch { /* 무시 */ }
    return null;
  };

  async function readEncrypted() {
    try {
      const j = JSON.parse(await fsp.readFile(file, 'utf8'));
      return j && j.v === 1 && typeof j.enc === 'string' ? Buffer.from(j.enc, 'base64') : null;
    } catch { return null; }
  }

  return {
    file,
    /** 렌더러에 보여 줄 수 있는 상태만. */
    async status() {
      const reason = await unavailableReason();
      return { available: reason === null, reason, connected: (await readEncrypted()) !== null };
    },
    async set(raw) {
      const token = validateTokenShape(raw);
      const reason = await unavailableReason();
      if (reason) throw new TokenStoreError(reason, 'TOKEN_UNAVAILABLE');
      const enc = hasAsync() ? await safeStorage.encryptStringAsync(token) : safeStorage.encryptString(token);
      await atomicWrite(file, JSON.stringify({ v: 1, enc: Buffer.from(enc).toString('base64') }) + '\n', { tmpDir: path.join(dir, '.tmp') });
    },
    /** main 안에서만 쓴다(IPC 로 내보내지 않는다). 없거나 복호화 실패면 null. */
    async get() {
      const buf = await readEncrypted();
      if (!buf || (await unavailableReason())) return null;
      try {
        if (!hasAsync()) return safeStorage.decryptString(buf);
        const r = await safeStorage.decryptStringAsync(buf);
        return typeof r?.result === 'string' ? r.result : null;
      } catch { return null; }
    },
    /** 연결 확인으로 검증한 데이터 소스 ID 를 토큰과 같은 곳에 묶어 둔다(비밀 아님). config.json 의 값이 바뀌었는지 가려내는 데 쓴다. */
    async bind(dataSourceId) {
      await atomicWrite(bindingFile, JSON.stringify({ v: 1, dataSourceId }) + '\n', { tmpDir: path.join(dir, '.tmp') });
    },
    async bound() {
      try {
        const j = JSON.parse(await fsp.readFile(bindingFile, 'utf8'));
        return j && j.v === 1 && typeof j.dataSourceId === 'string' ? j.dataSourceId : null;
      } catch { return null; }
    },
    async clear() {
      await fsp.rm(file, { force: true });
      await fsp.rm(bindingFile, { force: true });
      // 저장 중 남았을 수 있는 임시 파일(.tmp)도 정리한다.
      try {
        for (const n of await fsp.readdir(path.join(dir, '.tmp'))) if (n.endsWith('.tmp')) await fsp.rm(path.join(dir, '.tmp', n), { force: true });
      } catch { /* 폴더가 없으면 건너뜀 */ }
    },
  };
}
