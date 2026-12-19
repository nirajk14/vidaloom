# VidaLoom --- Development Roadmap (v2: local FFmpeg engine)

A milestone-driven plan for VidaLoom: a **local** video track editor that
runs in your browser and does the media work with **FFmpeg on your own
machine**, the same way Stable Diffusion WebUI runs a local server behind
a browser UI.

Complete and verify each milestone before moving to the next.

> v1 of this roadmap (browser-only, Remotion-based) is kept locally in
> `env/video-composer-roadmap.v1-remotion.md` (not in git).

------------------------------------------------------------------------

## 1. Product direction

### Phase 1 goal (Milestones 0--5)

Open a real-world media file (e.g. an MKV with dual audio and several
subtitle tracks), and:

-   See every track it contains, including embedded audio and subtitle
    streams.
-   Add external audio and subtitle files as extra tracks.
-   Remove or disable tracks.
-   Shift any track in time (positive = later, negative = earlier) to fix
    sync, by dragging it on a timeline.
-   Preview the result in the browser.
-   **Export a file in the same format as the input** (MKV in, MKV out;
    MP4 in, MP4 out) containing the chosen tracks with their offsets,
    without re-encoding unless it is unavoidable.

This is a track editor/remuxer, not yet a full video editor. Captions
styling, visualizers, cutting/trimming and re-encoding presets come in
Phase 2.

### Technology choices

  Area                    Choice
  ----------------------- ------------------------------------------------------
  Runtime                 Node.js 20+ (LTS) and npm
  Frontend                React + Vite + TypeScript, in the browser
  Backend (local engine)  Node.js server bound to 127.0.0.1, in this repo
  Media engine            FFmpeg + FFprobe (pinned build in `tools/ffmpeg`)
  State / validation      Zustand, Zod
  Tests                   Vitest
  Install / launch        `install-vidaloom.bat`, `start-webui.bat` (Windows)
  License                 GPL-3.0-or-later

**Removed from the plan:** Remotion (`remotion`, `@remotion/player`,
`@remotion/web-renderer`). Preview uses native `<video>`/`<audio>`
elements; export uses FFmpeg. Remotion's license is also not
GPL-compatible, so it must be gone before the first public release.
Browser-side demuxing (`mediabunny`, `@mediabunny/ac3`, the browser MKV
reader) is replaced by FFprobe/FFmpeg on the server.

------------------------------------------------------------------------

## 2. Architecture

``` text
start-webui.bat
   └─ scripts/start.mjs   (checks install, builds, launches)
        └─ Local engine: Node server on 127.0.0.1:7870
             ├─ serves the React app
             ├─ /api/...   probe, extract, proxy, export jobs
             ├─ /media/... streams files with HTTP Range support
             └─ spawns ffmpeg / ffprobe (argument arrays, never a shell)

Browser (http://127.0.0.1:7870)
   └─ React UI: timeline, track controls, preview, export dialog
```

### Boundaries

-   **The browser never touches FFmpeg** and never needs to read whole
    media files. It asks the local engine to do work and displays the
    results.
-   **The engine owns files and processes.** It keeps a job queue for
    long tasks (proxies, extraction, export) with progress and
    cancellation.
-   **The project model belongs to the app**, not to FFmpeg. It stays in
    seconds, references assets by ID, and is shared by frontend and
    server (Zod schemas in a shared module).
-   **Export is a pure function first:** `project -> export plan -> ffmpeg
    arguments`. The plan builder has no I/O and is unit-tested
    exhaustively; running FFmpeg is a thin layer around it.
-   **Originals are never modified.** Export always writes a new file and
    never overwrites without confirmation.

### Preview strategy (how the browser plays files it can't decode)

Browsers can't play many formats (HEVC, E-AC-3, MKV, ASS). The engine
makes them playable:

1.  **Direct play** when the browser supports the codecs (e.g. H.264/AAC
    MP4, VP9/Opus WebM): stream the original with HTTP Range.
