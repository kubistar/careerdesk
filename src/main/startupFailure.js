// 시작 실패 처리: 창이 뜨기 전에 오류가 나면 아무 표시 없이 꺼지지 않고, 이유를 대화상자로 보여 주고
// (라이브러리 위치가 기본 위치가 아닐 때) "기본 위치로 열기"를 고를 수 있게 한다. Electron 은 호출한 쪽이 넘겨 준다(테스트에서 가짜 사용).
import path from 'node:path';

/** argv 에서 `--library <경로>` 와 `--library=<경로>` 를 뺀다. */
export function argsWithoutLibrary(args = []) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--library') { if (args[i + 1] && !String(args[i + 1]).startsWith('--')) i++; continue; }
    if (typeof a === 'string' && a.startsWith('--library=')) continue;
    out.push(a);
  }
  return out;
}

/** 대화상자에 보여 줄 한두 줄 이유. 스택·내부 경로는 넣지 않는다(폴더 경로는 사용자가 아는 정보라 넣는다). */
export function startupFailureMessage(err, libraryPath) {
  const reason = String(err?.message ?? err ?? '알 수 없는 오류').split('\n')[0].slice(0, 300);
  const where = libraryPath ? `\n\n라이브러리 위치: ${libraryPath}` : '';
  return `CareerDesk 를 시작하지 못했습니다.\n\n${reason}${where}`;
}

const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

/**
 * 시작 실패를 사용자에게 알린다. 선택지: [기본 위치로 열기(기본 위치가 아닐 때만), 종료].
 * "기본 위치로 열기"는 이번 한 번만 --library 로 기본 위치를 지정해 다시 실행한다 (설정 화면에서 정한 위치는 바꾸지 않는다).
 * 반환: 'relaunch' | 'quit'.
 */
export async function handleStartupFailure({ app, dialog, err, libraryPath, defaultLibrary, argv = process.argv.slice(1), log = console.error }) {
  log('[시작 실패]', err);
  const canFallback = Boolean(defaultLibrary) && (!libraryPath || !same(libraryPath, defaultLibrary));
  try {
    await app.whenReady();
    const message = startupFailureMessage(err, libraryPath);
    if (!canFallback) {
      dialog.showErrorBox('CareerDesk 시작 실패', message);
      app.exit(1);
      return 'quit';
    }
    const { response } = await dialog.showMessageBox({
      type: 'error', title: 'CareerDesk 시작 실패', message,
      detail: `"기본 위치로 열기"는 이번 한 번만 기본 위치(${defaultLibrary})로 엽니다. 설정에 저장된 위치는 바뀌지 않습니다.`,
      buttons: ['기본 위치로 열기', '종료'], defaultId: 0, cancelId: 1, noLink: true,
    });
    if (response === 0) {
      app.relaunch({ args: [...argsWithoutLibrary(argv), '--library', defaultLibrary] });
      app.exit(0);
      return 'relaunch';
    }
  } catch (e) {
    log('[시작 실패 안내도 실패]', e);
  }
  app.exit(1);
  return 'quit';
}
