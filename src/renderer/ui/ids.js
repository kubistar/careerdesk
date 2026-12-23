// 렌더러용 ID 검사(core/ids.js 와 같은 규칙). 렌더러는 core 를 직접 불러오지 않는다(앱 폴더 밖).
const RE = /^(cmp|pg|ans|rol|pst|pan|exp|qst|doc|ver|app|inb)_\d{8}_[a-z0-9]{8}$/;
export function isId(v, prefix) {
  if (typeof v !== 'string' || !RE.test(v)) return false;
  return prefix ? v.startsWith(`${prefix}_`) : true;
}
