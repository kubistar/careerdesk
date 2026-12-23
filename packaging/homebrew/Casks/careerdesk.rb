# 원본: https://github.com/kubistar/homebrew-careerdesk 의 Casks/careerdesk.rb (실제 설치는 그쪽을 쓴다).
# 릴리스 때마다 version 과 두 sha256 을 갱신한다 (Release 워크플로 로그·요약에 출력됨).
# 포크해서 배포할 때는 kubistar 를 내 GitHub 계정 이름으로 바꾼다.
cask "careerdesk" do
  arch arm: "arm64", intel: "x64"

  version "0.2.3"
  sha256 arm:   "04e4968e40ccbf82256d27b1ae26ef1c04fa50f76e7819afd2f71014b55db838",
         intel: "52e9689562d3ad34d29d1890b211a38c2de9c6dc0119ae30cf3814bbadac1b97"

  url "https://github.com/kubistar/careerdesk/releases/download/v#{version}/CareerDesk-#{version}-#{arch}.dmg"
  name "CareerDesk"
  desc "취준생용 데스크톱 앱: 공고·기업분석·경험·면접·서류를 내 컴퓨터 폴더에 모아 관리"
  homepage "https://github.com/kubistar/careerdesk"

  depends_on macos: :monterey

  app "CareerDesk.app"

  # 주의: 사용자 데이터(~/Library/Application Support/CareerDesk, Library 폴더)는 zap 에 넣지 않는다.
  # 지우면 취업 준비 기록이 사라지므로 삭제는 사용자가 직접 한다.
  zap trash: [
    "~/Library/Preferences/page.careerdesk.app.plist",
    "~/Library/Saved Application State/page.careerdesk.app.savedState",
  ]
end
