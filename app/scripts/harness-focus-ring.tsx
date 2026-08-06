// React entry for the focus-edge harness (harness-focus-ring.html /
// screenshot-focus-ring.sh). It renders one of each kind of field the app has,
// against the real production stylesheet, so the focus edge they now share can
// be captured side by side:
//
//   · the plain form input and select (`label.field`, as the new-request /
//     draft / settings forms render them),
//   · a textarea,
//   · the find bar's `.ds-input` (in-diff search, Codebase file find),
//   · the Codebase search field, where focus lands on the wrapper label and the
//     input inside it opts out,
//   · the REAL CommentBox, whose 2px edge the rest were harmonised with.
//
// Nothing here is a port of app UI beyond that markup — the CommentBox is the
// production component, and every field's look comes from styles.css.
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import CommentBox from '../src/renderer/src/comment-box';
import { useAttachments } from '../src/renderer/src/attachments';
import { SearchIcon } from '../src/renderer/src/icons';
import { installStubApi } from './lib/stub-api';

installStubApi({});

function Field({ caption, children }: { caption: string; children: React.ReactNode }) {
  return (
    <section>
      <p className="cap">{caption}</p>
      {children}
    </section>
  );
}

function Box(): React.ReactElement {
  const attach = useAttachments();
  const [value, setValue] = useState('');
  return (
    <CommentBox
      value={value}
      attach={attach}
      onChange={setValue}
      placeholder="Describe the feature to implement…"
      minRows={2}
    />
  );
}

function Harness(): React.ReactElement {
  return (
    <div className="harness">
      <Field caption="form input">
        <label className="field">
          <span>Title</span>
          <input readOnly value="unappealing lines" />
        </label>
      </Field>
      <Field caption="select">
        <label className="field">
          <span>Model</span>
          <select defaultValue="opus">
            <option value="opus">Opus</option>
          </select>
        </label>
      </Field>
      <Field caption="textarea">
        <textarea readOnly rows={2} value="Notes for the agent" />
      </Field>
      <Field caption="find bar (.ds-input)">
        <div className="diff-search">
          <input className="ds-input" readOnly value="focus" placeholder="Search in diff…" />
          <span className="ds-count">1/3</span>
        </div>
      </Field>
      <Field caption="codebase search (focus on the wrapper)">
        <label className="codebase-search-field">
          <SearchIcon />
          <input className="codebase-search-input" readOnly value="focus" />
        </label>
      </Field>
      <Field caption="compose box (the edge all of the above now match)">
        <Box />
      </Field>
    </div>
  );
}

createRoot(document.getElementById('root') as HTMLElement).render(<Harness />);
