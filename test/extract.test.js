import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  extractPosting, extractPastedPosting, extractCompanyPage, splitSections, extractDeadline, findDates,
  levelFromYears, parseExperience, extractLevel, guessSection, matchHeading, suggestKeywords,
} from '../src/core/extract.js';
import { decodeBody } from '../src/core/fetcher.js';

const fx = (n) => fs.readFileSync(new URL(`./fixtures/${n}`, import.meta.url));
const now = new Date(2025, 2, 10);

test('JSON-LD 공고: 제목·회사·마감·신입·섹션', () => {
  const r = extractPosting(fx('jsonld-posting.html').toString('utf8'), { url: 'https://www.testco.kr/jobs/1', now });
  assert.equal(r.method, 'jsonld');
  assert.equal(r.title, '백엔드 개발자 (신입)');
  assert.equal(r.companyName, '테스트컴퍼니');
  assert.equal(r.deadline, '2025-03-31');
  assert.equal(r.deadlineType, 'date');
  assert.equal(r.level, 'entry');
  assert.equal(r.year, 2025);
  assert.equal(r.sourceSite, 'testco.kr');
  assert.deepEqual(r.duties, ['Java/Spring 기반 API 개발', 'MySQL 데이터 모델링']);
  assert.deepEqual(r.requirements, ['컴퓨터공학 또는 관련 전공', 'REST API 개발 경험']);
  assert.deepEqual(r.preferred, ['AWS 사용 경험', 'Docker 활용 경험']);
  assert.ok(!r.text.includes('스크립트는 읽지 않음'));
  assert.ok(r.keywords.includes('java') && r.keywords.includes('aws') && r.keywords.includes('docker'));
  assert.equal(r.spa, false);
});

test('og 메타만 있는 공고: og 제목·사이트, 본문에서 섹션·마감·연차', () => {
  const r = extractPosting(fx('og-only.html').toString('utf8'), { url: 'https://jobs.sample.com/9', now });
  assert.equal(r.method, 'og');
  assert.equal(r.title, '데이터 분석가 (경력 3년 이상)');
  assert.equal(r.companyName, '샘플주식회사');
  assert.equal(r.deadline, '2025-04-20');
  assert.equal(r.level, 'junior');
  assert.match(r.levelText, /3년/);
  assert.deepEqual(r.duties, ['SQL 기반 지표 분석', 'Tableau 대시보드 운영']);
  assert.deepEqual(r.requirements, ['SQL 활용 능력', '통계 지식']);
  assert.deepEqual(r.preferred, ['Python 분석 경험', '광고 데이터 경험']);
  assert.ok(!r.text.includes('메뉴 홈 채용'), 'nav 는 제외');
  assert.ok(!r.text.includes('개인정보처리방침'), 'footer 는 제외');
  assert.ok(!r.preferred.includes('자율 출퇴근'), '복지 섹션은 우대사항에 섞이지 않음');
});

test('SPA 껍데기: 붙여넣기 권장 경고', () => {
  const r = extractPosting(fx('spa-shell.html').toString('utf8'), { now });
  assert.equal(r.spa, true);
  assert.ok(r.warnings.some((w) => w.includes('붙여넣기')));
  assert.equal(r.level, 'unknown');
});

test('EUC-KR 홈페이지: charset 감지와 본문 추출', () => {
  const buf = fx('euckr-home.html');
  assert.ok(!buf.toString('utf8').includes('고객의 내일'), '실제로 UTF-8 이 아닌 파일');
  const html = decodeBody(buf, 'text/html');
  const r = extractCompanyPage(html, { url: 'https://www.a.co.kr/company/about' });
  assert.equal(r.title, '회사 소개');
  assert.match(r.text, /고객의 내일을 만듭니다/);
  assert.match(r.text, /정직과 신뢰/);
  assert.equal(r.section, 'about');
  assert.equal(decodeBody(buf, 'text/html; charset=EUC-KR').includes('정직과 신뢰'), true);
  assert.equal(decodeBody(Buffer.from('안녕', 'utf8'), 'text/html; charset=bogus-xx'), '안녕');
});

test('섹션 분리: 제목 변형과 항목 정리', () => {
  const t = ['■ 담당업무', '- 서버 개발', '2. 장애 대응', '자격요건 : ', '• 학사 이상', 'Responsibilities', '* build things', '[우대사항] 영어 가능자', '근무조건', '주 5일'].join('\n');
  const r = splitSections(t);
  assert.deepEqual(r.duties, ['서버 개발', '장애 대응', 'build things']);
  assert.deepEqual(r.requirements, ['학사 이상']);
  assert.deepEqual(r.preferred, ['영어 가능자']);
});

test('제목이 아닌 긴 문장은 섹션 제목으로 보지 않는다', () => {
  assert.equal(matchHeading('주요업무를 소개합니다 많은 일이 있어요'), null);
  assert.equal(matchHeading('주요업무').section, 'duties');
  assert.equal(matchHeading('Nice to have:').section, 'preferred');
  assert.equal(matchHeading('복지').section, 'other');
});

