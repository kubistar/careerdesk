// 기업 상세: 개요 / 홈페이지 자료 / 기업분석 / 가치 / 관련. 페이지 본문은 textContent 로만 보여 준다.
import { h } from '../ui/dom.js';
import {
  card, emptyState, button, badge, field, textInput, textArea, select, chipsInput, chips, linkTabs, openModal,
  confirmDialog, errorBox, table,
} from '../ui/components.js';
import { api } from '../api.js';
import { COMPANY_RELATION_LABELS, SECTION_LABELS, QUESTION_LABELS, LEVEL_LABELS, STAGE_LABELS, formatDateTime, deadlineText } from '../ui/format.js';
import { usageOfValue } from '../ui/links.js';
import { draftCard } from './drafts.js';

const TABS = [['overview', '개요'], ['pages', '홈페이지 자료'], ['analysis', '기업분석'], ['values', '가치'], ['related', '관련']];

// 홈페이지 자료에서 "근거로 추가"한 인용문. 기업분석 탭에서 답을 저장할 때 쓴다. (회사·질문별)
const staged = new Map();
const stageKey = (companyId, question) => `${companyId}:${question}`;
const getStaged = (companyId, question) => staged.get(stageKey(companyId, question)) ?? [];

export async function render(ctx) {
  const id = ctx.segments[0];
  const tab = TABS.some(([t]) => t === ctx.segments[1]) ? ctx.segments[1] : 'overview';
  const company = await api.get(id);
  const c = company.data;
  const tabBar = linkTabs(TABS.map(([t, label]) => ({ id: t, label, href: t === 'overview' ? `#/companies/${id}` : `#/companies/${id}/${t}` })), tab);
  const body = await ({ overview: overviewTab, pages: pagesTab, analysis: analysisTab, values: valuesTab, related: relatedTab }[tab])(ctx, company);
  return {
    title: c.name,
    sub: `${COMPANY_RELATION_LABELS[c.relation]}${c.homepageUrl ? ` · ${c.homepageUrl}` : ''}`,
    node: h('div', null, h('p', null, h('a', { href: '#/companies' }, '← 기업 목록')), tabBar, body),
  };
}

// ---------------------------------------------------------------- 개요

async function overviewTab(ctx, rec) {
  const c = rec.data;
  const others = (await api.list('company')).filter((x) => x.id !== rec.id);
  const name = textInput(c.name, { maxlength: 100 });
  const aliases = chipsInput(c.aliases);
  const home = textInput(c.homepageUrl, { placeholder: 'https://www.example.com' });
  const domains = chipsInput(c.allowedDomains, { placeholder: '예: example.com, careers.example.com' });
  const industry = textInput(c.industry);
  const relation = select(Object.entries(COMPANY_RELATION_LABELS), c.relation);
  const careers = textInput(c.careersUrl ?? '', { placeholder: '채용 페이지 주소 (선택)' });
  const memo = textArea(rec.body, { rows: 6, placeholder: '이 회사에 대한 메모' });
  const compBoxes = others.map((o) => {
    const cb = h('input', { type: 'checkbox', value: o.id });
    cb.checked = c.competitorOfIds.includes(o.id);
    return { cb, label: h('label', { class: 'kv' }, cb, h('span', null, o.data.name)) };
  });
  const status = h('div');
  let baseHash = rec.contentHash;

  const save = async () => {
    status.replaceChildren();
    try {
      const r = await api.update(rec.id, {
        name: name.value.trim(), aliases: aliases.getValues(), homepageUrl: home.value.trim(), allowedDomains: domains.getValues(),
        industry: industry.value.trim(), relation: relation.value, careersUrl: careers.value.trim() || null,
        competitorOfIds: compBoxes.filter((x) => x.cb.checked).map((x) => x.cb.value),
      }, { baseHash, body: memo.value });
      baseHash = r.contentHash;
      ctx.toast('저장했습니다.');
      ctx.refresh();
    } catch (e) {
      status.replaceChildren(errorBox(e.message, e.errors), e.code === 'CONFLICT' ? button('다시 불러오기', { onClick: () => ctx.refresh() }) : null);
    }
  };
  const trash = async () => {
    if (!(await confirmDialog('이 기업과 저장된 홈페이지 자료·분석 답을 모두 휴지통으로 옮길까요?', { okLabel: '휴지통으로', danger: true }))) return;
    try { await api.trash(rec.id); ctx.navigate('#/companies'); } catch (e) { ctx.toast(e.message, 'error'); }
  };

  const effective = c.allowedDomains.length ? c.allowedDomains : (() => { try { return [new URL(c.homepageUrl).hostname.replace(/^www\./, '')]; } catch { return []; } })();
  const main = card(null,
    h('div', { class: 'grid2' }, field('회사 이름', name), field('구분', relation)),
    h('div', { class: 'grid2' }, field('홈페이지 주소', home), field('업종', industry)),
    field('다른 이름', aliases, '공고에 적힌 회사 이름이 다를 때 연결하는 데 씁니다. 쉼표(,)로 구분합니다.'),
    field('허용 도메인', domains, `이 도메인의 페이지만 가져옵니다. 비워 두면 홈페이지 주소의 도메인(${effective.join(', ') || '없음'})을 씁니다.`),
    field('채용 페이지', careers),
    others.length ? field('경쟁 관계 (이 회사가 경쟁사인 기업)', h('div', { class: 'stack' }, compBoxes.map((x) => x.label))) : null,
    field('메모', memo), status,
    h('div', { class: 'row between' }, button('휴지통으로', { variant: 'danger', onClick: trash }), button('저장', { variant: 'primary', onClick: save })));
  return h('div', { class: 'stack' }, main, careersCard(ctx, rec));
}

