// 서류: 원본과 공고별 사본 트리, 버전 타임라인, 글/자소서 문항/파일 편집. 지원 현황은 applications.js (#/documents/applications).
import { h } from '../ui/dom.js';
import {
  card, emptyState, button, badge, field, textInput, textArea, select, linkTabs, openModal, confirmDialog, errorBox,
} from '../ui/components.js';
import { multiPicker } from '../ui/pickers.js';
import { api } from '../api.js';
import { isId } from '../ui/ids.js';
import { DOC_KIND_LABELS, FORMAT_LABELS, COUNT_MODE_LABELS, countChars, itemCount, formatDateTime, versionDirName } from '../ui/format.js';

const tagged = (el, name) => { el.dataset.field = name; return el; };
const vLabel = (n) => versionDirName(n);

export const DOC_TABS = [{ id: 'docs', label: '문서', href: '#/documents' }, { id: 'applications', label: '지원 현황', href: '#/documents/applications' }];

export async function render(ctx) {
  if (ctx.segments[0] === 'applications') return (await import('./applications.js')).render(ctx);
  const [tree, postings, experiences] = await Promise.all([api.documentTree(), api.list('posting'), api.list('experience')]);
  const docId = isId(ctx.segments[0], 'doc') ? ctx.segments[0] : null;
  const doc = docId ? tree.find((d) => d.id === docId) : null;
  const wantNumber = Number.parseInt(ctx.segments[1] ?? '', 10);

  const layout = h('div', { class: 'docs-layout' }, treePane(ctx, tree, postings, docId));
  if (doc && ctx.segments[1] === 'compare') layout.append(await (await import('./documentCompare.js')).render(ctx, { doc, tree }));
  else if (doc) layout.append(await docPane(ctx, { doc, tree, postings, experiences, wantNumber }));
  else if (docId) layout.append(card(null, emptyState('서류를 찾을 수 없습니다.', '삭제했거나 휴지통으로 옮긴 서류일 수 있습니다.')));
  else layout.append(card(null, emptyState(tree.length ? '왼쪽에서 서류를 고르세요.' : '아직 서류가 없습니다.', '"문서 만들기"로 이력서·자소서·포트폴리오를 만들고, 버전을 쌓아 가세요.')));
  return {
    title: '서류', sub: '이력서·자소서 버전과 지원 현황을 관리합니다.',
    actions: button('문서 만들기', { variant: 'primary', action: 'create-document', onClick: () => createDocumentModal(ctx) }),
    node: h('div', null, linkTabs(DOC_TABS, 'docs'), layout),
  };
}

// ---------------------------------------------------------------- 왼쪽 트리

function treePane(ctx, tree, postings, activeId) {
  const kids = new Map();
  const roots = [];
  for (const d of tree) {
    if (d.data.baseDocId && tree.some((x) => x.id === d.data.baseDocId)) {
      if (!kids.has(d.data.baseDocId)) kids.set(d.data.baseDocId, []);
      kids.get(d.data.baseDocId).push(d);
    } else roots.push(d);
  }
  const submittedCount = (d) => d.versions.filter((v) => v.submitted).length;
  const node = (d, isCopy) => {
    const posting = isCopy ? postings.find((p) => p.id === d.data.postingId) : null;
    const label = isCopy ? (posting ? `${posting.data.companyName ? `${posting.data.companyName} · ` : ''}${posting.data.title}` : d.data.title) : d.data.title;
    return h('li', null,
      h('a', { class: `doc-node${d.id === activeId ? ' active' : ''}`, href: `#/documents/${d.id}`, dataset: { docId: d.id } },
        label, h('span', { class: 'muted' }, ` · ${d.versions.length}개${submittedCount(d) ? ' · 제출' : ''}`)),
      kids.get(d.id) ? h('ul', { class: 'doc-children' }, kids.get(d.id).sort((a, b) => a.data.title.localeCompare(b.data.title, 'ko')).map((c) => node(c, true))) : null);
  };
  const groups = Object.entries(DOC_KIND_LABELS).map(([kind, label]) => {
    const list = roots.filter((d) => d.data.kind === kind).sort((a, b) => a.data.title.localeCompare(b.data.title, 'ko'));
    return list.length ? [h('div', { class: 'doc-group' }, label), h('ul', { class: 'doc-tree' }, list.map((d) => node(d, Boolean(d.data.baseDocId))))] : null;
  });
  return card(null, groups.some(Boolean) ? groups : h('p', { class: 'muted' }, '서류가 없습니다.'));
}

