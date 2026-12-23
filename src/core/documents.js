// 서류(이력서·자소서·포트폴리오)와 버전. 버전은 documents/<doc_id>/versions/vNNN/ 폴더에 저장한다.
//  - 번호는 mkdir(recursive:false)로 선점한다 (프로세스가 여럿이어도 번호가 겹치지 않음).
//  - version.json 은 마지막에 쓴다. version.json 이 없는 vNNN 폴더는 "만드는 중"으로 보고 목록에서 뺀다.
//  - 제출본(submitted)은 고칠 수 없다. 새 버전만 만들 수 있고, 제출 표시는 되돌릴 수 없다.
import fsp from 'node:fs/promises';
import path from 'node:path';
import { newId, isId } from './ids.js';
import { atomicWrite, safeJoin, mkdirUnique, withLock, sha256, sanitizeFilename } from './fsutil.js';
import { withDefaults, normalize, validate } from './schema.js';
import { ValidationError, NotFoundError } from './store.js';

export class LockedError extends Error {
  constructor(message = '제출한 버전은 고칠 수 없습니다. 새 버전으로 저장하세요.') {
    super(message);
    this.name = 'LockedError';
    this.code = 'LOCKED';
  }
}

export const MAX_ATTACH_BYTES = 30 * 1024 * 1024;
export const MAX_ATTACH_FILES = 5;
export const MAX_CONTENT_CHARS = 1_000_000;
export const MAX_ITEMS = 50;
const FORMATS = ['markdown', 'cover_letter', 'file'];
const COUNT_MODES = ['with_spaces', 'without_spaces'];
const RESERVED_NAMES = new Set(['content.md', 'items.json', 'version.json']);

export const versionDirName = (number) => `v${String(number).padStart(3, '0')}`;

function invalid(...msgs) {
  throw new ValidationError(msgs);
}

const isStr = (v) => typeof v === 'string';

/** 자소서 문항 검증·정리. 문항 번호는 순서대로 다시 매긴다. */
export function normalizeItems(items) {
  if (!Array.isArray(items)) invalid('자소서 문항은 목록이어야 합니다.');
  if (items.length > MAX_ITEMS) invalid(`문항은 최대 ${MAX_ITEMS}개입니다.`);
  const errors = [];
  const out = items.map((it, i) => {
    const label = `${i + 1}번 문항`;
    if (!it || typeof it !== 'object' || Array.isArray(it)) { errors.push(`${label}이 올바르지 않습니다.`); return null; }
    const question = isStr(it.question ?? '') ? String(it.question ?? '').replace(/\r\n?/g, '\n').trim() : '';
    const answer = isStr(it.answer ?? '') ? String(it.answer ?? '').replace(/\r\n?/g, '\n') : '';
    if (!isStr(it.question ?? '') || question.length > 1000) errors.push(`${label}: 질문이 너무 깁니다 (최대 1000자).`);
    if (!isStr(it.answer ?? '') || answer.length > 20000) errors.push(`${label}: 답이 너무 깁니다 (최대 20000자).`);
    let charLimit = it.charLimit ?? null;
    if (charLimit === 0 || charLimit === '') charLimit = null;
    if (charLimit !== null && !(Number.isInteger(charLimit) && charLimit > 0 && charLimit <= 100000)) errors.push(`${label}: 글자 수 제한은 1 이상의 정수여야 합니다.`);
    const countMode = it.countMode ?? 'with_spaces';
    if (!COUNT_MODES.includes(countMode)) errors.push(`${label}: 글자 수 방식은 with_spaces, without_spaces 중 하나여야 합니다.`);
    const ev = it.evidenceExperienceIds ?? [];
    if (!Array.isArray(ev) || !ev.every((x) => isId(x, 'exp'))) errors.push(`${label}: 근거 경험 연결이 올바르지 않습니다.`);
    return { no: i + 1, question, charLimit, countMode, answer, evidenceExperienceIds: Array.isArray(ev) ? [...new Set(ev)] : [] };
  });
  if (errors.length) throw new ValidationError(errors);
  return out;
}

// ---------------------------------------------------------------- 경로·읽기

function docDir(library, docId) {
  if (!isId(docId, 'doc')) throw new Error('올바르지 않은 문서 ID입니다.');
  return safeJoin(library.root, 'documents', docId);
}
function versionsDir(library, docId) {
  return safeJoin(docDir(library, docId), 'versions');
}
function versionDir(library, docId, number) {
  if (!Number.isInteger(number) || number < 1 || number > 99999) throw new Error('버전 번호가 올바르지 않습니다.');
  return safeJoin(versionsDir(library, docId), versionDirName(number));
}

