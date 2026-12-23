// 공고 목록, "공고 추가" 모달, 공고 폼(추가·수정 공용). 다른 하위 화면은 필요할 때 불러온다.
import { h } from '../ui/dom.js';
import {
  card, emptyState, button, badge, field, textInput, textArea, select, linesInput, chipsInput, linkTabs,
  openModal, confirmDialog, errorBox, table,
} from '../ui/components.js';
import { api } from '../api.js';
import { isId } from '../ui/ids.js';
import { statusSelect } from '../ui/statusSelect.js';
import {
  LEVEL_LABELS, RELATION_LABELS, DEADLINE_TYPE_LABELS, deadlineText, isClosed, applicationStatus, latestApplicationByPosting, STATUS_FILTERS,
} from '../ui/format.js';

export const POSTING_TABS = [
  { id: 'list', label: '공고 목록', href: '#/postings' },
  { id: 'compare', label: '직무 비교', href: '#/postings/compare' },
];

export async function render(ctx) {
  const first = ctx.segments[0];
  if (first === 'compare') return (await import('./roleCompare.js')).render(ctx);
  if (isId(first, 'pst')) return (await import('./postingDetail.js')).render(ctx);
  return renderList(ctx);
}

// 목록 필터는 화면을 오가도 유지한다.
const filters = { role: '', year: '', level: '', relation: '', company: '', closed: '', status: '', sort: 'recent', query: '' };
const PAGE_SIZE = 100;
const smallButton = (label, opts) => { const b = button(label, opts); b.classList.add('btn-small'); return b; };
const SORTS = [['recent', '최근 추가순'], ['deadline', '마감 임박순'], ['company', '회사 이름순']];

// 마감 임박순: 마감일이 남은 공고(가까운 순) → 상시·날짜 없음 → 마감 지난 공고(최근 마감 순)
function deadlineRank(p, today) {
  const d = p.data;
  const t = d.deadline ? Date.parse(d.deadline) : NaN;
  if (Number.isNaN(t)) return [1, 0];
  return d.deadline >= today ? [0, t] : [2, -t];
}

