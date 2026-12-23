// 스모크용 자식 프로세스: 별도 프로세스의 standalone MCP 로 cd_add_inbox 를 한 번 부르고, 도구가 돌려준 시각을 출력한다.
// 사용: (ELECTRON_RUN_AS_NODE=1) <node 또는 electron.exe> scripts/smoke-add-inbox.js <라이브러리 폴더> <제목>
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const [library, title = '실시간 반영 확인'] = process.argv.slice(2);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [path.join(root, 'src', 'mcp', 'standalone.js'), '--library', library],
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  stderr: 'inherit',
});
const client = new Client({ name: 'smoke-agent', version: '1.0.0' });
await client.connect(transport);
const r = await client.callTool({ name: 'cd_add_inbox', arguments: { url: 'https://jobs.example.com/realtime-smoke-1', title, companyName: '실시간(주)', reason: '실시간 반영 확인용 추천', deadlineGuess: '2099-12-31' } });
const out = JSON.parse(r.content[0].text);
process.stdout.write(`ADDED ${Date.now()} ${out.id ?? 'none'}\n`);
await client.close();
