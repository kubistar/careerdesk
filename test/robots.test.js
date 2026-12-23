import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseRobots, isAllowed, RobotsCache } from '../src/core/robots.js';

const sample = fs.readFileSync(new URL('./fixtures/robots-example.txt', import.meta.url), 'utf8');

test('* 그룹: Disallow, 더 긴 Allow 가 이김, 와일드카드·$', () => {
  const g = parseRobots(sample);
  assert.equal(isAllowed(g, 'otherbot', '/private/a'), false);
  assert.equal(isAllowed(g, 'otherbot', '/jobs/1'), true);
  assert.equal(isAllowed(g, 'otherbot', '/search?q=1'), false);
  assert.equal(isAllowed(g, 'otherbot', '/search/public/x'), true);
  assert.equal(isAllowed(g, 'otherbot', '/files/a.pdf'), false);
  assert.equal(isAllowed(g, 'otherbot', '/files/a.pdf?x=1'), true);
});

test('자기 UA 그룹이 있으면 그것만 적용', () => {
  const g = parseRobots(sample);
  assert.equal(isAllowed(g, 'careerdesk/0.1.0', '/private/a'), true);
  assert.equal(isAllowed(g, 'careerdesk/0.1.0', '/careerdesk-blocked/x'), false);
  assert.equal(isAllowed(g, 'badbot', '/'), false);
});

test('길이가 같으면 Allow 우선, 빈 Disallow 는 모두 허용', () => {
  const g = parseRobots('User-agent: *\nDisallow: /a\nAllow: /a\n');
  assert.equal(isAllowed(g, 'x', '/a'), true);
  assert.equal(isAllowed(parseRobots('User-agent: *\nDisallow:\n'), 'x', '/anything'), true);
});

test('여러 User-agent 줄이 한 그룹, 주석·CRLF·BOM', () => {
  const g = parseRobots('\ufeffUser-agent: a\r\nUser-agent: careerdesk # 나\r\nDisallow: /x # 설명\r\n');
  assert.equal(isAllowed(g, 'careerdesk', '/x'), false);
  assert.equal(isAllowed(g, 'zzz', '/x'), true);
});

test('규칙이 없으면 허용', () => {
  assert.equal(isAllowed([], 'x', '/a'), true);
});

function cache(response, extra = {}) {
  let calls = 0;
  let t = 1000;
  const c = new RobotsCache({
    now: () => t,
    fetchRobots: async () => { calls++; if (response instanceof Error) throw response; return response; },
    ...extra,
  });
  return { c, calls: () => calls, advance: (ms) => { t += ms; } };
}

test('RobotsCache: 404 허용, 5xx 거부, 네트워크 오류 거부', async () => {
  assert.equal(await cache({ status: 404, text: '' }).c.check('https://a.com/x'), true);
  assert.equal(await cache({ status: 503, text: '' }).c.check('https://a.com/x'), false);
  assert.equal(await cache(new Error('net')).c.check('https://a.com/x'), false);
});

test('RobotsCache: 규칙 적용과 1시간 캐시', async () => {
  const k = cache({ status: 200, text: 'User-agent: *\nDisallow: /no\n' });
  assert.equal(await k.c.check('https://a.com/ok'), true);
  assert.equal(await k.c.check('https://a.com/no/1'), false);
  assert.equal(k.calls(), 1);
  assert.equal(await k.c.check('https://b.com/no'), false); // 다른 호스트는 따로 가져옴
  assert.equal(k.calls(), 2);
  k.advance(3600_001);
  await k.c.check('https://a.com/ok');
  assert.equal(k.calls(), 3);
});
