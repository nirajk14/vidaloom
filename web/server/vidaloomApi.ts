/**
 * VidaLoom local engine: a small HTTP API that runs FFmpeg on this computer.
 *
 * It is mounted into Vite's dev and preview servers (see vite.config.ts), which only
 * listen on 127.0.0.1. The browser sends the original files once (web pages can't
 * read file paths), then asks for an export; FFmpeg writes the result to outputs/.
 *
 *   GET    /api/health                 FFmpeg availability
 *   GET    /api/uploads/:id            { exists, size }
 *   PUT    /api/uploads/:id            raw file body (header X-File-Size)
 *   POST   /api/exports                ExportPlan  -> { id }
 *   GET    /api/exports/:id            job state and progress
 *   DELETE /api/exports/:id            cancel
 *   GET    /api/exports/:id/file       download the result
 *   POST   /api/exports/:id/reveal     show the result in the file manager
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Connect, Plugin } from 'vite';
import {
  ExportPlan,
  ExportPlanError,
  ExportPlanSchema,
  ProbedStream,
  buildFfmpegCommand,
} from '../src/engine/export/exportPlan';

interface Paths {
  root: string;
  uploads: string;
  outputs: string;
  ffmpeg: string;
  ffprobe: string;
}

interface ExportJob {
  id: string;
  state: 'running' | 'done' | 'error' | 'cancelled';
  progress: number;
  outputPath: string;
  notes: string[];
  error?: string;
  process?: ChildProcess;
  startedAt: number;
  finishedAt?: number;
}

const UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;

function resolveTool(root: string, name: 'ffmpeg' | 'ffprobe'): string {
  const fromEnv =
    process.env[name === 'ffmpeg' ? 'FFMPEG_PATH' : 'FFPROBE_PATH'];
  if (fromEnv) return fromEnv;
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  const local = path.join(root, 'tools', 'ffmpeg', 'bin', exe);
  return fs.existsSync(local) ? local : name;
}

/* ------------------------------------------------------------------ */
/* HTTP helpers                                                        */
/* ------------------------------------------------------------------ */

function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

async function readJson(
  req: IncomingMessage,
  limit = 1024 * 1024
): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new Error('Request too large.');
    chunks.push(chunk as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

/** Rejects requests from other sites (a web page can't drive the local engine). */
function isSameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

const UPLOAD_ID = /^[a-z0-9-]{1,80}$/;

/* ------------------------------------------------------------------ */
/* FFmpeg                                                              */
/* ------------------------------------------------------------------ */

function probe(
  ffprobe: string,
  file: string
): Promise<{ streams: ProbedStream[]; duration: number }> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      ffprobe,
      ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file],
      {
        windowsHide: true,
      }
    );
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0)
        return reject(new Error(err.trim() || `ffprobe exited with ${code}`));
      try {
        const json = JSON.parse(out);
        resolve({
          streams: json.streams ?? [],
          duration: Number(json.format?.duration) || 0,
        });
      } catch (e) {
        reject(e);
      }
    });
  });
}

function uniqueOutputPath(dir: string, name: string, ext: string): string {
  const safe =
    [...name]
      .map((c) => (c.charCodeAt(0) < 32 || '\\/:*?"<>|'.includes(c) ? '_' : c))
      .join('')
      .trim()
      .slice(0, 180) || 'export';
  let candidate = path.join(dir, `${safe}.${ext}`);
  for (let n = 2; fs.existsSync(candidate); n++)
    candidate = path.join(dir, `${safe} (${n}).${ext}`);
  return candidate;
}

/* ------------------------------------------------------------------ */
/* API                                                                 */
/* ------------------------------------------------------------------ */