test('마감일: 범위의 끝, 상시, 채용 시 마감, 없음', () => {
  assert.deepEqual(extractDeadline('접수기간: 2025.04.01 ~ 2025.04.20'), { deadline: '2025-04-20', deadlineType: 'date' });
  assert.deepEqual(extractDeadline('마감일 2025년 5월 3일 18시', {}), { deadline: '2025-05-03', deadlineType: 'date' });
  assert.deepEqual(extractDeadline('지원기간 4월 1일 ~ 4월 30일', { refYear: 2025 }), { deadline: '2025-04-30', deadlineType: 'date' });
  assert.deepEqual(extractDeadline('접수 마감: 상시채용'), { deadline: null, deadlineType: 'rolling' });
  assert.deepEqual(extractDeadline('채용 시 마감'), { deadline: null, deadlineType: 'until_filled' });
  assert.deepEqual(extractDeadline('충원 시까지 모집'), { deadline: null, deadlineType: 'until_filled' });
  assert.deepEqual(extractDeadline('좋은 회사입니다'), { deadline: null, deadlineType: 'unknown' });
});

test('findDates: 잘못된 날짜는 버린다', () => {
  assert.deepEqual(findDates('2025-02-30 ~ 2025-03-01', 2025), ['2025-03-01']);
  assert.deepEqual(findDates('3/15 까지', 2025), ['2025-03-15']);
});

test('연차 경계: 기본 0/3/7, 설정으로 바꿀 수 있다', () => {
  assert.equal(levelFromYears(0), 'entry');
  assert.equal(levelFromYears(1), 'junior');
  assert.equal(levelFromYears(3), 'junior');
  assert.equal(levelFromYears(4), 'mid');
  assert.equal(levelFromYears(7), 'mid');
  assert.equal(levelFromYears(8), 'senior');
  assert.equal(levelFromYears(4, { entryMaxYears: 1, juniorMaxYears: 5, midMaxYears: 9 }), 'junior');
});

test('연차 문구 해석: 신입, n년 이상, n~m년, 무관, 인턴', () => {
  assert.equal(parseExperience('신입').years, 0);
  assert.equal(parseExperience('경력 5년 이상').years, 5);
  assert.equal(parseExperience('3~5년').years, 3);
  assert.equal(parseExperience('경력무관').years, 0);
  assert.equal(parseExperience('인턴').years, 0);
  assert.equal(parseExperience('신입/경력 3년 이상').years, 0);
  assert.equal(parseExperience('좋은 회사'), null);
  assert.equal(extractLevel({ title: '시니어 개발자 (10년 이상)' }).level, 'senior');
  assert.equal(extractLevel({ title: '개발자', text: '경력: 4년 이상' }).level, 'mid');
  assert.deepEqual(extractLevel({ title: '개발자', text: '내용' }), { level: 'unknown', levelText: '' });
  assert.equal(extractLevel({ title: '개발자 (경력 5년)' }, { entryMaxYears: 0, juniorMaxYears: 5, midMaxYears: 9 }).level, 'junior');
});

test('붙여넣기: 제목·섹션·마감', () => {
  const text = '프론트엔드 개발자 (신입)\n주요업무\n- React 화면 개발\n자격요건\n- JS 기본기\n접수기간 2025-06-01 ~ 2025-06-15';
  const r = extractPastedPosting(text, { companyName: ' 가나다 ', now });
  assert.equal(r.title, '프론트엔드 개발자 (신입)');
  assert.equal(r.companyName, '가나다');
  assert.equal(r.level, 'entry');
  assert.equal(r.deadline, '2025-06-15');
  assert.deepEqual(r.duties, ['React 화면 개발']);
  assert.ok(r.keywords.includes('react'));
});

test('붙여넣기: 섹션을 못 나누면 경고', () => {
  const r = extractPastedPosting('그냥 길게 쓴 글입니다.', { now });
  assert.ok(r.warnings.length > 0);
});

test('공고 HTML 은 텍스트로만 나온다 (태그·스크립트 제거)', () => {
  const html = '<html><body><p>안녕 <b>세상</b></p><script>alert(1)</script><img src=x onerror=alert(1)><style>p{}</style>' + '<p>내용이 충분히 길어야 합니다. '.repeat(20) + '</p></body></html>';
  const r = extractPosting(html, { now });
  assert.ok(!/[<>]/.test(r.text) && !r.text.includes('alert'));
});

test('guessSection: 경로·제목으로 구분', () => {
  assert.equal(guessSection('https://a.com/about-us'), 'about');
  assert.equal(guessSection('https://a.com/ko/vision'), 'vision');
  assert.equal(guessSection('https://a.com/recruit/jobs'), 'careers');
  assert.equal(guessSection('https://a.com/ir/report'), 'ir');
  assert.equal(guessSection('https://a.com/x', '핵심가치'), 'culture');
  assert.equal(guessSection('https://a.com/zzz'), 'other');
});

test('suggestKeywords: 단어 경계, 중복 없음', () => {
  const k = suggestKeywords('We use Java and JavaScript, plus SQL. Go is nice. goal oriented');
  assert.ok(k.includes('java') && k.includes('javascript') && k.includes('sql') && k.includes('go'));
  assert.equal(new Set(k).size, k.length);
  assert.ok(!suggestKeywords('goal oriented team').includes('go'));
});
