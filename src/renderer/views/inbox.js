// 추천함: AI 가 찾아온 공고 후보(추천 탭)와 AI 초안(초안 탭). 웹에서 온 글은 textContent 로만 보여 준다.
import { h } from '../ui/dom.js';
import { card, emptyState, button, badge, linkTabs, confirmDialog } from '../ui/components.js';
import { api } from '../api.js';
import { LEVEL_LABELS, formatDateTime } from '../ui/format.js';

export async function render(ctx) {
  if (ctx.segments[0] === 'drafts') return (await import('./drafts.js')).render(ctx);
  const [items, summary] = await Promise.all([api.list('inbox', { includeDrafts: true }), api.draftSummary()]);
  const fresh = items.filter((i) => i.data.status === 'new').sort((a, b) => (a.data.createdAt < b.data.createdAt ? 1 : -1));
  const done = items.length - fresh.length;

  const save = async (rec) => {
    const { openAddPostingModal } = await import('./postings.js');
    await openAddPostingModal(ctx, { url: rec.data.url, inboxId: rec.id, onSaved: (posting) => api.acceptInbox(rec.id, posting.id) });
  };
  const dismiss = async (rec) => {
    if (!(await confirmDialog('이 추천을 무시할까요? (같은 주소는 다시 추천받지 않습니다)', { okLabel: '무시' }))) return;
    try { await api.dismissInbox(rec.id); ctx.toast('무시했습니다.'); ctx.refresh(); } catch (e) { ctx.toast(e.message, 'error'); }
  };

  const meta = (d) => [d.companyName, d.roleGuess, LEVEL_LABELS[d.levelGuess] ?? d.levelGuess, d.yearGuess && `${d.yearGuess}년`].filter(Boolean).join(' · ');

  const list = fresh.length === 0
    ? emptyState('새 추천이 없습니다.', 'Claude Code 같은 AI를 설정 화면의 안내대로 연결하면, 찾은 공고가 여기에 쌓입니다.')
    : h('div', { class: 'stack' }, fresh.map((rec) => {
      const d = rec.data;
      return h('div', { class: 'inbox-item card', dataset: { inboxId: rec.id } },
        h('div', { class: 'kv' },
          badge(`출처 AI: ${d.sourceAgent || d.aiAgent || '알 수 없음'}`, 'accent'),
          d.deadlineGuess ? badge(`마감 추정 ${d.deadlineGuess}`) : null,
          h('span', { class: 'muted' }, formatDateTime(d.createdAt))),
        h('h3', { class: 'inbox-title' }, d.title || d.url),
        meta(d) ? h('p', { class: 'muted' }, meta(d)) : null,
        d.reason ? h('p', null, h('strong', null, '추천 이유: '), d.reason) : h('p', { class: 'muted' }, '추천 이유가 없습니다.'),
        rec.body ? h('p', { class: 'muted inbox-snippet' }, rec.body.slice(0, 240)) : null,
        h('div', { class: 'muted inbox-url' }, d.url),
        h('div', { class: 'row' },
          button('공고로 저장', { variant: 'primary', action: 'inbox-save', onClick: () => save(rec).catch((e) => ctx.toast(e.message, 'error')) }),
          button('무시', { action: 'inbox-dismiss', onClick: () => dismiss(rec) }),
          button('원문 열기', { action: 'inbox-open', onClick: () => api.openExternal(d.url).catch((e) => ctx.toast(e.message, 'error')) })));
    }));

  return {
    title: '추천함', sub: 'AI가 찾아온 공고와 초안을 검토합니다.',
    node: h('div', null,
      linkTabs([{ id: 'recs', label: `추천 (${fresh.length})`, href: '#/inbox' }, { id: 'drafts', label: `AI 초안 (${summary.drafts})`, href: '#/inbox/drafts' }], 'recs'),
      list,
      done ? h('p', { class: 'hint' }, `처리한 추천 ${done}건은 목록에서 숨겼습니다.`) : null),
  };
}
