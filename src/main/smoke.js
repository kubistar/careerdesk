// --smoke 용: 임시 라이브러리에 예시 데이터를 넣고, 화면들이 에러 없이 뜨는지 렌더러에서 확인한다.
// Electron 을 import 하지 않는다 (main.js 가 창·콘솔 수집을 맡는다).
import fs from 'node:fs';
import path from 'node:path';

/** 첨부 시험용 한글 PDF 두 개(v1, 고친 v2)를 숨은 창의 printToPDF 로 만든다. 반환: 파일 경로 배열. */
export async function makeSmokePdfs({ BrowserWindow, dir }) {
  fs.mkdirSync(dir, { recursive: true });
  const docs = [
    ['스모크 이력서 PDF.pdf', ['홍길동', '백엔드 개발자', 'Java, Spring 으로 주문 API 를 만들었습니다.', '응답 시간을 30% 줄였습니다.']],
    ['스모크 이력서 PDF 수정.pdf', ['홍길동', '백엔드 개발자', 'Java, Spring, Kubernetes 로 주문 API 를 만들었습니다.', '응답 시간을 45% 줄였습니다.', '새로 넣은 줄입니다.']],
  ];
  const w = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false } });
  const out = [];
  try {
    for (const [name, lines] of docs) {
      const html = `<!doctype html><meta charset="utf-8"><body style="font-family:'Malgun Gothic','Apple SD Gothic Neo',sans-serif;font-size:14pt">${lines.map((l) => `<p>${l}</p>`).join('')}</body>`;
      await w.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
      const file = path.join(dir, name);
      fs.writeFileSync(file, await w.webContents.printToPDF({ pageSize: 'A4' }));
      out.push(file);
    }
  } finally { w.destroy(); }
  return out;
}

export async function seedSmokeData({ library, collector }) {
  const role = await library.create('role', { name: '백엔드 개발자' }, '직무 메모 예시');
  const company = await library.create('company', { name: '스모크(주)', homepageUrl: 'https://www.smoke-example.com', relation: 'target', values: [{ key: 'trust', label: '신뢰', answerId: null }] }, '회사 메모');
  const thisYear = new Date().getFullYear();
  const mk = (title, text, extra = {}) => collector.previewPaste({ text, title, companyName: '스모크(주)' })
    .then((pv) => collector.savePosting({ token: null, fields: { ...pv.preview, year: thisYear, ...extra, roleId: role.id, companyId: company.id, relation: 'target' }, body: pv.preview.text }));
  const p1 = await mk('백엔드 개발자 (신입)', '백엔드 개발자 (신입)\n주요업무\n- Java API 개발\n자격요건\n- 컴퓨터공학 전공\n우대사항\n- AWS 경험\n접수기간 2099-01-01 ~ 2099-12-31');
  await mk('백엔드 개발자 (경력 5년 이상)', '백엔드 개발자 (경력 5년 이상)\n주요업무\n- 대규모 트래픽 설계\n자격요건\n- 경력 5년 이상', { year: new Date().getFullYear() - 1 });
  const text = '우리는 고객의 내일을 만듭니다. 정직과 신뢰를 가장 중요한 가치로 생각합니다. 이 문장은 인용 시험용 본문입니다.';
  const page = await collector.savePastedPage({ companyId: company.id, title: '회사 소개', text, url: 'https://www.smoke-example.com/about' });
  return { roleId: role.id, companyId: company.id, postingId: p1.id, pageId: page.page.id, pageText: text, valueRef: `${company.id}#trust` };
}

/** 렌더러가 콘솔로 보낸 SMOKE_SEED 요청을 main 에서 core 로 직접 처리한다. 처리했으면 true. */
export async function handleSeedMessage({ message, library, win }) {
  if (typeof message !== 'string' || !message.startsWith('SMOKE_SEED ')) return false;
  let req;
  try { req = JSON.parse(message.slice('SMOKE_SEED '.length)); } catch { return true; }
  let result;
  try {
    const rec = await library.create(req.kind, req.data ?? {}, req.body ?? '');
    result = { ok: true, value: { id: rec.id } };
  } catch (e) {
    result = { ok: false, error: String(e.message ?? e).slice(0, 200) };
  }
  if (win && !win.isDestroyed()) await win.webContents.executeJavaScript(`window.__seedDone[${Number(req.n)}] = ${JSON.stringify(result)}`);
  return true;
}

