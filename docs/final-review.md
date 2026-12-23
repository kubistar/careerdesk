# 최종 리뷰 결과 (reviewer) — 고칠 목록

재현 스크립트는 리뷰 담당의 로컬 임시 폴더에만 있음(저장소에 넣지 않음). 아래 항목은 "수정 A·B"에서 모두 반영됨.

## 높음
- **H1. MCP가 설정에서 바꾼 라이브러리 위치를 무시** — `src/main/mcpMode.js:52`, `src/mcp/standalone.js:17`(`resolveLibraryPath({argv, env})`에 config 빠짐), `src/mcp/server.js:53`, `src/main/config.js:72-78`. 고칠 것: mcpMode·standalone 모두 앱과 같은 `loadConfig({argv, env})`로 경로 결정, `refreshState`도 앱과 같은 config 파일 읽기. 테스트: APPDATA 바꾸고 포인터 config 둔 뒤 `cd_overview.libraryPath` 비교.
- **H2. AI 초안 채택 시 원본 내용 삭제** — `src/renderer/views/drafts.js:24-33`(원본에만 값 있는 줄도 체크 기본 켜짐), `src/core/drafts.js:94-100`(빈 값 그대로 복사, fields 없으면 COPY_FIELDS 전체). 고칠 것: 기본 체크는 "초안 값이 비어 있지 않고 원본과 다를 때"만, core에서 빈 값·기본값 복사 금지, star는 칸 단위 합치기, 채택 전 원본 사본을 `.trash`에, COPY_FIELDS 전부 비교 화면에 표시(면접 질문 companyId·evidenceExperienceIds·valueRefs, 경험 teamSize·tags 포함). 면접 질문의 scope/category 기본값 덮어쓰기도.

## 중간
- **M1. 버전 번호 빈 자리 재사용** — `src/core/fsutil.js:93-96`, `src/core/documents.js:200`. 기존 vNNN 최대값+1부터, EEXIST면 다음.
- **M2. 연도 없는 마감일이 연말에 작년으로** — `src/core/extract.js:151-161, 177, 312, 378, 396`. 연도 없는 날짜가 오늘보다 60일 넘게 이전이면 다음 해, 범위 안에서 월이 줄면 다음 해. 테스트는 기준일 주입.
- **M3. 면접 연습 중 저장할 때마다 덱 재섞임** — `src/renderer/views/interview.js:255-266`, `src/renderer/app.js:110-111, 122-135`. 자기 저장 직후 변경 알림 무시(또는 연습 화면·공고 편집·홈페이지 본문 보기는 자동 새로고침에서 제외하고 띠만).
- **M4. 시작 실패 시 아무 표시 없이 종료** — `src/main/main.js:13-16, 109`. `dialog.showErrorBox`로 이유 표시 + "기본 위치로 열기" 선택지.
- **M5. 경험↔공고·직무 키워드 연결 한쪽만** — 공고 상세에 "이 공고에 연결한 경험", 직무 비교 키워드 줄에 연결한 경험 표시 (`postingDetail.js:91-99`, `roleCompare.js:65-68`).
- **M6. 라이브러리 두 번 옮기면 설정 기본값으로** — `src/main/config.js:72-78, 54-59`. chooseLibrary 때 현재 설정 전체를 새 위치 configPath와 포인터에 모두 쓰기.
- **M7. 최근 활동에서 앱 기록 사라짐** — `src/core/activity.js:37-39`. 파일명 날짜(또는 mtime)로 정렬 후 자르기.
- **M8. 채용 페이지 확인이 깨진 링크 하나로 실패** — `src/core/extract.js:470` decodeURIComponent try/catch.

