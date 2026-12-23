// 개발용 MCP 진입점(순수 Node): node src/mcp/standalone.js --library <경로>
// 사용자의 Node 로 실행하므로 Electron 없이 같은 서버가 뜬다.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { loadConfig } from '../main/config.js';
import { createMcpRuntime } from './server.js';

// stdout 은 MCP 전용이다. console.log 는 stderr 로 돌린다.
console.log = (...a) => console.error(...a);

const here = path.dirname(fileURLToPath(import.meta.url));
let version = '0.0.0';
try { version = JSON.parse(fs.readFileSync(path.resolve(here, '..', '..', 'package.json'), 'utf8')).version; } catch { /* 기본값 */ }

// 앱과 같은 규칙으로 라이브러리 위치를 정한다 (--library > 환경변수 > 설정 화면에서 바꾼 위치 > 기본 위치).
const state = await loadConfig({ argv: process.argv.slice(2), env: process.env });
// 테스트용: 환경변수로 시간당 쓰기 한도를 "낮출" 수는 있지만 200건보다 높일 수는 없다.
const envLimit = Number.parseInt(process.env.CAREERDESK_MCP_WRITE_LIMIT ?? '', 10);
const writeLimitPerHour = Number.isInteger(envLimit) && envLimit > 0 ? Math.min(200, envLimit) : undefined;
const runtime = createMcpRuntime({ libraryPath: state.libraryPath, version, writeLimitPerHour, env: process.env });
const handle = serveStdio(runtime.factory, { onerror: (e) => console.error('[mcp]', e?.message ?? e) });
const quit = async () => {
  try { await handle.close(); } catch { /* 이미 닫힘 */ }
  process.exit(0);
};
process.stdin.on('end', quit);
process.stdin.on('close', quit);
