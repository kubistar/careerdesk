# CareerDesk

취준생용 데스크톱 앱(Windows · macOS)입니다. 채용 공고, 기업분석, 경험(STAR), 면접 질문, 이력서·자소서 버전, 지원 현황을 한 곳에서 관리합니다.
가입도 서버도 없습니다. 모든 기록은 내 컴퓨터의 폴더에 일반 파일(`.md`, `.json`)로 저장됩니다.
앱에는 AI 키가 없습니다. 대신 Claude Code, Claude Desktop, Codex 같은 외부 AI를 연결하면(MCP) 같은 폴더를 읽고 "추천함"과 "AI 초안"에 **추가만** 할 수 있습니다. 삭제·수정·제출은 사람만 합니다.

> 서명·공증을 하지 않은 무료 배포본입니다. 처음 실행할 때 경고가 나오는 것이 정상입니다. 아래 설치 방법을 따라 주세요.

## 설치

### Windows

1. [최신 릴리스](https://github.com/kubistar/careerdesk/releases/latest)에서 `CareerDesk-Setup-<버전>.exe`를 받아 실행합니다.
2. "Windows의 PC 보호" 화면(SmartScreen)이 나오면 **추가 정보 → 실행**을 누릅니다.
3. 설치 폴더를 고르고 설치합니다. "모든 사용자/현재 사용자" 선택 화면은 나오지 않습니다. 항상 현재 사용자 계정에만 설치되며 관리자 권한이 필요 없습니다.

제거해도 내 기록(데이터 폴더)은 지워지지 않습니다.

### macOS

1. [최신 릴리스](https://github.com/kubistar/careerdesk/releases/latest)에서 내 Mac에 맞는 dmg를 받습니다. Apple 칩(M1~)은 `CareerDesk-<버전>-arm64.dmg`, Intel Mac은 `CareerDesk-<버전>-x64.dmg`입니다.
2. dmg를 열어 CareerDesk를 응용 프로그램 폴더로 옮깁니다.
3. 처음 열 때 "확인되지 않은 개발자" 경고가 나오면 **시스템 설정 → 개인정보 보호 및 보안**에서 아래쪽의 **그래도 열기**를 누릅니다.
4. 그래도 "손상되었기 때문에 열 수 없습니다"라고 나오면 터미널에서 격리 속성을 지웁니다.

   ```sh
   xattr -dr com.apple.quarantine /Applications/CareerDesk.app
   ```

### Homebrew (macOS)

```sh
brew tap kubistar/careerdesk
brew install --cask careerdesk
```

tap 저장소는 [kubistar/homebrew-careerdesk](https://github.com/kubistar/homebrew-careerdesk)입니다. Homebrew로 설치해도 서명이 없으므로 처음 실행할 때 위의 "그래도 열기"가 필요할 수 있습니다.
`brew uninstall --cask careerdesk`는 앱만 지우고 내 기록은 남깁니다.

## 내 데이터

| | 위치 |
|---|---|
| Windows | `%APPDATA%\CareerDesk\Library` |
| macOS | `~/Library/Application Support/CareerDesk/Library` |

- 설정 파일 `config.json`은 Library 폴더의 바로 위 폴더에 있습니다. 설정 화면에서 위치를 바꿀 수 있습니다. 바꾸면 **다음 실행부터** 앱과 AI 연결(MCP) 모두 새 위치를 씁니다(기존 파일은 옮기지 않습니다). 이미 켜져 있는 AI 연결은 껐다 켜야 새 위치를 봅니다.
- **백업은 Library 폴더를 통째로 복사**하면 됩니다. 복사해 둔 폴더를 다시 가리키면 그대로 이어서 쓸 수 있습니다.
- **OneDrive, iCloud Drive, Dropbox 같은 동기화 폴더 안에는 두지 마세요.** 앱과 AI가 동시에 파일을 쓰는 구조라 동기화 프로그램이 파일을 잠그거나 충돌 사본을 만들 수 있습니다. 백업은 동기화 폴더 밖에서 복사하세요.
- 삭제한 항목은 `Library/.trash`로 옮겨지며 자동으로 비우지 않습니다.
- 앱을 지울 때 데이터 폴더는 지우지 않습니다(NSIS 제거 시 `deleteAppDataOnUninstall: false`, Homebrew `zap`에도 Library 없음). 필요하면 직접 지우세요.

## AI 연결 (MCP)

설정 화면의 "AI 연결"에서 내 컴퓨터의 실제 경로가 들어간 스니펫을 복사할 수 있습니다. 아래는 형태 예시입니다(`<CareerDesk 실행 파일>`은 설치된 CareerDesk.exe 또는 CareerDesk.app 안의 실행 파일 경로).

Claude Code

```sh
claude mcp add --scope user careerdesk -- "<CareerDesk 실행 파일>" --mcp
```

Claude Desktop (`claude_desktop_config.json`)

```json
{
  "mcpServers": {
    "careerdesk": { "command": "<CareerDesk 실행 파일>", "args": ["--mcp"] }
  }
}
```

Codex (`~/.codex/config.toml`)

```toml
[mcp_servers.careerdesk]
command = '<CareerDesk 실행 파일>'
args = ['--mcp']
```

- `--mcp`로 실행하면 창 없이 MCP 서버로만 동작합니다. AI 프로그램 하나당 프로세스가 하나 뜨고, 프로세스당 메모리를 약 100MB 씁니다.
- AI는 새 파일만 만들 수 있고(도구 15개), 만든 것은 모두 "AI 초안"으로 표시됩니다. 사용자가 앱에서 채택하기 전에는 내 기록에 섞이지 않습니다.
- **AI 초안을 채택하면** 체크한 칸만 원본에 옮기고(초안이 비어 있거나 원본과 같은 칸은 옮기지 않습니다), 채택하기 전의 원본은 `Library/.trash`에 사본으로 남습니다.
- 이력서·자소서는 **기본 비공개**입니다(설정 > AI 공개 범위에서 서류가 꺼져 있음). 그래서 기본 설정에서는 서류 초안 추가 도구(`cd_add_document_version`)도 "비공개 설정됨"이라고만 답하고 아무것도 만들지 않습니다. 서류 초안을 받으려면 설정에서 서류 공개를 켜세요.
- **확인 상태**: MCP 공식 SDK 클라이언트로 왕복을 확인했습니다(`npm run smoke:mcp`, 패키징본 포함). **Codex에 실제로 붙여 보는 확인은 아직 하지 못했습니다(미검증).** 위 Codex 설정 예시는 형식만 맞춘 것입니다.
- `--mcp`로 실행하면 시작할 때 표준 출력(stdout)에 빈 줄이 한 번 찍힙니다. Electron이 시작하면서 내는 것이라 앱 코드에서 없앨 수 없습니다. 대부분의 MCP 클라이언트는 빈 줄을 무시하지만, 출력 형식을 엄격하게 검사하는 클라이언트는 문제 삼을 수 있습니다.
- MCP SDK는 v2(`@modelcontextprotocol/server` 2.6.0)를 골랐습니다. npm의 최신 안정판이 v2이고 `serveStdio`가 공식 문서에 안정판으로 올라 있어서입니다.

## 노션 연동

노션에 이미 쓰는 공고 DB 와 앱의 공고·지원 현황을 양쪽으로 맞춥니다. 설정 화면의 "노션 연동" 카드에서 합니다.

1. notion.so/profile/integrations 에서 "내부 통합"을 만들고 "내부 통합 시크릿"을 복사해 설정 화면에 붙여 넣어 저장합니다.
2. 노션 공고 DB 페이지(또는 공고 DB 를 품은 대시보드 페이지)의 ··· 메뉴 → 연결에서 그 통합을 추가합니다. 상위 페이지에 추가하면 안의 DB 에도 적용됩니다.
3. 공고 DB 주소를 붙여 넣고(공고 DB 가 들어 있는 대시보드 페이지 주소도 됩니다. 그 안의 DB 중 속성이 가장 잘 맞는 것을 고릅니다) "연결 확인"을 누르면 DB 이름·행 수와 속성 매핑(공고명, 회사, 공고링크, 마감일, 지원일, 면접일, 메모, 지원상태)이 맞는지 보여 줍니다. 속성 이름이 다르면 매핑을 고칠 수 있습니다.
4. "미리보기"로 바뀔 내용(앱에 새로 만들 것, 노션에 새로 만들 것, 양쪽에서 고칠 것, 충돌, 연결 끊길 것)을 확인한 뒤 "동기화"를 누릅니다. 미리보기 없이는 동기화되지 않습니다.

- 처음 연결할 때 이미 앱에 있는 공고와 노션 행은 공고 링크(추적 파라미터 제외)가 같으면, 링크가 없으면 회사명((주)·㈜·주식회사·공백 제외)+공고명이 같으면 같은 공고로 봅니다.
- 마지막으로 맞춘 값을 기억해 두었다가, 한쪽만 바뀐 항목은 그쪽 값으로 맞춥니다. 양쪽이 모두 바뀐 항목은 충돌로 보여 주기만 하고, 미리보기에서 "노션 값으로/앱 값으로"를 고르기 전에는 건드리지 않습니다.
- 지원상태 대응: 관심=관심, 지원예정=준비, 서류제출=제출, 코테/과제=서류 합격, 면접=면접, 최종합격=최종·합격, 불합격=결과 불합격(단계 유지), 마감/포기=결과 포기(단계 유지). 단계 변경은 지원 기록의 단계 이력에 남습니다.
- 가져오기 범위: 전부 / 마감·포기 빼고(기본) / 진행 중만. 노션에 없는 앱 공고를 노션에 새 행으로 만드는 것은 끌 수 있습니다.
- **지우지 않습니다.** 앱에서 공고를 휴지통으로 보내거나 노션에서 행이 사라지면 연결만 끊고 알려 줍니다. 노션 페이지를 보관(삭제)하는 호출은 코드에 없습니다.
- 시크릿은 이 컴퓨터의 안전한 저장소(safeStorage)로 암호화해 앱 데이터 폴더(userData)에 따로 저장합니다. config.json·라이브러리 폴더·AI 연결(MCP)에는 들어가지 않고, 화면으로 다시 보여 주지도 않습니다. 안전한 저장소를 쓸 수 없는 환경에서는 저장을 거부합니다.
- 연결 기록(공고↔노션 행, 마지막으로 맞춘 값의 요약)은 `Library/.sync/notion.json`에 있습니다. 비밀은 없고 메모는 해시만 남깁니다.
- "앱이 켜져 있는 동안 30분마다 자동 동기화"는 기본이 꺼져 있고, 수동 동기화를 한 번 한 뒤에만 동작하며 충돌은 건드리지 않습니다.
- 노션 통신은 `api.notion.com`(공식 API, 버전 2025-09-03)으로만 나가며, 이 기능을 쓰지 않으면 노션에 접속하지 않습니다.

## 개인정보

- 서류(이력서·자소서)는 기본적으로 AI에게 공개하지 않습니다. 설정에서 켜기 전에는 AI가 읽지도, 서류 초안을 추가하지도 못합니다.
- 앱은 텔레메트리가 없습니다. 네트워크는 사용자가 누른 "공고 불러오기", "홈페이지 저장", "채용 페이지 확인", 그리고 사용자가 연결한 "노션 동기화"(자동 동기화를 켠 경우 30분마다)에서만 나갑니다. robots.txt를 지키고, 호스트별로 간격을 두며, 사설망 주소는 막습니다.
- 로그(`Library/.logs`)에는 ID와 도구 이름만 남고 본문은 남지 않습니다.
- 공고·홈페이지 HTML은 화면에 그리지 않고 텍스트만 뽑아 보여 줍니다.

## 개발

필요한 것: Node.js 24 (앱이 쓰는 Electron 45의 내장 Node와 같은 계열), npm.

```sh
npm ci
npm test                 # 단위·통합 테스트 (node:test)
npm run smoke -- --library <임시폴더>\Library   # 앱을 숨겨 띄워 모든 화면 확인 (실제 사용자 폴더 사용 안 함)
npm run smoke:mcp        # MCP 서버 왕복 확인 (개발 실행)
npm start                # 앱 실행 (내 실제 데이터 폴더를 씁니다)
npm run mcp:dev          # node 로 MCP 서버만 실행: node src/mcp/standalone.js --library <경로>
npm run dist:win         # dist/ 에 Setup.exe 와 win-unpacked 생성 (설치 파일 없이 폴더만: npm run dist:win -- --dir)
npm run dist:mac         # macOS 에서만: dmg 생성 (ad-hoc 서명)
```

패키징된 실행 파일로 MCP를 확인하려면(설치하지 않고):

```sh
node scripts/smoke-mcp.js --exe dist/win-unpacked/CareerDesk.exe --worker
npx @electron/fuses read --app dist/win-unpacked/CareerDesk.exe
```

구조: `src/core`(Electron 없는 순수 Node), `src/main`(창·IPC·보안), `src/mcp`(MCP 서버), `src/preload`, `src/renderer`(바닐라 JS, 화면은 `app://` 로 로드).

## 릴리스 방법

1. `package.json`의 `version`을 올리고 커밋합니다.
2. `git tag v0.1.0 && git push origin v0.1.0` (태그 이름은 `v` + 버전).
3. GitHub Actions의 Release 워크플로가 Windows Setup.exe, macOS dmg(arm64·x64)를 만들어 **Release 초안**으로 올립니다. 로그 끝(과 Actions 요약)에 파일별 sha256이 출력됩니다.
4. 초안을 확인하고 게시합니다.
5. Homebrew cask를 갱신합니다. `packaging/homebrew/Casks/careerdesk.rb`의 `version`과 `sha256`(arm64, x64 각각)을 새 값으로 바꾸고 tap 저장소(`homebrew-careerdesk`)의 `Casks/careerdesk.rb`로 올립니다.

### 포크해서 내 계정으로 배포하려면

`packaging/homebrew/Casks/careerdesk.rb`(url, homepage 두 곳), `package.json`(repository, dist 스크립트), 이 README의 `kubistar`를 내 GitHub 계정 이름으로 바꾸고, 같은 계정에 `homebrew-careerdesk` 저장소를 만들어 `Casks/careerdesk.rb`로 올립니다.

## 알려진 한계

- Windows 서명, macOS 서명·공증이 없습니다(그래서 경고가 나옵니다).
- 자동 업데이트가 없습니다. 새 버전은 Releases에서 받아 덮어 설치합니다.
- 로그인이 필요한 사이트(LinkedIn 등)는 자동 수집하지 않습니다. 내용을 복사해 붙여넣기로 저장하세요.
