#!/usr/bin/env node
/**
 * VidaLoom launcher (used by start-webui.bat, or `npm start`).
 *
 * Starts the app in a known-good state:
 *   1. Checks Node.js, FFmpeg/FFprobe and installed dependencies.
 *   2. Builds the app if the source changed since the last build. The build goes to a
 *      temporary folder and only replaces the served copy when it succeeds, so a broken
 *      build never takes down the last working version.
 *   3. Serves it on 127.0.0.1 only (never exposed to the network) and opens the browser.
 *
 * Flags: --check  --port N  --no-browser  --rebuild
 */

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** The web app (React + Vite). Shared pieces (tools/, .vidaloom/) stay at the repo root. */
const WEB = path.join(ROOT, 'web');
const STATE_DIR = path.join(ROOT, '.vidaloom');
const APP_DIR = path.join(STATE_DIR, 'app');
const BUILD_TMP_DIR = path.join(STATE_DIR, 'build-tmp');
const BUILD_STAMP = path.join(APP_DIR, '.build-hash');
const MIN_NODE_MAJOR = 20;
const DEFAULT_PORT = 7870;
const HOST = '127.0.0.1';
const IS_WINDOWS = process.platform === 'win32';

/* ------------------------------------------------------------------ */
/* Output helpers                                                      */
/* ------------------------------------------------------------------ */

const log = (msg = '') => console.log(msg ? `  ${msg}` : '');
const ok = (msg) => log(`OK   ${msg}`);
const warn = (msg) => log(`WARN ${msg}`);

class LaunchError extends Error {}
const fail = (msg) => {
  throw new LaunchError(msg);
};

function parseArgs(argv) {
  const args = { check: false, browser: true, rebuild: false, port: undefined };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--check') args.check = true;
    else if (a === '--no-browser') args.browser = false;
    else if (a === '--rebuild') args.rebuild = true;
    else if (a === '--port') args.port = Number(argv[++i]);
    else if (a.startsWith('--port=')) args.port = Number(a.slice(7));
    else fail(`Unknown option "${a}". Options: --port N, --no-browser, --rebuild, --check`);
  }
  if (args.port !== undefined && !(Number.isInteger(args.port) && args.port > 0 && args.port < 65536)) {
    fail('--port must be a number between 1 and 65535.');
  }
  if (process.env.VIDALOOM_NO_BROWSER) args.browser = false;
  if (args.port === undefined && process.env.VIDALOOM_PORT) args.port = Number(process.env.VIDALOOM_PORT);
  return args;
}

/* ------------------------------------------------------------------ */
/* Checks                                                              */
/* ------------------------------------------------------------------ */

function checkNode() {
  const major = Number(process.versions.node.split('.')[0]);
  if (major < MIN_NODE_MAJOR) {
    fail(`Node.js ${MIN_NODE_MAJOR}+ is required (found ${process.version}). Run install-vidaloom.bat.`);
  }
  ok(`Node.js ${process.version}`);
}

/** Finds a working binary: the repo-local copy first, then the system PATH. */
function findTool(name) {
  const exe = IS_WINDOWS ? `${name}.exe` : name;
  const candidates = [path.join(ROOT, 'tools', 'ffmpeg', 'bin', exe), exe];
  for (const candidate of candidates) {
    const isLocal = candidate !== exe;
    if (isLocal && !fs.existsSync(candidate)) continue;
    const result = spawnSync(candidate, ['-hide_banner', '-version'], { encoding: 'utf8' });
    if (result.status === 0) {
      const version = (result.stdout.split('\n')[0] || '').replace(/^\S+ version /, '').split(' ')[0];
      return { path: candidate, version, source: isLocal ? 'tools/ffmpeg' : 'system PATH' };
    }
  }
  return null;
}

function checkFfmpeg() {
  const ffmpeg = findTool('ffmpeg');
  const ffprobe = findTool('ffprobe');
  if (!ffmpeg || !ffprobe) {
    fail(`${!ffmpeg ? 'FFmpeg' : 'FFprobe'} was not found. Run install-vidaloom.bat.`);
  }
  ok(`FFmpeg ${ffmpeg.version} (${ffmpeg.source})`);
  return { ffmpeg: ffmpeg.path, ffprobe: ffprobe.path };
}

function checkDependencies() {
  const installedLock = path.join(WEB, 'node_modules', '.package-lock.json');
  if (!fs.existsSync(installedLock)) {
    fail('App dependencies are not installed. Run install-vidaloom.bat.');
  }
  // npm ci/install rewrites node_modules/.package-lock.json; if package-lock.json is
  // newer, dependencies changed (e.g. after a git pull) and must be reinstalled.
  const lockTime = fs.statSync(path.join(WEB, 'package-lock.json')).mtimeMs;
  if (lockTime > fs.statSync(installedLock).mtimeMs + 1000) {
    fail('Dependencies changed since they were installed. Run install-vidaloom.bat again.');
  }
  for (const bin of ['vite/bin/vite.js', 'typescript/bin/tsc']) {
    if (!fs.existsSync(path.join(WEB, 'node_modules', bin))) {
      fail(`Dependency "${bin.split('/')[0]}" is missing. Run install-vidaloom.bat again.`);
    }
  }
  ok('App dependencies');
}

/* ------------------------------------------------------------------ */
/* Build (only when sources changed; atomic swap)                      */
/* ------------------------------------------------------------------ */

