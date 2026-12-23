// 공용 화면 조각. 모두 h()로 만든다.
import { h } from './dom.js';

export function pageHeader(title, subtitle, actions) {
  return h('header', { class: 'page-header' },
    h('div', null,
      h('h1', { class: 'page-title' }, title),
      subtitle ? h('p', { class: 'page-sub' }, subtitle) : null),
    actions ? h('div', { class: 'page-actions' }, actions) : null);
}

export function card(title, ...body) {
  return h('section', { class: 'card' }, title ? h('h2', { class: 'card-title' }, title) : null, ...body);
}

export function emptyState(title, hint) {
  return h('div', { class: 'empty' },
    h('p', { class: 'empty-title' }, title),
    hint ? h('p', { class: 'empty-hint' }, hint) : null);
}

export function button(label, { onClick, variant = 'default', title, action } = {}) {
  return h('button', { class: `btn btn-${variant}`, type: 'button', onclick: onClick, title, dataset: action ? { action } : undefined }, label);
}

export function badge(text, tone = 'neutral') {
  return h('span', { class: `badge badge-${tone}` }, text);
}

export function infoRow(label, value) {
  return h('div', { class: 'info-row' }, h('dt', null, label), h('dd', null, value));
}

let toastTimer = null;
export function toast(message, tone = 'info') {
  let box = document.getElementById('toast');
  if (!box) {
    box = h('div', { id: 'toast', class: 'toast', role: 'status' });
    document.body.append(box);
  }
  box.className = `toast toast-${tone} show`;
  box.textContent = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.classList.remove('show'), 3500);
}

// ---------------------------------------------------------------- 폼·모달·탭

/** 라벨 + 입력 한 칸. */
export function field(label, input, hint) {
  return h('label', { class: 'field' },
    h('span', { class: 'field-label' }, label),
    input,
    hint ? h('span', { class: 'field-hint' }, hint) : null);
}

export function textInput(value = '', { placeholder, type = 'text', maxlength } = {}) {
  const el = h('input', { class: 'input', type, placeholder, maxlength });
  el.value = value ?? '';
  return el;
}

export function textArea(value = '', { rows = 4, placeholder } = {}) {
  const el = h('textarea', { class: 'input textarea', rows, placeholder });
  el.value = value ?? '';
  return el;
}

/** options: [[value, label], ...] */
export function select(options, value, { onChange } = {}) {
  const el = h('select', { class: 'input' }, options.map(([v, l]) => h('option', { value: v }, l)));
  el.value = value ?? options[0]?.[0] ?? '';
  if (onChange) el.addEventListener('change', onChange);
  return el;
}

/** 한 줄에 하나씩 쓰는 목록 입력. 값: 문자열 배열. */
export function linesInput(values = [], { rows = 5, placeholder } = {}) {
  const el = textArea((values ?? []).join('\n'), { rows, placeholder });
  el.getValues = () => el.value.split('\n').map((s) => s.trim()).filter(Boolean);
  return el;
}

/** 쉼표로 구분하는 칩 입력. */
export function chipsInput(values = [], { placeholder = '쉼표(,)로 구분' } = {}) {
  const el = textInput((values ?? []).join(', '), { placeholder });
  el.getValues = () => [...new Set(el.value.split(/[,\n]/).map((s) => s.trim()).filter(Boolean))];
  return el;
}

export function chips(values) {
  return h('div', { class: 'chips' }, (values ?? []).map((v) => h('span', { class: 'chip' }, v)));
}

/** 탭 줄. items: [{id,label}], onSelect(id). */
export function tabs(items, activeId, onSelect) {
  return h('div', { class: 'tabs', role: 'tablist' }, items.map((t) => h('button', {
    class: `tab${t.id === activeId ? ' active' : ''}`, type: 'button', role: 'tab', 'aria-selected': t.id === activeId ? 'true' : 'false',
    dataset: { tab: t.id }, onclick: () => onSelect(t.id),
  }, t.label)));
}

/** 링크처럼 보이는 탭(주소 이동용). */
export function linkTabs(items, activeId) {
  return h('div', { class: 'tabs', role: 'tablist' }, items.map((t) => h('a', {
    class: `tab${t.id === activeId ? ' active' : ''}`, href: t.href, role: 'tab', dataset: { tab: t.id },
  }, t.label)));
}

/**
 * 모달. content 는 요소. 반환 {close}. 바깥 클릭·Esc·닫기 버튼으로 닫힌다.
 */
export function openModal({ title, content, width = 720, onClose }) {
  const prevFocus = document.activeElement;
  const close = () => {
    document.removeEventListener('keydown', onKey);
    overlay.remove();
    if (prevFocus && prevFocus.focus) prevFocus.focus();
    onClose?.();
  };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  const overlay = h('div', { class: 'modal-overlay', onmousedown: (e) => { if (e.target === overlay) close(); } },
    h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title, style: { maxWidth: `${width}px` } },
      h('div', { class: 'modal-head' },
        h('h2', { class: 'modal-title' }, title),
        h('button', { class: 'btn modal-close', type: 'button', 'aria-label': '닫기', dataset: { action: 'close-modal' }, onclick: close }, '닫기')),
      h('div', { class: 'modal-body' }, content)));
  document.body.append(overlay);
  document.addEventListener('keydown', onKey);
  return { close, overlay };
}

/** 확인 창. 확인하면 true 로 resolve. */
export function confirmDialog(message, { okLabel = '확인', danger = false } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    const modal = openModal({
      title: '확인',
      width: 440,
      onClose: () => finish(false),
      content: h('div', { class: 'stack' },
        h('p', null, message),
        h('div', { class: 'row end' },
          button('취소', { onClick: () => modal.close() }),
          button(okLabel, { variant: danger ? 'danger' : 'primary', onClick: () => { finish(true); modal.close(); } }))),
    });
  });
}

export function errorBox(message, details) {
  return h('div', { class: 'error-box', role: 'alert' },
    h('p', { class: 'error-title' }, message),
    Array.isArray(details) && details.length ? h('ul', null, details.map((d) => h('li', null, String(d)))) : null);
}

export function table(headers, rows, { className = '' } = {}) {
  return h('table', { class: `table ${className}`.trim() },
    h('thead', null, h('tr', null, headers.map((x) => h('th', null, x)))),
    h('tbody', null, rows));
}