2.  **Preview copies (proxies)** otherwise: FFmpeg transcodes video to a
    low-resolution H.264 MP4 (GPU encoder when available: NVENC, Quick
    Sync, AMF; `libx264 veryfast` as fallback) and each audio stream to
    AAC. Cached in `.vidaloom/cache`, keyed by path + size + modified
    time, so each file is processed once.
    -   Measured on the dev machine (RTX 5070): ~27x real time with NVENC,
        ~20x with libx264 at 540p; a 90-minute episode takes ~3--5 min.
3.  **Start immediately (later optimisation):** stream the proxy as it is
    produced (fragmented MP4 or HLS) so preview can start in seconds.

Preview plays one muted video element plus one `<audio>` element per
enabled audio track, all driven by a single clock with each track's
offset applied. Subtitles render as a DOM overlay from parsed cues.

**Export never uses proxies**: it always reads the original file.

### Security rules for the local engine

-   Listen on `127.0.0.1` only.
-   Require a per-session token (generated at startup, passed to the UI)
    on every API call, and check the `Host` header, so other websites
    can't drive the engine.
-   Spawn FFmpeg with an argument array, never through a shell; never put
    user text into a shell command.
-   Only read files the user selected; only write to the chosen output
    path or the app's cache folder.

------------------------------------------------------------------------

## 3. Project structure

``` text
vidaloom/
├── install-vidaloom.bat     installs Node.js (if needed), FFmpeg, npm deps
├── start-webui.bat          launches VidaLoom in a known-good state
├── LICENSE                  GPL-3.0
├── ROADMAP.md               this file
├── scripts/
│   ├── start.mjs            launcher: checks, atomic build, serve, open browser
│   └── install-ffmpeg.ps1   pinned + checksum-verified FFmpeg download
├── server/                  local engine (Milestone 3)
├── src/                     React frontend
│   ├── components/
│   ├── engine/              pure logic: project, timeline, subtitles, export plan
│   ├── stores/
│   └── types/
├── tests/
├── tools/ffmpeg/            installed FFmpeg (gitignored)
└── .vidaloom/               built app, caches (gitignored)
```

------------------------------------------------------------------------

# Phase 1 --- Track editing and same-format export

## Milestone 0 --- Project setup ✅ Done

React + TypeScript + Vite app, ESLint, Prettier, Vitest.

## Milestone 1 --- Project model and file import ✅ Done

Zod-validated project model (`CompositionProject`, assets, discriminated
layer union), asset registry separate from layers, file import with
metadata. *Revised in Milestone 3:* assets will reference local file
paths through the engine instead of browser object URLs.

## Milestone 2 --- Subtitle parsing and caption display ✅ Done

SRT, WebVTT, ASS/SSA and LRC parsing into normalized cues; captions
displayed against the current time with configurable styling.

------------------------------------------------------------------------

## Milestone 3 --- Local engine, launcher and native preview

Replaces v1's "Remotion preview". The installer and launcher are done;
the engine and native preview are next.

### Build

1.  **Installer and launcher** ✅
    -   `install-vidaloom.bat`: installs Node.js LTS via winget if
        missing, a pinned checksum-verified FFmpeg into `tools/ffmpeg`
        (falls back to a system FFmpeg), and `npm ci`. Re-runnable;
        designed so new install steps can be added.
    -   `start-webui.bat` → `scripts/start.mjs`: checks the install,
        rebuilds only when sources changed (into a temporary folder, then
        swapped in, so a failed build keeps the last working version),
        serves on 127.0.0.1, picks a free port, opens the browser.
2.  **Local engine** (`server/`)
    -   Node HTTP server that serves the built app and the API, started by
        the launcher instead of `vite preview`.
    -   Locates FFmpeg/FFprobe (`FFMPEG_PATH`/`FFPROBE_PATH` from the
        launcher) and reports versions and available hardware encoders.
    -   Session token and `Host` check on all API routes.
    -   Job runner: spawn FFmpeg, parse `-progress pipe:1`, report
        progress (Server-Sent Events), support cancel, kill children on
        shutdown.
