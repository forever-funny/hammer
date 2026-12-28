!macro NSIS_HOOK_POSTINSTALL
  ; Register Windows Explorer context menu "用 Hammer 打开" for files, folders, and folder background (F-PRJ-15)
  WriteRegStr HKCU "Software\Classes\*\shell\OpenWithHammer" "" "用 Hammer 打开"
  WriteRegStr HKCU "Software\Classes\*\shell\OpenWithHammer" "Icon" "$INSTDIR\hammer.exe,0"
  WriteRegStr HKCU "Software\Classes\*\shell\OpenWithHammer\command" "" '"$INSTDIR\hammer.exe" "%1"'

  WriteRegStr HKCU "Software\Classes\Directory\shell\OpenWithHammer" "" "用 Hammer 打开"
  WriteRegStr HKCU "Software\Classes\Directory\shell\OpenWithHammer" "Icon" "$INSTDIR\hammer.exe,0"
  WriteRegStr HKCU "Software\Classes\Directory\shell\OpenWithHammer\command" "" '"$INSTDIR\hammer.exe" "%1"'

  WriteRegStr HKCU "Software\Classes\Directory\Background\shell\OpenWithHammer" "" "用 Hammer 打开"
  WriteRegStr HKCU "Software\Classes\Directory\Background\shell\OpenWithHammer" "Icon" "$INSTDIR\hammer.exe,0"
  WriteRegStr HKCU "Software\Classes\Directory\Background\shell\OpenWithHammer\command" "" '"$INSTDIR\hammer.exe" "%V"'

  ; Skip Git prompt during silent installation (/S) (F-ENV-01)
  IfSilent hammer_git_check_done

  ; 1. Check git in PATH
  nsExec::ExecToStack 'cmd /c git --version'
  Pop $0
  Pop $1
  IntCmp $0 0 hammer_git_check_done

  ; 2. Check GitForWindows registry keys (HKLM / HKCU / WOW6432Node)
  ReadRegStr $0 HKLM "SOFTWARE\GitForWindows" "InstallPath"
  StrCmp $0 "" +2
  IfFileExists "$0\cmd\git.exe" hammer_git_check_done

  ReadRegStr $0 HKCU "SOFTWARE\GitForWindows" "InstallPath"
  StrCmp $0 "" +2
  IfFileExists "$0\cmd\git.exe" hammer_git_check_done

  ReadRegStr $0 HKLM "SOFTWARE\WOW6432Node\GitForWindows" "InstallPath"
  StrCmp $0 "" +2
  IfFileExists "$0\cmd\git.exe" hammer_git_check_done

  ; 3. Check standard installation locations
  IfFileExists "$PROGRAMFILES64\Git\cmd\git.exe" hammer_git_check_done
  IfFileExists "$PROGRAMFILES\Git\cmd\git.exe" hammer_git_check_done
  IfFileExists "$LOCALAPPDATA\Programs\Git\cmd\git.exe" hammer_git_check_done

  ; Git not detected: inform user without blocking installation
  MessageBox MB_YESNO|MB_ICONINFORMATION "未检测到 Git，Git 相关功能将不可用。$\r$\n是否立即打开 Git 官方下载页面？" IDNO hammer_git_check_done
  ExecShell "open" "https://git-scm.com/download/win"

hammer_git_check_done:
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; Clean up Explorer context menu entries on uninstall
  DeleteRegKey HKCU "Software\Classes\*\shell\OpenWithHammer"
  DeleteRegKey HKCU "Software\Classes\Directory\shell\OpenWithHammer"
  DeleteRegKey HKCU "Software\Classes\Directory\Background\shell\OpenWithHammer"
!macroend