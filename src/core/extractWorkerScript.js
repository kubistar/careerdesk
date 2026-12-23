// extract(cheerio 파싱)를 돌리는 Worker 스크립트. extractWorker.js 가 띄우고, 시간이 넘으면 통째로 종료(terminate)한다.
// 이 파일은 worker 안에서만 실행된다 (직접 import 하지 않는다).
import { parentPort } from 'node:worker_threads';
import { extractPosting, extractCompanyPage, htmlFragmentToText, extractJobLinks } from './extract.js';

const FUNCTIONS = { posting: extractPosting, company: extractCompanyPage, fragment: htmlFragmentToText, links: extractJobLinks };

parentPort.on('message', ({ fn, html, opts }) => {
  try {
    const run = FUNCTIONS[fn];
    if (!run) throw new Error('알 수 없는 추출 종류입니다.');
    parentPort.postMessage({ ok: true, value: run(html, opts) });
  } catch (e) {
    parentPort.postMessage({ ok: false, message: String(e?.message ?? e).slice(0, 200) });
  }
});
