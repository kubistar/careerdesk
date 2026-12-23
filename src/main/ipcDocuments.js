// 서류·지원 현황 IPC. ipc.js 의 secure() 래퍼를 받아 쓴다 (발신 프레임 검사는 거기서 한다).
import path from 'node:path';
import { isId } from '../core/ids.js';
import { isInside } from '../core/fsutil.js';
import { fileText } from '../core/fileText.js';
import { ENUMS } from '../core/schema.js';
import {
  addVersion, readVersion, updateVersion, submitVersion, documentTree, coverLetterItems, createPostingCopy, createDocument,
} from '../core/documents.js';
import {
  createApplication, changeStage, updateApplication, linkSubmittedVersion, unlinkSubmittedVersion, setPostingStatus, APPLICATION_STATUSES,
} from '../core/applications.js';

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const MAX_JSON = 2_000_000;

function checkId(id, prefix, label = 'ID') {
  if (!isId(id, prefix)) throw new Error(`올바르지 않은 ${label}입니다.`);
  return id;
}
function checkNumber(n) {
  if (!Number.isInteger(n) || n < 1 || n > 99999) throw new Error('버전 번호가 올바르지 않습니다.');
  return n;
}
function checkObject(v, label) {
  if (!isPlainObject(v)) throw new Error(`${label}은(는) 객체여야 합니다.`);
  if (JSON.stringify(v).length > MAX_JSON) throw new Error(`${label}이(가) 너무 큽니다.`);
  return v;
}
const optStr = (v, max, label) => {
  if (v === undefined) return undefined;
  if (typeof v !== 'string' || v.length > max) throw new Error(`${label}이(가) 올바르지 않거나 너무 깁니다.`);
  return v;
};
const baseHashOf = (o) => (isPlainObject(o) && typeof o.baseHash === 'string' && /^[0-9a-f]{64}$/.test(o.baseHash) ? o.baseHash : undefined);

const summarize = (rec) => ({ id: rec.id, kind: rec.kind, data: rec.data, body: rec.body, contentHash: rec.contentHash });

/**
 * pickFile: main 이 넘겨 주는 파일 대화상자 함수. 사용자가 고른 경로(문자열) 또는 null(취소)을 돌려준다.
 * 렌더러는 파일 경로를 직접 보낼 수 없다.
 */
