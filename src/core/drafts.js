// AI 초안 검토: 목록, 채택, 버리기. 앱(IPC)에서만 부른다. MCP 에는 이 기능이 없다.
import fsp from 'node:fs/promises';
import path from 'node:path';
import { isId, kindOfId } from './ids.js';
import { atomicWrite, safeJoin, withLock, moveToTrash, copyToTrash } from './fsutil.js';
import { withDefaults } from './schema.js';
import { ValidationError, NotFoundError } from './store.js';
import { listVersions } from './documents.js';

// 초안이 될 수 있는 엔티티 종류. (추천함 inbox 는 따로 다룬다.)
export const DRAFT_KINDS = ['company', 'companyPage', 'companyAnswer', 'role', 'posting', 'postingAnalysis', 'experience', 'interviewQuestion', 'document'];

// draftFor 가 있는 초안에서 "고른 필드만" 원본에 복사할 수 있는 필드. body 는 본문.
export const COPY_FIELDS = {
  companyAnswer: ['body', 'questionText', 'proposedValues', 'evidence'],
  experience: ['body', 'title', 'org', 'period', 'myRole', 'teamSize', 'skills', 'star', 'metrics', 'links', 'tags'],
  interviewQuestion: ['body', 'question', 'category', 'scope', 'companyId', 'postingId', 'evidenceExperienceIds', 'valueRefs', 'keywords', 'followUps'],
  company: ['body', 'homepageUrl', 'industry', 'aliases', 'tags'],
  posting: ['body', 'title', 'duties', 'requirements', 'preferred', 'keywords', 'level', 'levelText', 'deadline', 'deadlineType'],
  postingAnalysis: ['duties', 'requirements', 'preferred', 'keywords'],
  role: ['body', 'aliases'],
  document: ['body', 'title'],
  companyPage: ['body'],
};

const isOpenDraft = (d) => d.draft === true && !d.adoptedAt;

async function findVersionById(library, verId) {
  const docs = await library.list('document');
  for (const d of docs) {
    for (const v of await listVersions(library, d.id)) if (v.id === verId) return { docId: d.id, doc: d, version: v };
  }
  return null;
}

/** 검토 대기 초안 목록(최신순). 문서 버전 초안은 kind:'version'. */
export async function listDrafts(library) {
  const out = [];
  for (const kind of DRAFT_KINDS) {
    for (const r of await library.list(kind)) {
      if (!isOpenDraft(r.data)) continue;
      out.push({ id: r.id, kind, data: r.data, body: r.body, contentHash: r.contentHash, draftFor: r.data.draftFor ?? null, copyFields: COPY_FIELDS[kind] ?? [] });
    }
  }
  for (const d of await library.list('document')) {
    for (const v of await listVersions(library, d.id)) {
      if (!isOpenDraft(v)) continue;
      out.push({ id: v.id, kind: 'version', data: v, body: '', docId: d.id, docTitle: d.data.title, draftFor: null, copyFields: [] });
    }
  }
  out.sort((a, b) => (a.data.createdAt < b.data.createdAt ? 1 : a.data.createdAt > b.data.createdAt ? -1 : 0));
  return out;
}

/** 추천함 새 항목 수와 검토 대기 초안 수 (사이드바 뱃지·대시보드용). */
export async function draftSummary(library) {
  const inboxNew = (await library.list('inbox')).filter((i) => i.data.status === 'new').length;
  return { inboxNew, drafts: (await listDrafts(library)).length };
}

const uniqUnion = (a = [], b = []) => [...new Set([...(a ?? []), ...(b ?? [])])];

// ---------------------------------------------------------------- 원본에 옮길 필드 계산

const isPlainObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const stable = (v) => JSON.stringify(v, (_k, x) => (isPlainObj(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));
const deepEq = (a, b) => stable(a) === stable(b);
/** 빈 값: null·빈 문자열·빈 배열, 또는 값이 전부 빈 객체. */
const isEmptyVal = (v) => v === null || v === undefined || (typeof v === 'string' && v.trim() === '')
  || (Array.isArray(v) && v.length === 0) || (isPlainObj(v) && Object.values(v).every(isEmptyVal));
// 칸 단위로 합치는 필드(초안에서 비지 않은 칸만 원본의 같은 칸을 바꾼다).
const CELL_FIELDS = new Set(['star', 'period', 'links']);

/**
 * 필드 하나를 원본에 옮길 때의 새 값. 옮길 것이 없으면 null.
 *  - 초안 값이 비어 있으면 안 옮긴다 (AI 는 안 쓴 칸을 빈 값·기본값으로 채워 둔다).
 *  - 스키마 기본값과 같으면 안 옮긴다 (면접 질문 scope/category 등).
 *  - 원본과 같으면 안 옮긴다.
 *  - star·period·links 는 칸 단위로: 초안에서 비지 않고 원본과 다른 칸만 원본 칸을 바꾼다.
 */
function mergedValue(field, draftVal, origVal, defaultVal) {
  if (isEmptyVal(draftVal)) return null;
  if (CELL_FIELDS.has(field) && isPlainObj(draftVal)) {
    const base = isPlainObj(origVal) ? { ...origVal } : {};
    let changed = false;
    for (const [k, dv] of Object.entries(draftVal)) {
      if (isEmptyVal(dv) || deepEq(dv, base[k])) continue;
      base[k] = dv;
      changed = true;
    }
    return changed ? { value: base } : null;
  }
  if (deepEq(draftVal, defaultVal) || deepEq(draftVal, origVal)) return null;
  return { value: draftVal };
}

function fieldValues(rec, field) {
  return field === 'body' ? rec.body : rec.data[field];
}

/** 초안(rec)에서 원본(original)에 옮길 값이 있는 필드 목록(COPY_FIELDS 순서). 화면의 기본 체크 대상이다. */
export function changedDraftFields(rec, original) {
  const allowed = COPY_FIELDS[rec.kind] ?? [];
  let defaults = {};
  try { defaults = withDefaults(rec.kind, {}, ''); } catch { /* 기본값 없음 */ }
  return allowed.filter((f) => {
    if (f === 'body') return mergedValue('body', rec.body ?? '', original.body ?? '', '') !== null;
    return mergedValue(f, rec.data[f], original.data[f], defaults[f]) !== null;
  });
}

async function backupBeforeAdopt(library, rec) {
  return copyToTrash(library.root, rec.path, library._now(), 'before-adopt');
}

async function adoptPostingAnalysis(library, rec, now) {
  const posting = await library.get(rec.data.postingId);
  const backup = await backupBeforeAdopt(library, posting);
  const patch = {};
  for (const k of ['duties', 'requirements', 'preferred', 'keywords']) patch[k] = uniqUnion(posting.data[k], rec.data[k]);
  if (posting.data.level === 'unknown' && rec.data.levelGuess && rec.data.levelGuess !== 'unknown') patch.level = rec.data.levelGuess;
  await library.update(posting.id, patch);
  await library.update(rec.id, { draft: false, adoptedAt: now }, { trusted: true });
  return { adopted: rec.id, mergedInto: posting.id, backup };
}

/**
 * 초안 채택.
 *  - draftFor 가 있으면 fields(없으면 "초안 값이 비어 있지 않고 원본과 다른" 필드)만 원본에 복사하고 초안은 휴지통으로.
 *    빈 값·기본값은 복사하지 않고, star·period·links 는 칸 단위로 합치며, 복사 직전 원본 파일을 .trash 에 사본으로 남긴다.
 *  - PostingAnalysis 는 원본 공고의 배열에 합집합으로 합친다(역시 원본 사본을 남긴다).
 *  - 그 외는 draft:false, adoptedAt 만 기록한다.
 */
export async function adoptDraft(library, id, { fields } = {}) {
  if (!isId(id)) throw new Error('올바르지 않은 ID입니다.');
  const now = library._now().toISOString();
  const kind = kindOfId(id);
  if (kind === 'version') return adoptVersion(library, id, now);
  if (kind === 'inbox') throw new ValidationError(['추천함 항목은 "공고로 저장"으로 처리하세요.']);
  const rec = await library.get(id);
  if (!isOpenDraft(rec.data)) throw new ValidationError(['검토 대기 중인 초안이 아닙니다.']);
  if (rec.kind === 'postingAnalysis') return adoptPostingAnalysis(library, rec, now);

  const originalId = rec.data.draftFor;
  if (!originalId) {
    await library.update(id, { draft: false, adoptedAt: now }, { trusted: true });
    return { adopted: id };
  }
  if (kindOfId(originalId) !== rec.kind) throw new ValidationError(['원본과 초안의 종류가 다릅니다.']);
  const allowed = COPY_FIELDS[rec.kind] ?? [];
  const original = await library.get(originalId);
  const meaningful = changedDraftFields(rec, original);
  const chosen = Array.isArray(fields) ? fields : meaningful;
  if (Array.isArray(fields) && (!chosen.length || !chosen.every((f) => typeof f === 'string' && allowed.includes(f)))) throw new ValidationError(['복사할 수 없는 필드가 있습니다.']);
  const apply = chosen.filter((f) => meaningful.includes(f));
  const skipped = chosen.filter((f) => !meaningful.includes(f));
  if (!apply.length) throw new ValidationError(['원본에 옮길 새 내용이 없습니다. (선택한 칸이 비어 있거나 원본과 같거나 기본값입니다.)']);

  let defaults = {};
  try { defaults = withDefaults(rec.kind, {}, ''); } catch { /* 기본값 없음 */ }
  const patch = {};
  let body;
  for (const f of apply) {
    if (f === 'body') { body = rec.body; continue; }
    patch[f] = mergedValue(f, fieldValues(rec, f), original.data[f], defaults[f]).value;
  }
  const backup = await backupBeforeAdopt(library, original); // 원본이 바뀌기 전 모습을 .trash 에 남긴다
  await library.update(originalId, patch, { body });
  await library.trash(id);
  return { adopted: id, copiedInto: original.id, fields: apply, skipped, backup };
}

async function adoptVersion(library, verId, now) {
  const found = await findVersionById(library, verId);
  if (!found) throw new NotFoundError('버전');
  const { docId, version } = found;
  if (!isOpenDraft(version)) throw new ValidationError(['검토 대기 중인 초안이 아닙니다.']);
  const dir = safeJoin(library.root, 'documents', docId, 'versions', `v${String(version.number).padStart(3, '0')}`);
  await withLock(path.join(library.tmpDir, `ver-${docId}-${version.number}.lock`), async () => {
    const cur = JSON.parse(await fsp.readFile(path.join(dir, 'version.json'), 'utf8'));
    const next = { ...cur, draft: false, adoptedAt: now, updatedAt: now };
    await atomicWrite(path.join(dir, 'version.json'), JSON.stringify(next, null, 2) + '\n', { tmpDir: library.tmpDir });
  });
  return { adopted: verId };
}

/** 초안 버리기 = 휴지통으로. (추천함 항목은 dismissInbox) */
export async function dismissDraft(library, id) {
  if (!isId(id)) throw new Error('올바르지 않은 ID입니다.');
  const kind = kindOfId(id);
  if (kind === 'inbox') throw new ValidationError(['추천함 항목은 "무시"로 처리하세요.']);
  if (kind === 'version') {
    const found = await findVersionById(library, id);
    if (!found) throw new NotFoundError('버전');
    if (!isOpenDraft(found.version)) throw new ValidationError(['검토 대기 중인 초안이 아닙니다.']);
    const dir = safeJoin(library.root, 'documents', found.docId, 'versions', `v${String(found.version.number).padStart(3, '0')}`);
    await moveToTrash(library.root, dir, library._now());
    return { dismissed: id };
  }
  const rec = await library.get(id);
  if (!isOpenDraft(rec.data)) throw new ValidationError(['검토 대기 중인 초안이 아닙니다. 직접 만든 항목은 각 화면에서 휴지통으로 옮기세요.']);
  await library.trash(id);
  return { dismissed: id };
}

// ---------------------------------------------------------------- 추천함

const DEADLINE_RE = /^\d{4}-\d{2}-\d{2}$/;
const LEVELS = ['entry', 'junior', 'mid', 'senior'];

async function requireNewInbox(library, id) {
  if (!isId(id, 'inb')) throw new Error('올바르지 않은 추천 ID입니다.');
  const rec = await library.get(id);
  if (rec.data.status !== 'new') throw new ValidationError(['이미 처리한 추천입니다.']);
  return rec;
}

/** 이미 저장한 공고(postingId)와 연결해 수락 처리 ("공고로 저장" 화면 흐름 뒤에 부른다). */
export async function markInboxAccepted(library, id, postingId) {
  if (!isId(postingId, 'pst')) throw new Error('올바르지 않은 공고 ID입니다.');
  const rec = await requireNewInbox(library, id);
  await library.get(postingId);
  const now = library._now().toISOString();
  return library.update(rec.id, { status: 'accepted', acceptedPostingId: postingId, decidedAt: now, draft: false, adoptedAt: now }, { trusted: true });
}

/** 추천 정보만으로 공고를 바로 만든다 (URL 을 불러오지 않는 간단 수락). */
export async function acceptInbox(library, id) {
  const rec = await requireNewInbox(library, id);
  const d = rec.data;
  const year = Number.parseInt(d.yearGuess, 10);
  const level = LEVELS.includes(d.levelGuess) ? d.levelGuess : 'unknown';
  const hasDate = DEADLINE_RE.test(d.deadlineGuess);
  const posting = await library.create('posting', {
    url: d.url, sourceSite: new URL(d.url).hostname.replace(/^www\./, ''), companyName: d.companyName, title: d.title || d.url,
    level, levelText: d.levelGuess && level === 'unknown' ? d.levelGuess : '', year: Number.isInteger(year) ? year : new Date().getFullYear(),
    deadline: hasDate ? d.deadlineGuess : null, deadlineType: hasDate ? 'date' : 'unknown', captureMethod: 'inbox', fetchedAt: library._now().toISOString(),
  }, rec.body);
  await markInboxAccepted(library, id, posting.id);
  return posting;
}

/** 무시: 파일은 남기고 상태만 바꾼다 (같은 주소를 다시 추천받지 않게 중복 검사에 남는다). */
export async function dismissInbox(library, id) {
  const rec = await requireNewInbox(library, id);
  return library.update(rec.id, { status: 'dismissed', decidedAt: library._now().toISOString() });
}

