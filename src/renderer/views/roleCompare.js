// 직무 비교: 최근 5개년 연도×연차 공고 수, 키워드×연차 빈도, 연차별 업무 줄, 직무 메모.
import { h } from '../ui/dom.js';
import { card, emptyState, button, field, textInput, textArea, linkTabs, openModal, errorBox, table } from '../ui/components.js';
import { api } from '../api.js';
import { LEVEL_LABELS } from '../ui/format.js';
import { POSTING_TABS, openAddPostingModal } from './postings.js';
import { isId } from '../ui/ids.js';
import { experiencesOfKeyword } from '../ui/links.js';

const LEVELS = ['entry', 'junior', 'mid', 'senior'];

function addRoleModal(ctx) {
  const name = textInput('', { placeholder: '예: 백엔드 개발자', maxlength: 100 });
  const status = h('div');
  const modal = openModal({
    title: '직무 추가', width: 460,
    content: h('div', null, field('직무 이름', name), status, h('div', { class: 'row end' }, button('만들기', { variant: 'primary', onClick: async () => {
      try {
        if (!name.value.trim()) throw new Error('직무 이름을 입력하세요.');
        const r = await api.create('role', { name: name.value.trim() });
        modal.close();
        ctx.navigate(`#/postings/compare/${r.id}`);
      } catch (e) { status.replaceChildren(errorBox(e.message)); }
    } }))),
  });
}

/** 경험 링크 목록 (없으면 '-'). */
function experienceLinks(list) {
  if (!list.length) return h('span', { class: 'muted' }, '-');
  return h('span', null, list.flatMap((e, i) => [i ? ', ' : null, h('a', { href: `#/experiences/${e.id}` }, e.data.title || '(제목 없음)')]));
}

export async function render(ctx) {
  const roles = await api.list('role');
  const roleId = isId(ctx.segments[1], 'rol') ? ctx.segments[1] : (roles[0]?.id ?? null);
  const root = h('div', null, linkTabs(POSTING_TABS, 'compare'));
  const picker = h('select', { class: 'input', 'aria-label': '직무 선택' }, roles.map((r) => h('option', { value: r.id }, r.data.name)));
  if (roleId) picker.value = roleId;
  picker.addEventListener('change', () => ctx.navigate(`#/postings/compare/${picker.value}`));
  root.append(h('div', { class: 'filters' }, roles.length ? picker : null, button('직무 추가', { onClick: () => addRoleModal(ctx) })));

  if (!roleId) {
    root.append(card(null, emptyState('비교할 직무가 없습니다.', '"직무 추가"로 직무를 만들고, 공고를 저장할 때 그 직무를 고르세요.')));
    return { title: '공고', sub: '직무 비교', node: root };
  }

  const [report, roleRec, experiences] = await Promise.all([api.roleReport({ roleId, years: 5 }), api.get(roleId), api.list('experience')]);

  // 1) 연도×연차 표
  const rows = report.years.map((y) => h('tr', null,
    h('th', { scope: 'row' }, `${y}년`),
    ...[...LEVELS, 'unknown'].map((l) => {
      const c = report.table[y][l];
      if (c.total === 0 && l !== 'unknown') {
        return h('td', { class: 'cell-gap', dataset: { year: y, level: l } },
          h('div', null, '비어 있음'),
          button('경쟁사 공고로 보충', { variant: 'default', action: 'fill-competitor', onClick: () => openAddPostingModal(ctx, { relation: 'competitor', year: y, level: l, roleId }) }));
      }
      return h('td', { class: 'cell-ok' }, String(c.total), c.competitor ? h('span', { class: 'cell-comp' }, ` (경쟁사 ${c.competitor})`) : null);
    })));
  const tableEl = h('table', { class: 'table compare-table' },
    h('thead', null, h('tr', null, h('th', null, '연도'), ...[...LEVELS, 'unknown'].map((l) => h('th', { class: 'num' }, LEVEL_LABELS[l])))),
    h('tbody', null, rows));

  root.append(
    card(`최근 ${report.years.length}개년 공고 수`,
      h('p', { class: 'muted' }, `이 직무의 공고 ${report.totals.postings}개${report.totals.outOfRange ? ` (기간 밖 ${report.totals.outOfRange}개 제외)` : ''}. 주황색 칸은 비어 있는 연도·연차입니다. 경쟁사 공고로 채우면 업무 비교가 풍부해집니다.`),
      tableEl));

  // 2) 키워드×연차
  root.append(card('키워드 × 연차 빈도', report.keywords.length === 0
    ? emptyState('키워드가 없습니다.', '공고를 저장할 때 키워드를 입력하면 여기에 빈도가 나타납니다.')
    : table(['키워드', ...[...LEVELS, 'unknown'].map((l) => LEVEL_LABELS[l]), '합계', '연결한 경험'],
      report.keywords.slice(0, 30).map((k) => h('tr', { dataset: { keyword: k.keyword } }, h('td', null, k.keyword), ...[...LEVELS, 'unknown'].map((l) => h('td', { class: 'num' }, k[l] ? String(k[l]) : '·')), h('td', { class: 'num' }, String(k.total)),
        h('td', { dataset: { role: 'keyword-experiences' } }, experienceLinks(experiencesOfKeyword(k.keyword, experiences))))))));

  // 3) 연차별 업무 줄
  const dutyBlocks = [...LEVELS, 'unknown'].filter((l) => report.duties[l].length).map((l) => h('div', null,
    h('h3', { class: 'section-title' }, `${LEVEL_LABELS[l]} (${report.totals.byLevel[l]}개 공고)`),
    h('ul', { class: 'list-plain' }, report.duties[l].map((d) => h('li', null, d.line, d.count > 1 ? h('span', { class: 'cell-comp' }, ` ×${d.count}`) : null)))));
  root.append(card('연차별 업무 모아보기', dutyBlocks.length ? h('div', null, dutyBlocks) : emptyState('모아 볼 업무가 없습니다.', '공고의 "주요 업무"가 연차별로 합쳐져 표시됩니다.')));

  // 4) 직무 정리 메모
  const memo = textArea(roleRec.body, { rows: 8, placeholder: '연차별로 달라지는 업무, 공통 역량, 내가 부족한 점 등을 정리하세요.' });
  const status = h('div');
  let baseHash = roleRec.contentHash;
  root.append(card('직무 정리 메모', memo, status, h('div', { class: 'row' }, button('메모 저장', { variant: 'primary', onClick: async () => {
    try {
      const r = await api.update(roleId, {}, { baseHash, body: memo.value });
      baseHash = r.contentHash;
      status.replaceChildren();
      ctx.toast('메모를 저장했습니다.');
    } catch (e) {
      status.replaceChildren(errorBox(e.message), e.code === 'CONFLICT' ? button('다시 불러오기', { onClick: () => ctx.refresh() }) : null);
    }
  } }))));

  return { title: '공고', sub: `직무 비교 · ${roleRec.data.name}`, node: root };
}
