// 안전한 페이지 수집기. 네트워크는 main 프로세스에서만 쓴다.
// 요청 함수(request)를 주입할 수 있어 테스트에서는 가짜 함수를 쓴다.
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import zlib from 'node:zlib';
import { parseHttpUrl, hostMatches } from './urls.js';
import { RobotsCache } from './robots.js';

export const MAX_BYTES = 3 * 1024 * 1024;
export const TIMEOUT_MS = 15_000;
export const MAX_REDIRECTS = 5;

export class FetchError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'FetchError';
    this.code = code;
  }
}

/** IPv4 문자열을 숫자 4개로. */
function v4parts(ip) {
  const p = ip.split('.').map(Number);
  return p.length === 4 && p.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) ? p : null;
}

/** 사설망·루프백·링크로컬·메타데이터·예약 대역이면 true. */
export function isPrivateIp(ip) {
  let s = String(ip).trim().replace(/^\[|\]$/g, '');
  const zone = s.indexOf('%');
  if (zone >= 0) s = s.slice(0, zone);
  const kind = net.isIP(s);
  if (kind === 4) {
    const p = v4parts(s);
    if (!p) return true;
    const [a, b] = p;
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 192 && b === 0 && p[2] === 0)
      || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  if (kind === 6) {
    const lower = s.toLowerCase();
    // IPv4 가 섞인 주소: ::ffff:1.2.3.4, ::1.2.3.4, 64:ff9b::1.2.3.4
    // 점 표기 IPv4 가 끝에 붙은 주소는 16진 형태로 바꿔서 아래 규칙으로 같이 검사한다.
    const mixed = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
    let v6 = lower;
    if (mixed) {
      const q = v4parts(mixed[2]);
      if (!q) return true;
      v6 = `${mixed[1]}${((q[0] << 8) | q[1]).toString(16)}:${((q[2] << 8) | q[3]).toString(16)}`;
    }
    const hextets = expandV6(v6);
    if (!hextets) return true;
    if (hextets.every((h) => h === 0)) return true; // ::
    if (hextets.slice(0, 7).every((h) => h === 0) && hextets[7] === 1) return true; // ::1
    if (hextets.slice(0, 5).every((h) => h === 0) && hextets[5] === 0xffff) {
      return isPrivateIp(`${hextets[6] >> 8}.${hextets[6] & 255}.${hextets[7] >> 8}.${hextets[7] & 255}`);
    }
    const first = hextets[0];
    const v4of = (hi, lo) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
    if (hextets.slice(0, 4).every((h) => h === 0) && hextets[4] === 0xffff && hextets[5] === 0) return isPrivateIp(v4of(hextets[6], hextets[7])); // ::ffff:0:0/96 (SIIT) → 안의 IPv4 를 검사
    if (hextets.slice(0, 6).every((h) => h === 0)) return true; // ::/96 (IPv4 호환·미지정)
    if (first === 0x64 && hextets[1] === 0xff9b) { // 64:ff9b::/96 NAT64 → 안의 IPv4 를 검사, 64:ff9b:1::/48 은 로컬 용도라 차단
      if (hextets[2] === 1) return true;
      if (hextets.slice(2, 6).every((h) => h === 0)) return isPrivateIp(v4of(hextets[6], hextets[7]));
      return true;
    }
    if (first === 0x2002) return isPrivateIp(v4of(hextets[1], hextets[2])); // 2002::/16 6to4 → 안의 IPv4 를 검사
    if (first === 0x2001 && hextets[1] === 0) return true; // 2001::/32 Teredo
    if (first === 0x100 && hextets[1] === 0 && hextets[2] === 0 && hextets[3] === 0) return true; // 100::/64 discard
    if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7
    if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10
    if ((first & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local
    if ((first & 0xff00) === 0xff00) return true; // multicast
    return false;
  }
  return true; // IP 형식이 아니면 안전하지 않다고 본다
}

function expandV6(s) {
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const parse = (str) => (str === '' ? [] : str.split(':').map((h) => parseInt(h, 16)));
  const head = parse(halves[0]);
  const tail = halves.length === 2 ? parse(halves[1]) : [];
  if ([...head, ...tail].some((n) => !Number.isInteger(n) || n < 0 || n > 0xffff)) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const fill = 8 - head.length - tail.length;
  if (fill < 0) return null;
  return [...head, ...Array(fill).fill(0), ...tail];
}

const BLOCKED_NAME_SUFFIXES = ['.localhost', '.local', '.internal', '.localdomain', '.lan', '.home.arpa'];

/** 호스트 이름 자체가 내부용이면 오류. (이름 → IP 해석은 lookup 에서 다시 검사한다.) */
export function assertPublicHostname(hostname) {
  const h = String(hostname).toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '');
  if (!h) throw new FetchError('PRIVATE_ADDRESS', '호스트 이름이 비어 있습니다.');
  if (net.isIP(h)) {
    if (isPrivateIp(h)) throw new FetchError('PRIVATE_ADDRESS', '내부 네트워크 주소는 불러올 수 없습니다.');
    return;
  }
  if (h === 'localhost' || BLOCKED_NAME_SUFFIXES.some((s) => h.endsWith(s)) || !h.includes('.')) {
    throw new FetchError('PRIVATE_ADDRESS', '내부 네트워크 주소는 불러올 수 없습니다.');
  }
}

/** net.connect 의 lookup 옵션용. 해석된 IP 가 하나라도 사설망이면 연결하지 않는다 (DNS rebinding 방지). */
export function createLookup(dnsLookup = dns.lookup) {
  return (hostname, options, callback) => {
    if (typeof options === 'function') { callback = options; options = {}; }
    dnsLookup(hostname, { ...options, all: true }, (err, addrs) => {
      if (err) return callback(err);
      if (!addrs || addrs.length === 0 || addrs.some((a) => isPrivateIp(a.address))) {
        return callback(new FetchError('PRIVATE_ADDRESS', '내부 네트워크 주소로 연결되어 차단했습니다.'));
      }
      if (options && options.all) return callback(null, addrs);
      return callback(null, addrs[0].address, addrs[0].family);
    });
  };
}

/** 실제 HTTP 요청(리다이렉트는 따라가지 않음). 반환: {status, headers, body: Buffer}. */
export function nodeRequest({ url, headers = {}, timeoutMs = TIMEOUT_MS, maxBytes = MAX_BYTES, lookup = createLookup() }) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const mod = u.protocol === 'https:' ? https : http;
    let done = false;
    const finish = (fn, v) => { if (!done) { done = true; clearTimeout(timer); fn(v); } };
    const req = mod.request(u, { method: 'GET', headers: { 'Accept-Encoding': 'gzip, deflate, br', ...headers }, lookup, agent: false }, (res) => {
      const enc = String(res.headers['content-encoding'] ?? '').toLowerCase();
      let stream = res;
      if (enc === 'gzip' || enc === 'x-gzip') stream = res.pipe(zlib.createGunzip());
      else if (enc === 'deflate') stream = res.pipe(zlib.createInflate());
      else if (enc === 'br') stream = res.pipe(zlib.createBrotliDecompress());
      const declared = Number(res.headers['content-length']);
      if (!enc && Number.isFinite(declared) && declared > maxBytes) {
        req.destroy();
        return finish(reject, new FetchError('TOO_LARGE', '페이지가 너무 큽니다 (3MB 초과).'));
      }
      const chunks = [];
      let size = 0;
      stream.on('data', (c) => {
        size += c.length;
        if (size > maxBytes) {
          req.destroy();
          finish(reject, new FetchError('TOO_LARGE', '페이지가 너무 큽니다 (3MB 초과).'));
          return;
        }
        chunks.push(c);
      });
      stream.on('end', () => finish(resolve, { status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
      stream.on('error', (e) => finish(reject, e));
      res.on('error', (e) => finish(reject, e));
    });
    const timer = setTimeout(() => {
      req.destroy();
      finish(reject, new FetchError('TIMEOUT', `응답이 ${Math.round(timeoutMs / 1000)}초 안에 오지 않았습니다.`));
    }, timeoutMs);
    req.on('error', (e) => finish(reject, e instanceof FetchError ? e : e?.cause instanceof FetchError ? e.cause : e));
    req.end();
  });
}

/** 본문 바이트 → 문자열. 헤더 charset, meta charset 순으로 보고 없으면 UTF-8. EUC-KR 지원. */
export function decodeBody(buf, contentType = '') {
  let label = /charset\s*=\s*["']?([\w:.-]+)/i.exec(contentType)?.[1];
  if (!label) {
    const head = Buffer.from(buf.subarray(0, 4096)).toString('latin1');
    label = /<meta[^>]+charset\s*=\s*["']?\s*([\w:.-]+)/i.exec(head)?.[1]
      ?? /<meta[^>]+content\s*=\s*["'][^"']*charset\s*=\s*([\w:.-]+)/i.exec(head)?.[1];
  }
  let decoder;
  try { decoder = new TextDecoder(label ? label.toLowerCase() : 'utf-8'); } catch { decoder = new TextDecoder('utf-8'); }
  return decoder.decode(buf);
}

const TEXTUAL = /^(text\/|application\/(xhtml\+xml|xml|json|ld\+json))/i;

/**
 * createFetcher({request, userAgent, getSettings, now, sleep})
 *  - getSettings(): {minIntervalSec, blockedHosts}
 *  - fetchText(url, {hostFilter(url) => bool, ignoreRobots})
 */
export function createFetcher({
  request = nodeRequest,
  userAgent = 'CareerDesk/0.1.0',
  getSettings = () => ({ minIntervalSec: 3, blockedHosts: ['linkedin.com'] }),
  now = () => Date.now(),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  timeoutMs = TIMEOUT_MS,
  maxBytes = MAX_BYTES,
} = {}) {
  const nextAt = new Map();

  async function pace(host) {
    const gap = Math.max(0, Number(getSettings().minIntervalSec ?? 3)) * 1000;
    const t = now();
    const start = Math.max(t, nextAt.get(host) ?? 0);
    nextAt.set(host, start + gap); // 먼저 자리를 잡아 동시 호출도 줄을 세운다
    if (start > t) await sleep(start - t);
  }

  function assertAllowedUrl(u, hostFilter) {
    if (!u || (u.protocol !== 'http:' && u.protocol !== 'https:')) throw new FetchError('BAD_SCHEME', 'http/https 주소만 불러올 수 있습니다.');
    const host = u.hostname.toLowerCase().replace(/\.+$/, ''); // "linkedin.com." 같은 끝 점 우회 방지
    const blocked = getSettings().blockedHosts ?? [];
    if (hostMatches(host, blocked)) {
      throw new FetchError('BLOCKED_HOST', `${host.replace(/^www\./, '')} 은(는) 자동 수집을 하지 않는 사이트입니다. 내용을 복사해서 붙여넣기로 저장하세요.`);
    }
    assertPublicHostname(host);
    if (hostFilter && !hostFilter(u.href)) throw new FetchError('DOMAIN_NOT_ALLOWED', '허용된 도메인이 아닙니다.');
  }

  /** robots 검사 없이 리다이렉트를 따라가며 가져온다. */
  async function fetchRaw(url, { hostFilter, robotsCheck } = {}) {
    let current = parseHttpUrl(url);
    if (!current) throw new FetchError('BAD_SCHEME', 'http/https 주소만 불러올 수 있습니다.');
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      assertAllowedUrl(current, hostFilter);
      // 매 홉(첫 주소 포함)마다 robots.txt 를 확인한다. robots.txt 자체를 가져올 때는 robotsCheck 를 쓰지 않는다.
      if (robotsCheck && !(await robotsCheck(current.href))) {
        throw new FetchError('ROBOTS_DENIED', hop === 0
          ? '이 사이트의 robots.txt 가 자동 수집을 허용하지 않습니다. 내용을 복사해서 붙여넣기로 저장하세요.'
          : '이동한 주소가 robots.txt 로 막혀 있습니다. 붙여넣기로 저장하세요.');
      }
      await pace(current.hostname.toLowerCase());
      const res = await request({
        url: current.href, timeoutMs, maxBytes,
        headers: { 'User-Agent': userAgent, Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5', 'Accept-Language': 'ko,en;q=0.8' },
      });
      if (res.body && res.body.length > maxBytes) throw new FetchError('TOO_LARGE', '페이지가 너무 큽니다 (3MB 초과).');
      if (res.status >= 300 && res.status < 400 && res.headers?.location) {
        let next;
        try { next = new URL(String(res.headers.location), current); } catch { throw new FetchError('BAD_REDIRECT', '잘못된 리다이렉트입니다.'); }
        if (next.username || next.password) throw new FetchError('BAD_REDIRECT', '사용자 정보(아이디·비밀번호)가 들어 있는 리다이렉트는 따라가지 않습니다.');
        current = next; // 다음 반복 맨 앞에서 매번 다시 검사한다
        if (hop === MAX_REDIRECTS) throw new FetchError('TOO_MANY_REDIRECTS', '리다이렉트가 너무 많습니다.');
        continue;
      }
      return { status: res.status, headers: res.headers ?? {}, body: res.body ?? Buffer.alloc(0), finalUrl: current.href };
    }
    throw new FetchError('TOO_MANY_REDIRECTS', '리다이렉트가 너무 많습니다.');
  }

  const robots = new RobotsCache({
    userAgentToken: 'careerdesk',
    now,
    fetchRobots: async (origin, { hostFilter } = {}) => {
      // robots.txt 요청도 본 요청과 같은 호스트 검사를 받는다 (허용 도메인 밖으로 나가는 요청·리다이렉트 방지).
      const r = await fetchRaw(`${origin}/robots.txt`, { hostFilter });
      return { status: r.status, text: decodeBody(r.body, String(r.headers['content-type'] ?? '')) };
    },
  });

  async function fetchText(url, { hostFilter, ignoreRobots = false } = {}) {
    const first = parseHttpUrl(url);
    if (!first) throw new FetchError('BAD_SCHEME', 'http/https 주소만 불러올 수 있습니다.');
    assertAllowedUrl(first, hostFilter);
    const res = await fetchRaw(first.href, { hostFilter, robotsCheck: ignoreRobots ? undefined : (u) => robots.check(u, { hostFilter }) });
    if (res.status < 200 || res.status >= 300) throw new FetchError('HTTP_ERROR', `서버가 ${res.status} 응답을 보냈습니다.`);
    const contentType = String(res.headers['content-type'] ?? '');
    if (contentType && !TEXTUAL.test(contentType)) throw new FetchError('NOT_TEXT', '글 페이지가 아닙니다 (PDF·이미지 등은 지원하지 않습니다).');
    return {
      url: first.href, finalUrl: res.finalUrl, status: res.status, contentType,
      html: decodeBody(res.body, contentType), bytes: res.body.length,
    };
  }

  return { fetchText, fetchRaw, robots, userAgent };
}
