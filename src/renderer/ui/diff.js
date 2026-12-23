// 버전 비교용 diff (순수 함수, DOM 없음). 줄 단위로 맞춘 뒤, 바뀐 줄끼리는 어절 단위로 다시 비교한다.

/**
 * Myers 알고리즘으로 두 배열의 최소 편집을 구한다. 반환: [{op:'eq'|'del'|'ins', a?, b?}] (a·b 는 원소).
 * maxD 를 넘게 다르면 null (너무 달라서 비교 비용이 큰 경우: 호출하는 쪽이 통째로 바뀜으로 처리).
 */
export function diffArrays(a, b, { maxD = 4000 } = {}) {
  const n = a.length; const m = b.length;
  const max = Math.min(n + m, maxD);
  const off = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace = []; // 단계마다 v 중 쓰는 구간 [-(d+1), d+1] 만 남겨 메모리를 줄인다
  let found = -1;
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice(off - d - 1, off + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) { x++; y++; }
      v[off + k] = x;
      if (x >= n && y >= m) { found = d; break; }
    }
    if (found >= 0) break;
  }
  if (found < 0) return null;
  // 뒤에서부터 되짚는다.
  const out = [];
  let x = n; let y = m;
  for (let d = found; d > 0; d--) {
    const pv = trace[d];
    const at = (kk) => pv[kk + d + 1];
    const k = x - y;
    const prevK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const prevX = at(prevK);
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) { out.push({ op: 'eq', a: a[x - 1], b: b[y - 1] }); x--; y--; }
    if (x === prevX) out.push({ op: 'ins', b: b[prevY] });
    else out.push({ op: 'del', a: a[prevX] });
    x = prevX; y = prevY;
  }
  while (x > 0 && y > 0) { out.push({ op: 'eq', a: a[x - 1], b: b[y - 1] }); x--; y--; }
  return out.reverse();
}

