// ID 생성·검증. 형식: <접두사>_<YYYYMMDD>_<소문자 영숫자 8자>
import crypto from 'node:crypto';

export const PREFIXES = {
  cmp: 'company',
  pg: 'companyPage',
  ans: 'companyAnswer',
  rol: 'role',
  pst: 'posting',
  pan: 'postingAnalysis',
  exp: 'experience',
  qst: 'interviewQuestion',
  doc: 'document',
  ver: 'version',
  app: 'application',
  inb: 'inbox',
};

export const KIND_TO_PREFIX = Object.fromEntries(Object.entries(PREFIXES).map(([p, k]) => [k, p]));

const ID_RE = /^(cmp|pg|ans|rol|pst|pan|exp|qst|doc|ver|app|inb)_(\d{8})_([a-z0-9]{8})$/;
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

export function ymd(date = new Date()) {
  const y = String(date.getFullYear()).padStart(4, '0');
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}${m}${d}`;
}

function randomSuffix(len = 8) {
  // 36으로 나눈 나머지 편향을 피하려고 252 미만 바이트만 쓴다.
  let out = '';
  while (out.length < len) {
    const bytes = crypto.randomBytes(len * 2);
    for (const b of bytes) {
      if (b < 252) out += ALPHABET[b % 36];
      if (out.length === len) break;
    }
  }
  return out;
}

export function newId(prefix, date = new Date()) {
  if (!Object.hasOwn(PREFIXES, prefix)) throw new Error(`알 수 없는 ID 접두사: ${prefix}`);
  return `${prefix}_${ymd(date)}_${randomSuffix(8)}`;
}

export function isId(value, prefix) {
  if (typeof value !== 'string' || value.length > 40) return false;
  const m = ID_RE.exec(value);
  if (!m) return false;
  return prefix ? m[1] === prefix : true;
}

export function parseId(value) {
  if (typeof value !== 'string' || value.length > 40) return null;
  const m = ID_RE.exec(value);
  if (!m) return null;
  return { prefix: m[1], kind: PREFIXES[m[1]], date: m[2], suffix: m[3] };
}

export function kindOfId(value) {
  return parseId(value)?.kind ?? null;
}

export function assertId(value, prefix) {
  if (!isId(value, prefix)) throw new Error(`올바르지 않은 ID입니다: ${String(value).slice(0, 60)}`);
  return value;
}

/** 회사 가치 참조 "<cmp_id>#<valueKey>". */
export function parseValueRef(ref) {
  if (typeof ref !== 'string') return null;
  const i = ref.indexOf('#');
  if (i < 0) return null;
  const cmp = ref.slice(0, i);
  const key = ref.slice(i + 1);
  if (!isId(cmp, 'cmp') || !/^[a-z0-9_-]{1,40}$/.test(key)) return null;
  return { companyId: cmp, valueKey: key };
}
