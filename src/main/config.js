// 설정 파일(config.json) 읽기·쓰기. 위치: Library의 상위 폴더.
import fsp from 'node:fs/promises';
import path from 'node:path';
import { resolveLibraryPath, configPathFor, defaultConfigPath, isAcceptableLibraryPath } from '../core/paths.js';
import { atomicWrite, withLock } from '../core/fsutil.js';
import { DEFAULT_MAPPING, SCOPES } from '../core/notionSync.js';

export const DEFAULT_CONFIG = {
  schemaVersion: 1,
  libraryPath: null,
  crawl: { minIntervalSec: 3, blockedHosts: ['linkedin.com'] },
  aiVisibility: {
    company: true, role: true, posting: true, experience: true,
    interviewQuestion: true, document: false, application: true, inbox: true,
  },
  levelBoundaries: { entryMaxYears: 0, juniorMaxYears: 3, midMaxYears: 7 },
  // 노션 연동 설정(비밀 아님). 시크릿 토큰은 여기에 두지 않고 userData 의 암호화 파일에만 둔다.
  notion: {
    databaseUrl: '', dataSourceId: '', databaseTitle: '', mapping: { ...DEFAULT_MAPPING },
    scope: 'exclude_closed', pushNew: true, autoSync: false,
  },
};

const NOTION_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function mergeNotion(base, over) {
  const out = structuredClone(base);
  if (!over || typeof over !== 'object') return out;
  if (typeof over.databaseUrl === 'string' && over.databaseUrl.length <= 2000) out.databaseUrl = over.databaseUrl;
  if (typeof over.databaseTitle === 'string' && over.databaseTitle.length <= 300) out.databaseTitle = over.databaseTitle;
  if (typeof over.dataSourceId === 'string' && (over.dataSourceId === '' || NOTION_UUID.test(over.dataSourceId))) out.dataSourceId = over.dataSourceId;
  if (over.mapping && typeof over.mapping === 'object') {
    for (const k of Object.keys(DEFAULT_MAPPING)) {
      const v = over.mapping[k];
      if (typeof v === 'string' && v.trim().length <= 100) out.mapping[k] = v.trim();
    }
  }
  if (SCOPES.includes(over.scope)) out.scope = over.scope;
  if (typeof over.pushNew === 'boolean') out.pushNew = over.pushNew;
  if (typeof over.autoSync === 'boolean') out.autoSync = over.autoSync;
  return out;
}

export function mergeConfig(base, over) {
  const out = structuredClone(base);
  if (!over || typeof over !== 'object') return out;
  if (over.libraryPath === null || isAcceptableLibraryPath(over.libraryPath)) out.libraryPath = over.libraryPath; // 상대 경로·UNC 는 버린다
  if (over.crawl && typeof over.crawl === 'object') {
    const n = Number(over.crawl.minIntervalSec);
    if (Number.isFinite(n) && n >= 1 && n <= 600) out.crawl.minIntervalSec = n;
    if (Array.isArray(over.crawl.blockedHosts)) {
      out.crawl.blockedHosts = over.crawl.blockedHosts.filter((h) => typeof h === 'string' && h.length < 200).slice(0, 100);
    }
  }
  if (over.aiVisibility && typeof over.aiVisibility === 'object') {
    for (const k of Object.keys(out.aiVisibility)) {
      if (typeof over.aiVisibility[k] === 'boolean') out.aiVisibility[k] = over.aiVisibility[k];
    }
  }
  if (over.levelBoundaries && typeof over.levelBoundaries === 'object') {
    const lb = over.levelBoundaries;
    const a = Number(lb.entryMaxYears), b = Number(lb.juniorMaxYears), c = Number(lb.midMaxYears);
    if ([a, b, c].every((x) => Number.isInteger(x) && x >= 0 && x <= 50) && a <= b && b <= c) {
      out.levelBoundaries = { entryMaxYears: a, juniorMaxYears: b, midMaxYears: c };
    }
  }
  if (over.notion) out.notion = mergeNotion(out.notion, over.notion);
  return out;
}

async function fileExists(file) {
  try { await fsp.access(file); return true; } catch { return false; }
}

async function readJson(file) {
  try {
    return JSON.parse(await fsp.readFile(file, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    return null; // 깨진 설정은 기본값으로 시작 (파일은 건드리지 않음)
  }
}

/** 시작 시 라이브러리 경로와 설정을 정한다. */
export async function loadConfig({ argv, env }) {
  const pointer = await readJson(defaultConfigPath({ env }));
  const lib = resolveLibraryPath({ argv, env, config: pointer });
  const own = await readJson(configPathFor(lib.path));
  const config = mergeConfig(DEFAULT_CONFIG, own ?? pointer);
  return { config, libraryPath: lib.path, librarySource: lib.source, configPath: configPathFor(lib.path) };
}

// env: 기본 위치 포인터(config.json)를 찾는 데 쓴다. 테스트는 state.env 로 임시 폴더를 가리켜 실제 사용자 폴더를 건드리지 않는다.
export async function saveConfig(state, patch, { env = state.env ?? process.env } = {}) {
  const next = mergeConfig(state.config, patch);
  const libPath = path.resolve(state.libraryPath);
  await withLock(path.join(path.dirname(state.configPath), '.config.lock'), async () => {
    await atomicWrite(state.configPath, JSON.stringify(next, null, 2) + '\n', {
      tmpDir: path.join(path.dirname(state.configPath), '.tmp'),
    });
  });
  // 위치를 옮길 때: 새 위치에 설정 파일이 없으면 현재 설정 전체를 거기에도 써 둔다 (이미 있으면 그 폴더의 설정을 존중해 덮지 않는다).
  const moved = patch && typeof patch.libraryPath === 'string' && isAcceptableLibraryPath(patch.libraryPath);
  if (moved) {
    const newCfg = configPathFor(patch.libraryPath);
    if (newCfg !== state.configPath && !(await fileExists(newCfg))) {
      await withLock(path.join(path.dirname(newCfg), '.config.lock'), async () => {
        await atomicWrite(newCfg, JSON.stringify(next, null, 2) + '\n', { tmpDir: path.join(path.dirname(newCfg), '.tmp') });
      });
    }
  }
  // 기본 위치가 아닌 곳을 쓰면, 다음 실행에서 찾을 수 있게 기본 위치에 포인터를 남긴다 (--library 로 임시 지정한 경우는 제외).
  // 포인터에도 현재 설정 전체를 남긴다(기본값으로 덮으면 AI 공개 범위 같은 설정이 사라진다).
  if (state.librarySource === 'config' || moved) {
    const ptr = defaultConfigPath({ env });
    if (ptr !== state.configPath) {
      await atomicWrite(ptr, JSON.stringify({ ...next, libraryPath: next.libraryPath ?? libPath }, null, 2) + '\n', {
        tmpDir: path.join(path.dirname(ptr), '.tmp'),
      });
    }
  }
  state.config = next;
  return next;
}

/**
 * 라이브러리 경로만 알고 있을 때 그 옆의 config.json 을 읽는다 (MCP 가 도구를 부를 때마다 최신 설정을 쓰도록).
 * 앱의 loadConfig 와 같은 규칙: 라이브러리 옆 설정이 없으면 기본 위치의 포인터 설정을 쓴다. env 를 주지 않으면 포인터는 보지 않는다(테스트용).
 */
export async function readConfig(libraryPath, { env } = {}) {
  const own = await readJson(configPathFor(libraryPath));
  const pointer = own || !env ? null : await readJson(defaultConfigPath({ env }));
  return mergeConfig(DEFAULT_CONFIG, own ?? pointer);
}
