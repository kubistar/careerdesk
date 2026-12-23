// 실제 인터넷 요청은 하지 않는다. 요청 함수는 가짜로 주입하고, nodeRequest 의 시간·크기 제한만 루프백(127.0.0.1) 서버로 확인한다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import { createFetcher, isPrivateIp, assertPublicHostname, createLookup, nodeRequest, FetchError, decodeBody } from '../src/core/fetcher.js';

const ok = (body, extra = {}) => ({ status: 200, headers: { 'content-type': 'text/html; charset=utf-8', ...extra }, body: Buffer.from(body) });
const robots404 = { status: 404, headers: {}, body: Buffer.alloc(0) };

/** routes: {url: response | fn}. robots.txt 는 기본 404. calls 에 요청 URL 이 쌓인다. */
function fake(routes = {}) {
  const calls = [];
  const headersSeen = [];
  const request = async ({ url, headers }) => {
    calls.push(url);
    headersSeen.push(headers);
    if (url in routes) { const r = routes[url]; return typeof r === 'function' ? r(url) : r; }
    if (url.endsWith('/robots.txt')) return robots404;
    throw new Error(`예상 못한 요청: ${url}`);
  };
  return { request, calls, headersSeen };
}
const mk = (routes, opts = {}) => {
  const f = fake(routes);
  let t = 0;
  const sleeps = [];
  const fetcher = createFetcher({
    request: f.request, now: () => t, sleep: async (ms) => { sleeps.push(ms); t += ms; },
    getSettings: () => ({ minIntervalSec: 3, blockedHosts: ['linkedin.com'] }), ...opts,
  });
  return { fetcher, ...f, sleeps };
};
const rejects = (p, code) => assert.rejects(p, (e) => e instanceof FetchError && e.code === code, `기대한 오류 코드 ${code}`);

test('isPrivateIp: 사설·루프백·링크로컬·메타데이터·IPv6', () => {
  for (const ip of ['127.0.0.1', '127.1.2.3', '10.0.0.5', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '0.0.0.0', '100.64.0.1',
    '::1', '::', 'fc00::1', 'fd12:3456::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:7f00:1', '224.0.0.1', 'ff02::1', 'garbage']) {
    assert.equal(isPrivateIp(ip), true, ip);
  }
  for (const ip of ['8.8.8.8', '1.1.1.1', '172.15.0.1', '172.32.0.1', '203.0.113.5', '2606:4700:4700::1111', '::ffff:8.8.8.8']) {
    assert.equal(isPrivateIp(ip), false, ip);
  }
});

test('assertPublicHostname: localhost·내부 이름 거부', () => {
  for (const h of ['localhost', 'LOCALHOST', 'a.localhost', 'printer.local', 'db.internal', 'intranet', '127.0.0.1', '[::1]', '::1']) {
    assert.throws(() => assertPublicHostname(h), (e) => e.code === 'PRIVATE_ADDRESS', h);
  }
  assert.doesNotThrow(() => assertPublicHostname('example.com'));
  assert.doesNotThrow(() => assertPublicHostname('8.8.8.8'));
});

test('차단 대상은 요청 함수를 아예 부르지 않는다', async () => {
  const urls = ['http://localhost/x', 'http://127.0.0.1/x', 'http://10.1.2.3/x', 'http://169.254.169.254/latest/meta-data/', 'http://[::1]/x',
    'http://192.168.0.1/', 'http://0.0.0.0/', 'http://2130706433/', 'http://0x7f.1/', 'http://[::ffff:127.0.0.1]/'];
  for (const u of urls) {
    const { fetcher, calls } = mk();
    await rejects(fetcher.fetchText(u), 'PRIVATE_ADDRESS');
    assert.equal(calls.length, 0, u);
  }
});

test('file:, ftp:, javascript:, data: 는 거부', async () => {
  for (const u of ['file:///C:/Windows/win.ini', 'ftp://a.com/x', 'javascript:alert(1)', 'data:text/html,hi', 'not a url', '']) {
    const { fetcher, calls } = mk();
    await rejects(fetcher.fetchText(u), 'BAD_SCHEME');
    assert.equal(calls.length, 0);
  }
});

