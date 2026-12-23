// 첨부 파일 글자 뽑기: PDF(pdf.js)·md·txt, 캐시, 지원하지 않는 형식. 임시 폴더만 쓴다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Library } from '../src/core/store.js';
import { fileText, pdfToText, UnsupportedFileError } from '../src/core/fileText.js';
import { makePdf } from './helpers/pdf.js';

async function mk() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cd-text-'));
  const lib = new Library(path.join(root, 'Library'));
  await lib.init();
  return { root, lib, done: () => fs.rm(root, { recursive: true, force: true }) };
}

test('PDF 에서 줄을 살려 글자를 뽑는다(여러 쪽)', async () => {
  const r = await pdfToText(makePdf([['Hong Gildong', 'Backend developer', 'Java, Spring'], ['Second page']]));
  assert.equal(r.pages, 2);
  assert.equal(r.text, 'Hong Gildong\nBackend developer\nJava, Spring\n\nSecond page');
  assert.equal(r.truncated, false);
});

test('쪽 수 제한을 넘으면 앞부분만, truncated 로 알린다', async () => {
  const r = await pdfToText(makePdf([['a'], ['b'], ['c']]), { maxPages: 2 });
  assert.equal(r.text, 'a\n\nb');
  assert.equal(r.truncated, true);
});

test('깨진 PDF 는 알아볼 수 있는 오류', async () => {
  await assert.rejects(() => pdfToText(Buffer.from('not a pdf at all')), /PDF/);
});

test('fileText: 내용 지문으로 캐시하고, 캐시는 .cache 아래(버전 폴더 밖)에 둔다', async () => {
  const t = await mk();
  const f = path.join(t.root, 'a.pdf');
  await fs.writeFile(f, makePdf([['Cached line']]));
  const first = await fileText(t.lib, f);
  assert.equal(first.cached, false);
  assert.equal(first.text, 'Cached line');
  const second = await fileText(t.lib, f);
  assert.equal(second.cached, true);
  assert.equal(second.text, 'Cached line');
  const cacheFiles = await fs.readdir(path.join(t.lib.root, '.cache', 'text'));
  assert.equal(cacheFiles.length, 1);
  assert.match(cacheFiles[0], /^[0-9a-f]{64}\.json$/);
  // 내용이 바뀌면 새로 뽑는다
  await fs.writeFile(f, makePdf([['Changed line']]));
  assert.equal((await fileText(t.lib, f)).text, 'Changed line');
  await t.done();
});

test('fileText: md·txt 는 그대로(BOM·CRLF 정리), docx·hwp 는 지원하지 않음', async () => {
  const t = await mk();
  const md = path.join(t.root, 'a.md');
  await fs.writeFile(md, '\uFEFF# 제목\r\n본문');
  assert.equal((await fileText(t.lib, md)).text, '# 제목\n본문');
  const hwp = path.join(t.root, 'a.hwp');
  await fs.writeFile(hwp, 'x');
  await assert.rejects(() => fileText(t.lib, hwp), UnsupportedFileError);
  await t.done();
});
