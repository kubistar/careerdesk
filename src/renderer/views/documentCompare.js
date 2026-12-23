// 서류 버전 비교: 같은 서류의 두 버전, 또는 공고용 사본과 원본의 버전을 나란히 놓고 바뀐 곳만 짚어 보여 준다.
// 주소: #/documents/{docId}/compare/{이전}/{이후}. 버전 표기는 같은 서류면 "3", 다른 서류(원본·사본)면 "doc_xxx.3".
import { h } from '../ui/dom.js';
import { card, button, badge, select, emptyState } from '../ui/components.js';
import { api } from '../api.js';
import { isId } from '../ui/ids.js';
import { FORMAT_LABELS, formatDateTime, versionDirName } from '../ui/format.js';
import { diffText, diffItems, foldRows } from '../ui/diff.js';

const vLabel = (n) => versionDirName(n);

/** "3" 또는 "doc_x.3" → {docId, number}. 잘못되면 null. */
export function parseRef(ref, docId) {
  const m = /^(?:(doc_[A-Za-z0-9_-]+)\.)?(\d{1,6})$/.exec(String(ref ?? ''));
  if (!m) return null;
  const id = m[1] ?? docId;
  return isId(id, 'doc') ? { docId: id, number: Number(m[2]) } : null;
}
const refOf = (docId, number, ownDocId) => (docId === ownDocId ? String(number) : `${docId}.${number}`);

/** 비교할 수 있는 버전 목록: 이 서류 + (사본이면) 원본 + (원본이면) 사본들. 최신이 위. */
export function comparableVersions(doc, tree) {
  const docs = [doc];
  const base = doc.data.baseDocId ? tree.find((x) => x.id === doc.data.baseDocId) : null;
  if (base) docs.push(base);
  else docs.push(...tree.filter((x) => x.data.baseDocId === doc.id));
  return docs.flatMap((d) => [...d.versions].sort((a, b) => b.number - a.number).map((v) => ({
    doc: d, version: v, ref: refOf(d.id, v.number, doc.id),
    label: `${d.id === doc.id ? '' : `${d.data.title} · `}${vLabel(v.number)} · ${formatDateTime(v.createdAt)}${v.submitted ? ' · 제출본' : ''}${v.note ? ` · ${v.note}` : ''}`,
  })));
}

/** 기본 짝: 이후 = 고른 버전(없으면 최신), 이전 = 그 버전이 바탕으로 삼은 버전(없으면 바로 앞 번호). */
export function defaultPair(doc, tree, wantNumber) {
  const all = comparableVersions(doc, tree);
  const own = all.filter((x) => x.doc.id === doc.id);
  const after = own.find((x) => x.version.number === wantNumber) ?? own[0] ?? null;
  if (!after) return { before: null, after: null };
  const before = all.find((x) => x.version.id && x.version.id === after.version.basedOn && x !== after)
    ?? own.filter((x) => x.version.number < after.version.number)[0]
    ?? all.find((x) => x !== after) ?? null;
  return { before, after };
}

/** 자소서 문항을 한 덩어리 글로(글 버전과 비교할 때). */
const itemsAsText = (items) => (items ?? []).map((it, i) => `[${i + 1}] ${it.question ?? ''}\n${it.answer ?? ''}`).join('\n\n');

