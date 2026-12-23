// URL 정규화·도메인 검사. 추적 파라미터를 지워 같은 공고를 같은 주소로 본다.
const TRACKING_PARAMS = new Set([
  'fbclid', 'gclid', 'dclid', 'msclkid', 'yclid', 'igshid', 'mc_cid', 'mc_eid', 'ref', 'ref_src', 'referrer',
  'source', 'src', 'from', 'channel', 'campaign', 'trk', 'trkid', 'spm', 'share', 'shareid', 'n_media', 'n_query',
  'n_rank', 'n_ad_group', 'n_ad', 'n_keyword_id', 'n_keyword', 'n_campaign_type', 'n_ad_group_type',
]);

export function parseHttpUrl(input) {
  if (typeof input !== 'string' || input.length > 2000) return null;
  let u;
  try { u = new URL(input.trim()); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (u.username || u.password) return null;
  return u;
}

export function isHttpUrl(input) {
  return parseHttpUrl(input) !== null;
}

/** 중복 검사용 정규화: 소문자 호스트, 해시·추적 파라미터 제거, 파라미터 정렬, 끝 슬래시 제거. */
export function normalizeUrl(input) {
  const u = parseHttpUrl(input);
  if (!u) return null;
  u.hash = '';
  const keep = [];
  for (const [k, v] of u.searchParams) {
    const lk = k.toLowerCase();
    if (lk.startsWith('utm_') || TRACKING_PARAMS.has(lk)) continue;
    keep.push([k, v]);
  }
  keep.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  u.search = '';
  for (const [k, v] of keep) u.searchParams.append(k, v);
  let host = u.hostname.toLowerCase();
  if ((u.protocol === 'http:' && u.port === '80') || (u.protocol === 'https:' && u.port === '443')) u.port = '';
  u.hostname = host;
  if (u.pathname.length > 1) u.pathname = u.pathname.replace(/\/+$/, '') || '/';
  let out = u.href;
  if (u.pathname === '/' && !u.search) out = out.replace(/\/$/, '');
  return out;
}

export function hostOf(input) {
  const h = parseHttpUrl(input)?.hostname.toLowerCase();
  return h ? h.replace(/\.+$/, '') : null;
}

/** "www." 를 뗀 사이트 이름 (표시용). */
export function siteName(input) {
  const h = hostOf(input);
  return h ? h.replace(/^www\./, '') : '';
}

/** 도메인 목록 안에 호스트가 있거나 그 하위 도메인인지. */
export function hostMatches(host, domains) {
  if (!host) return false;
  const h = host.toLowerCase().replace(/\.+$/, ''); // 끝 점(FQDN 표기) 우회 방지
  return (domains ?? []).some((d) => {
    const dd = String(d).trim().toLowerCase().replace(/^\*?\./, '').replace(/^www\./, '');
    return dd && (h === dd || h === `www.${dd}` || h.endsWith(`.${dd}`));
  });
}

/**
 * 하위 도메인을 자동으로 허용하지 않는 엄격한 비교 (AI 수집용).
 * 호스트가 목록의 항목과 정확히 같거나(www. 는 같은 것으로 봄), 항목이 "*.example.com" 처럼 하위 도메인을 사용자가 명시한 경우만 맞는다.
 * (하위 도메인 이름에 데이터를 실어 보내는 유출 통로를 막는다.)
 */
export function hostMatchesExact(host, domains) {
  if (!host) return false;
  const h = host.toLowerCase().replace(/\.+$/, '');
  return (domains ?? []).some((raw) => {
    const entry = String(raw).trim().toLowerCase();
    const wildcard = /^\*\./.test(entry);
    const dd = entry.replace(/^\*?\./, '').replace(/^www\./, '');
    if (!dd) return false;
    return h === dd || h === `www.${dd}` || (wildcard && h.endsWith(`.${dd}`));
  });
}

export function domainAllowedExact(url, allowedDomains) {
  return hostMatchesExact(hostOf(url), allowedDomains);
}

export function domainAllowed(url, allowedDomains) {
  return hostMatches(hostOf(url), allowedDomains);
}

/** 홈페이지 주소에서 허용 도메인 후보를 만든다. */
export function domainFromHomepage(homepageUrl) {
  const h = hostOf(homepageUrl);
  return h ? h.replace(/^www\./, '') : null;
}
