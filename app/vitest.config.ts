import { resolve } from 'path';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// Renderer unit tests run under jsdom. The renderer normally talks to the main
// process through `window.api` (see src/preload/index.ts); tests stub that
// surface per-case, so no Electron/main process is involved here.
//
// `include` reaches src/main too, but only for modules that are pure functions
// with no Electron import (src/main/terminal.ts's command-template parsing) —
// anything touching `electron` can't be imported under vitest at all.
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: { '@': resolve(__dirname, 'src/renderer/src') },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/renderer/test/setup.ts'],
    include: ['src/renderer/**/*.test.{ts,tsx}', 'src/main/**/*.test.ts'],
  },
});
