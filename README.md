# VidaLoom

A local video track editor that runs in your browser. VidaLoom lets you see
every track inside a media file (video, multiple audio languages, subtitle
tracks), add or remove tracks, fix sync by dragging tracks on a timeline,
preview the result, and export it.

The heavy media work is done by **FFmpeg running on your own computer**,
similar to how Stable Diffusion WebUI runs a local server behind a browser
UI. Nothing is uploaded anywhere: the app is served only to your own machine
(`127.0.0.1`).

> **Status:** early development (Phase 1, Milestones 3–5). The timeline,
> track offsets and embedded-track listing work. The local FFmpeg engine,
> native preview and export are in progress. See [ROADMAP.md](ROADMAP.md).

## Requirements

- Windows 10 or 11 (installer and launcher scripts are Windows-only for now)
- An internet connection for the first install
- About 500 MB of disk space (Node.js, FFmpeg, app dependencies)

The installer sets up everything else.

## Install

1. Download or clone this repository.
2. Double-click **`install-vidaloom.bat`**.

The installer:

| Step | What it does |
|------|--------------|
| 1. Node.js | Checks for Node.js 20+ and npm. If missing, installs Node.js LTS with `winget` (Windows may ask for permission). |
| 2. FFmpeg | Downloads a pinned FFmpeg build (with FFprobe) into `tools\ffmpeg`, checks its SHA-256 checksum, and keeps it separate from any other FFmpeg on your PC. If the download fails and FFmpeg is already installed on your system, that one is used. |
| 3. Web app dependencies | Installs the exact package versions from `web\package-lock.json` (`npm ci` in `web\`). |

It's safe to run the installer again at any time. Steps that are already
done are skipped. Run it again after updating VidaLoom (e.g. after
`git pull`).

> If Node.js was just installed and the installer says it can't see it yet,
> close the window and run `install-vidaloom.bat` again.

## Start

Double-click **`start-webui.bat`**. VidaLoom opens in your browser at
<http://127.0.0.1:7870>. Keep the window open while you use it; press
**Ctrl+C** in it (or close it) to stop.

On each start, the launcher:

- checks that Node.js, FFmpeg and the dependencies are installed and up to
  date, and tells you to rerun the installer if not;
- rebuilds the app only if its source changed. The new build replaces the
  old one only if it succeeds, so a broken build never stops VidaLoom from
  starting (the last working version is used);
- serves the app on your computer only, on port 7870 or the next free port.

Only one VidaLoom runs at a time. Starting `start-webui.bat` again while it
runs restarts VidaLoom in the window that is already open (rebuilding if the
source changed), and the new window closes by itself.

Options (e.g. `start-webui.bat --port 8000`):

| Option | Effect |
|--------|--------|
| `--port N` | Use port N |
| `--no-browser` | Don't open the browser automatically |
| `--rebuild` | Force a fresh build |
| `--check` | Only check the installation, then exit |

You can also set `VIDALOOM_PORT` and `VIDALOOM_NO_BROWSER` as environment
variables.

## Using VidaLoom

1. Drop a video, audio or subtitle file on the start screen (or click to
   choose one). The editor opens with the preview right away. With no video,
   the preview is black and says so; audio and subtitles still play.
2. Use **＋ Import** (or drop files on the editor) to add more files: each
   becomes a track at the bottom of its section.
3. The **Timeline** has a Video, an Audio and a Subtitles section, one row
   per track:
   - **▲ / ▼** move a track within its section. The upper video is drawn on
     top, and the export writes tracks in this order. Tracks that play
     together (videos, and tracks set to **Concurrent**) show their
     **Layer** number.
   - **Drag a bar** left or right to shift that track in time (right = later,
     left = earlier). Bars snap to 0, the playhead and other tracks' edges;
     hold **Alt** to move freely.
   - Select a bar and press **← / →** to move it one frame, **Shift** + arrow
     for one second, or type an exact offset in milliseconds.
   - Click or drag on the ruler to move the playhead.
   - The **tick** decides whether a track goes into the exported file.
     Unticked tracks stay where they are, dimmed, and can be ticked again.
   - **● Previewing** shows what you hear and see in the preview; click
     **Preview** on another track to switch to it.
   - **Alternative** tracks (e.g. different dub languages) are mutually
     exclusive; **concurrent** tracks play together.
   - Every audio and subtitle stream inside your video (e.g. English and
     Japanese audio, several subtitle tracks) is a track from the start.
     Streams the browser can't play are converted for the preview in the
     background (greyed out until ready).
4. Click **⬇ Export**. VidaLoom copies the streams from your original files
   into a new file in the same format, with your offsets applied and
   unticked tracks left out. Nothing is re-encoded, so quality is unchanged
   (only what a format can't hold is converted, e.g. subtitles in MP4).
   Exports are saved in the `outputs` folder.

The preview runs in your browser and is only a guide: the exported file is
made from your original files and is usually better.

## Development

The web app lives in `web/`; run npm commands there:

```bash
cd web
npm install          # or npm ci
npm run dev          # dev server with hot reload
npm start            # same launcher as start-webui.bat
npm test             # unit tests (Vitest)
npm run build        # type check + production build
npm run lint
```

Project layout:

```text
install-vidaloom.bat   installer (Node.js, FFmpeg, web app dependencies)
start-webui.bat        launcher for the web app
scripts/               launcher and install helpers (shared)
web/                   the web app (React + Vite)
  src/                 React frontend
    engine/            pure logic: project model, timeline, subtitles
  tests/               Vitest tests
  server/              local engine API (runs FFmpeg), mounted into Vite
tools/ffmpeg/          FFmpeg installed by the installer (not in git, shared)
.vidaloom/             built web app, caches and uploads (not in git)
outputs/               exported files (not in git)
```

Shared pieces (FFmpeg in `tools/`, the scripts) stay at the root, so a
future desktop app can sit next to `web/` and use them too.

### Tech stack

- **Frontend:** React 19, TypeScript, Vite, Zustand, Zod
- **Media engine:** FFmpeg and FFprobe, run locally by a Node.js server
  (in progress)
- **Tests:** Vitest

Remotion and Mediabunny are still used by the current preview and are being
replaced by the FFmpeg engine and a native preview player.

## License

VidaLoom is free software, licensed under the
[GNU General Public License v3.0 or later](LICENSE).

The FFmpeg build installed into `tools/ffmpeg` is provided by
[gyan.dev](https://www.gyan.dev/ffmpeg/builds/) under the GPLv3; its license
and source information are in `tools/ffmpeg` after installation. FFmpeg is a
trademark of Fabrice Bellard.
