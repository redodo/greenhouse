import React, { useEffect, useMemo, useRef, useState } from 'react';
import CodebaseRevisionPicker from './CodebaseRevisionPicker';
import CodeView from './CodeView';
import { langFor } from './highlight';
import { codeGestures, useSelectionActions } from './lsp-peek';
import ImageFilePreview, { isImagePath, type ImageFileSource } from './image-file';
import { useDocToc } from './markdown-toc';
import {
  SheetPanel,
  fileSheetSource,
  useCodeSheets,
  useSheets,
  type FileLinkContext,
  type FileTarget,
  type LspSource,
  type SheetApi,
  type SheetFrameProps,
} from './sheets';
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

// `repo-file://<project>/<commit>/<url-encoded/repo/path>` (attachments.js) —
// every segment individually percent-encoded, so a path with slashes stays a
// single opaque path.
export function parseRepoFileUrl(url: string): { projectId: string; commit: string; path: string } | null {
  const m = /^repo-file:\/\/([^/]+)\/([^/]+)\/(.+)$/.exec(url);
  if (!m) return null;
  try {
    return { projectId: decodeURIComponent(m[1]), commit: decodeURIComponent(m[2]), path: decodeURIComponent(m[3]) };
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
  // Where this sheet's picker stands. A repo file starts at the revision it was
  // opened with (the commit the reference resolved to, or the parent doc's own
  // revision for a nested link); a task file starts at `null`, which for it
  // means the agent's clone rather than the project's working tree. Either way
  // it moves independently per sheet from there.
  const [revision, setRevision] = useState<string | null>(target.kind === 'repo' ? target.revision : null);
  useEffect(() => {
    setRevision(target.kind === 'repo' ? target.revision : null);
  }, [target]);

  // Which project a task file's picker offers the revisions of. Not in the
  // target (the diff header, a peek's location row and a doc link all build one
  // from an LspSource, which carries only the task), so it's resolved here —
  // best-effort: no project, no picker, and the sheet still shows the clone.
  const [taskProject, setTaskProject] = useState<string | null>(null);
  useEffect(() => {
    if (target.kind !== 'task') return;
    let live = true;
    void (async () => {
      try {
        const task = await window.api.getTask(target.taskId);
        if (live && task) setTaskProject(task.project_id);
      } catch {
        /* the picker just stays off */
      }
    })();
    return () => {
      live = false;
    };
  }, [target]);

  // The project this sheet reads through when it isn't reading a task's clone.
  const projectId = target.kind === 'repo' ? target.projectId : target.kind === 'task' ? taskProject : null;

  // An image file is shown as the picture rather than as content, read out of
  // whichever tree this sheet is currently pointed at — the clone for a task file
  // on it (readTaskImage), the project otherwise (readCodebaseImage). Without
  // this a PNG opened from a diff's file header was "Binary file — not shown"
  // and an `.svg` was its own XML in the code view.
  const imagePath = target.kind !== 'attachment' && isImagePath(target.path) ? target.path : null;
  const imageSource: ImageFileSource | null = ((): ImageFileSource | null => {
    if (imagePath == null || target.kind === 'attachment') return null;
    if (target.kind === 'repo') return { kind: 'codebase', projectId: target.projectId, revision };
    if (revision == null) return { kind: 'task', taskId: target.taskId };
    // A task file moved off its clone reads the project's tree, once the project
    // behind the task is known (it's resolved above, lazily).
    return taskProject ? { kind: 'codebase', projectId: taskProject, revision } : null;
  })();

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
    if (target.kind === 'attachment') {
      window.api
        .readAttachmentText(target.url)
        .then((text) => live && setState({ text }))
        .catch(fail);
    } else if (target.kind === 'task' && revision == null) {
      // The task's reviewed tree — same read the peek snippets use, so a file
      // followed out of a diff is the file the agent worked on. readTaskFile
      // serves the peek's line windows and so hands back raw text with no
      // binary/size verdict of its own; a whole-file read needs both, or a diff
      // header pointing at a PNG would render it as mojibake.
      window.api
        .readTaskFile(target.taskId, target.path)
        .then((r) => {
          const content = r.content ?? '';
          done({
            path: target.path,
            size: content.length,
            truncated: content.length > MAX_FILE_CHARS,
            binary: content.slice(0, 8000).includes('\u0000'),
            content,
          });
        })
        .catch(fail);
    } else if (projectId) {
      window.api.readCodebaseFile(projectId, target.path, revision).then(done).catch(fail);
    }
    return () => {
      live = false;
    };
  }, [target, revision, projectId, imagePath]);

  const path = target.kind === 'attachment' ? null : target.path;
  const title = target.kind === 'attachment' ? target.title : target.path;
  const isPath = target.kind === 'attachment' ? target.isPath : true;
  // A repo file's own links resolve against it; a task file's do too once it's
  // showing a project revision, but not while it's on the clone — only the
  // codebase read is revision-addressable, so those stay plain text rather than
  // pointing at a revision that isn't the clone's.
  const fileContext: FileLinkContext | undefined =
    path != null && projectId != null && (target.kind === 'repo' || revision != null)
      ? { projectId, revision, dir: dirOf(path) }
      : undefined;

  // The code in a file sheet is as live as the code in the diff: identifiers
  // peek, and a selection can be deep-dived when the sheet is showing the very
  // tree the agent is working in (a `task` file still on its clone). Anything
  // read at a project revision — a `repo` file, or a task file whose picker has
  // been moved off the clone — is peekable but not askable: the agent would be
  // answering about lines it can't see.
  const source: LspSource | null = useMemo(
    () => fileSheetSource(target, revision, taskProject),
    [target, revision, taskProject],
  );
  const code = useCodeSheets(source);
  const { button: selActions, onMouseUp } = useSelectionActions(
    rootRef,
    { ask: code?.ask ?? null, search: code?.search ?? null, source },
    path ?? '',
  );

  // Scroll a line-anchored open (a peek's location row) into view once the
  // content is actually there to scroll to.
  const line = target.kind === 'attachment' ? undefined : target.line;
  useEffect(() => {
    if (!line || !state.data) return;
    rootRef.current?.querySelector(`tr[data-ln="${line}"]`)?.scrollIntoView({ block: 'center' });
  }, [line, state.data]);

  // The Markdown this sheet is showing, if it is showing Markdown — what the
  // table of contents is built over (markdown-toc.tsx reads the headings back
  // out of the rendered body, so this is only the "did it change" key).
  let mdSource: string | null = null;
  let body: React.ReactNode;
  if (imagePath != null) {
    body = imageSource ? (
      <ImageFilePreview source={imageSource} path={imagePath} />
    ) : (
      <p className="doc-sheet-empty">Loading…</p>
    );
  } else if (state.error != null) {
    body = <p className="doc-sheet-empty">Could not read this document ({state.error}).</p>;
  } else if (target.kind === 'attachment') {
    if (state.text?.trim()) mdSource = state.text;
    body =
      state.text == null ? (
        <p className="doc-sheet-empty">Loading…</p>
      ) : state.text.trim() ? (
        renderMarkdown(state.text, undefined, sheets)
      ) : (
        <p className="doc-sheet-empty">This document is empty.</p>
      );
  } else if (!state.data) {
    body = <p className="doc-sheet-empty">Loading…</p>;
  } else if (state.data.binary) {
    body = <p className="doc-sheet-empty">Binary file — not shown.</p>;
  } else if (state.data.truncated) {
    body = <p className="doc-sheet-empty">File too large to display.</p>;
  } else if (!state.data.content.trim()) {
    body = <p className="doc-sheet-empty">This file is empty.</p>;
  } else if (isMarkdownPath(target.path)) {
    mdSource = state.data.content;
    body = renderMarkdown(state.data.content, fileContext, sheets);
  } else {
    const content = state.data.content;
    const lines = (content.endsWith('\n') ? content.slice(0, -1) : content).split('\n');
    body = (
      <CodeView
        lines={lines}
        lang={langFor(target.path)}
        targetLine={line ?? null}
        tableClassName="codebase-lines"
        lsp={source && code ? codeGestures(source, target.path, code.peek) : undefined}
      />
    );
  }

  // A Markdown body gets its own table of contents, docked right of the prose
  // when the sheet is wide enough and behind a header button when it isn't.
  const { button: tocButton, toc, docked: tocDocked } = useDocToc(rootRef, mdSource != null, mdSource);

  return (
    <SheetPanel
      kind="file"
      ariaLabel={title}
      title={
        <span className={`sheet-title${isPath ? ' path' : ''}`} title={title}>
          {title}
        </span>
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
                {...(target.kind === 'task'
                  ? { nullLabel: 'Task tree', nullNote: 'the agent’s clone' }
                  : {})}
              />
            </div>
          ) : null}
          {tocButton}
        </>
      }
      {...frame}
    >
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