async function renderList(ctx) {
  const [postings, roles, companies, apps] = await Promise.all([api.list('posting'), api.list('role'), api.list('company'), api.list('application')]);
  const roleName = new Map(roles.map((r) => [r.id, r.data.name]));
  const companyName = new Map(companies.map((c) => [c.id, c.data.name]));
  const appOf = latestApplicationByPosting(apps);
  const statusOf = new Map(postings.map((p) => [p.id, applicationStatus(appOf.get(p.id))]));
  const years = [...new Set(postings.map((p) => p.data.year))].sort((a, b) => b - a);
  const today = new Date().toISOString().slice(0, 10);
  const nameOf = (p) => companyName.get(p.data.companyId) ?? p.data.companyName ?? '';

  const listBox = h('div');
  const opt = (v, l) => [v, l];
  const f = {
    query: textInput(filters.query, { placeholder: '제목·회사 검색' }),
    status: select([opt('', '상태 전체'), ...STATUS_FILTERS], filters.status),
    closed: select([opt('', '마감 여부 전체'), ['open', '진행 중'], ['closed', '마감됨']], filters.closed),
    sort: select(SORTS, filters.sort),
    role: select([opt('', '직무 전체'), ...roles.map((r) => opt(r.id, r.data.name))], filters.role),
    year: select([opt('', '연도 전체'), ...years.map((y) => opt(String(y), `${y}년`))], filters.year),
    level: select([opt('', '연차 전체'), ...Object.entries(LEVEL_LABELS)], filters.level),
    relation: select([opt('', '구분 전체'), ['target', '지원 대상'], ['competitor', '경쟁사'], ['reference', '참고']], filters.relation),
    company: select([opt('', '회사 전체'), ...companies.map((c) => opt(c.id, c.data.name))], filters.company),
  };
  f.query.dataset.role = 'posting-search';
  f.status.dataset.role = 'posting-status-filter';
  f.sort.dataset.role = 'posting-sort';
  let shown = PAGE_SIZE;
  const redraw = () => {
    for (const k of Object.keys(f)) filters[k] = f[k].value;
    const q = filters.query.trim().toLowerCase();
    const rows = postings
      .filter((p) => !q || `${p.data.title} ${nameOf(p)}`.toLowerCase().includes(q))
      .filter((p) => !filters.status || statusOf.get(p.id).key === filters.status)
      .filter((p) => !filters.role || p.data.roleId === filters.role)
      .filter((p) => !filters.year || String(p.data.year) === filters.year)
      .filter((p) => !filters.level || p.data.level === filters.level)
      .filter((p) => !filters.relation || p.data.relation === filters.relation)
      .filter((p) => !filters.company || p.data.companyId === filters.company)
      .filter((p) => !filters.closed || (filters.closed === 'closed') === isClosed(p.data));
    if (filters.sort === 'deadline') {
      const rank = new Map(rows.map((p) => [p.id, deadlineRank(p, today)]));
      rows.sort((a, b) => { const x = rank.get(a.id); const y = rank.get(b.id); return x[0] - y[0] || x[1] - y[1]; });
    } else if (filters.sort === 'company') {
      rows.sort((a, b) => nameOf(a).localeCompare(nameOf(b), 'ko') || String(a.data.title).localeCompare(String(b.data.title), 'ko'));
    } else {
      rows.sort((a, b) => (b.data.createdAt > a.data.createdAt ? 1 : b.data.createdAt < a.data.createdAt ? -1 : 0));
    }
    if (rows.length === 0) {
      listBox.replaceChildren(emptyState(postings.length ? '조건에 맞는 공고가 없습니다.' : '저장한 공고가 없습니다.', postings.length ? '필터를 바꿔 보세요.' : '"공고 추가"로 URL을 불러오거나 내용을 붙여넣어 저장하세요.'));
      return;
    }
    const page = rows.slice(0, shown);
    const more = rows.length - page.length;
    listBox.replaceChildren(
      table(['제목', '회사', '상태', '마감', '직무', '연차', '구분'], page.map((p) => {
        return h('tr', { class: 'clickable', dataset: { postingId: p.id }, onclick: () => ctx.navigate(`#/postings/${p.id}`) },
          h('td', { class: 'title-cell' }, h('a', { href: `#/postings/${p.id}` }, p.data.title || '(제목 없음)')),
          h('td', null, nameOf(p) || '-'),
          h('td', { class: 'nowrap' }, statusSelect({ postingId: p.id, app: appOf.get(p.id), onSaved: (rec) => { appOf.set(p.id, rec); statusOf.set(p.id, applicationStatus(rec)); } })),
          h('td', { class: 'nowrap' }, isClosed(p.data) ? badge('마감됨') : deadlineText(p.data)),
          h('td', { class: 'nowrap muted-cell' }, roleName.get(p.data.roleId) ?? '-'),
          h('td', { class: 'nowrap muted-cell' }, LEVEL_LABELS[p.data.level] ?? '-'),
          h('td', { class: 'nowrap' }, badge(RELATION_LABELS[p.data.relation] ?? '-', p.data.relation === 'competitor' ? 'accent' : 'neutral')));
      })),
      h('div', { class: 'list-foot' },
        h('span', { dataset: { role: 'posting-count' } }, `${rows.length}개 중 ${page.length}개 표시`),
        more > 0 ? smallButton(`${Math.min(PAGE_SIZE, more)}개 더 보기`, { action: 'posting-more', onClick: () => { shown += PAGE_SIZE; redraw(); } }) : null));
  };
  const onFilter = () => { shown = PAGE_SIZE; redraw(); };
  for (const el of Object.values(f)) el.addEventListener(el === f.query ? 'input' : 'change', onFilter);
  redraw();

  const node = h('div', null,
    linkTabs(POSTING_TABS, 'list'),
    h('div', { class: 'filters' }, Object.values(f)),
    card(null, listBox));
  return {
    title: '공고', sub: `${postings.length}개 저장됨`, node,
    actions: button('공고 추가', { variant: 'primary', action: 'add-posting', onClick: () => openAddPostingModal(ctx) }),
  };
}

// ---------------------------------------------------------------- 공고 폼 (추가·수정 공용)

/**
 * 공고 폼. initial: {title, companyName, companyId, roleId, level, levelText, year, deadline, deadlineType,
 * relation, duties, requirements, preferred, keywords, text}
 * 반환 {node, read()}.
 */
