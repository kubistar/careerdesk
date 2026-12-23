// 해시 라우터 + 사이드바 + 화면 연결. 화면은 views/ 에서 동적으로 불러온다.
import { h, replaceChildren } from './ui/dom.js';
import { pageHeader, card, emptyState, button, toast, errorBox } from './ui/components.js';
import { api, msSinceSelfWrite } from './api.js';
import { decideRefresh } from './ui/refreshPolicy.js';

const ROUTES = [
  { path: '/dashboard', label: '대시보드', icon: '◧', sub: '다가오는 마감과 지원 현황을 한눈에 봅니다.', view: () => import('./views/dashboard.js') },
  { path: '/postings', label: '공고', icon: '▤', sub: '채용 공고를 모으고 직무별로 비교합니다.', view: () => import('./views/postings.js') },
  { path: '/companies', label: '기업', icon: '▥', sub: '회사 홈페이지를 근거로 기업분석을 정리합니다.', view: () => import('./views/companies.js') },
  { path: '/experiences', label: '경험', icon: '✎', sub: '내 경험을 STAR 형식으로 정리합니다.', view: () => import('./views/experiences.js') },
  { path: '/interview', label: '면접', icon: '☰', sub: '면접 질문과 답변을 준비하고 연습합니다.', view: () => import('./views/interview.js') },
  { path: '/documents', label: '서류', icon: '❏', sub: '이력서·자소서 버전과 지원 현황을 관리합니다.', view: () => import('./views/documents.js') },
  { path: '/inbox', label: '추천함', icon: '✉', sub: 'AI가 찾아온 공고와 초안을 검토합니다.', view: () => import('./views/inbox.js') },
  { path: '/settings', label: '설정', icon: '⚙', sub: '라이브러리 위치와 AI 연결을 설정합니다.', view: () => import('./views/settings.js') },
];

const appEl = document.getElementById('app');
const main = h('main', { class: 'content', id: 'content' });
const nav = h('nav', { class: 'sidebar-nav', 'aria-label': '메뉴' });

/** "#/companies/cmp_x/pages" → {route, segments:['cmp_x','pages']} */
function parseHash() {
  const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map((s) => decodeURIComponent(s));
  const route = ROUTES.find((r) => r.path === `/${parts[0]}`) ?? ROUTES[0];
  return { route, segments: parts[0] === route.path.slice(1) ? parts.slice(1) : [] };
}

function renderNav(route) {
  replaceChildren(nav, ROUTES.map((r) => h('a', {
    class: `nav-item${r.path === route.path ? ' active' : ''}`,
    href: `#${r.path}`,
    'data-route': `#${r.path}`,
    'aria-current': r.path === route.path ? 'page' : null,
  }, h('span', { class: 'nav-icon', 'aria-hidden': 'true' }, r.icon), h('span', { class: 'nav-label' }, r.label),
  r.path === '/inbox' ? h('span', { class: 'nav-badge', dataset: { role: 'inbox-badge' }, hidden: true }) : null)));
  updateBadge();
}

// ---------------------------------------------------------------- 사이드바 뱃지 (추천함 새 항목 + 검토 대기 초안)
let badgeInfo = { inboxNew: 0, drafts: 0 };
function updateBadge() {
  const el = nav.querySelector('[data-role="inbox-badge"]');
  if (!el) return;
  const n = badgeInfo.inboxNew + badgeInfo.drafts;
  el.textContent = String(n);
  el.hidden = n === 0;
  el.title = `추천 ${badgeInfo.inboxNew}건 · AI 초안 ${badgeInfo.drafts}건`;
}
async function refreshBadge() {
  if (!api.available) return;
  try { badgeInfo = await api.draftSummary(); updateBadge(); } catch (e) { console.error('[뱃지]', e.message); }
}

const ctx = {
  navigate: (hash) => { location.hash = hash; },
  toast,
  api,
  /** 현재 화면을 다시 그린다. */
  refresh: () => renderRoute(),
};

// 화면별로 "이 종류가 바뀌면 다시 불러온다". null 이면 아무 변경에나, [] 이면 다시 불러오지 않는다.
const WATCH_KINDS = {
  '/dashboard': null,
  '/postings': ['posting', 'postingAnalysis', 'role', 'company', 'application', 'experience'],
  '/companies': ['company', 'companyPage', 'companyAnswer', 'posting', 'application', 'interviewQuestion'],
  '/experiences': ['experience', 'company', 'posting', 'interviewQuestion'],
  '/interview': ['interviewQuestion', 'experience', 'company', 'posting'],
  '/documents': ['document', 'application', 'posting', 'experience'],
  '/inbox': null,
  '/settings': [],
};

