import React, { useEffect, useMemo, useRef, useState } from 'react';
import CodebaseRevisionPicker from './CodebaseRevisionPicker';
import CodeView from './CodeView';
import { langFor } from './highlight';
import { codeGestures, useSelectionActions } from './lsp-peek';
import ImageFilePreview, { isImagePath, type ImageFileSource } from './image-file';
import { scrollToAnchor, useDocToc } from './markdown-toc';
import {
  SheetPanel,
  fileSheetSource,
  fileTargetFacts,
  useCodeSheets,
  useSheets,
  type FileLinkContext,
  type FileTarget,
  type LspSource,
  type SheetApi,
  type SheetFrameProps,
} from './sheets';
import { treeFor } from './source-tree';
import { useActionError } from './action-error';
import { OpenInEditorButton } from './open-in-editor';
import CsvTable, { isCsvPath } from './csv-table';
import ViewToggle from './view-toggle';
import type { CodebaseFile } from './env';

// The file sheet: one whole file, read live and shown on the stack. Opened from
// anywhere a file is *named* —
//  - a doc reference in agent-authored text (mcp-contract.md §7), clicked in any
//    rendered Markdown (markdown.tsx's docRef/resolveDocTarget);
//  - a location row in an LSP peek, which is a place in a file and now opens it;
//  - a diff file's header, for reading the parts the diff doesn't show.
// See design/side-sheets.md for the whole trigger matrix; the frame, the stack
// and the scrim are shared with every other sheet (sheets.tsx).
//
// The three FileTarget flavours differ only in where the bytes come from (see
// sheets.tsx). What they have in common is what makes this worth sharing: a
// Markdown file renders through the app's own Markdown (so its images enlarge
// and its own links stack another sheet), and anything else renders through the
// shared <CodeView> — which means the same identifier-click and select-to-ask
// gestures as the diff, against whichever tree the file was read from.

function dirOf(p: string): string {
  const i = p.lastIndexOf('/');
  return i === -1 ? '' : p.slice(0, i);
}

