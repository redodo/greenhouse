// The Excalidraw editor itself, in its own module so it is only ever reached
// through the `lazy(() => import('./DrawingCanvas'))` in drawing.tsx. That split
// is the whole point: `@excalidraw/excalidraw` is ~2.3 MB of JS and 144 KB of
// CSS, an order of magnitude more than the rest of the renderer put together,
// and a session that never opens a drawing must not pay for it. Vite puts this
// module's imports (component + stylesheet) in a chunk of their own, fetched the
// first time a drawing is opened and cached for the rest of the session.
import React from 'react';
import { Excalidraw, hashElementsVersion, serializeAsJSON } from '@excalidraw/excalidraw';
import './vendor/excalidraw.css';

// Excalidraw's own API handle, narrowed to the three getters the "Copy to
// message" button needs, plus `sceneVersion`. Importing its real
// `ExcalidrawImperativeAPI` type here would be fine, but it would also drag the
// (2.4 MB) type surface into every file that touches a drawing, and this is all
// we use.
export type CanvasApi = {
  getSceneElements(): readonly unknown[];
  getAppState(): Record<string, unknown>;
  getFiles(): Record<string, unknown>;
  // A hash of every element's version nonce, which Excalidraw changes on each
  // edit, so two calls return the same number only if nothing was drawn,
  // moved, restyled or deleted in between. Defined here rather than imported in
  // drawing.tsx because the function is in the lazily loaded package, and
  // drawing.tsx needs an answer synchronously, inside an event handler.
  sceneVersion(): number;
};

// A `.excalidraw` file's parsed contents. `elements` is the drawing; `appState`
// and `files` (embedded images) ride along so a round trip through the editor
// doesn't lose the scroll position, background or pasted bitmaps.
export type Scene = {
  elements?: unknown[];
  appState?: Record<string, unknown>;
  files?: Record<string, unknown>;
};

// Serialize what's on the canvas back into `.excalidraw` file text — the same
// bytes Excalidraw's own "Save to disk" writes, so the file stays readable by
// excalidraw.com, the VS Code extension, and the agent.
export function sceneToFile(api: CanvasApi): string {
  return serializeAsJSON(
    api.getSceneElements() as never,
    api.getAppState() as never,
    api.getFiles() as never,
    'local',
  );
}

export default function DrawingCanvas({
  scene,
  theme,
  onApi,
}: {
  scene: Scene;
  theme: 'light' | 'dark';
  onApi: (api: CanvasApi) => void;
}): React.ReactElement {
  return (
    <Excalidraw
      theme={theme}
      // Focus the canvas on open, rather than leaving it on whatever opened the
      // editor (a chip on the compose box behind it, say). Excalidraw's whole
      // keyboard map hangs off its container having focus — and the app's own
      // shortkeys stand down while this is up (drawing-input.ts), so without
      // this first click the keyboard belongs to nobody.
      autoFocus
      excalidrawAPI={(api) =>
        onApi({
          ...(api as unknown as Omit<CanvasApi, 'sceneVersion'>),
          sceneVersion: () => hashElementsVersion(api.getSceneElements()),
        })
      }
      initialData={{
        elements: (scene.elements ?? []) as never,
        // Excalidraw refuses a stored `collaborators` that isn't a Map, and a
        // file written by another build can carry one as a plain object.
        appState: { ...(scene.appState ?? {}), collaborators: new Map() } as never,
        files: (scene.files ?? {}) as never,
        scrollToContent: true,
      }}
    />
  );
}
