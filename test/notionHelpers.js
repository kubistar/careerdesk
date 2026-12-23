// 노션 테스트 공용: 가짜 노션 페이지·가짜 client(메모리). 외부 네트워크를 쓰지 않는다.
import { DEFAULT_MAPPING } from '../src/core/notionSync.js';

export const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export const SCHEMA_TYPES = {
  공고명: 'title', 회사: 'rich_text', 공고링크: 'url', 마감일: 'date', 지원일: 'date', 면접일: 'date', 메모: 'rich_text', 지원상태: 'status',
  출처: 'select', 상태메시지: 'formula',
};

const rt = (s) => ({ type: 'rich_text', rich_text: s ? [{ plain_text: s }] : [] });
const dt = (s) => ({ type: 'date', date: s ? { start: s } : null });

/** o: {title, company, url, deadline, applied, interview, memo, status} */
export function notionPage(n, o = {}) {
  return {
    id: uid(n), url: `https://www.notion.so/Page-${uid(n).replace(/-/g, '')}`, archived: false, in_trash: false,
    properties: {
      공고명: { type: 'title', title: o.title ? [{ plain_text: o.title }] : [] },
      회사: rt(o.company), 공고링크: { type: 'url', url: o.url ?? null }, 마감일: dt(o.deadline), 지원일: dt(o.applied), 면접일: dt(o.interview),
      메모: rt(o.memo), 지원상태: { type: 'status', status: o.status ? { name: o.status } : null },
    },
  };
}

// 쓰기 모양(properties 조각) → 읽기 모양
function toReadShape(prop) {
  if ('title' in prop) return { type: 'title', title: prop.title.map((t) => ({ plain_text: t.text.content })) };
  if ('rich_text' in prop) return { type: 'rich_text', rich_text: prop.rich_text.map((t) => ({ plain_text: t.text.content })) };
  if ('url' in prop) return { type: 'url', url: prop.url };
  if ('date' in prop) return { type: 'date', date: prop.date };
  if ('status' in prop) return { type: 'status', status: prop.status };
  if ('select' in prop) return { type: 'select', select: prop.select };
  throw new Error('알 수 없는 속성 모양');
}

export function fakeClient(initialPages = []) {
  const pages = new Map(initialPages.map((p) => [p.id, structuredClone(p)]));
  let seq = 1000;
  const calls = { query: 0, create: [], update: [] };
  return {
    pages, calls,
    async queryAll() { calls.query++; return [...pages.values()].filter((p) => !p.archived && !p.in_trash).map((p) => structuredClone(p)); },
    async createPage(_ds, properties) {
      const id = uid(++seq);
      const p = { id, url: `https://www.notion.so/New-${id.replace(/-/g, '')}`, archived: false, in_trash: false, properties: {} };
      for (const [k, v] of Object.entries(properties)) p.properties[k] = toReadShape(v);
      pages.set(id, p);
      calls.create.push(properties);
      return structuredClone(p);
    },
    async updatePage(id, properties) {
      const p = pages.get(id);
      if (!p) throw new Error('없는 페이지');
      for (const [k, v] of Object.entries(properties)) p.properties[k] = toReadShape(v);
      calls.update.push({ id, properties });
      return structuredClone(p);
    },
  };
}

export const settings = (over = {}) => ({ mapping: { ...DEFAULT_MAPPING }, scope: 'exclude_closed', pushNew: true, ...over });