export async function render(ctx, { doc, tree }) {
  const all = comparableVersions(doc, tree);
  const pick = (ref) => {
    const r = parseRef(ref, doc.id);
    return r ? all.find((x) => x.doc.id === r.docId && x.version.number === r.number) ?? null : null;
  };
  // 두 개 다 오면 그 짝, 하나만 오면 그 버전(이후)과 바탕 버전, 없으면 최신과 그 바탕.
  let before = ctx.segments[3] ? pick(ctx.segments[2]) : null;
  let after = ctx.segments[3] ? pick(ctx.segments[3]) : null;
  if (!before || !after) {
    const d = defaultPair(doc, tree, Number.parseInt(ctx.segments[3] ? '' : ctx.segments[2] ?? '', 10));
    before = before ?? d.before;
    after = after ?? d.after;
  }
  const back = h('p', null, h('a', { href: `#/documents/${doc.id}${after && after.doc.id === doc.id ? `/${after.version.number}` : ''}` }, '← 서류로 돌아가기'));
  if (all.length < 2 || !before || !after) {
    return h('div', { class: 'stack' }, back, card('버전 비교', emptyState('비교할 버전이 두 개 이상 있어야 합니다.', '"새 버전으로 저장"으로 버전을 하나 더 만들면 이전 버전과 비교할 수 있습니다.')));
  }

  const go = (b, a) => ctx.navigate(`#/documents/${doc.id}/compare/${encodeURIComponent(b)}/${encodeURIComponent(a)}`);
  const opts = all.map((x) => [x.ref, x.label]);
  const selBefore = select(opts, before.ref, { onChange: () => go(selBefore.value, selAfter.value) });
  const selAfter = select(opts, after.ref, { onChange: () => go(selBefore.value, selAfter.value) });
  selBefore.dataset.compare = 'before';
  selAfter.dataset.compare = 'after';
  const swap = button('⇄ 바꾸기', { action: 'compare-swap', title: '이전·이후를 맞바꿉니다', onClick: () => go(after.ref, before.ref) });

  const [A, B] = await Promise.all([api.readVersion(before.doc.id, before.version.number), api.readVersion(after.doc.id, after.version.number)]);
  let onlyChanges = true;
  const body = h('div', { dataset: { role: 'compare-body' } });
  const summary = h('div', { class: 'compare-summary', dataset: { role: 'compare-summary' } });
  const toggle = h('label', { class: 'muted compare-toggle' }, h('input', { type: 'checkbox', checked: true, dataset: { role: 'only-changes' } }), ' 바뀐 곳만 보기');
  toggle.querySelector('input').addEventListener('change', (e) => { onlyChanges = e.target.checked; draw(); });

  const fmtA = A.version.format; const fmtB = B.version.format;
  // 첨부 파일 버전은 PDF·md·txt 에서 뽑은 글자로 비교한다(docx·hwp 는 파일 정보만).
  const [fileA, fileB] = await Promise.all([fileVersionText(A), fileVersionText(B)]);
  const draw = () => {
    if (fmtA === 'file' || fmtB === 'file') {
      const bad = [fileA, fileB].find((x) => x && !x.ok);
      if (bad) {
        summary.replaceChildren(h('span', { class: 'muted' }, bad.message));
        body.replaceChildren(fileCompare(A, B));
        return;
      }
      const ta = fmtA === 'file' ? fileA.text : fmtA === 'cover_letter' ? itemsAsText(A.items) : (A.content ?? '');
      const tb = fmtB === 'file' ? fileB.text : fmtB === 'cover_letter' ? itemsAsText(B.items) : (B.content ?? '');
      const { rows, stats } = diffText(ta, tb);
      const note = [fileA, fileB].some((x) => x?.truncated) ? ' · 긴 파일이라 앞부분만 비교' : '';
      summary.replaceChildren(h('span', null, statLine(stats, `바뀐 줄 ${stats.changedLines}`), h('span', { class: 'muted' }, ` · 첨부 파일에서 뽑은 글자로 비교${note}`)));
      body.replaceChildren(
        stats.identical ? emptyState('두 버전의 글자가 같습니다.', '글자는 같아도 글꼴·배치가 다를 수 있습니다. 미리보기로 확인하세요.') : diffBlock(rows, onlyChanges),
        h('details', { class: 'compare-files' }, h('summary', null, '파일 정보 비교'), fileCompare(A, B)));
      return;
    }
    if (fmtA === 'cover_letter' && fmtB === 'cover_letter') {
      const rows = diffItems(A.items ?? [], B.items ?? []);
      const changed = rows.filter((r) => r.status !== 'same');
      summary.replaceChildren(h('span', null, statLine(rows.reduce((s, r) => ({ added: s.added + r.answer.stats.added, removed: s.removed + r.answer.stats.removed }), { added: 0, removed: 0 }),
        `문항 ${rows.length}개 중 ${changed.length}개 바뀜`)));
      const shown = onlyChanges ? changed : rows;
      body.replaceChildren(...(shown.length ? shown.map((r) => itemCompare(r, onlyChanges)) : [emptyState('두 버전의 문항이 같습니다.')]));
      return;
    }
    const ta = fmtA === 'cover_letter' ? itemsAsText(A.items) : (A.content ?? '');
    const tb = fmtB === 'cover_letter' ? itemsAsText(B.items) : (B.content ?? '');
    const { rows, stats } = diffText(ta, tb);
    summary.replaceChildren(h('span', null, statLine(stats, `바뀐 줄 ${stats.changedLines}`), fmtA !== fmtB ? h('span', { class: 'muted' }, ' · 형식이 달라 자소서 문항을 글로 바꿔 비교했습니다.') : null));
    body.replaceChildren(stats.identical ? emptyState('두 버전의 내용이 같습니다.') : diffBlock(rows, onlyChanges));
  };
  draw();

  const head = (x, side) => h('div', { class: `compare-head compare-${side}` },
    h('div', { class: 'muted' }, side === 'before' ? '이전' : '이후'),
    h('strong', null, `${x.doc.id === doc.id ? '' : `${x.doc.data.title} · `}${vLabel(x.version.number)}`),
    ' ', badge(FORMAT_LABELS[x.version.format]), x.version.submitted ? [' ', badge('제출본', 'danger')] : null,
    h('div', { class: 'muted' }, formatDateTime(x.version.createdAt), x.version.note ? ` · ${x.version.note}` : ''));

  return h('div', { class: 'stack', dataset: { role: 'compare' } }, back,
    card('버전 비교',
      h('div', { class: 'compare-pickers' }, h('label', null, h('span', { class: 'field-label' }, '이전'), selBefore), swap, h('label', null, h('span', { class: 'field-label' }, '이후'), selAfter)),
      h('div', { class: 'compare-heads' }, head(before, 'before'), head(after, 'after')),
      h('div', { class: 'row between' }, summary, toggle)),
    card(null, body));
}

