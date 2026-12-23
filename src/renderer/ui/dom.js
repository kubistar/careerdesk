// 안전한 요소 생성 헬퍼. 렌더러에서 요소는 항상 h()로 만든다 (innerHTML 등 금지).
const URL_ATTRS = new Set(['href', 'src', 'action', 'formaction']);

function safeUrl(value) {
  const v = String(value).trim();
  // 같은 문서 안의 해시 이동과 data:image 만 허용한다. 그 외 주소는 막는다.
  return v.startsWith('#') || /^data:image\//i.test(v);
}

/**
 * h('div', { class: 'a', onclick: fn, dataset: {x: 1} }, '텍스트', 자식요소, [배열])
 * 문자열 자식은 항상 텍스트 노드로 들어간다.
 */
export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  if (props && typeof props === 'object' && !(props instanceof Node) && !Array.isArray(props)) {
    for (const [key, value] of Object.entries(props)) {
      if (value === undefined || value === null || value === false) continue;
      if (key === 'class' || key === 'className') el.className = String(value);
      else if (key === 'dataset') for (const [k, v] of Object.entries(value)) el.dataset[k] = String(v);
      else if (key === 'style' && typeof value === 'object') Object.assign(el.style, value);
      else if (key.startsWith('on')) {
        if (typeof value !== 'function') throw new Error(`${key} 는 함수여야 합니다.`);
        el.addEventListener(key.slice(2).toLowerCase(), value);
      } else if (key === 'text') el.textContent = String(value);
      else if (URL_ATTRS.has(key.toLowerCase())) {
        if (!safeUrl(value)) throw new Error(`허용되지 않는 ${key} 값입니다.`);
        el.setAttribute(key, String(value));
      } else if (value === true) el.setAttribute(key, '');
      else el.setAttribute(key, String(value));
    }
    return append(el, children);
  }
  return append(el, props === undefined ? children : [props, ...children]);
}

export function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

/** 컨테이너 내용을 새 자식들로 바꾼다. */
export function replaceChildren(container, ...children) {
  container.replaceChildren(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false)
    .map((c) => (c instanceof Node ? c : document.createTextNode(String(c)))));
}