export function postingForm({ initial, roles, companies, showBody = true, askAddCompany = true, isNew = true }) {
  const i = initial;
  const companyList = h('datalist', { id: `cmp-list-${Math.random().toString(36).slice(2, 8)}` }, companies.map((c) => h('option', { value: c.data.name })));
  const title = textInput(i.title, { maxlength: 200 });
  const companyName = textInput(i.companyName ?? '', { placeholder: '회사 이름', maxlength: 100 });
  companyName.setAttribute('list', companyList.id);
  const role = select([['', '(선택 안 함)'], ...roles.map((r) => [r.id, r.data.name]), ['__new__', '+ 새 직무 만들기']], i.roleId ?? '');
  const newRole = textInput('', { placeholder: '새 직무 이름 (예: 백엔드 개발자)' });
  newRole.hidden = true;
  role.addEventListener('change', () => { newRole.hidden = role.value !== '__new__'; });
  const level = select(Object.entries(LEVEL_LABELS), i.level ?? 'unknown');
  const levelText = textInput(i.levelText ?? '', { placeholder: '원문 표기 (예: 경력 3년 이상)' });
  const year = textInput(String(i.year ?? new Date().getFullYear()), { type: 'number' });
  const relation = select([['target', '지원 대상'], ['competitor', '경쟁사'], ['reference', '참고']], i.relation ?? 'target');
  const dlType = select(Object.entries(DEADLINE_TYPE_LABELS), i.deadlineType ?? 'unknown');
  const deadline = textInput(i.deadline ?? '', { type: 'date' });
  const duties = linesInput(i.duties, { rows: 5 });
  const requirements = linesInput(i.requirements, { rows: 5 });
  const preferred = linesInput(i.preferred, { rows: 4 });
  const keywords = chipsInput(i.keywords);
  const body = textArea(i.text ?? '', { rows: 10 });
  // 기본 체크는 새 공고일 때만. 수정 폼은 기존 회사 연결을 그대로 두고 사용자가 직접 켜야 한다.
  const addCompany = h('input', { type: 'checkbox', checked: isNew });
  const addCompanyRow = h('label', { class: 'kv' }, addCompany, h('span', null, '이 회사를 기업 목록에도 추가'));

  const sync = () => {
    const name = companyName.value.trim().toLowerCase();
    const known = companies.some((c) => c.data.name.toLowerCase() === name || (c.data.aliases ?? []).some((a) => a.toLowerCase() === name));
    addCompanyRow.hidden = !askAddCompany || !name || known;
  };
  companyName.addEventListener('input', sync);
  sync();

  const node = h('div', null,
    companyList,
    field('제목', title),
    h('div', { class: 'grid2' }, field('회사', companyName), field('직무', h('div', null, role, newRole))),
    addCompanyRow,
    h('div', { class: 'grid3' }, field('연차', level), field('연차 원문', levelText), field('연도', year)),
    h('div', { class: 'grid3' }, field('구분', relation), field('마감 방식', dlType), field('마감일', deadline)),
    field('주요 업무 (한 줄에 하나)', duties),
    field('자격 요건 (한 줄에 하나)', requirements),
    field('우대 사항 (한 줄에 하나)', preferred),
    field('키워드', keywords, '쉼표(,)로 구분합니다. 직무 비교의 빈도표에 쓰입니다.'),
    showBody ? field('공고 본문 (텍스트)', body) : null);

  const read = () => {
    const y = Number.parseInt(year.value, 10);
    const hasDate = /^\d{4}-\d{2}-\d{2}$/.test(deadline.value);
    // 마감 방식이 날짜가 아니면 마감일은 비운다. 날짜만 적고 방식이 '모름'이면 날짜로 본다.
    let dType = dlType.value;
    if (dType === 'date' && !hasDate) dType = 'unknown';
    if (dType === 'unknown' && hasDate) dType = 'date';
    return {
      fields: {
        title: title.value.trim(), companyName: companyName.value.trim(),
        level: level.value, levelText: levelText.value.trim(), year: Number.isInteger(y) ? y : new Date().getFullYear(),
        relation: relation.value, deadlineType: dType, deadline: dType === 'date' ? deadline.value : null,
        duties: duties.getValues(), requirements: requirements.getValues(), preferred: preferred.getValues(), keywords: keywords.getValues(),
      },
      body: body.value,
      roleChoice: role.value, newRoleName: newRole.value.trim(),
      addCompany: !addCompanyRow.hidden && addCompany.checked,
      keepCompany: i.companyId ? { id: i.companyId, name: (i.companyName ?? '').trim().toLowerCase() } : null,
    };
  };
  return { node, read, setRole: (id) => { role.value = id; } };
}

