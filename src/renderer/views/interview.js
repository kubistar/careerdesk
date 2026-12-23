// 면접: 질문 목록, 답변 편집기, 연습 모드. 근거 경험·회사 가치 연결은 질문 쪽에 저장한다.
import { h } from '../ui/dom.js';
import {
  card, emptyState, button, badge, field, textInput, textArea, select, chipsInput, linesInput, errorBox, confirmDialog, table,
} from '../ui/components.js';
import { multiPicker } from '../ui/pickers.js';
import { api } from '../api.js';
import { isId } from '../ui/ids.js';
import { SCOPE_LABELS, CATEGORY_LABELS, QUESTION_LABELS, countChars, formatDate } from '../ui/format.js';
import { valueOptions, splitValueRef } from '../ui/links.js';

const filter = { scope: '', category: '' };
const tagged = (el, name) => { el.dataset.field = name; return el; };

export async function render(ctx) {
  const seg = ctx.segments[0];
  if (seg === 'new') return editor(ctx, null);
  if (seg === 'practice') return practice(ctx);
  if (isId(seg, 'qst')) return editor(ctx, await api.get(seg));
  return renderList(ctx);
}

function scopeLabel(q, companies, postings) {
  if (q.data.scope === 'company') return `회사 · ${companies.find((c) => c.id === q.data.companyId)?.data.name ?? '(삭제된 기업)'}`;
  if (q.data.scope === 'posting') return `공고 · ${postings.find((p) => p.id === q.data.postingId)?.data.title ?? '(삭제된 공고)'}`;
  return '공통';
}

async function renderList(ctx) {
  const [questions, companies, postings] = await Promise.all([api.list('interviewQuestion'), api.list('company'), api.list('posting')]);
  const scopeSel = select([['', '범위: 전체'], ...Object.entries(SCOPE_LABELS)], filter.scope);
  const catSel = select([['', '카테고리: 전체'], ...Object.entries(CATEGORY_LABELS)], filter.category);
  const box = h('div');
  const draw = () => {
    Object.assign(filter, { scope: scopeSel.value, category: catSel.value });
    const rows = questions.filter((q) => (!filter.scope || q.data.scope === filter.scope) && (!filter.category || q.data.category === filter.category))
      .sort((a, b) => b.data.updatedAt.localeCompare(a.data.updatedAt));
    box.replaceChildren(rows.length === 0
      ? emptyState(questions.length ? '조건에 맞는 질문이 없습니다.' : '준비한 면접 질문이 없습니다.', questions.length ? '필터를 바꿔 보세요.' : '"질문 추가"로 자주 나오는 질문부터 적어 보세요.')
      : table(['질문', '범위', '카테고리', '답변', '연습', '자신감'], rows.map((q) => h('tr', { class: 'clickable', onclick: () => ctx.navigate(`#/interview/${q.id}`) },
        h('td', null, h('a', { href: `#/interview/${q.id}` }, q.data.question)),
        h('td', null, scopeLabel(q, companies, postings)),
        h('td', null, badge(CATEGORY_LABELS[q.data.category])),
        h('td', null, q.body.trim() ? `${countChars(q.body)}자` : h('span', { class: 'muted' }, '비어 있음')),
        h('td', { class: 'num' }, `${q.data.practice.count}회`),
        h('td', { class: 'num' }, q.data.confidence ?? '-')))));
  };
  scopeSel.addEventListener('change', draw);
  catSel.addEventListener('change', draw);
  draw();
  return {
    title: '면접', sub: `${questions.length}개 준비됨`,
    actions: [
      button('연습 모드', { action: 'start-practice', onClick: () => ctx.navigate('#/interview/practice') }),
      button('질문 추가', { variant: 'primary', action: 'add-question', onClick: () => ctx.navigate('#/interview/new') }),
    ],
    node: h('div', null, h('div', { class: 'filters' }, scopeSel, catSel), card(null, box)),
  };
}

