// 경험: STAR 카드 목록과 편집기. 연결(회사 가치·직무 키워드·공고)은 경험 쪽에 저장하고, "쓰이는 곳"은 질문·자소서 문항에서 거꾸로 찾는다.
import { h } from '../ui/dom.js';
import {
  card, emptyState, button, chips, field, textInput, textArea, select, chipsInput, errorBox, confirmDialog,
} from '../ui/components.js';
import { multiPicker } from '../ui/pickers.js';
import { api } from '../api.js';
import { isId } from '../ui/ids.js';
import { SCOPE_LABELS } from '../ui/format.js';
import { valueOptions, resolveValueRefs, experienceUsage, companiesOfExperience, filterExperiences } from '../ui/links.js';

const filters = { skill: '', tag: '', companyId: '' };

const tagged = (el, name) => { el.dataset.field = name; return el; };

export async function render(ctx) {
  const seg = ctx.segments[0];
  if (seg === 'new') return editor(ctx, null);
  if (isId(seg, 'exp')) return editor(ctx, await api.get(seg));
  return renderList(ctx);
}

const periodText = (p) => (p?.start ? `${p.start} ~ ${p.end ?? '진행 중'}` : '기간 미입력');

async function renderList(ctx) {
  const [experiences, companies, postings, questions, coverItems] = await Promise.all([
    api.list('experience'), api.list('company'), api.list('posting'), api.list('interviewQuestion'), api.documentCoverItems(),
  ]);
  const skills = [...new Set(experiences.flatMap((e) => e.data.skills))].sort((a, b) => a.localeCompare(b, 'ko'));
  const tags = [...new Set(experiences.flatMap((e) => e.data.tags))].sort((a, b) => a.localeCompare(b, 'ko'));
  const skillSel = select([['', '기술: 전체'], ...skills.map((s) => [s, s])], filters.skill);
  const tagSel = select([['', '태그: 전체'], ...tags.map((s) => [s, s])], filters.tag);
  const compSel = select([['', '연결 회사: 전체'], ...companies.map((c) => [c.id, c.data.name])], filters.companyId);
  const box = h('div');
  const draw = () => {
    Object.assign(filters, { skill: skillSel.value, tag: tagSel.value, companyId: compSel.value });
    const rows = filterExperiences(experiences, filters, { companies, postings })
      .sort((a, b) => (b.data.period.start || '').localeCompare(a.data.period.start || '') || b.data.updatedAt.localeCompare(a.data.updatedAt));
    box.replaceChildren(rows.length === 0
      ? emptyState(experiences.length ? '조건에 맞는 경험이 없습니다.' : '정리한 경험이 없습니다.', experiences.length ? '필터를 바꿔 보세요.' : '"경험 추가"로 프로젝트·활동을 STAR 형식으로 정리해 보세요.')
      : h('div', { class: 'cards' }, rows.map((e) => {
        const use = experienceUsage(e.id, { questions, coverItems });
        const comps = companiesOfExperience(e, { companies, postings });
        return h('article', { class: 'exp-card', dataset: { expId: e.id }, onclick: () => ctx.navigate(`#/experiences/${e.id}`) },
          h('h3', null, h('a', { href: `#/experiences/${e.id}`, onclick: (ev) => ev.stopPropagation() }, e.data.title)),
          h('div', { class: 'meta' }, [e.data.org, periodText(e.data.period)].filter(Boolean).join(' · ')),
          h('p', { class: 'excerpt' }, e.data.star.result || e.data.star.action || e.data.star.situation || ''),
          chips(e.data.skills),
          h('div', { class: 'meta' }, `쓰인 곳: 질문 ${use.questions.length} · 자소서 문항 ${use.items.length}${comps.length ? ` · 연결 회사 ${comps.map((c) => c.data.name).join(', ')}` : ''}`));
      })));
  };
  for (const s of [skillSel, tagSel, compSel]) s.addEventListener('change', draw);
  draw();
  return {
    title: '경험', sub: `${experiences.length}개 정리됨`,
    actions: button('경험 추가', { variant: 'primary', action: 'add-experience', onClick: () => ctx.navigate('#/experiences/new') }),
    node: h('div', null, h('div', { class: 'filters' }, skillSel, tagSel, compSel), box),
  };
}

