// 수집·저장 흐름: 가짜 fetcher 로 URL 미리보기, 저장(원문 보관), 중복, 홈페이지 캡처 도메인 제한, 인용 검증 저장.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Library } from '../src/core/store.js';
import { createCollector } from '../src/main/collect.js';
import { FetchError } from '../src/core/fetcher.js';

const fx = (n) => fsSync.readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8');
const config = { levelBoundaries: { entryMaxYears: 0, juniorMaxYears: 3, midMaxYears: 7 } };

async function setup(pages = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cd-collect-'));
  const library = new Library(path.join(root, 'Library'));
  await library.init();
  const state = { library, config };
  const calls = [];
  const fetcher = {
    async fetchText(url, { hostFilter } = {}) {
      calls.push(url);
      const p = pages[url];
      if (!p) throw new FetchError('HTTP_ERROR', '없는 페이지');
      if (hostFilter && !hostFilter(p.finalUrl ?? url)) throw new FetchError('DOMAIN_NOT_ALLOWED', '허용된 도메인이 아닙니다.');
      return { url, finalUrl: p.finalUrl ?? url, status: 200, contentType: 'text/html', html: p.html, bytes: p.html.length };
    },
  };
  const collector = createCollector({ getState: () => state, fetcher, now: () => new Date(2025, 2, 10) });
  return { root, library, collector, calls, done: () => fs.rm(root, { recursive: true, force: true }) };
}

test('URL 미리보기 → 저장: 원문은 source.html.txt 로 보관, 본문은 텍스트', async () => {
  const url = 'https://www.testco.kr/jobs/1?utm_source=x';
  const t = await setup({ [url]: { html: fx('jsonld-posting.html') } });
  const pv = await t.collector.previewUrl(url);
  assert.equal(pv.preview.title, '백엔드 개발자 (신입)');
  assert.ok(pv.token);
  const role = await t.library.create('role', { name: '백엔드' });
  const rec = await t.collector.savePosting({ token: pv.token, fields: { ...pv.preview, roleId: role.id }, body: pv.preview.text });
  assert.equal(rec.data.captureMethod, 'url');
  assert.equal(rec.data.level, 'entry');
  assert.equal(rec.data.roleId, role.id);
  assert.equal(rec.data.contentHash.length, 64);
  const src = await fs.readFile(path.join(path.dirname(rec.path), 'source.html.txt'), 'utf8');
  assert.ok(src.includes('application/ld+json'));
  assert.ok(!rec.body.includes('<'));
  await t.done();
});

test('같은 공고(추적 파라미터만 다름)는 중복으로 거부, allowDuplicate 면 저장', async () => {
  const url = 'https://www.testco.kr/jobs/1';
  const t = await setup({ [url]: { html: fx('jsonld-posting.html') }, [`${url}?utm_campaign=z`]: { html: fx('jsonld-posting.html') } });
  const pv = await t.collector.previewUrl(url);
  await t.collector.savePosting({ token: pv.token, fields: pv.preview, body: pv.preview.text });
  const pv2 = await t.collector.previewUrl(`${url}?utm_campaign=z`);
  assert.equal(pv2.duplicateOf.kind, 'posting');
  await assert.rejects(() => t.collector.savePosting({ token: pv2.token, fields: pv2.preview, body: 'x' }), (e) => e.code === 'DUPLICATE');
  const ok = await t.collector.savePosting({ token: pv2.token, fields: pv2.preview, body: 'x', allowDuplicate: true });
  assert.ok(ok.id);
  assert.equal((await t.library.list('posting')).length, 2);
  await t.done();
});

test('추천함(new)에 있는 주소도 중복으로 알린다', async () => {
  const url = 'https://jobs.sample.com/9';
  const t = await setup({ [url]: { html: fx('og-only.html') } });
  await t.library.create('inbox', { url, normalizedUrl: 'https://jobs.sample.com/9', title: '추천' });
  const pv = await t.collector.previewUrl(url);
  assert.equal(pv.duplicateOf.kind, 'inbox');
  await t.done();
});

