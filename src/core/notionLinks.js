// 노션 연결 기록: 공고 ID ↔ 노션 페이지 ID, 필드별 "마지막으로 맞춘 값" 스냅숏, 마지막 동기화 결과.
// 비밀이 없다(토큰은 여기에 두지 않는다). 위치: <라이브러리>/.sync/notion.json (앱이 만든 폴더이며 MCP 는 읽지 않는다).
import fsp from 'node:fs/promises';
import path from 'node:path';
import { atomicWrite, withLock } from './fsutil.js';
import { isNotionUrl } from './notionSync.js';

export const NOTION_STATE_VERSION = 1;

export const emptyState = (dataSourceId = '') => ({
  version: NOTION_STATE_VERSION, dataSourceId, links: {}, tombstones: { pages: {}, postings: {} }, lastSync: null,
});

const fileOf = (library) => path.join(library.root, '.sync', 'notion.json');

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** 파일이 없거나 깨졌으면 빈 상태. dataSourceId 가 다르면(다른 DB 로 바꿈) 빈 상태로 시작한다. */
export async function loadNotionState(library, dataSourceId = '') {
  let raw;
  try {
    raw = JSON.parse(await fsp.readFile(fileOf(library), 'utf8'));
  } catch {
    return emptyState(dataSourceId);
  }
  if (!isObj(raw) || raw.version !== NOTION_STATE_VERSION) return emptyState(dataSourceId);
  if (dataSourceId && raw.dataSourceId && raw.dataSourceId !== dataSourceId) return { ...emptyState(dataSourceId), lastSync: null };
  const st = emptyState(raw.dataSourceId || dataSourceId);
  if (isObj(raw.links)) {
    for (const [k, v] of Object.entries(raw.links)) {
      if (isObj(v) && typeof v.pageId === 'string') st.links[k] = { pageId: v.pageId, url: typeof v.url === 'string' ? v.url : '', snapshot: isObj(v.snapshot) ? v.snapshot : {}, linkedAt: v.linkedAt ?? null, syncedAt: v.syncedAt ?? null };
    }
  }
  if (isObj(raw.tombstones)) {
    st.tombstones.pages = isObj(raw.tombstones.pages) ? raw.tombstones.pages : {};
    st.tombstones.postings = isObj(raw.tombstones.postings) ? raw.tombstones.postings : {};
  }
  st.lastSync = isObj(raw.lastSync) ? raw.lastSync : null;
  return st;
}

export async function saveNotionState(library, state) {
  const file = fileOf(library);
  await withLock(path.join(library.tmpDir, 'notion-state.lock'), async () => {
    await atomicWrite(file, JSON.stringify(state, null, 2) + '\n', { tmpDir: library.tmpDir });
  });
}

/** 공고 상세 화면용: 공고 ID → 노션 페이지 주소(https 이고 노션 도메인인 것만). */
export function notionLinkUrls(state) {
  const out = {};
  for (const [postingId, l] of Object.entries(state.links ?? {})) {
    if (isNotionUrl(l.url)) out[postingId] = l.url;
  }
  return out;
}

export { isNotionUrl };

const BACKUP_KEEP = 200;
/** 노션 값으로 메모를 덮어쓰기 전에 이전 본문을 Library/.sync/notion-memo-backup.jsonl 에 남긴다(최근 200개만 유지). */
export async function backupMemo(library, { postingId, appId, body, at }) {
  const file = path.join(library.root, '.sync', 'notion-memo-backup.jsonl');
  await withLock(path.join(library.tmpDir, 'notion-memo-backup.lock'), async () => {
    let lines = [];
    try { lines = (await fsp.readFile(file, 'utf8')).split('\n').filter(Boolean); } catch { /* 처음 */ }
    lines.push(JSON.stringify({ at, postingId, appId, body }));
    await atomicWrite(file, lines.slice(-BACKUP_KEEP).join('\n') + '\n', { tmpDir: library.tmpDir });
  });
}