// 채용 페이지 확인: 저장된 채용 페이지 주소 1개를 사용자가 누를 때만 불러와, 공고로 보이는 링크를 글자로 보여 준다.
// 고른 것만 추천함에 넣거나 공고 추가 창(그때 다시 불러옴)으로 보낸다. 자동 저장은 없다.
function careersCard(ctx, rec) {
  const url = rec.data.careersUrl;
  const out = h('div', { class: 'stack' });
  const btn = button('채용 페이지 확인', { variant: 'default', action: 'check-careers', onClick: async () => {
    out.replaceChildren(h('p', { class: 'muted' }, '불러오는 중…'));
    btn.disabled = true;
    try {
      const r = await api.checkCareers({ companyId: rec.id });
      btn.disabled = false;
      if (!r.candidates.length) {
        out.replaceChildren(h('p', { class: 'muted' }, `공고로 보이는 링크를 찾지 못했습니다 (링크 ${r.totalLinks}개 확인). 페이지가 스크립트로 그려지면 읽을 수 없으니, 공고 주소를 직접 넣거나 붙여넣기로 저장하세요.`));
        return;
      }
      out.replaceChildren(
        h('p', { class: 'muted' }, `${r.careersUrl} 에서 공고로 보이는 링크 ${r.candidates.length}개를 찾았습니다. 필요한 것만 고르세요. 틀릴 수 있습니다.`),
        ...r.candidates.map((cand) => candidateRow(ctx, rec, cand)));
    } catch (e) {
      btn.disabled = false;
      out.replaceChildren(errorBox(e.message, e.errors));
    }
  } });
  return card('채용 페이지',
    url ? h('p', { class: 'muted' }, `등록된 주소: ${url}`) : h('p', { class: 'muted' }, '위 "채용 페이지" 칸에 주소를 넣고 저장하면 여기서 공고 링크를 확인할 수 있습니다.'),
    h('div', { class: 'row' }, btn), out);
}

