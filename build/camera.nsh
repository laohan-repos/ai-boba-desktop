; Keep ownership, shared DLL checks and handover in the camera helper so
; that the same rules apply to installation, removal and in-app repair.
!define BOBA_HOST "$INSTDIR\resources\virtual-camera\vomate-camera.exe"

!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

; The native DirectShow camera is only built for the x64 installer.
!ifndef APP_ARM64
!macro customInstall
  Push $0
  DetailPrint "正在安装播吧虚拟摄像头…"
  nsExec::ExecToLog /TIMEOUT=15000 '"${BOBA_HOST}" --install'
  Pop $0
  ${If} $0 != "0"
    MessageBox MB_OK|MB_ICONEXCLAMATION "摄像头组件未能注册。录制仍可使用，请在播吧伴侣的「设置 → 通用」中重试安装。" /SD IDOK
  ${EndIf}
  Pop $0
!macroend

!macro customUnInstall
  Push $0
  ${If} ${FileExists} "${BOBA_HOST}"
    nsExec::ExecToLog /TIMEOUT=10000 '"${BOBA_HOST}" --uninstall'
    Pop $0
    ${If} $0 != "0"
      DetailPrint "无法注销播吧虚拟摄像头。"
    ${EndIf}
  ${EndIf}
  Pop $0
!macroend
!endif
