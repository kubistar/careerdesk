// 직무 비교 보고서: 연도×연차 공고 수, 키워드 빈도, 연차별 업무 줄. 순수 함수.
export const LEVELS = ['entry', 'junior', 'mid', 'senior'];
export const LEVEL_LABELS = { entry: '신입', junior: '주니어', mid: '미들', senior: '시니어', unknown: '미정' };

const normLine = (s) => String(s).toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * postings: [{id, data}] (list() 결과 모양) 또는 데이터 객체 배열.
 * 반환: {roleId, years:[...내림차순], table, gaps, keywords, duties, totals}
 */
export function buildRoleReport({ postings, roleId, years = 5, now = new Date() }) {
  const thisYear = now.getFullYear();
  const yearList = Array.from({ length: Math.max(1, Math.min(10, years)) }, (_, i) => thisYear - i);
  const rows = (postings ?? [])
    .map((p) => ({ id: p.id, ...(p.data ?? p) }))
    .filter((p) => p.roleId === roleId);

  const table = {};
  for (const y of yearList) {
    table[y] = {};
    for (const l of [...LEVELS, 'unknown']) table[y][l] = { total: 0, target: 0, competitor: 0, reference: 0, ids: [] };
  }
  const keywords = new Map();
  const duties = Object.fromEntries([...LEVELS, 'unknown'].map((l) => [l, new Map()]));
  const inRange = [];
  let outOfRange = 0;

  for (const p of rows) {
    const y = Number(p.year);
    if (!table[y]) { outOfRange++; continue; }
    const lvl = LEVELS.includes(p.level) ? p.level : 'unknown';
    const cell = table[y][lvl];
    cell.total++;
    if (cell[p.relation] !== undefined) cell[p.relation]++;
    cell.ids.push(p.id);
    inRange.push({ ...p, lvl });

    for (const k of new Set((p.keywords ?? []).map((x) => String(x).toLowerCase().trim()).filter(Boolean))) {
      if (!keywords.has(k)) keywords.set(k, { keyword: k, total: 0, entry: 0, junior: 0, mid: 0, senior: 0, unknown: 0 });
      const e = keywords.get(k);
      e.total++;
      e[lvl]++;
    }
    for (const line of p.duties ?? []) {
      const key = normLine(line);
      if (!key) continue;
      const m = duties[lvl];
      if (!m.has(key)) m.set(key, { line: String(line).trim(), count: 0, postingIds: [] });
      const e = m.get(key);
      e.count++;
      if (e.postingIds.length < 20 && !e.postingIds.includes(p.id)) e.postingIds.push(p.id);
    }
  }

  const gaps = [];
  for (const y of yearList) for (const l of LEVELS) if (table[y][l].total === 0) gaps.push({ year: y, level: l });

  const dutiesOut = {};
  for (const l of Object.keys(duties)) {
    dutiesOut[l] = [...duties[l].values()].sort((a, b) => b.count - a.count);
  }
  const keywordList = [...keywords.values()].sort((a, b) => b.total - a.total || a.keyword.localeCompare(b.keyword)).slice(0, 60);

  return {
    roleId,
    years: yearList,
    table,
    gaps,
    keywords: keywordList,
    duties: dutiesOut,
    totals: { postings: inRange.length, outOfRange, byLevel: Object.fromEntries([...LEVELS, 'unknown'].map((l) => [l, inRange.filter((p) => p.lvl === l).length])) },
  };
}