function createDocumentModal(ctx) {
  const kind = select(Object.entries(DOC_KIND_LABELS), 'resume');
  const title = tagged(textInput('', { placeholder: '예: 공통 이력서', maxlength: 200 }), 'doc-title');
  const status = h('div');
  const fromFile = async () => {
    status.replaceChildren();
    try {
      const r = await api.createDocumentFromFile({ kind: kind.value, title: title.value.trim() });
      if (!r) return; // 파일 고르기 취소
      modal.close();
      ctx.toast(`"${r.document.data.title}" 서류를 만들고 파일을 v001 로 넣었습니다.`);
      ctx.navigate(`#/documents/${r.document.id}/${r.number}`);
    } catch (e) { status.replaceChildren(errorBox(e.message, e.errors)); }
  };
  const modal = openModal({
    title: '문서 만들기', width: 520,
    content: h('div', null, field('종류', kind), field('제목', title), status,
      h('p', { class: 'hint' }, '이미 PDF(또는 docx·hwp)로 만든 이력서가 있으면 "PDF로 시작"을 누르세요. 그 파일이 첫 버전(v001)이 되고, 제목을 비우면 파일 이름을 씁니다.'),
      h('div', { class: 'row end' },
        button('PDF로 시작…', { action: 'create-document-from-file', onClick: fromFile }),
        button('빈 문서 만들기', { variant: 'primary', action: 'confirm-create-document', onClick: async () => {
          try {
            const rec = await api.create('document', { kind: kind.value, title: title.value.trim() });
            modal.close();
            ctx.navigate(`#/documents/${rec.id}`);
          } catch (e) { status.replaceChildren(errorBox(e.message, e.errors)); }
        } }))),
  });
}

// ---------------------------------------------------------------- 오른쪽: 서류 하나

