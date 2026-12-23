// 라이브러리 위치 계산. Electron을 쓰지 않고 직접 계산한다 (app.getPath 금지).
import os from 'node:os';
import path from 'node:path';

export const APP_DIR_NAME = 'CareerDesk';

/** 플랫폼별 기본 라이브러리 경로. */
export function defaultLibraryPath({ platform = process.platform, env = process.env, home } = {}) {
  // POSIX 에서는 env.HOME 을 따른다(테스트가 가짜 홈을 줄 때 실제 홈을 건드리지 않게, 자식 프로세스의 os.homedir()와도 같게).
  if (!home) home = (platform !== 'win32' && env.HOME) || os.homedir();
  if (platform === 'win32') {
    const appData = env.APPDATA || path.join(home, 'AppData', 'Roaming');
    return path.join(appData, APP_DIR_NAME, 'Library');
  }
  if (platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', APP_DIR_NAME, 'Library');
  }
  const xdg = env.XDG_DATA_HOME || path.join(home, '.local', 'share');
  return path.join(xdg, APP_DIR_NAME, 'Library');
}

/**
 * 설정 파일·설정 화면에서 받아들일 라이브러리 경로인지. 절대 경로만 허용하고, 상대 경로·UNC(\\서버\공유, //서버)·장치 경로(\\?\)는 거부한다.
 * (--library / 환경변수는 사용자가 직접 지정하므로 이 검사 대상이 아니다.)
 */
export function isAcceptableLibraryPath(p) {
  if (typeof p !== 'string' || p.length === 0 || p.length > 500 || p.includes('\0')) return false;
  if (/^[\\/]{2}/.test(p)) return false;
  return path.isAbsolute(p);
}

/** argv에서 `--library <경로>` 또는 `--library=<경로>`를 찾는다. */
export function libraryFromArgv(argv = []) {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--library') {
      const v = argv[i + 1];
      return v && !v.startsWith('--') ? v : null;
    }
    if (typeof a === 'string' && a.startsWith('--library=')) return a.slice('--library='.length) || null;
  }
  return null;
}

/**
 * 우선순위: --library > 환경변수 CAREERDESK_LIBRARY > config.json > 기본값.
 * config 인자는 이미 읽어 둔 config 객체({libraryPath})다.
 */
export function resolveLibraryPath({ argv = [], env = process.env, config = null, ...rest } = {}) {
  const fromArgv = libraryFromArgv(argv);
  if (fromArgv) return { path: path.resolve(fromArgv), source: 'argv' };
  if (env.CAREERDESK_LIBRARY) return { path: path.resolve(env.CAREERDESK_LIBRARY), source: 'env' };
  if (config && isAcceptableLibraryPath(config.libraryPath)) {
    return { path: path.resolve(config.libraryPath), source: 'config' };
  }
  return { path: defaultLibraryPath({ env, ...rest }), source: 'default' };
}

/** 설정 파일은 Library의 상위 폴더에 둔다. */
export function configPathFor(libraryPath) {
  return path.join(path.dirname(path.resolve(libraryPath)), 'config.json');
}

/** 기본 위치의 config.json (라이브러리 경로를 알기 전에 읽는 용도). */
export function defaultConfigPath(opts) {
  return configPathFor(defaultLibraryPath(opts));
}