async function requireDocument(library, docId) {
  const rec = await library.get(docId);
  if (rec.kind !== 'document') throw new NotFoundError('문서');
  return rec;
}

async function readVersionJson(dir) {
  const raw = await fsp.readFile(path.join(dir, 'version.json'), 'utf8');
  return JSON.parse(raw);
}

/** 버전 메타 목록(번호 순). 만드는 중이거나 읽을 수 없는 폴더는 건너뛴다. */
export async function listVersions(library, docId) {
  const dir = versionsDir(library, docId);
  let names = [];
  try {
    names = await fsp.readdir(dir);
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
  const out = [];
  for (const n of names) {
    const m = /^v(\d{3,})$/.exec(n);
    if (!m) continue;
    try {
      const v = await readVersionJson(path.join(dir, n));
      if (v && v.number === Number(m[1]) && v.docId === docId) out.push(v);
    } catch { /* 만드는 중이거나 깨진 폴더 */ }
  }
  return out.sort((a, b) => a.number - b.number);
}

export async function latestVersion(library, docId, { includeDrafts = false } = {}) {
  const all = await listVersions(library, docId);
  const usable = includeDrafts ? all : all.filter((v) => !v.draft);
  return usable.at(-1) ?? null;
}

/** 버전 하나(메타 + 내용). 첨부는 이름·크기·해시·라이브러리 안 상대 경로만 돌려준다. */
export async function readVersion(library, docId, number) {
  await requireDocument(library, docId);
  const dir = versionDir(library, docId, number);
  let version;
  try {
    version = await readVersionJson(dir);
  } catch (e) {
    if (e.code === 'ENOENT') throw new NotFoundError('버전');
    throw e;
  }
  const out = { version, content: null, items: null, files: [] };
  if (version.format === 'markdown') out.content = await fsp.readFile(path.join(dir, 'content.md'), 'utf8').catch(() => '');
  if (version.format === 'cover_letter') {
    try { out.items = JSON.parse(await fsp.readFile(path.join(dir, 'items.json'), 'utf8')); } catch { out.items = []; }
  }
  out.files = (version.files ?? []).map((f) => ({ ...f, relPath: `documents/${docId}/versions/${versionDirName(number)}/${f.name}` }));
  return out;
}

// ---------------------------------------------------------------- 첨부

/**
 * 첨부할 파일을 읽고 확인한다: 일반 파일, 허용 확장자, 크기 제한. 이름은 정리한다.
 * sourcePath 는 파일 대화상자에서 사용자가 고른 경로(또는 라이브러리 안 기존 첨부)만 들어온다.
 */
export async function prepareAttachment(sourcePath, { name } = {}) {
  if (typeof sourcePath !== 'string' || !sourcePath || sourcePath.includes('\0')) throw new Error('파일 경로가 올바르지 않습니다.');
  const st = await fsp.lstat(sourcePath);
  if (!st.isFile()) throw new Error('일반 파일만 첨부할 수 있습니다.');
  if (st.size > MAX_ATTACH_BYTES) throw new Error(`파일이 너무 큽니다 (최대 ${Math.round(MAX_ATTACH_BYTES / 1024 / 1024)}MB).`);
  const cleanName = sanitizeFilename(name ?? path.basename(sourcePath));
  const data = await fsp.readFile(sourcePath);
  return { name: cleanName, data, size: data.length, sha256: sha256(data) };
}

function uniqueName(name, used) {
  let candidate = name;
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let i = 2; used.has(candidate.toLowerCase()); i++) candidate = `${stem} (${i})${ext}`;
  used.add(candidate.toLowerCase());
  return candidate;
}

// ---------------------------------------------------------------- 만들기

/**
 * 새 버전. 항상 새 번호를 선점하므로 기존 버전은 바뀌지 않는다.
 * input: {format, content?, items?, attachments?: [{sourcePath, name?}], note, basedOn, origin, aiAgent, draft}
 */
