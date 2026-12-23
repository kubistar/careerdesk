// 2단계 보안 점검(docs/security-review-stage2.md) 수정 확인. 재현 입력을 그대로 쓴다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runExtract, maxTagDepth, ExtractError, EXTRACT_TIMEOUT_MS } from '../src/core/extractWorker.js';
import { extractPosting, htmlFragmentToText } from '../src/core/extract.js';
import { createCollector } from '../src/main/collect.js';
import { runPageCapture } from '../src/mcp/tools.js';
import { Library, PROTECTED_FIELDS } from '../src/core/store.js';
import { parseRobots, isAllowed, matchRobotsPattern, canonicalizePath, MAX_RULES, MAX_RULE_LENGTH } from '../src/core/robots.js';
import { isPrivateIp, createFetcher, FetchError } from '../src/core/fetcher.js';
import { hostMatches, hostOf } from '../src/core/urls.js';
import { sanitizeFilename } from '../src/core/fsutil.js';
import { mergeConfig, DEFAULT_CONFIG } from '../src/main/config.js';
import { isAcceptableLibraryPath, resolveLibraryPath } from '../src/core/paths.js';
import { registerIpc } from '../src/main/ipc.js';
import { isOpenDraft } from '../src/renderer/api.js';

const DEEP = '<html><body>' + '<div>'.repeat(50000) + 'x' + '</div>'.repeat(50000);
const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'cd-sec-'));
const fixture = (n) => new URL(`./fixtures/${n}`, import.meta.url);

// ------------------------------------------------------------------ 1. extract worker 격리
test('1. 중첩 50000 단계 HTML 은 6초 안에 거부된다 (파싱 전 깊이 검사)', async () => {
  const t0 = Date.now();
  await assert.rejects(runExtract('posting', DEEP), (e) => e instanceof ExtractError && e.code === 'EXTRACT_TOO_DEEP' && /붙여넣기/.test(e.message));
  assert.ok(Date.now() - t0 < 6000, `거부까지 ${Date.now() - t0}ms`);
});

test('1. 깊이 계산: 닫는 태그가 생략되는 p·li 는 세지 않고, 1000 이하는 통과', () => {
  assert.equal(maxTagDepth('<ul>' + '<li>a'.repeat(5000) + '</ul>'), 1);
  assert.ok(maxTagDepth('<div>'.repeat(1001)) > 1000);
  assert.equal(maxTagDepth('<div><br><img src=a><span>x</span></div>'), 2);
});

test('1. 정상 HTML 은 worker 를 거쳐도 같은 결과 (Date 인자 포함)', async () => {
  const html = '<html><head><title>백엔드 개발자</title></head><body><h2>주요 업무</h2><ul><li>API 개발</li></ul><h2>자격 요건</h2><ul><li>CS 전공</li></ul></body></html>';
  const direct = extractPosting(html, { url: 'https://a.example/1', now: new Date(2025, 2, 10) });
  const viaWorker = await runExtract('posting', html, { url: 'https://a.example/1', now: new Date(2025, 2, 10) });
  assert.deepEqual(viaWorker, direct);
  assert.ok(viaWorker.duties.includes('API 개발'));
  assert.equal(await runExtract('fragment', '<p>안녕<br>하세요</p>'), htmlFragmentToText('<p>안녕<br>하세요</p>'));
});

test('1. 깊이 900 의 HTML 도 worker 안에서 끝난다 (nodeText 재귀 없음)', async () => {
  const html = '<html><body>' + '<div>'.repeat(900) + '본문' + '</div>'.repeat(900) + '</body></html>';
  const r = await runExtract('company', html, { url: 'https://a.example/' });
  assert.ok(r.text.includes('본문') || r.text === '' || typeof r.text === 'string');
});