3.  **Opening files by path**
    -   Browsers can't reveal file paths, so the engine opens the native
        file dialog (Windows: a PowerShell OpenFileDialog) and returns the
        chosen path(s). Drag-and-drop shows a hint to use "Open" instead.
4.  **Probe**: `ffprobe -show_streams -show_format -of json` → the app's
    `EmbeddedTrack` model (kind, codec, language, title, default/forced
    flags, duration, channels, resolution).
5.  **Media serving**: `/media/:assetId` with HTTP Range, for direct play
    and proxies.
6.  **Proxies**: GPU/CPU encoder selection, cached proxy generation per
    file (video) and per audio stream, progress in the UI.
7.  **Native preview** replacing Remotion Player: play/pause/seek,
    current time, master clock syncing video + audio elements with
    per-track offsets, caption overlay, playhead linked to the timeline.
8.  **Remove** Remotion, Mediabunny, `@mediabunny/ac3` and the browser
    MKV reader once their replacements work.

### Verify before proceeding

-   [x] `install-vidaloom.bat` succeeds on a clean checkout and can be run
    again without redoing finished steps.
-   [x] FFmpeg download is checksum-verified; system FFmpeg is used if the
    download fails.
-   [x] `start-webui.bat` starts the app, serves only on 127.0.0.1, and
    reports clear errors for missing dependencies.
-   [ ] A failed build keeps serving the last working build.
-   [ ] API calls without the session token are rejected.
-   [ ] Opening `rzs3e1.mkv` by path lists all 9 streams (1 video, 2 audio,
    6 subtitle) with correct languages and titles.
-   [ ] An H.264/AAC MP4 plays directly without a proxy.
-   [ ] The MKV previews via proxy; a second open reuses the cache.
-   [ ] Seeking works anywhere in a 90-minute file.
-   [ ] Closing the launcher window stops all FFmpeg processes.
-   [ ] Remotion and Mediabunny are no longer in `package.json`.
-   [ ] All tests, type checks and builds pass.

**Deliverable:** VidaLoom runs locally with FFmpeg behind it, and any
file FFmpeg understands can be previewed in the browser.

------------------------------------------------------------------------

## Milestone 4 --- Tracks: add, remove, enable and offset

The timeline UI is built; this milestone moves media work to the engine
and finishes the behaviour against the native preview.

### Done so far

-   Timeline with one row per track (V1/A1/S1 labels, colour-coded),
    draggable bars for offsets with snapping (0, playhead, track edges;
    Alt disables), arrow-key nudges (1 frame / 1 s), exact ms entry, zoom,
    ruler scrubbing.
-   Enable/disable, mute, volume, remove; concurrent vs. alternative
    tracks (enabling one alternative disables the others, e.g. dub
    languages).
-   Pure offset engine (`trackTime = compositionTime - offset`) and
    timeline geometry, unit-tested.
-   "Show embedded tracks": streams inside a video appear under it and
    can be added as their own tracks, kept in sync with the video.

### Build

1.  Embedded streams come from the engine's probe. "Add track" asks the
    engine to extract: audio → AAC preview copy; subtitles → text file
    keeping the original format (ASS stays ASS) plus parsed cues for the
    preview.
2.  For export purposes, an added embedded track stays a **reference to
    the original stream** (`file + stream index`), not to the extracted
    copy, so export can stream-copy it losslessly.
3.  External audio/subtitle files are opened by path like videos.
4.  Preview plays all enabled audio tracks with their offsets and shows
    enabled subtitle tracks.
5.  Removing a track removes its cached preview files when unused.

### Verify before proceeding

-   [ ] Both audio languages of `rzs3e1.mkv` can be added; switching
    between them in preview works.
