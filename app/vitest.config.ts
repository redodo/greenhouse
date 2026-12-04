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
// scripts/derive-theme-colors.test.ts is included too: it checks that the
// generated colour block in styles.css matches its script, which is a .mts
// file under scripts/ and so outside the renderer's TypeScript project.
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: { '@': resolve(__dirname, 'src/renderer/src') },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/renderer/test/setup.ts'],
    include: ['src/renderer/**/*.test.{ts,tsx}', 'src/main/**/*.test.ts', 'scripts/derive-theme-colors.test.ts'],
    // Vitest's default is one worker per *logical* CPU, which on an SMT laptop
    // is two jsdom workers per real core. Well past the point where more workers
    // buy anything: each one rebuilds the same module graph and its own jsdom,
    // and that per-file harness work is most of the run, so what fans out is the
    // duplication rather than the tests. Measured over the whole suite (90 files,
    // 725 tests, on 8 cores / 16 threads), a quarter of the logical CPUs is the
    // knee: 7s of wall time for half the CPU-seconds and a third of the peak
    // memory, which is the difference between a machine you can keep working on
    // and one you can't. design/test-suite-cost.md has the sweep.
    maxWorkers: '25%',
    minWorkers: 1,
    // Vitest's 5s default is a claim about the machine, not about the code: a
    // case that mounts the whole review and waits for it settles well inside a
    // second when there is a core free, and blows the budget when the human is
    // building something else at the same time. Give it room, so a busy laptop
    // reports slow rather than red.
    testTimeout: 15_000,
  },
});