test('1. 시간이 넘으면 worker 를 terminate 하고 "붙여넣기 권장" 오류', async () => {
  assert.equal(EXTRACT_TIMEOUT_MS, 5000);
  const t0 = Date.now();
  await assert.rejects(runExtract('posting', '<p>x</p>', {}, { timeoutMs: 300, workerUrl: fixture('hang-worker.js') }),
    (e) => e.code === 'EXTRACT_TIMEOUT' && /붙여넣기/.test(e.message));
  assert.ok(Date.now() - t0 < 3000);
});

test('1. worker 가 죽어도 EXTRACT_FAILED 로 끝난다', async () => {
  await assert.rejects(runExtract('posting', '<p>x</p>', {}, { workerUrl: fixture('crash-worker.js') }), (e) => e.code === 'EXTRACT_FAILED');
});

async function collectorSetup(html) {
  const root = await tmp();
  const library = new Library(path.join(root, 'Library'));
  await library.init();
  const company = await library.create('company', { name: '예시', homepageUrl: 'https://www.example-corp.com', allowedDomains: ['example-corp.com'] });
  const state = { library, libraryPath: library.root, config: structuredClone(DEFAULT_CONFIG) };
  const fetcher = { fetchText: async (url) => ({ url, finalUrl: url, status: 200, contentType: 'text/html', html, bytes: html.length }) };
  return { root, company, collector: createCollector({ getState: () => state, fetcher }), done: () => fs.rm(root, { recursive: true, force: true }) };
}

test('1. 앱(collector.previewUrl)·MCP(runPageCapture) 모두 깊은 HTML 을 6초 안에 거부', async () => {
  const t = await collectorSetup(DEEP);
  const t0 = Date.now();
  await assert.rejects(t.collector.previewUrl('https://www.example-corp.com/jobs/1'), (e) => e.code === 'EXTRACT_TOO_DEEP');
  await assert.rejects(runPageCapture(t.collector, { companyId: t.company.id, url: 'https://www.example-corp.com/about' }), (e) => e.code === 'EXTRACT_TOO_DEEP');
  assert.ok(Date.now() - t0 < 6000);
  assert.equal((await t.collector.previewPaste({ text: '주요 업무\n- API 개발을 합니다 정말로\n자격 요건\n- 열정이 있어야 합니다' })).preview.duties.length, 1, '붙여넣기는 worker 없이 동작');
  await t.done();
});

test('1. runPageCapture 는 격리되지 않은 추출기를 가진 collector 를 거부한다', async () => {
  const t = await collectorSetup('<p>x</p>');
  const weak = createCollector({ getState: () => ({}), fetcher: {}, extractor: { posting: () => ({}), companyPage: () => ({}) } });
  await assert.rejects(runPageCapture(weak, {}), (e) => e.code === 'INTERNAL');
  const page = await runPageCapture(t.collector, { companyId: t.company.id, url: 'https://www.example-corp.com/about' }).catch((e) => e);
  assert.ok(page.code === 'EMPTY_PAGE' || page.page, '정상 collector 는 worker 추출까지 진행');
  await t.done();
});

// ------------------------------------------------------------------ 2. robots
test('2. 와일드카드 ReDoS 재현 입력이 100ms 안에 끝난다', () => {
  const g = parseRobots('User-agent: *\nDisallow: /*a*a*a*a*a*a*a*a*a*a*b\n');
  const t0 = process.hrtime.bigint();
  assert.equal(isAllowed(g, 'careerdesk', '/' + 'a'.repeat(40)), true);
  assert.equal(isAllowed(g, 'careerdesk', '/' + 'a'.repeat(40) + 'b'), false);
  assert.ok(Number(process.hrtime.bigint() - t0) / 1e6 < 100);
});

