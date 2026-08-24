// The terminal-recording widget — one self-contained page, built by
// scripts/build-cast-widget.sh and attached to a review as a `widget:` attachment,
// where it is framed inside the conversation at about 828×420.
//
// It exists so the player can be *used* in the review rather than described:
// press play, pause mid-scroll, drag the seek bar back over output that has
// already scrolled past. It mounts the **real** `CastPlayer` over the same
// asciinema-player the app replays into (esbuild inlines both, WASM VT and all),
// reading a real `asciinema rec` recording embedded in the page — so what the
// human drives here is what a message renders, not a lookalike.
//
// A widget frame is sandboxed with no network of any kind, so the recording, the
// styles and the fonts-that-aren't all have to be in the one file: the cast rides
// as a global the build script writes above the bundle, and the handful of CSS
// variables the player reads from the app's stylesheet are declared here for the
// theme the frame URL asks for.
import React from 'react';
import { createRoot } from 'react-dom/client';
import CastPlayer from '../src/renderer/src/CastPlayer';

declare global {
  interface Window {
    __CAST__?: string;
  }
}

const cast = window.__CAST__ ?? '';
const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <CastPlayer
      url="widget://demo.cast"
      label="a session in the sandbox, recorded with asciinema rec"
      readText={() => Promise.resolve(cast)}
    />,
  );
}