/** 첨부 파일 버전 → {ok, text, truncated} 또는 {ok:false, message}. 파일 버전이 아니면 null. */
async function fileVersionText(full) {
  if (full.version.format !== 'file') return null;
  const files = (full.files ?? []).filter((f) => /\.(pdf|md|txt)$/i.test(f.name));
  if (!files.length) return { ok: false, message: `${vLabel(full.version.number)} 의 첨부 파일은 글자를 뽑을 수 없는 형식이라(PDF·md·txt 만 가능) 파일 정보만 비교합니다.` };
  try {
    const parts = await Promise.all(files.map((f) => api.fileText(full.version.docId, full.version.number, f.name)));
    const text = parts.length === 1 ? parts[0].text : parts.map((p, i) => `[${files[i].name}]\n${p.text}`).join('\n\n');
    if (!text.trim()) return { ok: false, message: `${vLabel(full.version.number)} 의 PDF 에서 글자를 찾지 못했습니다(스캔한 이미지 PDF 일 수 있음). 파일 정보만 비교합니다.` };
    return { ok: true, text, truncated: parts.some((p) => p.truncated) };
  } catch (e) {
    return { ok: false, message: `${vLabel(full.version.number)} 의 글자를 읽지 못했습니다: ${e.message}` };
  }
}

function statLine(stats, extra) {
  return [
    h('span', { class: 'diff-stat-add' }, `+${stats.added}자`), ' ',
    h('span', { class: 'diff-stat-del' }, `−${stats.removed}자`),
    extra ? h('span', { class: 'muted' }, ` · ${extra}`) : null,
    h('span', { class: 'muted' }, ' (공백 제외)'),
  ];
}