export function registerDocumentIpc({ secure, getState, pickFile, previewPdf }) {
  const lib = () => getState().library;

  secure('document:tree', async () => documentTree(lib()));
  secure('document:coverItems', async () => coverLetterItems(lib()));
  secure('document:readVersion', async (docId, number) => readVersion(lib(), checkId(docId, 'doc', '문서 ID'), checkNumber(number)));

  secure('document:addVersion', async (docId, input) => {
    checkId(docId, 'doc', '문서 ID');
    const o = checkObject(input, '버전 내용');
    // 앱에서 만드는 버전은 항상 사용자 작성. "파일" 형식은 importFile 로만 만든다.
    if (o.format !== 'markdown' && o.format !== 'cover_letter') throw new Error('형식은 markdown 또는 cover_letter 여야 합니다.');
    const basedOn = o.basedOn === undefined || o.basedOn === null ? null : checkId(o.basedOn, 'ver', '버전 ID');
    const r = await addVersion(lib(), docId, {
      format: o.format,
      content: o.format === 'markdown' ? optStr(o.content ?? '', 1_000_000, '본문') : undefined,
      items: o.format === 'cover_letter' ? o.items : undefined,
      note: optStr(o.note ?? '', 1000, '메모'),
      basedOn,
    });
    return { version: r.version, number: r.number };
  });

  secure('document:updateVersion', async (docId, number, patch) => {
    const p = checkObject(patch, '변경 내용');
    return updateVersion(lib(), checkId(docId, 'doc', '문서 ID'), checkNumber(number), {
      content: optStr(p.content, 1_000_000, '본문'), items: p.items, note: optStr(p.note, 1000, '메모'),
    });
  });

  secure('document:submitVersion', async (docId, number) => submitVersion(lib(), checkId(docId, 'doc', '문서 ID'), checkNumber(number)));

  secure('document:importFile', async (docId, opts) => {
    checkId(docId, 'doc', '문서 ID');
    const o = opts === undefined ? {} : checkObject(opts, '옵션');
    if (typeof pickFile !== 'function') throw new Error('파일 선택을 쓸 수 없습니다.');
    const picked = await pickFile();
    if (!picked) return null; // 사용자가 취소
    const paths = Array.isArray(picked) ? picked : [picked];
    const basedOn = o.basedOn === undefined || o.basedOn === null ? null : checkId(o.basedOn, 'ver', '버전 ID');
    const r = await addVersion(lib(), docId, {
      format: 'file', attachments: paths.map((sourcePath) => ({ sourcePath })), note: optStr(o.note ?? '', 1000, '메모'), basedOn,
    });
    return { version: r.version, number: r.number };
  });

  // 파일(PDF 등)로 새 서류 시작: 대화상자에서 고른 파일을 v001 로 넣는다. 취소면 아무것도 만들지 않는다.
  secure('document:createFromFile', async (opts) => {
    const o = checkObject(opts ?? {}, '옵션');
    if (!ENUMS.DOC_KINDS.includes(o.kind)) throw new Error('서류 종류가 올바르지 않습니다.');
    const title = optStr(o.title ?? '', 200, '제목').trim();
    if (typeof pickFile !== 'function') throw new Error('파일 선택을 쓸 수 없습니다.');
    const picked = await pickFile();
    if (!picked) return null;
    const sourcePath = Array.isArray(picked) ? picked[0] : picked;
    const fallback = path.basename(sourcePath).replace(/\.[^.]+$/, '').slice(0, 200).trim() || '첨부한 서류';
    const doc = await createDocument(lib(), { kind: o.kind, title: title || fallback });
    try {
      const r = await addVersion(lib(), doc.id, { format: 'file', attachments: [{ sourcePath }], note: optStr(o.note ?? '', 1000, '메모') ?? '' });
      return { document: summarize(doc), number: r.number };
    } catch (e) {
      await lib().trash(doc.id).catch(() => {}); // 첨부에 실패하면 빈 서류를 남기지 않는다(휴지통에서 되살릴 수 있음)
      throw e;
    }
  });

  /** 버전의 첨부 파일 하나 → 라이브러리 안 절대 경로(이름은 버전 기록에 있는 것만). */
  const versionFile = async (docId, number, name) => {
    checkId(docId, 'doc', '문서 ID'); checkNumber(number);
    if (typeof name !== 'string' || !name || name.length > 255) throw new Error('파일 이름이 올바르지 않습니다.');
    const full = await readVersion(lib(), docId, number);
    const f = (full.files ?? []).find((x) => x.name === name);
    if (!f) throw new Error('이 버전에 그런 첨부 파일이 없습니다.');
    const root = getState().libraryPath;
    const abs = path.resolve(root, f.relPath);
    if (!isInside(root, abs)) throw new Error('라이브러리 밖의 파일입니다.');
    return { abs, file: f, version: full.version };
  };
  // 첨부 파일의 글자(버전 비교용). PDF·md·txt 만.
  secure('document:fileText', async (docId, number, name) => {
    const { abs } = await versionFile(docId, number, name);
    const r = await fileText(lib(), abs, { name });
    return { text: r.text, pages: r.pages ?? null, truncated: r.truncated };
  });
  // PDF 미리보기 창(앱 안). PDF 만.
  secure('document:previewFile', async (docId, number, name) => {
    const { abs, file, version } = await versionFile(docId, number, name);
    if (path.extname(file.name).toLowerCase() !== '.pdf') throw new Error('PDF 만 앱 안에서 미리 볼 수 있습니다. 다른 파일은 "열기"를 쓰세요.');
    if (typeof previewPdf !== 'function') throw new Error('미리보기를 쓸 수 없습니다.');
    await previewPdf(abs, `${file.name} · v${String(version.number).padStart(3, '0')}`);
    return true;
  });

  secure('document:copyForPosting', async (baseDocId, postingId, opts) => {
    checkId(baseDocId, 'doc', '문서 ID');
    checkId(postingId, 'pst', '공고 ID');
    const o = opts === undefined ? {} : checkObject(opts, '옵션');
    const r = await createPostingCopy(lib(), baseDocId, postingId, { title: optStr(o.title, 280, '제목') });
    return { document: summarize(r.document), created: r.created };
  });

  // ---- 지원 현황
  secure('application:create', async (postingId) => {
    const r = await createApplication(lib(), checkId(postingId, 'pst', '공고 ID'));
    return { record: summarize(r.record), created: r.created };
  });
  secure('application:setStage', async (id, stage, opts) => {
    checkId(id, 'app', '지원 ID');
    if (typeof stage !== 'string' || !ENUMS.STAGES.includes(stage)) throw new Error('단계가 올바르지 않습니다.');
    const o = opts === undefined ? {} : checkObject(opts, '옵션');
    return summarize(await changeStage(lib(), id, stage, { note: optStr(o.note ?? '', 500, '메모'), baseHash: baseHashOf(o) }));
  });
  secure('application:setStatus', async (postingId, status) => {
    checkId(postingId, 'pst', '공고 ID');
    if (typeof status !== 'string' || !APPLICATION_STATUSES.includes(status)) throw new Error('지원 상태가 올바르지 않습니다.');
    return summarize(await setPostingStatus(lib(), postingId, status));
  });
  secure('application:update', async (id, patch, opts) => {
    checkId(id, 'app', '지원 ID');
    const p = checkObject(patch ?? {}, '변경 내용');
    const o = opts === undefined ? {} : checkObject(opts, '옵션');
    if (p.result !== undefined && !ENUMS.RESULTS.includes(p.result)) throw new Error('결과가 올바르지 않습니다.');
    if (p.deadline !== undefined && p.deadline !== null && !/^\d{4}-\d{2}-\d{2}$/.test(String(p.deadline))) throw new Error('마감일은 YYYY-MM-DD 형식이어야 합니다.');
    if (p.interviews !== undefined && !Array.isArray(p.interviews)) throw new Error('면접 일정은 목록이어야 합니다.');
    return summarize(await updateApplication(lib(), id, p, { baseHash: baseHashOf(o), body: optStr(o.body, 1_000_000, '메모') }));
  });
  secure('application:linkVersion', async (id, docId, number) => summarize(
    await linkSubmittedVersion(lib(), checkId(id, 'app', '지원 ID'), checkId(docId, 'doc', '문서 ID'), checkNumber(number))));
  secure('application:unlinkVersion', async (id, versionId) => summarize(
    await unlinkSubmittedVersion(lib(), checkId(id, 'app', '지원 ID'), checkId(versionId, 'ver', '버전 ID'))));
}
