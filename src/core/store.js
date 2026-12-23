// Library: 폴더에 저장된 .md 엔티티를 읽고 쓰는 저장소. 인덱스 파일 없이 매번 폴더를 훑는다.
import fsp from 'node:fs/promises';
import path from 'node:path';
import { KIND_TO_PREFIX, newId, parseId, isId } from './ids.js';
import * as fm from './frontmatter.js';
import { atomicWrite, safeJoin, withLock, moveToTrash, sha256 } from './fsutil.js';
import { withDefaults, normalize, validate } from './schema.js';

export const SCHEMA_VERSION = 1;

export class ConflictError extends Error {
  constructor(message = '다른 곳에서 먼저 바뀌었습니다. 다시 불러오거나 사본으로 저장하세요.') {
    super(message);
    this.name = 'ConflictError';
    this.code = 'CONFLICT';
  }
}
export class ValidationError extends Error {
  constructor(errors) {
    super(`입력이 올바르지 않습니다: ${errors.join(' / ')}`);
    this.name = 'ValidationError';
    this.code = 'INVALID';
    this.errors = errors;
  }
}
export class NotFoundError extends Error {
  constructor(what = '항목') {
    super(`${what}을(를) 찾을 수 없습니다.`);
    this.name = 'NotFoundError';
    this.code = 'NOT_FOUND';
  }
}

// kind → 저장 위치. top: 최상위 폴더, entityDir: ID 이름의 폴더를 만드는지, file: 그 폴더 안 파일명,
// parent: 상위 엔티티가 있는 경우 {key(상위 ID 필드), kind, sub(하위 폴더)}
const LAYOUT = {
  company: { top: 'companies', entityDir: true, file: 'company.md' },
  companyPage: { top: 'companies', parent: { key: 'companyId', sub: 'pages' } },
  companyAnswer: { top: 'companies', parent: { key: 'companyId', sub: 'answers' } },
  role: { top: 'roles' },
  posting: { top: 'postings', entityDir: true, file: 'posting.md' },
  postingAnalysis: { top: 'postings', parent: { key: 'postingId', sub: 'analyses' } },
  experience: { top: 'experiences' },
  interviewQuestion: { top: 'interview' },
  document: { top: 'documents', entityDir: true, file: 'document.md' },
  application: { top: 'applications' },
  inbox: { top: 'inbox' },
};

export const SUPPORTED_KINDS = Object.keys(LAYOUT);

// AI 초안 표시 필드. 사용자 화면(IPC)이 보내는 수정으로는 바꿀 수 없고, 채택 기능(drafts.js)·MCP 도구만 trusted 로 바꾼다.
export const PROTECTED_FIELDS = ['origin', 'aiAgent', 'draft', 'adoptedAt'];

export class Library {
  constructor(root, { now = () => new Date() } = {}) {
    if (typeof root !== 'string' || !root) throw new Error('라이브러리 경로가 필요합니다.');
    this.root = path.resolve(root);
    this._now = now;
    // 읽은 파일 캐시: 파일 경로 → {key(수정 시각·크기), rec}. 파일이 바뀌면 key 가 달라져 다시 읽는다.
    // 다른 프로세스(MCP·사용자)가 고친 파일도 stat 으로 알아챈다. 돌려줄 때는 복사본을 준다.
    this._cache = new Map();
    this._listCache = null; // enableListCache() 를 부른 곳(앱 main)에서만 쓴다
  }

  /**
   * 종류별 목록을 기억해 두고 다시 쓴다(앱 main 전용). 이 객체로 쓰면 바로 비우고, 다른 프로세스가 고친 것은
   * 폴더 감시(invalidate)로 비운다. 감시가 놓친 변경도 ttlMs 가 지나면 다시 읽는다.
   */
  enableListCache({ ttlMs = 20_000, now = () => Date.now() } = {}) {
    this._listCache = new Map();
    this._listTtl = ttlMs;
    this._listNow = now;
  }

  /** 목록 기억을 비운다. kinds 가 없으면 전부. */
  invalidate(kinds) {
    this._listGen = (this._listGen ?? 0) + 1;
    if (!this._listCache) return;
    if (!Array.isArray(kinds)) this._listCache.clear();
    else for (const k of kinds) this._listCache.delete(k);
  }

  get tmpDir() { return path.join(this.root, '.tmp'); }
  get logsDir() { return path.join(this.root, '.logs'); }
  get trashDir() { return path.join(this.root, '.trash'); }