## 낮음
- L1 `postings.js:133-138` 마감 방식이 date가 아니면 deadline null.
- L2 `applications.js:28`, `dashboardData.js:20` 지원 현황 마감이 공고 마감 변경을 따라가게(공고 값 우선 또는 동기화).
- L3 `postings.js:107-113, 158-164`, `postingDetail.js:110-111` 편집 폼은 기존 companyId 유지, "기업 목록에도 추가" 기본 체크는 새 공고일 때만.
- L4 `electron-builder.yml:30-33`, `README.md:15` NSIS가 현재 사용자/모든 사용자 선택 페이지를 띄움 → 현재 사용자 고정(perMachine false + 선택 페이지 숨김 설정) 또는 README 수정.
- L5 `--mcp` 시작 시 stdout `"\r\n"` — 출처 조사, 가능하면 제거(README에 Codex 미검증 명시).
- L6 `src/mcp/server.js:61` `library.init()` rejection 처리 → 도구 호출 때 오류 응답.
- L7 `src/mcp/tools.js:329-333, 343-350, 370-377` company 비공개면 cd_add_company·답 추가·페이지 저장도 "비공개 설정됨".
- L8 `tools.js:356-358` createPage에 origin 넘겨 처음부터 AI 출처로.
- L9 `app.js:110-111` 클릭 편집(칩 ×, 문항 삭제, 행 삭제)도 dirty로.
- L10 `companyDetail.js:116-121` 채용 페이지 후보 추천함 추가는 `addInboxItem`(origin user, 정규화·중복 검사) 경유 IPC로.
- L11 `fsutil.js:126-131, 143-144` 잠금 소유 토큰 확인 후 해제, 긴 작업은 잠금 갱신(또는 stale 기준 상향 + 토큰).
- L12 `mcpMode.js:16-19` EAGAIN은 재시도(짧은 대기).
- L13 `postings.js:241-249` 모달 닫은 뒤 수락 실패는 토스트로.

# 3차 보안 점검 결과 (security-checker) — 고칠 목록

재현 스크립트는 점검 담당의 로컬 임시 폴더에만 있음(저장소에 넣지 않음).

## 출시 전 꼭
- **S-A. 깊이 사전검사 정규식 제곱 시간(메인 스레드 DoS)** — `src/core/extractWorker.js:29`의 `/<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)[^>]*?(\/?)>/g`, `:72`에서 메인 실행. `'<a'.repeat(k)` 320KB → 26.6초. 고칠 것: 깊이 계산을 한 글자씩 훑는 선형 스캐너로(또는 worker 안으로). 재현 입력 테스트(3MB도 1초 안).
- **S-B. MCP가 위치 포인터 무시 + 포인터가 aiVisibility를 기본값으로 덮음** — `src/main/mcpMode.js:52`, `src/main/config.js:75`. (리뷰 H1·M6과 같은 뿌리) 포인터에는 libraryPath만 두거나 현재 설정 전체 보존, MCP는 앱과 같은 loadConfig. 위치 바꾸면 설정 화면에 "AI 연결 다시 등록" 안내.

## 낮음
- #6 남은 것: `[::ffff:0:7f00:1]`(::ffff:0:0/96) 통과 — `fetcher.js:58,63` 이 대역도 안쪽 IPv4 검사.
- #7 남은 것: `robots.js:99` `token.startsWith(a)` → 제품 토큰과 정확히 같을 때만(대소문자 무시). `User-agent: c`가 careerdesk에 적용되면 안 됨.
- #11 선택: electron-builder `files`에서 `src/main/smoke.js` 제외(제외해도 앱이 import 안 하게 동적 import로).
- #16: `npm audit fix`(--force 없이)로 tar만 올라가는지 확인, 안 되면 그대로.
- MCP 비공개 존재 확인 통로 — `tools.js:419,439`(draftFor 대상), cd_add_document_version(비공개 doc), `:332`(비공개 회사 existed), `:375`(비공개 회사 answer missing 응답), `:172`(inbox 비공개여도 개수). 쓰기 도구도 대상 종류가 비공개면 PRIVATE, 개요 개수도 숨김. (리뷰 L7 포함)
- capture 유출 통로 좁히기 — MCP 수집은 https만·기본 포트만, `;`와 비ASCII 경로 거부, 경로 120자, 하위 도메인은 사용자가 넣은 정확한 호스트만(allowedDomains 항목과 정확히 같거나 사용자가 명시한 하위 도메인), `fetcher.js:251` robots.txt 요청에도 같은 hostFilter, 공용 접미사 목록 확장(oopy.io, imweb.me, cafe24.com, greetinghr.com, ninehire.site, ngrok-free.app, trycloudflare.com, wixsite.com, webflow.io, blogspot.com, tistory.com, naver.com 하위 blog.naver.com 등 호스팅·사이트 빌더).
- origin:"ai" 레코드의 본문·자유 텍스트(companyAnswer 본문 `tools.js:266`, postingAnalysis, AI 초안 회사 이름)도 `untrusted_ai_text`로 분리.
- release.yml: GH_TOKEN env를 빌드·업로드 단계로만, checkout `persist-credentials: false`, 액션은 커밋 SHA 고정(SHA를 모르면 태그 유지하고 주석으로 TODO).
- 참고: 없는 LOCALAPPDATA 폴더를 주면 패키징 exe `--mcp`가 응답 없이 종료 — 원인 확인, 가능하면 처리.