test('리다이렉트로 사설망·메타데이터 주소로 가면 막는다', async () => {
  for (const target of ['http://169.254.169.254/latest/meta-data/', 'http://127.0.0.1:8080/admin', 'http://10.0.0.1/', 'http://localhost/']) {
    const { fetcher, calls } = mk({ 'https://good.example.com/a': { status: 302, headers: { location: target }, body: Buffer.alloc(0) } });
    await rejects(fetcher.fetchText('https://good.example.com/a'), 'PRIVATE_ADDRESS');
    assert.ok(!calls.includes(target), '내부 주소로 요청이 나가면 안 된다');
  }
});

test('상대 경로 리다이렉트를 따라가고 finalUrl 을 돌려준다', async () => {
  const { fetcher } = mk({
    'https://a.example.com/old': { status: 301, headers: { location: '/new?x=1' }, body: Buffer.alloc(0) },
    'https://a.example.com/new?x=1': ok('<p>끝</p>'),
  });
  const r = await fetcher.fetchText('https://a.example.com/old');
  assert.equal(r.finalUrl, 'https://a.example.com/new?x=1');
  assert.equal(r.html, '<p>끝</p>');
});

test('리다이렉트는 최대 5회', async () => {
  const routes = {};
  for (let i = 0; i < 10; i++) routes[`https://a.example.com/${i}`] = { status: 302, headers: { location: `/${i + 1}` }, body: Buffer.alloc(0) };
  const { fetcher } = mk(routes);
  await rejects(fetcher.fetchText('https://a.example.com/0'), 'TOO_MANY_REDIRECTS');
  const five = {};
  for (let i = 0; i < 5; i++) five[`https://a.example.com/${i}`] = { status: 302, headers: { location: `/${i + 1}` }, body: Buffer.alloc(0) };
  five['https://a.example.com/5'] = ok('도착');
  const r = await mk(five).fetcher.fetchText('https://a.example.com/0');
  assert.equal(r.html, '도착');
});

test('hostFilter: 리다이렉트로 허용 도메인을 벗어나면 거부', async () => {
  const { fetcher, calls } = mk({ 'https://a.example.com/x': { status: 302, headers: { location: 'https://other.com/y' }, body: Buffer.alloc(0) } });
  await rejects(fetcher.fetchText('https://a.example.com/x', { hostFilter: (u) => new URL(u).hostname.endsWith('example.com') }), 'DOMAIN_NOT_ALLOWED');
  assert.ok(!calls.includes('https://other.com/y'));
});

test('차단 호스트(linkedin.com 과 하위 도메인)는 붙여넣기 안내', async () => {
  for (const u of ['https://www.linkedin.com/jobs/view/1', 'https://kr.linkedin.com/x', 'https://linkedin.com/']) {
    const { fetcher, calls } = mk();
    await assert.rejects(fetcher.fetchText(u), (e) => e.code === 'BLOCKED_HOST' && e.message.includes('붙여넣기'));
    assert.equal(calls.length, 0);
  }
  const { fetcher } = mk({ 'https://notlinkedin.com/': ok('x') });
  assert.equal((await fetcher.fetchText('https://notlinkedin.com/')).html, 'x');
});

test('크기 제한: 3MB 초과 거부, 작은 제한 설정도 적용', async () => {
  const big = Buffer.alloc(3 * 1024 * 1024 + 1, 97);
  await rejects(mk({ 'https://a.example.com/': { status: 200, headers: {}, body: big } }).fetcher.fetchText('https://a.example.com/'), 'TOO_LARGE');
  await rejects(mk({ 'https://a.example.com/': ok('x'.repeat(200)) }, { maxBytes: 100 }).fetcher.fetchText('https://a.example.com/'), 'TOO_LARGE');
});