-   [ ] Subtitle tracks from the MKV appear with correct timing.
-   [ ] External `.srt`/`.ass` and audio files can be added.
-   [ ] Dragging a track changes when it plays/appears in preview.
-   [ ] Positive and negative offsets behave predictably at the start and
    end of the timeline.
-   [ ] Removing a track removes it from preview and cleans up its cache.
-   [ ] All tests, type checks and builds pass.

**Deliverable:** Full track management with per-track offsets, previewed
in the browser, for any file FFmpeg can read.

------------------------------------------------------------------------

## Milestone 5 --- Basic export: same format, chosen tracks, offsets applied

The end of Phase 1.

**Status (2026-12-14):** export plan builder, compatibility rules, the local
engine API (inside the Vite dev/preview server) and the Export dialog are
built. Files are sent once to the engine (`.vidaloom/uploads`, kept for a
day) because browsers don't expose file paths; output goes to `outputs/`.
Still to do: post-export validation and the open checks below.

### Build

1.  **Export plan builder** (pure, no I/O, heavily unit-tested):
    `project → ExportPlan → ffmpeg argument array`.
    -   Output container = the main input's container (MKV → MKV,
        MP4 → MP4, WebM → WebM).
    -   One FFmpeg input per (source file, offset) pair; `-map` for each
        enabled track; disabled/removed tracks are left out.
    -   **Stream copy by default** (`-c copy`): no quality loss, runs in
        seconds.
    -   **Positive offset** → `-itsoffset <s>` on that track's input.
    -   **Negative offset** → `-ss <s>` on that track's input (drops the
        beginning of that track).
    -   Track metadata: language, title, and the `default` flag set on the
        active alternative track of each type.
    -   External tracks added from separate files are muxed in.
2.  **Compatibility rules**, checked before running:
    -   Codecs the container can't hold: e.g. ASS or SRT subtitles in MP4
        must become `mov_text` (styling lost; warn), image subtitles
        can't go into MP4 at all (warn and offer MKV).
    -   Offsets with stream copy move in whole audio frames (e.g. 32 ms
        for E-AC-3, ~21 ms for AAC). Show the actual applied offset. An
        optional **"precise"** setting re-encodes only the shifted audio
        tracks for exact timing.
    -   Video offsets with stream copy snap to keyframes; for Phase 1
        the video track stays the timing reference (offset 0). Warn if it
        has an offset.
3.  **Export dialog**: output path (default `<name> (VidaLoom).<ext>`
    next to the source), never overwrite silently, progress, cancel,
    "Show in folder" on success.
4.  **Validation after export**: run FFprobe on the output and confirm
    stream count, codecs, languages and start times match the plan.

### Verify before proceeding

-   [ ] Exporting `rzs3e1.mkv` with only the Japanese audio and one
    subtitle track produces an MKV with exactly those streams plus video.
-   [x] A +1.25 s audio offset appears in the output (FFprobe start time
    within one audio frame; measured 1.272 s on E-AC-3).
-   [ ] Negative offsets work: the track starts earlier and stays in
    sync.
-   [ ] Subtitle offsets shift cue times in the output.
-   [x] Language, title and default flags are correct in the output.
-   [ ] An MP4 input exports as MP4, with subtitle conversion warnings
    where needed.
-   [ ] No re-encoding happens unless "precise" is on (export of a
    90-minute file takes seconds, output quality identical).
-   [ ] Output plays correctly in VLC/mpv, and video, audio and subtitles
    are in sync.
-   [ ] Cancelling an export leaves no partial output file.
-   [ ] Errors from FFmpeg are shown to the user in plain language.
-   [ ] All tests, type checks and builds pass.

**Deliverable (Phase 1 complete):** Open a file, rearrange and re-time its
tracks, preview, and export the same format with the changes applied.

------------------------------------------------------------------------

# Phase 2 --- Editing and composition (outline)

Plan each milestone in detail when the one before it is done. Everything
here comes before the visualizer and kinetic typography (Phase 3).