  async init() {
    await fsp.mkdir(this.root, { recursive: true });
    await fsp.mkdir(this.tmpDir, { recursive: true });
    const meta = path.join(this.root, 'library.json');
    let info = null;
    try {
      info = JSON.parse(await fsp.readFile(meta, 'utf8'));
    } catch (e) {
      if (e.code !== 'ENOENT') throw new Error(`library.json을 읽을 수 없습니다: ${e.message}`);
    }
    if (!info) {
      await withLock(path.join(this.tmpDir, 'init.lock'), async () => {
        try {
          await fsp.access(meta);
        } catch {
          info = { schemaVersion: SCHEMA_VERSION, createdAt: this._now().toISOString() };
          await atomicWrite(meta, JSON.stringify(info, null, 2) + '\n', { tmpDir: this.tmpDir });
        }
      });
      if (!info) info = JSON.parse(await fsp.readFile(meta, 'utf8'));
    }
    if (typeof info.schemaVersion !== 'number' || info.schemaVersion > SCHEMA_VERSION) {
      throw new Error('이 라이브러리는 더 새로운 버전의 CareerDesk로 만들어졌습니다. 앱을 업데이트하세요.');
    }
    await fsp.mkdir(this.logsDir, { recursive: true });
    return info;
  }

  /** 종류별 최상위 폴더(절대 경로). */
  kindDir(kind) {
    const l = LAYOUT[kind];
    if (!l) throw new Error(`지원하지 않는 종류입니다: ${kind}`);
    return safeJoin(this.root, l.top);
  }

  _fileFor(kind, id, parentId) {
    const l = LAYOUT[kind];
    if (!l) throw new Error(`지원하지 않는 종류입니다: ${kind}`);
    if (!isId(id, KIND_TO_PREFIX[kind])) throw new Error('올바르지 않은 ID입니다.');
    if (l.entityDir) return safeJoin(this.root, l.top, id, l.file);
    if (l.parent) {
      if (!isId(parentId, 'cmp') && !isId(parentId, 'pst')) throw new Error('상위 항목 ID가 올바르지 않습니다.');
      return safeJoin(this.root, l.top, parentId, l.parent.sub, `${id}.md`);
    }
    return safeJoin(this.root, l.top, `${id}.md`);
  }

  /** 휴지통으로 옮길 단위(폴더 엔티티는 폴더 전체). */
  _unitFor(kind, file) {
    return LAYOUT[kind].entityDir ? path.dirname(file) : file;
  }

