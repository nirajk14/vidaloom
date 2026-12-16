@echo off
rem Starts the VidaLoom desktop app (build it first with desktop\build.sh).
setlocal
cd /d "%~dp0"
set "EXE=desktop\build\Release\VidaLoom.exe"
if not exist "%EXE%" set "EXE=desktop\build\Debug\VidaLoom.exe"
if not exist "%EXE%" (
  echo.
  echo  The desktop app isn't built yet. Run desktop\build.sh first.
  echo.
  pause
  exit /b 1
)
rem Qt and libmpv DLLs come from MSYS2 until the app is packaged
set "PATH=C:\msys64\ucrt64\bin;%PATH%"
start "" "%EXE%" %*