test('호스트별 최소 간격: 같은 호스트는 대기, 다른 호스트는 즉시', async () => {
  const { fetcher, sleeps } = mk({ 'https://a.example.com/1': ok('1'), 'https://a.example.com/2': ok('2'), 'https://a.example.com/3': ok('3'), 'https://b.example.com/1': ok('b') });
  await fetcher.fetchText('https://a.example.com/1', { ignoreRobots: true });
  assert.deepEqual(sleeps, []);
  await fetcher.fetchText('https://a.example.com/2', { ignoreRobots: true });
  assert.deepEqual(sleeps, [3000]);
  await fetcher.fetchText('https://a.example.com/3', { ignoreRobots: true });
  assert.deepEqual(sleeps, [3000, 3000]);
  await fetcher.fetchText('https://b.example.com/1', { ignoreRobots: true });
  assert.deepEqual(sleeps, [3000, 3000]);
});

test('동시에 같은 호스트를 불러도 줄을 세운다', async () => {
  const routes = {};
  for (let i = 0; i < 3; i++) routes[`https://a.example.com/${i}`] = ok(String(i));
  const { fetcher, sleeps } = mk(routes);
  await Promise.all([0, 1, 2].map((i) => fetcher.fetchText(`https://a.example.com/${i}`, { ignoreRobots: true })));
  assert.equal(sleeps.length, 2);
  assert.equal(sleeps.reduce((a, b) => a + b, 0), 6000); // 세 요청이 0·3·6초에 나간 셈
});

test('설정의 간격 값을 따른다', async () => {
  const { fetcher, sleeps } = mk({ 'https://a.example.com/1': ok('1'), 'https://a.example.com/2': ok('2') }, { getSettings: () => ({ minIntervalSec: 10, blockedHosts: [] }) });
  await fetcher.fetchText('https://a.example.com/1', { ignoreRobots: true });
  await fetcher.fetchText('https://a.example.com/2', { ignoreRobots: true });
  assert.deepEqual(sleeps, [10000]);
});

test('robots.txt: Disallow 면 거부, 5xx 면 거부, 404 면 허용', async () => {
  const deny = mk({ 'https://a.example.com/robots.txt': ok('User-agent: *\nDisallow: /jobs\n'), 'https://a.example.com/jobs/1': ok('x') });
  await rejects(deny.fetcher.fetchText('https://a.example.com/jobs/1'), 'ROBOTS_DENIED');
  assert.ok(!deny.calls.includes('https://a.example.com/jobs/1'));
  const err5 = mk({ 'https://a.example.com/robots.txt': { status: 503, headers: {}, body: Buffer.alloc(0) }, 'https://a.example.com/x': ok('x') });
  await rejects(err5.fetcher.fetchText('https://a.example.com/x'), 'ROBOTS_DENIED');
  const allow = mk({ 'https://a.example.com/x': ok('x') });
  assert.equal((await allow.fetcher.fetchText('https://a.example.com/x')).html, 'x');
});

test('robots.txt 는 호스트당 한 번만 가져온다(캐시)', async () => {
  const { fetcher, calls } = mk({ 'https://a.example.com/1': ok('1'), 'https://a.example.com/2': ok('2') });
  await fetcher.fetchText('https://a.example.com/1');
  await fetcher.fetchText('https://a.example.com/2');
  assert.equal(calls.filter((u) => u.endsWith('/robots.txt')).length, 1);
});

test('User-Agent 헤더와 HTTP 오류·비텍스트 응답 처리', async () => {
  const a = mk({ 'https://a.example.com/x': ok('x') }, { userAgent: 'CareerDesk/9.9' });
  await a.fetcher.fetchText('https://a.example.com/x');
  assert.ok(a.headersSeen.every((h) => h['User-Agent'] === 'CareerDesk/9.9'));
  await rejects(mk({ 'https://a.example.com/x': { status: 404, headers: {}, body: Buffer.from('no') } }).fetcher.fetchText('https://a.example.com/x'), 'HTTP_ERROR');
  await rejects(mk({ 'https://a.example.com/x': { status: 200, headers: { 'content-type': 'application/pdf' }, body: Buffer.from('%PDF') } }).fetcher.fetchText('https://a.example.com/x'), 'NOT_TEXT');
});

test('EUC-KR 응답을 헤더·meta charset 으로 디코딩', async () => {
  const buf = fs.readFileSync(new URL('./fixtures/euckr-home.html', import.meta.url));
  const r = await mk({ 'https://a.example.com/': { status: 200, headers: { 'content-type': 'text/html' }, body: buf } }).fetcher.fetchText('https://a.example.com/');
  assert.match(r.html, /고객의 내일을 만듭니다/);
  assert.equal(decodeBody(Buffer.from('plain'), ''), 'plain');
});