/** 폼 입력에서 직무·회사 ID 를 정한다 (필요하면 새로 만든다). */
export async function resolveRefs(form, { roles, companies }) {
  let roleId = null;
  if (form.roleChoice === '__new__') {
    if (!form.newRoleName) throw new Error('새 직무 이름을 입력하세요.');
    const existing = roles.find((r) => r.data.name === form.newRoleName);
    roleId = existing ? existing.id : (await api.create('role', { name: form.newRoleName })).id;
  } else if (form.roleChoice) roleId = form.roleChoice;

  const name = form.fields.companyName.toLowerCase();
  const known = name ? companies.find((c) => c.data.name.toLowerCase() === name || (c.data.aliases ?? []).some((a) => a.toLowerCase() === name)) : null;
  let companyId = known ? known.id : null;
  // 기존 연결은 회사 이름을 그대로 둔 동안 유지한다 (편집 폼에서 "기업 목록에 추가"를 끄면 연결이 사라지지 않게).
  if (!companyId && form.keepCompany && name === form.keepCompany.name) companyId = form.keepCompany.id;
  if (!companyId && form.addCompany && form.fields.companyName) {
    const rel = { target: 'target', competitor: 'competitor', reference: 'interest' }[form.fields.relation] ?? 'target';
    companyId = (await api.create('company', { name: form.fields.companyName, relation: rel })).id;
  }
  return { roleId, companyId };
}

// ---------------------------------------------------------------- 공고 추가 모달

/** preset: {relation, year, level, roleId} — 직무 비교의 "경쟁사 공고로 보충"에서 쓴다.
 *  추천함에서 열 때: {url, inboxId, onSaved(rec)} — 주소를 미리 넣어 바로 불러오고, 저장한 뒤 onSaved 를 부른다. */