let dirty = false; // 이 화면에서 사용자가 입력을 시작했는지
let renderSeq = 0;
async function renderRoute({ keepScroll = false } = {}) {
  const seq = ++renderSeq;
  dirty = false;
  const prevScroll = main.scrollTop;
  const hash = location.hash || `#${ROUTES[0].path}`;
  const { route, segments } = parseHash();
  renderNav(route);
  main.dataset.route = hash;
  main.dataset.state = 'loading';
  let result;
  try {
    if (route.view) result = await (await route.view()).render({ ...ctx, segments, hash });
    else result = { node: card(null, emptyState(`${route.label} 화면은 준비 중입니다.`)) };
  } catch (e) {
    console.error('[화면 오류]', hash, e);
    result = { title: route.label, node: errorBox('화면을 불러오지 못했습니다.', [e.message]) };
    if (seq === renderSeq) main.dataset.state = 'error';
  }
  if (seq !== renderSeq) return; // 그 사이 다른 화면으로 이동함
  replaceChildren(main, pageHeader(result.title ?? route.label, result.sub ?? route.sub, result.actions), result.node);
  main.scrollTop = keepScroll ? prevScroll : 0;
  if (main.dataset.state !== 'error') main.dataset.state = 'ready';
}

replaceChildren(appEl,
  h('aside', { class: 'sidebar' },
    h('div', { class: 'brand' }, h('span', { class: 'brand-mark', 'aria-hidden': 'true' }, 'C'), h('span', { class: 'brand-name' }, 'CareerDesk')),
    nav,
    h('div', { class: 'sidebar-foot' },
      button('새로고침', { action: 'refresh-library', title: '폴더의 최신 내용을 다시 불러옵니다', onClick: () => { refreshBadge(); renderRoute({ keepScroll: true }); } }),
      h('p', null, '내 컴퓨터 폴더에 저장됩니다'))),
  main);

// 편집 시작 감지: 필터 줄(.filters) 밖의 입력이면 "편집 중"으로 본다.
main.addEventListener('input', (e) => { if (!e.target.closest?.('.filters, [data-no-dirty]')) dirty = true; });
main.addEventListener('change', (e) => { if (!e.target.closest?.('.filters, [data-no-dirty]')) dirty = true; });
// 클릭으로 하는 편집(문항 삭제, 성과 행 추가·삭제 등)도 "편집 중"으로 본다. 필터 줄 밖에 입력칸(input·textarea·select)이 있는 화면
// (= 편집기 화면)에서 버튼을 누르면 편집 중으로 표시한다. 저장 후 화면을 다시 그리면 표시가 풀린다.
// 클릭 처리기가 버튼을 화면에서 떼어 내기 전에 보려고 capture 단계에서 확인한다.
const EDIT_SKIP = '.filters, [data-no-dirty], .page-header';
main.addEventListener('click', (e) => {
  const btn = e.target.closest?.('button');
  if (!btn || btn.closest(EDIT_SKIP)) return;
  if ([...main.querySelectorAll('input, textarea, select')].some((el) => !el.closest(EDIT_SKIP))) dirty = true;
}, true);

function showChangedBanner(protectedView = false) {
  if (main.querySelector('.changed-banner')) return;
  main.prepend(h('div', { class: 'changed-banner', role: 'status', dataset: { role: 'changed-banner' } },
    h('span', null, protectedView ? '다른 곳에서 바뀌었습니다. 지금 화면은 그대로 두었습니다. 새로고침하면 처음부터 다시 시작합니다.' : '다른 곳에서 바뀌었습니다. 편집 중인 내용은 그대로 두었습니다.'),
    button('새로고침', { onClick: () => { refreshBadge(); renderRoute({ keepScroll: true }); } })));
}

let changeTimer = null;
const pendingKinds = new Set();
function onLibraryChanged(payload) {
  for (const k of Array.isArray(payload?.kinds) ? payload.kinds : []) pendingKinds.add(k);
  clearTimeout(changeTimer);
  changeTimer = setTimeout(() => {
    const kinds = [...pendingKinds];
    pendingKinds.clear();
    refreshBadge();
    const { route } = parseHash();
    // 연습 화면·공고 편집·회사 홈페이지 본문 보기는 data-no-auto-refresh 로 표시한다. 자동 새로고침 대신 띠만 보인다.
    const protectedView = Boolean(main.querySelector('[data-no-auto-refresh]'));
    const action = decideRefresh({
      watch: WATCH_KINDS[route.path], kinds, dirty, protectedView,
      modalOpen: Boolean(document.querySelector('.modal-overlay')), msSinceSelfWrite: msSinceSelfWrite(),
    });
    if (action === 'banner') showChangedBanner(protectedView && !dirty);
    else if (action === 'render') renderRoute({ keepScroll: true });
  }, 50);
}
api.onLibraryChanged(onLibraryChanged);

window.addEventListener('hashchange', renderRoute);
window.addEventListener('unhandledrejection', (e) => console.error('[처리되지 않은 오류]', e.reason));
if (!location.hash) location.hash = ROUTES[0].path;
await renderRoute();
refreshBadge();

if (api.available) {
  // 스모크 확인용: 화면 모듈이 실제로 실행되어 첫 화면을 그렸다는 신호.
  api.appReady({ moduleLoaded: true, route: location.hash }).catch(() => {});
}