async function docPane(ctx, { doc, tree, postings, experiences, wantNumber }) {
  const d = doc.data;
  const versions = [...doc.versions].sort((a, b) => b.number - a.number);
  const selected = versions.find((v) => v.number === wantNumber) ?? versions[0] ?? null;
  const base = d.baseDocId ? tree.find((x) => x.id === d.baseDocId) : null;
  const posting = d.postingId ? postings.find((p) => p.id === d.postingId) : null;
  const copies = tree.filter((x) => x.data.baseDocId === doc.id);

  const titleInput = textInput(d.title, { maxlength: 200 });
  const rename = async () => {
    try { await api.update(doc.id, { title: titleInput.value.trim() }, { baseHash: doc.contentHash }); ctx.toast('이름을 바꿨습니다.'); ctx.refresh(); } catch (e) { ctx.toast(e.message, 'error'); }
  };
  const trash = async () => {
    const note = doc.versions.some((v) => v.submitted) ? ' 제출본이 있는 서류입니다.' : '';
    if (!(await confirmDialog(`이 서류와 모든 버전을 휴지통으로 옮길까요?${note} (휴지통 폴더에서 되살릴 수 있습니다)`, { okLabel: '휴지통으로', danger: true }))) return;
    try { await api.trash(doc.id); ctx.toast('휴지통으로 옮겼습니다.'); ctx.navigate('#/documents'); } catch (e) { ctx.toast(e.message, 'error'); }
  };
  const attach = async () => {
    try {
      const r = await api.importFile(doc.id, { basedOn: selected?.id ?? null });
      if (!r) return; // 취소
      ctx.toast(`${vLabel(r.number)} 으로 첨부했습니다.`);
      ctx.navigate(`#/documents/${doc.id}/${r.number}`);
    } catch (e) { ctx.toast(e.message, 'error'); }
  };

  const header = card(null,
    h('div', { class: 'row between' },
      h('div', { class: 'kv' }, badge(DOC_KIND_LABELS[d.kind], 'accent'), base ? badge('공고용 사본') : badge('원본')),
      h('div', { class: 'row wrap', style: { marginTop: '0' } },
        !base ? button('공고용 사본 만들기', { action: 'copy-for-posting', onClick: () => copyModal(ctx, doc, postings, copies) }) : null,
        button('PDF·파일 첨부', { action: 'attach-file', title: '고른 파일을 새 버전으로 넣습니다', onClick: attach }),
        button('휴지통으로', { variant: 'danger', onClick: trash }))),
    h('div', { class: 'row' }, titleInput, button('이름 바꾸기', { onClick: rename })),
    base ? h('p', { class: 'hint' }, '원본: ', h('a', { href: `#/documents/${base.id}` }, base.data.title), posting ? [' · 공고: ', h('a', { href: `#/postings/${posting.id}` }, posting.data.title)] : null) : null,
    !base && copies.length ? h('p', { class: 'hint' }, `공고용 사본 ${copies.length}개: `, copies.map((c, i) => [i ? ', ' : '', h('a', { href: `#/documents/${c.id}` }, postings.find((p) => p.id === c.data.postingId)?.data.title ?? c.data.title)])) : null);

  const comparable = versions.length + (base ? base.versions.length : copies.reduce((n, c) => n + c.versions.length, 0));
  const compareBtn = comparable >= 2 ? h('div', { class: 'row', style: { marginTop: '0', marginBottom: '8px' } },
    button('버전 비교', { action: 'compare-versions', onClick: () => ctx.navigate(`#/documents/${doc.id}/compare${selected ? `/${selected.number}` : ''}`) }),
    h('span', { class: 'hint' }, base ? '이 사본의 버전끼리, 또는 원본과 비교합니다.' : '고른 버전을 그 바탕 버전(없으면 바로 앞 버전)과 비교합니다.')) : null;
  const timeline = card(`버전 (${versions.length})`, compareBtn, versions.length
    ? h('ul', { class: 'timeline' }, versions.map((v) => h('li', null, h('a', {
      class: `version-item${selected && v.number === selected.number ? ' active' : ''}`, href: `#/documents/${doc.id}/${v.number}`, dataset: { version: v.number },
    }, h('span', { class: 'version-no' }, vLabel(v.number)),
    h('span', { class: 'muted' }, formatDateTime(v.createdAt)),
    badge(FORMAT_LABELS[v.format]),
    v.origin === 'ai' ? badge(v.draft ? 'AI 초안' : 'AI 작성', 'accent') : null,
    v.submitted ? badge('제출본', 'danger') : null,
    v.note ? h('span', null, v.note) : null))))
    : h('p', { class: 'muted' }, '아직 저장한 버전이 없습니다. 아래에서 첫 버전을 저장하세요.'));

  let editorNode;
  if (selected?.format === 'file') {
    const full = await api.readVersion(doc.id, selected.number);
    editorNode = fileView(ctx, doc, full);
  } else {
    const full = selected ? await api.readVersion(doc.id, selected.number) : null;
    const fmt = selected?.format ?? (d.kind === 'cover_letter' ? 'cover_letter' : 'markdown');
    editorNode = fmt === 'cover_letter' ? coverLetterEditor(ctx, doc, full, experiences) : markdownEditor(ctx, doc, full);
  }
  return h('div', { class: 'stack' }, header, timeline, editorNode);
}

// ---------------------------------------------------------------- 편집기 공통