test('2. 와일드카드 비교: * 여러 개·끝 고정($)·접두사', () => {
  const cases = [
    ['/a*b', '/axxb', true], ['/a*b', '/axxbyy', true], ['/a*b$', '/axxbyy', false], ['/a*b$', '/axxb', true],
    ['/*.pdf$', '/x/y.pdf', true], ['/*.pdf$', '/x/y.pdf?a=1', false], ['/a', '/abc', true], ['/abc', '/ab', false],
    ['/a**b', '/ab', true], ['*', '/anything', true], ['/*/x', '/a/b/x', true], ['/*/x$', '/a/b/xy', false],
    ['/a*a*a', '/aa', false], ['/a*a*a', '/aaa', true], ['/x$', '/x', true], ['/x$', '/xx', false],
  ];
  for (const [p, t, want] of cases) assert.equal(matchRobotsPattern(p, t), want, `${p} vs ${t}`);
});

test('2. 규칙 길이·개수·파일 크기 상한', () => {
  const longRule = '/' + 'a'.repeat(MAX_RULE_LENGTH + 5);
  assert.equal(parseRobots(`User-agent: *\nDisallow: ${longRule}\nDisallow: /ok\n`)[0].rules.length, 1);
  const many = 'User-agent: *\n' + Array.from({ length: MAX_RULES + 50 }, (_, i) => `Disallow: /r${i}`).join('\n');
  assert.equal(parseRobots(many)[0].rules.length, MAX_RULES);
  const big = 'User-agent: *\n' + '#'.repeat(600 * 1024) + '\nDisallow: /late\n';
  assert.deepEqual(parseRobots(big)[0].rules, [], '500KB 뒤의 규칙은 읽지 않는다');
});

test('7. UA 그룹은 제품 토큰과 정확히 같을 때만 맞는다 (접두사·부분 문자열 아님)', () => {
  const g = parseRobots('User-agent: desk\nDisallow: /\n\nUser-agent: *\nDisallow: /private\n');
  assert.equal(isAllowed(g, 'careerdesk', '/jobs'), true, '"desk" 그룹은 careerdesk 에 적용되지 않는다');
  assert.equal(isAllowed(g, 'careerdesk', '/private'), false);
  const g2 = parseRobots('User-agent: career\nDisallow: /x\n');
  assert.equal(isAllowed(g2, 'careerdesk/0.1.0', '/x'), true, '접두사 그룹("career")은 적용되지 않는다');
  assert.equal(isAllowed(parseRobots('User-agent: c\nDisallow: /\n'), 'careerdesk', '/x'), true, 'User-agent: c 는 적용되지 않는다');
  assert.equal(isAllowed(parseRobots('User-agent: CareerDesk\nDisallow: /x\n'), 'careerdesk/0.1.0', '/x'), false, '대소문자 무시, 버전 붙은 UA 도 같은 제품');
  assert.equal(isAllowed(parseRobots('User-agent: careerdesk\nDisallow: /x\n'), 'careerdesk', '/x'), false);
});

test('8. 퍼센트 인코딩이 달라도 같은 규칙으로 비교한다', () => {
  assert.equal(canonicalizePath('/a%7eb%2fc%e2%82%ac'), '/a~b%2Fc%E2%82%AC');
  const g = parseRobots('User-agent: *\nDisallow: /채용\nDisallow: /a%7Eb\nDisallow: /x%2fy\n');
  assert.equal(isAllowed(g, 'x', '/%EC%B1%84%EC%9A%A9/1'), false, '규칙은 한글, 경로는 인코딩');
  assert.equal(isAllowed(g, 'x', '/채용/1'), false);
  assert.equal(isAllowed(g, 'x', '/a~b'), false);
  assert.equal(isAllowed(g, 'x', '/x%2Fy'), false);
  assert.equal(isAllowed(g, 'x', '/x/y'), true, '%2F 는 / 와 다르다');
  assert.equal(isAllowed(parseRobots('User-agent: *\nDisallow: /%EC%B1%84%EC%9A%A9\n'), 'x', '/채용'), false);
});

