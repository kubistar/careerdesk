import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeUrl, parseHttpUrl, hostMatches, domainAllowed, domainFromHomepage, siteName } from '../src/core/urls.js';

test('normalizeUrl: 추적 파라미터·해시·끝 슬래시·대소문자 호스트', () => {
  assert.equal(normalizeUrl('HTTPS://Www.Example.com/jobs/1/?utm_source=a&id=3&fbclid=x#top'), 'https://www.example.com/jobs/1?id=3');
  assert.equal(normalizeUrl('https://example.com/'), 'https://example.com');
  assert.equal(normalizeUrl('https://example.com:443/a'), 'https://example.com/a');
});

test('normalizeUrl: 파라미터 순서가 달라도 같은 결과', () => {
  assert.equal(normalizeUrl('https://a.com/x?b=2&a=1'), normalizeUrl('https://a.com/x?a=1&b=2'));
});

test('normalizeUrl: 의미 있는 파라미터는 유지, 다른 id 는 다른 주소', () => {
  assert.notEqual(normalizeUrl('https://a.com/view?id=1'), normalizeUrl('https://a.com/view?id=2'));
});

test('http/https 가 아니거나 계정 정보가 있으면 null', () => {
  for (const u of ['file:///etc/passwd', 'javascript:alert(1)', 'ftp://a.com', 'https://user:pw@a.com', '', null, 'not a url', 'x'.repeat(3000)]) {
    assert.equal(parseHttpUrl(u), null, String(u).slice(0, 30));
    assert.equal(normalizeUrl(u), null);
  }
});

test('hostMatches/domainAllowed: 하위 도메인은 허용, 비슷한 이름은 거부', () => {
  assert.equal(hostMatches('careers.example.com', ['example.com']), true);
  assert.equal(hostMatches('example.com', ['www.example.com']), true);
  assert.equal(hostMatches('evilexample.com', ['example.com']), false);
  assert.equal(hostMatches('example.com.evil.com', ['example.com']), false);
  assert.equal(domainAllowed('https://a.example.com/x', ['example.com']), true);
  assert.equal(domainAllowed('https://other.com/x', ['example.com']), false);
  assert.equal(domainAllowed('https://other.com/x', []), false);
});

test('domainFromHomepage/siteName', () => {
  assert.equal(domainFromHomepage('https://www.test.co.kr/ko'), 'test.co.kr');
  assert.equal(domainFromHomepage('nope'), null);
  assert.equal(siteName('https://www.saramin.co.kr/x'), 'saramin.co.kr');
});
