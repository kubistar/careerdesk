// preload 가 노출한 window.api 를 감싼다. 결과가 {ok:false}면 예외로 바꾼다.
const raw = typeof window !== 'undefined' ? window.api : undefined;

async function unwrap(promise) {
  const res = await promise;
  if (res && res.ok) return res.value;
  const err = new Error(res?.error?.message ?? '요청이 실패했습니다.');
  err.code = res?.error?.code ?? 'ERROR';
  err.errors = res?.error?.errors;
  throw err;
}

function need() {
  if (!raw) throw new Error('앱 연결(preload)이 없습니다. CareerDesk 앱 안에서 실행하세요.');
  return raw;
}

/** 채택 전 AI 초안(draft:true, adoptedAt 없음). 일반 목록에는 섞지 않고 추천함의 "AI 초안" 탭에서만 다룬다. */
export const isOpenDraft = (rec) => rec?.data?.draft === true && !rec.data.adoptedAt;

const selfWrite = { at: 0 };

/** 마지막으로 이 화면이 저장한 뒤 지난 시간(ms). 내 저장이 일으킨 변경 알림을 가려내는 데 쓴다. */
export const msSinceSelfWrite = () => Date.now() - selfWrite.at;

export const api = {
  available: Boolean(raw),
  libraryInfo: () => unwrap(need().libraryInfo()),
  // 기본은 초안을 뺀 목록. 추천함처럼 초안이 본래 내용인 화면, 근거 페이지 제목을 찾는 화면만 includeDrafts 를 쓴다.
  list: async (kind, { includeDrafts = false } = {}) => {
    const items = await unwrap(need().list(kind));
    return includeDrafts ? items : items.filter((r) => !isOpenDraft(r));
  },
  get: (id) => unwrap(need().get(id)),
  create: (kind, data, body) => unwrap(need().create(kind, data, body)),
  update: (id, patch, opts) => unwrap(need().update(id, patch, opts)),
  trash: (id) => unwrap(need().trash(id)),
  previewPostingUrl: (url) => unwrap(need().previewPostingUrl(url)),
  previewPostingPaste: (input) => unwrap(need().previewPostingPaste(input)),
  savePosting: (input) => unwrap(need().savePosting(input)),
  capturePage: (input) => unwrap(need().capturePage(input)),
  checkCareers: (input) => unwrap(need().checkCareers(input)),
  savePastedPage: (input) => unwrap(need().savePastedPage(input)),
  saveAnswer: (input) => unwrap(need().saveAnswer(input)),
  roleReport: (input) => unwrap(need().roleReport(input)),
  documentTree: () => unwrap(need().documentTree()),
  documentCoverItems: () => unwrap(need().documentCoverItems()),
  readVersion: (docId, number) => unwrap(need().readVersion(docId, number)),
  addVersion: (docId, input) => unwrap(need().addVersion(docId, input)),
  updateVersion: (docId, number, patch) => unwrap(need().updateVersion(docId, number, patch)),
  submitVersion: (docId, number) => unwrap(need().submitVersion(docId, number)),
  importFile: (docId, opts) => unwrap(need().importFile(docId, opts)),
  createDocumentFromFile: (opts) => unwrap(need().createDocumentFromFile(opts)),
  fileText: (docId, number, name) => unwrap(need().fileText(docId, number, name)),
  previewFile: (docId, number, name) => unwrap(need().previewFile(docId, number, name)),
  copyDocumentForPosting: (baseDocId, postingId, opts) => unwrap(need().copyDocumentForPosting(baseDocId, postingId, opts)),
  createApplication: (postingId) => unwrap(need().createApplication(postingId)),
  setApplicationStage: (id, stage, opts) => unwrap(need().setApplicationStage(id, stage, opts)),
  setPostingStatus: (postingId, status) => unwrap(need().setPostingStatus(postingId, status)),
  updateApplication: (id, patch, opts) => unwrap(need().updateApplication(id, patch, opts)),
  linkApplicationVersion: (id, docId, number) => unwrap(need().linkApplicationVersion(id, docId, number)),
  unlinkApplicationVersion: (id, versionId) => unwrap(need().unlinkApplicationVersion(id, versionId)),
  getSettings: () => unwrap(need().getSettings()),
  setSettings: (patch) => unwrap(need().setSettings(patch)),
  openExternal: (url) => unwrap(need().openExternal(url)),
  openLibraryFile: (rel) => unwrap(need().openLibraryFile(rel)),
  showLibrary: () => unwrap(need().showLibrary()),
  listDrafts: () => unwrap(need().listDrafts()),
  draftSummary: () => unwrap(need().draftSummary()),
  adoptDraft: (id, opts) => unwrap(need().adoptDraft(id, opts)),
  dismissDraft: (id) => unwrap(need().dismissDraft(id)),
  acceptInbox: (id, postingId) => unwrap(need().acceptInbox(id, postingId)),
  addInboxCandidate: (input) => unwrap(need().addInboxCandidate(input)),
  dismissInbox: (id) => unwrap(need().dismissInbox(id)),
  recentActivity: (limit) => unwrap(need().recentActivity(limit)),
  mcpSnippets: () => unwrap(need().mcpSnippets()),
  copySnippet: (key) => unwrap(need().copySnippet(key)),
  showTrash: () => unwrap(need().showTrash()),
  chooseLibrary: () => unwrap(need().chooseLibrary()),
  appReady: (info) => unwrap(need().appReady(info)),
  notionStatus: () => unwrap(need().notionStatus()),
  notionSetToken: (token) => unwrap(need().notionSetToken(token)),
  notionClearToken: () => unwrap(need().notionClearToken()),
  notionConnect: (url) => unwrap(need().notionConnect(url)),
  notionSaveSettings: (patch) => unwrap(need().notionSaveSettings(patch)),
  notionMappingReport: () => unwrap(need().notionMappingReport()),
  notionPreview: () => unwrap(need().notionPreview()),
  notionSync: (opts) => unwrap(need().notionSync(opts)),
  notionResetLinks: () => unwrap(need().notionResetLinks()),
  notionLinks: () => unwrap(need().notionLinks()),
  onNotionProgress: (cb) => (raw ? raw.onNotionProgress(cb) : () => {}),
  onLibraryChanged: (cb) => (raw ? raw.onLibraryChanged(cb) : () => {}),
};

// 파일을 바꾸는 호출은 시작과 끝 시각을 기억한다.
const WRITERS = ['create', 'update', 'trash', 'savePosting', 'capturePage', 'savePastedPage', 'saveAnswer', 'addVersion', 'updateVersion', 'submitVersion',
  'importFile', 'createDocumentFromFile', 'copyDocumentForPosting', 'createApplication', 'setApplicationStage', 'setPostingStatus', 'updateApplication', 'linkApplicationVersion', 'unlinkApplicationVersion',
  'adoptDraft', 'dismissDraft', 'acceptInbox', 'addInboxCandidate', 'dismissInbox', 'notionSync'];
for (const name of WRITERS) {
  const fn = api[name];
  api[name] = (...args) => { selfWrite.at = Date.now(); return fn(...args).finally(() => { selfWrite.at = Date.now(); }); };
}
