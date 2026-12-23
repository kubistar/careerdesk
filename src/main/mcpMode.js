// MCP 모드: `CareerDesk --mcp` 로 실행되면 창 없이 stdin/stdout 으로 MCP 를 처리한다.
// 서버 본체(도구·프롬프트)는 src/mcp/server.js 와 같은 것을 쓴다. 여기서는 Windows 의 stdio 우회(fdStreams.js)와 시작 설정만 맡는다.
import { app } from 'electron';
import { serveStdio, StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { loadConfig } from './config.js';
import { fdReadable, fdWritable } from './fdStreams.js';
import { createMcpRuntime } from '../mcp/server.js';

export async function runMcpMode({ argv, env }) {
  // 창·단일 인스턴스 잠금 없음. stdout 은 MCP 전용이므로 console.log 는 stderr 로 돌린다.
  console.log = (...a) => console.error(...a);
  app.dock?.hide();
  app.disableHardwareAcceleration();

  // 앱과 같은 규칙으로 라이브러리 위치를 정한다 (--library > 환경변수 > 설정 화면에서 바꾼 위치 > 기본 위치).
  const state = await loadConfig({ argv, env });
  const runtime = createMcpRuntime({ libraryPath: state.libraryPath, version: app.getVersion(), env });

  await app.whenReady();
  const stdin = fdReadable(0);
  const stdout = fdWritable(1);
  const handle = serveStdio(runtime.factory, {
    transport: new StdioServerTransport(stdin, stdout),
    onerror: (e) => console.error('[mcp]', e?.message ?? e),
  });
  const quit = async () => {
    try { await handle.close(); } catch { /* 이미 닫힘 */ }
    app.quit();
  };
  stdin.on('end', quit);
  stdin.on('close', quit);
  app.on('window-all-closed', () => {}); // 창이 없어도 종료하지 않음
}
