// IPC 핸들러. 모든 핸들러는 발신 프레임이 앱 파일인지, 인자 모양이 맞는지 먼저 확인한다.
import path from 'node:path';
import { isId, kindOfId } from '../core/ids.js';
import { SUPPORTED_KINDS } from '../core/store.js';
import { isInside } from '../core/fsutil.js';
import { saveConfig } from './config.js';
import { registerDocumentIpc } from './ipcDocuments.js';
import { registerAiIpc } from './ipcAi.js';
import { registerNotionIpc } from './ipcNotion.js';
import { syncApplicationDeadlines } from '../core/applications.js';

const OPENABLE_EXT = new Set(['.pdf', '.docx', '.doc', '.hwp', '.hwpx', '.md', '.txt']);
const MAX_JSON = 2_000_000;
const MAX_BODY = 1_000_000;

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

function checkKind(kind) {
  if (typeof kind !== 'string' || !SUPPORTED_KINDS.includes(kind)) throw new Error('지원하지 않는 종류입니다.');
  return kind;
}
function checkId(id) {
  if (!isId(id)) throw new Error('올바르지 않은 ID입니다.');
  return id;
}
function checkObject(v, label) {
  if (!isPlainObject(v)) throw new Error(`${label}은(는) 객체여야 합니다.`);
  if (JSON.stringify(v).length > MAX_JSON) throw new Error(`${label}이(가) 너무 큽니다.`);
  return v;
}
function checkBody(v) {
  if (v === undefined) return undefined;
  if (typeof v !== 'string' || v.length > MAX_BODY) throw new Error('본문이 올바르지 않거나 너무 깁니다.');
  return v;
}

/** 오류를 렌더러로 보낼 수 있는 형태로 바꾼다 (경로·스택 노출 없음). */
function toResult(fn) {
  return async (...args) => {
    try {
      return { ok: true, value: await fn(...args) };
    } catch (e) {
      return { ok: false, error: { code: e.code ?? 'ERROR', message: String(e.message ?? e).slice(0, 500), errors: e.errors } };
    }
  };
}

function summarize(rec) {
  return { id: rec.id, kind: rec.kind, data: rec.data, body: rec.body, contentHash: rec.contentHash };
}

// 전용 채널(내용 검증·원문 저장)로만 만들 수 있는 종류. 일반 entity:create/update 로는 만들거나 고칠 수 없다.
const DEDICATED_KINDS = new Set(['posting', 'companyPage', 'companyAnswer', 'application']);
const NO_UPDATE_KINDS = new Set(['companyPage', 'companyAnswer', 'application']);
// 서류는 제목·종류만 일반 채널로 다룬다 (원본/사본 관계는 전용 채널로만).
const DOCUMENT_CREATE_KEYS = ['kind', 'title', 'tags'];
const DOCUMENT_UPDATE_KEYS = ['title', 'tags'];
// entity:create 가 입력을 무시하고 강제하는 출처 필드.
const USER_ORIGIN = { origin: 'user', aiAgent: null, draft: false, adoptedAt: null };
const pick = (obj, keys) => Object.fromEntries(keys.filter((k) => k in obj).map((k) => [k, obj[k]]));

// 라이브러리 파일을 바꾸지 않는 요청. 이 밖의 요청 뒤에는 목록 기억(Library.invalidate)을 비운다.
const READ_ONLY_CHANNELS = new Set([
  'library:info', 'entity:list', 'entity:get', 'drafts:list', 'drafts:summary', 'activity:recent', 'settings:get', 'app:ready',
  'notion:status', 'mcp:snippets',
]);