/** Paths inside web/ that affect the build. */
const BUILD_INPUTS = [
  'src', 'public', 'index.html', 'package-lock.json', 'vite.config.ts',
  'tsconfig.json', 'tsconfig.app.json', 'tsconfig.node.json',
];

function hashSources() {
  const hash = createHash('sha256');
  const visit = (rel) => {
    const abs = path.join(WEB, rel);
    if (!fs.existsSync(abs)) return;
    const stat = fs.statSync(abs);
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(abs).sort()) visit(path.join(rel, entry));
    } else {
      hash.update(rel.replaceAll('\\', '/'));
      hash.update(fs.readFileSync(abs));
    }
  };
  BUILD_INPUTS.forEach(visit);
  return hash.digest('hex');
}

function runNodeScript(script, args) {
  const result = spawnSync(process.execPath, [path.join(WEB, 'node_modules', script), ...args], {
    cwd: WEB,
    stdio: 'inherit',
  });
  return result.status === 0;
}

function buildIfNeeded(force) {
  const sourceHash = hashSources();
  const hasBuild = fs.existsSync(path.join(APP_DIR, 'index.html'));
  const builtHash = hasBuild && fs.existsSync(BUILD_STAMP) ? fs.readFileSync(BUILD_STAMP, 'utf8').trim() : '';

  if (!force && hasBuild && builtHash === sourceHash) {
    ok('App build is up to date');
    return;
  }

  log('Building the app (this takes a few seconds)...');
  fs.rmSync(BUILD_TMP_DIR, { recursive: true, force: true });
  const built =
    runNodeScript('typescript/bin/tsc', ['-b']) &&
    runNodeScript('vite/bin/vite.js', ['build', '--outDir', BUILD_TMP_DIR, '--emptyOutDir', '--logLevel', 'warn']);

  if (!built || !fs.existsSync(path.join(BUILD_TMP_DIR, 'index.html'))) {
    fs.rmSync(BUILD_TMP_DIR, { recursive: true, force: true });
    if (hasBuild) {
      warn('The new build failed. Starting the last working version instead.');
      return;
    }
    fail('The app failed to build. See the errors above.');
  }

  fs.writeFileSync(path.join(BUILD_TMP_DIR, '.build-hash'), sourceHash);
  fs.rmSync(APP_DIR, { recursive: true, force: true });
  fs.renameSync(BUILD_TMP_DIR, APP_DIR);
  ok('App built');
}

/* ------------------------------------------------------------------ */
/* Serve                                                               */
/* ------------------------------------------------------------------ */

function isPortFree(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.once('listening', () => server.close(() => resolve(true)));
    server.listen(port, HOST);
  });
}

async function pickPort(requested) {
  if (requested !== undefined) {
    if (!(await isPortFree(requested))) fail(`Port ${requested} is already in use. Try another --port.`);
    return requested;
  }
  for (let port = DEFAULT_PORT; port < DEFAULT_PORT + 20; port++) {
    if (await isPortFree(port)) return port;
  }
  fail(`No free port found between ${DEFAULT_PORT} and ${DEFAULT_PORT + 19}.`);
}

function openBrowser(url) {
  const [cmd, args] = IS_WINDOWS
    ? ['cmd', ['/c', 'start', '""', url]]
    : process.platform === 'darwin'
      ? ['open', [url]]
      : ['xdg-open', [url]];
  spawn(cmd, args, { stdio: 'ignore', detached: true, windowsHide: true }).unref();
}

async function serve(port, tools, browser) {
  const url = `http://${HOST}:${port}/`;
  const server = spawn(
    process.execPath,
    [
      path.join(WEB, 'node_modules', 'vite', 'bin', 'vite.js'),
      'preview', '--outDir', APP_DIR, '--host', HOST, '--port', String(port), '--strictPort',
    ],
    {
      cwd: WEB,
      // Exposed for the local media server (Milestone 3)
      env: { ...process.env, FFMPEG_PATH: tools.ffmpeg, FFPROBE_PATH: tools.ffprobe },
      stdio: ['ignore', 'pipe', 'inherit'],
    }
  );

  let announced = false;
  server.stdout.on('data', () => {
    if (announced) return;
    announced = true;
    log();
    log('===========================================');
    log(`  VidaLoom is running at ${url}`);
    log('  Keep this window open while you use it.');
    log('  Press Ctrl+C to stop.');
    log('===========================================');
    log();
    if (browser) openBrowser(url);
  });

  const stop = () => server.kill();
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  const code = await new Promise((resolve) => server.on('exit', (c) => resolve(c ?? 0)));
  // Ctrl+C ends the server normally
  return code === 0 || code === null ? 0 : code;
}

/* ------------------------------------------------------------------ */

async function main() {
  const args = parseArgs(process.argv.slice(2));
  log();
  log('VidaLoom');
  log('--------');
  checkNode();
  const tools = checkFfmpeg();
  checkDependencies();

  if (args.check) {
    log();
    ok('Everything VidaLoom needs is installed.');
    return 0;
  }

  buildIfNeeded(args.rebuild);
  const port = await pickPort(args.port);
  return serve(port, tools, args.browser);
}

main().then(
  (code) => process.exit(code),
  (err) => {
    log();
    if (err instanceof LaunchError) {
      log(`ERROR: ${err.message}`);
    } else {
      log(`Unexpected error: ${err?.stack ?? err}`);
    }
    process.exit(1);
  }
);