function candidateRow(ctx, rec, cand) {
  const addInbox = button('추천함에 추가', { action: 'career-to-inbox', onClick: async () => {
    try {
      const r = await api.addInboxCandidate({ companyId: rec.id, url: cand.url, text: cand.text || '' });
      if (r.duplicateOf) { ctx.toast(r.duplicateOf.kind === 'posting' ? '이미 저장한 공고입니다.' : '이미 추천함에 있습니다.'); return; }
      ctx.toast('추천함에 추가했습니다.');
    } catch (e) { ctx.toast(e.message, 'error'); }
  } });
  const addPosting = button('공고로 저장', { variant: 'primary', action: 'career-to-posting', onClick: async () => {
    const { openAddPostingModal } = await import('./postings.js');
    await openAddPostingModal(ctx, { url: cand.url });
  } });
  return h('div', { class: 'row between career-candidate', dataset: { careerUrl: cand.url } },
    h('div', null,
      h('div', null, cand.text || '(글자 없는 링크)'),
      h('div', { class: 'muted' }, cand.url),
      cand.duplicateOf ? h('div', { class: 'muted' }, cand.duplicateOf.kind === 'posting' ? '이미 저장한 공고입니다.' : '이미 추천함에 있습니다.') : null),
    h('div', { class: 'row' }, addInbox, addPosting));
}


// ---------------------------------------------------------------- 홈페이지 자료

async function pagesTab(ctx, rec) {
  const pages = (await api.list('companyPage')).filter((p) => p.data.companyId === rec.id).sort((a, b) => (b.data.fetchedAt ?? '') > (a.data.fetchedAt ?? '') ? 1 : -1);
  const root = h('div', { class: 'stack' });
  const url = textInput('', { placeholder: `${rec.data.homepageUrl || 'https://…'}/about 처럼 이 회사 홈페이지의 주소`, maxlength: 2000 });
  const section = select([['', '구분 자동'], ...Object.entries(SECTION_LABELS)], '');
  const status = h('div');
  const capture = button('불러와서 저장', { variant: 'primary', onClick: async () => {
    status.replaceChildren();
    capture.disabled = true;
    capture.textContent = '불러오는 중…';
    try {
      const r = await api.capturePage({ companyId: rec.id, url: url.value.trim(), section: section.value || undefined });
      if (r.warnings.length) ctx.toast(r.warnings[0], 'error'); else ctx.toast('페이지를 저장했습니다.');
      ctx.refresh();
    } catch (e) {
      const needPaste = ['BLOCKED_HOST', 'ROBOTS_DENIED', 'EMPTY_PAGE'].includes(e.code);
      status.replaceChildren(errorBox(e.message), needPaste ? button('붙여넣기로 저장', { onClick: () => pasteModal(ctx, rec) }) : null);
      capture.disabled = false;
      capture.textContent = '불러와서 저장';
    }
  } });

  const viewerBox = h('div');
  const showPage = async (pageRec) => {
    const full = await api.get(pageRec.id);
    const viewer = h('div', { class: 'viewer pre', id: 'page-viewer', tabindex: '0', dataset: { noAutoRefresh: '1' } }, full.body);
    let lastSelection = '';
    const onSel = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !sel.anchorNode || !viewer.contains(sel.anchorNode) || !viewer.contains(sel.focusNode)) return;
      lastSelection = sel.toString();
    };
    document.addEventListener('selectionchange', onSel);
    const target = select([['mission', '질문 1: 무엇을 하고 싶은 회사'], ['values', '질문 2: 추구하는 가치']], 'mission');
    const add = () => {
      const text = lastSelection.replace(/\s+/g, ' ').trim();
      if (text.length < 10) { ctx.toast('근거로 쓸 문장을 10자 이상 드래그해서 선택하세요.', 'error'); return; }
      if (text.length > 500) { ctx.toast('인용문은 500자까지입니다. 더 짧게 선택하세요.', 'error'); return; }
      const key = stageKey(rec.id, target.value);
      const list = staged.get(key) ?? [];
      if (list.some((x) => x.pageId === full.id && x.quote === text)) { ctx.toast('이미 담은 문장입니다.'); return; }
      list.push({ pageId: full.id, quote: text, pageTitle: full.data.title, url: full.data.url });
      staged.set(key, list);
      ctx.toast(`근거로 담았습니다 (${list.length}개). 기업분석 탭에서 답과 함께 저장하세요.`);
    };
    viewerBox.replaceChildren(card(full.data.title || '(제목 없음)',
      h('p', { class: 'muted' }, `${SECTION_LABELS[full.data.section] ?? ''} · ${full.data.charCount.toLocaleString('ko-KR')}자 · ${formatDateTime(full.data.fetchedAt)}`),
      viewer,
      h('div', { class: 'tab-toolbar' },
        h('span', { class: 'muted' }, '본문에서 문장을 드래그한 뒤'), target,
        button('선택한 문장을 근거로 추가', { variant: 'primary', onClick: add }),
        full.data.url ? button('원문 열기', { onClick: () => api.openExternal(full.data.url).catch((e) => ctx.toast(e.message, 'error')) }) : null,
        button('휴지통으로', { variant: 'danger', onClick: async () => {
          if (!(await confirmDialog('이 페이지를 휴지통으로 옮길까요? 이 페이지를 인용한 답의 근거는 그대로 남습니다.', { okLabel: '휴지통으로', danger: true }))) return;
          try { await api.trash(full.id); ctx.refresh(); } catch (e) { ctx.toast(e.message, 'error'); }
        } }))));
  };

  root.append(card('홈페이지 글 저장',
    h('p', { class: 'muted' }, '회사 소개·비전·인재상·채용 페이지처럼 회사가 직접 쓴 글을 저장합니다. 기업분석의 근거는 여기 저장된 글만 쓸 수 있습니다.'),
    h('div', { class: 'grid2' }, field('페이지 주소', url), field('구분', section)),
    status,
    h('div', { class: 'row' }, capture, button('붙여넣기로 저장', { onClick: () => pasteModal(ctx, rec) }))));

  root.append(card(`저장된 페이지 (${pages.length})`, pages.length === 0
    ? emptyState('저장된 페이지가 없습니다.', '위에서 홈페이지 주소를 넣어 가져오세요.')
    : table(['제목', '구분', '글자 수', '가져온 시각', ''], pages.map((p) => h('tr', { class: 'clickable', dataset: { pageId: p.id }, onclick: () => showPage(p).catch((e) => ctx.toast(e.message, 'error')) },
      h('td', null, p.data.title || '(제목 없음)'), h('td', null, SECTION_LABELS[p.data.section] ?? '-'),
      h('td', { class: 'num' }, p.data.charCount.toLocaleString('ko-KR')), h('td', null, formatDateTime(p.data.fetchedAt)),
      h('td', null, button('본문 보기', { variant: 'default', onClick: (e) => { e.stopPropagation(); showPage(p).catch((er) => ctx.toast(er.message, 'error')); } })))))));
  root.append(viewerBox);
  if (pages[0]) await showPage(pages[0]);
  return root;
}

