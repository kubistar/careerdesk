; NSIS 사용자 정의 (electron-builder nsis.include). 설치 모드 선택 페이지("모든 사용자 / 현재 사용자")를 띄우지 않고
; 항상 현재 사용자로 설치한다 (관리자 권한 불필요). multiUserUi.nsh 의 PAGE_INSTALL_MODE 가 이 매크로를 부른 뒤
; isForceCurrentInstall 이 1이면 페이지 없이 현재 사용자 모드로 넘어간다. 제거 프로그램에도 같은 매크로가 쓰인다.
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend
