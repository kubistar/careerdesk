'use strict';
// sandbox 전제의 preload: 고정된 함수만 window.api 로 노출한다. 임의 채널 invoke 는 노출하지 않는다.
const { contextBridge, ipcRenderer } = require('electron');

const call = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('api', Object.freeze({
  libraryInfo: call('library:info'),
  list: call('entity:list'),
  get: call('entity:get'),
  create: call('entity:create'),
  update: call('entity:update'),
  trash: call('entity:trash'),
  previewPostingUrl: call('posting:previewUrl'),
  previewPostingPaste: call('posting:previewPaste'),
  savePosting: call('posting:save'),
  capturePage: call('company:capturePage'),
  checkCareers: call('company:checkCareers'),
  savePastedPage: call('company:savePastedPage'),
  saveAnswer: call('company:saveAnswer'),
  roleReport: call('role:report'),
  documentTree: call('document:tree'),
  documentCoverItems: call('document:coverItems'),
  readVersion: call('document:readVersion'),
  addVersion: call('document:addVersion'),
  updateVersion: call('document:updateVersion'),
  submitVersion: call('document:submitVersion'),
  importFile: call('document:importFile'),
  createDocumentFromFile: call('document:createFromFile'),
  fileText: call('document:fileText'),
  previewFile: call('document:previewFile'),
  copyDocumentForPosting: call('document:copyForPosting'),
  createApplication: call('application:create'),
  setApplicationStage: call('application:setStage'),
  setPostingStatus: call('application:setStatus'),
  updateApplication: call('application:update'),
  linkApplicationVersion: call('application:linkVersion'),
  unlinkApplicationVersion: call('application:unlinkVersion'),
  getSettings: call('settings:get'),
  setSettings: call('settings:set'),
  openExternal: call('shell:openExternal'),
  openLibraryFile: call('shell:openLibraryFile'),
  showLibrary: call('shell:showLibrary'),
  listDrafts: call('drafts:list'),
  draftSummary: call('drafts:summary'),
  adoptDraft: call('draft:adopt'),
  dismissDraft: call('draft:dismiss'),
  acceptInbox: call('inbox:accept'),
  dismissInbox: call('inbox:dismiss'),
  addInboxCandidate: call('inbox:addCandidate'),
  recentActivity: call('activity:recent'),
  mcpSnippets: call('mcp:snippets'),
  copySnippet: call('mcp:copySnippet'),
  showTrash: call('shell:showTrash'),
  chooseLibrary: call('settings:chooseLibrary'),
  appReady: call('app:ready'),
  notionStatus: call('notion:status'),
  notionSetToken: call('notion:setToken'),
  notionClearToken: call('notion:clearToken'),
  notionConnect: call('notion:connect'),
  notionSaveSettings: call('notion:saveSettings'),
  notionMappingReport: call('notion:mappingReport'),
  notionPreview: call('notion:preview'),
  notionSync: call('notion:sync'),
  notionResetLinks: call('notion:resetLinks'),
  notionLinks: call('notion:links'),
  onNotionProgress: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const handler = (_e, payload) => cb(payload);
    ipcRenderer.on('notion:progress', handler);
    return () => ipcRenderer.removeListener('notion:progress', handler);
  },
  onLibraryChanged: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const handler = (_e, payload) => cb(payload);
    ipcRenderer.on('library:changed', handler);
    return () => ipcRenderer.removeListener('library:changed', handler);
  },
}));