test('createLookup: 해석된 주소 중 하나라도 사설이면 연결 차단 (DNS rebinding)', async () => {
  const dnsOf = (addrs) => (host, opts, cb) => cb(null, addrs);
  const run = (lookup, opts = {}) => new Promise((resolve) => lookup('x.example.com', opts, (err, a, f) => resolve({ err, a, f })));
  assert.equal((await run(createLookup(dnsOf([{ address: '127.0.0.1', family: 4 }])))).err.code, 'PRIVATE_ADDRESS');
  assert.equal((await run(createLookup(dnsOf([{ address: '8.8.8.8', family: 4 }, { address: '10.0.0.1', family: 4 }])))).err.code, 'PRIVATE_ADDRESS');
  assert.equal((await run(createLookup(dnsOf([{ address: '::1', family: 6 }])))).err.code, 'PRIVATE_ADDRESS');
  assert.equal((await run(createLookup(dnsOf([])))).err.code, 'PRIVATE_ADDRESS');
  const good = await run(createLookup(dnsOf([{ address: '8.8.8.8', family: 4 }])));
  assert.equal(good.a, '8.8.8.8');
  assert.deepEqual((await run(createLookup(dnsOf([{ address: '8.8.8.8', family: 4 }])), { all: true })).a, [{ address: '8.8.8.8', family: 4 }]);
  const dnsErr = await run(createLookup((h, o, cb) => cb(new Error('ENOTFOUND'))));
  assert.equal(dnsErr.err.message, 'ENOTFOUND');
});

// ---- nodeRequest: 루프백 서버로만 확인 (외부 네트워크 없음)
function serve(handler) {
  return new Promise((resolve) => {
    const s = http.createServer(handler);
    s.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${s.address().port}/`, close: () => new Promise((r) => { s.closeAllConnections?.(); s.close(r); }) }));
  });
}
const loopOk = (lookup) => ({ lookup }); // IP 리터럴은 lookup 을 타지 않으므로 그대로 둔다

test('nodeRequest: 응답이 늦으면 시간 초과', async () => {
  const s = await serve(() => { /* 응답하지 않음 */ });
  try {
    await rejects(nodeRequest({ url: s.url, timeoutMs: 200 }), 'TIMEOUT');
  } finally { await s.close(); }
});

test('nodeRequest: 본문이 제한을 넘으면 중단 (선언 길이·스트리밍 모두)', async () => {
  const s = await serve((req, res) => {
    if (req.url === '/declared') { res.writeHead(200, { 'content-length': '5000' }); res.end('x'.repeat(5000)); return; }
    res.writeHead(200); // 길이를 알리지 않고 계속 보낸다
    const t = setInterval(() => res.write('y'.repeat(400)), 5);
    res.on('close', () => clearInterval(t));
  });
  try {
    await rejects(nodeRequest({ url: `${s.url}declared`, maxBytes: 1000, ...loopOk() }), 'TOO_LARGE');
    await rejects(nodeRequest({ url: `${s.url}stream`, maxBytes: 1000, timeoutMs: 3000 }), 'TOO_LARGE');
  } finally { await s.close(); }
});

test('nodeRequest: 정상 응답과 리다이렉트는 따라가지 않고 그대로 돌려줌', async () => {
  const s = await serve((req, res) => {
    if (req.url === '/r') { res.writeHead(302, { location: 'http://169.254.169.254/' }); res.end(); return; }
    res.writeHead(200, { 'content-type': 'text/plain' }); res.end('안녕');
  });
  try {
    const a = await nodeRequest({ url: `${s.url}ok` });
    assert.equal(a.status, 200);
    assert.equal(a.body.toString('utf8'), '안녕');
    const b = await nodeRequest({ url: `${s.url}r` });
    assert.equal(b.status, 302);
    assert.equal(b.headers.location, 'http://169.254.169.254/');
  } finally { await s.close(); }
});