/** 회사 기업분석 답(대표 답 우선)을 읽기 전용으로 보여 주는 참고 칸. */
function analysisPanel(companyId, companies, answers, valueRefs) {
  const box = h('div');
  const company = companies.find((c) => c.id === companyId);
  if (!company) { box.append(h('p', { class: 'muted' }, '회사를 고르면 그 회사의 기업분석 답이 여기에 보입니다.')); return box; }
  const mine = answers.filter((a) => a.data.companyId === companyId && !a.data.draft);
  const quote = (title, a) => h('div', { class: 'quote' }, h('div', { class: 'quote-meta' }, title), h('div', { class: 'pre' }, a.body || '(내용 없음)'));
  for (const q of ['mission', 'values']) {
    const pinned = company.data.pinnedAnswers?.[q];
    const a = mine.find((x) => x.id === pinned) ?? mine.filter((x) => x.data.question === q).sort((x, y) => y.data.createdAt.localeCompare(x.data.createdAt))[0];
    box.append(a ? quote(`${company.data.name} · ${QUESTION_LABELS[q]}`, a) : h('p', { class: 'muted' }, `${QUESTION_LABELS[q]} — 아직 답이 없습니다.`));
  }
  for (const ref of valueRefs) {
    const p = splitValueRef(ref);
    if (p?.companyId !== companyId) continue;
    const v = company.data.values.find((x) => x.key === p.key);
    const a = v?.answerId ? mine.find((x) => x.id === v.answerId) : null;
    if (a) box.append(quote(`가치 · ${v.label}`, a));
  }
  return box;
}

async function editor(ctx, rec) {
  const [companies, postings, experiences, answers] = await Promise.all([api.list('company'), api.list('posting'), api.list('experience'), api.list('companyAnswer')]);
  const q = rec?.data ?? {
    scope: 'common', companyId: null, postingId: null, category: 'other', question: '', evidenceExperienceIds: [], valueRefs: [], keywords: [], followUps: [],
    practice: { count: 0, lastAt: null }, confidence: null, tags: [],
  };
  const question = tagged(textArea(q.question, { rows: 2, placeholder: '예: 우리 회사에 지원한 이유는 무엇인가요?' }), 'question');
  const scope = select(Object.entries(SCOPE_LABELS), q.scope);
  const category = select(Object.entries(CATEGORY_LABELS), q.category);
  const companySel = select([['', '(회사 고르기)'], ...companies.map((c) => [c.id, c.data.name])], q.companyId ?? '');
  const postingSel = select([['', '(공고 고르기)'], ...postings.map((p) => [p.id, `${p.data.companyName ? `${p.data.companyName} · ` : ''}${p.data.title}`])], q.postingId ?? '');
  const companyField = field('회사', companySel);
  const postingField = field('공고', postingSel);
  const answer = tagged(textArea(rec?.body ?? '', { rows: 12, placeholder: '답변을 적어 보세요. 소리 내어 읽었을 때 1~2분 분량이 좋습니다.' }), 'answer');
  const counter = h('div', { class: 'count-ok' });
  const evidence = multiPicker({ name: 'evidence', options: experiences.map((x) => [x.id, x.data.title]), selected: q.evidenceExperienceIds, emptyLabel: '근거 경험 고르기…' });
  const effectiveCompany = () => (scope.value === 'company' ? companySel.value : scope.value === 'posting' ? (postings.find((p) => p.id === postingSel.value)?.data.companyId ?? '') : '');
  let valuePicker = null;
  const valueHolder = h('div');
  const refBox = h('div');
  const drawValues = () => {
    const keep = valuePicker ? valuePicker.getValues() : q.valueRefs;
    valuePicker = multiPicker({ name: 'values', options: valueOptions(companies, effectiveCompany() || null), selected: keep, emptyLabel: '회사 가치 고르기…' });
    valuePicker.onChange = () => refBox.replaceChildren(analysisPanel(effectiveCompany(), companies, answers, valuePicker.getValues()));
    valueHolder.replaceChildren(valuePicker.node);
    valuePicker.onChange();
  };
  const keywords = chipsInput(q.keywords, { placeholder: '쉼표(,)로 구분' });
  const followUps = linesInput(q.followUps, { rows: 3, placeholder: '예상 꼬리 질문 (한 줄에 하나)' });

  const syncScope = () => {
    companyField.hidden = scope.value !== 'company';
    postingField.hidden = scope.value !== 'posting';
    drawValues();
  };
  scope.addEventListener('change', syncScope);
  companySel.addEventListener('change', drawValues);
  postingSel.addEventListener('change', drawValues);
  const recount = () => {
    counter.textContent = `공백 포함 ${countChars(answer.value)}자 · 공백 제외 ${countChars(answer.value, 'without_spaces')}자`;
  };
  answer.addEventListener('input', recount);
  recount();
  syncScope();

  const status = h('div');
  let baseHash = rec?.contentHash;
  const read = () => {
    const sc = scope.value;
    const posting = postings.find((p) => p.id === postingSel.value);
    return {
      question: question.value.trim(), scope: sc, category: category.value,
      companyId: sc === 'company' ? (companySel.value || null) : sc === 'posting' ? (posting?.data.companyId ?? null) : null,
      postingId: sc === 'posting' ? (postingSel.value || null) : null,
      evidenceExperienceIds: evidence.getValues(), valueRefs: valuePicker.getValues(),
      keywords: keywords.getValues().map((k) => k.toLowerCase()), followUps: followUps.getValues(),
    };
  };
  const save = async () => {
    status.replaceChildren();
    try {
      if (!rec) {
        const created = await api.create('interviewQuestion', read(), answer.value);
        ctx.toast('질문을 저장했습니다.');
        ctx.navigate(`#/interview/${created.id}`);
      } else {
        const r = await api.update(rec.id, read(), { baseHash, body: answer.value });
        baseHash = r.contentHash;
        ctx.toast('저장했습니다.');
        ctx.refresh();
      }
    } catch (err) {
      status.replaceChildren(errorBox(err.message, err.errors), err.code === 'CONFLICT' ? button('다시 불러오기', { onClick: () => ctx.refresh() }) : null);
    }
  };
  const trash = async () => {
    if (!(await confirmDialog('이 질문을 휴지통으로 옮길까요?', { okLabel: '휴지통으로', danger: true }))) return;
    try { await api.trash(rec.id); ctx.toast('휴지통으로 옮겼습니다.'); ctx.navigate('#/interview'); } catch (err) { ctx.toast(err.message, 'error'); }
  };

  return {
    title: rec ? '면접 질문' : '새 면접 질문', sub: rec ? `연습 ${q.practice.count}회${q.practice.lastAt ? ` · 마지막 ${formatDate(q.practice.lastAt)}` : ''}${q.confidence ? ` · 자신감 ${q.confidence}/5` : ''}` : '질문과 답변, 근거로 쓸 경험을 함께 정리합니다.',
    node: h('div', { class: 'stack' },
      h('p', null, h('a', { href: '#/interview' }, '← 질문 목록')),
      card('질문', field('질문', question),
        h('div', { class: 'grid3' }, field('범위', scope), field('카테고리', category), h('div', null, companyField, postingField))),
      card('답변', answer, counter),
      card('근거',
        field('근거 경험', evidence.node, experiences.length ? null : '경험 화면에서 먼저 경험을 정리하면 여기서 고를 수 있습니다.'),
        field('회사 가치', valueHolder),
        h('div', { class: 'section-title' }, '참고: 이 회사의 기업분석'),
        refBox),
      card('키워드·꼬리 질문', field('키워드', keywords), field('꼬리 질문', followUps)),
      status,
      h('div', { class: 'row end sticky-bar' },
        button('목록', { onClick: () => ctx.navigate('#/interview') }),
        rec ? button('휴지통으로', { variant: 'danger', onClick: trash }) : null,
        button('저장', { variant: 'primary', action: 'save-question', onClick: save }))),
  };
}