/** 줄 단위 비교 표시. 바뀐 줄은 줄 안에서 어절 단위로 칠한다. */
function diffBlock(rows, onlyChanges) {
  const list = onlyChanges ? foldRows(rows, 2) : rows;
  const line = (r) => {
    if (r.type === 'fold') {
      const el = h('div', { class: 'diff-fold', role: 'button', tabindex: '0', title: '펼치기' }, `… 같은 줄 ${r.count}개 (눌러서 펼치기)`);
      const open = () => el.replaceWith(...r.rows.map(line));
      el.addEventListener('click', open);
      el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
      return el;
    }
    if (r.type === 'change') {
      return h('div', { class: 'diff-line diff-change' }, h('span', { class: 'diff-mark' }, '~'),
        h('span', { class: 'diff-text' }, r.parts.map((p) => (p.op === 'eq' ? p.text : h(p.op === 'ins' ? 'ins' : 'del', null, p.text)))));
    }
    const mark = { same: ' ', del: '−', ins: '+' }[r.type];
    return h('div', { class: `diff-line diff-${r.type}` }, h('span', { class: 'diff-mark' }, mark), h('span', { class: 'diff-text' }, r.text || '\u00a0'));
  };
  return h('div', { class: 'diff', dataset: { role: 'diff' } }, list.map(line));
}

const STATUS_BADGE = { same: ['같음', 'neutral'], changed: ['바뀜', 'accent'], added: ['새 문항', 'accent'], removed: ['빠진 문항', 'danger'] };

function itemCompare(r, onlyChanges) {
  const [label, tone] = STATUS_BADGE[r.status];
  const count = (n, limit) => (n === null ? '-' : `${n}${limit ? `/${limit}` : ''}자`);
  const over = r.limitAfter && r.countAfter > r.limitAfter;
  return h('div', { class: `item-card compare-item s-${r.status}`, dataset: { compareItem: r.no ?? 'removed' } },
    h('div', { class: 'item-head' }, h('strong', null, r.no ? String(r.no) : '–'), h('span', { class: 'compare-q' }, r.question || '(질문 없음)'), badge(label, tone),
      h('span', { class: over ? 'count-over' : 'muted' }, `${count(r.countBefore, r.limitBefore)} → ${count(r.countAfter, r.limitAfter)}`)),
    r.questionBefore !== null && r.after && r.questionBefore !== r.question ? h('p', { class: 'hint' }, '질문 바뀜: ', h('del', null, r.questionBefore), ' → ', h('ins', null, r.question)) : null,
    r.answer.stats.identical ? h('p', { class: 'muted' }, '답은 같습니다.') : diffBlock(r.answer.rows, onlyChanges));
}

function fileCompare(A, B) {
  const files = (x) => (x.version.format === 'file' ? x.files ?? [] : []);
  const fa = files(A); const fb = files(B);
  const names = [...new Set([...fa.map((f) => f.name), ...fb.map((f) => f.name)])];
  if (!names.length) return emptyState('비교할 첨부 파일이 없습니다.', '한쪽만 첨부 파일 버전이면 내용 비교를 할 수 없습니다.');
  const kb = (f) => (f ? `${(f.size / 1024).toFixed(1)}KB · ${f.sha256.slice(0, 12)}…` : '없음');
  return h('table', { class: 'table' },
    h('thead', null, h('tr', null, h('th', null, '파일'), h('th', null, '이전'), h('th', null, '이후'), h('th', null, ''))),
    h('tbody', null, names.map((n) => {
      const a = fa.find((f) => f.name === n); const b = fb.find((f) => f.name === n);
      const state = !a ? '새 파일' : !b ? '빠짐' : a.sha256 === b.sha256 ? '같음' : '내용 바뀜';
      return h('tr', null, h('td', null, n), h('td', { class: 'muted-cell' }, kb(a)), h('td', { class: 'muted-cell' }, kb(b)), h('td', { class: 'nowrap' }, state));
    })));
}
