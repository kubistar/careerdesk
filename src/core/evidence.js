// 기업분석 답의 인용문 검증: 공백 정규화 후 해당 페이지 본문에 그대로 들어 있어야 한다.
export const QUOTE_MIN = 10;
export const QUOTE_MAX = 500;

export function normalizeQuoteText(s) {
  return String(s ?? '').normalize('NFC').replace(/[\s\u00a0\u200b\u3000]+/g, ' ').trim();
}

/** 인용문 하나 검증. {ok, quote(정규화됨), reason}. */
export function checkQuote(quote, pageBody) {
  const q = normalizeQuoteText(quote);
  if (q.length < QUOTE_MIN) return { ok: false, quote: q, reason: `인용문은 ${QUOTE_MIN}자 이상이어야 합니다.` };
  if (q.length > QUOTE_MAX) return { ok: false, quote: q, reason: `인용문은 ${QUOTE_MAX}자 이하여야 합니다.` };
  if (!normalizeQuoteText(pageBody).includes(q)) return { ok: false, quote: q, reason: '저장된 페이지 본문에서 이 문장을 찾지 못했습니다.' };
  return { ok: true, quote: q, reason: '' };
}

/**
 * 근거 목록 검증. getPage(pageId) 는 {id, data:{companyId,url}, body} 또는 null 을 돌려준다.
 * 반환 {ok, evidence:[{pageId,url,quote}], missing:[{pageId, quote, reason}]}.
 */
export function verifyEvidence(items, { companyId, getPage }) {
  const evidence = [];
  const missing = [];
  for (const it of Array.isArray(items) ? items : []) {
    const page = it && typeof it.pageId === 'string' ? getPage(it.pageId) : null;
    if (!page || page.data.companyId !== companyId) {
      missing.push({ pageId: it?.pageId ?? null, quote: String(it?.quote ?? '').slice(0, 120), reason: '이 회사의 저장된 페이지가 아닙니다.' });
      continue;
    }
    const r = checkQuote(it.quote, page.body);
    if (!r.ok) { missing.push({ pageId: page.id, quote: r.quote.slice(0, 120), reason: r.reason }); continue; }
    evidence.push({ pageId: page.id, url: page.data.url, quote: r.quote });
  }
  return { ok: missing.length === 0, evidence, missing };
}