/** 렌더러 안에서 실행할 확인 스크립트(문자열). ids 는 seedSmokeData 결과. */
export function smokeScript(ids) {
  return `(async () => {
    const ids = ${JSON.stringify(ids)};
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const results = { routes: [], checks: [] };
    // AI 출처(origin:'ai')·초안 항목은 렌더러가 IPC 로 만들 수 없다(entity:create 는 항상 user). main 이 core 로 직접 만들도록
    // 콘솔로 요청을 보내고(SMOKE_SEED), main 이 window.__seedDone 에 결과를 넣어 준다.
    window.__seedDone = {};
    let seedSeq = 0;
    const seedMain = async (kind, data, body) => {
      const n = ++seedSeq;
      console.info('SMOKE_SEED ' + JSON.stringify({ n, kind, data, body }));
      for (let i = 0; i < 200 && !window.__seedDone[n]; i++) await wait(25);
      return window.__seedDone[n] ?? { ok: false };
    };
    const content = () => document.getElementById('content');
    async function visit(hash) {
      const t0 = performance.now();
      location.hash = hash;
      for (let i = 0; i < 400; i++) {
        const c = content();
        if (c && c.dataset.route === hash && (c.dataset.state === 'ready' || c.dataset.state === 'error')) break;
        await wait(30);
      }
      const c = content();
      const title = document.querySelector('.page-title');
      results.routes.push({ hash, state: c ? c.dataset.state : 'none', title: title ? title.textContent : '', ms: Math.round(performance.now() - t0) });
    }
    const hashes = [...document.querySelectorAll('.nav-item')].map((a) => a.getAttribute('data-route'));
    results.menuCount = hashes.length;
    for (const h of hashes) await visit(h);
    const extra = ['#/postings/compare', '#/postings/compare/' + ids.roleId, '#/postings/' + ids.postingId,
      '#/companies', '#/companies/' + ids.companyId, ...['pages', 'analysis', 'values', 'related'].map((t) => '#/companies/' + ids.companyId + '/' + t)];
    for (const h of extra) await visit(h);

    // 공고 추가 모달 열기/닫기
    await visit('#/postings');
    const add = document.querySelector('[data-action="add-posting"]');
    if (add) { add.click(); await wait(100); }
    results.checks.push(['공고 추가 모달', Boolean(document.querySelector('.modal'))]);
    const close = document.querySelector('.modal [data-action="close-modal"]');
    if (close) close.click();
    await wait(50);
    results.checks.push(['모달 닫힘', !document.querySelector('.modal')]);

    // 직무 비교 표
    await visit('#/postings/compare/' + ids.roleId);
    results.checks.push(['비교 표 있음', document.querySelectorAll('.compare-table tbody tr').length === 5]);
    results.checks.push(['빈 칸 강조 있음', document.querySelectorAll('.cell-gap').length > 0]);
    results.checks.push(['경쟁사 보충 버튼', document.querySelectorAll('[data-action="fill-competitor"]').length > 0]);

    // 기업분석 탭: 두 질문 카드
    await visit('#/companies/' + ids.companyId + '/analysis');
    const t = document.body.textContent;
    results.checks.push(['두 질문 카드', t.includes('이 회사는 무엇을 하고 싶은 회사인가?') && t.includes('이 회사가 추구하는 가치는 무엇인가?')]);

    // 근거 검증 IPC: 올바른 인용은 저장, 없는 문장은 거부
    const okRes = await window.api.saveAnswer({ companyId: ids.companyId, question: 'mission', answer: '고객의 내일을 만든다.', evidence: [{ pageId: ids.pageId, quote: '우리는 고객의 내일을 만듭니다.' }] });
    results.checks.push(['올바른 인용 저장', okRes.ok === true]);
    const badRes = await window.api.saveAnswer({ companyId: ids.companyId, question: 'mission', answer: '지어낸 답', evidence: [{ pageId: ids.pageId, quote: '본문에 전혀 없는 지어낸 문장입니다 정말로' }] });
    results.checks.push(['없는 인용 거부', badRes.ok === false && badRes.error.code === 'EVIDENCE_NOT_FOUND']);
    const genericPage = await window.api.create('companyPage', { companyId: ids.companyId });
    results.checks.push(['일반 create 로 페이지 못 만듦', genericPage.ok === false]);
    const privateUrl = await window.api.previewPostingUrl('http://169.254.169.254/latest/meta-data/');
    results.checks.push(['메타데이터 주소 거부', privateUrl.ok === false && privateUrl.error.code === 'PRIVATE_ADDRESS']);
    const fileUrl = await window.api.previewPostingUrl('file:///C:/Windows/win.ini');
    results.checks.push(['file: 거부', fileUrl.ok === false]);
    const outside = await window.api.capturePage({ companyId: ids.companyId, url: 'https://evil.example.org/x' });
    results.checks.push(['허용 도메인 밖 거부', outside.ok === false && outside.error.code === 'DOMAIN_NOT_ALLOWED']);

    await visit('#/companies/' + ids.companyId + '/values');
    await visit('#/companies/' + ids.companyId + '/analysis');
    results.checks.push(['저장한 답 표시', document.body.textContent.includes('고객의 내일을 만든다.')]);

    // 실제 화면 흐름 1: 붙여넣기 → 미리보기 → 저장 → 상세
    const btn = (text) => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === text);
    await visit('#/postings');
    document.querySelector('[data-action="add-posting"]').click();
    await wait(150);
    document.querySelector('.modal [data-tab="paste"]').click();
    await wait(50);
    document.querySelector('.modal textarea').value = '프론트엔드 개발자 (신입)\\n주요업무\\n- React 화면 개발\\n자격요건\\n- JS 기본기\\n접수기간 2099-01-01 ~ 2099-06-30';
    btn('분석하기').click();
    await wait(400);
    const titleInput = document.querySelector('.modal input.input');
    results.checks.push(['붙여넣기 미리보기', Boolean(titleInput) && titleInput.value.includes('프론트엔드')]);
    btn('저장').click();
    for (let i = 0; i < 100 && !location.hash.startsWith('#/postings/pst_'); i++) await wait(50);
    for (let i = 0; i < 100 && !(content().dataset.route === location.hash && content().dataset.state === 'ready'); i++) await wait(30);
    results.checks.push(['저장 후 상세로 이동', location.hash.startsWith('#/postings/pst_') && document.querySelector('.page-title').textContent.includes('프론트엔드')]);
    results.checks.push(['상세에 업무 표시', document.body.textContent.includes('React 화면 개발')]);

    // 실제 화면 흐름 2: 본문 문장 선택 → 근거로 추가 → 기업분석 답 저장
    await visit('#/companies/' + ids.companyId + '/pages');
    const viewer = document.getElementById('page-viewer');
    const tn = viewer.firstChild;
    const needle = '정직과 신뢰를 가장 중요한 가치로 생각합니다.';
    const at = tn.data.indexOf(needle);
    const range = document.createRange();
    range.setStart(tn, at);
    range.setEnd(tn, at + needle.length);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    await wait(200);
    btn('선택한 문장을 근거로 추가').click();
    await visit('#/companies/' + ids.companyId + '/values');
    await visit('#/companies/' + ids.companyId + '/analysis');
    const missionCard = document.querySelector('[data-question="mission"]');
    results.checks.push(['담은 근거 표시', missionCard.textContent.includes(needle)]);
    missionCard.querySelector('textarea').value = '정직과 신뢰를 중시한다.';
    [...missionCard.querySelectorAll('button')].find((b) => b.textContent.trim() === '답 저장').click();
    await wait(500);
    await visit('#/companies/' + ids.companyId + '/values');
    await visit('#/companies/' + ids.companyId + '/analysis');
    results.checks.push(['선택 문장으로 답 저장', document.body.textContent.includes('정직과 신뢰를 중시한다.')]);

    // ================= 3단계: 경험·면접·서류·지원 현황·대시보드 =================
    const waitFor = async (fn, ms = 4000) => {
      for (let i = 0; i < ms / 30; i++) { try { if (fn()) return true; } catch (e) { /* 다시 시도 */ } await wait(30); }
      return false;
    };
    const waitReady = async () => {
      await waitFor(() => content().dataset.route === location.hash && content().dataset.state === 'ready');
    };
    const setv = (el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
    const q = (sel) => document.querySelector(sel);
    const pick = (name, value) => {
      const box = q('[data-picker="' + name + '"]');
      box.querySelector('select').value = value;
      box.querySelector('.picker-add button').click();
    };
    for (const h3 of ['#/experiences/new', '#/interview/new', '#/interview/practice', '#/documents/applications', '#/dashboard']) await visit(h3);
    results.checks.push(['빈 대시보드 마감 칸', Boolean(q('.page-title')) && document.body.textContent.includes('다가오는 마감')]);

    // 경험 저장 (화면에서 직접)
    await visit('#/experiences/new');
    setv(q('[data-field="title"]'), '스모크 경험');
    setv(q('[data-field="start"]'), '2024-03');
    setv(q('[data-field="situation"]'), '상황 내용');
    setv(q('[data-field="action"]'), '행동 내용');
    pick('values', ids.valueRef);
    q('[data-action="save-experience"]').click();
    await waitFor(() => /^#\\/experiences\\/exp_/.test(location.hash));
    await waitReady();
    const expId = location.hash.split('/')[2];
    results.checks.push(['경험 저장 후 편집기로 이동', /^exp_/.test(expId) && q('[data-field="title"]').value === '스모크 경험']);
    const expList = await window.api.list('experience');
    results.checks.push(['경험 파일 저장됨', expList.ok && expList.value.length === 1 && expList.value[0].data.star.action === '행동 내용' && expList.value[0].data.links.valueRefs.includes(ids.valueRef)]);
    await visit('#/experiences');
    results.checks.push(['경험 카드 목록', document.querySelectorAll('.exp-card').length === 1]);

    // 회사 가치 탭에서 연결된 경험 수 (양방향)
    await visit('#/companies/' + ids.companyId + '/values');
    const usage = q('[data-role="usage-count"]');
    results.checks.push(['가치 탭에 연결된 경험 수', Boolean(usage) && usage.textContent === '1']);

    // 면접 질문 저장 + 근거 경험 연결
    await visit('#/interview/new');
    setv(q('[data-field="question"]'), '스모크 질문입니다');
    setv(q('[data-field="answer"]'), '스모크 답변');
    pick('evidence', expId);
    q('[data-action="save-question"]').click();
    await waitFor(() => /^#\\/interview\\/qst_/.test(location.hash));
    await waitReady();
    const qstId = location.hash.split('/')[2];
    const qList = await window.api.list('interviewQuestion');
    results.checks.push(['면접 질문 저장', /^qst_/.test(qstId) && qList.ok && qList.value.length === 1 && qList.value[0].body === '스모크 답변' && qList.value[0].data.evidenceExperienceIds[0] === expId]);
    await visit('#/interview');
    results.checks.push(['질문 목록 표시', document.body.textContent.includes('스모크 질문입니다')]);
    await visit('#/experiences/' + expId);
    results.checks.push(['경험의 쓰이는 곳에 질문 표시', document.body.textContent.includes('스모크 질문입니다')]);

    // 연습 모드: 답은 가려지고, 자신감·횟수가 저장된다
    await visit('#/interview/practice');
    results.checks.push(['연습 질문 표시', q('[data-role="practice-question"]').textContent === '스모크 질문입니다']);
    results.checks.push(['연습 중 답 가림', !document.body.textContent.includes('스모크 답변') && Boolean(q('[data-action="reveal-answer"]'))]);
    q('[data-action="reveal-answer"]').click();
    await wait(50);
    results.checks.push(['답 보기', document.body.textContent.includes('스모크 답변')]);
    q('[data-conf="4"]').click();
    q('[data-action="practice-save"]').click();
    await waitFor(async () => true);
    let practiceOk = false;
    for (let i = 0; i < 60 && !practiceOk; i++) {
      const r = await window.api.list('interviewQuestion');
      practiceOk = r.ok && r.value[0].data.practice.count === 1 && r.value[0].data.confidence === 4 && Boolean(r.value[0].data.practice.lastAt);
      if (!practiceOk) await wait(50);
    }
    results.checks.push(['연습 횟수·자신감 저장', practiceOk]);

    // 서류: 문서 만들기 → v001 → v002 → 제출본 잠금
    await visit('#/documents');
    q('[data-action="create-document"]').click();
    await wait(100);
    setv(q('.modal [data-field="doc-title"]'), '스모크 이력서');
    q('.modal [data-action="confirm-create-document"]').click();
    await waitFor(() => /^#\\/documents\\/doc_/.test(location.hash));
    await waitReady();
    const docId = location.hash.split('/')[2];
    setv(q('[data-field="content"]'), 'v1 내용');
    q('[data-action="save-new-version"]').click();
    await waitFor(() => location.hash === '#/documents/' + docId + '/1');
    await waitReady();
    results.checks.push(['v001 저장', document.querySelectorAll('.version-item').length === 1 && q('[data-field="content"]').value === 'v1 내용']);
    setv(q('[data-field="content"]'), 'v2 내용');
    q('[data-action="save-new-version"]').click();
    await waitFor(() => location.hash === '#/documents/' + docId + '/2');
    await waitReady();
    results.checks.push(['v002 저장', document.querySelectorAll('.version-item').length === 2 && q('[data-field="content"]').value === 'v2 내용']);
    const v1 = await window.api.readVersion(docId, 1);
    const v2 = await window.api.readVersion(docId, 2);
    results.checks.push(['v001 은 그대로, v002 는 새 내용', v1.ok && v2.ok && v1.value.content === 'v1 내용' && v2.value.content === 'v2 내용' && v2.value.version.basedOn === v1.value.version.id]);
    q('[data-action="submit-version"]').click();
    await wait(150);
    q('.modal .btn-primary').click();
    await waitFor(() => Boolean(q('[data-role="lock"]')));
    results.checks.push(['제출본 잠금 표시', Boolean(q('[data-role="lock"]')) && q('[data-field="content"]').readOnly === true && !q('[data-action="overwrite-version"]')]);
    const locked = await window.api.updateVersion(docId, 2, { content: '몰래 수정' });
    results.checks.push(['제출본 수정 거부', locked.ok === false && locked.error.code === 'LOCKED']);

    // 버전 비교: v002 를 바탕(v001)과 비교하면 바뀐 줄이 보인다
    q('[data-action="compare-versions"]').click();
    await waitFor(() => location.hash.startsWith('#/documents/' + docId + '/compare') && Boolean(q('[data-role="diff"]')));
    await waitReady();
    results.checks.push(['버전 비교 화면', q('[data-compare="before"]')?.value === '1' && q('[data-compare="after"]')?.value === '2'
      && Boolean(q('[data-role="diff"] del')) && q('[data-role="diff"] ins')?.textContent === 'v2' && /[+][0-9]+자/.test(q('[data-role="compare-summary"]')?.textContent ?? '')]);
    q('[data-action="compare-swap"]').click();
    await waitFor(() => q('[data-compare="before"]')?.value === '2');
    results.shotRoutes = { compare: 'documents/' + docId + '/compare/1/2' };
    results.checks.push(['버전 비교 맞바꾸기', q('[data-compare="before"]')?.value === '2' && q('[data-compare="after"]')?.value === '1']);

    // PDF: "PDF로 시작"으로 서류 만들기 → 글자 보기 → PDF 새 버전 첨부 → 버전 비교(뽑은 글자) → 미리보기 창
    await visit('#/documents');
    q('[data-action="create-document"]').click();
    await wait(100);
    q('.modal [data-action="create-document-from-file"]').click();
    await waitFor(() => location.hash.startsWith('#/documents/doc_') && location.hash.endsWith('/1') && Boolean(q('[data-action="preview-file"]')), 8000);
    await waitReady();
    const pdfDocId = location.hash.split('/')[2];
    const pdfTree = await window.api.documentTree();
    const pdfDoc = pdfTree.ok ? pdfTree.value.find((d) => d.id === pdfDocId) : null;
    results.checks.push(['PDF로 서류 시작', Boolean(pdfDoc) && pdfDoc.data.title === '스모크 이력서 PDF' && pdfDoc.versions.length === 1 && pdfDoc.versions[0].format === 'file']);
    q('[data-action="file-text"]').click();
    await waitFor(() => (q('[data-role="file-text"]')?.textContent ?? '').includes('홍길동'), 15000);
    results.checks.push(['PDF 글자 뽑기(한글)', (q('[data-role="file-text"]')?.textContent ?? '').includes('백엔드 개발자')]);
    q('[data-action="attach-file"]').click();
    await waitFor(() => location.hash === '#/documents/' + pdfDocId + '/2', 8000);
    await waitReady();
    q('[data-action="compare-versions"]').click();
    await waitFor(() => location.hash.includes('/compare') && Boolean(q('[data-role="diff"]')), 15000);
    await waitReady();
    const pdfDiff = q('[data-role="diff"]')?.textContent ?? '';
    results.checks.push(['PDF 버전 비교', pdfDiff.includes('Kubernetes') && pdfDiff.includes('45') && (q('[data-role="compare-summary"]')?.textContent ?? '').includes('첨부 파일에서 뽑은 글자')]);
    results.shotRoutes.pdfCompare = location.hash.slice(2);
    await visit('#/documents/' + pdfDocId + '/2');
    results.shotRoutes.pdfDoc = 'documents/' + pdfDocId + '/1';
    q('[data-action="preview-file"]').click();
    await wait(1500);

    // 공고용 사본이 공고 상세의 "연결된 서류"에 보인다
    const copy = await window.api.copyDocumentForPosting(docId, ids.postingId);
    results.checks.push(['공고용 사본 만들기', copy.ok && copy.value.created === true]);
    await visit('#/documents/' + copy.value.document.id);
    results.checks.push(['사본은 v001', document.querySelectorAll('.version-item').length === 1 && q('[data-field="content"]').value === 'v2 내용']);
    await visit('#/postings/' + ids.postingId);
    results.checks.push(['공고에 연결된 서류 표시', document.body.textContent.includes('스모크 이력서 - ')]);

    // 지원 현황: 공고 상세의 지원 상태 고르기로 만들기 → 보드에서 단계 변경 → events 기록
    const detailStatus = q('[data-status-select="' + ids.postingId + '"]');
    results.checks.push(['공고 상세 지원 상태 칸', Boolean(detailStatus) && detailStatus.value === '']);
    results.shotRoutes.posting = 'postings/' + ids.postingId;
    setv(detailStatus, 'interested');
    for (let i = 0; i < 130; i++) { const r = await window.api.list('application'); if (r.ok && r.value.length === 1) break; await wait(30); }
    location.hash = '#/documents/applications';
    await waitReady();
    const stageSel = q('[data-stage-select]');
    results.checks.push(['지원 카드 생성', Boolean(stageSel) && stageSel.value === 'interested']);
    setv(stageSel, 'preparing');
    await waitFor(() => q('[data-stage-select]') && q('[data-stage-select]').value === 'preparing' && q('[data-stage="preparing"] .app-card'));
    const apps = await window.api.list('application');
    results.checks.push(['지원 단계 변경 저장', apps.ok && apps.value.length === 1 && apps.value[0].data.stage === 'preparing' && apps.value[0].data.events.length === 2 && apps.value[0].data.events[1].stage === 'preparing']);
    results.checks.push(['보드 열 이동', document.querySelectorAll('[data-stage="preparing"] .app-card').length === 1 && document.querySelectorAll('[data-stage="interested"] .app-card').length === 0]);

    // 대시보드 반영
    await visit('#/dashboard');
    const bar = q('.bar-row[data-stage="preparing"] strong');
    results.checks.push(['대시보드 단계 막대', Boolean(bar) && bar.textContent === '1']);
    results.checks.push(['대시보드 다가오는 마감', document.querySelectorAll('[data-deadline]').length >= 1]);
    results.checks.push(['대시보드 최근 활동', document.body.textContent.includes('스모크 경험') || document.body.textContent.includes('스모크 이력서')]);

    // ================= 4단계: 추천함·AI 초안·설정·변경 감지 =================
    const aiInbox = await seedMain('inbox', { url: 'https://jobs.example.com/ui-smoke-1', normalizedUrl: 'https://jobs.example.com/ui-smoke-1', title: 'UI스모크 추천 공고', companyName: 'UI스모크(주)', reason: '직무가 맞아서 추천', sourceAgent: 'smoke-ai', aiAgent: 'smoke-ai', origin: 'ai', draft: true, deadlineGuess: '2099-12-31' }, '발췌 본문');
    results.checks.push(['추천 항목 생성(AI 출처)', aiInbox.ok === true]);
    await visit('#/inbox');
    await waitFor(() => q('[data-inbox-id="' + aiInbox.value.id + '"]'));
    const item = q('[data-inbox-id="' + aiInbox.value.id + '"]');
    results.checks.push(['추천 탭: 출처 AI·이유·마감 추정 표시', Boolean(item) && item.textContent.includes('smoke-ai') && item.textContent.includes('직무가 맞아서 추천') && item.textContent.includes('2099-12-31')]);
    results.checks.push(['추천 탭: 세 버튼', Boolean(item) && Boolean(item.querySelector('[data-action="inbox-save"]')) && Boolean(item.querySelector('[data-action="inbox-dismiss"]')) && Boolean(item.querySelector('[data-action="inbox-open"]'))]);
    await waitFor(() => { const b = q('[data-role="inbox-badge"]'); return b && !b.hidden; }, 3000);
    const badgeEl = q('[data-role="inbox-badge"]');
    results.checks.push(['사이드바 추천함 뱃지', Boolean(badgeEl) && !badgeEl.hidden && Number(badgeEl.textContent) >= 1]);
    item.querySelector('[data-action="inbox-dismiss"]').click();
    await wait(150);
    q('.modal .btn-primary').click();
    await waitFor(() => !q('[data-inbox-id="' + aiInbox.value.id + '"]'));
    const dism = await window.api.get(aiInbox.value.id);
    results.checks.push(['무시하면 상태 dismissed', dism.ok && dism.value.data.status === 'dismissed' && !q('[data-inbox-id="' + aiInbox.value.id + '"]')]);

    // 초안: 기존 경험의 수정안을 나란히 보고 채택
    const aiExp = await seedMain('experience', { title: 'AI가 고친 경험 제목', origin: 'ai', aiAgent: 'smoke-ai', draft: true, draftFor: expId, star: { situation: 'AI 상황', task: '', action: 'AI 행동', result: '' } }, 'AI 메모');
    results.checks.push(['초안 경험 생성', aiExp.ok === true]);
    await visit('#/inbox/drafts');
    await waitFor(() => q('[data-draft-id="' + aiExp.value.id + '"]'));
    const dcard = q('[data-draft-id="' + aiExp.value.id + '"]');
    results.checks.push(['AI 초안 탭: 원본과 나란히', Boolean(dcard) && Boolean(dcard.querySelector('.draft-compare')) && dcard.textContent.includes('스모크 경험') && dcard.textContent.includes('AI가 고친 경험 제목')]);
    results.checks.push(['AI 초안 탭: 채택·버리기 버튼', Boolean(dcard.querySelector('[data-action="draft-adopt"]')) && Boolean(dcard.querySelector('[data-action="draft-dismiss"]'))]);
    const titleBox = dcard.querySelector('[data-copy-field="title"]');
    const bodyBox = dcard.querySelector('[data-copy-field="body"]');
    if (bodyBox) bodyBox.checked = false; // 본문은 복사하지 않고 제목·STAR 만 고른다
    dcard.querySelector('[data-action="draft-adopt"]').click();
    await waitFor(() => !q('[data-draft-id="' + aiExp.value.id + '"]'));
    const origAfter = await window.api.get(expId);
    const draftAfter = await window.api.get(aiExp.value.id);
    results.checks.push(['고른 필드만 원본에 복사', Boolean(titleBox) && origAfter.ok && origAfter.value.data.title === 'AI가 고친 경험 제목' && origAfter.value.data.star.action === 'AI 행동' && origAfter.value.body === '' && origAfter.value.data.origin === 'user']);
    results.checks.push(['채택한 초안은 휴지통으로', draftAfter.ok === false]);

    // 공고 상세의 AI 분석 초안 반영 (합집합)
    const before = await window.api.get(ids.postingId);
    const analysis = await seedMain('postingAnalysis', { postingId: ids.postingId, duties: ['AI가 찾은 업무', before.value.data.duties[0]], keywords: ['ai-keyword'], origin: 'ai', aiAgent: 'smoke-ai', draft: true }, '분석 요약');
    await visit('#/postings/' + ids.postingId);
    await waitFor(() => q('[data-action="adopt-analysis"]'));
    results.checks.push(['공고 상세에 AI 분석 초안 반영 버튼', analysis.ok && Boolean(q('[data-action="adopt-analysis"]'))]);
    q('[data-action="adopt-analysis"]').click();
    await waitFor(() => !q('[data-action="adopt-analysis"]'));
    const merged = await window.api.get(ids.postingId);
    results.checks.push(['분석 초안이 합집합으로 반영', merged.ok && merged.value.data.duties.includes('AI가 찾은 업무') && merged.value.data.duties.filter((x) => x === before.value.data.duties[0]).length === 1 && merged.value.data.keywords.includes('ai-keyword') && merged.value.data.duties.length === before.value.data.duties.length + 1]);

    // 설정 화면: 스니펫, AI 공개 범위 저장
    await visit('#/settings');
    results.checks.push(['설정: Claude Code 스니펫', (q('[data-snippet="claudeCode"]') || { textContent: '' }).textContent.includes('claude mcp add --scope user careerdesk --')]);
    results.checks.push(['설정: Desktop·Codex 스니펫', Boolean(q('[data-snippet="claudeDesktop"]')) && q('[data-snippet="codex"]').textContent.includes('[mcp_servers.careerdesk]')]);
    const docBox = q('[data-visibility="document"]');
    results.checks.push(['설정: 서류 공개 기본 꺼짐', Boolean(docBox) && docBox.checked === false]);
    docBox.checked = true;
    q('[data-action="save-visibility"]').click();
    let visOk = false;
    for (let i = 0; i < 60 && !visOk; i++) { const s = await window.api.getSettings(); visOk = s.ok && s.value.aiVisibility.document === true; if (!visOk) await wait(50); }
    results.checks.push(['설정: 공개 범위 저장', visOk]);
    await window.api.setSettings({ aiVisibility: { document: false } });
    // 노션 연동 카드: 안내·시크릿 입력(password)·미리보기, 동기화는 미리보기 전에는 꺼짐, 토큰이 화면 상태에 없음
    const tokenInput = q('[data-role="notion-token"]');
    results.checks.push(['설정: 노션 연동 카드', Boolean(q('[data-role="notion-card"]')) && Boolean(tokenInput) && tokenInput.type === 'password' && Boolean(q('[data-action="notion-preview"]')) && q('[data-action="notion-sync"]').disabled === true]);
    const nst = await window.api.notionStatus();
    results.checks.push(['노션: 상태에 토큰이 없고 기본은 자동 동기화 끔', nst.ok && nst.value.settings.autoSync === false && !JSON.stringify(nst.value).includes('"token"')]);
    const nsync = await window.api.notionSync({});
    results.checks.push(['노션: 미리보기 전 동기화 거부', nsync.ok === false]);

    // app:// 로 로드됐는지, 렌더러가 만든 항목은 AI 출처로 위조되지 않는지, 채용 페이지 확인 버튼이 있는지
    results.checks.push(['app:// 로 로드', location.protocol === 'app:' && location.host === 'careerdesk']);
    const forged = await window.api.create('experience', { title: '위조 시도', origin: 'ai', aiAgent: 'forged', draft: true }, '');
    results.checks.push(['entity:create 는 AI 출처 무시', forged.ok && forged.value.data.origin === 'user' && forged.value.data.draft === false && forged.value.data.aiAgent === null]);
    await window.api.trash(forged.value.id);
    await visit('#/companies/' + ids.companyId);
    results.checks.push(['채용 페이지 확인 버튼', Boolean(q('[data-action="check-careers"]'))]);

    // ===== 수정 B 확인: H2 기본 체크·원본 보존, L10 중복, M5 연결 표시, L3 편집 폼, L9 클릭 편집, M3 연습 중 저장 =====
    // H2: 초안에서 값이 있고 원본과 다른 칸만 기본 체크. 비어 있거나 같은 칸은 체크 안 됨 → 채택해도 원본의 STAR·본문이 남는다.
    const exp0 = await window.api.get(expId);
    const aiKeep = await seedMain('experience', { title: exp0.value.data.title, org: '초안에서 온 소속', origin: 'ai', aiAgent: 'smoke-ai', draft: true, draftFor: expId, star: { situation: '', task: '', action: '', result: '' } }, '');
    await visit('#/inbox/drafts');
    await waitFor(() => q('[data-draft-id="' + aiKeep.value.id + '"]'));
    const kcard = q('[data-draft-id="' + aiKeep.value.id + '"]');
    const ck = (name) => kcard.querySelector('[data-copy-field="' + name + '"]');
    results.checks.push(['H2 기본 체크: 값 있는 칸만', Boolean(ck('org')) && ck('org').checked === true && ck('title').checked === false && ck('star').checked === false && ck('body').checked === false]);
    results.checks.push(['H2 비교 화면에 teamSize·tags 칸', Boolean(ck('teamSize')) && Boolean(ck('tags'))]);
    results.checks.push(['H2 휴지통 사본 안내 문구', kcard.textContent.includes('휴지통')]);
    ck('title').checked = true; // 같은 값 칸을 일부러 체크 → skipped 안내가 나와야 한다
    kcard.querySelector('[data-action="draft-adopt"]').click();
    await waitFor(() => !q('[data-draft-id="' + aiKeep.value.id + '"]'));
    const toastText = (document.getElementById('toast') || { textContent: '' }).textContent;
    const kept = await window.api.get(expId);
    results.checks.push(['H2 채택 후 원본 STAR 유지·소속만 반영', kept.ok && kept.value.data.org === '초안에서 온 소속' && kept.value.data.star.action === 'AI 행동' && kept.value.data.title === exp0.value.data.title]);
    results.checks.push(['H2 채택 안내: 건너뜀·휴지통', toastText.includes('건너뜀') && toastText.includes('휴지통')]);

    // L10: 채용 페이지 후보를 추천함에 넣을 때 정규화·중복 검사를 거친다 (두 번째는 duplicateOf)
    const cand1 = await window.api.addInboxCandidate({ companyId: ids.companyId, url: 'https://www.smoke-example.com/careers/job-1#top', text: '후보 공고' });
    const cand2 = await window.api.addInboxCandidate({ companyId: ids.companyId, url: 'https://www.smoke-example.com/careers/job-1', text: '후보 공고' });
    results.checks.push(['L10 추천함 후보 추가·중복 감지', cand1.ok && Boolean(cand1.value.id) && cand2.ok && cand2.value.duplicateOf && cand2.value.duplicateOf.kind === 'inbox']);
    const candRec = cand1.ok ? await window.api.get(cand1.value.id) : { ok: false };
    results.checks.push(['L10 후보는 사용자 출처', candRec.ok && candRec.value.data.origin === 'user']);

    // M5: 경험이 공고·키워드를 연결하면 공고 상세와 직무 비교 키워드 줄에 보인다
    const pcur = await window.api.get(ids.postingId);
    await window.api.update(ids.postingId, { keywords: [...pcur.value.data.keywords, 'smoke-kw'] }, { baseHash: pcur.value.contentHash });
    const linkedExp = await window.api.create('experience', { title: 'M5 연결 경험', links: { valueRefs: [], keywords: ['smoke-kw'], postingIds: [ids.postingId] } }, '');
    results.checks.push(['M5 연결 경험 생성', linkedExp.ok === true]);
    await visit('#/postings/' + ids.postingId);
    results.checks.push(['M5 공고 상세에 연결한 경험', Boolean(q('[data-role="linked-experiences"]')) && q('[data-role="linked-experiences"]').textContent.includes('M5 연결 경험')]);
    await visit('#/postings/compare/' + ids.roleId);
    const kwRow = q('tr[data-keyword="smoke-kw"]');
    results.checks.push(['M5 키워드 줄에 연결한 경험', Boolean(kwRow) && kwRow.querySelector('[data-role="keyword-experiences"]').textContent.includes('M5 연결 경험')]);

    // L3: 공고 수정 폼은 "기업 목록에도 추가" 를 기본으로 켜지 않는다
    await visit('#/postings/' + ids.postingId);
    btn('편집').click();
    await wait(100);
    const cname = q('input[placeholder="회사 이름"]');
    setv(cname, '전혀 새로운 회사');
    const addRow = [...document.querySelectorAll('label.kv')].find((l) => l.textContent.includes('기업 목록에도 추가'));
    results.checks.push(['L3 편집 폼: 기업 추가 기본 체크 꺼짐', Boolean(addRow) && !addRow.hidden && addRow.querySelector('input').checked === false]);
    btn('취소').click();
    await wait(50);

    // L9: 편집기 화면에서 버튼으로 하는 편집(성과 행 추가)도 편집 중으로 보고, 밖에서 바뀌어도 화면을 덮어쓰지 않는다
    await visit('#/experiences/' + expId);
    btn('성과 행 추가').click();
    await wait(50);
    await seedMain('experience', { title: '클릭 편집 중 밖에서 추가', origin: 'ai', aiAgent: 'smoke-ai', draft: true }, '');
    results.checks.push(['L9 클릭 편집도 변경 띠만 표시', await waitFor(() => q('[data-role="changed-banner"]'), 3000) && document.querySelectorAll('.metric-row').length === 1]);

    // M3: 면접 연습 중 저장해도 덱(질문 순서)이 다시 섞이지 않는다
    for (let i = 1; i <= 6; i++) await window.api.create('interviewQuestion', { question: '덱 확인 질문 ' + i }, '');
    await visit('#/interview/practice');
    const wrap = q('[data-no-auto-refresh]');
    const seen = [q('[data-role="practice-question"]').textContent];
    q('[data-action="practice-skip"]').click();
    seen.push(q('[data-role="practice-question"]').textContent);
    q('[data-action="practice-save"]').click(); // 두 번째 질문 연습 기록 저장 → 파일 감시 알림이 온다
    await waitFor(() => q('[data-role="practice-question"]').textContent !== seen[1], 3000);
    seen.push(q('[data-role="practice-question"]').textContent);
    await wait(1500); // 감시 알림(0.3초 뒤)이 와서 처리될 시간
    results.checks.push(['M3 연습 중 저장 후 화면·질문 순서 유지', q('[data-no-auto-refresh]') === wrap && q('[data-role="practice-question"]').textContent === seen[2] && new Set(seen).size === 3 && !q('[data-role="changed-banner"]')]);
    await wait(1300); // 내 저장 시각에서 2.5초가 지나면 다른 곳의 변경은 띠로만 알린다
    await seedMain('interviewQuestion', { question: '밖에서 추가한 연습 질문', scope: 'common', category: 'other' }, '');
    const practiceBanner = await waitFor(() => q('[data-role="changed-banner"]'), 3000);
    results.checks.push(['M3 다른 곳의 변경은 띠만(덱 유지)', practiceBanner && q('[data-no-auto-refresh]') === wrap && q('[data-role="practice-question"]').textContent === seen[2]]);

    // 대시보드 값 + 새로고침 버튼
    await visit('#/dashboard');
    results.checks.push(['대시보드 추천함·초안 실제 값', Boolean(q('[data-stat="inbox-new"] .stat-num')) && /^\\d+$/.test(q('[data-stat="drafts"] .stat-num').textContent)]);
    results.checks.push(['사이드바 새로고침 버튼', Boolean(q('[data-action="refresh-library"]'))]);

    // 실시간 반영: 다른 곳에서 파일이 바뀌면 보고 있는 목록이 저절로 갱신된다
    await visit('#/experiences');
    const n0 = document.querySelectorAll('.exp-card').length;
    await window.api.create('experience', { title: '밖에서 추가한 경험' }, '');
    const grew = await waitFor(() => document.querySelectorAll('.exp-card').length === n0 + 1, 3000);
    results.checks.push(['보고 있는 목록이 자동으로 다시 로드', grew]);
    // 채택 전 AI 초안은 일반 목록(경험)에 섞이지 않는다
    await seedMain('experience', { title: '밖에서 AI 가 추가한 초안', origin: 'ai', aiAgent: 'smoke-ai', draft: true }, '');
    await wait(900);
    results.checks.push(['AI 초안은 일반 목록에 안 섞임', document.querySelectorAll('.exp-card').length === n0 + 1 && !document.body.textContent.includes('밖에서 AI 가 추가한 초안')]);
    // 편집 중인 폼은 덮어쓰지 않고 띠만 보여 준다
    await visit('#/experiences/new');
    setv(q('[data-field="title"]'), '쓰던 중인 제목');
    await seedMain('experience', { title: '또 밖에서 추가', origin: 'ai', aiAgent: 'smoke-ai', draft: true }, '');
    const banner = await waitFor(() => q('[data-role="changed-banner"]'), 3000);
    results.checks.push(['편집 중이면 변경 띠만 표시, 입력은 유지', banner && q('[data-field="title"]').value === '쓰던 중인 제목']);
    await visit('#/dashboard');
    return results;
  })()`;
}