/** 저장·덮어쓰기·제출 버튼 줄. build() 는 {content} 또는 {items} 를 돌려준다. */
function versionActions(ctx, doc, full, format, build) {
  const v = full?.version ?? null;
  const locked = Boolean(v?.submitted);
  const note = tagged(textInput('', { placeholder: '이 버전 메모 (예: 지원 직전 수정)', maxlength: 300 }), 'note');
  const status = h('div');
  const run = async (fn) => {
    status.replaceChildren();
    try { await fn(); } catch (e) { status.replaceChildren(errorBox(e.message, e.errors)); }
  };
  const saveNew = () => run(async () => {
    const r = await api.addVersion(doc.id, { format, ...build(), note: note.value.trim(), basedOn: v?.id ?? null });
    ctx.toast(`${vLabel(r.number)} 으로 저장했습니다.`);
    ctx.navigate(`#/documents/${doc.id}/${r.number}`);
  });
  const overwrite = () => run(async () => {
    await api.updateVersion(doc.id, v.number, { ...build(), note: note.value.trim() || v.note });
    ctx.toast('이 버전에 덮어썼습니다.');
    ctx.refresh();
  });
  const submit = () => run(async () => {
    if (!(await confirmDialog(`${vLabel(v.number)} 을(를) 제출본으로 표시할까요? 표시하면 이 버전은 고칠 수 없고, 되돌릴 수 없습니다. (새 버전은 언제든 만들 수 있습니다)`, { okLabel: '제출본으로 표시' }))) return;
    await api.submitVersion(doc.id, v.number);
    ctx.toast('제출본으로 표시했습니다.');
    ctx.refresh();
  });
  return {
    node: h('div', null, status, h('div', { class: 'row wrap sticky-bar' }, note,
      button('새 버전으로 저장', { variant: 'primary', action: 'save-new-version', onClick: saveNew }),
      v && !locked ? button('이 버전에 덮어쓰기', { action: 'overwrite-version', onClick: overwrite }) : null,
      v && !locked && !v.draft ? button('제출본으로 표시', { action: 'submit-version', onClick: submit }) : null)),
    locked,
  };
}

const lockBanner = () => h('div', { class: 'lock-banner', dataset: { role: 'lock' } }, '제출본입니다. 이 버전은 고칠 수 없습니다. 내용을 바꾸려면 "새 버전으로 저장"을 쓰세요.');

function markdownEditor(ctx, doc, full) {
  const area = tagged(textArea(full?.content ?? '', { rows: 20, placeholder: '여기에 내용을 쓰세요 (일반 텍스트)' }), 'content');
  area.classList.add('editor-area');
  const count = h('div', { class: 'count-ok' });
  const recount = () => { count.textContent = `공백 포함 ${countChars(area.value)}자 · 공백 제외 ${countChars(area.value, 'without_spaces')}자`; };
  area.addEventListener('input', recount);
  recount();
  const actions = versionActions(ctx, doc, full, 'markdown', () => ({ content: area.value }));
  if (actions.locked) area.readOnly = true;
  return card(full ? `${vLabel(full.version.number)} 내용` : '첫 버전 쓰기', actions.locked ? lockBanner() : null, area, count, actions.node);
}

