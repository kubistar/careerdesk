// 설정 화면의 "노션 연동" 카드. 토큰은 쓰기·지우기만 하고 화면으로 돌아오지 않는다. 노션에서 온 글은 모두 텍스트로만 그린다.
import { h } from '../ui/dom.js';
import { card, button, field, textInput, select, errorBox, badge, table, confirmDialog } from '../ui/components.js';
import { api } from '../api.js';
import { formatDateTime } from '../ui/format.js';

const FIELD_ORDER = [
  ['title', '공고명'], ['company', '회사'], ['url', '공고 링크'], ['deadline', '마감일'],
  ['applied', '지원일'], ['interview', '면접일'], ['memo', '메모'], ['status', '지원 상태'],
];
const SCOPE_OPTIONS = [['all', '전부'], ['exclude_closed', '마감·포기 빼고 (기본)'], ['active', '진행 중만 (관심·지원예정·서류제출·코테/과제·면접)']];
const COUNT_LABELS = [
  ['createInApp', '앱에 새로 만들 것'], ['createInNotion', '노션에 새로 만들 것'], ['updateApp', '앱에서 고칠 것'],
  ['updateNotion', '노션에서 고칠 것'], ['conflicts', '충돌'], ['unlink', '연결 끊길 것'],
];

function lastSyncText(last) {
  if (!last) return '아직 동기화한 적이 없습니다.';
  const c = last.counts ?? {};
  const parts = [];
  if (c.createdInApp) parts.push(`앱에 ${c.createdInApp}개 만듦`);
  if (c.createdInNotion) parts.push(`노션에 ${c.createdInNotion}개 만듦`);
  if (c.updatedApp) parts.push(`앱 ${c.updatedApp}개 고침`);
  if (c.updatedNotion) parts.push(`노션 ${c.updatedNotion}개 고침`);
  if (c.unlinked) parts.push(`연결 ${c.unlinked}개 끊음`);
  if (c.conflictsLeft) parts.push(`충돌 ${c.conflictsLeft}개 그대로 둠`);
  if (c.failed) parts.push(`실패 ${c.failed}개`);
  const tail = last.message ? ` (${last.message})` : '';
  return `${formatDateTime(last.at)} · ${last.ok ? '성공' : '일부 실패'}${last.auto ? ' (자동)' : ''}${parts.length ? ` · ${parts.join(', ')}` : ' · 바뀐 것 없음'}${tail}`;
}

