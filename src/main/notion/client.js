// 노션 공식 REST API 클라이언트. main 프로세스에서만 쓴다(렌더러·MCP 는 노션을 직접 부르지 않는다).
// - 호스트는 api.notion.com 으로 고정. 리다이렉트는 따라가지 않는다(토큰이 다른 주소로 새지 않게).
// - 평균 초당 3회 이하로 간격을 두고, 429 는 Retry-After 를 지켜 다시 시도한다.
// - 토큰은 요청 때마다 getToken() 으로 받아 헤더에만 쓰고, 오류 메시지에서는 지운다.
const API_ORIGIN = 'https://api.notion.com';
export const NOTION_VERSION = '2025-09-03';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_RESPONSE_BYTES = 20_000_000;
const sleepDefault = (ms) => new Promise((r) => setTimeout(r, ms));

export class NotionError extends Error {
  constructor(message, { code = 'NOTION_ERROR', status = 0 } = {}) {
    super(message);
    this.name = 'NotionError';
    this.code = code;
    this.status = status;
  }
}

/** 문자열에서 토큰처럼 보이는 것을 지운다. */
export function redactSecrets(text, token) {
  let s = String(text ?? '');
  if (token) s = s.split(token).join('[토큰]');
  return s.replace(/\b(secret_|ntn_)[A-Za-z0-9]+/g, '[토큰]');
}

/** 노션 주소 또는 ID 문자열에서 32자리 ID 를 뽑아 8-4-4-4-12 형태로. 못 찾으면 null. */
export function extractNotionId(input) {
  const s = String(input ?? '').trim();
  if (!s || s.length > 2000) return null;
  let target = s;
  if (/^https?:\/\//i.test(s)) {
    let u;
    try { u = new URL(s); } catch { return null; }
    if (u.protocol !== 'https:' || !/(^|\.)notion\.(so|com|site)$/.test(u.hostname)) return null;
    target = decodeURIComponent(u.pathname); // ?v=(보기 ID)는 쓰지 않는다
  }
  const m = [...target.matchAll(/([0-9a-fA-F]{8})-?([0-9a-fA-F]{4})-?([0-9a-fA-F]{4})-?([0-9a-fA-F]{4})-?([0-9a-fA-F]{12})/g)].pop();
  if (!m) return null;
  return `${m[1]}-${m[2]}-${m[3]}-${m[4]}-${m[5]}`.toLowerCase();
}

/** 응답 본문을 바이트 상한까지만 읽는다: content-length 가 상한을 넘으면 바로 거부, 스트림은 상한에 닿으면 끊는다. */
async function readLimited(res, max = MAX_RESPONSE_BYTES) {
  const tooLarge = () => new NotionError('노션 응답이 너무 큽니다.', { code: 'TOO_LARGE' });
  const len = Number(res.headers.get('content-length'));
  if (Number.isFinite(len) && len > max) { try { await res.body?.cancel(); } catch { /* 무시 */ } throw tooLarge(); }
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) { await reader.cancel().catch(() => {}); throw tooLarge(); }
      chunks.push(value);
    }
  } catch (e) {
    if (e instanceof NotionError) throw e;
    return '';
  }
  return Buffer.concat(chunks).toString('utf8');
}

const checkId = (id) => {
  if (typeof id !== 'string' || !UUID_RE.test(id)) throw new NotionError('노션 ID 형식이 올바르지 않습니다.', { code: 'BAD_ID' });
  return id;
};

const STATUS_MESSAGES = {
  401: '노션 토큰이 올바르지 않거나 만료됐습니다. 시크릿을 다시 붙여 넣으세요.',
  403: '이 통합에 권한이 없습니다. 노션 페이지(또는 DB) 오른쪽 위 ··· → 연결에서 통합을 추가했는지 확인하세요.',
  404: '노션에서 찾을 수 없습니다. 주소가 맞는지, 그 페이지(또는 DB) 오른쪽 위 ··· → 연결에 통합을 추가했는지 확인하세요.',
  409: '노션에서 충돌이 났습니다. 잠시 뒤 다시 시도하세요.',
  429: '노션 요청이 너무 많아 잠시 제한됐습니다. 잠시 뒤 다시 시도하세요.',
};

/**
 * getToken: () => string|Promise<string>. 앱 실행 경로에서는 baseUrl 을 넘기지 않는다.
 * testBaseUrl: 테스트 전용. 127.0.0.1/localhost 의 http 주소만 받아들이고, 그 밖의 값은 무시하고 고정 호스트를 쓴다.
 */
