/// <reference types="vitest" />
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { vidaloomApi } from './server/vidaloomApi';

/** Repository root: shared tools/ (FFmpeg), .vidaloom/ (state) and outputs/. */
const repoRoot = fileURLToPath(new URL('..', import.meta.url));

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), vidaloomApi(repoRoot)],
  server: {
    // Large uploads to the local engine must not be watched or served
    watch: { ignored: ['**/.vidaloom/**', '**/outputs/**'] },
  },
  test: {
    globals: true,
    environment: 'node',
  },
});
