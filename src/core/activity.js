// 활동 로그(.logs/*.jsonl). 도구 이름·ID만 적고 본문은 적지 않는다. 프로세스마다 파일을 따로 쓴다.
import fsp from 'node:fs/promises';
import path from 'node:path';
import { ymd, isId } from './ids.js';

const SAFE_AGENT = /[^\p{L}\p{N} ._:@/+-]/gu;
export const cleanAgent = (v) => (typeof v === 'string' ? v.replace(SAFE_AGENT, '').trim().slice(0, 60) : '') || null;

/** 로그 한 줄 정리: ID 모양 값만 남긴다 (본문이 섞여 들어가지 않게). */
function cleanIds(ids) {
  return [...new Set((Array.isArray(ids) ? ids : []).filter((x) => typeof x === 'string' && isId(x)))].slice(0, 20);
}

/**
 * source: 'mcp' | 'app'. mcp 는 mcp-YYYYMMDD-<pid>.jsonl, app 은 app-YYYYMMDD.jsonl.
 * log({agent, tool, ids, ok, code}) 는 실패해도 예외를 던지지 않는다.
 */
export function createActivityLog({ logsDir, source, pid = process.pid, now = () => new Date() }) {
  const fileFor = () => path.join(logsDir, source === 'mcp' ? `mcp-${ymd(now())}-${pid}.jsonl` : `app-${ymd(now())}.jsonl`);
  let ready = false;
  return {
    async log({ agent = null, tool, ids = [], ok = true, code = null } = {}) {
      try {
        if (!ready) { await fsp.mkdir(logsDir, { recursive: true }); ready = true; }
        const line = { at: now().toISOString(), source, agent: cleanAgent(agent), tool: String(tool ?? '').slice(0, 60), ids: cleanIds(ids), ok: Boolean(ok) };
        if (code) line.code = String(code).slice(0, 40);
        await fsp.appendFile(fileFor(), `${JSON.stringify(line)}\n`, 'utf8');
      } catch { /* 로그 실패는 본 작업을 막지 않는다 */ }
    },
  };
}

/** 최근 로그(앱·MCP 합쳐서 최신순). 깨진 줄은 건너뛴다. */
export async function readRecentActivity(logsDir, { limit = 20, source } = {}) {
  let names = [];
  try { names = await fsp.readdir(logsDir); } catch { return []; }
  // 파일 이름의 날짜(YYYYMMDD)가 최근인 것부터 읽는다. 접두사(app/mcp)나 pid 순서가 아니라 날짜로 자른다.
  const dateOf = (n) => /-(\d{8})(?:-\d+)?\.jsonl$/.exec(n)[1];
  const files = names
    .filter((n) => /^(app|mcp)-\d{8}(-\d+)?\.jsonl$/.test(n) && (!source || n.startsWith(`${source}-`)))
    .sort((a, b) => (dateOf(a) < dateOf(b) ? 1 : dateOf(a) > dateOf(b) ? -1 : a < b ? -1 : 1));
  const out = [];
  let scanned = 0;
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    // 같은 날짜의 파일은 한꺼번에 읽는다(프로세스마다 파일이 따로라서). 이미 limit 줄을 모았고 더 오래된 날짜가 나오면 멈춘다.
    if (i > 0 && out.length >= limit && dateOf(f) !== dateOf(files[i - 1])) break;
    if (++scanned > 500) break;
    let text = '';
    try { text = await fsp.readFile(path.join(logsDir, f), 'utf8'); } catch { continue; }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        const e = JSON.parse(line);
        if (e && typeof e.at === 'string' && typeof e.tool === 'string') out.push({ at: e.at, source: e.source === 'mcp' ? 'mcp' : 'app', agent: e.agent ?? null, tool: e.tool, ids: cleanIds(e.ids), ok: e.ok !== false, code: e.code ?? null });
      } catch { /* 건너뜀 */ }
    }
  }
  out.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  return out.slice(0, limit);
}