export async function addVersion(library, docId, input = {}) {
  await requireDocument(library, docId);
  const format = input.format ?? 'markdown';
  if (!FORMATS.includes(format)) invalid('형식은 markdown, cover_letter, file 중 하나여야 합니다.');

  let content = null;
  let items = null;
  let prepared = [];
  if (format === 'markdown') {
    content = input.content ?? '';
    if (!isStr(content) || content.length > MAX_CONTENT_CHARS) invalid('본문이 올바르지 않거나 너무 깁니다.');
    content = content.replace(/\r\n?/g, '\n');
  } else if (format === 'cover_letter') {
    items = normalizeItems(input.items ?? []);
  } else {
    const att = input.attachments;
    if (!Array.isArray(att) || att.length < 1) invalid('첨부할 파일이 필요합니다.');
    if (att.length > MAX_ATTACH_FILES) invalid(`한 버전에 첨부할 수 있는 파일은 최대 ${MAX_ATTACH_FILES}개입니다.`);
    const used = new Set(RESERVED_NAMES);
    for (const a of att) {
      const p = await prepareAttachment(a.sourcePath, { name: a.name });
      p.name = uniqueName(p.name, used);
      prepared.push(p);
    }
  }
  if (input.attachments && format !== 'file') invalid('첨부 파일은 "파일" 형식 버전에만 넣을 수 있습니다.');

  const now = library._now().toISOString();
  const base = withDefaults('version', {
    docId, format, note: input.note ?? '', basedOn: input.basedOn ?? null,
    origin: input.origin === 'ai' ? 'ai' : 'user', aiAgent: input.aiAgent ?? null, draft: Boolean(input.draft),
    files: prepared.map((p) => ({ name: p.name, size: p.size, sha256: p.sha256 })),
  }, now);

  const vroot = versionsDir(library, docId);
  const slot = await mkdirUnique(vroot, 'v');
  try {
    const data = normalize('version', { id: newId('ver', library._now()), ...base, number: slot.number });
    const ordered = { id: data.id, docId: data.docId, number: data.number, format: data.format, files: data.files, note: data.note, basedOn: data.basedOn,
      origin: data.origin, aiAgent: data.aiAgent, draft: data.draft, submitted: false, createdAt: data.createdAt, updatedAt: data.updatedAt,
      draftFor: data.draftFor, adoptedAt: data.adoptedAt, tags: data.tags };
    const errors = validate('version', ordered);
    if (errors.length) throw new ValidationError(errors);
    const opts = { tmpDir: library.tmpDir };
    if (format === 'markdown') await atomicWrite(path.join(slot.path, 'content.md'), content, opts);
    if (format === 'cover_letter') await atomicWrite(path.join(slot.path, 'items.json'), JSON.stringify(items, null, 2) + '\n', opts);
    for (const p of prepared) await atomicWrite(path.join(slot.path, p.name), p.data, opts);
    await atomicWrite(path.join(slot.path, 'version.json'), JSON.stringify(ordered, null, 2) + '\n', opts);
    return { version: ordered, number: slot.number };
  } catch (e) {
    await fsp.rm(slot.path, { recursive: true, force: true }).catch(() => {});
    throw e;
  }
}

/** 새 서류. 원본은 baseDocId=null. */
export async function createDocument(library, { kind, title, tags } = {}) {
  return library.create('document', { kind, title, baseDocId: null, postingId: null, ...(tags ? { tags } : {}) }, '');
}

/**
 * 공고용 사본. 원본의 최신(초안 아닌) 버전을 새 서류의 v001 로 복사한다.
 * 같은 원본·공고의 사본이 이미 있으면 새로 만들지 않고 그것을 돌려준다.
 * 사본의 사본을 만들려 하면 그 원본으로 거슬러 올라간다.
 */
export async function createPostingCopy(library, baseDocId, postingId, { title } = {}) {
  let base = await requireDocument(library, baseDocId);
  if (base.data.baseDocId) base = await requireDocument(library, base.data.baseDocId);
  if (!isId(postingId, 'pst')) throw new Error('올바르지 않은 공고 ID입니다.');
  const posting = await library.get(postingId);
  if (posting.kind !== 'posting') throw new NotFoundError('공고');

  return withLock(path.join(library.tmpDir, `copy-${base.id}-${postingId}.lock`), async () => {
    const existing = (await library.list('document')).find((d) => d.data.baseDocId === base.id && d.data.postingId === postingId);
    if (existing) return { document: existing, created: false, version: null };
    const label = [posting.data.companyName, posting.data.title].filter(Boolean).join(' ');
    const doc = await library.create('document', {
      kind: base.data.kind, title: (title?.trim() || `${base.data.title} - ${label}`).slice(0, 280), baseDocId: base.id, postingId,
    }, '');
    const src = await latestVersion(library, base.id);
    let version = null;
    if (src) {
      const note = `원본 v${String(src.number).padStart(3, '0')}에서 복사`;
      const full = await readVersion(library, base.id, src.number);
      const copyInput = { format: src.format, note, basedOn: src.id };
      if (src.format === 'markdown') copyInput.content = full.content;
      else if (src.format === 'cover_letter') copyInput.items = full.items;
      else copyInput.attachments = full.files.map((f) => ({ sourcePath: safeJoin(library.root, ...f.relPath.split('/')), name: f.name }));
      version = (await addVersion(library, doc.id, copyInput)).version;
    }
    return { document: doc, created: true, version };
  });
}

