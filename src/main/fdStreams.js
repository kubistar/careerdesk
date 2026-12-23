// 파일 디스크립터(0/1)를 직접 읽고 쓰는 스트림. Electron 을 import 하지 않아 테스트에서 가짜 fs 로 확인할 수 있다.
// Windows 의 electron.exe 는 process.stdin 스트림이 파이프에서 곧바로 EOF 를 내지만(확인 실험 결과),
// fs.read(0)/fs.writeSync(1) 로는 파이프가 정상 동작한다. 그래서 MCP 모드는 fd 0/1 을 직접 읽고 쓴다.
import fs from 'node:fs';
import { Readable, Writable } from 'node:stream';

const END_CODES = ['EOF', 'EPIPE', 'ECONNRESET', 'EBADF'];
const RETRY_MS = 10;

/** fd 에서 읽는 스트림. EAGAIN(논블로킹 파이프에 아직 데이터 없음)은 끝이 아니므로 잠깐 뒤 다시 읽는다. */
export function fdReadable(fd, { fsImpl = fs, retryMs = RETRY_MS } = {}) {
  let stream;
  const pull = () => {
    const buf = Buffer.allocUnsafe(64 * 1024);
    fsImpl.read(fd, buf, 0, buf.length, null, (err, n) => {
      if (err) {
        if (err.code === 'EAGAIN' || err.code === 'EWOULDBLOCK') {
          const t = setTimeout(pull, retryMs);
          t.unref?.();
          return undefined;
        }
        if (END_CODES.includes(err.code)) return stream.push(null);
        return stream.destroy(err);
      }
      if (n === 0) return stream.push(null);
      return stream.push(buf.subarray(0, n));
    });
  };
  stream = new Readable({ read() { pull(); } });
  return stream;
}

/** fd 에 쓰는 스트림. 부분 쓰기는 이어서 쓰고, EAGAIN 은 잠깐 뒤 이어서 쓴다. */
export function fdWritable(fd, { fsImpl = fs, retryMs = 5 } = {}) {
  return new Writable({
    write(chunk, _enc, cb) {
      let off = 0;
      const step = () => {
        try {
          while (off < chunk.length) off += fsImpl.writeSync(fd, chunk, off, chunk.length - off);
          cb();
        } catch (e) {
          if (e.code === 'EAGAIN') return setTimeout(step, retryMs);
          cb(e);
        }
        return undefined;
      };
      step();
    },
  });
}
