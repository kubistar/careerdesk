// AI 초안 탭: 모든 종류의 draft 를 모아 보여 주고, 원본이 있으면 나란히 놓고, 채택·버리기를 한다.
import { h } from '../ui/dom.js';
import { emptyState, button, badge, linkTabs, confirmDialog, errorBox } from '../ui/components.js';
import { api } from '../api.js';
import { formatDateTime } from '../ui/format.js';
import { DRAFT_KIND_LABELS, FIELD_LABELS, draftRows, draftTitle, compareKeys, adoptSummary } from '../ui/draftFields.js';

/**
 * 초안 카드 하나. d: drafts:list 한 항목({id,kind,data,body,copyFields,draftFor,original}).
 * compareTo: 나란히 놓을 원본(없으면 d.original). 원본이 draftFor 일 때만 필드 골라 복사가 된다.
 * onDone: 채택·버리기가 끝난 뒤 부른다.
 */
export function draftCard(ctx, d, { compareTo, onDone, extra } = {}) {
  const original = compareTo ?? d.original ?? null;
  const copyable = Boolean(d.draftFor && d.original);
  const keyList = compareKeys(d.kind, d.copyFields ?? []);
  const mine = draftRows(d.kind, d, keyList);
  const origRows = original ? draftRows(d.kind, original, keyList) : [];
  // 기본 체크: 초안 값이 비어 있지 않고 원본과 다른(원본에 실제로 옮길 값이 있는) 칸만. 서버(drafts:list)가 계산해 준다.
  const changed = new Set(d.changedFields ?? []);
  const checks = new Map();
  const status = h('div');

  const cell = (text, changed) => h('div', { class: `draft-cell${changed ? ' draft-changed' : ''}` }, text);
  let body;
  if (original) {
    const keys = keyList;
    const textOf = (rows, k) => rows.find((r) => r.key === k)?.text ?? '';
    body = h('div', { class: 'draft-compare' },
      h('div', { class: 'draft-head' }, h('span', null, '항목'), h('strong', null, '원본'), h('strong', null, 'AI 초안')),
      ...keys.map((k) => {
        const a = textOf(origRows, k);
        const b = textOf(mine, k);
        const can = copyable && d.copyFields.includes(k);
        const box = can ? h('input', { type: 'checkbox', checked: changed.has(k), 'aria-label': `${FIELD_LABELS[k] ?? k} 복사`, dataset: { copyField: k } }) : null;
        if (box) checks.set(k, box);
        return h('div', { class: 'draft-row', dataset: { field: k } },
          h('label', { class: 'draft-label' }, box, FIELD_LABELS[k] ?? k), cell(a || '-', a !== b), cell(b || '-', a !== b));
      }));
  } else {
    body = h('dl', { class: 'info' }, mine.map((r) => h('div', { class: 'info-row' }, h('dt', null, r.label), h('dd', { class: 'pre-wrap' }, r.text))));
  }

  const adopt = async () => {
    status.replaceChildren();
    try {
      const fields = copyable ? [...checks.entries()].filter(([, el]) => el.checked).map(([k]) => k) : undefined;
      if (copyable && fields.length === 0) throw new Error('복사할 항목을 하나 이상 고르세요.');
      const res = await api.adoptDraft(d.id, fields ? { fields } : undefined);
      const sum = adoptSummary(res, FIELD_LABELS);
      ctx.toast(copyable ? sum.message : '채택했습니다.');
      onDone?.();
    } catch (e) { status.replaceChildren(errorBox(e.message, e.errors)); }
  };
  const dismiss = async () => {
    if (!(await confirmDialog('이 초안을 버릴까요? (휴지통 폴더로 옮겨지고, 되살릴 수 있습니다)', { okLabel: '버리기', danger: true }))) return;
    try { await api.dismissDraft(d.id); ctx.toast('버렸습니다.'); onDone?.(); } catch (e) { ctx.toast(e.message, 'error'); }
  };

  return h('section', { class: 'card draft-card', dataset: { draftId: d.id, kind: d.kind } },
    h('div', { class: 'kv' },
      badge(DRAFT_KIND_LABELS[d.kind] ?? d.kind, 'accent'),
      badge(`AI: ${d.data.aiAgent ?? '알 수 없음'}`),
      d.draftFor ? badge('기존 항목의 수정안') : null,
      h('span', { class: 'muted' }, formatDateTime(d.data.createdAt))),
    h('h3', { class: 'inbox-title' }, draftTitle(d)),
    extra ?? null,
    copyable ? h('p', { class: 'muted', dataset: { role: 'adopt-note' } }, '체크한 칸만 원본에 옮깁니다. 채택하기 전의 원본은 휴지통 폴더에 사본으로 남습니다.') : null,
    body, status,
    h('div', { class: 'row' },
      button(copyable ? '고른 항목 채택' : '채택', { variant: 'primary', action: 'draft-adopt', onClick: adopt }),
      button('버리기', { variant: 'danger', action: 'draft-dismiss', onClick: dismiss })));
}

export async function render(ctx) {
  const [drafts, summary] = await Promise.all([api.listDrafts(), api.draftSummary()]);
  // 서류 버전 초안은 내용을 읽어 함께 보여 준다.
  for (const d of drafts.filter((x) => x.kind === 'version')) {
    try {
      const v = await api.readVersion(d.docId, d.data.number);
      d.body = v.content ?? (v.items ?? []).map((it) => `${it.no}. ${it.question}\n${it.answer}`).join('\n\n');
    } catch { /* 내용을 못 읽어도 목록은 보여 준다 */ }
  }
  const refresh = () => ctx.refresh();
  const list = drafts.length === 0
    ? emptyState('검토 대기 중인 AI 초안이 없습니다.', 'AI 가 추가한 경험·질문·기업분석 답·서류 버전이 여기에 모입니다.')
    : h('div', { class: 'stack' }, drafts.map((d) => draftCard(ctx, d, { onDone: refresh })));
  return {
    title: '추천함', sub: 'AI가 찾아온 공고와 초안을 검토합니다.',
    node: h('div', null,
      linkTabs([{ id: 'recs', label: `추천 (${summary.inboxNew})`, href: '#/inbox' }, { id: 'drafts', label: `AI 초안 (${drafts.length})`, href: '#/inbox/drafts' }], 'drafts'),
      list),
  };
}

