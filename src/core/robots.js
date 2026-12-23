// robots.txt 직접 파서. `*` 와 자기 UA 그룹을 쓰고, 가장 긴 규칙이 이긴다(길이가 같으면 Allow).
// 와일드카드 비교는 정규식을 쓰지 않는다(ReDoS 방지): 탐욕 두 포인터, 최악 O(n·m).

export const MAX_ROBOTS_BYTES = 500 * 1024; // robots.txt 크기 상한(넘는 뒷부분은 읽지 않음)
export const MAX_RULE_LENGTH = 1000; // 규칙 하나의 길이 상한(넘는 규칙은 무시)
export const MAX_RULES = 5000; // 규칙 개수 상한(넘는 규칙은 무시)
export const MAX_PATH_LENGTH = 4000; // 비교할 경로 길이 상한(넘는 부분은 자름)

/**
 * 퍼센트 인코딩을 맞춘다. 규칙과 경로를 같은 함수로 바꿔 비교한다.
 * 비예약 ASCII(영숫자 - . _ ~) 의 %XX 는 글자로 풀고, 그 밖의 %XX 는 대문자 16진수로, 비ASCII·공백·제어문자는 UTF-8 %XX 로 만든다.
 */
export function canonicalizePath(s) {
  const str = String(s ?? '');
  let out = '';
  for (let i = 0; i < str.length;) {
    const ch = str[i];
    if (ch === '%' && /^[0-9a-fA-F]{2}$/.test(str.slice(i + 1, i + 3))) {
      const hex = str.slice(i + 1, i + 3);
      const c = String.fromCharCode(parseInt(hex, 16));
      out += /[A-Za-z0-9\-._~]/.test(c) ? c : `%${hex.toUpperCase()}`;
      i += 3;
      continue;
    }
    const cp = str.codePointAt(i);
    const chs = String.fromCodePoint(cp);
    if (cp > 0x7e || cp < 0x21) {
      for (const b of Buffer.from(chs, 'utf8')) out += `%${b.toString(16).toUpperCase().padStart(2, '0')}`;
    } else out += chs;
    i += chs.length;
  }
  return out;
}

/** 텍스트 → [{agents:[소문자], rules:[{allow, pattern}]}] */
export function parseRobots(text) {
  const groups = [];
  let cur = null;
  let lastWasAgent = false;
  let ruleCount = 0;
  const source = String(text ?? '');
  const capped = source.length > MAX_ROBOTS_BYTES ? source.slice(0, MAX_ROBOTS_BYTES) : source;
  for (const rawLine of capped.replace(/^\ufeff/, '').split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;
    const i = line.indexOf(':');
    if (i < 0) continue;
    const key = line.slice(0, i).trim().toLowerCase();
    const value = line.slice(i + 1).trim();
    if (key === 'user-agent') {
      if (!cur || !lastWasAgent) {
        cur = { agents: [], rules: [] };
        groups.push(cur);
      }
      cur.agents.push(value.toLowerCase().slice(0, 200));
      lastWasAgent = true;
    } else if (key === 'allow' || key === 'disallow') {
      lastWasAgent = false;
      if (!cur) continue;
      if (value === '') continue; // 빈 Disallow = 모두 허용
      if (value.length > MAX_RULE_LENGTH || ruleCount >= MAX_RULES) continue; // 상한 밖 규칙은 무시
      ruleCount++;
      cur.rules.push({ allow: key === 'allow', pattern: canonicalizePath(value) });
    } else {
      lastWasAgent = false;
    }
  }
  return groups;
}

/**
 * 정규식 없는 와일드카드 비교. 패턴의 `*` 는 아무 글자 0개 이상, 끝의 `$` 는 끝 고정, 그 밖에는 접두사 일치.
 * 마지막 `*` 로만 되돌아가는 탐욕 방식이라 최악 O(n·m).
 */
