// React entry for the compose-box harness (harness-comment-box.html /
// screenshot-comment-box.sh). Mounts the REAL CommentBox from
// src/renderer/src/comment-box.tsx — the Write/Preview split, the icon-only
// format toolbar, the rich editor and the attachment strip — against the real
// production stylesheet, so the box every free-text field in the app renders can
// be captured (and driven: typed in, formatted, previewed) without an
// orchestrator, a task or a review.
//
// Three of them, for the three shapes it takes: a request description, an inline
// review comment on a range of code (the only one that offers the leftmost
// "Suggest change" button), and a narrow thread reply.
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import CommentBox from '../src/renderer/src/comment-box';
import { useAttachments } from '../src/renderer/src/attachments';
import { highlightAllLines } from '../src/renderer/src/highlight';
import { installStubApi } from './lib/stub-api';

installStubApi({
  // Only reached if the capture attaches something; the drawing editor is never
  // opened here (it would pull in the 2 MB Excalidraw bundle). The bucket is
  // picked off the extension the way main's own handler picks it.
  saveAttachment: async (name: string) => {
    const ext = name.split('.').pop();
    const bucket = /^(png|jpe?g|gif|webp|svg)$/i.test(ext ?? '') ? 'img' : 'file';
    return `attachment://${bucket}/stub.${ext}`;
  },
});

// The lines a review comment on a range pre-fills its ```suggestion block with —
// in the app they come highlighted out of the diff (thread-code.tsx's
// rangeCodeFromDiff); here the highlighter is called directly.
const RANGE = ['  const md = editorToMarkdown(el);', '  last.current = md;'];
const RANGE_BASE = {
  lines: RANGE,
  html: highlightAllLines(RANGE.join('\n'), 'typescript'),
  lang: 'typescript',
};

function Box({
  caption,
  initial = '',
  ...props
}: {
  caption: string;
  initial?: string;
  minRows?: number;
  unbounded?: boolean;
  placeholder?: string;
  suggestBase?: typeof RANGE_BASE;
  actions?: React.ReactNode;
}): React.ReactElement {
  const attach = useAttachments();
  const [value, setValue] = useState(initial);
  return (
    <section>
      <p className="cap">{caption}</p>
      <CommentBox {...props} value={value} attach={attach} onChange={setValue} />
    </section>
  );
}

// A caption strip the capture script writes each step into, so the gif says
// which gesture is being performed (the screencast doesn't render the cursor).
// Chrome of the harness only — nothing here stands in for app UI.
function Harness(): React.ReactElement {
  const [caption, setCaption] = useState('Write');
  (window as unknown as { __caption: (s: string) => void }).__caption = setCaption;
  return (
    <>
      <div className="harness-caption">{caption}</div>
      <div className="harness">
        <Box
          caption="A request description"
          minRows={5}
          unbounded
          placeholder="Describe the feature to implement… (drop a file or paste a screenshot to attach)"
        />
        <Box
          caption="…the same text, previewing"
          minRows={5}
          unbounded
          initial={
            '### What\n\nGive the comment box a **Write / Preview** split, like GitHub’s.\n\n' +
            '- the format buttons are icon-only, with tooltips\n' +
            '- `Suggest change` moves in as the leftmost one\n'
          }
        />
        <div className="composer">
          <Box
            caption="A review comment on two lines — with Suggest change"
            placeholder="Leave a comment"
            suggestBase={RANGE_BASE}
            actions={
              <>
                <button>Cancel</button>
                <button className="composer-add">Add comment</button>
              </>
            }
          />
        </div>
      </div>
    </>
  );
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Harness />
  </React.StrictMode>,
);