function coverLetterEditor(ctx, doc, full, experiences) {
  const locked = Boolean(full?.version.submitted);
  const items = (full?.items?.length ? full.items : [{ no: 1, question: '', charLimit: null, countMode: 'with_spaces', answer: '', evidenceExperienceIds: [] }])
    .map((it) => ({ question: it.question ?? '', charLimit: it.charLimit ?? null, countMode: it.countMode ?? 'with_spaces', answer: it.answer ?? '', evidenceExperienceIds: [...(it.evidenceExperienceIds ?? [])] }));
  const list = h('div', { dataset: { role: 'items' } });
  const summary = h('p', { class: 'muted' });
  const refreshSummary = () => {
    const over = items.filter((it) => itemCount(it).over).length;
    summary.textContent = over ? `글자 수 제한을 넘은 문항이 ${over}개 있습니다.` : `문항 ${items.length}개`;
    summary.className = over ? 'count-over' : 'muted';
  };
  const draw = () => {
    list.replaceChildren(...items.map((it, i) => {
      const counter = h('span', { class: 'count-ok', dataset: { role: 'counter' } });
      const cardEl = h('div', { class: 'item-card', dataset: { item: i + 1 } });
      const update = () => {
        const c = itemCount(it);
        counter.textContent = `${c.count}${c.limit ? ` / ${c.limit}` : ''}자 (${COUNT_MODE_LABELS[it.countMode]})${c.over ? ` · ${c.count - c.limit}자 초과` : c.limit ? ` · ${c.remaining}자 남음` : ''}`;
        counter.className = c.over ? 'count-over' : 'count-ok';
        cardEl.classList.toggle('over', c.over);
        refreshSummary();
      };
      const q = tagged(textInput(it.question, { placeholder: '문항 (예: 지원 동기를 쓰세요)' }), 'item-question');
      const lim = tagged(textInput(it.charLimit ?? '', { type: 'number', placeholder: '글자 수 제한' }), 'item-limit');
      const mode = select(Object.entries(COUNT_MODE_LABELS), it.countMode);
      const ans = tagged(textArea(it.answer, { rows: 8, placeholder: '답을 쓰세요' }), 'item-answer');
      q.addEventListener('input', () => { it.question = q.value; });
      lim.addEventListener('input', () => { const n = Number.parseInt(lim.value, 10); it.charLimit = Number.isInteger(n) && n > 0 ? n : null; update(); });
      mode.addEventListener('change', () => { it.countMode = mode.value; update(); });
      ans.addEventListener('input', () => { it.answer = ans.value; update(); });
      let evidenceNode;
      if (locked) {
        for (const el of [q, lim, mode, ans]) { el.disabled = true; }
        evidenceNode = h('div', { class: 'kv' }, '근거 경험: ', it.evidenceExperienceIds.length ? it.evidenceExperienceIds.map((id) => badge(experiences.find((e) => e.id === id)?.data.title ?? '(찾을 수 없음)')) : '없음');
      } else {
        const picker = multiPicker({ name: `evidence-${i + 1}`, options: experiences.map((e) => [e.id, e.data.title]), selected: it.evidenceExperienceIds, emptyLabel: '근거 경험 고르기…' });
        picker.onChange = () => { it.evidenceExperienceIds = picker.getValues(); };
        evidenceNode = h('div', null, h('div', { class: 'field-label' }, '이 문항의 근거 경험'), picker.node);
      }
      cardEl.append(
        h('div', { class: 'item-head' }, h('strong', null, `${i + 1}`), q, lim, mode,
          locked ? null : button('삭제', { onClick: () => { items.splice(i, 1); draw(); } })),
        ans, counter, evidenceNode);
      update();
      return cardEl;
    }));
    refreshSummary();
  };
  draw();
  const actions = versionActions(ctx, doc, full, 'cover_letter', () => ({ items: items.map((it, i) => ({ no: i + 1, ...it })) }));
  return card(full ? `${vLabel(full.version.number)} 자소서 문항` : '첫 버전 쓰기 (자소서)',
    locked ? lockBanner() : null, summary, list,
    locked ? null : h('div', { class: 'row' }, button('문항 추가', { action: 'add-item', onClick: () => { items.push({ question: '', charLimit: null, countMode: 'with_spaces', answer: '', evidenceExperienceIds: [] }); draw(); } })),
    actions.node);
}

