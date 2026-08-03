import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'fs';
import { resolve } from 'path';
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
// font.
const SKIP_FAMILIES = new Set(['Xiaolai']);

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

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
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