  async _locate(id, parentId) {
    const p = parseId(id);
    if (!p) throw new Error('올바르지 않은 ID입니다.');
    const kind = p.kind;
    const l = LAYOUT[kind];
    if (!l) throw new Error(`아직 지원하지 않는 종류입니다: ${kind}`);
    if (!l.parent) return { kind, file: this._fileFor(kind, id) };
    if (parentId) return { kind, file: this._fileFor(kind, id, parentId) };
    // 상위 폴더들을 훑어 찾는다.
    let names = [];
    try {
      names = await fsp.readdir(safeJoin(this.root, l.top));
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
    for (const n of names) {
      if (!isId(n)) continue;
      const f = safeJoin(this.root, l.top, n, l.parent.sub, `${id}.md`);
      try {
        await fsp.access(f);
        return { kind, file: f };
      } catch { /* 다음 */ }
    }
    throw new NotFoundError();
  }

  async _read(kind, file) {
    let raw; let key;
    try {
      const st = await fsp.stat(file, { bigint: true });
      key = `${st.mtimeNs}:${st.ctimeNs}:${st.size}`;
      const hit = this._cache.get(file);
      if (hit && hit.key === key && hit.rec.kind === kind) return structuredClone(hit.rec);
      raw = await fsp.readFile(file, 'utf8');
    } catch (e) {
      if (e.code === 'ENOENT') { this._cache.delete(file); throw new NotFoundError(); }
      throw e;
    }
    const { data, body } = fm.parse(raw);
    const rec = { id: data.id, kind, data, body, contentHash: sha256(raw), path: file };
    if (this._cache.size > 50_000) this._cache.clear();
    this._cache.set(file, { key, rec });
    return structuredClone(rec);
  }

  async get(id, { parentId } = {}) {
    const { kind, file } = await this._locate(id, parentId);
    const rec = await this._read(kind, file);
    if (rec.id !== id) throw new Error('파일 안의 id가 파일 이름과 다릅니다.');
    return rec;
  }

  /** 종류별 목록. 읽을 수 없는 파일은 건너뛰고 onError 로 알린다. */
  async list(kind, { onError } = {}) {
    const l = LAYOUT[kind];
    if (!l) throw new Error(`지원하지 않는 종류입니다: ${kind}`);
    // 오류를 알려 달라는 호출(onError)은 매번 폴더를 읽는다.
    if (this._listCache && !onError) {
      const hit = this._listCache.get(kind);
      if (hit && this._listNow() - hit.at < this._listTtl) return structuredClone(hit.items);
      const gen = this._listGen ?? 0;
      const items = await this._listFromDisk(kind, l);
      // 읽는 사이 무언가 썼다면(gen 이 바뀜) 기억하지 않는다.
      if ((this._listGen ?? 0) === gen) this._listCache.set(kind, { at: this._listNow(), items: structuredClone(items) });
      return items;
    }
    return this._listFromDisk(kind, l, onError);
  }

  async _listFromDisk(kind, l, onError) {
    const top = this.kindDir(kind);
    let names;
    try {
      names = await fsp.readdir(top);
    } catch (e) {
      if (e.code === 'ENOENT') return [];
      throw e;
    }
    const files = []; // [파일 경로, 파일 이름이 가리키는 id]
    for (const n of names) {
      if (l.entityDir) {
        if (isId(n, KIND_TO_PREFIX[kind])) files.push([path.join(top, n, l.file), n]);
      } else if (l.parent) {
        if (!isId(n)) continue;
        const sub = path.join(top, n, l.parent.sub);
        let subNames = [];
        try { subNames = await fsp.readdir(sub); } catch { continue; }
        for (const s of subNames) if (s.endsWith('.md') && isId(s.slice(0, -3), KIND_TO_PREFIX[kind])) files.push([path.join(sub, s), s.slice(0, -3)]);
      } else if (n.endsWith('.md') && isId(n.slice(0, -3), KIND_TO_PREFIX[kind])) {
        files.push([path.join(top, n), n.slice(0, -3)]);
      }
    }
    // 여러 파일을 동시에 읽되(한 번에 최대 32개) 결과 순서는 폴더 순서 그대로 둔다.
    const slots = new Array(files.length);
    let next = 0;
    const worker = async () => {
      while (next < files.length) {
        const i = next++;
        const [f, expectedId] = files[i];
        try {
          const rec = await this._read(kind, f);
          // 파일 안의 id 가 파일(폴더) 이름과 다르면 믿지 않는다(다른 항목을 흉내 내는 파일).
          if (rec.id !== expectedId) {
            const err = new Error('파일 안의 id가 파일 이름과 다릅니다.');
            err.code = 'ID_MISMATCH';
            slots[i] = { error: err, path: f };
            continue;
          }
          slots[i] = { rec };
        } catch (e) {
          if (e.code === 'NOT_FOUND') continue;
          slots[i] = { error: e, path: f };
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(32, files.length) }, worker));
    const out = [];
    for (const s of slots) {
      if (!s) continue;
      if (s.rec) out.push(s.rec);
      else onError?.({ path: s.path, error: s.error });
    }
    return out;
  }

  /** 새 엔티티 생성. 항상 새 ID. */
  async create(kind, input = {}, body = '') {
    const l = LAYOUT[kind];
    if (!l) throw new Error(`아직 지원하지 않는 종류입니다: ${kind}`);
    const now = this._now();
    const id = newId(KIND_TO_PREFIX[kind], now);
    const { id: _ignored, ...rest } = input;
    const data = normalize(kind, { id, ...withDefaults(kind, rest, now.toISOString()) });
    // 키 순서: id 먼저
    const ordered = { id, ...Object.fromEntries(Object.entries(data).filter(([k]) => k !== 'id')) };
    const errors = validate(kind, ordered);
    if (errors.length) throw new ValidationError(errors);
    const parentId = l.parent ? ordered[l.parent.key] : undefined;
    const file = this._fileFor(kind, id, parentId);
    if (l.parent) {
      try {
        await fsp.access(safeJoin(this.root, l.top, parentId));
      } catch {
        throw new NotFoundError('상위 항목');
      }
    }
    await atomicWrite(file, fm.stringify(ordered, body), { tmpDir: this.tmpDir });
    this.invalidate();
    return this._read(kind, file);
  }

  /**
   * 수정. baseHash 가 있으면 현재 파일 해시와 같을 때만 저장한다(다르면 ConflictError).
   * patch 는 얕게 합치며 id·createdAt 은 바꿀 수 없다. body 가 undefined 면 본문 유지.
   */
  async update(id, patch = {}, { baseHash, body, trusted = false } = {}) {
    if (!trusted) {
      const bad = PROTECTED_FIELDS.filter((k) => k in patch);
      if (bad.length) throw new ValidationError([`${bad.join(', ')} 은(는) 이 경로로 바꿀 수 없습니다.`]);
    }
    const { kind, file } = await this._locate(id);
    return withLock(path.join(this.tmpDir, `${id}.lock`), async () => {
      const cur = await this._read(kind, file);
      if (baseHash && cur.contentHash !== baseHash) throw new ConflictError();
      const { id: _i, createdAt: _c, ...allowed } = patch;
      const data = normalize(kind, { ...cur.data, ...allowed, updatedAt: this._now().toISOString() });
      const errors = validate(kind, data);
      if (errors.length) throw new ValidationError(errors);
      await atomicWrite(file, fm.stringify(data, body === undefined ? cur.body : body), { tmpDir: this.tmpDir });
      this.invalidate();
      return this._read(kind, file);
    });
  }

  /** 휴지통으로 이동(되돌릴 수 있음). 이동한 위치를 돌려준다. */
  async trash(id) {
    const { kind, file } = await this._locate(id);
    await this._read(kind, file); // 존재 확인
    let dest;
    try { dest = await moveToTrash(this.root, this._unitFor(kind, file), this._now()); } finally { this.invalidate(); }
    if (kind === 'companyPage') {
      // 홈페이지 원문(.source.html.txt)도 함께 옮긴다.
      const src = file.replace(/\.md$/, '.source.html.txt');
      try { await fsp.access(src); await moveToTrash(this.root, src, this._now()); } catch { /* 원문이 없으면 건너뜀 */ }
    }
    return dest;
  }
}