function pasteModal(ctx, rec) {
  const title = textInput('', { placeholder: '페이지 제목 (예: 회사 소개)' });
  const url = textInput('', { placeholder: '원문 주소 (선택)' });
  const section = select([['', '구분 자동'], ...Object.entries(SECTION_LABELS)], '');
  const text = textArea('', { rows: 12, placeholder: '홈페이지에서 복사한 글을 붙여넣으세요' });
  const status = h('div');
  const modal = openModal({
    title: '붙여넣기로 저장', width: 760,
    content: h('div', null, h('div', { class: 'grid3' }, field('제목', title), field('원문 주소', url), field('구분', section)), field('본문', text), status,
      h('div', { class: 'row end' }, button('저장', { variant: 'primary', onClick: async () => {
        try {
          await api.savePastedPage({ companyId: rec.id, title: title.value, url: url.value.trim(), text: text.value, section: section.value || undefined });
          modal.close();
          ctx.toast('저장했습니다.');
          ctx.refresh();
        } catch (e) { status.replaceChildren(errorBox(e.message)); }
      } }))),
  });
}

// ---------------------------------------------------------------- 기업분석

async function analysisTab(ctx, rec) {
  const [answers, pages, allDrafts] = await Promise.all([api.list('companyAnswer', { includeDrafts: true }), api.list('companyPage', { includeDrafts: true }), api.listDrafts()]);
  const isOpenDraft = (a) => a.data.draft === true && !a.data.adoptedAt;
  const drafts = allDrafts.filter((d) => d.kind === 'companyAnswer' && d.data.companyId === rec.id);
  const mine = answers.filter((a) => a.data.companyId === rec.id && !isOpenDraft(a)).sort((a, b) => (b.data.createdAt > a.data.createdAt ? 1 : -1));
  const pageTitle = new Map(pages.map((p) => [p.id, p.data.title]));
  const root = h('div', null);
  root.append(h('p', { class: 'muted' }, '회사 홈페이지의 글만 근거로 답합니다. 기사·후기는 보지 않습니다. 홈페이지 자료 탭에서 문장을 드래그해 "근거로 추가"하면 아래 답에 인용으로 붙습니다.'));
  for (const q of ['mission', 'values']) root.append(questionCard(ctx, rec, q, mine.filter((a) => a.data.question === q), pageTitle, drafts.filter((d) => d.data.question === q)));
  const custom = mine.filter((a) => a.data.question === 'custom');
  if (custom.length) root.append(card('기타 답', custom.map((a) => answerView(ctx, rec, a, pageTitle))));
  const customDrafts = drafts.filter((d) => d.data.question === 'custom');
  if (customDrafts.length) root.append(card('기타 답의 AI 초안', draftList(ctx, rec, customDrafts, null, mine)));
  return root;
}

