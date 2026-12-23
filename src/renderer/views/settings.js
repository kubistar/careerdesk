// 설정: 라이브러리 위치, AI 연결(스니펫·최근 MCP 로그·공개 범위), 수집, 연차 기준, 휴지통, 버전.
import { h } from '../ui/dom.js';
import { card, button, infoRow, field, textInput, textArea, errorBox, badge, table, confirmDialog } from '../ui/components.js';
import { api } from '../api.js';
import { formatDateTime, activityText, AI_VISIBILITY_LABELS } from '../ui/format.js';
import { notionCard } from './notionCard.js';

const SOURCE_LABELS = { argv: '실행 인자(--library)', env: '환경변수', config: '설정 파일', default: '기본 위치' };

export async function render(ctx) {
  const [info, config, snippets, logs] = await Promise.all([api.libraryInfo(), api.getSettings(), api.mcpSnippets(), api.recentActivity(30)]);
  const mcpLogs = logs.filter((l) => l.source === 'mcp').slice(0, 15);

  const libNote = h('div', { dataset: { role: 'library-change-note' } });
  const libraryCard = card('라이브러리 위치',
    h('dl', { class: 'info' },
      infoRow('폴더', h('span', { dataset: { role: 'library-path' } }, info.path)),
      infoRow('출처', SOURCE_LABELS[info.source] ?? info.source),
      infoRow('설정 파일', info.configPath)),
    h('p', { class: 'hint' }, info.source === 'default'
      ? '기본 위치는 이 컴퓨터에 로그인한 사용자 폴더 안입니다. 다른 사람이 설치하면 그 사람의 폴더에 따로 만들어지고, 노션 시크릿·AI 연결 안내도 그 컴퓨터 기준으로 다시 만들어집니다.'
      : '지정한 폴더를 쓰고 있습니다.'),
    h('p', { class: 'hint' }, 'OneDrive·iCloud 같은 동기화 폴더는 파일이 겹쳐 쓰일 수 있으니 피하세요.'),
    libNote,
    h('div', { class: 'row' },
      button('폴더 열기', { onClick: () => api.showLibrary().catch((e) => ctx.toast(e.message, 'error')) }),
      button('위치 변경…', { action: 'choose-library', onClick: async () => {
        if (!(await confirmDialog('라이브러리 폴더를 바꿉니다. 기존 파일은 옮기지 않으며, 다음 실행부터 앱과 AI 연결 모두 새 폴더를 씁니다. 계속할까요?', { okLabel: '폴더 고르기' }))) return;
        try {
          const r = await api.chooseLibrary();
          if (r) {
            ctx.toast(r.overridden ? '저장했습니다. 지금은 실행 인자/환경변수가 우선이라 그 값이 사라질 때 적용됩니다.' : '저장했습니다. 앱을 다시 켜면 적용됩니다.');
            libNote.replaceChildren(h('div', { class: 'warn-box' }, h('p', null, '다음 실행부터 앱과 AI 연결 모두 새 위치를 씁니다. 이미 켜져 있는 AI 연결(Claude Code·Claude Desktop 등)은 껐다 켜야 새 위치를 봅니다.')));
          }
        } catch (e) { ctx.toast(e.message, 'error'); }
      } }),
      button('휴지통 열기', { action: 'open-trash', onClick: () => api.showTrash().catch((e) => ctx.toast(e.message, 'error')) })));

  const snippetBlock = (key, title, text, note) => h('div', { class: 'snippet', dataset: { snippet: key } },
    h('div', { class: 'row between' }, h('strong', null, title), button('복사', { onClick: () => api.copySnippet(key).then(() => ctx.toast(`${title} 안내를 복사했습니다.`)).catch((e) => ctx.toast(e.message, 'error')) })),
    note ? h('p', { class: 'hint' }, note) : null,
    h('pre', { class: 'pre code' }, text));
  const connectCard = card('AI 연결',
    h('p', { class: 'muted' }, 'CareerDesk 는 앱 안에 AI 키를 두지 않습니다. 쓰는 AI 도구에 아래 안내를 등록하면, 그 도구가 이 라이브러리를 읽고 추천함·AI 초안에 "추가"만 할 수 있습니다. 삭제·수정은 할 수 없습니다.'),
    snippetBlock('claudeCode', 'Claude Code', snippets.claudeCode, '터미널에서 한 번 실행합니다.'),
    snippetBlock('claudeDesktop', 'Claude Desktop', snippets.claudeDesktop, 'claude_desktop_config.json 의 내용에 합칩니다.'),
    snippetBlock('codex', 'Codex', snippets.codex, '~/.codex/config.toml 에 붙여 넣습니다.'),
    snippets.devNode ? snippetBlock('devNode', '개발용 (node)', snippets.devNode, '앱 없이 소스로 실행할 때만 씁니다.') : null);

  const logCard = card('최근 MCP 로그', mcpLogs.length
    ? table(['시각', '내용', 'ID'], mcpLogs.map((l) => h('tr', { dataset: { logTool: l.tool } }, h('td', null, formatDateTime(l.at)), h('td', null, activityText(l)), h('td', { class: 'muted' }, l.ids.slice(0, 2).join(', ')))))
    : h('p', { class: 'muted' }, '아직 AI 도구가 사용된 기록이 없습니다. (본문은 기록하지 않고 도구 이름과 ID 만 남깁니다.)'));

  // ---- AI 공개 범위
  const vis = {};
  const visBox = h('div', { class: 'stack-tight' }, Object.entries(AI_VISIBILITY_LABELS).map(([k, label]) => {
    const box = h('input', { type: 'checkbox', checked: config.aiVisibility[k] !== false, dataset: { visibility: k } });
    vis[k] = box;
    return h('label', { class: 'kv' }, box, h('span', null, label));
  }));
  const visStatus = h('div');
  const visCard = card('AI 공개 범위',
    h('p', { class: 'muted' }, '체크를 끈 종류는 AI 가 읽으려 하면 "비공개 설정됨"으로만 보입니다. 서류(이력서·자소서)는 기본이 비공개입니다.'),
    visBox, visStatus,
    h('div', { class: 'row' }, button('저장', { variant: 'primary', action: 'save-visibility', onClick: async () => {
      visStatus.replaceChildren();
      try {
        await api.setSettings({ aiVisibility: Object.fromEntries(Object.entries(vis).map(([k, el]) => [k, el.checked])) });
        ctx.toast('공개 범위를 저장했습니다. AI 도구의 다음 요청부터 적용됩니다.');
      } catch (e) { visStatus.replaceChildren(errorBox(e.message)); }
    } })));

  // ---- 수집
  const interval = textInput(String(config.crawl.minIntervalSec), { type: 'number' });
  interval.min = '1'; interval.max = '600';
  const blocked = textArea(config.crawl.blockedHosts.join('\n'), { rows: 4, placeholder: 'linkedin.com' });
  const crawlStatus = h('div');
  const crawlCard = card('수집',
    h('p', { class: 'muted' }, '공고·홈페이지 수집은 사용자가 누르거나 AI 가 요청할 때만 하고, 같은 사이트에는 아래 간격을 둡니다. robots.txt 를 지킵니다.'),
    field('같은 사이트 요청 간격 (초)', interval),
    field('자동 수집하지 않는 사이트 (한 줄에 하나)', blocked, '여기 적은 사이트는 "붙여넣기로 저장하세요"라고 안내합니다.'),
    crawlStatus,
    h('div', { class: 'row' }, button('저장', { variant: 'primary', action: 'save-crawl', onClick: async () => {
      crawlStatus.replaceChildren();
      try {
        const n = Number(interval.value);
        if (!Number.isFinite(n) || n < 1 || n > 600) throw new Error('요청 간격은 1~600초 사이로 입력하세요.');
        await api.setSettings({ crawl: { minIntervalSec: n, blockedHosts: blocked.value.split('\n').map((s) => s.trim()).filter(Boolean) } });
        ctx.toast('수집 설정을 저장했습니다.');
      } catch (e) { crawlStatus.replaceChildren(errorBox(e.message)); }
    } })));

  // ---- 연차 기준
  const lb = config.levelBoundaries;
  const e0 = textInput(String(lb.entryMaxYears), { type: 'number' });
  const e1 = textInput(String(lb.juniorMaxYears), { type: 'number' });
  const e2 = textInput(String(lb.midMaxYears), { type: 'number' });
  const lbStatus = h('div');
  const levelCard = card('연차 기준',
    h('p', { class: 'muted' }, '경력 연수로 연차를 나누는 경계입니다. 기본: 신입 0년, 주니어 1~3년, 미들 4~7년, 시니어 8년 이상. 앞으로 새로 저장하는 공고부터 적용됩니다.'),
    h('div', { class: 'grid3' }, field('신입 (이하, 년)', e0), field('주니어 (이하, 년)', e1), field('미들 (이하, 년)', e2)),
    lbStatus,
    h('div', { class: 'row' }, button('저장', { variant: 'primary', action: 'save-levels', onClick: async () => {
      lbStatus.replaceChildren();
      try {
        const a = Number(e0.value), b = Number(e1.value), c = Number(e2.value);
        if (![a, b, c].every((x) => Number.isInteger(x) && x >= 0 && x <= 50) || !(a <= b && b <= c)) throw new Error('0 이상의 정수로, 신입 ≤ 주니어 ≤ 미들 순서가 되게 입력하세요.');
        await api.setSettings({ levelBoundaries: { entryMaxYears: a, juniorMaxYears: b, midMaxYears: c } });
        ctx.toast('연차 기준을 저장했습니다.');
      } catch (e) { lbStatus.replaceChildren(errorBox(e.message)); }
    } })));

  let notion = null;
  try { notion = await notionCard(ctx); } catch (e) { notion = card('노션 연동', errorBox(e.message)); }

  const versionCard = card('버전 정보', h('dl', { class: 'info' }, infoRow('앱 버전', info.version), infoRow('운영체제', info.platform)),
    h('p', { class: 'hint' }, badge('텔레메트리 없음'), ' 이 앱은 사용 기록을 밖으로 보내지 않습니다.'));

  return { title: '설정', sub: '라이브러리 위치와 AI 연결을 설정합니다.', node: h('div', { class: 'stack' }, libraryCard, connectCard, logCard, visCard, crawlCard, levelCard, notion, versionCard) };
}