export function matchRobotsPattern(pattern, target) {
  let p = String(pattern);
  const t = String(target).slice(0, MAX_PATH_LENGTH);
  let anchored = false;
  if (p.endsWith('$')) { anchored = true; p = p.slice(0, -1); }
  let pi = 0;
  let ti = 0;
  let star = -1;
  let mark = 0;
  for (;;) {
    if (pi < p.length && p[pi] === '*') { star = pi++; mark = ti; continue; }
    if (pi === p.length) {
      if (!anchored || ti === t.length) return true; // 패턴을 다 썼다: 끝 고정이 아니면 접두사 일치
    } else if (ti < t.length && p[pi] === t[ti]) { pi++; ti++; continue; }
    if (star < 0 || mark >= t.length) return false;
    mark++; // 마지막 * 이 글자를 하나 더 먹는다
    ti = mark;
    pi = star + 1;
  }
}

/** 이 UA 에 적용되는 규칙 목록. 이름이 맞는 그룹이 있으면 그것만, 없으면 * 그룹. 그룹 이름은 제품 토큰과 정확히 같을 때만 맞는다(대소문자 무시). `User-agent: c` 는 careerdesk 에 적용되지 않는다. */
export function rulesFor(groups, userAgentToken) {
  const token = String(userAgentToken).toLowerCase().split(/[\s/]/)[0]; // 'careerdesk/0.1.0' → 'careerdesk' (제품 토큰)
  const specific = groups.filter((g) => g.agents.some((a) => a !== '*' && a === token));
  const chosen = specific.length ? specific : groups.filter((g) => g.agents.includes('*'));
  return chosen.flatMap((g) => g.rules);
}

/** pathAndQuery 예: "/jobs?id=1". */
export function isAllowed(groups, userAgentToken, pathAndQuery) {
  const rules = rulesFor(groups, userAgentToken);
  const target = canonicalizePath(pathAndQuery);
  let best = null;
  for (const r of rules) {
    if (!matchRobotsPattern(r.pattern, target)) continue;
    const len = r.pattern.length;
    if (!best || len > best.len || (len === best.len && r.allow && !best.allow)) best = { len, allow: r.allow };
  }
  return best ? best.allow : true;
}

/**
 * 호스트별 1시간 캐시. fetchRobots(origin) 은 {status, text} 를 돌려주거나 예외를 던진다.
 * 5xx·네트워크 오류 → 거부, 404 등 4xx → 허용.
 */
export class RobotsCache {
  constructor({ fetchRobots, userAgentToken = 'careerdesk', ttlMs = 3600_000, now = () => Date.now() }) {
    this.fetchRobots = fetchRobots;
    this.token = userAgentToken;
    this.ttlMs = ttlMs;
    this.now = now;
    this.cache = new Map();
  }

  async check(url, { hostFilter } = {}) {
    const u = new URL(url);
    const origin = u.origin;
    let entry = this.cache.get(origin);
    if (!entry || this.now() - entry.at > this.ttlMs) {
      entry = { at: this.now(), mode: 'allow', groups: [] };
      try {
        const res = await this.fetchRobots(origin, { hostFilter });
        if (res.status >= 500) entry.mode = 'deny';
        else if (res.status >= 400) entry.mode = 'allow';
        else if (res.status >= 200 && res.status < 300) { entry.mode = 'rules'; entry.groups = parseRobots(res.text); }
        else entry.mode = 'allow';
      } catch (e) {
        if (e?.code === 'DOMAIN_NOT_ALLOWED') return false; // 호출한 쪽의 허용 범위 밖이라서 막힌 것: 사이트의 robots 판단이 아니므로 캐시하지 않는다
        entry.mode = 'deny';
      }
      this.cache.set(origin, entry);
    }
    if (entry.mode === 'deny') return false;
    if (entry.mode === 'allow') return true;
    return isAllowed(entry.groups, this.token, u.pathname + u.search);
  }
}