function answerView(ctx, rec, a, pageTitle) {
  const pinned = rec.data.pinnedAnswers?.[a.data.question] === a.id;
  const pin = async () => {
    try {
      await api.update(rec.id, { pinnedAnswers: { ...rec.data.pinnedAnswers, [a.data.question]: pinned ? null : a.id } });
      ctx.refresh();
    } catch (e) { ctx.toast(e.message, 'error'); }
  };
  return h('div', { class: 'answer', dataset: { answerId: a.id } },
    h('div', { class: 'kv' },
      pinned ? badge('대표 답', 'accent') : null,
      a.data.origin === 'ai' ? badge(`AI 초안${a.data.draft ? ' (검토 전)' : ''}`) : null,
      a.data.evidence.length === 0 ? badge('근거 없음', 'danger') : null,
      h('span', { class: 'muted' }, formatDateTime(a.data.createdAt))),
    h('div', { class: 'pre' }, a.body),
    a.data.proposedValues.length ? h('div', null, h('span', { class: 'muted' }, '정리한 가치: '), chips(a.data.proposedValues)) : null,
    ...a.data.evidence.map((ev) => h('div', { class: 'quote' },
      h('div', null, `“${ev.quote}”`),
      h('div', { class: 'quote-meta kv' }, h('span', null, pageTitle.get(ev.pageId) ?? '(삭제된 페이지)'),
        ev.url ? button('원문 열기', { variant: 'default', onClick: () => api.openExternal(ev.url).catch((e) => ctx.toast(e.message, 'error')) }) : null))),
    h('div', { class: 'row' },
      button(pinned ? '대표 답 해제' : '대표 답으로 고정', { onClick: pin }),
      button('휴지통으로', { variant: 'danger', onClick: async () => {
        if (!(await confirmDialog('이 답을 휴지통으로 옮길까요?', { okLabel: '휴지통으로', danger: true }))) return;
        try { await api.trash(a.id); ctx.refresh(); } catch (e) { ctx.toast(e.message, 'error'); }
      } })),
    h('hr'));
}

/** AI 초안 답을 원본(없으면 대표 답·최근 답)과 나란히 보여 준다. */
function draftList(ctx, rec, drafts, q, mine) {
  const pinnedId = q ? rec.data.pinnedAnswers?.[q] : null;
  const base = (q ? mine.filter((a) => a.data.question === q) : mine);
  const fallback = base.find((a) => a.id === pinnedId) ?? base[0] ?? null;
  return h('div', { class: 'stack' }, drafts.map((d) => draftCard(ctx, d, { compareTo: d.original ?? fallback, onDone: () => ctx.refresh() })));
}

