Unicode True
!include "LogicLib.nsh"
!include "FileFunc.nsh"
!include "MUI2.nsh"
Name "TypeR Studio Rust"
OutFile "${OUTFILE}"
RequestExecutionLevel user
InstallDir "$LOCALAPPDATA\Programs\TypeR Studio Rust"
Icon "${ICON}"
UninstallIcon "${ICON}"
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "TypeR Studio Rust"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "CompanyName" "ScanR"
VIAddVersionKey "FileDescription" "TypeR Studio Rust"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "ScanR"
SetCompressor /SOLID lzma
SilentInstall normal
ShowInstDetails nevershow
!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\typer-studio.exe"
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "French"
!define APPKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\TypeRStudioRust"
!define SCHEME "Software\Classes\typer-studio"
!define OPEN "Software\Classes\TypeRStudioRust.psd"
!define TYPER_OPEN_COMMAND '"$INSTDIR\typer-studio.exe" "%1"'

!define WEBVIEW2 "SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
LangString NeedsWebView ${LANG_ENGLISH} "TypeR Studio needs Microsoft Edge WebView2. Check your internet connection, or install the Evergreen Runtime from Microsoft, then retry."
LangString NeedsWebView ${LANG_FRENCH} "TypeR Studio a besoin de Microsoft Edge WebView2. Vérifiez votre connexion ou installez le module Evergreen de Microsoft, puis réessayez."
LangString CloseEditor ${LANG_ENGLISH} "Please close TypeR Studio Rust before installing."
LangString CloseEditor ${LANG_FRENCH} "Fermez TypeR Studio Rust avant de l’installer."

; The 32-bit registry view maps HKLM\SOFTWARE to WOW6432Node on Win64.
; Keep a minimal installer on machines where the Evergreen Runtime exists.
Function HasRuntime
  SetRegView 32
  ReadRegStr $0 HKLM "${WEBVIEW2}" "pv"
  StrCmp $0 "" per_user
  StrCmp $0 "0.0.0.0" per_user found
  per_user:
    ReadRegStr $0 HKCU "${WEBVIEW2}" "pv"
    StrCmp $0 "" missing
    StrCmp $0 "0.0.0.0" missing found
  missing:
    StrCpy $0 0
    Return
  found:
    StrCpy $0 1
FunctionEnd

Function EnsureRuntime
  Call HasRuntime
  StrCmp $0 1 ready
  InitPluginsDir
  System::Call 'kernel32::SetEnvironmentVariable(t "TYPER_SETUP_TEMP", t "$PLUGINSDIR")'
  retry:
    ; Check Authenticode and the publisher before starting Microsoft's installer.
    nsExec::ExecToStack `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -Command "$$ErrorActionPreference='Stop'; $$p=Join-Path $$env:TYPER_SETUP_TEMP 'WebView2.exe'; [Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; (New-Object Net.WebClient).DownloadFile('https://go.microsoft.com/fwlink/p/?LinkId=2124703',$$p); $$sig=Get-AuthenticodeSignature -LiteralPath $$p; if($$sig.Status -ne 'Valid' -or $$sig.SignerCertificate.GetNameInfo('SimpleName',$$false) -ne 'Microsoft Corporation'){exit 1}; exit (Start-Process -FilePath $$p -ArgumentList '/silent','/install' -PassThru -Wait).ExitCode"`
    Pop $0
    Pop $1
    Delete "$PLUGINSDIR\WebView2.exe"
    Call HasRuntime
    StrCmp $0 1 ready
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(NeedsWebView)" /SD IDCANCEL IDRETRY retry
    SetErrorLevel 1
    Abort
  ready:
FunctionEnd

