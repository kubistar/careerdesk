// AI 연결 스니펫(설정 화면 복사용). 실제 실행 파일 경로(process.execPath)를 넣어 만든다.
const tomlStr = (s) => (/['\n\r]/.test(s) ? JSON.stringify(s) : `'${s}'`);
const q = (s) => `"${s}"`;

/**
 * execPath: 앱 실행 파일. 설치본이면 `<exe> --mcp`, 개발 중이면 `<electron.exe> <앱 폴더> --mcp`.
 * repoRoot: 개발용 node 스니펫에 쓸 저장소 경로 (설치본에는 없을 수 있다).
 */
export function buildSnippets({ execPath, appPath, isPackaged = true, repoRoot = null }) {
  const args = isPackaged ? ['--mcp'] : [appPath, '--mcp'];
  const claudeCode = `claude mcp add --scope user careerdesk -- ${q(execPath)} ${args.map((a) => (a.startsWith('--') ? a : q(a))).join(' ')}`;
  const claudeDesktop = JSON.stringify({ mcpServers: { careerdesk: { command: execPath, args } } }, null, 2);
  const codex = ['[mcp_servers.careerdesk]', `command = ${tomlStr(execPath)}`, `args = [${args.map(tomlStr).join(', ')}]`].join('\n');
  const standalone = repoRoot ? `${repoRoot.replace(/[\\/]+$/, '')}/src/mcp/standalone.js`.replace(/\\/g, '/') : null;
  const devNode = standalone ? `claude mcp add --scope user careerdesk-dev -- node ${q(standalone)}` : null;
  return { claudeCode, claudeDesktop, codex, devNode };
}