function fileView(ctx, doc, full) {
  const v = full.version;
  return card(`${vLabel(v.number)} 첨부 파일`,
    v.submitted ? lockBanner() : null,
    h('ul', { class: 'list-plain file-list' }, full.files.map((f) => {
      const isPdf = /\.pdf$/i.test(f.name);
      const textBox = h('div', { class: 'file-text', dataset: { role: 'file-text' } });
      const showText = async (btn) => {
        if (textBox.childNodes.length) { textBox.replaceChildren(); btn.textContent = '글자 보기'; return; }
        btn.disabled = true;
        try {
          const r = await api.fileText(doc.id, v.number, f.name);
          textBox.replaceChildren(
            h('p', { class: 'hint' }, `파일에서 뽑은 글자${r.pages ? ` · ${r.pages}쪽` : ''}${r.truncated ? ' · 너무 길어 앞부분만' : ''}. 버전 비교에 이 글자를 씁니다.`),
            r.text.trim() ? h('pre', { class: 'pre file-text-body' }, r.text) : h('p', { class: 'muted' }, '글자를 찾지 못했습니다. 스캔한 이미지 PDF 일 수 있습니다.'));
          btn.textContent = '글자 숨기기';
        } catch (e) { ctx.toast(e.message, 'error'); } finally { btn.disabled = false; }
      };
      const canText = /\.(pdf|md|txt)$/i.test(f.name);
      const textBtn = canText ? button('글자 보기', { action: 'file-text' }) : null;
      textBtn?.addEventListener('click', () => showText(textBtn));
      return h('li', { dataset: { file: f.name } },
        h('div', { class: 'row wrap', style: { marginTop: '0', alignItems: 'center' } },
          h('strong', null, f.name), h('span', { class: 'muted' }, `${(f.size / 1024).toFixed(1)}KB`),
          isPdf ? button('미리보기', { variant: 'primary', action: 'preview-file', onClick: () => api.previewFile(doc.id, v.number, f.name).catch((e) => ctx.toast(e.message, 'error')) }) : null,
          button(isPdf ? 'PDF 앱으로 열기' : '열기', { onClick: () => api.openLibraryFile(f.relPath).catch((e) => ctx.toast(e.message, 'error')) }),
          textBtn),
        textBox);
    })),
    h('p', { class: 'hint' }, '첨부 파일은 라이브러리 폴더로 복사해 둔 사본입니다. 원본 파일은 그대로입니다. 고친 PDF 는 "PDF·파일 첨부"로 새 버전을 만들면 "버전 비교"에서 바뀐 글자를 볼 수 있습니다.'),
    h('div', { class: 'row' },
      !v.submitted && !v.draft ? button('제출본으로 표시', { action: 'submit-version', onClick: async () => {
        if (!(await confirmDialog(`${vLabel(v.number)} 을(를) 제출본으로 표시할까요? 되돌릴 수 없습니다.`, { okLabel: '제출본으로 표시' }))) return;
        try { await api.submitVersion(doc.id, v.number); ctx.toast('제출본으로 표시했습니다.'); ctx.refresh(); } catch (e) { ctx.toast(e.message, 'error'); }
      } }) : null));
}

// ---------------------------------------------------------------- 공고용 사본

function copyModal(ctx, doc, postings, copies) {
  const taken = new Set(copies.map((c) => c.data.postingId));
  const avail = postings.filter((p) => !taken.has(p.id));
  const sel = select([['', avail.length ? '(공고 고르기)' : '(사본을 만들 공고가 없습니다)'], ...avail.map((p) => [p.id, `${p.data.companyName ? `${p.data.companyName} · ` : ''}${p.data.title}`])], '');
  const status = h('div');
  const modal = openModal({
    title: '공고용 사본 만들기', width: 560,
    content: h('div', null,
      h('p', { class: 'muted' }, '원본의 최신 버전을 복사해 새 서류(v001)를 만듭니다. 원본은 바뀌지 않습니다.'),
      field('공고', sel), status,
      h('div', { class: 'row end' }, button('만들기', { variant: 'primary', action: 'confirm-copy', onClick: async () => {
        if (!sel.value) { status.replaceChildren(errorBox('공고를 고르세요.')); return; }
        try {
          const r = await api.copyDocumentForPosting(doc.id, sel.value);
          modal.close();
          ctx.toast(r.created ? '공고용 사본을 만들었습니다.' : '이미 만든 사본입니다.');
          ctx.navigate(`#/documents/${r.document.id}`);
        } catch (e) { status.replaceChildren(errorBox(e.message, e.errors)); }
      } }))),
  });
}