test('붙여넣기: 너무 짧거나 긴 내용 거부, 회사 이름으로 기존 회사 연결', async () => {
  const t = await setup();
  const c = await t.library.create('company', { name: '샘플주식회사', aliases: ['Sample Inc'] });
  await assert.rejects(() => t.collector.previewPaste({ text: '짧음' }), /짧/);
  await assert.rejects(() => t.collector.previewPaste({ text: 'a'.repeat(300_001) }), /깁니다/);
  const pv = await t.collector.previewPaste({ text: '데이터 분석가 (신입)\n주요업무\n- SQL 분석\n접수기간 2025-05-01 ~ 2025-05-31', companyName: 'sample inc' });
  assert.equal(pv.companyId, c.id);
  assert.equal(pv.preview.deadline, '2025-05-31');
  const rec = await t.collector.savePosting({ token: null, fields: { ...pv.preview, companyId: pv.companyId }, body: pv.preview.text });
  assert.equal(rec.data.captureMethod, 'paste');
  await t.done();
});

test('savePosting: 이상한 값은 걸러 낸다 (잘못된 연차·ID·날짜, 제목 없음)', async () => {
  const t = await setup();
  await assert.rejects(() => t.collector.savePosting({ fields: { title: '  ' }, body: 'x' }), /제목/);
  const rec = await t.collector.savePosting({ fields: { title: 't', level: 'boss', roleId: '../x', deadline: '내일', year: 'abc', relation: 'enemy', duties: ['a', 5, null] }, body: 'x' });
  assert.equal(rec.data.level, 'unknown');
  assert.equal(rec.data.roleId, null);
  assert.equal(rec.data.deadline, null);
  assert.equal(rec.data.relation, 'target');
  assert.deepEqual(rec.data.duties, ['a']);
  await assert.rejects(() => t.collector.savePosting({ fields: { title: 't', companyId: 'cmp_20260101_zzzzzzzz' }, body: 'x' }));
  await t.done();
});

test('홈페이지 캡처: 허용 도메인 안만 가져오고 원문을 보관, 밖은 요청도 안 한다', async () => {
  const t = await setup({ 'https://www.a.co.kr/about': { html: fx('euckr-home.html') }, 'https://evil.com/x': { html: '<p>x</p>' } });
  const c = await t.library.create('company', { name: 'A', homepageUrl: 'https://www.a.co.kr' });
  const r = await t.collector.capturePage({ companyId: c.id, url: 'https://www.a.co.kr/about' });
  assert.equal(r.page.data.section, 'about');
  assert.ok(r.page.body.length > 10);
  assert.ok(fsSync.existsSync(r.page.path.replace(/\.md$/, '.source.html.txt')));
  await assert.rejects(() => t.collector.capturePage({ companyId: c.id, url: 'https://evil.com/x' }), (e) => e.code === 'DOMAIN_NOT_ALLOWED');
  await assert.rejects(() => t.collector.capturePage({ companyId: c.id, url: 'https://www.a.co.kr.evil.com/x' }), (e) => e.code === 'DOMAIN_NOT_ALLOWED');
  assert.ok(!t.calls.includes('https://evil.com/x'));
  await t.done();
});

test('홈페이지 주소·허용 도메인이 없으면 캡처 거부, allowedDomains 가 있으면 그것을 따른다', async () => {
  const t = await setup({ 'https://careers.b.com/x': { html: fx('og-only.html') } });
  const noHome = await t.library.create('company', { name: 'B' });
  await assert.rejects(() => t.collector.capturePage({ companyId: noHome.id, url: 'https://careers.b.com/x' }), (e) => e.code === 'NO_HOMEPAGE');
  const withDom = await t.library.create('company', { name: 'B2', homepageUrl: 'https://www.other.com', allowedDomains: ['b.com'] });
  const r = await t.collector.capturePage({ companyId: withDom.id, url: 'https://careers.b.com/x' });
  assert.ok(r.page.id);
  await t.done();
});

