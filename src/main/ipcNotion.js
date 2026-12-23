// 노션 연동 IPC. ipc.js 의 secure() 래퍼를 받아 쓴다(발신 프레임 검사는 거기서 한다).
// 토큰은 쓰기·지우기만 가능하고, 어떤 채널도 토큰을 돌려주지 않는다.
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

export function registerNotionIpc({ secure, notion }) {
  secure('notion:status', async () => notion.status());
  secure('notion:setToken', async (token) => {
    if (typeof token !== 'string' || token.length > 1000) throw new Error('시크릿이 올바르지 않습니다.');
    return notion.setToken(token);
  });
  secure('notion:clearToken', async () => notion.clearToken());
  secure('notion:connect', async (url) => {
    if (typeof url !== 'string' || url.length > 2000) throw new Error('주소가 올바르지 않습니다.');
    return notion.connect(url);
  });
  secure('notion:saveSettings', async (patch) => {
    if (!isPlainObject(patch) || JSON.stringify(patch).length > 20_000) throw new Error('설정이 올바르지 않습니다.');
    return notion.saveSettings(patch);
  });
  secure('notion:mappingReport', async () => notion.mappingReport());
  secure('notion:preview', async () => notion.runPreview());
  secure('notion:sync', async (opts) => {
    if (opts !== undefined && !isPlainObject(opts)) throw new Error('옵션이 올바르지 않습니다.');
    return notion.runSync(opts?.resolutions);
  });
  secure('notion:resetLinks', async () => notion.resetLinks());
  secure('notion:links', async () => notion.links());
}
