---
name: run
description: Launch/build the Greenhouse Electron app (app/) and, if asked for a screenshot, capture one headlessly via app/scripts/screenshot.sh — don't reach for Playwright. Use for "run the app", "screenshot the app", "show me the current UI" requests against this repo.
---

# Running the Adoption Agent / Greenhouse app

- **Dev, with a display:** `cd app && bun install && bun run dev`.
- **Build only (no display needed):** `cd app && bun install && bun run build`
  — bundles main/preload/renderer into `app/out/`.
- **Screenshot, headless:** after building, run
  `bash app/scripts/screenshot.sh [output.png]` (~2s). It launches the built
  app under a throwaway Xvfb display and grabs the PNG straight over the
  Chrome DevTools Protocol using Node's built-in http/WebSocket — no
  Playwright or other browser-automation dependency needed — then
  `kill -9`s the whole process group instead of waiting on a graceful
  shutdown. See `app/README.md`'s "Screenshotting the app" section for why:
  a prior attempt drove this through playwright-core's Electron driver and
  took ~8 minutes, mostly stuck waiting on a hung `app.close()` (this
  sandbox has no dbus/session bus, which makes Electron slow/unable to shut
  down cleanly).
- The screenshot script requires `out/` to already exist (`bun run build`
  first) and errors clearly if it's missing.