/** 어절(공백 포함)·문장부호 단위로 자른다. 이어 붙이면 원문이 된다. */
export function tokenize(s) {
  return String(s ?? '').match(/\s+|[^\s.,!?;:()[\]{}"'“”‘’·…/\\-]+|[^\s]/gu) ?? [];
}

/** 한 줄 안의 어절 diff → [{op, text}] (이웃한 같은 op 는 합친다). */
export function diffWords(before, after) {
  const ops = diffArrays(tokenize(before), tokenize(after), { maxD: 1500 });
  const parts = ops
    ? ops.map((o) => ({ op: o.op, text: o.op === 'ins' ? o.b : o.a }))
    : [{ op: 'del', text: before }, { op: 'ins', text: after }];
  const merged = [];
  for (const p of parts) {
    if (!p.text) continue;
    const last = merged[merged.length - 1];
    if (last && last.op === p.op) last.text += p.text;
    else merged.push({ ...p });
  }
  return merged;
}

/**
 * 글 두 개를 줄 단위로 비교한다. 반환 {rows, stats}.
 * rows: [{type:'same', text} | {type:'del', text} | {type:'ins', text} | {type:'change', parts:[{op,text}]}]
 * 지워진 줄과 들어온 줄이 바로 이어지면 같은 순서끼리 짝지어 'change'(어절 비교)로 보여 준다.
 */
export function diffText(before, after) {
  const A = String(before ?? '').replace(/\r\n?/g, '\n').split('\n');
  const B = String(after ?? '').replace(/\r\n?/g, '\n').split('\n');
  const ops = diffArrays(A, B) ?? [...A.map((a) => ({ op: 'del', a })), ...B.map((b) => ({ op: 'ins', b }))];
  const rows = [];
  for (let i = 0; i < ops.length;) {
    if (ops[i].op === 'eq') { rows.push({ type: 'same', text: ops[i].a }); i++; continue; }
    const dels = []; const ins = [];
    while (i < ops.length && ops[i].op !== 'eq') { if (ops[i].op === 'del') dels.push(ops[i].a); else ins.push(ops[i].b); i++; }
    const pairs = Math.min(dels.length, ins.length);
    for (let j = 0; j < pairs; j++) {
      // 거의 다 바뀐 줄은 어절 비교가 오히려 읽기 어려워서 지움/추가로 따로 보여 준다.
      const parts = diffWords(dels[j], ins[j]);
      const same = parts.filter((p) => p.op === 'eq').reduce((n, p) => n + p.text.trim().length, 0);
      const total = Math.max(dels[j].trim().length, ins[j].trim().length, 1);
      if (same / total < 0.3) { rows.push({ type: 'del', text: dels[j] }); rows.push({ type: 'ins', text: ins[j] }); } else rows.push({ type: 'change', parts });
    }
    for (const t of dels.slice(pairs)) rows.push({ type: 'del', text: t });
    for (const t of ins.slice(pairs)) rows.push({ type: 'ins', text: t });
  }
  return { rows, stats: diffStats(rows) };
}

/** 바뀐 글자 수(공백 제외)와 바뀐 줄 수. */
export function diffStats(rows) {
  const len = (s) => String(s).replace(/\s/g, '').length;
  let added = 0; let removed = 0; let changedLines = 0;
  for (const r of rows) {
    if (r.type === 'ins') { added += len(r.text); changedLines++; } else if (r.type === 'del') { removed += len(r.text); changedLines++; } else if (r.type === 'change') {
      changedLines++;
      for (const p of r.parts) { if (p.op === 'ins') added += len(p.text); else if (p.op === 'del') removed += len(p.text); }
    }
  }
  return { added, removed, changedLines, identical: changedLines === 0 };
}

/**
 * 같은 줄이 길게 이어지면 앞뒤 context 줄만 남기고 접는다. 반환 rows 에 {type:'fold', count} 가 섞인다.
 */
export function foldRows(rows, context = 2) {
  const keep = rows.map((r) => r.type !== 'same');
  const near = keep.map((_, i) => {
    for (let d = -context; d <= context; d++) if (keep[i + d]) return true;
    return false;
  });
  const out = [];
  for (let i = 0; i < rows.length;) {
    if (near[i]) { out.push(rows[i]); i++; continue; }
    let j = i;
    while (j < rows.length && !near[j]) j++;
    out.push({ type: 'fold', count: j - i, rows: rows.slice(i, j) });
    i = j;
  }
  return out;
}

/**
 * 자소서 문항 비교. 문항은 질문이 같은 것끼리, 없으면 같은 번호끼리 짝짓는다.
 * 반환 [{no, question, status:'same'|'changed'|'added'|'removed', before, after, answer:{rows,stats}, countBefore, countAfter}]
 */
export function diffItems(beforeItems = [], afterItems = []) {
  const norm = (q) => String(q ?? '').replace(/\s+/g, ' ').trim();
  const used = new Set();
  const out = [];
  afterItems.forEach((it, i) => {
    let j = beforeItems.findIndex((b, k) => !used.has(k) && norm(b.question) && norm(b.question) === norm(it.question));
    // 질문이 같은 게 없으면 같은 자리 문항과 짝짓되, 그 문항의 질문이 다른 데서 쓰이지 않고 (질문이 비었거나 답이 비슷할 때)만.
    if (j < 0 && i < beforeItems.length && !used.has(i)) {
      const b = beforeItems[i];
      const takenElsewhere = afterItems.some((x) => norm(x.question) && norm(x.question) === norm(b.question));
      if (!takenElsewhere && (!norm(b.question) || !norm(it.question) || similarity(b.answer, it.answer) >= 0.4)) j = i;
    }
    const before = j >= 0 ? beforeItems[j] : null;
    if (j >= 0) used.add(j);
    out.push(pairItem(i + 1, before, it));
  });
  beforeItems.forEach((b, k) => { if (!used.has(k)) out.push(pairItem(null, b, null)); });
  return out;
}

/** 두 글의 어절 겹침 정도(0~1). */
function similarity(a, b) {
  const words = (s) => new Set(String(s ?? '').split(/\s+/).filter(Boolean));
  const A = words(a); const B = words(b);
  if (!A.size && !B.size) return 1;
  let common = 0;
  for (const w of A) if (B.has(w)) common++;
  return common / Math.max(A.size, B.size);
}

function pairItem(no, before, after) {
  const answer = diffText(before?.answer ?? '', after?.answer ?? '');
  const sameQuestion = (before?.question ?? '') === (after?.question ?? '');
  const sameLimit = (before?.charLimit ?? null) === (after?.charLimit ?? null);
  const status = !before ? 'added' : !after ? 'removed' : answer.stats.identical && sameQuestion && sameLimit ? 'same' : 'changed';
  return {
    no, question: after?.question ?? before?.question ?? '', questionBefore: before?.question ?? null, status, before, after, answer,
    countBefore: before ? String(before.answer ?? '').length : null, countAfter: after ? String(after.answer ?? '').length : null,
    limitBefore: before?.charLimit ?? null, limitAfter: after?.charLimit ?? null,
  };
}