export async function notionCard(ctx) {
  const root = card('노션 연동');
  const body = h('div', { class: 'stack', dataset: { role: 'notion-card' } });
  root.append(body);
  const previewBox = h('div', { class: 'stack-tight', dataset: { role: 'notion-preview' } });
  let previewed = false;
  let resolutions = {};
  // 진행률(숫자만 옴): 읽는 중이면 읽은 행 수, 동기화 중이면 처리한 항목 / 전체.
  const progressEl = h('p', { class: 'muted', dataset: { role: 'notion-progress' } });
  const offProgress = api.onNotionProgress((p) => {
    if (!root.isConnected) { offProgress(); return; }
    if (!p || typeof p !== 'object') return;
    if (p.phase === 'read') progressEl.textContent = `노션에서 ${Number(p.done) || 0}행 읽는 중…`;
    else if (p.phase === 'sync' && p.total) progressEl.textContent = p.done >= p.total ? `처리 ${p.total}/${p.total} 완료` : `처리 중 ${Number(p.done) || 0}/${Number(p.total)}`;
    else progressEl.textContent = '';
  });

  const render = async () => {
    let st;
    try { st = await api.notionStatus(); } catch (e) { body.replaceChildren(errorBox(e.message)); return; }
    const s = st.settings;

    // ---- 연결 방법
    const guide = h('ol', { class: 'list-plain', dataset: { role: 'notion-guide' } },
      h('li', null, '노션 notion.so/profile/integrations 에서 "내부 통합"을 만듭니다.'),
      h('li', null, '만든 통합의 "내부 통합 시크릿"을 복사해 아래에 붙여 넣고 저장합니다.'),
      h('li', null, '노션 공고 DB(또는 공고 DB 가 들어 있는 대시보드 페이지)의 오른쪽 위 ··· 메뉴 → 연결에서 그 통합을 추가합니다.'));

    // ---- 시크릿
    const tokenInput = h('input', { class: 'input', type: 'password', autocomplete: 'off', spellcheck: 'false', placeholder: st.tokenSaved ? '저장됨 (바꾸려면 새 시크릿을 붙여 넣으세요)' : 'ntn_… 또는 secret_…', dataset: { role: 'notion-token' } });
    const tokenStatus = h('div');
    const tokenRow = h('div', { class: 'stack-tight' },
      st.tokenAvailable ? null : h('div', { class: 'warn-box' }, h('p', null, st.tokenReason ?? '안전한 저장소를 쓸 수 없어 시크릿을 저장할 수 없습니다.')),
      field('내부 통합 시크릿', tokenInput, '이 컴퓨터에서 암호화해 저장하며, 설정 파일·라이브러리 폴더에는 남지 않습니다. 화면으로 다시 보여 주지 않습니다.'),
      tokenStatus,
      h('div', { class: 'row' },
        button('시크릿 저장', { variant: 'primary', action: 'notion-save-token', onClick: async () => {
          tokenStatus.replaceChildren();
          try {
            await api.notionSetToken(tokenInput.value);
            tokenInput.value = '';
            ctx.toast('시크릿을 저장했습니다.');
            await render();
          } catch (e) { tokenInput.value = ''; tokenStatus.replaceChildren(errorBox(e.message)); }
        } }),
        st.tokenSaved ? badge('저장됨', 'accent') : badge('없음')));

    // ---- DB 연결
    const urlInput = textInput(s.databaseUrl, { placeholder: 'https://www.notion.so/… 또는 https://app.notion.com/p/…' });
    urlInput.dataset.role = 'notion-url';
    const connectOut = h('div', { class: 'stack-tight', dataset: { role: 'notion-connect-result' } });
    const showMapping = (report) => table(['항목', '노션 속성', '종류', '확인'], report.map((r) => h('tr', { dataset: { mappingField: r.field } },
      h('td', null, r.label), h('td', null, r.name || '(비워 둠)'), h('td', { class: 'muted' }, r.type ?? '-'),
      h('td', null, r.ok ? badge('맞음', 'accent') : badge('확인 필요'), r.note ? h('div', { class: 'muted' }, r.note) : null))));
    const connectRow = h('div', { class: 'stack-tight' },
      field('노션 공고 DB 주소', urlInput, '공고 DB 주소나, 공고 DB 가 들어 있는 페이지 주소를 그대로 붙여 넣으세요.'),
      connectOut,
      h('div', { class: 'row' }, button('연결 확인', { action: 'notion-connect', onClick: async () => {
        connectOut.replaceChildren();
        try {
          const r = await api.notionConnect(urlInput.value);
          connectOut.replaceChildren(
            h('p', null, `DB: ${r.databaseTitle || '(이름 없음)'} · 행 ${r.rowCount}개`),
            showMapping(r.mapping),
            ...r.warnings.map((w) => h('p', { class: 'hint' }, w)));
          ctx.toast('노션 DB 에 연결했습니다.');
        } catch (e) { connectOut.replaceChildren(errorBox(e.message)); }
      } }), s.dataSourceId ? badge(`연결됨${s.databaseTitle ? `: ${s.databaseTitle}` : ''}`, 'accent') : badge('DB 미연결')));

    // ---- 매핑·범위·옵션
    const mapInputs = {};
    const mapGrid = h('div', { class: 'grid3' }, FIELD_ORDER.map(([f, label]) => {
      const el = textInput(s.mapping[f] ?? '', { maxlength: 100 });
      el.dataset.mapping = f;
      mapInputs[f] = el;
      return field(`${label} ↔ 노션 속성 이름`, el);
    }));
    const scopeSel = select(SCOPE_OPTIONS, s.scope);
    scopeSel.dataset.role = 'notion-scope';
    const pushBox = h('input', { type: 'checkbox', checked: s.pushNew, dataset: { role: 'notion-push-new' } });
    const autoBox = h('input', { type: 'checkbox', checked: s.autoSync, dataset: { role: 'notion-auto' } });
    const setStatus = h('div');
    const settingsRow = h('div', { class: 'stack-tight' },
      h('div', { class: 'section-title' }, '맞출 속성 이름'),
      h('p', { class: 'hint' }, '노션 DB 의 속성 이름이 다르면 여기서 바꾸세요. 비워 두면 그 항목은 맞추지 않습니다.'),
      mapGrid,
      field('노션에서 앱으로 가져올 범위', scopeSel, '이미 연결된 공고는 범위와 상관없이 계속 맞춥니다.'),
      h('label', { class: 'kv' }, pushBox, h('span', null, '노션에 없는 앱 공고를 노션에 새 행으로 만들기')),
      h('label', { class: 'kv' }, autoBox, h('span', null, '앱이 켜져 있는 동안 30분마다 자동 동기화 (수동 동기화를 한 번 한 뒤부터 동작, 충돌은 건드리지 않음)')),
      setStatus,
      h('div', { class: 'row' }, button('설정 저장', { action: 'notion-save-settings', onClick: async () => {
        setStatus.replaceChildren();
        try {
          await api.notionSaveSettings({
            mapping: Object.fromEntries(Object.entries(mapInputs).map(([k, el]) => [k, el.value.trim()])),
            scope: scopeSel.value, pushNew: pushBox.checked, autoSync: autoBox.checked,
          });
          previewBox.replaceChildren(); previewed = false; resolutions = {};
          ctx.toast('노션 설정을 저장했습니다. 다시 미리보기를 하세요.');
          await render();
        } catch (e) { setStatus.replaceChildren(errorBox(e.message)); }
      } }),
      button('매핑 다시 확인', { action: 'notion-recheck', onClick: async () => {
        setStatus.replaceChildren();
        try {
          const r = await api.notionMappingReport();
          setStatus.replaceChildren(showMapping(r.mapping), ...(r.missingStatus.length ? [h('p', { class: 'hint' }, `노션 지원상태에 없는 옵션: ${r.missingStatus.join(', ')}`)] : []));
        } catch (e) { setStatus.replaceChildren(errorBox(e.message)); }
      } })));

    // ---- 미리보기·동기화
    const syncOut = h('div', { dataset: { role: 'notion-sync-result' } });
    const syncBtn = button('동기화', { variant: 'primary', action: 'notion-sync', onClick: async () => {
      syncOut.replaceChildren();
      syncBtn.disabled = true;
      try {
        const r = await api.notionSync({ resolutions });
        previewed = false; resolutions = {}; previewBox.replaceChildren();
        syncOut.replaceChildren(h('p', null, `동기화했습니다: 앱 새로 ${r.createdInApp} · 노션 새로 ${r.createdInNotion} · 앱 수정 ${r.updatedApp} · 노션 수정 ${r.updatedNotion} · 연결 끊음 ${r.unlinked}${r.conflictsLeft ? ` · 충돌 ${r.conflictsLeft}개는 그대로 둠` : ''}`),
          ...(r.warnings ?? []).map((w) => h('p', { class: 'hint' }, `${w.title}: ${w.message}`)),
          r.failed.length ? errorBox(`${r.failed.length}건은 반영하지 못했습니다.`, r.failed.map((f) => `${f.title}: ${f.message}`)) : null);
        ctx.toast('노션 동기화를 마쳤습니다.');
        await render();
      } catch (e) {
        if (e.code === 'PLAN_CHANGED' || e.code === 'NEED_PREVIEW') previewed = false;
        syncOut.replaceChildren(errorBox(e.message)); syncBtn.disabled = !previewed;
      } finally { progressEl.textContent = ''; }
    } });
    syncBtn.disabled = true;

    const listSection = (title, list, rowText) => (list.total ? h('details', { dataset: { previewList: title } },
      h('summary', null, `${title} (${list.total})`),
      h('ul', { class: 'list-plain' }, list.items.map((x) => h('li', null, rowText(x))),
        list.total > list.items.length ? h('li', { class: 'muted' }, `… 외 ${list.total - list.items.length}개`) : null)) : null);

    const previewBtn = button('미리보기', { action: 'notion-preview', onClick: async () => {
      previewBox.replaceChildren(h('p', { class: 'muted' }, '노션에서 읽는 중…'));
      progressEl.textContent = '';
      syncOut.replaceChildren();
      previewBtn.disabled = true;
      try {
        const r = await api.notionPreview();
        resolutions = {};
        const counts = h('ul', { class: 'list-plain', dataset: { role: 'notion-counts' } },
          COUNT_LABELS.map(([k, label]) => h('li', { dataset: { count: k } }, `${label}: ${r.counts[k]}`)));
        const conflictRows = r.conflicts.items.map((c) => {
          const sel = select([['', '건드리지 않음'], ['notion', '노션 값으로'], ['app', '앱 값으로']], '');
          sel.dataset.conflictId = c.id;
          sel.addEventListener('change', () => { if (sel.value) resolutions[c.id] = sel.value; else delete resolutions[c.id]; });
          return h('li', null, `${c.title} · ${c.fieldLabel} — 앱: "${c.app}" / 노션: "${c.notion || '(비어 있음)'}" ${c.emptied ? '(노션 값이 비어 있어 앱 값을 지우지 않았습니다) ' : ''}`, sel);
        });
        previewBox.replaceChildren(counts,
          r.conflicts.total ? h('div', { class: 'stack-tight' }, h('div', { class: 'section-title' }, '충돌 (양쪽이 모두 바뀜)'), h('ul', { class: 'list-plain' }, conflictRows)) : null,
          listSection('앱에 새로 만들 것', r.createInApp, (x) => `${x.title}${x.company ? ` · ${x.company}` : ''} · ${x.status}`),
          listSection('노션에 새로 만들 것', r.createInNotion, (x) => x.title),
          listSection('앱에서 고칠 것', r.updateApp, (x) => `${x.title} — ${x.fields.join(', ')}`),
          listSection('노션에서 고칠 것', r.updateNotion, (x) => `${x.title} — ${x.fields.join(', ')}`),
          listSection('연결 끊길 것 (지우지 않고 연결만 끊음)', r.unlink, (x) => `${x.title} — ${x.reason}`),
          r.skippedScope ? h('p', { class: 'hint' }, `가져오기 범위 밖이라 건너뛴 노션 행: ${r.skippedScope}개`) : null,
          ...r.warnings.map((w) => h('p', { class: 'hint' }, w)));
        previewed = true;
        syncBtn.disabled = false;
      } catch (e) { previewBox.replaceChildren(errorBox(e.message)); previewed = false; syncBtn.disabled = true; } finally { previewBtn.disabled = false; progressEl.textContent = ''; }
    } });
    const syncRow = h('div', { class: 'stack-tight' },
      h('div', { class: 'section-title' }, '동기화'),
      h('p', { class: 'hint' }, '먼저 "미리보기"로 바뀔 내용을 확인한 뒤 "동기화"를 누릅니다. 이 기능은 앱·노션의 항목을 지우거나 노션 페이지를 보관(삭제)하지 않습니다.'),
      h('div', { class: 'row' }, previewBtn, syncBtn),
      progressEl, previewBox, syncOut,
      h('p', { class: 'muted', dataset: { role: 'notion-last-sync' } }, `마지막 동기화: ${lastSyncText(st.lastSync)} · 연결된 공고 ${st.linkCount}개`));

    // ---- 해제
    const dangerRow = h('div', { class: 'row' },
      button('연결 해제 (시크릿 삭제)', { variant: 'danger', action: 'notion-disconnect', onClick: async () => {
        if (!(await confirmDialog('저장한 노션 시크릿을 지웁니다. 앱·노션의 데이터는 그대로 두며, 다시 연결하면 이어서 맞춥니다. 계속할까요?', { okLabel: '시크릿 삭제', danger: true }))) return;
        try { await api.notionClearToken(); ctx.toast('시크릿을 지웠습니다.'); previewBox.replaceChildren(); await render(); } catch (e) { ctx.toast(e.message, 'error'); }
      } }),
      button('연결 기록 초기화', { action: 'notion-reset-links', title: '공고↔노션 행 연결 기록만 지웁니다. 데이터는 지우지 않습니다.', onClick: async () => {
        if (!(await confirmDialog('공고와 노션 행의 연결 기록을 지웁니다(공고·노션 행은 지우지 않음). 다음 동기화에서 URL·회사+공고명으로 다시 짝을 맞춥니다. 계속할까요?', { okLabel: '초기화' }))) return;
        try { await api.notionResetLinks(); ctx.toast('연결 기록을 초기화했습니다.'); previewBox.replaceChildren(); await render(); } catch (e) { ctx.toast(e.message, 'error'); }
      } }));

    body.replaceChildren(
      h('p', { class: 'muted' }, '노션 공고 DB 와 앱의 공고·지원 현황을 양쪽으로 맞춥니다. 노션에는 사용자가 누르거나 켜 둔 자동 동기화일 때만 접속합니다.'),
      guide, tokenRow, connectRow, settingsRow, syncRow, dangerRow);
  };

  await render();
  return root;
}
