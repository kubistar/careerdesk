// "JSON 프론트매터 + 마크다운 본문" .md 파서/직렬화.
// 읽기는 CRLF/LF 모두 받고, 쓸 때는 항상 LF·BOM 없음.

export class FrontmatterError extends Error {
  constructor(message) {
    super(message);
    this.name = 'FrontmatterError';
  }
}

/** 파일 앞의 BOM 제거 + 줄바꿈을 LF로. */
function normalize(text) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  return text.replace(/\r\n?/g, '\n');
}

export function parse(raw) {
  if (typeof raw !== 'string') throw new FrontmatterError('텍스트가 아닙니다.');
  const text = normalize(raw);
  if (!text.startsWith('---\n')) throw new FrontmatterError('첫 줄이 --- 가 아니어서 프론트매터를 읽을 수 없습니다.');
  const rest = text.slice(4);
  if (!rest.startsWith('{')) throw new FrontmatterError('프론트매터가 { 로 시작하지 않습니다 (JSON 형식만 지원).');
  // 닫는 --- 는 줄 맨 앞에 있는 "---" 줄. JSON 안의 줄은 들여쓰기되거나 따옴표 안이라 "---"로 시작하지 않는다.
  const m = /\n---(?:\n|$)/.exec(rest);
  if (!m) throw new FrontmatterError('프론트매터를 닫는 --- 줄이 없습니다.');
  const jsonText = rest.slice(0, m.index);
  let body = rest.slice(m.index + m[0].length);
  let data;
  try {
    data = JSON.parse(jsonText);
  } catch (e) {
    throw new FrontmatterError(`프론트매터 JSON이 깨져 있습니다: ${e.message}`);
  }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    throw new FrontmatterError('프론트매터는 JSON 객체여야 합니다.');
  }
  // 직렬화할 때 본문 앞에 빈 줄 하나를 넣으므로 왕복이 같도록 그 한 줄을 제거한다.
  if (body.startsWith('\n')) body = body.slice(1);
  return { data, body };
}

export function stringify(data, body = '') {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    throw new FrontmatterError('프론트매터는 객체여야 합니다.');
  }
  const json = JSON.stringify(data, null, 2);
  const b = String(body ?? '').replace(/\r\n?/g, '\n');
  return `---\n${json}\n---\n${b.length ? '\n' + b : ''}`;
}