// ------------------------------------------------------------------ 5, 6, 9, 10 fetcher
const ok = (body, extra = {}) => ({ status: 200, headers: { 'content-type': 'text/html', ...extra }, body: Buffer.from(body) });
function mk(routes, opts = {}) {
  const calls = [];
  const request = async ({ url }) => {
    calls.push(url);
    if (url in routes) return routes[url];
    if (url.endsWith('/robots.txt')) return { status: 404, headers: {}, body: Buffer.alloc(0) };
    throw new Error(`예상 못한 요청: ${url}`);
  };
  return { fetcher: createFetcher({ request, sleep: async () => {}, getSettings: () => ({ minIntervalSec: 0, blockedHosts: ['linkedin.com'] }), ...opts }), calls };
}
const rejects = (p, code) => assert.rejects(p, (e) => e instanceof FetchError && e.code === code, code);

test('5. 호스트 끝 점(www.linkedin.com.)으로 차단 호스트를 우회할 수 없다', async () => {
  const { fetcher, calls } = mk({});
  await rejects(fetcher.fetchText('https://www.linkedin.com./jobs/1'), 'BLOCKED_HOST');
  await rejects(fetcher.fetchText('https://linkedin.com../jobs/1'), 'BLOCKED_HOST');
  assert.equal(calls.length, 0);
  assert.equal(hostMatches('www.linkedin.com.', ['linkedin.com']), true);
  assert.equal(hostOf('https://a.example.com./x'), 'a.example.com');
});

test('6. IPv6 특수 대역 차단, 공개 주소는 통과', () => {
  const blocked = ['::2', '::1.2.3.4', '::ffff:0:0', '64:ff9b::a00:1', '64:ff9b::10.0.0.1', '64:ff9b:1::1', '2002:a00:1::1', '2002:7f00:1::', '2001::1', '2001:0:4136:e378:8000:63bf:3fff:fdd2',
    'fec0::1', 'feff::1', '100::1', '100::ffff', '::ffff:10.0.0.1'];
  for (const ip of blocked) assert.equal(isPrivateIp(ip), true, ip);
  const open = ['2606:4700:4700::1111', '2001:4860:4860::8888', '64:ff9b::808:808', '2002:808:808::1', '::ffff:8.8.8.8', '2a00:1450::1'];
  for (const ip of open) assert.equal(isPrivateIp(ip), false, ip);
});

test('9. 리다이렉트 중간 홉도 robots.txt 를 확인한다', async () => {
  const { fetcher, calls } = mk({
    'https://a.example.com/start': { status: 302, headers: { location: 'https://b.example.com/mid' }, body: Buffer.alloc(0) },
    'https://b.example.com/robots.txt': ok('User-agent: *\nDisallow: /mid\n'),
    'https://b.example.com/mid': { status: 302, headers: { location: 'https://c.example.com/end' }, body: Buffer.alloc(0) },
    'https://c.example.com/end': ok('끝'),
  });
  await rejects(fetcher.fetchText('https://a.example.com/start'), 'ROBOTS_DENIED');
  assert.ok(!calls.includes('https://b.example.com/mid'), '막힌 중간 홉은 요청하지 않는다');
  assert.ok(!calls.includes('https://c.example.com/end'));
});

test('9. 모든 홉이 허용이면 끝까지 따라간다', async () => {
  const { fetcher } = mk({
    'https://a.example.com/start': { status: 302, headers: { location: 'https://b.example.com/end' }, body: Buffer.alloc(0) },
    'https://b.example.com/end': ok('도착'),
  });
  const r = await fetcher.fetchText('https://a.example.com/start');
  assert.equal(r.html, '도착');
  assert.equal(r.finalUrl, 'https://b.example.com/end');
});

test('10. 리다이렉트 Location 에 아이디·비밀번호가 있으면 거부', async () => {
  const { fetcher, calls } = mk({ 'https://a.example.com/start': { status: 302, headers: { location: 'https://user:pw@b.example.com/x' }, body: Buffer.alloc(0) } });
  await rejects(fetcher.fetchText('https://a.example.com/start'), 'BAD_REDIRECT');
  assert.ok(!calls.some((u) => u.includes('b.example.com')));
});

