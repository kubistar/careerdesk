// 지원 현황 보드: 단계 열, select 로 단계 변경(events 에 기록), 결과, 마감, 제출 버전 연결.
import { h } from '../ui/dom.js';
import { card, emptyState, button, badge, select, linkTabs, confirmDialog } from '../ui/components.js';
import { api } from '../api.js';
import { STAGE_LABELS, RESULT_LABELS, dDay, daysUntil, formatDateTime, versionDirName } from '../ui/format.js';
import { STAGE_ORDER, effectiveDeadline } from '../ui/dashboardData.js';
import { DOC_TABS } from './documents.js';

export async function render(ctx) {
  const [apps, postings, companies, tree] = await Promise.all([api.list('application'), api.list('posting'), api.list('company'), api.documentTree()]);
  const fail = (e) => { ctx.toast(e.message, 'error'); if (e.code === 'CONFLICT') ctx.refresh(); };
  const postingOf = (a) => postings.find((p) => p.id === a.data.postingId);

  const verIndex = new Map();
  for (const d of tree) for (const v of d.versions) verIndex.set(v.id, { doc: d, version: v });
  const linkable = tree.flatMap((d) => d.versions.filter((v) => !v.draft).map((v) => [`${d.id}|${v.number}`, `${d.data.title} · ${versionDirName(v.number)}${v.submitted ? ' (제출본)' : ''}`]));

  const appCard = (a) => {
    const p = postingOf(a);
    const company = companies.find((c) => c.id === a.data.companyId)?.data.name ?? p?.data.companyName ?? '';
    const stageSel = select(STAGE_ORDER.map((s) => [s, STAGE_LABELS[s]]), a.data.stage);
    stageSel.dataset.stageSelect = a.id;
    stageSel.addEventListener('change', async () => {
      try { await api.setApplicationStage(a.id, stageSel.value, { baseHash: a.contentHash }); ctx.toast(`단계를 "${STAGE_LABELS[stageSel.value]}"(으)로 바꿨습니다.`); ctx.refresh(); } catch (e) { fail(e); }
    });
    const resultSel = select(Object.entries(RESULT_LABELS), a.data.result);
    resultSel.dataset.resultSelect = a.id;
    resultSel.addEventListener('change', async () => {
      try { await api.updateApplication(a.id, { result: resultSel.value }, { baseHash: a.contentHash }); ctx.refresh(); } catch (e) { fail(e); }
    });
    const eff = effectiveDeadline(a, p);
    const dl = h('input', { class: 'input', type: 'date' });
    dl.value = eff.deadline ?? '';
    if (eff.source === 'posting') { dl.disabled = true; dl.title = '공고의 마감일을 따릅니다. 공고 화면에서 고치세요.'; }
    dl.addEventListener('change', async () => {
      try { await api.updateApplication(a.id, { deadline: dl.value || null }, { baseHash: a.contentHash }); ctx.refresh(); } catch (e) { fail(e); }
    });
    const days = daysUntil(eff.deadline);
    const linked = a.data.submittedVersionIds.map((vid) => {
      const hit = verIndex.get(vid);
      return h('li', null,
        hit ? h('a', { href: `#/documents/${hit.doc.id}/${hit.version.number}` }, `${hit.doc.data.title} ${versionDirName(hit.version.number)}`) : '(찾을 수 없는 버전)',
        ' ', button('연결 해제', { onClick: async () => { try { await api.unlinkApplicationVersion(a.id, vid); ctx.refresh(); } catch (e) { fail(e); } } }));
    });
    const linkSel = select([['', '제출한 서류 버전 고르기…'], ...linkable], '');
    const linkBtn = button('연결', { action: 'link-version', onClick: async () => {
      if (!linkSel.value) return;
      if (!(await confirmDialog('이 버전을 제출 서류로 연결하면 제출본으로 잠겨 더 이상 고칠 수 없습니다. 계속할까요?', { okLabel: '연결하고 잠그기' }))) return;
      const [docId, num] = linkSel.value.split('|');
      try { await api.linkApplicationVersion(a.id, docId, Number(num)); ctx.toast('제출 서류로 연결했습니다.'); ctx.refresh(); } catch (e) { fail(e); }
    } });
    return h('div', { class: 'app-card', dataset: { appId: a.id } },
      h('div', { class: 'app-title' }, p ? h('a', { href: `#/postings/${p.id}` }, p.data.title) : '(삭제된 공고)'),
      h('div', { class: 'muted' }, company),
      h('div', { class: 'kv' }, a.data.result !== 'pending' ? badge(RESULT_LABELS[a.data.result], a.data.result === 'passed' ? 'accent' : 'neutral') : null,
        eff.deadline ? h('span', { class: `dday${days !== null && days >= 0 && days <= 3 ? ' dday-soon' : ''}` }, dDay(eff.deadline)) : null),
      stageSel, resultSel, h('label', { class: 'muted' }, '마감 ', dl, eff.source === 'posting' ? ' (공고 기준)' : ''),
      h('details', null, h('summary', null, `제출 서류 ${a.data.submittedVersionIds.length} · 기록 ${a.data.events.length}`),
        linked.length ? h('ul', { class: 'list-plain' }, linked) : h('p', { class: 'muted' }, '연결한 제출 서류가 없습니다.'),
        linkSel, linkBtn,
        h('ul', { class: 'list-plain' }, a.data.events.map((ev) => h('li', null, `${formatDateTime(ev.at)} · ${STAGE_LABELS[ev.stage]}${ev.note ? ` · ${ev.note}` : ''}`)))));
  };

  const withApp = new Set(apps.map((a) => a.data.postingId));
  const addable = postings.filter((p) => !withApp.has(p.id) && p.data.relation !== 'competitor');
  const addSel = select([['', addable.length ? '지원 현황에 추가할 공고…' : '(추가할 공고가 없습니다)'], ...addable.map((p) => [p.id, `${p.data.companyName ? `${p.data.companyName} · ` : ''}${p.data.title}`])], '');
  const addBtn = button('추가', { action: 'add-application', onClick: async () => {
    if (!addSel.value) return;
    try { await api.createApplication(addSel.value); ctx.refresh(); } catch (e) { fail(e); }
  } });

  const board = h('div', { class: 'board' }, STAGE_ORDER.map((stage) => {
    const list = apps.filter((a) => a.data.stage === stage)
      .sort((x, y) => (effectiveDeadline(x, postingOf(x)).deadline ?? '9999').localeCompare(effectiveDeadline(y, postingOf(y)).deadline ?? '9999'));
    return h('div', { class: 'board-col', dataset: { stage } }, h('h3', null, STAGE_LABELS[stage], h('span', { class: 'muted' }, String(list.length))), list.map(appCard));
  }));

  return {
    title: '서류', sub: '이력서·자소서 버전과 지원 현황을 관리합니다.',
    node: h('div', null, linkTabs(DOC_TABS, 'applications'),
      h('div', { class: 'filters' }, addSel, addBtn),
      apps.length ? board : card(null, emptyState('지원 현황이 없습니다.', '위에서 공고를 골라 추가하거나, 공고 상세의 "지원 현황 만들기"를 누르세요.'))),
  };
}