// Resolve a Markdown link's raw target against `dir` (the linking doc's own
// containing directory), both repo-relative, posix-style — handling `./`/
// `../` segments and a leading `/` (repo-root-relative).
export function resolveRepoPath(dir: string, href: string): string {
  const rooted = href.startsWith('/');
  const parts = (rooted ? [] : dir ? dir.split('/') : []).concat((rooted ? href.slice(1) : href).split('/'));
  const out: string[] = [];
  for (const part of parts) {
    if (part === '' || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return out.join('/');
}

// `repo-file://<project>/<commit>/<url-encoded/repo/path>[#heading]`
// (attachments.ts) — every segment individually percent-encoded, so a path with
// slashes stays a single opaque path, and a `#` can only start the fragment.
export function parseRepoFileUrl(
  url: string,
): { projectId: string; commit: string; path: string; anchor?: string } | null {
  const m = /^repo-file:\/\/([^/]+)\/([^/]+)\/([^#]+)(?:#(.+))?$/.exec(url);
  if (!m) return null;
  try {
    return {
      projectId: decodeURIComponent(m[1]),
      commit: decodeURIComponent(m[2]),
      path: decodeURIComponent(m[3]),
      ...(m[4] ? { anchor: m[4] } : {}),
    };
  } catch {
    return null;
  }
}

// An IPC rejection arrives wrapped ("Error invoking remote method 'x': Error:
// the real reason") — show just the reason.
function reason(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).replace(/^.*?Error:\s*/, '');
}

// Matches the orchestrator's own cap for a Codebase read (MAX_CODEBASE_FILE_SIZE),
// so a task file and a repo file refuse to render at the same size.
const MAX_FILE_CHARS = 2 * 1024 * 1024;

function isMarkdownPath(p: string): boolean {
  return /\.(md|markdown)$/i.test(p);
}

// How a file sheet renders a Markdown body. Injected by the caller rather than
// importing markdown.tsx here, which would make the two modules import each
// other — `sheets` is what lets a link inside the doc stack another sheet on
// this same stack instead of opening an independent one.
export type RenderMarkdown = (
  text: string,
  ctx: FileLinkContext | undefined,
  sheets: SheetApi | null,
) => React.ReactNode;

// One file sheet. Each level owns its own fetch/revision state so a deeper sheet
// loads independently while the ones it sits on stay put.
export function FilePanel({
  target,
  renderMarkdown,
  ...frame
}: {
  target: FileTarget;
  renderMarkdown: RenderMarkdown;
} & SheetFrameProps): React.ReactElement {
  const sheets = useSheets();
  const rootRef = useRef<HTMLDivElement>(null);
  // What kind of target this is, asked once (sheets.tsx's fileTargetFacts) — the
  // body below reads these facts rather than re-testing `target.kind` at each turn.
  const { path, title, isPath, line, anchor, initialRevision, reviewSource, repoProjectId, attachmentUrl } =
    useMemo(() => fileTargetFacts(target), [target]);

  // Where this sheet's picker stands. A repo file starts at the revision it was
  // opened with (the commit the reference resolved to, or the parent doc's own
  // revision for a nested link); a review file starts at `null`, which for it
  // means its own reviewed tree rather than the project's working tree. Either way
  // it moves independently per sheet from there.
  const [revision, setRevision] = useState<string | null>(initialRevision);
  useEffect(() => setRevision(initialRevision), [initialRevision]);

  // Which project a review file's picker offers the revisions of. The tree behind
  // it answers that (source-tree.ts) — for a PR straight away, for a task with one
  // lookup — best-effort: no project, no picker, and the sheet still shows the
  // reviewed tree.
  const [reviewProject, setReviewProject] = useState<string | null>(null);
  useEffect(() => {
    if (!reviewSource) return;
    let live = true;
    void treeFor(reviewSource)
      .projectId()
      .then((id) => live && id && setReviewProject(id))
      .catch(() => {
        /* the picker just stays off */
      });
    return () => {
      live = false;
    };
  }, [reviewSource]);

  // The project this sheet reads through when it isn't reading a reviewed tree, and
  // how that tree names itself in the picker beside the project's own revisions.
  const projectId = repoProjectId ?? (reviewSource ? reviewProject : null);
  const ownTree = reviewSource ? treeFor(reviewSource).ownTree : null;

  // An image file is shown as the picture rather than as content, read out of
  // whichever tree this sheet is currently pointed at — the reviewed tree for a
  // review file on it, the project otherwise. Without this a PNG opened from a
  // diff's file header was "Binary file — not shown" and an `.svg` was its own XML
  // in the code view.
  const imagePath = path != null && isImagePath(path) ? path : null;
  const imageSource: ImageFileSource | null = ((): ImageFileSource | null => {
    if (imagePath == null) return null;
    // Still on its own reviewed tree; move the picker and it reads the project's.
    if (reviewSource && revision == null) return reviewSource;
    return projectId ? { kind: 'codebase', projectId, revision } : null;
  })();

  // A file the sheet can show rendered as well as as text: Markdown (an
  // attachment is always Markdown) as formatted text, a CSV as a table. Markdown
  // opens rendered; a CSV opens as a table unless the sheet was opened at a
  // line, which only the text view can scroll to.
  const isMarkdown = attachmentUrl != null || isMarkdownPath(path ?? '');
  const csvPath = path != null && isCsvPath(path) ? path : null;
  const renderedLabel = isMarkdown ? 'Preview' : csvPath != null ? 'Table' : null;
  const [rendered, setRendered] = useState(isMarkdown || !line);

  const [state, setState] = useState<{ text?: string; data?: CodebaseFile; error?: string }>({});
  useEffect(() => {
    if (imagePath != null) return;
    let live = true;
    setState({});
    const done = (data: CodebaseFile): void => {
      if (live) setState({ data });
    };
    const fail = (e: unknown): void => {
      if (live) setState({ error: reason(e) });
    };
    if (attachmentUrl) {
      window.api
        .readAttachmentText(attachmentUrl)
        .then((text) => live && setState({ text }))
        .catch(fail);
    } else if (path == null) {
      /* nothing to read */
    } else if (reviewSource && revision == null) {
      // Its own reviewed tree — same read the peek snippets use, so a file followed
      // out of a diff is the file the agent (or the PR author) worked on. That read
      // serves the peek's line windows and so hands back raw text with no
      // binary/size verdict of its own; a whole-file read needs both, or a diff
      // header pointing at a PNG would render it as mojibake.
      treeFor(reviewSource)
        .readFile(path)
        .then((r) => {
          const content = r.content ?? '';
          done({
            path,
            size: content.length,
            truncated: content.length > MAX_FILE_CHARS,
            binary: content.slice(0, 8000).includes('\u0000'),
            content,
          });
        })
        .catch(fail);
    } else if (projectId) {
      window.api.readCodebaseFile(projectId, path, revision).then(done).catch(fail);
    }
    return () => {
      live = false;
    };
  }, [attachmentUrl, path, reviewSource, revision, projectId, imagePath]);

  // A repo file's own links resolve against it; a review file's do too once it's
  // showing a project revision, but not while it's on its own tree — only the
  // codebase read is revision-addressable, so those stay plain text rather than
  // pointing at a revision that tree isn't at.
  const fileContext: FileLinkContext | undefined =
    path != null && projectId != null && (reviewSource == null || revision != null)
      ? { projectId, revision, dir: dirOf(path) }
      : undefined;

  // The code in a file sheet is as live as the code in the diff: identifiers
  // peek, and a selection can be deep-dived when the sheet is showing the very
  // tree the agent is working in (a `task` file still on its clone). Anything
  // read at a project revision — a `repo` file, or a task file whose picker has
  // been moved off the clone — is peekable but not askable: the agent would be
  // answering about lines it can't see.
  const source: LspSource | null = useMemo(
    () => fileSheetSource(target, revision, reviewProject),
    [target, revision, reviewProject],
  );
  const code = useCodeSheets(source);
  const { button: selActions, onMouseUp } = useSelectionActions(
    rootRef,
    { ask: code?.ask ?? null, search: code?.search ?? null, source },
    path ?? '',
  );

  // Scroll a line-anchored open (a peek's location row) into view once the
  // content is actually there to scroll to.
  useEffect(() => {
    if (!line || !state.data) return;
    rootRef.current?.querySelector(`tr[data-ln="${line}"]`)?.scrollIntoView({ block: 'center' });
  }, [line, state.data]);

  // The Markdown this sheet is showing, if it is showing Markdown — what the
  // table of contents is built over (markdown-toc.tsx reads the headings back
  // out of the rendered body, so this is only the "did it change" key).
  let mdSource: string | null = null;
  // The file's text, once it is read and is something to show; `body` is a
  // message instead until then.
  let text: string | null = null;
  let body: React.ReactNode;
  if (imagePath != null) {
    body = imageSource ? (
      <ImageFilePreview source={imageSource} path={imagePath} />
    ) : (
      <p className="doc-sheet-empty">Loading…</p>
    );
  } else if (state.error != null) {
    body = <p className="doc-sheet-empty">Could not read this document ({state.error}).</p>;
  } else if (attachmentUrl) {
    if (state.text == null) body = <p className="doc-sheet-empty">Loading…</p>;
    else if (!state.text.trim()) body = <p className="doc-sheet-empty">This document is empty.</p>;
    else text = state.text;
  } else if (!state.data) {
    body = <p className="doc-sheet-empty">Loading…</p>;
  } else if (state.data.binary) {
    body = <p className="doc-sheet-empty">Binary file — not shown.</p>;
  } else if (state.data.truncated) {
    body = <p className="doc-sheet-empty">File too large to display.</p>;
  } else if (!state.data.content.trim()) {
    body = <p className="doc-sheet-empty">This file is empty.</p>;
  } else {
    text = state.data.content;
  }
  if (text != null) {
    if (isMarkdown && rendered) {
      mdSource = text;
      body = renderMarkdown(text, attachmentUrl ? undefined : fileContext, sheets);
    } else if (csvPath != null && rendered) {
      body = <CsvTable text={text} path={csvPath} />;
    } else {
      const lines = (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n');
      body = (
        <CodeView
          lines={lines}
          // An attachment has no path; it is always Markdown.
          lang={langFor(path ?? 'attachment.md')}
          targetLine={line ?? null}
          tableClassName="codebase-lines"
          lsp={source && code && path ? codeGestures(source, path, code.peek) : undefined}
          folding
        />
      );
    }
  }

  // Scroll a heading-anchored open (`notes.md#results`) to that heading once the
  // Markdown it is in has rendered. Only on the first render of each file, so the
  // revision picker or a late image does not move the reader back.
  const anchored = useRef<string | null>(null);
  useEffect(() => {
    const el = rootRef.current;
    if (!anchor || mdSource == null || !el || anchored.current === path) return;
    if (scrollToAnchor(el, anchor)) anchored.current = path;
  }, [anchor, mdSource, path]);

  // A Markdown body gets its own table of contents, docked right of the prose
  // when the sheet is wide enough and behind a header button when it isn't.
  const { button: tocButton, toc, docked: tocDocked } = useDocToc(rootRef, mdSource != null, mdSource);

  // Where "Open in editor" reports a failure — this sheet's own header, since a
  // sheet is as far as the surface that opened it goes.
  const failure = useActionError();

  return (
    <SheetPanel
      kind="file"
      ariaLabel={title}
      title={
        <>
          <span className={`sheet-title${isPath ? ' path' : ''}`} title={title}>
            {title}
          </span>
          {renderedLabel != null && text != null && (
            <ViewToggle renderedLabel={renderedLabel} rendered={rendered} onChange={setRendered} />
          )}
        </>
      }
      extra={
        <>
          {/* Every file read out of a repo carries the selector, a task's clone
              included — for it, `null` is that clone and the rest are the
              project's. An attachment is the one exception left: a frozen
              snapshot with no tree behind it to offer revisions of. */}
          {projectId ? (
            <div className="doc-sheet-rev">
              <CodebaseRevisionPicker
                projectId={projectId}
                revision={revision}
                onChange={setRevision}
                {...(ownTree ? { nullLabel: ownTree.label, nullNote: ownTree.note } : {})}
              />
            </div>
          ) : null}
          {/* The file this sheet is reading, in the human's own editor — out of
              the very tree the sheet shows, which is what `source` already
              stands for (open-in-editor.tsx). An attachment is a snapshot with
              no tree behind it, and resolves to no source at all. */}
          <OpenInEditorButton source={source} path={path} line={line} onError={failure.report} />
          {tocButton}
        </>
      }
      {...frame}
    >
      {failure.node}
      <div
        className={`doc-sheet-content${tocDocked ? ' with-toc' : ''}`}
        ref={rootRef}
        onMouseUp={onMouseUp}
      >
        {toc}
        <div className="doc-sheet-main">{body}</div>
      </div>
      {selActions}
    </SheetPanel>
  );
}

export default FilePanel;