/** 앱 창이 떠 있는 동안 별도 프로세스(standalone MCP)가 추천을 추가하면 1초 안에 뱃지·목록에 나타나는지 본다. */
export async function runRealtimeCheck({ win, libraryPath, execPath, timeoutMs = 8000 }) {
  const { spawn } = await import('node:child_process');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'smoke-add-inbox.js');
  const title = `실시간확인 ${Date.now()}`;
  const run = (code) => win.webContents.executeJavaScript(code);
  await run(`(async () => {
    location.hash = '#/inbox';
    const c = document.getElementById('content');
    for (let i = 0; i < 100 && !(c.dataset.route === '#/inbox' && c.dataset.state === 'ready'); i++) await new Promise((r) => setTimeout(r, 30));
    return true;
  })()`);
  const probe = () => run(`(() => {
    const b = document.querySelector('[data-role="inbox-badge"]');
    return { badge: b && !b.hidden ? Number(b.textContent) : 0, listed: [...document.querySelectorAll('[data-inbox-id]')].some((r) => r.textContent.includes(${JSON.stringify(title)})) };
  })()`);
  const before = await probe();
  const child = spawn(execPath, [script, libraryPath, title], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  const exited = new Promise((resolve) => child.on('close', resolve));
  let addedAt = null;
  const t0 = Date.now();
  let seenAt = null;
  let last = before;
  while (Date.now() - t0 < timeoutMs) {
    if (addedAt === null) { const m = /ADDED (\d+)/.exec(out); if (m) addedAt = Number(m[1]); }
    last = await probe();
    if (last.listed && last.badge > before.badge) { seenAt = Date.now(); break; }
    await new Promise((r) => setTimeout(r, 30));
  }
  if (addedAt === null) { const m = /ADDED (\d+)/.exec(out); if (m) addedAt = Number(m[1]); }
  const code = await Promise.race([exited, new Promise((r) => setTimeout(() => { child.kill(); r(-1); }, 5000))]);
  const latencyMs = seenAt !== null && addedAt !== null ? Math.max(0, seenAt - addedAt) : null;
  return { ok: latencyMs !== null && latencyMs <= 1000, latencyMs, before, last, childExit: code, stderr: err.slice(0, 300) };
}
