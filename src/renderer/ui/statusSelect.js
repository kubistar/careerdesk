// 지원 상태 고르기 칸(공고 목록·공고 상세 공용). 바꾸면 바로 저장한다.
import { h } from './dom.js';
import { toast } from './components.js';
import { api } from '../api.js';
import { STATUS_SELECT, statusSelectValue, applicationStatus } from './format.js';

/** 클릭이 표의 행 이동으로 번지지 않게 막고, 저장되면 onSaved(새 지원 기록)를 부른다. */
export function statusSelect({ postingId, app, onSaved }) {
  const current = statusSelectValue(app);
  const el = h('select', { class: 'input status-select', dataset: { statusSelect: postingId }, title: '지원 상태 바꾸기', 'aria-label': '지원 상태' },
    current ? null : h('option', { value: '' }, '상태 없음'),
    // 앱에서 직접 고를 수 없는 상태(예: 최종 면접 결과 대기)는 지금 값으로만 보여 준다.
    current && !STATUS_SELECT.some(([v]) => v === current) ? h('option', { value: current, disabled: true }, applicationStatus(app).label) : null,
    STATUS_SELECT.map(([v, l]) => h('option', { value: v }, l)));
  el.value = current;
  const paint = (rec) => { el.className = `input status-select s-${applicationStatus(rec).key}`; };
  paint(app);
  let saved = app;
  for (const ev of ['click', 'mousedown', 'keydown']) el.addEventListener(ev, (e) => e.stopPropagation());
  el.addEventListener('change', async () => {
    if (!el.value) return;
    el.disabled = true;
    try {
      saved = await api.setPostingStatus(postingId, el.value);
      paint(saved);
      el.querySelector('option[value=""]')?.remove();
      toast(`지원 상태를 "${el.selectedOptions[0]?.textContent ?? el.value}"(으)로 바꿨습니다.`);
      onSaved?.(saved);
    } catch (e) {
      el.value = statusSelectValue(saved);
      paint(saved);
      toast(e.message, 'error');
    } finally { el.disabled = false; }
  });
  return el;
}
