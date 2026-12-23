# 2단계 보안 점검 결과 (security-checker) — 고칠 목록

재현 스크립트와 audit 원본은 점검 담당의 로컬 임시 폴더에만 있음(저장소에 넣지 않음). 모든 항목은 이후 단계에서 수정됨 — 확인 결과는 `final-review.md` 아래쪽 "3차 보안 점검" 참고.

## 실패·중간 (먼저)
1. **cheerio 하위 의존성 DoS** (domutils 3.2.2 GHSA-qx47-vpjg-465w·GHSA-f3vc-4w2g-4762 외, parse5 7.3.0 CVE-2026-133245). 재현: `'<html><body>'+'<div>'.repeat(50000)+'x'+'</div>'.repeat(50000)` → extractPosting 79.7초 후 RangeError. 고친 cheerio 없음.
   - 고칠 것: (1) extract를 `worker_threads`(또는 utilityProcess)에서 실행, 5초 넘으면 terminate → "붙여넣기 권장". (2) 파싱 전 태그 중첩 깊이 간이 계산, 1000 넘으면 거부. (3) 앱 main과 MCP 둘 다 같은 격리 사용.
2. **robots.txt 와일드카드 정규식 ReDoS** (robots.js:34-40, :55). 재현: `User-agent: *\nDisallow: /*a*a*a*a*a*a*a*a*a*a*b`, 경로 `/`+`a`×40 → 50초.
   - 고칠 것: 정규식 대신 백트래킹 없는 와일드카드 비교(두 포인터 O(n·m)), 규칙 길이·개수·robots.txt 크기(500KB) 상한, 재현 입력을 테스트에.
3. **MCP capture 데이터 유출 통로** → 4단계 담당에게 반영 지시함(draft:false 회사 + 사용자 지정 allowedDomains만, 쿼리스트링 금지, 공용 접미사 거부).

## 낮음
4. extract.js:22-35 `nodeText` 재귀 → 명시적 스택 반복문 + 깊이 상한.
5. 차단 호스트 끝 점 우회: `https://www.linkedin.com./jobs/1` 통과 (urls.js:55-61, fetcher.js:190-192) → hostMatches 전에 끝 점 제거.
6. IPv6 특수 대역 누락 (fetcher.js:43-59): ::/96, ::ffff:0:0/96, 64:ff9b::/96, 64:ff9b:1::/48, 2002::/16(내부 IPv4 검사), 2001::/32, fec0::/10, 100::/64 차단.
7. robots UA 그룹 부분 문자열 매칭 (robots.js:45 `token.includes(a)`) → 같거나 접두사일 때만.
8. robots 퍼센트 인코딩 불일치 (robots.js:94) → 규칙·경로를 같은 인코딩으로 맞춰 비교.
9. robots 리다이렉트 중간 홉 미검사 (fetcher.js:236-243) → 매 홉 robots.check.
10. 리다이렉트 Location의 userinfo 허용 (fetcher.js:213-214) → username/password 있으면 거부.
11. `--smoke`가 배포본에서도 동작 (main.js:29-36, 92-95, 61) → `!app.isPackaged`일 때만, 항상 임시 라이브러리.
12. settings:set libraryPath 검증 없음 (config.js:21) → 절대 경로만, UNC·상대 거부, 변경은 main의 폴더 선택 대화상자로.
13. store 신뢰 경계: entity:update로 origin/draft/aiAgent/adoptedAt 변경 가능(store.js:232) → 채택 기능에서만. list()가 파일명과 다른 id 반환(store.js:150,187-189) → onError로.
14. 첨부 파일명: `CONIN$`, `CONOUT$`, `COM0`, `LPT0`, 위첨자 `COM¹` 예약어 추가, 양방향 제어문자 \u200e-\u200f, \u202a-\u202e, \u2066-\u2069 제거 (fsutil.js:160-181).
15. file:// 로드 + GrantFileProtocolExtraPrivileges (security.js:33, main.js:117) → 5단계에서 `protocol.handle('app', …)`로 옮기고 fuse 끔.
16. 개발 의존성 electron-builder 26.18.0 하위 tar·plist·minimatch·semver High → 빌드 PC 한정. 다운그레이드 금지, 패치 나오면 올림.
17. `.gitignore`에 `.env` 추가.

## 5단계에서 확인
- fuses: 설치본에서 `npx @electron/fuses read`로 계획서 5번 값 확인.
- git 저장소 생기면 `gitleaks git .`.
- 4단계 MCP 도구 재점검.
