// React entry for the line-markers harness (harness-line-markers.html /
// screenshot-line-markers.sh). Mounts the REAL CommentBox from
// src/renderer/src/comment-box.tsx against the real production stylesheet, so
// the toolbar's Quote button can be driven over a real selection in a real
// editing host — the one thing the jsdom tests can't do, since jsdom implements
// neither execCommand nor a live contentEditable.
//
// One box, holding a draft whose middle lines are the passage to quote.
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import CommentBox from '../src/renderer/src/comment-box';
import { useAttachments } from '../src/renderer/src/attachments';
import { installStubApi } from './lib/stub-api';

installStubApi({});

const DRAFT = [
  'From the request:',
  'It should quote when the entire selection is not',
  'preceded by "> " at the start of the line.',
  'It should unquote when the entire selection is.',
  '',
  'One press each way, over whatever is selected.',
].join('\n');

// A caption strip the capture script writes each step into, so the gif says
// which gesture is being performed (the screencast doesn't render the cursor).
// Chrome of the harness only — nothing here stands in for app UI.
function Harness(): React.ReactElement {
  const [caption, setCaption] = useState('A draft');
  const [value, setValue] = useState(DRAFT);
  (window as unknown as { __caption: (s: string) => void }).__caption = setCaption;
  return (
    <>
      <div className="harness-caption">{caption}</div>
      <div className="harness">
        <CommentBox
          value={value}
          onChange={setValue}
          attach={useAttachments()}
          minRows={6}
          placeholder="Describe the feature to implement…"
        />
      </div>
    </>
  );
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Harness />
  </React.StrictMode>,
);
