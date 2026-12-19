# VidaLoom desktop

Native app (C++20, Qt 6, libmpv), built alongside the web app in `../web`.

## Build on Windows

Needs MSYS2 with the UCRT64 packages:

    pacman -S mingw-w64-ucrt-x86_64-{toolchain,cmake,ninja,qt6-base,qt6-tools,mpv,pkgconf}

Then from Git Bash or an MSYS2 shell:

    desktop/build.sh          # Debug build in desktop/build/Debug
    desktop/build.sh Release

Run with `start-desktop.bat` at the repo root (it puts the MSYS2 DLLs on PATH).

## Using it

- **File → Import Files** (Ctrl+I), or drop files on the window: video, audio and
  subtitle files are read with FFprobe from `tools/ffmpeg/bin` (or `$FFPROBE_PATH`,
  or PATH) and become tracks, as in the web app.
- **File → New / Open / Save Project**: `.vidaloom` files hold the same JSON as the web
  app's project model (version 1), plus each file's path.

Command line:

    VidaLoom.exe [project.vidaloom] [media files...]
    VidaLoom.exe --save-project out.vidaloom movie.mkv music.mp3 subs.srt   # no window
    VidaLoom.exe --smoke-test                                                # build check
