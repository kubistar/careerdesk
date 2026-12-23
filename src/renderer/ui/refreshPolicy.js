// 폴더 변경 알림을 받았을 때 화면을 어떻게 할지 정한다 (순수 함수, DOM 없음).
//  - 'ignore': 아무것도 안 한다 (이 화면과 상관없는 종류이거나, 방금 내가 저장한 것의 알림)
//  - 'banner': "다른 곳에서 바뀜, 새로고침" 띠만 보인다 (편집 중·모달 열림·자동 새로고침을 하면 안 되는 화면)
//  - 'render': 화면을 다시 그린다

/** 내가 저장한 직후 이 시간(ms) 안에 오는 변경 알림은 내 저장의 메아리로 본다. 감시 지연(0.3초)보다 넉넉히. */
export const SELF_WRITE_WINDOW_MS = 2500;

/**
 * @param {object} p
 * @param {string[]|null|undefined} p.watch 화면이 지켜보는 종류 (null/undefined: 아무 변경이나, []: 다시 불러오지 않음)
 * @param {string[]} p.kinds 바뀐 종류
 * @param {boolean} p.dirty 사용자가 입력·편집을 시작했는지
 * @param {boolean} p.modalOpen 모달이 열려 있는지
 * @param {boolean} p.protectedView 연습 화면·공고 편집·홈페이지 본문 보기처럼 자동 새로고침을 하면 안 되는 화면인지
 * @param {number} p.msSinceSelfWrite 마지막으로 내가 저장한 뒤 지난 시간(ms)
 */
export function decideRefresh({ watch, kinds = [], dirty = false, modalOpen = false, protectedView = false, msSinceSelfWrite = Infinity } = {}) {
  if (Array.isArray(watch) && (watch.length === 0 || !kinds.some((k) => watch.includes(k)))) return 'ignore';
  if (protectedView) return msSinceSelfWrite < SELF_WRITE_WINDOW_MS ? 'ignore' : 'banner';
  if (dirty || modalOpen) return 'banner';
  return 'render';
}