// ---------------------------------------------------------------- 연습 모드

function shuffle(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const fmtTime = (sec) => `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;

async function practice(ctx) {
  const [questions, companies, postings] = await Promise.all([api.list('interviewQuestion'), api.list('company'), api.list('posting')]);
  const scopeSel = select([['', '범위: 전체'], ...Object.entries(SCOPE_LABELS)], filter.scope);
  const catSel = select([['', '카테고리: 전체'], ...Object.entries(CATEGORY_LABELS)], filter.category);
  const hideAnswer = h('input', { type: 'checkbox', checked: true });
  const stage = h('div');
  let deck = [];
  let idx = 0;
  let confidence = null;
  let revealed = false;
  let seconds = 0;
  let timerId = null;

  const stopTimer = () => { if (timerId) { clearInterval(timerId); timerId = null; } };
  const buildDeck = () => {
    Object.assign(filter, { scope: scopeSel.value, category: catSel.value });
    deck = shuffle(questions.filter((x) => (!filter.scope || x.data.scope === filter.scope) && (!filter.category || x.data.category === filter.category)));
    idx = 0;
    showCard();
  };
  const next = () => { idx += 1; if (idx >= deck.length) { deck = shuffle(deck); idx = 0; } showCard(); };

  function showCard() {
    stopTimer();
    seconds = 0;
    confidence = null;
    revealed = false;
    if (deck.length === 0) {
      stage.replaceChildren(card(null, emptyState('연습할 질문이 없습니다.', '면접 화면에서 질문을 추가하거나 필터를 바꿔 보세요.')));
      return;
    }
    const cur = deck[idx];
    const timerEl = h('div', { class: 'timer', dataset: { role: 'timer' } }, fmtTime(0));
    const toggleBtn = button('시작', { onClick: () => {
      if (timerId) { stopTimer(); toggleBtn.textContent = '이어서'; return; }
      toggleBtn.textContent = '멈춤';
      timerId = setInterval(() => {
        if (!timerEl.isConnected) { stopTimer(); return; }
        seconds += 1;
        timerEl.textContent = fmtTime(seconds);
      }, 1000);
    } });
    const resetBtn = button('초기화', { onClick: () => { stopTimer(); seconds = 0; timerEl.textContent = fmtTime(0); toggleBtn.textContent = '시작'; } });
    const answerBox = h('div');
    const drawAnswer = () => {
      const text = cur.body.trim();
      if (hideAnswer.checked && !revealed) {
        answerBox.replaceChildren(h('div', { class: 'answer-hidden' }, '답이 가려져 있습니다. 먼저 소리 내어 답해 보세요.', h('div', { class: 'row', style: { justifyContent: 'center' } }, button('답 보기', { action: 'reveal-answer', onClick: () => { revealed = true; drawAnswer(); } }))));
      } else {
        answerBox.replaceChildren(text ? h('div', { class: 'pre viewer' }, text) : h('p', { class: 'muted' }, '아직 적어 둔 답이 없습니다.'));
      }
    };
    hideAnswer.onchange = () => { revealed = false; drawAnswer(); };
    drawAnswer();
    const confRow = h('div', { class: 'conf-row' }, [1, 2, 3, 4, 5].map((n) => h('button', {
      class: 'btn conf-btn', type: 'button', dataset: { conf: n },
      onclick: (ev) => { confidence = n; confRow.querySelectorAll('.conf-btn').forEach((b) => b.classList.toggle('active', b === ev.currentTarget)); },
    }, String(n))));
    const save = async () => {
      stopTimer();
      try {
        const latest = await api.get(cur.id);
        const patch = { practice: { count: latest.data.practice.count + 1, lastAt: new Date().toISOString() } };
        if (confidence !== null) patch.confidence = confidence;
        const r = await api.update(cur.id, patch, { baseHash: latest.contentHash });
        deck[idx] = r;
        const qi = questions.findIndex((x) => x.id === cur.id);
        if (qi >= 0) questions[qi] = r;
        ctx.toast(`연습 기록을 저장했습니다. (${r.data.practice.count}회)`);
        next();
      } catch (err) { ctx.toast(err.message, 'error'); }
    };
    stage.replaceChildren(card(`질문 ${idx + 1} / ${deck.length}`,
      h('div', { class: 'kv' }, badge(scopeLabel(cur, companies, postings)), badge(CATEGORY_LABELS[cur.data.category], 'accent'),
        h('span', { class: 'muted' }, `연습 ${cur.data.practice.count}회${cur.data.confidence ? ` · 자신감 ${cur.data.confidence}/5` : ''}`)),
      h('div', { class: 'practice-q', dataset: { role: 'practice-question' } }, cur.data.question),
      h('div', { class: 'row wrap' }, timerEl, toggleBtn, resetBtn),
      h('div', { class: 'section-title' }, '내 답'), answerBox,
      cur.data.followUps.length ? h('div', null, h('div', { class: 'section-title' }, '꼬리 질문'), h('ul', { class: 'list-plain' }, cur.data.followUps.map((f) => h('li', null, f)))) : null,
      h('div', { class: 'section-title' }, '이번 연습의 자신감 (1 낮음 ~ 5 높음)'), confRow,
      h('div', { class: 'row end' }, button('저장 없이 다음', { action: 'practice-skip', onClick: next }), button('연습 기록 저장하고 다음', { variant: 'primary', action: 'practice-save', onClick: save }))));
  }

  scopeSel.addEventListener('change', buildDeck);
  catSel.addEventListener('change', buildDeck);
  buildDeck();
  return {
    title: '면접 연습', sub: '질문이 무작위로 나옵니다. 답을 가린 채 먼저 말해 보세요.',
    actions: button('질문 목록', { onClick: () => ctx.navigate('#/interview') }),
    node: h('div', { dataset: { noAutoRefresh: '1' } },
      h('div', { class: 'filters' }, scopeSel, catSel, h('label', { class: 'kv' }, hideAnswer, h('span', null, '답 가리기')), button('다시 섞기', { onClick: buildDeck })),
      stage),
  };
}
