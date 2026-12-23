// 여러 개 고르는 입력 (연결할 경험·가치·공고 고르기 등). h()로만 만든다.
import { h } from './dom.js';

/**
 * options: [[value, label], ...]. selected: 처음 고른 값들. 목록에 없는 값(지워진 항목)은 "(찾을 수 없음)"으로 보이고 뺄 수 있다.
 * 반환 {node, getValues, onChange}.
 */
export function multiPicker({ options, selected = [], emptyLabel = '고르기…', addLabel = '추가', name = 'picker' }) {
  const labels = new Map(options);
  let values = [...new Set(selected)];
  const box = h('div', { class: 'picker', dataset: { picker: name } });
  const chipsEl = h('div', { class: 'chips' });
  const sel = h('select', { class: 'input picker-select' });
  const api = { node: box, getValues: () => [...values], onChange: null };

  const draw = () => {
    chipsEl.replaceChildren(...values.map((v) => h('span', { class: `chip${labels.has(v) ? '' : ' chip-missing'}` },
      labels.get(v) ?? '(찾을 수 없음)',
      h('button', { class: 'chip-x', type: 'button', 'aria-label': '빼기', onclick: () => { values = values.filter((x) => x !== v); draw(); api.onChange?.(); } }, '×'))));
    const rest = options.filter(([v]) => !values.includes(v));
    sel.replaceChildren(h('option', { value: '' }, rest.length ? emptyLabel : '(고를 항목이 없습니다)'), ...rest.map(([v, l]) => h('option', { value: v }, l)));
  };
  const add = () => {
    if (!sel.value) return;
    values.push(sel.value);
    draw();
    api.onChange?.();
  };
  draw();
  box.append(chipsEl, h('div', { class: 'row picker-add' }, sel, h('button', { class: 'btn btn-small', type: 'button', onclick: add }, addLabel)));
  return api;
}
