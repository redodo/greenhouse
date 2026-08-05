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
import React, { useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Markdown } from '../src/renderer/src/markdown';
import { useAttachments } from '../src/renderer/src/attachments';
import CommentBox from '../src/renderer/src/comment-box';
import { DrawingSinkProvider } from '../src/renderer/src/drawing';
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

installStubApi({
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