test('SPA 껍데기 홈페이지는 경고와 함께 저장, 붙여넣기로 대체 가능', async () => {
  const t = await setup({ 'https://www.a.co.kr/spa': { html: fx('spa-shell.html') } });
  const c = await t.library.create('company', { name: 'A', homepageUrl: 'https://www.a.co.kr' });
  await assert.rejects(() => t.collector.capturePage({ companyId: c.id, url: 'https://www.a.co.kr/spa' }), (e) => e.code === 'EMPTY_PAGE');
  const p = await t.collector.savePastedPage({ companyId: c.id, title: '소개', text: '우리 회사는 고객과 함께 성장하는 회사입니다. 정직이 기본입니다.' });
  assert.equal(p.page.data.title, '소개');
  await assert.rejects(() => t.collector.savePastedPage({ companyId: c.id, text: '짧음' }), /짧/);
  await t.done();
});

test('기업분석 답: 본문에 있는 인용만 저장, 없으면 거부하고 아무것도 만들지 않는다', async () => {
  const t = await setup();
  const c = await t.library.create('company', { name: 'A', homepageUrl: 'https://www.a.co.kr' });
  const other = await t.library.create('company', { name: 'B' });
  const pg = await t.collector.savePastedPage({ companyId: c.id, url: 'https://www.a.co.kr/about', title: '소개', text: '우리는   고객의 내일을 만듭니다. 정직과 신뢰를 가장 중요한 가치로 생각합니다.' });
  const pageId = pg.page.id;
  const ok = await t.collector.saveAnswer({ companyId: c.id, question: 'mission', answer: '고객의 내일을 만든다.', evidence: [{ pageId, quote: '고객의 내일을\n만듭니다.' }] });
  assert.equal(ok.data.questionText, '이 회사는 무엇을 하고 싶은 회사인가?');
  assert.equal(ok.data.evidence[0].url, 'https://www.a.co.kr/about');
  assert.equal(ok.data.evidence[0].quote, '고객의 내일을 만듭니다.');
  assert.equal(ok.data.origin, 'user');
  const before = (await t.library.list('companyAnswer')).length;
  await assert.rejects(() => t.collector.saveAnswer({ companyId: c.id, question: 'values', answer: '지어냄', evidence: [{ pageId, quote: '여기에 없는 문장을 지어서 넣었습니다' }] }), (e) => e.code === 'EVIDENCE_NOT_FOUND' && e.errors.length === 1);
  await assert.rejects(() => t.collector.saveAnswer({ companyId: other.id, question: 'values', answer: 'x', evidence: [{ pageId, quote: '정직과 신뢰를 가장 중요한 가치로 생각합니다.' }] }), (e) => e.code === 'EVIDENCE_NOT_FOUND');
  await assert.rejects(() => t.collector.saveAnswer({ companyId: c.id, question: 'values', answer: 'x', evidence: [{ pageId, quote: '짧은 인용' }] }), (e) => e.code === 'EVIDENCE_NOT_FOUND');
  assert.equal((await t.library.list('companyAnswer')).length, before);
  // 근거 없는 사용자 답은 저장 가능("근거 없음" 표시용)
  const noEv = await t.collector.saveAnswer({ companyId: c.id, question: 'values', answer: '내 생각', evidence: [] });
  assert.deepEqual(noEv.data.evidence, []);
  await assert.rejects(() => t.collector.saveAnswer({ companyId: c.id, question: 'values', answer: '  ' }), /답을 입력/);
  await assert.rejects(() => t.collector.saveAnswer({ companyId: c.id, question: 'zzz', answer: 'x' }), /질문 종류/);
  await t.done();
});

