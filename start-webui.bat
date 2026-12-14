@echo off
rem ==========================================================================
rem  Starts VidaLoom and opens it in your browser.
rem
rem  Options (pass after the file name, e.g. start-webui.bat --port 8000):
rem    --port N        use port N (default 7870; the next free port is used if busy)
rem    --no-browser    don't open the browser automatically
rem    --rebuild       force a fresh build of the app
rem ==========================================================================
setlocal EnableExtensions
title VidaLoom WebUI
cd /d "%~dp0"

where node >nul 2>&1
if errorlevel 1 (
  rem Node may have just been installed in another window: re-read PATH
  for /f "usebackq delims=" %%p in (`powershell -NoProfile -Command "[Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')"`) do set "PATH=%%p"
)
where node >nul 2>&1
if errorlevel 1 (
  echo.
  echo  Node.js was not found. Run install-vidaloom.bat first.
  echo.
  pause
  exit /b 1
)

node scripts\start.mjs %*
set "EXIT_CODE=%ERRORLEVEL%"

if not "%EXIT_CODE%"=="0" (
  echo.
  echo  VidaLoom stopped with an error ^(code %EXIT_CODE%^). Read the messages above.
  echo.
  pause
)
exit /b %EXIT_CODE%
