// 라이브러리 폴더 변경 감지. fs.watch(recursive) 이벤트를 300ms 로 모아 종류 목록으로 알린다.
import fs from 'node:fs';

const IGNORED_TOP = new Set(['.tmp', '.logs', '.trash']);

/** 상대 경로(첫 조각으로 종류 판단) → 엔티티 종류. 모르거나 무시할 경로는 null. */
export function kindFromPath(rel) {
  if (typeof rel !== 'string' || !rel) return null;
  const parts = rel.split(/[\\/]/).filter(Boolean);
  if (!parts.length || IGNORED_TOP.has(parts[0])) return null;
  if (parts.some((p) => p.endsWith('.lock') || p.endsWith('.tmp'))) return null;
  switch (parts[0]) {
    case 'companies': return parts[2] === 'pages' ? 'companyPage' : parts[2] === 'answers' ? 'companyAnswer' : 'company';
    case 'roles': return 'role';
    case 'postings': return parts[2] === 'analyses' ? 'postingAnalysis' : 'posting';
    case 'experiences': return 'experience';
    case 'interview': return 'interviewQuestion';
    case 'documents': return 'document';
    case 'applications': return 'application';
    case 'inbox': return 'inbox';
    default: return null;
  }
}

/**
 * onChange(kinds[]) 를 debounceMs 뒤에 한 번 부른다. watchFn 은 테스트에서 가짜로 바꿀 수 있다.
 * 반환 {close}. fs.watch 오류(폴더 삭제 등)는 onError 로만 알린다.
 */
export function createWatcher({ root, onChange, debounceMs = 300, watchFn = fs.watch, onError } = {}) {
  const pending = new Set();
  let timer = null;
  let closed = false;
  const flush = () => {
    timer = null;
    if (closed || pending.size === 0) return;
    const kinds = [...pending].sort();
    pending.clear();
    try { onChange(kinds); } catch (e) { onError?.(e); }
  };
  let handle = null;
  try {
    handle = watchFn(root, { recursive: true }, (_event, filename) => {
      if (closed) return;
      const kind = kindFromPath(filename == null ? '' : String(filename));
      if (!kind) return;
      pending.add(kind);
      if (timer) clearTimeout(timer);
      timer = setTimeout(flush, debounceMs);
    });
    handle.on?.('error', (e) => onError?.(e));
  } catch (e) {
    onError?.(e);
  }
  return {
    close() {
      closed = true;
      if (timer) clearTimeout(timer);
      try { handle?.close(); } catch { /* 이미 닫힘 */ }
    },
  };
}
