// 공고 상세: 본문(텍스트), 메타 편집, 업무/자격/우대 줄, 키워드. 원문 HTML 은 렌더하지 않는다.
import { h } from '../ui/dom.js';
import { card, button, badge, chips, infoRow, errorBox, confirmDialog, emptyState } from '../ui/components.js';
import { api } from '../api.js';
import { LEVEL_LABELS, RELATION_LABELS, deadlineText, isClosed, formatDateTime, STAGE_LABELS, DOC_KIND_LABELS, SCOPE_LABELS } from '../ui/format.js';
import { postingForm, resolveRefs } from './postings.js';
import { experiencesOfPosting } from '../ui/links.js';

function lines(title, arr) {
  return card(title, arr.length
    ? h('ul', { class: 'list-plain' }, arr.map((x) => h('li', null, x)))
    : h('p', { class: 'muted' }, '정리된 내용이 없습니다. 편집에서 추가하세요.'));
}

export async function render(ctx) {
  const id = ctx.segments[0];
  const [rec, roles, companies, applications, docTree, questions, allDrafts, experiences] = await Promise.all([
    api.get(id), api.list('role'), api.list('company'), api.list('application'), api.documentTree(), api.list('interviewQuestion'), api.listDrafts(), api.list('experience'),
  ]);
  const notionUrl = (await api.notionLinks().catch(() => ({})))[id] ?? null; // 노션과 연결된 공고면 그 페이지 주소(https 노션 주소만 옴)
  const linkedExperiences = experiencesOfPosting(id, experiences);
  const analyses = allDrafts.filter((d) => d.kind === 'postingAnalysis' && d.data.postingId === id);
  const p = rec.data;
  const role = roles.find((r) => r.id === p.roleId);
  const company = companies.find((c) => c.id === p.companyId);
  const root = h('div', { class: 'stack' });
  let current = rec;
  const application = applications.find((a) => a.data.postingId === id);
  const copies = docTree.filter((d) => d.data.postingId === id);
  // 이 공고의 질문 + 같은 회사의 회사 질문
  const relatedQuestions = questions.filter((q) => q.data.postingId === id || (q.data.scope === 'company' && p.companyId && q.data.companyId === p.companyId));
  const createApplication = async () => {
    try {
      await api.createApplication(id);
      ctx.toast('지원 현황을 만들었습니다.');
      ctx.navigate('#/documents/applications');
    } catch (e) { ctx.toast(e.message, 'error'); }
  };

  // AI 분석 초안 "반영": 공고의 업무·자격·우대·키워드 목록에 합집합으로 합친다.
  const analysisCard = (d) => {
    const row = (title, mineArr, theirs) => (theirs.length ? h('div', null, h('div', { class: 'section-title' }, title),
      h('ul', { class: 'list-plain' }, theirs.map((x) => h('li', null, x, mineArr.includes(x) ? h('span', { class: 'muted' }, ' (이미 있음)') : badge('새로 추가', 'accent'))))) : null);
    return card(`AI 분석 초안 (${d.data.aiAgent ?? 'AI'})`,
      d.body ? h('p', { class: 'pre-wrap' }, d.body) : null,
      row('주요 업무', p.duties, d.data.duties), row('자격 요건', p.requirements, d.data.requirements),
      row('우대 사항', p.preferred, d.data.preferred), row('키워드', p.keywords, d.data.keywords),
      h('div', { class: 'row' },
        button('AI 분석 초안 반영', { variant: 'primary', action: 'adopt-analysis', onClick: async () => {
          try { await api.adoptDraft(d.id); ctx.toast('공고에 반영했습니다.'); ctx.refresh(); } catch (e) { ctx.toast(e.message, 'error'); }
        } }),
        button('버리기', { onClick: async () => {
          if (!(await confirmDialog('이 분석 초안을 버릴까요?', { okLabel: '버리기', danger: true }))) return;
          try { await api.dismissDraft(d.id); ctx.refresh(); } catch (e) { ctx.toast(e.message, 'error'); }
        } })));
  };

  const trash = async () => {
    if (!(await confirmDialog('이 공고를 휴지통으로 옮길까요? (휴지통 폴더에서 되살릴 수 있습니다)', { okLabel: '휴지통으로', danger: true }))) return;
    try {
      await api.trash(id);
      ctx.toast('휴지통으로 옮겼습니다.');
      ctx.navigate('#/postings');
    } catch (e) { ctx.toast(e.message, 'error'); }
  };

  const showView = () => {
    root.replaceChildren(
      h('p', null, h('a', { href: '#/postings' }, '← 공고 목록')),
      card('요약',
        h('dl', { class: 'info' },
          infoRow('회사', company ? h('a', { href: `#/companies/${company.id}` }, company.data.name) : (p.companyName || '-')),
          infoRow('직무', role ? role.data.name : '-'),
          infoRow('연차', `${LEVEL_LABELS[p.level] ?? '-'}${p.levelText ? ` (${p.levelText})` : ''}`),
          infoRow('연도', String(p.year ?? '-')),
          infoRow('구분', badge(RELATION_LABELS[p.relation] ?? '-')),
          infoRow('마감', isClosed(p) ? `${deadlineText(p)} · 마감됨` : deadlineText(p)),
          infoRow('저장 방식', { url: 'URL로 불러옴', paste: '붙여넣기', inbox: '추천함' }[p.captureMethod] ?? '-'),
          infoRow('저장 시각', formatDateTime(p.fetchedAt))),
        p.keywords.length ? h('div', { class: 'section-title' }, '키워드') : null,
        p.keywords.length ? chips(p.keywords) : null,
        h('div', { class: 'row' },
          button('편집', { onClick: () => showEdit() }),
          p.url ? button('원문 열기', { onClick: () => api.openExternal(p.url).catch((e) => ctx.toast(e.message, 'error')) }) : null,
          notionUrl ? button('노션에서 열기', { action: 'open-notion', onClick: () => api.openExternal(notionUrl).catch((e) => ctx.toast(e.message, 'error')) }) : null)),
      h('div', { class: 'grid2' }, lines('주요 업무', p.duties), lines('자격 요건', p.requirements)),
      lines('우대 사항', p.preferred),
      ...analyses.map(analysisCard),
      card('공고 본문', current.body ? h('div', { class: 'pre', id: 'posting-body' }, current.body) : emptyState('본문이 비어 있습니다.')),
      card('지원 현황',
        application
          ? h('p', null, `현재 단계: ${STAGE_LABELS[application.data.stage]} · `, h('a', { href: '#/documents/applications' }, '지원 현황 보기'))
          : h('p', { class: 'muted' }, '아직 이 공고에 지원 현황이 없습니다.'),
        application ? null : button('지원 현황 만들기', { variant: 'primary', action: 'create-application', onClick: createApplication })),
      card('연결된 서류·질문',
        h('div', { class: 'section-title' }, `이 공고용 서류 (${copies.length})`),
        copies.length
          ? h('ul', { class: 'list-plain' }, copies.map((d) => h('li', null, h('a', { href: `#/documents/${d.id}` }, d.data.title), ` · ${DOC_KIND_LABELS[d.data.kind]} · ${d.versions.length}개 버전`)))
          : h('p', { class: 'muted' }, '공고용 사본이 없습니다. 서류 화면에서 "공고용 사본 만들기"를 쓰세요.'),
        h('div', { class: 'section-title' }, `이 공고에 연결한 경험 (${linkedExperiences.length})`),
        linkedExperiences.length
          ? h('ul', { class: 'list-plain', dataset: { role: 'linked-experiences' } }, linkedExperiences.map((x) => h('li', null, h('a', { href: `#/experiences/${x.id}` }, x.data.title || '(제목 없음)'), x.data.org ? ` · ${x.data.org}` : '')))
          : h('p', { class: 'muted' }, '이 공고에 연결한 경험이 없습니다. 경험 화면에서 공고를 연결하세요.'),
        h('div', { class: 'section-title' }, `관련 면접 질문 (${relatedQuestions.length})`),
        relatedQuestions.length
          ? h('ul', { class: 'list-plain' }, relatedQuestions.map((q) => h('li', null, h('a', { href: `#/interview/${q.id}` }, q.data.question), ` · ${SCOPE_LABELS[q.data.scope]}`)))
          : h('p', { class: 'muted' }, '이 공고나 이 회사에 연결한 질문이 없습니다.')));
  };

  const showEdit = () => {
    const form = postingForm({ initial: { ...p, text: current.body }, roles, companies, isNew: false });
    const status = h('div');
    const save = async () => {
      status.replaceChildren();
      try {
        const val = form.read();
        if (!val.fields.title) throw new Error('공고 제목을 입력하세요.');
        const refs = await resolveRefs(val, { roles, companies });
        await api.update(id, { ...val.fields, ...refs }, { baseHash: current.contentHash, body: val.body });
        ctx.toast('저장했습니다.');
        ctx.refresh();
      } catch (e) {
        if (e.code === 'CONFLICT') {
          status.replaceChildren(errorBox(e.message), h('div', { class: 'row' },
            button('다시 불러오기', { onClick: () => ctx.refresh() }),
            button('사본으로 저장', { onClick: async () => {
              try {
                const val = form.read();
                const refs = await resolveRefs(val, { roles, companies });
                const copy = await api.savePosting({ token: null, fields: { ...val.fields, ...refs, url: p.url }, body: val.body, allowDuplicate: true });
                ctx.toast('사본으로 저장했습니다.');
                ctx.navigate(`#/postings/${copy.id}`);
              } catch (e2) { status.replaceChildren(errorBox(e2.message)); }
            } })));
        } else status.replaceChildren(errorBox(e.message, e.errors));
      }
    };
    root.replaceChildren(
      h('p', null, h('a', { href: '#/postings' }, '← 공고 목록')),
      h('div', { dataset: { noAutoRefresh: '1' } },
        card('공고 편집', form.node, status, h('div', { class: 'row end' }, button('취소', { onClick: () => showView() }), button('저장', { variant: 'primary', onClick: save })))));
  };

  showView();
  return {
    title: p.title || '(제목 없음)',
    sub: [company?.data.name ?? p.companyName, LEVEL_LABELS[p.level]].filter(Boolean).join(' · '),
    actions: button('휴지통으로', { variant: 'danger', onClick: trash }),
    node: root,
  };
}
