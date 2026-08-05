// React entry for the Excalidraw drawing harness (harness-drawing.html /
// screenshot-drawing.sh / serve-drawing-demo.mjs) — the spike in
// design/excalidraw-spike.md, driven end to end without an orchestrator,
// container or agent.
//
// Everything below the stub is production code: the REAL Markdown renderer
// (which turns the agent message's `.excalidraw` attachment link into the chip
// that opens), the REAL drawing editor (src/renderer/src/drawing.tsx →
// DrawingCanvas.tsx), the REAL CommentBox compose box (its toolbar's drawing
// button and its attachment strip), and the REAL DrawingSinkProvider tying
// "Copy to message" to this page's
// compose box. Only `window.api` is played by a stand-in: an in-memory
// attachments store answering `readAttachmentText`/`saveAttachment` exactly as
// the main process's handlers do.
//
// So the whole loop the request asks about is exercisable here: open the
// agent's drawing → edit it → Copy to message → it lands on the composer →
// click it again to keep editing → Send freezes it into the message text.
import React, { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Markdown } from '../src/renderer/src/markdown';
import { useAttachments } from '../src/renderer/src/attachments';
import CommentBox from '../src/renderer/src/comment-box';
import { DrawingSinkProvider } from '../src/renderer/src/drawing';
import { installZoomWheel } from '../src/renderer/src/zoom-wheel';
import { installStubApi } from './lib/stub-api';

// Excalidraw's fonts aren't next to *this* page (it's loaded straight off
// scripts/, not out of the renderer build), so point at them in node_modules —
// drawing.tsx only fills this in when it's still unset.
window.EXCALIDRAW_ASSET_PATH = new URL(
  '../node_modules/@excalidraw/excalidraw/dist/prod/',
  window.location.href,
).href;

// ---- the stubbed attachments store ----------------------------------------
// Keyed by `attachment://file/<uuid>.<ext>` exactly like ~/.greenhouse/attachments.
const store = new Map<string, string>();

const SEED_URL = 'attachment://file/0d1f7a2c-seed.excalidraw';

// A scene "the agent drew": three boxes and two arrows, built through
// Excalidraw's own skeleton API so the elements are the real, fully-formed
// shape a `.excalidraw` file holds rather than a hand-typed approximation.
async function seedScene(): Promise<string> {
  const { convertToExcalidrawElements } = await import('@excalidraw/excalidraw');
  const box = (id: string, x: number, y: number, text: string, color: string) => ({
    type: 'rectangle' as const,
    id,
    x,
    y,
    width: 200,
    height: 90,
    strokeColor: color,
    backgroundColor: 'transparent',
    label: { text, fontSize: 16 },
  });
  // A bound arrow still carries its own geometry — `start`/`end` only say what
  // it snaps to, so an arrow left at 0,0 lands in the corner instead of between
  // its boxes.
  const arrow = (from: string, to: string, x: number, text: string) => ({
    type: 'arrow' as const,
    x,
    y: 105,
    width: 100,
    height: 0,
    label: { text, fontSize: 12 },
    start: { id: from },
    end: { id: to },
  });
  const elements = convertToExcalidrawElements([
    box('agent', 60, 60, 'Agent\n(container)', '#1971c2'),
    box('store', 380, 60, 'attachments\nstore', '#2f9e44'),
    box('human', 700, 60, 'Reviewer\n(editor)', '#e8590c'),
    arrow('agent', 'store', 270, 'podman cp'),
    arrow('store', 'human', 590, 'attachment://'),
  ]);
  return JSON.stringify({
    type: 'excalidraw',
    version: 2,
    source: 'harness',
    elements,
    appState: { viewBackgroundColor: '#ffffff' },
    files: {},
  });
}

// ---- what the app under the editor hears -----------------------------------
// An open editor keeps the keyboard and the wheel to itself (drawing-input.ts),
// and the only way to see something *not* happening is to show what the app got.
// Both readings below are the real mechanism rather than a stand-in for one: a
// keydown listener on `window` is exactly how every shortkey in the app is bound
// (App.tsx, ReviewView.tsx, CodebaseTree.tsx, …), and `window.api.zoomBy` is the
// single call the window's ctrl+wheel zoom rides on (zoom-wheel.ts, installed
// below just as main.tsx installs it) — a step counted here is a step the real
// main process would have applied to the whole window.
const appZoom = { steps: 0, level: 0 };
const zoomListeners = new Set<() => void>();