-   **Milestone 6 --- Re-encoding export engine:** the foundation for the
    edits below. Encode only what changed and copy the rest; quality and
    resolution presets; GPU encoders (NVENC/QSV/AMF) with a CPU fallback;
    mixing concurrent audio tracks into one (`amix`); frame-rate
    conforming; progress and cancel as in Milestone 5.

-   **Milestone 7 --- Split and delete:**
    **Status (2026-12-16): started early, ahead of finishing Milestone 5.**
    Built: a timeline toolbox (add empty track, split, delete, bin);
    split at the playhead (`S`, `Shift+S` for every track); delete a part
    (`Delete`), leaving a gap; a bin that restores parts into a
    "Restored" section at the same time; preview plays only kept parts.
    Export trims a track to its kept range by stream copy (`-ss`/`-t`);
    gaps in the middle still need Milestone 6. Still to do: undo/redo,
    the close-gap option, moving single parts, exact cuts in export.
    -   **Split** the selected track at the playhead (button and key
        shortcut). A track becomes a row of segments that keep their own
        offset and source range; splitting several selected tracks at
        once splits them all at the same point.
    -   **Delete** a split segment: it leaves a gap by default (an option
        closes the gap and pulls later segments left). Deleted segments
        are left out of the preview and the export.
    -   Undo/redo for split, delete and move.
    -   Export: audio and subtitles are cut on exact timestamps; video cut
        points are frame-accurate by re-encoding around the cut (or
        snapped to keyframes when "copy only" is chosen, with a warning).

-   **Milestone 8 --- Volume of split audio segments:**
    -   Volume per segment (slider and dB value), applied in the preview
        (Web Audio gain) and in the export (`volume` per segment).
    -   Short automatic fades at segment edges so cuts and volume steps
        don't click; optional longer fade in/out per segment.
    -   Only audio tracks with changed segments are re-encoded.

-   **Milestone 9 --- Several videos of different sizes:**
    -   Mixing sources such as a 1080p first video with a later 2K or 4K
        one: the output size is set by the first video (or a chosen
        preset) and every other video is scaled to it.
    -   Per video: **Fit** (letterbox), **Fill** (crop) or **Original
        size**, plus position; high-quality scaling (Lanczos) in export.
    -   Preview: large sources use proxies so 4K stays smooth; the export
        always uses the originals.
    -   Different frame rates and pixel formats are conformed in export.

-   **Milestone 10 --- Overlap and images:**
    -   Videos may overlap in time; the layer order (row order, layer 0 on
        top) decides what is in front. Per layer: position, size and
        opacity, editable by dragging in the preview.
    -   **Image tracks** (PNG, JPG, WebP; transparency kept): a duration
        on the timeline, overlap with videos and other images, same
        position/size/opacity controls. Useful for logos, title cards
        and backgrounds for audio-only projects.
    -   Export composites with `overlay` (with `enable` time ranges) and
        `scale`; preview and export use the same layout maths.

-   **Milestone 11 --- Projects:** save/load versioned JSON projects;
    files are referenced by path, so reopening needs no relinking unless
    files moved (then prompt to locate them).

-   **Milestone 12 --- Performance and reliability:** long files, many
    tracks, memory, startup time, crash recovery of jobs.