export function createApi(paths: Paths): Connect.NextHandleFunction {
  const jobs = new Map<string, ExportJob>();
  fs.mkdirSync(paths.uploads, { recursive: true });

  // Drop uploads nobody used for a day
  for (const name of fs.readdirSync(paths.uploads)) {
    const file = path.join(paths.uploads, name);
    try {
      if (Date.now() - fs.statSync(file).mtimeMs > UPLOAD_TTL_MS)
        fs.rmSync(file, { force: true });
    } catch {
      // In use or already gone
    }
  }

  const uploadPath = (id: string) => path.join(paths.uploads, id);

  const startExport = async (plan: ExportPlan): Promise<ExportJob> => {
    const inputPaths = plan.sources.map((s) => uploadPath(s.uploadId));
    for (const [i, file] of inputPaths.entries()) {
      if (!fs.existsSync(file))
        throw new ExportPlanError(
          `"${plan.sources[i].fileName}" was not sent.`
        );
    }
    const probed = await Promise.all(
      inputPaths.map((p) => probe(paths.ffprobe, p))
    );

    fs.mkdirSync(paths.outputs, { recursive: true });
    const outputPath = uniqueOutputPath(
      paths.outputs,
      plan.outputName,
      plan.container
    );
    const { args, notes } = buildFfmpegCommand(
      plan,
      inputPaths,
      probed.map((p) => p.streams),
      outputPath
    );

    // Output length: the furthest any exported stream reaches
    const duration = Math.max(
      1,
      ...plan.tracks.map(
        (t) =>
          Math.max(0, t.offset) +
          Math.max(
            0,
            probed[t.source].duration - t.trim - Math.max(0, -t.offset)
          )
      )
    );

    const job: ExportJob = {
      id: randomUUID(),
      state: 'running',
      progress: 0,
      outputPath,
      notes,
      startedAt: Date.now(),
    };
    jobs.set(job.id, job);

    // Copying keeps sizes: the output is roughly the size of the streams it takes.
    // Approximated by the source sizes (an overestimate when tracks are left out).
    const expectedBytes = Math.max(
      1,
      [...new Set(inputPaths)].reduce((n, p) => n + fs.statSync(p).size, 0)
    );
    let timeProgress = 0;
    let sizeProgress = 0;

    const child = spawn(paths.ffmpeg, args, { windowsHide: true });
    job.process = child;
    let stderr = '';
    let buffer = '';
    child.stdout.on('data', (data) => {
      buffer += data;
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        const [key, value] = line.split('=');
        // Stream timestamps run ahead of the data written (subtitle and audio
        // packets are interleaved), so the slower of time and bytes is reported.
        if (key === 'out_time_us') {
          const t = Number(value) / 1e6;
          if (Number.isFinite(t)) timeProgress = t / duration;
        } else if (key === 'total_size') {
          const bytes = Number(value);
          if (Number.isFinite(bytes)) sizeProgress = bytes / expectedBytes;
        } else if (key === 'progress') {
          job.progress = Math.min(
            0.99,
            Math.max(job.progress, Math.min(timeProgress, sizeProgress))
          );
        }
      }
    });
    child.stderr.on('data', (d) => {
      stderr = (stderr + d).slice(-4000);
    });
    child.on('error', (err) => {
      job.state = 'error';
      job.error = `FFmpeg could not start: ${err.message}`;
      job.finishedAt = Date.now();
    });
    child.on('close', (code) => {
      job.process = undefined;
      job.finishedAt = Date.now();
      if (job.state === 'cancelled') {
        fs.rmSync(outputPath, { force: true });
        return;
      }
      if (code === 0) {
        job.state = 'done';
        job.progress = 1;
      } else {
        job.state = 'error';
        job.error =
          stderr.trim().split(/\r?\n/).slice(-6).join('\n') ||
          `FFmpeg exited with code ${code}.`;
        fs.rmSync(outputPath, { force: true });
      }
    });
    return job;
  };

  const jobView = (job: ExportJob) => ({
    id: job.id,
    state: job.state,
    progress: job.progress,
    notes: job.notes,
    error: job.error,
    outputName: path.basename(job.outputPath),
    outputFolder:
      path.relative(paths.root, path.dirname(job.outputPath)) || '.',
    size:
      job.state === 'done' && fs.existsSync(job.outputPath)
        ? fs.statSync(job.outputPath).size
        : undefined,
    seconds: ((job.finishedAt ?? Date.now()) - job.startedAt) / 1000,
  });

  return async (req, res, next) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (!url.pathname.startsWith('/api/')) return next();
    if (!isSameOrigin(req)) return sendJson(res, 403, { error: 'Forbidden.' });

    const parts = url.pathname.split('/').filter(Boolean).slice(1); // after "api"
    try {
      if (parts[0] === 'health' && req.method === 'GET') {
        const result = spawnSync(paths.ffmpeg, ['-hide_banner', '-version'], {
          encoding: 'utf8',
          windowsHide: true,
        });
        return sendJson(res, 200, {
          ffmpeg: result.status === 0 ? result.stdout.split('\n')[0] : null,
        });
      }

      if (parts[0] === 'uploads' && parts.length === 2) {
        const id = parts[1];
        if (!UPLOAD_ID.test(id))
          return sendJson(res, 400, { error: 'Bad upload id.' });
        const file = uploadPath(id);

        if (req.method === 'GET') {
          const exists = fs.existsSync(file);
          if (exists) fs.utimesSync(file, new Date(), new Date()); // keep it fresh
          return sendJson(res, 200, {
            exists,
            size: exists ? fs.statSync(file).size : 0,
          });
        }

        if (req.method === 'PUT') {
          const expected = Number(req.headers['x-file-size']);
          if (!Number.isFinite(expected) || expected < 0) {
            return sendJson(res, 400, { error: 'Missing X-File-Size.' });
          }
          const partial = `${file}.part-${randomUUID()}`;
          const out = fs.createWriteStream(partial);
          let received = 0;
          try {
            for await (const chunk of req) {
              received += (chunk as Buffer).length;
              if (!out.write(chunk))
                await new Promise<void>((r) => out.once('drain', () => r()));
            }
            await new Promise<void>((resolve, reject) =>
              out.end((err?: Error | null) => (err ? reject(err) : resolve()))
            );
          } catch (err) {
            out.destroy();
            fs.rmSync(partial, { force: true });
            throw err;
          }
          if (received !== expected) {
            fs.rmSync(partial, { force: true });
            return sendJson(res, 400, { error: 'The upload was incomplete.' });
          }
          fs.renameSync(partial, file);
          return sendJson(res, 200, { exists: true, size: received });
        }
      }

      if (parts[0] === 'exports') {
        if (parts.length === 1 && req.method === 'POST') {
          const parsed = ExportPlanSchema.safeParse(await readJson(req));
          if (!parsed.success) {
            return sendJson(res, 400, {
              error: `Invalid export request: ${parsed.error.issues[0]?.message}`,
            });
          }
          const job = await startExport(parsed.data);
          return sendJson(res, 200, jobView(job));
        }

        const job = parts[1] ? jobs.get(parts[1]) : undefined;
        if (!job) return sendJson(res, 404, { error: 'Unknown export.' });

        if (parts.length === 2 && req.method === 'GET')
          return sendJson(res, 200, jobView(job));

        if (parts.length === 2 && req.method === 'DELETE') {
          if (job.state === 'running') {
            job.state = 'cancelled';
            job.process?.kill();
          }
          return sendJson(res, 200, jobView(job));
        }

        if (
          parts[2] === 'file' &&
          req.method === 'GET' &&
          job.state === 'done'
        ) {
          const stat = fs.statSync(job.outputPath);
          const name = path.basename(job.outputPath);
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/octet-stream');
          res.setHeader('Content-Length', String(stat.size));
          res.setHeader(
            'Content-Disposition',
            `attachment; filename="${name.replace(/[^\x20-\x7e]|"/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`
          );
          fs.createReadStream(job.outputPath).pipe(res);
          return;
        }

        if (
          parts[2] === 'reveal' &&
          req.method === 'POST' &&
          job.state === 'done'
        ) {
          const [cmd, args] =
            process.platform === 'win32'
              ? ['explorer.exe', [`/select,${job.outputPath}`]]
              : process.platform === 'darwin'
                ? ['open', ['-R', job.outputPath]]
                : ['xdg-open', [path.dirname(job.outputPath)]];
          spawn(cmd, args, {
            detached: true,
            stdio: 'ignore',
            windowsHide: false,
          }).unref();
          return sendJson(res, 200, { ok: true });
        }
      }

      return sendJson(res, 404, { error: 'Not found.' });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return sendJson(res, err instanceof ExportPlanError ? 400 : 500, {
        error: message,
      });
    }
  };
}

/** Vite plugin mounting the API into the dev server and `vite preview`. */
export function vidaloomApi(root: string): Plugin {
  let api: Connect.NextHandleFunction | undefined;
  const getApi = () =>
    (api ??= createApi({
      root,
      uploads: path.join(root, '.vidaloom', 'uploads'),
      outputs: path.join(root, 'outputs'),
      ffmpeg: resolveTool(root, 'ffmpeg'),
      ffprobe: resolveTool(root, 'ffprobe'),
    }));
  return {
    name: 'vidaloom-api',
    configureServer(server) {
      server.middlewares.use((req, res, next) => getApi()(req, res, next));
    },
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => getApi()(req, res, next));
    },
  };
}