Section "TypeR Studio"
  Call EnsureRuntime
  SetShellVarContext current
  SetOutPath "$INSTDIR"
  ; An update can start while the app is still closing. Never terminate it.
  StrCpy $1 0
  wait_for_editor:
    IfFileExists "$INSTDIR\typer-studio.exe" 0 unpack
    ClearErrors
    Rename "$INSTDIR\typer-studio.exe" "$INSTDIR\typer-studio.old"
    IfErrors 0 unpack
    Sleep 250
    IntOp $1 $1 + 1
    IntCmp $1 80 locked wait_for_editor locked
  locked:
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(CloseEditor)" /SD IDCANCEL IDRETRY wait_for_editor
    Abort
  unpack:
    ClearErrors
    !ifdef LOADER
      File /oname=WebView2Loader.dll "${LOADER}"
    !endif
    File /oname=typer-studio.exe "${PROGRAM}"
    IfErrors 0 installed
    Delete "$INSTDIR\typer-studio.exe"
    Rename "$INSTDIR\typer-studio.old" "$INSTDIR\typer-studio.exe"
    Abort
  installed:
    Delete "$INSTDIR\typer-studio.old"
    WriteUninstaller "$INSTDIR\Uninstall.exe"
    CreateShortcut "$SMPROGRAMS\TypeR Studio Rust.lnk" "$INSTDIR\typer-studio.exe"
    WriteRegStr HKCU "${APPKEY}" "DisplayName" "TypeR Studio Rust"
    WriteRegStr HKCU "${APPKEY}" "DisplayVersion" "${VERSION}"
    WriteRegStr HKCU "${APPKEY}" "Publisher" "ScanR"
    WriteRegStr HKCU "${APPKEY}" "DisplayIcon" "$INSTDIR\typer-studio.exe,0"
    WriteRegStr HKCU "${APPKEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
    WriteRegStr HKCU "${APPKEY}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
    WriteRegDWORD HKCU "${APPKEY}" "NoRepair" 1
    WriteRegDWORD HKCU "${APPKEY}" "NoModify" 1
    WriteRegStr HKCU "${OPEN}" "" "Photoshop Document"
    WriteRegStr HKCU "${OPEN}\DefaultIcon" "" "$INSTDIR\typer-studio.exe,0"
    WriteRegStr HKCU "${OPEN}\shell\open\command" "" '${TYPER_OPEN_COMMAND}'
    WriteRegStr HKCU "Software\Classes\.psd\OpenWithProgids" "TypeRStudioRust.psd" ""
    WriteRegStr HKCU "Software\Classes\.psb\OpenWithProgids" "TypeRStudioRust.psd" ""
    ReadRegStr $0 HKCU "${SCHEME}\shell\open\command" ""
    StrCmp $0 '${TYPER_OPEN_COMMAND}' scheme_done
    WriteRegStr HKCU "${APPKEY}" "PreviousProtocol" "$0"
    WriteRegStr HKCU "${SCHEME}" "" "URL:TypeR Studio"
    WriteRegStr HKCU "${SCHEME}" "URL Protocol" ""
    WriteRegStr HKCU "${SCHEME}\shell\open\command" "" '${TYPER_OPEN_COMMAND}'
  scheme_done:
    ${GetParameters} $0
    ClearErrors
    ${GetOptions} $0 "/RESTART" $1
    IfErrors done
    Exec '"$INSTDIR\typer-studio.exe"'
  done:
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  Delete "$SMPROGRAMS\TypeR Studio Rust.lnk"
  DeleteRegValue HKCU "Software\Classes\.psd\OpenWithProgids" "TypeRStudioRust.psd"
  DeleteRegValue HKCU "Software\Classes\.psb\OpenWithProgids" "TypeRStudioRust.psd"
  DeleteRegKey HKCU "${OPEN}"
  ReadRegStr $0 HKCU "${SCHEME}\shell\open\command" ""
  StrCmp $0 '${TYPER_OPEN_COMMAND}' 0 keep_protocol
  ReadRegStr $0 HKCU "${APPKEY}" "PreviousProtocol"
  StrCmp $0 "" remove_protocol
  WriteRegStr HKCU "${SCHEME}\shell\open\command" "" "$0"
  Goto keep_protocol
  remove_protocol:
  DeleteRegKey HKCU "${SCHEME}"
  keep_protocol:
  DeleteRegKey HKCU "${APPKEY}"
  Delete "$INSTDIR\typer-studio.exe"
  Delete "$INSTDIR\typer-studio.old"
  Delete "$INSTDIR\WebView2Loader.dll"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
