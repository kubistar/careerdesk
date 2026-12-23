// 지원 현황. 공고 하나에 지원 하나. 단계를 바꾸면 events 에 기록을 남기고, 제출 버전을 연결하면 그 버전을 제출본으로 잠근다.
import path from 'node:path';
import { isId } from './ids.js';
import { withLock } from './fsutil.js';
import { ENUMS } from './schema.js';
import { ValidationError, NotFoundError } from './store.js';
import { readVersion, submitVersion } from './documents.js';

async function requireApplication(library, id) {
  if (!isId(id, 'app')) throw new Error('올바르지 않은 지원 ID입니다.');
  const rec = await library.get(id);
  if (rec.kind !== 'application') throw new NotFoundError('지원 기록');
  return rec;
}

/** 공고에 대한 지원 현황을 만든다. 이미 있으면 새로 만들지 않고 그것을 돌려준다. */
export async function createApplication(library, postingId) {
  if (!isId(postingId, 'pst')) throw new Error('올바르지 않은 공고 ID입니다.');
  const posting = await library.get(postingId);
  if (posting.kind !== 'posting') throw new NotFoundError('공고');
  return withLock(path.join(library.tmpDir, `app-${postingId}.lock`), async () => {
    const existing = (await library.list('application')).find((a) => a.data.postingId === postingId);
    if (existing) return { record: existing, created: false };
    const now = library._now().toISOString();
    const p = posting.data;
    const record = await library.create('application', {
      postingId, companyId: p.companyId ?? null, stage: 'interested', result: 'pending',
      deadline: p.deadlineType === 'date' ? p.deadline : null, events: [{ stage: 'interested', at: now, note: '' }],
    }, '');
    return { record, created: true };
  });
}

/** 공고에서 지원 마감일로 쓸 값: 날짜로 정해진 마감일만, 아니면 null. */
export const postingDeadline = (posting) => (posting?.data?.deadlineType === 'date' && posting.data.deadline ? posting.data.deadline : null);

/**
 * 지원 현황에 보여 줄 마감일. 공고의 날짜 마감이 있으면 그것이 우선(공고 마감을 고치면 따라간다),
 * 공고에 날짜 마감이 없을 때만 지원 기록에 직접 적은 마감일을 쓴다.
 */
export function effectiveDeadline(application, posting) {
  return postingDeadline(posting) ?? application?.data?.deadline ?? null;
}

/**
 * 공고의 마감이 바뀌었을 때 그 공고의 지원 기록 마감일을 따라가게 맞춘다.
 * 지원 기록의 마감일이 (바뀌기 전) 공고 마감과 같았던 것만 바꾼다: 사용자가 지원 기록에 직접 다르게 적어 둔 날짜는 그대로 둔다.
 * 반환: 바뀐 지원 기록 ID 목록.
 */
export async function syncApplicationDeadlines(library, postingId, beforePosting, afterPosting) {
  const before = postingDeadline(beforePosting);
  const after = postingDeadline(afterPosting);
  if (before === after) return [];
  const changed = [];
  for (const a of await library.list('application')) {
    if (a.data.postingId !== postingId || (a.data.deadline ?? null) !== before) continue;
    await library.update(a.id, { deadline: after });
    changed.push(a.id);
  }
  return changed;
}

/** 단계 변경. 같은 단계로는 바꿀 수 없고, 바꾸면 events 에 {stage, at, note} 가 추가된다. */
export async function changeStage(library, id, stage, { note = '', baseHash } = {}) {
  if (!ENUMS.STAGES.includes(stage)) throw new ValidationError(['단계가 올바르지 않습니다.']);
  if (typeof note !== 'string' || note.length > 500) throw new ValidationError(['단계 메모가 올바르지 않거나 너무 깁니다.']);
  const cur = await requireApplication(library, id);
  if (cur.data.stage === stage) return cur;
  const at = library._now().toISOString();
  const patch = { stage, events: [...cur.data.events, { stage, at, note: note.trim() }] };
  if (stage === 'submitted' && !cur.data.submittedAt) patch.submittedAt = at;
  return library.update(id, patch, { baseHash: baseHash ?? cur.contentHash });
}