function questionCard(ctx, rec, q, answers, pageTitle, drafts = []) {
  const draft = textArea('', { rows: 5, placeholder: '홈페이지 글을 읽고 내 말로 정리하세요.' });
  const proposed = q === 'values' ? chipsInput([], { placeholder: '정리한 가치 이름들 (쉼표로 구분)' }) : null;
  const evBox = h('div');
  const status = h('div');
  const drawEvidence = () => {
    const list = getStaged(rec.id, q);
    evBox.replaceChildren(list.length === 0
      ? h('p', { class: 'muted' }, '담은 근거가 없습니다. 근거 없이도 저장할 수 있지만 "근거 없음"으로 표시됩니다.')
      : h('div', null, list.map((ev, i) => h('div', { class: 'quote' },
        h('div', null, `“${ev.quote}”`),
        h('div', { class: 'quote-meta kv' }, h('span', null, ev.pageTitle || '(제목 없음)'),
          button('빼기', { variant: 'default', onClick: () => { list.splice(i, 1); drawEvidence(); } }))))));
  };
  drawEvidence();
  const save = async () => {
    status.replaceChildren();
    try {
      await api.saveAnswer({
        companyId: rec.id, question: q, questionText: QUESTION_LABELS[q], answer: draft.value,
        evidence: getStaged(rec.id, q).map((e) => ({ pageId: e.pageId, quote: e.quote })), proposedValues: proposed ? proposed.getValues() : [],
      });
      staged.delete(stageKey(rec.id, q));
      ctx.toast('답을 저장했습니다.');
      ctx.refresh();
    } catch (e) { status.replaceChildren(errorBox(e.message, e.errors)); }
  };
  return h('section', { class: 'q-card', dataset: { question: q } },
    h('h2', { class: 'q-title' }, QUESTION_LABELS[q]),
    answers.length ? h('div', null, answers.map((a) => answerView(ctx, rec, a, pageTitle))) : h('p', { class: 'muted' }, '아직 답이 없습니다.'),
    drafts.length ? h('div', { class: 'ai-drafts', dataset: { role: 'ai-drafts' } }, h('h3', { class: 'section-title' }, `AI 초안 (${drafts.length}) — 원본과 나란히 보기`), draftList(ctx, rec, drafts, q, [...answers])) : null,
    h('h3', { class: 'section-title' }, '새 답 쓰기'),
    draft, proposed ? field('정리한 가치', proposed) : null,
    h('h3', { class: 'section-title' }, '근거 (홈페이지 글에서 담은 인용)'),
    evBox, status,
    h('div', { class: 'row' }, button('답 저장', { variant: 'primary', onClick: save })));
}

// ---------------------------------------------------------------- 가치