-   **Milestone 13 --- Desktop app (alongside the web app):** a native
    app for Windows and Linux in C/C++ (Qt 6, with libmpv for playback),
    built before Phase 3. The web app stays and keeps working; both share
    the same FFmpeg engine in `tools/`, the same project file format and
    the same export rules, so a project opens in either.
    -   Native playback of every format FFmpeg reads (no browser
        conversion or proxies needed), smooth 4K and many tracks.
    -   The same editor features as the web app at this point: tracks,
        sections, offsets, split/delete, segment volume, layers, images
        and export.
    -   Installers or portable builds for Windows and Linux; the web app's
        `.bat` scripts stay for the browser version.
    -   **Started early (2026-12-16)** because browser preview performance
        limits the web app. Built in `desktop/` (C++20, Qt 6 Widgets,
        libmpv; MSYS2 UCRT64 toolchain on Windows), in small steps that
        follow the web milestones:
        -   **D0 --- Setup** ✅ CMake project, main window with menus,
            Qt and libmpv linked, `desktop/build.sh`, `start-desktop.bat`,
            `--smoke-test` build check.
        -   **D1 --- Project model and import** ✅ the same project model as
            the web app (JSON-compatible, fields the desktop doesn't edit
            yet are kept on save); open files by path (menu, drag and drop,
            command line); probe them with FFprobe from `tools/` into tracks
            (every audio/subtitle stream of a video becomes a track, as in
            the web app); track list by section; new/open/save `.vidaloom`
            projects.
        -   **D2 --- Subtitles:** parse SRT/VTT/ASS (and embedded tracks)
            into cues; cue list.
        -   **D3 --- Playback:** libmpv player embedded in the window
            (render API); play/pause/seek, audio and subtitle track
            switching, any format FFmpeg reads, no proxies.
        -   **D4 --- Timeline and tracks:** sections, rows, offsets by drag
            and exact entry, enable/alternative tracks, zoom, playhead.
        -   **D5 --- Export:** the same export rules as the web app
            (stream copy, offsets, trims), FFmpeg run as a child process
            with progress and cancel.
        -   **D6 --- Split, delete and bin:** as in the web app.

------------------------------------------------------------------------

# Phase 3 --- Audio visualizer and kinetic typography (last phase)

The last phase, and the most open-ended: it needs proper research and
probably building new things rather than wiring up existing ones. Each
visualizer and typography type is designed and tuned carefully on its
own, with preview and export matching exactly.

-   **Milestone 14 --- Research and design:**
    -   Survey visualizer styles (bars, waveform, spectrum, circular,
        particles) and kinetic typography styles (word-by-word, karaoke
        fill, typewriter, bounce, scale/slide, per-letter motion).
    -   Decide the rendering path: what the preview draws (Canvas/WebGL)
        and how export renders the same frames (generated ASS for text
        where possible; rendered frames piped to FFmpeg where not).
    -   Timing data: line, word and syllable timing from LRC, ASS karaoke
        tags and SRT; tools to fix timing by hand; optional automatic
        alignment of lyrics to audio.
    -   Output: a design document and small prototypes of each type.

-   **Milestone 15 --- Audio visualizer:** audio analysis in the engine
    (spectrum/levels per frame), each visualizer type built and tuned one
    at a time, with colours, size and position controls; works over
    video, images or plain backgrounds.

-   **Milestone 16 --- Kinetic typography:** animation building blocks
    (enter, emphasis, exit), per-word and per-syllable timing, fonts and
    styling; each style built and tuned one at a time.

-   **Milestone 17 --- Quick templates:** ready-made lyric video templates
    (background + visualizer + typography style) so a lyric video can be
    made instantly from an audio file and its lyrics; templates are
    editable and can be saved as new templates.

------------------------------------------------------------------------

# 4. Working rules

-   One milestone at a time; don't start the next until the current
    checklist passes.
-   Inspect the codebase and summarise the plan before coding.
-   Add or update tests; run tests, type checks and the build, and report
    actual results. Never claim a check passed without running it.
-   Test media workflows with real files (`env/test-assets`), not just
    unit tests. A successful build doesn't prove a media workflow works.
-   Commit each working milestone.
-   Tick checklist items only after verifying them.

## Scope guardrails for Phase 1

Avoid until Phase 1 is done:

-   Re-encoding beyond the optional "precise" audio shift.
-   Cutting, trimming or multi-clip editing.
-   Caption animation, visualizers and kinetic typography (Phase 3).
-   Cloud features, accounts, collaboration.
-   Exposing the engine beyond 127.0.0.1.

**Guiding principle:** the project model and timeline belong to VidaLoom;
FFmpeg does the heavy lifting behind a small, safe local engine.