/** 결과·마감·면접 일정·메모 고치기. 단계와 제출 버전은 여기서 바꾸지 못한다. */
export async function updateApplication(library, id, patch = {}, { baseHash, body } = {}) {
  const allowed = {};
  if (patch.result !== undefined) allowed.result = patch.result;
  if (patch.deadline !== undefined) allowed.deadline = patch.deadline;
  if (patch.interviews !== undefined) allowed.interviews = patch.interviews;
  if (patch.tags !== undefined) allowed.tags = patch.tags;
  await requireApplication(library, id);
  return library.update(id, allowed, { baseHash, body });
}

/** 제출 버전을 연결하고 그 버전을 제출본으로 잠근다. */
export async function linkSubmittedVersion(library, id, docId, number) {
  const cur = await requireApplication(library, id);
  const { version } = await readVersion(library, docId, number);
  await submitVersion(library, docId, number);
  if (cur.data.submittedVersionIds.includes(version.id)) return cur;
  return library.update(id, { submittedVersionIds: [...cur.data.submittedVersionIds, version.id] }, { baseHash: cur.contentHash });
}

/** 지원 기록에서 연결만 뺀다. 버전의 제출 잠금은 풀리지 않는다. */
export async function unlinkSubmittedVersion(library, id, versionId) {
  if (!isId(versionId, 'ver')) throw new Error('올바르지 않은 버전 ID입니다.');
  const cur = await requireApplication(library, id);
  return library.update(id, { submittedVersionIds: cur.data.submittedVersionIds.filter((v) => v !== versionId) }, { baseHash: cur.contentHash });
}


/**
 * 화면의 "지원 상태" 하나(노션 지원상태와 같은 칸)를 단계·결과로 풀어 저장한다.
 * 지원 기록이 없으면 만든다. 단계가 바뀌면 events 에 남기고, 서류 제출로 처음 바뀌면 제출일을 적는다.
 * 불합격·마감·포기는 단계를 그대로 두고 결과만 바꾼다(어느 단계에서 떨어졌는지 남도록).
 */
export const APPLICATION_STATUSES = ['interested', 'preparing', 'submitted', 'doc_passed', 'interview', 'final_passed', 'failed', 'withdrawn'];

export function statusToPatch(status) {
  if (status === 'final_passed') return { stage: 'final', result: 'passed' };
  if (status === 'failed' || status === 'withdrawn') return { stage: null, result: status };
  if (ENUMS.STAGES.includes(status)) return { stage: status, result: 'pending' };
  return null;
}

/** 지원 기록의 단계·결과 → 화면 상태 키(APPLICATION_STATUSES 중 하나). */
export function statusOf(data) {
  if (!data) return null;
  if (data.result === 'failed' || data.result === 'withdrawn') return data.result;
  if (data.result === 'passed') return 'final_passed';
  return data.stage;
}

export async function setPostingStatus(library, postingId, status, { note = '' } = {}) {
  const want = statusToPatch(status);
  if (!want) throw new ValidationError(['지원 상태가 올바르지 않습니다.']);
  if (typeof note !== 'string' || note.length > 500) throw new ValidationError(['메모가 올바르지 않거나 너무 깁니다.']);
  const { record } = await createApplication(library, postingId);
  return withLock(path.join(library.tmpDir, `status-${record.id}.lock`), async () => {
    const cur = await requireApplication(library, record.id);
    const patch = {};
    const stage = want.stage ?? cur.data.stage;
    if (stage !== cur.data.stage) {
      const at = library._now().toISOString();
      patch.stage = stage;
      patch.events = [...cur.data.events, { stage, at, note: note.trim() }];
      if (stage === 'submitted' && !cur.data.submittedAt) patch.submittedAt = at;
    }
    if (want.result !== cur.data.result) patch.result = want.result;
    if (!Object.keys(patch).length) return cur;
    return library.update(cur.id, patch, { baseHash: cur.contentHash });
  });
}