async function editor(ctx, rec) {
  const [companies, postings, questions, coverItems] = await Promise.all([
    api.list('company'), api.list('posting'), api.list('interviewQuestion'), api.documentCoverItems(),
  ]);
  const e = rec?.data ?? {
    title: '', org: '', period: { start: '', end: null }, myRole: '', teamSize: null, skills: [], tags: [],
    star: { situation: '', task: '', action: '', result: '' }, metrics: [], links: { valueRefs: [], keywords: [], postingIds: [] },
  };
  const title = tagged(textInput(e.title, { maxlength: 200, placeholder: '예: 쇼핑몰 주문 API 성능 개선' }), 'title');
  const org = textInput(e.org, { placeholder: '소속 (회사·동아리·학교)' });
  const start = tagged(textInput(e.period.start, { placeholder: '2024-03', maxlength: 7 }), 'start');
  const end = textInput(e.period.end ?? '', { placeholder: '비우면 진행 중', maxlength: 7 });
  const myRole = textInput(e.myRole, { placeholder: '내 역할 (예: 백엔드 개발)' });
  const teamSize = textInput(e.teamSize ?? '', { type: 'number' });
  const skills = chipsInput(e.skills, { placeholder: '쉼표(,)로 구분 (예: Java, Spring, MySQL)' });
  const tagsIn = chipsInput(e.tags, { placeholder: '쉼표(,)로 구분' });
  const star = {
    situation: tagged(textArea(e.star.situation, { rows: 5, placeholder: '어떤 상황이었나요?' }), 'situation'),
    task: textArea(e.star.task, { rows: 5, placeholder: '내가 맡은 과제·목표는?' }),
    action: tagged(textArea(e.star.action, { rows: 5, placeholder: '내가 구체적으로 한 일은?' }), 'action'),
    result: textArea(e.star.result, { rows: 5, placeholder: '결과와 배운 점은? (수치가 있으면 아래에도 적어 두세요)' }),
  };
  const memo = textArea(rec?.body ?? '', { rows: 4, placeholder: '메모' });

  // 수치 성과 행
  const metrics = e.metrics.map((m) => ({ label: m.label ?? '', value: String(m.value ?? ''), unit: m.unit ?? '', note: m.note ?? '' }));
  const metricBox = h('div');
  const drawMetrics = () => {
    metricBox.replaceChildren(...metrics.map((m, i) => {
      const bind = (el, k) => { el.addEventListener('input', () => { m[k] = el.value; }); return el; };
      return h('div', { class: 'metric-row' },
        bind(textInput(m.label, { placeholder: '지표 (예: 응답 시간)' }), 'label'), bind(textInput(m.value, { placeholder: '값 (예: 320 → 90)' }), 'value'),
        bind(textInput(m.unit, { placeholder: '단위 (ms)' }), 'unit'), bind(textInput(m.note, { placeholder: '비고' }), 'note'),
        button('삭제', { onClick: () => { metrics.splice(i, 1); drawMetrics(); } }));
    }));
  };
  drawMetrics();

  // 연결
  const valuePicker = multiPicker({ name: 'values', options: valueOptions(companies), selected: e.links.valueRefs, emptyLabel: '회사 가치 고르기…' });
  const postingPicker = multiPicker({ name: 'postings', options: postings.map((p) => [p.id, `${p.data.companyName ? `${p.data.companyName} · ` : ''}${p.data.title}`]), selected: e.links.postingIds, emptyLabel: '공고 고르기…' });
  const keywords = chipsInput(e.links.keywords, { placeholder: '직무 키워드 (예: spring, 성능 최적화)' });

  const status = h('div');
  let baseHash = rec?.contentHash;
  const read = () => {
    const ts = teamSize.value.trim();
    return {
      title: title.value.trim(), org: org.value.trim(), myRole: myRole.value.trim(),
      period: { start: start.value.trim(), end: end.value.trim() || null },
      teamSize: ts === '' ? null : Number(ts), skills: skills.getValues(), tags: tagsIn.getValues(),
      star: Object.fromEntries(Object.entries(star).map(([k, el]) => [k, el.value])),
      metrics: metrics.filter((m) => m.label.trim()).map((m) => ({ label: m.label.trim(), value: m.value.trim(), unit: m.unit.trim(), note: m.note.trim() })),
      links: { valueRefs: valuePicker.getValues(), keywords: keywords.getValues().map((k) => k.toLowerCase()), postingIds: postingPicker.getValues() },
    };
  };
  const save = async () => {
    status.replaceChildren();
    try {
      if (!rec) {
        const created = await api.create('experience', read(), memo.value);
        ctx.toast('경험을 저장했습니다.');
        ctx.navigate(`#/experiences/${created.id}`);
      } else {
        const r = await api.update(rec.id, read(), { baseHash, body: memo.value });
        baseHash = r.contentHash;
        ctx.toast('저장했습니다.');
        ctx.refresh();
      }
    } catch (err) {
      status.replaceChildren(errorBox(err.message, err.errors), err.code === 'CONFLICT' ? button('다시 불러오기', { onClick: () => ctx.refresh() }) : null);
    }
  };
  const trash = async () => {
    if (!(await confirmDialog('이 경험을 휴지통으로 옮길까요? (이 경험을 근거로 고른 질문·문항의 연결은 "찾을 수 없음"으로 표시됩니다)', { okLabel: '휴지통으로', danger: true }))) return;
    try { await api.trash(rec.id); ctx.toast('휴지통으로 옮겼습니다.'); ctx.navigate('#/experiences'); } catch (err) { ctx.toast(err.message, 'error'); }
  };

  const form = h('div', { class: 'stack' },
    card('기본 정보',
      field('제목', title),
      h('div', { class: 'grid2' }, field('소속', org), field('내 역할', myRole)),
      h('div', { class: 'grid3' }, field('시작 (YYYY-MM)', start), field('끝 (YYYY-MM)', end), field('팀 규모(명)', teamSize)),
      h('div', { class: 'grid2' }, field('기술', skills), field('태그', tagsIn))),
    card('STAR',
      h('div', { class: 'star-grid' },
        field('S · 상황', star.situation), field('T · 과제', star.task), field('A · 행동', star.action), field('R · 결과', star.result))),
    card('수치 성과', metricBox, h('div', { class: 'row' }, button('성과 행 추가', { onClick: () => { metrics.push({ label: '', value: '', unit: '', note: '' }); drawMetrics(); } }))),
    card('연결',
      h('p', { class: 'muted' }, '이 경험을 어디에 쓸 수 있는지 연결해 두면 기업·면접·자소서 화면에서 거꾸로 찾아볼 수 있습니다.'),
      field('회사 가치', valuePicker.node, valueOptions(companies).length ? null : '기업 화면의 "가치" 탭에서 가치를 먼저 등록하세요.'),
      field('직무 키워드', keywords),
      field('공고', postingPicker.node)),
    card('메모', memo),
    status,
    h('div', { class: 'row end sticky-bar' },
      button('목록', { onClick: () => ctx.navigate('#/experiences') }),
      rec ? button('휴지통으로', { variant: 'danger', onClick: trash }) : null,
      button('저장', { variant: 'primary', action: 'save-experience', onClick: save })));

  if (rec) {
    const use = experienceUsage(rec.id, { questions, coverItems });
    const resolved = resolveValueRefs(e.links.valueRefs, companies);
    form.append(card('쓰이는 곳',
      h('div', { class: 'section-title' }, `면접 질문 (${use.questions.length})`),
      use.questions.length
        ? h('ul', { class: 'list-plain' }, use.questions.map((q) => h('li', null, h('a', { href: `#/interview/${q.id}` }, q.data.question), ` · ${SCOPE_LABELS[q.data.scope]}`)))
        : h('p', { class: 'muted' }, '이 경험을 근거로 고른 면접 질문이 없습니다.'),
      h('div', { class: 'section-title' }, `자소서 문항 (${use.items.length})`),
      use.items.length
        ? h('ul', { class: 'list-plain' }, use.items.map((it) => h('li', null, h('a', { href: `#/documents/${it.docId}/${it.number}` }, `${it.docTitle} · ${it.no}번`), ` ${it.question.slice(0, 50)}`)))
        : h('p', { class: 'muted' }, '이 경험을 근거로 고른 자소서 문항이 없습니다. (각 서류의 최신 버전 기준)'),
      resolved.some((r) => r.missing) ? h('p', { class: 'muted' }, '삭제된 회사 가치가 연결되어 있습니다. 위 "연결"에서 빼세요.') : null));
  }
  return {
    title: rec ? e.title || '(제목 없음)' : '새 경험', sub: rec ? [e.org, periodText(e.period)].filter(Boolean).join(' · ') : 'STAR 형식으로 정리하면 면접·자소서에 바로 씁니다.',
    node: h('div', null, h('p', null, h('a', { href: '#/experiences' }, '← 경험 목록')), form),
  };
}