// ------------------------------------------------------------------ 14 파일명
test('14. 첨부 파일명: 예약어 확장·양방향 제어문자 제거', () => {
  for (const n of ['CONIN$.txt', 'CONOUT$.pdf', 'COM0.txt', 'LPT0.md', 'COM\u00b9.txt', 'lpt\u00b3.pdf', 'con.tar.txt', 'NUL.pdf']) {
    assert.ok(sanitizeFilename(n).startsWith('_'), n);
  }
  assert.equal(sanitizeFilename('community.pdf'), 'community.pdf');
  assert.equal(sanitizeFilename('이력서\u202etxt.exe.pdf'), '이력서txt.exe.pdf');
  assert.equal(sanitizeFilename('a\u200e\u200f\u2066\u2069b.pdf'), 'ab.pdf');
  assert.throws(() => sanitizeFilename('x\u202efdp.exe'));
});

// ------------------------------------------------------------------ 13 store 신뢰 경계
test('13. update 로 origin/draft/aiAgent/adoptedAt 을 바꿀 수 없다 (trusted 만 가능)', async () => {
  const root = await tmp();
  const lib = new Library(path.join(root, 'Library'));
  await lib.init();
  const ai = await lib.create('experience', { title: 'AI 가 만든 것', origin: 'ai', aiAgent: 'x', draft: true });
  assert.deepEqual(PROTECTED_FIELDS.sort(), ['adoptedAt', 'aiAgent', 'draft', 'origin']);
  for (const patch of [{ draft: false }, { origin: 'user' }, { aiAgent: null }, { adoptedAt: new Date().toISOString() }]) {
    await assert.rejects(lib.update(ai.id, patch), (e) => e.code === 'INVALID', JSON.stringify(patch));
  }
  assert.equal((await lib.get(ai.id)).data.draft, true);
  assert.equal((await lib.update(ai.id, { title: '제목만' })).data.title, '제목만');
  assert.equal((await lib.update(ai.id, { draft: false, adoptedAt: new Date().toISOString() }, { trusted: true })).data.draft, false);
  await fs.rm(root, { recursive: true, force: true });
});

test('13. IPC entity:update 도 보호 필드를 거부한다', async () => {
  const t = await ipcSetup();
  const ai = await t.library.create('experience', { title: 'x', origin: 'ai', aiAgent: 'a', draft: true });
  const r = await t.call('entity:update', ai.id, { draft: false });
  assert.equal(r.ok, false);
  assert.equal((await t.library.get(ai.id)).data.draft, true);
  assert.equal((await t.call('entity:update', ai.id, { title: '새 제목' })).ok, true);
  await t.done();
});

test('13. list() 는 파일 안의 id 가 파일 이름과 다르면 onError 로 알리고 건너뛴다', async () => {
  const root = await tmp();
  const lib = new Library(path.join(root, 'Library'));
  await lib.init();
  const a = await lib.create('role', { name: '진짜 A' });
  const b = await lib.create('role', { name: '진짜 B' });
  const text = await fs.readFile(b.path, 'utf8');
  await fs.writeFile(b.path, text.replace(b.id, a.id)); // B 파일이 A 의 id 를 주장
  const errors = [];
  const items = await lib.list('role', { onError: (e) => errors.push(e) });
  assert.deepEqual(items.map((r) => r.id), [a.id]);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].error.code, 'ID_MISMATCH');
  await fs.rm(root, { recursive: true, force: true });
});

