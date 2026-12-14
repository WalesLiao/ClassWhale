@echo off
REM ---------------------------------------------------------------
REM  ClassWhale launcher (Electron version)
REM
REM  ASCII only: cmd.exe reads .bat in the system ANSI codepage.
REM
REM  TWO CRITICAL THINGS:
REM
REM  1. ELECTRON_RUN_AS_NODE MUST be cleared.
REM     If set, electron.exe runs as plain Node: --version prints the
REM     Node version (v24.x) instead of Electron's, require('electron')
REM     fails, and the app exits with no window. This one variable was
REM     the cause of days of "it just doesn't start".
REM
REM  2. --no-sandbox is required on this machine.
REM     Without it the process dies at Chromium init.
REM ---------------------------------------------------------------

setlocal
cd /d "%~dp0"

set "EXE=%USERPROFILE%\.dsh\electron\electron.exe"
if not exist "%EXE%" set "EXE=node_modules\electron\dist\electron.exe"
if not exist "%EXE%" goto :noelectron

set "LOG=%APPDATA%\ClassWhale\logs"

REM The killer environment variable. Clear it, do not just set it empty.
set "ELECTRON_RUN_AS_NODE="

"%EXE%" . --no-sandbox
set "CODE=%ERRORLEVEL%"

echo.
echo ============================================================
if "%CODE%"=="0" (
  echo  ClassWhale closed normally.
) else (
  echo  ClassWhale exited with code %CODE%.
)
echo ============================================================
echo.

if exist "%LOG%" (
  echo Logs: %LOG%
  for /f "delims=" %%F in ('dir /b /o-d "%LOG%\*.log" 2^>nul') do (
    echo ------------------------------------------------------------
    echo  %%F
    echo ------------------------------------------------------------
    type "%LOG%\%%F"
    goto :done
  )
) else (
  echo  No log directory. Electron died before running any JS.
)

:done
echo.
pause
exit /b %CODE%

:noelectron
echo.
echo  [!] Electron not found.
echo.
echo      Expected at: %USERPROFILE%\.dsh\electron\electron.exe
echo.
echo      Download it with:
echo          node tools\fetch-electron.js 45.5.0
echo.
pause
exit /b 1