installStubApi({
  zoomBy: (delta: number) => {
    appZoom.steps += 1;
    appZoom.level = Math.round((appZoom.level + delta) * 100) / 100;
    zoomListeners.forEach((l) => l());
  },
  readAttachmentText: async (url: string) => {
    const text = store.get(url);
    if (text) return text;
    if (url === SEED_URL) {
      const seed = await seedScene();
      store.set(url, seed);
      return seed;
    }
    throw new Error('no such attachment');
  },
  saveAttachment: async (name: string, bytes: Uint8Array) => {
    const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1] ?? 'bin';
    const url = `attachment://file/${crypto.randomUUID()}.${ext}`;
    store.set(url, new TextDecoder().decode(bytes));
    return url;
  },
});

installZoomWheel();

// Shown only with `?ear=1` on the URL: it is a probe, and the round-trip
// captures (screenshot-drawing.sh) shouldn't have a debug panel pinned over the
// editor. scripts/screenshot-drawing-keys.sh opens the page with it.
const SHOW_EAR = new URLSearchParams(window.location.search).has('ear');

// The readout itself: what the app has answered since the last reset. Outside
// the editor both lines move (`r` is "new request", ctrl+scroll zooms the
// window); with a drawing open neither should.
function AppEar(): React.ReactElement {
  const [, redraw] = useState(0);
  const [heard, setHeard] = useState<string[]>([]);
  useEffect(() => {
    const bump = (): void => redraw((n) => n + 1);
    zoomListeners.add(bump);
    const onKey = (e: KeyboardEvent): void => {
      const mods = `${e.ctrlKey ? 'Ctrl+' : ''}${e.metaKey ? '⌘+' : ''}${e.shiftKey ? 'Shift+' : ''}`;
      setHeard((k) => [...k, mods + e.key].slice(-5));
    };
    window.addEventListener('keydown', onKey);
    return () => {
      zoomListeners.delete(bump);
      window.removeEventListener('keydown', onKey);
    };
  }, []);
  return (
    <aside className="app-ear">
      <b>What the app heard</b>
      <p>
        <span>window zoom</span>
        {appZoom.steps === 0 ? 'no steps' : `${appZoom.steps} steps → level ${appZoom.level}`}
      </p>
      <p>
        <span>shortkeys</span>
        {heard.length === 0 ? 'nothing' : heard.join(' · ')}
      </p>
      <button
        // Keep the canvas's focus: a press here is a reset, not a click away
        // from the drawing.
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          appZoom.steps = 0;
          appZoom.level = 0;
          setHeard([]);
          redraw((n) => n + 1);
        }}
      >
        Reset
      </button>
    </aside>
  );
}

// ---- the page --------------------------------------------------------------

// Written the way an agent actually writes one: the drawing named mid-sentence,
// which is what the inline reference + hover peek is for.
const AGENT_MESSAGE =
  'Here’s the round trip as I understand it — ' +
  `[system-design.excalidraw](${SEED_URL})` +
  ' — the drawing rides as an ordinary file attachment, so nothing new has to be stored. ' +
  'Move the boxes around if you’d shape it differently and send it back.';

// What the agent is answering. Here so the agent's message sits where one sits
// in a real conversation — part-way down, with room above it, which is where
// the hover peek goes.
const HUMAN_MESSAGE =
  'Before you start: draw me how a drawing actually gets from your container to my '
  + 'review, and where it’s stored on the way. I’d rather argue with a picture than with '
  + 'a paragraph — send it back as something I can edit.';

function Harness(): React.ReactElement {
  const attach = useAttachments();
  const [text, setText] = useState('');
  const [sent, setSent] = useState<string | null>(null);
  const sink = useMemo(() => ({ put: attach.put }), [attach.put]);
  return (
    <DrawingSinkProvider value={sink}>
      {SHOW_EAR && <AppEar />}
      <div className="harness">
        <div className="msg-card you">
          <div className="who">You</div>
          <div className="msg-md">
            <Markdown source={HUMAN_MESSAGE} />
          </div>
        </div>

        <div className="msg-card">
          <div className="who">Agent</div>
          <div className="msg-md">
            <Markdown source={AGENT_MESSAGE} />
          </div>
        </div>

        {sent && (
          <div className="msg-card you">
            <div className="who">You</div>
            <div className="msg-md">
              <Markdown source={sent} />
            </div>
          </div>
        )}

        <section className="convo-composer">
          <CommentBox
            minRows={3}
            placeholder="Reply to the agent…"
            value={text}
            attach={attach}
            onChange={setText}
          />
          <div className="clarify-actions">
            <button
              className="primary"
              disabled={!text.trim() && attach.isEmpty}
              onClick={() => {
                setSent(attach.withAttachments(text));
                setText('');
                attach.clear();
              }}
            >
              Send
            </button>
          </div>
        </section>
      </div>
    </DrawingSinkProvider>
  );
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Harness />
  </React.StrictMode>,
);
