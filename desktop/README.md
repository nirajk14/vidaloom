# VidaLoom desktop

Native app (C++20, Qt 6, libmpv), built alongside the web app in `../web`.

## Build on Windows

Needs MSYS2 with the UCRT64 packages:

    pacman -S mingw-w64-ucrt-x86_64-{toolchain,cmake,ninja,qt6-base,qt6-tools,mpv,pkgconf}

Then from Git Bash or an MSYS2 shell:

    desktop/build.sh          # Debug build in desktop/build/Debug
    desktop/build.sh Release

Run with `start-desktop.bat` at the repo root (it puts the MSYS2 DLLs on PATH).
