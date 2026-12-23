// 추천함·AI 초안·설정·활동 기록 IPC. ipc.js 의 secure() 래퍼를 받아 쓴다 (발신 프레임 검사는 거기서 한다).
import { isId } from '../core/ids.js';
import { listDrafts, draftSummary, adoptDraft, dismissDraft, acceptInbox, markInboxAccepted, dismissInbox, changedDraftFields } from '../core/drafts.js';
import { addInboxItem } from '../core/inbox.js';
import { createActivityLog, readRecentActivity } from '../core/activity.js';
import { saveConfig } from './config.js';
import { isAcceptableLibraryPath } from '../core/paths.js';
import { buildSnippets } from './snippets.js';

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const summarize = (rec) => ({ id: rec.id, kind: rec.kind, data: rec.data, body: rec.body, contentHash: rec.contentHash });
const SNIPPET_KEYS = ['claudeCode', 'claudeDesktop', 'codex', 'devNode'];

export function registerAiIpc({ secure, getState, shell, clipboard, pickFolder, appInfo = {} }) {
  const lib = () => getState().library;
  let appLog = null;
  const log = (tool, ids = []) => {
    appLog ??= createActivityLog({ logsDir: lib().logsDir, source: 'app' });
    return appLog.log({ tool, ids });
  };
  const checkId = (id, prefix) => {
    if (!isId(id, prefix)) throw new Error('올바르지 않은 ID입니다.');
    return id;
  };

  secure('drafts:list', async () => {
    const items = await listDrafts(lib());
    const out = [];
    for (const d of items) {
      let original = null;
      if (d.draftFor) { try { original = summarize(await lib().get(d.draftFor)); } catch { original = null; } }
      // changedFields: 원본에 옮길 값이 있는 필드(초안 값이 비어 있지 않고 원본과 다르며 기본값이 아닌 것). 화면의 기본 체크 대상으로 쓴다.
      out.push({ ...d, original, changedFields: original ? changedDraftFields(d, original) : [] });
    }
    return out;
  });
  secure('drafts:summary', async () => draftSummary(lib()));

  secure('draft:adopt', async (id, opts) => {
    checkId(id);
    const o = isPlainObject(opts) ? opts : {};
    const fields = Array.isArray(o.fields) && o.fields.length <= 30 && o.fields.every((f) => typeof f === 'string' && f.length < 40) ? o.fields : undefined;
    const r = await adoptDraft(lib(), id, { fields });
    await log('draft.adopt', [id, r.copiedInto, r.mergedInto]);
    return r;
  });
  secure('draft:dismiss', async (id) => {
    const r = await dismissDraft(lib(), checkId(id));
    await log('draft.dismiss', [id]);
    return r;
  });

  secure('inbox:accept', async (id, postingId) => {
    checkId(id, 'inb');
    if (postingId === undefined || postingId === null) {
      const posting = await acceptInbox(lib(), id);
      await log('inbox.accept', [id, posting.id]);
      return summarize(posting);
    }
    const rec = await markInboxAccepted(lib(), id, checkId(postingId, 'pst'));
    await log('inbox.accept', [id, postingId]);
    return summarize(rec);
  });
  // 회사 상세의 "채용 페이지 확인" 후보 링크를 사용자가 직접 골라 추천함에 넣는다. 일반 entity:create 대신 core 의
  // 정규화·중복 검사(addInboxItem)를 거치고, 출처는 사용자(origin:user)로 고정된다. 반환: {id} 또는 {duplicateOf:{kind,id}}.
  secure('inbox:addCandidate', async (input) => {
    if (!isPlainObject(input)) throw new Error('요청은 객체여야 합니다.');
    const companyId = checkId(input.companyId, 'cmp');
    if (typeof input.url !== 'string' || input.url.length > 2000) throw new Error('주소가 올바르지 않습니다.');
    const company = await lib().get(companyId);
    const title = typeof input.text === 'string' && input.text.trim() ? input.text : input.url;
    const r = await addInboxItem(lib(), {
      url: input.url, title, companyName: company.data.name, companyId, reason: '채용 페이지에서 직접 고른 링크',
    }, { agent: null, origin: 'user' });
    if (r.id) await log('inbox.addCandidate', [r.id, companyId]);
    return r;
  });
  secure('inbox:dismiss', async (id) => {
    const rec = await dismissInbox(lib(), checkId(id, 'inb'));
    await log('inbox.dismiss', [id]);
    return summarize(rec);
  });

  secure('activity:recent', async (limit) => {
    const n = Number.isInteger(limit) && limit > 0 && limit <= 100 ? limit : 20;
    return readRecentActivity(lib().logsDir, { limit: n });
  });

  secure('mcp:snippets', async () => buildSnippets({ ...appInfo, repoRoot: appInfo.repoRoot ?? null }));
  secure('mcp:copySnippet', async (key) => {
    if (typeof key !== 'string' || !SNIPPET_KEYS.includes(key)) throw new Error('알 수 없는 스니펫입니다.');
    const text = buildSnippets({ ...appInfo, repoRoot: appInfo.repoRoot ?? null })[key];
    if (!text) throw new Error('이 환경에서는 쓸 수 없는 스니펫입니다.');
    if (!clipboard) throw new Error('클립보드를 쓸 수 없습니다.');
    clipboard.writeText(text);
    return true;
  });

  secure('shell:showTrash', async () => {
    const dir = lib().trashDir;
    const { mkdir } = await import('node:fs/promises');
    await mkdir(dir, { recursive: true });
    const err = await shell.openPath(dir);
    if (err) throw new Error(err);
    return true;
  });

  // 라이브러리 위치 변경: 폴더를 고르면 설정 파일에 저장한다. 다음에 앱을 켤 때부터 적용된다 (실행 중 폴더를 바꾸지 않음).
  secure('settings:chooseLibrary', async () => {
    if (typeof pickFolder !== 'function') throw new Error('폴더 선택을 쓸 수 없습니다.');
    const picked = await pickFolder();
    if (!picked) return null;
    if (!isAcceptableLibraryPath(picked)) throw new Error('이 폴더는 라이브러리로 쓸 수 없습니다. 내 컴퓨터의 폴더(네트워크 경로 제외)를 고르세요.');
    const s = getState();
    await saveConfig(s, { libraryPath: picked });
    await log('settings.library');
    return { libraryPath: picked, restartRequired: true, overridden: s.librarySource === 'argv' || s.librarySource === 'env' };
  });
}