export async function openAddPostingModal(ctx, preset = {}) {
  const [roles, companies] = await Promise.all([api.list('role'), api.list('company')]);
  const root = h('div');
  const modal = openModal({ title: '공고 추가', content: root, width: 820 });
  let mode = 'url';
  let autoStarted = false;

  const showInput = (message) => {
    const urlBox = h('div', null);
    const urlInput = textInput('', { placeholder: 'https://… 공고 주소', maxlength: 2000 });
    const status = h('div');
    const loadBtn = button('불러오기', { variant: 'primary', onClick: async () => {
      status.replaceChildren();
      loadBtn.disabled = true;
      loadBtn.textContent = '불러오는 중…';
      try {
        const pv = await api.previewPostingUrl(urlInput.value.trim());
        showPreview(pv);
      } catch (e) {
        const needPaste = ['BLOCKED_HOST', 'ROBOTS_DENIED', 'EMPTY_PAGE'].includes(e.code);
        status.replaceChildren(errorBox(e.message), needPaste ? button('붙여넣기 탭으로 이동', { onClick: () => { mode = 'paste'; showInput(); } }) : null);
        loadBtn.disabled = false;
        loadBtn.textContent = '불러오기';
      }
    } });
    if (preset.url) urlInput.value = preset.url;
    urlBox.append(
      h('p', { class: 'muted' }, '공고 주소를 넣으면 앱이 페이지를 읽어 업무·자격요건·마감일을 정리합니다. 로그인이 필요한 페이지는 읽을 수 없으니 붙여넣기를 쓰세요.'),
      field('공고 주소', urlInput), h('div', { class: 'row' }, loadBtn), status);

    const pasteBox = h('div', null);
    const pText = textArea('', { rows: 12, placeholder: '공고 내용을 통째로 붙여넣으세요' });
    const pTitle = textInput('', { placeholder: '비워 두면 첫 줄을 제목으로 씁니다' });
    const pCompany = textInput('', { placeholder: '회사 이름 (선택)' });
    const pUrl = textInput('', { placeholder: 'https://… 원문 주소 (선택)' });
    const pStatus = h('div');
    pasteBox.append(
      field('공고 내용', pText),
      h('div', { class: 'grid3' }, field('제목', pTitle), field('회사', pCompany), field('원문 주소', pUrl)),
      h('div', { class: 'row' }, button('분석하기', { variant: 'primary', onClick: async () => {
        pStatus.replaceChildren();
        try {
          showPreview(await api.previewPostingPaste({ text: pText.value, title: pTitle.value, companyName: pCompany.value, url: pUrl.value.trim() }));
        } catch (e) { pStatus.replaceChildren(errorBox(e.message)); }
      } })), pStatus);

    const tabBar = h('div', { class: 'tabs', role: 'tablist' }, [['url', 'URL로 불러오기'], ['paste', '붙여넣기']].map(([id, label]) => h('button', {
      class: `tab${mode === id ? ' active' : ''}`, type: 'button', role: 'tab', dataset: { tab: id }, onclick: () => { mode = id; showInput(); },
    }, label)));
    if (preset.url) pUrl.value = preset.url;
    root.replaceChildren(tabBar, message ? errorBox(message) : null, mode === 'url' ? urlBox : pasteBox);
    if (preset.url && !autoStarted && mode === 'url') { autoStarted = true; loadBtn.click(); }
  };

  const showPreview = (pv) => {
    const initial = { ...pv.preview, companyId: pv.companyId };
    if (preset.year) initial.year = preset.year;
    if (preset.level && (!initial.level || initial.level === 'unknown')) initial.level = preset.level;
    initial.relation = preset.relation ?? 'target';
    initial.roleId = preset.roleId ?? '';
    const form = postingForm({ initial, roles, companies });
    const status = h('div');
    let closed = false;
    // 추천함에서 연 경우, 자기 자신(그 추천 항목)과 겹치는 것은 중복으로 보지 않는다.
    const realDup = pv.duplicateOf && !(pv.duplicateOf.kind === 'inbox' && pv.duplicateOf.id === preset.inboxId) ? pv.duplicateOf : null;
    const save = async (allowDuplicate = false) => {
      status.replaceChildren();
      try {
        const val = form.read();
        const refs = await resolveRefs(val, { roles, companies });
        const rec = await api.savePosting({ token: pv.token, fields: { ...val.fields, ...refs, url: pv.url, postedAt: pv.preview.postedAt }, body: val.body, allowDuplicate });
        modal.close();
        closed = true;
        ctx.toast('공고를 저장했습니다.');
        if (preset.onSaved) {
          // 모달은 이미 닫혔으니 추천함 수락 같은 뒤처리가 실패하면 토스트로 알린다 (공고 자체는 저장됨).
          try { await preset.onSaved(rec); } catch (e2) { ctx.toast(`공고는 저장했지만 뒤처리에 실패했습니다: ${e2.message}`, 'error'); }
        }
        ctx.navigate(`#/postings/${rec.id}`);
      } catch (e) {
        if (closed) { ctx.toast(e.message, 'error'); return; }
        if (e.code === 'DUPLICATE' && preset.inboxId && e.errors?.[0] === `inbox:${preset.inboxId}`) return save(true);
        if (e.code === 'DUPLICATE' && await confirmDialog('이미 저장했거나 추천함에 있는 공고입니다. 그래도 한 번 더 저장할까요?', { okLabel: '그래도 저장' })) return save(true);
        status.replaceChildren(errorBox(e.message, e.errors));
      }
    };
    root.replaceChildren(
      h('p', { class: 'muted' }, pv.token ? `읽어 온 주소: ${pv.url}` : '붙여넣은 내용을 분석했습니다. 틀린 곳을 고친 뒤 저장하세요.'),
      realDup ? h('div', { class: 'warn-box' }, h('p', null, '이 주소는 이미 저장했거나 추천함에 있습니다. 저장하면 중복될 수 있습니다.')) : null,
      ...(pv.preview.warnings ?? []).map((w) => h('div', { class: 'warn-box' }, h('p', null, w))),
      form.node,
      status,
      h('div', { class: 'row end' }, button('뒤로', { onClick: () => showInput() }), button('저장', { variant: 'primary', onClick: () => save(false) })));
  };

  showInput();
  return modal;
}