// ---------------------------------------------------------------- 고치기·제출 잠금

/** 제출하지 않은 버전의 내용·메모를 그 자리에서 고친다. 제출본이면 LockedError. */
export async function updateVersion(library, docId, number, patch = {}) {
  const dir = versionDir(library, docId, number);
  return withLock(path.join(library.tmpDir, `ver-${docId}-${number}.lock`), async () => {
    let v;
    try { v = await readVersionJson(dir); } catch (e) {
      if (e.code === 'ENOENT') throw new NotFoundError('버전');
      throw e;
    }
    if (v.submitted) throw new LockedError();
    const opts = { tmpDir: library.tmpDir };
    if (patch.content !== undefined) {
      if (v.format !== 'markdown') invalid('이 버전은 본문을 고칠 수 없습니다.');
      if (!isStr(patch.content) || patch.content.length > MAX_CONTENT_CHARS) invalid('본문이 올바르지 않거나 너무 깁니다.');
      await atomicWrite(path.join(dir, 'content.md'), patch.content.replace(/\r\n?/g, '\n'), opts);
    }
    if (patch.items !== undefined) {
      if (v.format !== 'cover_letter') invalid('이 버전은 자소서 문항을 고칠 수 없습니다.');
      await atomicWrite(path.join(dir, 'items.json'), JSON.stringify(normalizeItems(patch.items), null, 2) + '\n', opts);
    }
    const next = { ...v, updatedAt: library._now().toISOString() };
    if (patch.note !== undefined) {
      if (!isStr(patch.note) || patch.note.length > 1000) invalid('버전 메모가 올바르지 않거나 너무 깁니다.');
      next.note = patch.note.trim();
    }
    await atomicWrite(path.join(dir, 'version.json'), JSON.stringify(next, null, 2) + '\n', opts);
    return next;
  });
}

/** 제출본으로 표시한다. 한 번 표시하면 되돌릴 수 없다(여러 번 불러도 같은 결과). */
export async function submitVersion(library, docId, number) {
  const dir = versionDir(library, docId, number);
  return withLock(path.join(library.tmpDir, `ver-${docId}-${number}.lock`), async () => {
    let v;
    try { v = await readVersionJson(dir); } catch (e) {
      if (e.code === 'ENOENT') throw new NotFoundError('버전');
      throw e;
    }
    if (v.submitted) return v;
    if (v.draft) throw new ValidationError(['AI 초안은 채택하기 전에는 제출본으로 표시할 수 없습니다.']);
    const next = { ...v, submitted: true, updatedAt: library._now().toISOString() };
    await atomicWrite(path.join(dir, 'version.json'), JSON.stringify(next, null, 2) + '\n', { tmpDir: library.tmpDir });
    return next;
  });
}

/** 모든 서류와 버전 메타 (화면의 트리용). 내용은 넣지 않는다. */
export async function documentTree(library) {
  const docs = await library.list('document');
  const out = [];
  for (const d of docs) {
    out.push({ id: d.id, kind: d.kind, data: d.data, body: d.body, contentHash: d.contentHash, versions: await listVersions(library, d.id) });
  }
  return out;
}

/** 자소서 서류마다 최신(초안 아닌) 버전의 문항. 경험 "쓰이는 곳" 계산용. */
export async function coverLetterItems(library) {
  const docs = (await library.list('document')).filter((d) => d.data.kind === 'cover_letter');
  const out = [];
  for (const d of docs) {
    const latest = await latestVersion(library, d.id);
    if (!latest || latest.format !== 'cover_letter') continue;
    const full = await readVersion(library, d.id, latest.number);
    out.push({ docId: d.id, title: d.data.title, number: latest.number, versionId: latest.id, items: full.items ?? [] });
  }
  return out;
}