export function registerIpc({ ipcMain, shell, getState, isAppUrl, onReady, collector, pickFile, pickFolder, clipboard, appInfo, notion, previewPdf }) {
  const secure = (channel, fn) => {
    ipcMain.handle(channel, async (event, ...args) => {
      const url = event.senderFrame?.url ?? '';
      if (!isAppUrl(url)) return { ok: false, error: { code: 'FORBIDDEN', message: '허용되지 않은 요청입니다.' } };
      try {
        return await toResult(fn)(...args);
      } finally {
        // 읽기만 하는 요청이 아니면 목록 기억을 비운다(Library 를 거치지 않고 파일을 쓰는 기능도 있어서).
        if (!READ_ONLY_CHANNELS.has(channel)) getState().library?.invalidate?.();
      }
    });
  };

  secure('library:info', async () => {
    const s = getState();
    const counts = {};
    for (const k of SUPPORTED_KINDS) counts[k] = (await s.library.list(k)).length;
    return {
      path: s.libraryPath, source: s.librarySource, configPath: s.configPath,
      counts, version: s.appVersion, platform: process.platform,
    };
  });

  secure('entity:list', async (kind) => {
    const items = await getState().library.list(checkKind(kind));
    return items.map(summarize);
  });
  secure('entity:get', async (id) => summarize(await getState().library.get(checkId(id))));
  secure('entity:create', async (kind, data, body) => {
    checkKind(kind);
    if (DEDICATED_KINDS.has(kind)) throw new Error('이 종류는 전용 저장 기능으로만 만들 수 있습니다.');
    let input = checkObject(data ?? {}, '데이터');
    if (kind === 'document') input = pick(input, DOCUMENT_CREATE_KEYS);
    // 렌더러에서 만든 것은 항상 사용자 것이다. AI 출처·초안 표시는 MCP(main)에서만 붙는다.
    input = { ...input, ...USER_ORIGIN };
    return summarize(await getState().library.create(kind, input, checkBody(body) ?? ''));
  });
  secure('entity:update', async (id, patch, opts) => {
    checkId(id);
    if (NO_UPDATE_KINDS.has(kindOfId(id))) throw new Error('이 항목은 전용 기능으로만 고칠 수 있습니다.');
    let change = checkObject(patch ?? {}, '변경 내용');
    if (kindOfId(id) === 'document') change = pick(change, DOCUMENT_UPDATE_KEYS);
    const o = isPlainObject(opts) ? opts : {};
    const baseHash = typeof o.baseHash === 'string' && /^[0-9a-f]{64}$/.test(o.baseHash) ? o.baseHash : undefined;
    const library = getState().library;
    const before = kindOfId(id) === 'posting' ? await library.get(id) : null;
    const updated = await library.update(id, change, { baseHash, body: checkBody(o.body) });
    // 공고 마감을 고치면 그 공고의 지원 기록 마감일도 따라가게 한다 (지원 현황·대시보드가 옛 날짜를 보여 주지 않도록).
    if (before) await syncApplicationDeadlines(library, id, before, updated).catch(() => {});
    return summarize(updated);
  });
  secure('entity:trash', async (id) => {
    checkId(id);
    await getState().library.trash(id);
    return true;
  });

  // ---- 수집·저장 (네트워크는 main 에서만)
  secure('posting:previewUrl', async (url) => {
    if (typeof url !== 'string' || url.length > 2000) throw new Error('주소가 올바르지 않습니다.');
    return collector.previewUrl(url);
  });
  secure('posting:previewPaste', async (input) => collector.previewPaste(checkObject(input, '붙여넣기 내용')));
  secure('posting:save', async (input) => summarize(await collector.savePosting(checkObject(input, '공고'))));
  secure('company:capturePage', async (input) => {
    const r = await collector.capturePage(checkObject(input, '요청'));
    return { page: summarize(r.page), warnings: r.warnings };
  });
  secure('company:checkCareers', async (input) => collector.checkCareers(checkObject(input, '요청')));
  secure('company:savePastedPage', async (input) => {
    const r = await collector.savePastedPage(checkObject(input, '요청'));
    return { page: summarize(r.page), warnings: r.warnings };
  });
  secure('company:saveAnswer', async (input) => summarize(await collector.saveAnswer(checkObject(input, '답'))));
  secure('role:report', async (input) => collector.roleReport(checkObject(input, '요청')));

  registerDocumentIpc({ secure, getState, pickFile, previewPdf });
  registerAiIpc({ secure, getState, shell, clipboard, pickFolder, appInfo });
  if (notion) registerNotionIpc({ secure, notion });

  secure('settings:get', async () => getState().config);
  // 라이브러리 위치는 여기서 바꿀 수 없다. main 의 폴더 선택 대화상자(settings:chooseLibrary)로만 바꾼다.
  // 노션 설정도 전용 채널(notion:*)로만 바꾼다(연결 확인 없이 DB 를 바꾸지 못하게).
  secure('settings:set', async (patch) => {
    const { libraryPath: _ignored, notion: _notion, ...rest } = checkObject(patch, '설정');
    return saveConfig(getState(), rest);
  });

  secure('shell:openExternal', async (url) => {
    if (typeof url !== 'string' || url.length > 2000) throw new Error('주소가 올바르지 않습니다.');
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('http/https 주소만 열 수 있습니다.');
    await shell.openExternal(u.href);
    return true;
  });
  secure('shell:openLibraryFile', async (relPath) => {
    if (typeof relPath !== 'string' || relPath.length > 500 || relPath.includes('\0')) throw new Error('경로가 올바르지 않습니다.');
    const root = getState().libraryPath;
    const abs = path.resolve(root, relPath);
    if (path.isAbsolute(relPath) || !isInside(root, abs) || abs === path.resolve(root)) throw new Error('라이브러리 밖의 파일은 열 수 없습니다.');
    if (!OPENABLE_EXT.has(path.extname(abs).toLowerCase())) throw new Error('열 수 없는 파일 형식입니다.');
    const err = await shell.openPath(abs);
    if (err) throw new Error(err);
    return true;
  });
  secure('shell:showLibrary', async () => {
    const err = await shell.openPath(getState().libraryPath);
    if (err) throw new Error(err);
    return true;
  });

  // 렌더러가 화면을 다 그렸다는 신호 (스모크 확인용).
  secure('app:ready', async (info) => {
    onReady?.(isPlainObject(info) ? info : {});
    return true;
  });
}

