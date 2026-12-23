// 추천함: AI(또는 사람)가 찾아온 공고 후보. 정규화 URL 로 공고·추천함 중복을 막는다.
import path from 'node:path';
import { normalizeUrl, parseHttpUrl } from './urls.js';
import { sha256, withLock } from './fsutil.js';
import { ValidationError } from './store.js';
import { isId } from './ids.js';

const clip = (v, max) => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n').trim().slice(0, max) : '');

/** 같은 정규화 URL 의 공고·추천함(처리된 것 포함)을 찾는다. 없으면 null. ignoreKinds: 검사에서 뺄 종류(AI 에게 비공개인 종류의 존재를 알려 주지 않기 위해). */
export async function findDuplicateUrl(library, url, { ignoreKinds = [] } = {}) {
  const norm = normalizeUrl(url);
  if (!norm) return null;
  if (!ignoreKinds.includes('posting')) for (const p of await library.list('posting')) {
    if (p.data.url && normalizeUrl(p.data.url) === norm) return { kind: 'posting', id: p.id };
  }
  if (!ignoreKinds.includes('inbox')) for (const i of await library.list('inbox')) {
    if (i.data.normalizedUrl === norm || (i.data.url && normalizeUrl(i.data.url) === norm)) return { kind: 'inbox', id: i.id };
  }
  return null;
}

/**
 * 추천함에 새 항목 추가. 새 파일만 만든다.
 * 반환 {id} 또는 {duplicateOf:{kind,id}}. 검사와 생성을 URL 별 잠금 안에서 해서 동시 호출에도 중복이 없다.
 */
export async function addInboxItem(library, input = {}, { agent = null, origin = 'ai', ignoreKinds = [] } = {}) {
  const u = parseHttpUrl(input.url);
  if (!u) throw new ValidationError(['추천 URL은 http:// 또는 https:// 주소여야 합니다.']);
  const norm = normalizeUrl(input.url);
  const data = {
    url: u.href.slice(0, 2000), normalizedUrl: norm,
    title: clip(input.title, 200), companyName: clip(input.companyName, 100), roleGuess: clip(input.roleGuess, 100),
    levelGuess: clip(input.levelGuess, 40), yearGuess: clip(String(input.yearGuess ?? ''), 10), deadlineGuess: clip(input.deadlineGuess, 40),
    reason: clip(input.reason, 1000), companyId: isId(input.companyId, 'cmp') ? input.companyId : null, sourceAgent: clip(agent ?? '', 60), status: 'new', acceptedPostingId: null, decidedAt: null,
    origin, aiAgent: agent ?? null, draft: origin === 'ai',
  };
  return withLock(path.join(library.tmpDir, `inbox-${sha256(norm).slice(0, 24)}.lock`), async () => {
    const dup = await findDuplicateUrl(library, input.url, { ignoreKinds });
    if (dup) return { duplicateOf: dup };
    const rec = await library.create('inbox', data, clip(input.snippet, 2000));
    return { id: rec.id };
  });
}