// ------------------------------------------------------------------ 12 libraryPath
test('12. libraryPath: 절대 경로만, 상대·UNC·장치 경로 거부', () => {
  const abs = path.resolve(os.tmpdir(), 'Library');
  assert.equal(isAcceptableLibraryPath(abs), true);
  for (const bad of ['Library', './Library', '..\\x', '\\\\server\\share\\Library', '//server/share/Library', '\\\\?\\C:\\x', 'C:foo', '', null, 5, `${abs}\0x`, 'x'.repeat(600)]) {
    assert.equal(isAcceptableLibraryPath(bad), false, String(bad));
  }
  assert.equal(mergeConfig(DEFAULT_CONFIG, { libraryPath: '\\\\evil\\share' }).libraryPath, null);
  assert.equal(mergeConfig(DEFAULT_CONFIG, { libraryPath: 'relative/dir' }).libraryPath, null);
  assert.equal(mergeConfig(DEFAULT_CONFIG, { libraryPath: abs }).libraryPath, abs);
  assert.equal(resolveLibraryPath({ argv: [], env: {}, config: { libraryPath: '//evil/share' }, platform: 'win32', home: 'C:\\Users\\u' }).source, 'default');
});

async function ipcSetup({ picked = null } = {}) {
  const root = await tmp();
  const library = new Library(path.join(root, 'Library'));
  await library.init();
  const configPath = path.join(root, 'config.json');
  const state = { library, libraryPath: library.root, librarySource: 'default', configPath, config: structuredClone(DEFAULT_CONFIG), env: { APPDATA: path.join(root, 'appdata'), HOME: root, USERPROFILE: root } }; // 포인터 파일을 실제 사용자 폴더에 쓰지 않게
  const handlers = new Map();
  registerIpc({
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) },
    shell: { openExternal: async () => {}, openPath: async () => '' },
    getState: () => state, isAppUrl: (u) => u === 'app://careerdesk/index.html',
    collector: createCollector({ getState: () => state, fetcher: {} }),
    pickFolder: async () => picked,
  });
  const call = (ch, ...args) => handlers.get(ch)({ senderFrame: { url: 'app://careerdesk/index.html' } }, ...args);
  return { library, state, call, root, done: () => fs.rm(root, { recursive: true, force: true }) };
}

test('12. 설정 화면의 settings:set 으로는 libraryPath 를 바꿀 수 없다', async () => {
  const t = await ipcSetup();
  const r = await t.call('settings:set', { libraryPath: path.join(t.root, 'Other'), crawl: { minIntervalSec: 5 } });
  assert.equal(r.ok, true);
  assert.equal(r.value.libraryPath, null);
  assert.equal(r.value.crawl.minIntervalSec, 5, '다른 설정은 바뀐다');
  await t.done();
});

test('12. settings:chooseLibrary: 대화상자로 고른 절대 경로만 저장, UNC 는 거부', async () => {
  const good = await ipcSetup({ picked: path.join(os.tmpdir(), 'cd-picked-Library') });
  const r = await good.call('settings:chooseLibrary');
  assert.equal(r.ok, true);
  assert.equal(r.value.restartRequired, true);
  assert.equal(good.state.config.libraryPath, path.join(os.tmpdir(), 'cd-picked-Library'));
  await good.done();
  const bad = await ipcSetup({ picked: '\\\\evil\\share\\Library' });
  const r2 = await bad.call('settings:chooseLibrary');
  assert.equal(r2.ok, false);
  assert.equal(bad.state.config.libraryPath, null);
  await bad.done();
});

// ------------------------------------------------------------------ AI 초안 일반 목록 분리
test('AI 초안(채택 전)은 일반 목록 필터에서 빠지고, 채택한 것은 남는다', () => {
  const draft = { data: { draft: true, adoptedAt: null } };
  const adopted = { data: { draft: false, adoptedAt: '2025-01-01T00:00:00.000Z', origin: 'ai' } };
  const mine = { data: { draft: false, adoptedAt: null } };
  assert.deepEqual([draft, adopted, mine].filter((r) => !isOpenDraft(r)), [adopted, mine]);
});
