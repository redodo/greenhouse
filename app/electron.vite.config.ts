import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'fs';
import { join, resolve } from 'path';
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';

// Excalidraw (the drawing editor — see src/renderer/src/drawing.tsx) fetches its
// hand-drawn typefaces at runtime, relative to `window.EXCALIDRAW_ASSET_PATH`.
// Left to itself it goes to a CDN, which this app has no network for and whose
// fetch the renderer's `default-src 'self'` CSP blocks anyway — every drawing
// would silently fall back to a system face. So stage the font families into the
// renderer's public dir, which both `dev` and `build` serve, and point
// EXCALIDRAW_ASSET_PATH at them.
//
// Staged at build time rather than committed: they're ~500 KB of a dependency's
// build output (the dir is gitignored). `Xiaolai` — the CJK family, 13 MB on its
// own, ~25x everything else here put together — is skipped; it loads on demand
// and only for CJK text, which is then the one case that degrades to a system
// font. `Liberation` is skipped for its license: it is Liberation Sans 1.05,
// from the series Red Hat released under GPLv2 with a font exception, and
// Excalidraw only needs it for server-side export. A drawing that names it
// falls back to a system sans. Every family staged here needs an entry in
// scripts/third-party-notices.mjs, which release.sh enforces.
const SKIP_FAMILIES = new Set(['Xiaolai', 'Liberation']);

function excalidrawAssets(): Plugin {
  const from = resolve('node_modules/@excalidraw/excalidraw/dist/prod/fonts');
  const to = resolve('src/renderer/public/excalidraw-assets/fonts');
  return {
    name: 'excalidraw-assets',
    buildStart() {
      if (!existsSync(from)) return; // not installed — the editor degrades, the build doesn't fail
      rmSync(to, { recursive: true, force: true });
      mkdirSync(to, { recursive: true });
      for (const family of readdirSync(from)) {
        if (SKIP_FAMILIES.has(family)) continue;
        cpSync(resolve(from, family), resolve(to, family), { recursive: true });
      }
    },
  };
}

// `bun run dev` rebuilds the main bundle when one of its modules changes, and
// electron-vite restarts Electron after every main rebuild. The orchestrator
// server is not part of that bundle: main spawns it as a child process, which
// keeps the code it loaded at start, so a merge used to leave the app running
// new UI against the old orchestrator. Watching the orchestrator's sources from
// the main build makes an edit to them rebuild main too, and the Electron
// restart that follows stops the old server and starts a new one. The quit path
// in src/main/index.ts waits for the old server's shutdown, which pauses running
// turns (the next server resumes them) and stops Live Revisions.
//
// The file list is read again at every build, so a file added after `bun run
// dev` started is watched from the next restart on. Tests are skipped because
// the server never loads them.
const ORCHESTRATOR_SOURCES = ['bin', 'src', 'prompts', 'sandbox'].map((dir) => resolve('../orchestrator', dir));

function orchestratorFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile() && !e.name.endsWith('.test.ts'))
    .map((e) => join(e.parentPath, e.name));
}

function watchOrchestrator(): Plugin {
  return {
    name: 'watch-orchestrator',
    buildStart() {
      if (!this.meta.watchMode) return;
      for (const dir of ORCHESTRATOR_SOURCES) {
        if (!existsSync(dir)) continue;
        for (const file of orchestratorFiles(dir)) this.addWatchFile(file);
      }
    },
  };
}

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin(), watchOrchestrator()],
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
  },
  renderer: {
    resolve: {
      alias: { '@': resolve('src/renderer/src') },
    },
    plugins: [react(), excalidrawAssets()],
  },
});