async function valuesTab(ctx, rec) {
  const [answers, experiences, questions] = await Promise.all([api.list('companyAnswer'), api.list('experience'), api.list('interviewQuestion')]);
  const valueAnswers = answers.filter((a) => a.data.companyId === rec.id && a.data.question === 'values');
  const values = rec.data.values.map((v) => ({ ...v }));
  const box = h('div');
  const status = h('div');
  // 연결은 경험·질문 쪽에 저장되어 있으므로 여기서 거꾸로 찾는다 (경험 ↔ 가치 양방향).
  const usageCell = (items, hrefOf, labelOf) => h('td', null,
    h('div', { class: 'num', dataset: { role: 'usage-count' } }, String(items.length)),
    items.length ? h('ul', { class: 'list-plain' }, items.slice(0, 5).map((x) => h('li', null, h('a', { href: hrefOf(x) }, labelOf(x).slice(0, 30))))) : null,
    items.length > 5 ? h('div', { class: 'muted' }, `외 ${items.length - 5}개`) : null);
  const draw = () => {
    box.replaceChildren(values.length === 0
      ? emptyState('등록한 가치가 없습니다.', '기업분석에서 정리한 가치를 이름 붙여 등록하세요. 경험·면접 답변을 이 가치에 연결할 수 있습니다.')
      : table(['가치', '연결된 답', '경험', '면접 질문', ''], values.map((v, i) => {
        const label = textInput(v.label, { maxlength: 60 });
        label.addEventListener('input', () => { v.label = label.value; });
        const ans = select([['', '(연결 안 함)'], ...valueAnswers.map((a) => [a.id, a.body.slice(0, 30)])], v.answerId ?? '');
        ans.addEventListener('change', () => { v.answerId = ans.value || null; });
        return h('tr', null,
          h('td', null, label, h('div', { class: 'muted' }, `키: ${v.key}`)),
          h('td', null, ans),
          usageCell(usageOfValue(rec.id, v.key, { experiences, questions }).experiences, (x) => `#/experiences/${x.id}`, (x) => x.data.title),
          usageCell(usageOfValue(rec.id, v.key, { experiences, questions }).questions, (x) => `#/interview/${x.id}`, (x) => x.data.question),
          h('td', null, button('빼기', { variant: 'default', onClick: () => { values.splice(i, 1); draw(); } })));
      })));
  };
  draw();
  const newLabel = textInput('', { placeholder: '새 가치 이름 (예: 고객 중심)', maxlength: 60 });
  const add = () => {
    const label = newLabel.value.trim();
    if (!label) return;
    let key = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);
    if (!key) key = `v${Date.now().toString(36)}`;
    while (values.some((v) => v.key === key)) key = `${key.slice(0, 26)}-${Math.random().toString(36).slice(2, 5)}`;
    values.push({ key, label, answerId: null });
    newLabel.value = '';
    draw();
  };
  const save = async () => {
    status.replaceChildren();
    try {
      await api.update(rec.id, { values: values.map((v) => ({ key: v.key, label: v.label.trim(), answerId: v.answerId ?? null })) }, { baseHash: rec.contentHash });
      ctx.toast('가치를 저장했습니다.');
      ctx.refresh();
    } catch (e) { status.replaceChildren(errorBox(e.message, e.errors), e.code === 'CONFLICT' ? button('다시 불러오기', { onClick: () => ctx.refresh() }) : null); }
  };
  return card('이 회사가 추구하는 가치',
    box,
    h('div', { class: 'row wrap' }, newLabel, button('추가', { onClick: add })),
    status,
    h('div', { class: 'row end' }, button('저장', { variant: 'primary', onClick: save })));
}

// ---------------------------------------------------------------- 관련

async function relatedTab(ctx, rec) {
  const [postings, applications, questions] = await Promise.all([api.list('posting'), api.list('application'), api.list('interviewQuestion')]);
  const myPostings = postings.filter((p) => p.data.companyId === rec.id);
  const myApps = applications.filter((a) => a.data.companyId === rec.id);
  const myQs = questions.filter((q) => q.data.companyId === rec.id);
  return h('div', { class: 'stack' },
    card(`공고 (${myPostings.length})`, myPostings.length
      ? table(['제목', '연도', '연차', '마감'], myPostings.map((p) => h('tr', { class: 'clickable', onclick: () => ctx.navigate(`#/postings/${p.id}`) },
        h('td', null, h('a', { href: `#/postings/${p.id}` }, p.data.title)), h('td', null, String(p.data.year)), h('td', null, LEVEL_LABELS[p.data.level]), h('td', null, deadlineText(p.data)))))
      : emptyState('이 회사의 공고가 없습니다.')),
    card(`지원 (${myApps.length})`, myApps.length
      ? h('ul', { class: 'list-plain' }, myApps.map((a) => h('li', null, h('a', { href: '#/documents/applications' }, postings.find((p) => p.id === a.data.postingId)?.data.title ?? '(삭제된 공고)'), ` · ${STAGE_LABELS[a.data.stage]}`)))
      : emptyState('지원 기록이 없습니다.')),
    card(`면접 질문 (${myQs.length})`, myQs.length ? h('ul', { class: 'list-plain' }, myQs.map((q) => h('li', null, h('a', { href: `#/interview/${q.id}` }, q.data.question)))) : emptyState('이 회사에 연결된 질문이 없습니다.')));
}
