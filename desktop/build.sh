#!/usr/bin/env bash
# Builds the desktop app with the MSYS2 UCRT64 toolchain (Windows) or the system
# toolchain (Linux). Usage: desktop/build.sh [Debug|Release]
set -euo pipefail
cd "$(dirname "$0")"

# On Windows, run inside MSYS2's UCRT64 shell: other shells (e.g. Git Bash) have
# their own /ucrt64, which gives pkg-config paths CMake can't use.
if [ -x /c/msys64/usr/bin/bash ] && [ "$(cygpath -m / 2>/dev/null)" != "C:/msys64/" ]; then
  exec env MSYSTEM=UCRT64 CHERE_INVOKING=1 /c/msys64/usr/bin/bash -lc \
    "cd \"\$(cygpath -u '$(pwd -W 2>/dev/null || pwd)')\" && ./build.sh $*"
fi

# The UCRT64 tools must come first on PATH
if [ -d /ucrt64/bin ]; then export PATH="/ucrt64/bin:$PATH"; fi

config="${1:-Debug}"
cmake -S . -B "build/$config" -G Ninja -DCMAKE_BUILD_TYPE="$config"
cmake --build "build/$config"
