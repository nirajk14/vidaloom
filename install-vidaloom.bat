@echo off
rem ==========================================================================
rem  VidaLoom installer (Windows)
rem
rem  Installs everything VidaLoom needs to run locally:
rem    1. Node.js LTS (+ npm)          - via winget, only if missing or too old
rem    2. FFmpeg + FFprobe             - pinned build, into .\tools\ffmpeg
rem    3. Web app dependencies         - exact versions from web\package-lock.json
rem
rem  Safe to run again at any time: finished steps are skipped.
rem  To add a dependency in future: write a ":step_xxx" section below and
rem  add a "call :step_xxx" line to the STEPS list.
rem ==========================================================================
setlocal EnableExtensions EnableDelayedExpansion
title VidaLoom Installer
cd /d "%~dp0"

set "MIN_NODE_MAJOR=20"
set "TOOLS_DIR=%~dp0tools"
set "FFMPEG_DIR=%TOOLS_DIR%\ffmpeg"
set "TOTAL_STEPS=3"

echo.
echo  ===========================================
echo    VidaLoom installer
echo  ===========================================
echo.

rem ---- STEPS ---------------------------------------------------------------
call :step_node   || goto :fail
call :step_ffmpeg || goto :fail
call :step_npm    || goto :fail
rem call :step_example || goto :fail
rem --------------------------------------------------------------------------

echo.
echo  Checking installation...
node scripts\start.mjs --check || goto :fail

echo.
echo  ===========================================
echo    VidaLoom is installed.
echo    Run start-webui.bat to launch it.
echo  ===========================================
echo.
if not defined VIDALOOM_NO_PAUSE pause
exit /b 0

:fail
echo.
echo  Installation did not finish. Read the messages above, fix the problem,
echo  then run install-vidaloom.bat again.
echo.
if not defined VIDALOOM_NO_PAUSE pause
exit /b 1


rem ==========================================================================
rem  Step 1: Node.js and npm
rem ==========================================================================
:step_node
echo  [1/%TOTAL_STEPS%] Node.js %MIN_NODE_MAJOR%+ and npm
call :check_node && exit /b 0

where winget >nul 2>&1
if errorlevel 1 (
  echo    winget is not available on this PC.
  echo    Install Node.js LTS from https://nodejs.org/ and run this installer again.
  exit /b 1
)

echo    Installing Node.js LTS with winget ^(you may see a Windows permission prompt^)...
winget install --id OpenJS.NodeJS.LTS --exact --source winget --silent --accept-package-agreements --accept-source-agreements
if errorlevel 1 (
  rem Already installed but outdated: try upgrading instead
  winget upgrade --id OpenJS.NodeJS.LTS --exact --source winget --silent --accept-package-agreements --accept-source-agreements
)

call :refresh_path
call :check_node && exit /b 0
echo    Node.js was installed, but this window cannot see it yet.
echo    Close this window and run install-vidaloom.bat again.
exit /b 1

:check_node
where node >nul 2>&1 || exit /b 1
where npm >nul 2>&1 || exit /b 1
set "NODE_MAJOR="
for /f "tokens=1 delims=." %%v in ('node -p "process.versions.node"') do set "NODE_MAJOR=%%v"
if not defined NODE_MAJOR exit /b 1
if !NODE_MAJOR! LSS %MIN_NODE_MAJOR% (
  echo    Found Node.js !NODE_MAJOR!, but VidaLoom needs %MIN_NODE_MAJOR% or newer.
  exit /b 1
)
for /f %%v in ('node -v') do set "NODE_VERSION=%%v"
for /f %%v in ('npm -v') do set "NPM_VERSION=%%v"
echo    OK: Node.js !NODE_VERSION!, npm !NPM_VERSION!
exit /b 0

:refresh_path
rem Re-read PATH from the registry so newly installed programs are found
for /f "usebackq delims=" %%p in (`powershell -NoProfile -Command "[Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')"`) do set "PATH=%%p"
exit /b 0


rem ==========================================================================
rem  Step 2: FFmpeg (local copy in .\tools\ffmpeg, used by VidaLoom only)
rem ==========================================================================
:step_ffmpeg
echo  [2/%TOTAL_STEPS%] FFmpeg
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\install-ffmpeg.ps1" -Destination "%FFMPEG_DIR%"
if not errorlevel 1 exit /b 0

rem Download failed: fall back to an FFmpeg already installed on the system
where ffmpeg >nul 2>&1
if errorlevel 1 exit /b 1
where ffprobe >nul 2>&1
if errorlevel 1 exit /b 1
echo    Using the FFmpeg already installed on this PC instead.
exit /b 0


rem ==========================================================================
rem  Step 3: Web app dependencies (exact versions from web\package-lock.json)
rem ==========================================================================
:step_npm
echo  [3/%TOTAL_STEPS%] App dependencies
pushd "%~dp0web"
call npm ci --no-audit --no-fund --loglevel=error
set "NPM_EXIT=!ERRORLEVEL!"
popd
if not "!NPM_EXIT!"=="0" (
  echo    npm could not install the dependencies.
  echo    If VidaLoom is running, close it and try again.
  exit /b 1
)
echo    OK: dependencies installed
exit /b 0
