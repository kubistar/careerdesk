// 기업 목록과 "기업 추가" 모달. 상세는 companyDetail.js.
import { h } from '../ui/dom.js';
import { card, emptyState, button, badge, field, textInput, select, openModal, errorBox, table } from '../ui/components.js';
import { api } from '../api.js';
import { isId } from '../ui/ids.js';
import { COMPANY_RELATION_LABELS } from '../ui/format.js';

export async function render(ctx) {
  if (isId(ctx.segments[0], 'cmp')) return (await import('./companyDetail.js')).render(ctx);
  return renderList(ctx);
}

let relationFilter = '';

function addCompanyModal(ctx) {
  const name = textInput('', { placeholder: '회사 이름', maxlength: 100 });
  const home = textInput('', { placeholder: 'https://www.example.com' });
  const rel = select(Object.entries(COMPANY_RELATION_LABELS), 'target');
  const status = h('div');
  const modal = openModal({
    title: '기업 추가', width: 520,
    content: h('div', null,
      field('회사 이름', name),
      field('홈페이지 주소', home, '기업분석은 이 홈페이지의 글만 근거로 씁니다. 나중에 추가해도 됩니다.'),
      field('구분', rel), status,
      h('div', { class: 'row end' }, button('추가', { variant: 'primary', onClick: async () => {
        try {
          const rec = await api.create('company', { name: name.value.trim(), homepageUrl: home.value.trim(), relation: rel.value });
          modal.close();
          ctx.navigate(`#/companies/${rec.id}`);
        } catch (e) { status.replaceChildren(errorBox(e.message, e.errors)); }
      } }))),
  });
}

async function renderList(ctx) {
  const [companies, postings, answers] = await Promise.all([api.list('company'), api.list('posting'), api.list('companyAnswer')]);
  const box = h('div');
  const sel = select([['', '전체'], ...Object.entries(COMPANY_RELATION_LABELS)], relationFilter);
  const draw = () => {
    relationFilter = sel.value;
    const rows = companies.filter((c) => !relationFilter || c.data.relation === relationFilter).sort((a, b) => a.data.name.localeCompare(b.data.name, 'ko'));
    box.replaceChildren(rows.length === 0
      ? emptyState(companies.length ? '해당하는 기업이 없습니다.' : '등록한 기업이 없습니다.', companies.length ? '필터를 바꿔 보세요.' : '"기업 추가"로 지원할 회사나 경쟁사를 등록하세요.')
      : table(['회사', '구분', '홈페이지', '공고', '분석 답'], rows.map((c) => h('tr', { class: 'clickable', onclick: () => ctx.navigate(`#/companies/${c.id}`) },
        h('td', null, h('a', { href: `#/companies/${c.id}` }, c.data.name)),
        h('td', null, badge(COMPANY_RELATION_LABELS[c.data.relation], c.data.relation === 'competitor' ? 'accent' : 'neutral')),
        h('td', null, c.data.homepageUrl || '-'),
        h('td', { class: 'num' }, String(postings.filter((p) => p.data.companyId === c.id).length)),
        h('td', { class: 'num' }, String(answers.filter((a) => a.data.companyId === c.id).length))))));
  };
  sel.addEventListener('change', draw);
  draw();
  return {
    title: '기업', sub: `${companies.length}개 등록됨`,
    actions: button('기업 추가', { variant: 'primary', onClick: () => addCompanyModal(ctx) }),
    node: h('div', null, h('div', { class: 'filters' }, sel), card(null, box)),
  };
}
