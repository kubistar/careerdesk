// 경험·면접 질문·자소서 문항·회사 가치 사이의 연결 조회 (순수 함수, DOM 없음).
// 레코드는 api 가 돌려주는 {id, data, body} 모양이다. 연결은 한쪽(경험·질문)에만 저장하고, 반대쪽은 여기서 계산한다.

export const makeValueRef = (companyId, key) => `${companyId}#${key}`;

export function splitValueRef(ref) {
  const i = typeof ref === 'string' ? ref.indexOf('#') : -1;
  return i < 0 ? null : { companyId: ref.slice(0, i), key: ref.slice(i + 1) };
}

/** 회사 가치 하나에 연결된 경험·면접 질문. */
export function usageOfValue(companyId, key, { experiences = [], questions = [] }) {
  const ref = makeValueRef(companyId, key);
  return {
    experiences: experiences.filter((e) => (e.data.links?.valueRefs ?? []).includes(ref)),
    questions: questions.filter((q) => (q.data.valueRefs ?? []).includes(ref)),
  };
}

/** 경험(또는 질문)이 연결한 가치들을 회사 정보와 함께. 지워진 가치는 missing:true. */
export function resolveValueRefs(refs, companies) {
  return (refs ?? []).map((ref) => {
    const p = splitValueRef(ref);
    const company = p ? companies.find((c) => c.id === p.companyId) : null;
    const value = company?.data.values.find((v) => v.key === p?.key);
    return {
      ref, companyId: p?.companyId ?? null, key: p?.key ?? null,
      companyName: company?.data.name ?? '(삭제된 기업)', label: value?.label ?? '(삭제된 가치)', missing: !value,
    };
  });
}

/** 이 공고에 연결한 경험(experience.links.postingIds). */
export function experiencesOfPosting(postingId, experiences = []) {
  return experiences.filter((e) => (e.data.links?.postingIds ?? []).includes(postingId));
}

/** 이 키워드를 연결한 경험(experience.links.keywords). 대소문자·앞뒤 공백은 무시한다. */
export function experiencesOfKeyword(keyword, experiences = []) {
  const k = String(keyword ?? '').trim().toLowerCase();
  if (!k) return [];
  return experiences.filter((e) => (e.data.links?.keywords ?? []).some((x) => String(x).trim().toLowerCase() === k));
}

/** 이 경험을 근거로 쓴 면접 질문과 자소서 문항. coverItems: documents:coverItems 결과. */
export function experienceUsage(expId, { questions = [], coverItems = [] }) {
  const qs = questions.filter((q) => (q.data.evidenceExperienceIds ?? []).includes(expId));
  const items = [];
  for (const doc of coverItems) {
    for (const it of doc.items ?? []) {
      if ((it.evidenceExperienceIds ?? []).includes(expId)) items.push({ docId: doc.docId, docTitle: doc.title, number: doc.number, no: it.no, question: it.question });
    }
  }
  return { questions: qs, items };
}

/** 경험과 연결된 회사들: 가치 연결의 회사 + 연결한 공고의 회사. */
export function companiesOfExperience(exp, { companies = [], postings = [] }) {
  const ids = new Set();
  for (const ref of exp.data.links?.valueRefs ?? []) { const p = splitValueRef(ref); if (p) ids.add(p.companyId); }
  for (const pid of exp.data.links?.postingIds ?? []) {
    const posting = postings.find((p) => p.id === pid);
    if (posting?.data.companyId) ids.add(posting.data.companyId);
  }
  return companies.filter((c) => ids.has(c.id));
}

/** 가치 고르기 목록: [[ref, "회사 · 가치"]]. preferCompanyId 의 가치를 앞에 둔다. */
export function valueOptions(companies, preferCompanyId = null) {
  const sorted = [...companies].sort((a, b) => (a.id === preferCompanyId ? -1 : b.id === preferCompanyId ? 1 : a.data.name.localeCompare(b.data.name, 'ko')));
  return sorted.flatMap((c) => c.data.values.map((v) => [makeValueRef(c.id, v.key), `${c.data.name} · ${v.label}`]));
}

/** 경험 목록 필터: {skill, tag, companyId}. 빈 값은 무시. */
export function filterExperiences(experiences, { skill = '', tag = '', companyId = '' } = {}, { companies = [], postings = [] } = {}) {
  return experiences.filter((e) => {
    if (skill && !(e.data.skills ?? []).includes(skill)) return false;
    if (tag && !(e.data.tags ?? []).includes(tag)) return false;
    if (companyId && !companiesOfExperience(e, { companies, postings }).some((c) => c.id === companyId)) return false;
    return true;
  });
}