export function createNotionClient({
  getToken, fetchImpl = globalThis.fetch, testBaseUrl, minIntervalMs = 350, timeoutMs = 30_000, maxRetries = 5,
  sleep = sleepDefault, now = () => Date.now(),
} = {}) {
  if (typeof getToken !== 'function') throw new Error('getToken 이 필요합니다.');
  let origin = API_ORIGIN;
  if (testBaseUrl) {
    try {
      const u = new URL(testBaseUrl);
      if (u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) origin = u.origin;
    } catch { /* 무시: 고정 호스트 사용 */ }
  }
  let chain = Promise.resolve();
  let lastAt = 0;

  // 요청을 한 줄로 세워 간격을 지킨다.
  const gate = () => {
    const run = chain.then(async () => {
      const wait = lastAt + minIntervalMs - now();
      if (wait > 0) await sleep(wait);
      lastAt = now();
    });
    chain = run.catch(() => {});
    return run;
  };

  async function request(method, path, body, { retryServerErrors = false } = {}) {
    const token = await getToken();
    if (!token) throw new NotionError('노션 토큰이 저장돼 있지 않습니다.', { code: 'NO_TOKEN' });
    const safe = (t) => redactSecrets(t, token);
    for (let attempt = 0; ; attempt++) {
      await gate();
      let res;
      try {
        res = await fetchImpl(`${origin}/v1${path}`, {
          method, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs),
          headers: {
            Authorization: `Bearer ${token}`, 'Notion-Version': NOTION_VERSION, 'Content-Type': 'application/json', Accept: 'application/json',
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
      } catch (e) {
        if (e?.name === 'TimeoutError' || e?.name === 'AbortError') throw new NotionError('노션 응답이 너무 늦습니다(시간 초과).', { code: 'TIMEOUT' });
        throw new NotionError(`노션에 연결하지 못했습니다: ${safe(e?.cause?.code ?? e?.message ?? e).slice(0, 200)}`, { code: 'NETWORK' });
      }
      if (res.status >= 300 && res.status < 400) {
        throw new NotionError('노션이 다른 주소로 보내려 해서 중단했습니다.', { code: 'REDIRECT', status: res.status });
      }
      if (res.status === 429) {
        if (attempt >= maxRetries) throw new NotionError(STATUS_MESSAGES[429], { code: 'RATE_LIMITED', status: 429 });
        const ra = Number(res.headers.get('retry-after'));
        const waitMs = Math.min(60_000, Math.max(500, Number.isFinite(ra) && ra > 0 ? ra * 1000 : 2000 * (attempt + 1)));
        await sleep(waitMs);
        continue;
      }
      if (res.status >= 500 && retryServerErrors && attempt < 2) {
        await sleep(1000 * (attempt + 1));
        continue;
      }
      const text = await readLimited(res);
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch { json = null; }
      if (!res.ok) {
        const code = typeof json?.code === 'string' ? json.code : 'HTTP_ERROR';
        const base = STATUS_MESSAGES[res.status] ?? `노션 오류 (${res.status})`;
        const detail = typeof json?.message === 'string' && res.status !== 401 ? ` — ${safe(json.message).slice(0, 200)}` : '';
        throw new NotionError(`${base}${res.status === 400 ? detail : ''}`, { code, status: res.status });
      }
      if (json === null) throw new NotionError('노션 응답을 해석하지 못했습니다.', { code: 'BAD_RESPONSE', status: res.status });
      return json;
    }
  }

  return {
    retrieveDatabase: async (id) => request('GET', `/databases/${checkId(id)}`, undefined, { retryServerErrors: true }),
    retrieveDataSource: async (id) => request('GET', `/data_sources/${checkId(id)}`, undefined, { retryServerErrors: true }),
    retrievePage: async (id) => request('GET', `/pages/${checkId(id)}`, undefined, { retryServerErrors: true }),
    /** 블록(페이지)의 바로 아래 자식 블록들(100개씩, 최대 maxPages 번). 읽기만 한다. */
    async listChildren(blockId, { maxPages = 5 } = {}) {
      checkId(blockId);
      const out = [];
      let cursor;
      for (let i = 0; i < maxPages; i++) {
        const q = `page_size=100${cursor ? `&start_cursor=${encodeURIComponent(cursor)}` : ''}`;
        const r = await request('GET', `/blocks/${blockId}/children?${q}`, undefined, { retryServerErrors: true });
        if (!Array.isArray(r.results)) throw new NotionError('노션 응답 형식이 예상과 다릅니다.', { code: 'BAD_RESPONSE' });
        out.push(...r.results);
        if (!r.has_more || typeof r.next_cursor !== 'string') break;
        cursor = r.next_cursor;
      }
      return out;
    },
    /** 데이터 소스의 모든 행(100개씩 나눠서). */
    async queryAll(dataSourceId, { maxPages = 500, onProgress } = {}) {
      checkId(dataSourceId);
      const out = [];
      let cursor;
      for (let i = 0; i < maxPages; i++) {
        const r = await request('POST', `/data_sources/${dataSourceId}/query`, { page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) }, { retryServerErrors: true });
        if (!Array.isArray(r.results)) throw new NotionError('노션 응답 형식이 예상과 다릅니다.', { code: 'BAD_RESPONSE' });
        out.push(...r.results);
        try { onProgress?.({ phase: 'read', done: out.length }); } catch { /* 표시용 */ }
        if (!r.has_more || !r.next_cursor) return out;
        cursor = r.next_cursor;
      }
      throw new NotionError('행이 너무 많아 끝까지 읽지 못했습니다.', { code: 'TOO_MANY' });
    },
    createPage: async (dataSourceId, properties) => request('POST', '/pages', { parent: { type: 'data_source_id', data_source_id: checkId(dataSourceId) }, properties }),
    updatePage: async (pageId, properties) => request('PATCH', `/pages/${checkId(pageId)}`, { properties }),
  };
}