test('기업분석 답 수정: 인용을 다시 검증하고 baseHash 충돌을 알린다', async () => {
  const t = await setup();
  const c = await t.library.create('company', { name: 'A' });
  const pg = await t.collector.savePastedPage({ companyId: c.id, title: '소개', text: '정직과 신뢰를 가장 중요한 가치로 생각합니다. 그리고 도전합니다.' });
  const a = await t.collector.saveAnswer({ companyId: c.id, question: 'values', answer: '정직', evidence: [{ pageId: pg.page.id, quote: '정직과 신뢰를 가장 중요한 가치로' }] });
  await assert.rejects(() => t.collector.saveAnswer({ id: a.id, companyId: c.id, question: 'values', answer: '수정', evidence: [{ pageId: pg.page.id, quote: '바꿔 쓴 문장이라 본문에 없습니다' }] }), (e) => e.code === 'EVIDENCE_NOT_FOUND');
  const u = await t.collector.saveAnswer({ id: a.id, companyId: c.id, question: 'values', answer: '수정됨', evidence: [], baseHash: a.contentHash });
  assert.equal(u.body, '수정됨');
  await assert.rejects(() => t.collector.saveAnswer({ id: a.id, companyId: c.id, question: 'values', answer: '또 수정', evidence: [], baseHash: a.contentHash }), (e) => e.code === 'CONFLICT');
  await t.done();
});

test('직무 보고서: 저장한 공고로 연도×연차 표를 만든다', async () => {
  const t = await setup();
  const role = await t.library.create('role', { name: '백엔드' });
  for (const [title, level, year] of [['a', 'entry', 2025], ['b', 'senior', 2023]]) {
    await t.collector.savePosting({ fields: { title, level, year, roleId: role.id, duties: ['API 개발'], keywords: ['java'] }, body: 'x' });
  }
  const r = await t.collector.roleReport({ roleId: role.id });
  assert.equal(r.table[2025].entry.total, 1);
  assert.equal(r.table[2023].senior.total, 1);
  assert.equal(r.keywords[0].keyword, 'java');
  await assert.rejects(() => t.collector.roleReport({ roleId: '../x' }));
  await t.done();
});

test('페이지를 휴지통으로 보내면 원문 파일도 함께 옮긴다', async () => {
  const t = await setup({ 'https://www.a.co.kr/about': { html: fx('euckr-home.html') } });
  const c = await t.library.create('company', { name: 'A', homepageUrl: 'https://www.a.co.kr' });
  const r = await t.collector.capturePage({ companyId: c.id, url: 'https://www.a.co.kr/about' });
  const srcPath = r.page.path.replace(/\.md$/, '.source.html.txt');
  await t.library.trash(r.page.id);
  assert.ok(!fsSync.existsSync(srcPath));
  assert.ok(!fsSync.existsSync(r.page.path));
  await t.done();
});

// ---- 채용 페이지 확인 (company:checkCareers)
const CAREERS_HTML = `<html><body>
  <nav><a href="/login">로그인</a><a href="/privacy">개인정보처리방침</a><a href="/about">회사 소개</a></nav>
  <ul>
    <li><a href="/jobs/1234?utm_source=x">백엔드 개발자 (신입) 채용</a></li>
    <li><a href="https://boards.example.com/p/777">프론트엔드 엔지니어 모집</a></li>
    <li><a href="/recruit/notice/55">2026 상반기 인턴 공고</a></li>
    <li><a href="mailto:hr@testco.kr">문의</a></li>
    <li><a href="javascript:void(0)">지원하기</a></li>
    <li><a href="#top">맨 위로</a></li>
    <li><a href="/jobs/1234">백엔드 개발자 (신입) 채용</a></li>
  </ul></body></html>`;

async function careersSetup(extra = {}, companyData = {}) {
  const url = 'https://www.testco.kr/careers';
  const t = await setup({ [url]: { html: CAREERS_HTML }, ...extra });
  const company = await t.library.create('company', { name: '테스트(주)', homepageUrl: 'https://www.testco.kr', careersUrl: url, ...companyData });
  return { ...t, company, url };
}

