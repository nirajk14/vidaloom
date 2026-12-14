/**
 * Browser side of the local engine API (web/server/vidaloomApi.ts).
 */
import type { ExportPlan } from './exportPlan';

export interface ExportJobView {
  id: string;
  state: 'running' | 'done' | 'error' | 'cancelled';
  progress: number;
  notes: string[];
  error?: string;
  outputName: string;
  outputFolder: string;
  size?: number;
  seconds: number;
}

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    throw new Error(
      'The VidaLoom engine is not reachable. Start VidaLoom with start-webui.bat.'
    );
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status}).`);
  return body as T;
}

/** Stable id for a file, so a file already sent isn't sent again. */
export function uploadIdFor(file: File): string {
  let hash = 0x811c9dc5;
  for (const ch of file.name) {
    hash ^= ch.charCodeAt(0);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${hash.toString(16)}-${file.size}-${file.lastModified}`;
}

export async function checkEngine(): Promise<{ ffmpeg: string | null }> {
  return api('/api/health');
}

/** Sends a file to the local engine unless it already has it. Progress is 0..1. */
export async function uploadFile(
  file: File,
  onProgress: (fraction: number) => void,
  signal?: AbortSignal
): Promise<string> {
  const id = uploadIdFor(file);
  const existing = await api<{ exists: boolean; size: number }>(
    `/api/uploads/${id}`
  );
  if (existing.exists && existing.size === file.size) {
    onProgress(1);
    return id;
  }

  // XMLHttpRequest reports upload progress; fetch doesn't
  await new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', `/api/uploads/${id}`);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.setRequestHeader('X-File-Size', String(file.size));
    xhr.upload.onprogress = (e) =>
      e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else {
        let message = `Sending "${file.name}" failed (${xhr.status}).`;
        try {
          message = JSON.parse(xhr.responseText).error ?? message;
        } catch {
          // Not JSON
        }
        reject(new Error(message));
      }
    };
    xhr.onerror = () =>
      reject(new Error('The VidaLoom engine is not reachable.'));
    xhr.onabort = () => reject(new DOMException('Cancelled', 'AbortError'));
    signal?.addEventListener('abort', () => xhr.abort(), { once: true });
    xhr.send(file);
  });
  onProgress(1);
  return id;
}

export function startExport(plan: ExportPlan): Promise<ExportJobView> {
  return api('/api/exports', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(plan),
  });
}

export const getExport = (id: string) =>
  api<ExportJobView>(`/api/exports/${id}`);
export const cancelExport = (id: string) =>
  api<ExportJobView>(`/api/exports/${id}`, { method: 'DELETE' });
export const revealExport = (id: string) =>
  api<{ ok: boolean }>(`/api/exports/${id}/reveal`, { method: 'POST' });
export const exportDownloadUrl = (id: string) => `/api/exports/${id}/file`;