test('checkCareers: careersUrl 하나만 불러와 공고로 보이는 링크 후보를 돌려준다 (후보는 가져오지 않음)', async () => {
  const t = await careersSetup();
  const r = await t.collector.checkCareers({ companyId: t.company.id });
  assert.deepEqual(t.calls, [t.url]);
  const urls = r.candidates.map((c) => c.url);
  assert.ok(urls.includes('https://www.testco.kr/jobs/1234?utm_source=x'));
  assert.ok(urls.includes('https://boards.example.com/p/777'));
  assert.ok(urls.includes('https://www.testco.kr/recruit/notice/55'));
  assert.ok(!urls.some((u) => /login|privacy|mailto|javascript|about/.test(u)));
  assert.ok(r.candidates.every((c) => typeof c.text === 'string'));
  assert.equal(r.companyName, '테스트(주)');
  // 글자만 돌려준다 (후보 URL 은 문자열)
  assert.ok(r.candidates.every((c) => typeof c.url === 'string' && c.url.startsWith('http')));
  await t.done();
});

test('checkCareers: 이미 저장한 공고·추천함 항목은 표시한다', async () => {
  const t = await careersSetup();
  await t.library.create('inbox', { url: 'https://boards.example.com/p/777', normalizedUrl: 'https://boards.example.com/p/777', title: 'x', status: 'new' }, '');
  const r = await t.collector.checkCareers({ companyId: t.company.id });
  const hit = r.candidates.find((c) => c.url === 'https://boards.example.com/p/777');
  assert.equal(hit.duplicateOf?.kind, 'inbox');
  await t.done();
});

test('checkCareers: 채용 주소 없음·허용 도메인 밖·robots/차단은 거부', async () => {
  const t = await careersSetup({}, {});
  const none = await t.library.create('company', { name: '없음(주)', homepageUrl: 'https://www.none.kr' });
  await assert.rejects(() => t.collector.checkCareers({ companyId: none.id }), (e) => e.code === 'NO_CAREERS_URL');
  const out = await t.library.create('company', { name: '밖(주)', homepageUrl: 'https://www.out.kr', careersUrl: 'https://jobs.other-site.com/c' });
  await assert.rejects(() => t.collector.checkCareers({ companyId: out.id }), (e) => e.code === 'DOMAIN_NOT_ALLOWED');
  await assert.rejects(() => t.collector.checkCareers({ companyId: 'nope' }), /회사/);
  assert.equal(t.calls.length, 0);
  await t.done();
});

test('checkCareers: 가짜 fetcher 의 리다이렉트 도메인 이탈은 hostFilter 로 막힌다', async () => {
  const url = 'https://www.testco.kr/careers';
  const t = await setup({ [url]: { html: CAREERS_HTML, finalUrl: 'https://evil.example.org/x' } });
  const company = await t.library.create('company', { name: '테스트(주)', homepageUrl: 'https://www.testco.kr', careersUrl: url });
  await assert.rejects(() => t.collector.checkCareers({ companyId: company.id }), (e) => e.code === 'DOMAIN_NOT_ALLOWED');
  await t.done();
});

test('extractJobLinks: 중복 제거·점수순·최대 50개, 깊은 HTML 은 worker 래퍼가 거부', async () => {
  const { extractJobLinks } = await import('../src/core/extract.js');
  const many = Array.from({ length: 80 }, (_, i) => `<a href="/jobs/${1000 + i}">개발자 ${i} 채용</a>`).join('');
  const r = extractJobLinks(`<body>${many}</body>`, { url: 'https://a.example/c' });
  assert.equal(r.candidates.length, 50);
  assert.equal(r.totalLinks, 80);
  assert.deepEqual(extractJobLinks('<a href="/x">홈</a>', { url: 'https://a.example/' }).candidates, []);
  const { isolatedExtractor } = await import('../src/core/extractWorker.js');
  const viaWorker = await isolatedExtractor.links('<a href="/jobs/1234">백엔드 채용 공고</a>', { url: 'https://a.example/' });
  assert.equal(viaWorker.candidates[0].url, 'https://a.example/jobs/1234');
  await assert.rejects(() => isolatedExtractor.links('<div>'.repeat(5000), {}), (e) => e.code === 'EXTRACT_TOO_DEEP');
});
