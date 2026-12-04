import { contextBridge, ipcRenderer, IpcRendererEvent, webFrame } from 'electron';

// Compose-form fields a DRAFT task accepts (autosaved via updateDraft, folded
// in on startDraft). All optional — the form patches only what changed.
type DraftPatch = {
  title?: string;
  requestText?: string;
  baseBranch?: string;
  tip?: string; // optional fork point; '' clears it (fork off base_branch)
  contextDirs?: string[];
  model?: string;
  effort?: string;
  advisor?: string; // '' = no advisor
  accountId?: string;
  saved?: boolean;
};

// Where a review reads its code from: a
// request's own work, or a GitHub pull request. Every *read* the review view does
// resolves through one of these — the diff, the commit list, the expand arrows, a
// file sheet, a string search, an LSP peek — because all of them are a function of
// a `{repo, base, head}` triple plus a tree on disk, and a task is only one way to
// fill those in. The mutating commands stay taskId-keyed, which is what puts "a PR
// review is read-only" in the shape of this surface rather than in a check.
// The renderer's own copy is `ReviewSource` in app/src/renderer/src/sheets.tsx.
type ReviewSource = { kind: 'task'; taskId: string } | { kind: 'pr'; projectId: string; number: number };

// What a Live Revision can be *of* (design/live-revision-spike.md §5.1): the two
// review sources above, plus the Codebase tab's selected revision — which is a
// tree rather than a review, and so is not a `ReviewSource`, but is a revision
// somebody is looking at and might want to run. Mirrors the orchestrator's
// LIVE_REVISION_SOURCE_KINDS.
type LiveRevisionSource =
  | ReviewSource
  | { kind: 'codebase'; projectId: string; revision: string | null }
  // A live demo an agent attached to a message (design/live-preview.md), named by
  // the stored URL the message carries. The one kind that is not of a revision:
  // the archive carries its own Containerfile, which is what lets it be launched
  // after the request it came with has been integrated.
  | { kind: 'demo'; url: string; label?: string };

// The same review/codebase kinds asked a different question: "which tree on disk
// is this code in", which is what an LSP lookup and "Open in editor" want. The
// renderer calls it `LspSource` (sheets.tsx). A live demo has no tree, so it is
// the one arm of the union above that is not here.
type CodeSource = ReviewSource | { kind: 'codebase'; projectId: string; revision: string | null };

// What an LSP peek lookup answers with (orchestrator/src/lsp.ts LspManager#query).
// One type for both query commands — they answer identically, and spelling the
// shape out twice inline is how it went stale before. The renderer's own copy is
// `LspResult` in app/src/renderer/src/env.d.ts.
type LspQueryResult =
  | {
      status: 'ok';
      kind: 'definition' | 'references' | 'hover';
      hover?: string | null;
      locations?: { path: string; line: number; character: number; preview: string }[];
      note?: string;
    }
  // Conclusive, and distinct from a lookup that failed: this project configures
  // no language server for that file type.
  | { status: 'no-server'; ext: string }
  | { status: 'error'; reason: string };

// Node's EventEmitter warns once a channel passes ten listeners, on the theory
// that a channel holding that many is accumulating them. This one legitimately
// holds more, and every one of them is ours: each pane, sheet and popover that
// wants orchestrator events subscribes through `onEvent` below, which is six
// listeners for the window shell alone, four more for an open request and its
// review, and one per open side sheet on top. All of them are released on
// unmount, so the "possible EventEmitter memory leak detected" that fired at the
// eleventh was counting healthy subscribers.
//
// Hence a ceiling above what the app can legitimately hold open, rather than no
// ceiling at all (setMaxListeners(0)): a subscriber that forgets to unsubscribe
// climbs past 50 in seconds, and that is the case this warning earns its keep on.
ipcRenderer.setMaxListeners(50);

// A picture picked in the main process's native file dialog. The renderer's
// mirror is `PickedImage` in app/src/renderer/src/env.d.ts.
type PickedImage = { name: string; type: string; bytes: Uint8Array<ArrayBuffer> };

// The only surface the renderer sees. Commands go over ipcRenderer.invoke;
// orchestrator events are pushed on the 'orchestrator:event' channel.
const api = {
  listTasks: () => ipcRenderer.invoke('orchestrator:cmd', 'listTasks', {}),
  getTask: (id: string) => ipcRenderer.invoke('orchestrator:cmd', 'getTask', { id }),
  // The title bar's search box: matching request ids, best first, each with the
  // message text that matched when its title did not and where the query's
  // words are in both. `projectId` null searches every project.
  searchRequests: (query: string, projectId: string | null) =>
    ipcRenderer.invoke('orchestrator:cmd', 'searchRequests', { query, projectId }),
  getConfig: () => ipcRenderer.invoke('orchestrator:cmd', 'getConfig', {}),
  saveSettings: (patch: Record<string, string>) =>
    ipcRenderer.invoke('orchestrator:cmd', 'saveSettings', patch),
  saveTaskScroll: (taskId: string, tab: string, scrollTop: number) =>
    ipcRenderer.invoke('orchestrator:cmd', 'saveTaskScroll', { taskId, tab, scrollTop }),
  saveProjectScroll: (projectId: string, scrollTop: number) =>
    ipcRenderer.invoke('orchestrator:cmd', 'saveProjectScroll', { projectId, scrollTop }),
  saveLastSelectedTask: (projectId: string, taskId: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'saveLastSelectedTask', { projectId, taskId }),
  saveCodebaseExpanded: (projectId: string, expandedDirs: string[]) =>
    ipcRenderer.invoke('orchestrator:cmd', 'saveCodebaseExpanded', { projectId, expandedDirs }),
  saveCodebaseActiveFile: (projectId: string, filePath: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'saveCodebaseActiveFile', { projectId, filePath }),
  saveCodebaseScroll: (projectId: string, scrollTop: number) =>
    ipcRenderer.invoke('orchestrator:cmd', 'saveCodebaseScroll', { projectId, scrollTop }),
  saveCodebaseRevision: (projectId: string, revision: string | null) =>
    ipcRenderer.invoke('orchestrator:cmd', 'saveCodebaseRevision', { projectId, revision }),
  saveCodebaseMetric: (projectId: string, metric: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'saveCodebaseMetric', { projectId, metric }),
  // A project's GitHub pull requests, via the `gh` CLI (read-only). `limit` is
  // how Load more works: gh exposes no cursor, so a longer page is re-requested rather than a next one fetched.
  listProjectPrs: (projectId: string, opts?: { limit?: number; refresh?: boolean }) =>
    ipcRenderer.invoke('orchestrator:cmd', 'listProjectPrs', { projectId, ...opts }),
  saveLastSelectedPr: (projectId: string, number: number | null) =>
    ipcRenderer.invoke('orchestrator:cmd', 'saveLastSelectedPr', { projectId, number }),
  savePrListScroll: (projectId: string, scrollTop: number) =>
    ipcRenderer.invoke('orchestrator:cmd', 'savePrListScroll', { projectId, scrollTop }),
  saveLastSelectedPage: (projectId: string, page: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'saveLastSelectedPage', { projectId, page }),
  openTaskWindow: (taskId: string, opts?: { form?: boolean }) =>
    ipcRenderer.send('open-task-window', taskId, opts),
  openPrWindow: (projectId: string, number: number) => ipcRenderer.send('open-pr-window', projectId, number),
  // A project in its own window (sidebar + content, no nav rail). `name` is
  // only the window's initial title — the page retitles itself once loaded.
  openProjectWindow: (projectId: string, name: string) =>
    ipcRenderer.send('open-project-window', projectId, name),
  // `prefill` opens the compose form with its title/request text already filled
  // in (the review peek's "set this up for me" button).
  openConfigWindow: () => ipcRenderer.send('open-config-window'),
  // A Live Revision of `source` in its own window, which is where it builds,
  // narrates itself and finally runs (LiveRevisionWindow.tsx). `label` is what
  // that window's title and header call the revision.
  openLiveRevision: (source: LiveRevisionSource, label: string) =>
    ipcRenderer.send('open-live-revision', source, label),
  zoomBy: (delta: number) => ipcRenderer.send('zoom-by', delta),
  // Hand the window's own Ctrl+=/-/0 zoom over to the page while something on it
  // zooms itself — an open Excalidraw editor (see drawing-input.ts) — and back
  // again when it closes.
  suspendZoom: (on: boolean) => ipcRenderer.send('suspend-zoom', on),
  // The zoom of a page this window *frames*, a Live Revision's running
  // application, which the main process owns the gesture for, because the frame
  // takes the pointer and the keyboard before this document sees either (see
  // framedZoom in src/main/index.ts and frame-zoom.ts here). A step in zoom
  // levels, or null for "back to 100%".
  onFrameZoom: (cb: (delta: number | null) => void) => {
    const listener = (_e: IpcRendererEvent, delta: number | null) => cb(delta);
    ipcRenderer.on('frame-zoom', listener);
    return () => ipcRenderer.removeListener('frame-zoom', listener);
  },
  // This window's own zoom factor (1 = 100%). A zoom level is per-origin in
  // Chromium, so it is shared by every Greenhouse window; a framed page divides
  // it out to keep a zoom of its own (frame-zoom.ts).
  zoomFactor: () => webFrame.getZoomFactor(),
  pickDirectory: () => ipcRenderer.invoke('pick-directory') as Promise<string | null>,
  // A picture for a project's icon, chosen in a native dialog that opens in that
  // project's own repository directory. Answers the file's bytes, not its path:
  // the renderer downscales it and puts it in the attachments store itself.
  pickProjectImage: (projectId: string) =>
    ipcRenderer.invoke('pick-project-image', projectId) as Promise<PickedImage | null>,
  listDirs: (partial: string) => ipcRenderer.invoke('list-dirs', partial) as Promise<string[]>,
  checkDir: (dir: string) =>
    ipcRenderer.invoke('check-dir', dir) as Promise<{ dir?: string; error?: string }>,
  // Persist something the human attached into the shared attachments store,
  // returning its `attachment://<bucket>/<uuid>.<ext>` URL — `img/` for a
  // picture, `file/` for anything else (see main's handler).
  saveAttachment: (name: string, bytes: Uint8Array) =>
    ipcRenderer.invoke('save-attachment', name, bytes) as Promise<string>,
  // Screenshot this rectangle of the window (CSS pixels, viewport-relative)
  // into the same store as a PNG, returning its `attachment://img/…` URL.
  captureAttachment: (rect: { x: number; y: number; width: number; height: number }) =>
    ipcRenderer.invoke('capture-attachment', rect) as Promise<string>,
  // Drop a stored attachment a compose box just removed from its strip. The
  // orchestrator unlinks it only once no row names it, so this is safe to call
  // for a url a saved draft still holds — that draft's own save reclaims it.
  deleteAttachment: (url: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'deleteAttachment', { url }) as Promise<boolean>,
  // Read a text attachment back as a string, for the surfaces that render the
  // bytes rather than pointing an element at a URL. Which kinds those are, and
  // what each is opened by, is main's `read-attachment-text` handler.
  readAttachmentText: (url: string) =>
    ipcRenderer.invoke('read-attachment-text', url) as Promise<string>,
  // Reveal a crash artifact (the .heapsnapshot a dead server left behind) in the
  // OS file manager, so it can be dragged into DevTools without retyping a path
  // out of the crash banner. Restricted main-side to the diagnostics dir.
  showInFolder: (file: string) => ipcRenderer.invoke('show-in-folder', file) as Promise<boolean>,
  // …and open a project's local-configuration folder in it, which is where an
  // override is written now that one of them is a whole directory.
  openConfigFolder: (projectId: string, name: string) =>
    ipcRenderer.invoke('open-config-folder', projectId, name) as Promise<boolean>,
  // …and a project's repo itself, the git root of the tree the human works in
  // (nav rail project menu → Open folder). Only the project is named here: which
  // directory that resolves to is the orchestrator's (projectRepoDir).
  openProjectFolder: (projectId: string) =>
    ipcRenderer.invoke('open-project-folder', projectId) as Promise<boolean>,
  // Open a shell in a request's container in the human's terminal emulator.
  openTerminal: (taskId: string) => ipcRenderer.invoke('open-terminal', taskId) as Promise<boolean>,
  // …and one sitting in a project's repo directory, in that same emulator (nav
  // rail project menu → Open in terminal). Named by project, like the folder
  // above: the directory is the orchestrator's to resolve.
  openProjectTerminal: (projectId: string) =>
    ipcRenderer.invoke('open-project-terminal', projectId) as Promise<boolean>,
  // Open one file of a code surface's tree — a request's clone, a PR head, the
  // Codebase tab's revision — in the human's editor, at `line` where there is
  // one. The path behind it is the orchestrator's to resolve (sourceFilePath).
  openInEditor: (source: CodeSource, filePath: string, line?: number | null) =>
    ipcRenderer.invoke('open-in-editor', source, filePath, line) as Promise<boolean>,
  // The emulator command this platform defaults to, for the Configuration hint.
  defaultTerminalCommand: () => ipcRenderer.invoke('default-terminal-command') as Promise<string>,
  // Spoken narration, synthesized host-side by Piper (app/src/main/narrate.ts)
  // and played by the renderer through the AudioContext the UI sounds already
  // use. Every call names the voice it means — an id from the curated list the
  // status carries; omitted or unknown means that list's default. `narrate`
  // answers a WAV, or null when it can't say it — that voice not installed,
  // piper failed — which the caller treats as silence, not an error.
  narrationStatus: (voiceId?: string) => ipcRenderer.invoke('narration-status', voiceId),
  installNarration: (voiceId?: string) => ipcRenderer.invoke('narration-install', voiceId),
  removeNarrationVoice: (voiceId: string) => ipcRenderer.invoke('narration-remove', voiceId),
  narrate: (text: string, opts?: { voice?: string; speed?: number }) =>
    ipcRenderer.invoke('narrate', text, opts) as Promise<Uint8Array | null>,
  // How the orchestrator server died, if it did — for a window that opened (or
  // was reloaded) after the `server:exited` event had already been sent.
  serverExitInfo: () => ipcRenderer.invoke('server-exit-info'),
  // How *this window's* previous renderer died, if it did — this page is the one
  // main reloaded in its place, and the only thing that can say so on screen.
  // Answered once per crash (see renderer-crash-info in the main process).
  rendererCrashInfo: () => ipcRenderer.invoke('renderer-crash-info'),
  checkHostRepo: (hostGitDir: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'checkHostRepo', { hostGitDir }),
  listBranches: (hostGitDir: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'listBranches', { hostGitDir }) as Promise<string[]>,
  checkRef: (hostGitDir: string, ref: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'checkRef', { hostGitDir, ref }) as Promise<{
      valid: boolean;
      error?: string;
    }>,
  listCodebaseFiles: (projectId: string, revision?: string | null) =>
    ipcRenderer.invoke('orchestrator:cmd', 'listCodebaseFiles', { projectId, revision }) as Promise<string[]>,
  codebaseLoc: (projectId: string, revision?: string | null) =>
    ipcRenderer.invoke('orchestrator:cmd', 'codebaseLoc', { projectId, revision }),
  readCodebaseFile: (projectId: string, filePath: string, revision?: string | null) =>
    ipcRenderer.invoke('orchestrator:cmd', 'readCodebaseFile', { projectId, filePath, revision }),
  // An image a Markdown doc in the repo embeds, as a `data:` URI (markdown.tsx's
  // useDocImages) — the doc's own `![alt](./flow.svg)`, read at the revision the
  // sheet is showing.
  readCodebaseImage: (projectId: string, filePath: string, revision?: string | null) =>
    ipcRenderer.invoke('orchestrator:cmd', 'readCodebaseImage', { projectId, filePath, revision }),
  readCodebaseFileLines: (
    projectId: string,
    revision: string | null,
    filePath: string,
    fromLine?: number,
    count?: number,
  ) => ipcRenderer.invoke('orchestrator:cmd', 'readCodebaseFileLines', { projectId, revision, filePath, fromLine, count }),
  searchCodebase: (projectId: string, query: string, revision?: string | null) =>
    ipcRenderer.invoke('orchestrator:cmd', 'searchCodebase', { projectId, query, revision }),
  // The same search over a review source's reviewed tree — what the review's
  // search sheet runs, so hits are the code as the agent left it.
  searchSource: (source: ReviewSource, query: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'searchSource', { source, query }),
  listCodebaseRevisions: (projectId: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'listCodebaseRevisions', { projectId }) as Promise<{
      branches: string[];
      currentBranch: string | null;
    }>,
  lspQuery: (
    source: ReviewSource,
    params: {
      file: string;
      line: number;
      character: number;
      kind: 'definition' | 'references' | 'hover';
      queryId?: string;
    },
  ) =>
    ipcRenderer.invoke('orchestrator:cmd', 'lspQuery', { source, params }) as Promise<LspQueryResult>,
  lspQueryCodebase: (
    projectId: string,
    revision: string | null,
    params: {
      file: string;
      line: number;
      character: number;
      kind: 'definition' | 'references' | 'hover';
      queryId?: string;
    },
  ) =>
    ipcRenderer.invoke('orchestrator:cmd', 'lspQueryCodebase', {
      projectId,
      revision,
      params,
    }) as Promise<LspQueryResult>,
  readSourceFile: (source: ReviewSource, filePath: string, fromLine?: number, count?: number) =>
    ipcRenderer.invoke('orchestrator:cmd', 'readSourceFile', { source, filePath, fromLine, count }),
  readSourceImage: (source: ReviewSource, filePath: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'readSourceImage', { source, filePath }),
  listProjects: () => ipcRenderer.invoke('orchestrator:cmd', 'listProjects', {}),
  getProject: (id: string) => ipcRenderer.invoke('orchestrator:cmd', 'getProject', { id }),
  createProject: (args: { name: string; hostGitDir: string }) =>
    ipcRenderer.invoke('orchestrator:cmd', 'createProject', args),
  updateProject: (
    id: string,
    patch: {
      name?: string;
      contextDirs?: string[];
      memoriesEnabled?: boolean;
      requestQueryEnabled?: boolean;
      githubPrsEnabled?: boolean;
      // The nav-rail icon: an emoji glyph, an `attachment://img/…` URL for a
      // picked image, or null for the disc of initials (project-icon.tsx).
      icon?: string | null;
    },
  ) => ipcRenderer.invoke('orchestrator:cmd', 'updateProject', { id, ...patch }),
  moveProject: (id: string, direction: number) =>
    ipcRenderer.invoke('orchestrator:cmd', 'moveProject', { id, direction }),
  reorderProject: (id: string, index: number) =>
    ipcRenderer.invoke('orchestrator:cmd', 'reorderProject', { id, index }),
  deleteProject: (id: string) => ipcRenderer.invoke('orchestrator:cmd', 'deleteProject', { id }),
  listProjectMemories: (projectId: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'listProjectMemories', { projectId }) as Promise<
      { file: string; name: string; description: string | null; size: number; modified: number }[]
    >,
  readProjectMemory: (projectId: string, file: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'readProjectMemory', { projectId, file }) as Promise<{
      file: string;
      content: string;
    }>,
  writeProjectMemory: (projectId: string, file: string, content: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'writeProjectMemory', { projectId, file, content }) as Promise<{
      file: string;
      content: string;
    }>,
  deleteProjectMemory: (projectId: string, file: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'deleteProjectMemory', { projectId, file }) as Promise<boolean>,
  // Developer-local, uncommitted `.greenhouse/` files for a project
  // (orchestrator/src/project-config.ts) — how a repo nobody has onboarded gets a
  // language server, a derived image or checks. One file per committed
  // counterpart; a local file replaces the committed one outright.
  listProjectConfig: (projectId: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'listProjectConfig', { projectId }) as Promise<
      {
        name: string;
        kind: 'file' | 'dir';
        // A file's override is its size/mtime; a directory's is the bundle of
        // files it holds (`live-revision/`, design/live-revision-spike.md §2.1).
        local: { size: number; modified: number } | { files: string[] } | null;
        committed: boolean;
      }[]
    >,
  // Where this surface's override is edited, created if it isn't there yet. The
  // app opens it in the OS file manager rather than editing it in-app.
  projectConfigEditDir: (projectId: string, name: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'projectConfigEditDir', { projectId, name }) as Promise<string>,
  getProjectConfigDir: (projectId: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'getProjectConfigDir', { projectId }) as Promise<string>,
  readProjectConfig: (projectId: string, name: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'readProjectConfig', { projectId, name }) as Promise<{
      name: string;
      content: string | null; // null = no local override yet
      committed: string | null; // what the repo commits at HEAD, if anything
    }>,
  writeProjectConfig: (projectId: string, name: string, content: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'writeProjectConfig', { projectId, name, content }) as Promise<{
      name: string;
      warnings: string[];
    }>,
  deleteProjectConfig: (projectId: string, name: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'deleteProjectConfig', { projectId, name }) as Promise<boolean>,
  createTask: (args: {
    title: string;
    requestText: string;
    baseBranch: string;
    tip?: string;
    projectId: string;
    contextDirs?: string[];
    model?: string;
    effort?: string;
    accountId?: string;
  }) => ipcRenderer.invoke('orchestrator:cmd', 'createTask', args),
  createDraft: (projectId: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'createDraft', { projectId }) as Promise<string>,
  updateDraft: (taskId: string, patch: DraftPatch) =>
    ipcRenderer.invoke('orchestrator:cmd', 'updateDraft', { taskId, patch }),
  startDraft: (taskId: string, patch: DraftPatch) =>
    ipcRenderer.invoke('orchestrator:cmd', 'startDraft', { taskId, patch }) as Promise<string>,
  // Add a block of Markdown (a code snippet selected in a review) to a draft:
  // `taskId` an existing one, or omit it to file a fresh draft in the project.
  appendToDraft: (args: { taskId?: string; projectId: string; text: string }) =>
    ipcRenderer.invoke('orchestrator:cmd', 'appendToDraft', args) as Promise<{
      id: string;
      title: string;
      created: boolean;
    }>,
  renameTask: (taskId: string, title: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'renameTask', { taskId, title }),
  changeBaseBranch: (taskId: string, baseBranch: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'changeBaseBranch', { taskId, baseBranch }),
  addContextDir: (taskId: string, dir: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'addContextDir', { taskId, dir }),
  markTaskRead: (taskId: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'markTaskRead', { taskId }),
  markTaskUnread: (taskId: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'markTaskUnread', { taskId }),
  answerClarification: (taskId: string, answers: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'answerClarification', { taskId, answers }),
  sendMessage: (taskId: string, body: string, interrupt: boolean) =>
    ipcRenderer.invoke('orchestrator:cmd', 'sendMessage', { taskId, body, interrupt }),
  getReview: (source: ReviewSource) => ipcRenderer.invoke('orchestrator:cmd', 'getReview', { source }),
  getDiff: (source: ReviewSource, ref: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'getDiff', { source, ref }),
  getDiffContext: (source: ReviewSource, ref: string, filePath: string, fromLine: number, count: number) =>
    ipcRenderer.invoke('orchestrator:cmd', 'getDiffContext', { source, ref, filePath, fromLine, count }),
  headLineMap: (source: ReviewSource, file: string, commit: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'headLineMap', { source, file, commit }),
  setFileViewed: (source: ReviewSource, file: string, hash: string | null) =>
    ipcRenderer.invoke('orchestrator:cmd', 'setFileViewed', { source, file, hash }),
  setHunkViewed: (source: ReviewSource, file: string, hash: string, viewed: boolean) =>
    ipcRenderer.invoke('orchestrator:cmd', 'setHunkViewed', { source, file, hash, viewed }),
  getActivity: (taskId: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'getActivity', { taskId }),
  // The tail of the `podman build` this task is waiting on right now (empty when
  // it isn't waiting on one), so a window that opens mid-build shows the box
  // without waiting for the next `task:image_build` event.
  taskImageBuildLog: (taskId: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'taskImageBuildLog', { taskId }),
  // The agent display's last frame for a task whose turn is running now (null
  // when there is none), so a window opened mid-turn shows the tile without
  // waiting for the screen to change.
  taskDisplayFrame: (taskId: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'taskDisplayFrame', { taskId }),
  watchDisplayVideo: (taskId: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'watchDisplayVideo', { taskId }),
  taskDisplayVideo: (taskId: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'taskDisplayVideo', { taskId }),
  // Which request ids / commit shas in a rendered message point at a real
  // request (mcp-contract.md §4.7) — batched per message, absent for the tokens
  // that resolve to nothing.
  resolveRequestRefs: (tokens: string[]) =>
    ipcRenderer.invoke('orchestrator:cmd', 'resolveRequestRefs', { tokens }),
  getConversation: (taskId: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'getConversation', { taskId }),
  addComment: (args: {
    taskId: string;
    // Omitting `line` anchors the comment to the whole file; omitting `file`
    // too anchors it to the whole commit (review-view.md §2).
    file?: string;
    line?: number;
    side: string;
    body: string;
    commit?: string;
    startLine?: number;
  }) => ipcRenderer.invoke('orchestrator:cmd', 'addComment', args),
  replyToThread: (taskId: string, threadId: string, body: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'replyToThread', { taskId, threadId, body }),
  setThreadStatus: (taskId: string, threadId: string, status: 'open' | 'resolved') =>
    ipcRenderer.invoke('orchestrator:cmd', 'setThreadStatus', { taskId, threadId, status }),
  deleteThread: (taskId: string, threadId: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'deleteThread', { taskId, threadId }),
  submitReview: (taskId: string, note?: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'submitReview', { taskId, note }),
  // Side questions (design/review-view.md §7): ask the agent about a span of
  // code selected in a peek snippet, in a chat of its own.
  listSideQuestions: (taskId: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'listSideQuestions', { taskId }),
  askSideQuestion: (args: {
    taskId: string;
    questionId?: string;
    file: string;
    startLine: number;
    endLine: number;
    snippet: string;
    body: string;
  }) => ipcRenderer.invoke('orchestrator:cmd', 'askSideQuestion', args),
  adoptTask: (taskId: string, branch?: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'adoptTask', { taskId, branch }),
  mergeTask: (taskId: string) => ipcRenderer.invoke('orchestrator:cmd', 'mergeTask', { taskId }),
  forceApplyTask: (taskId: string, target?: 'base' | 'tip') =>
    ipcRenderer.invoke('orchestrator:cmd', 'forceApplyTask', { taskId, target }),
  // Live Revisions (design/live-revision-spike.md): the whole revision, built from
  // the `.greenhouse/live-revision/Containerfile` the project commits and served
  // on one port. Keyed on a source — a request, a revision of the codebase, a
  // pull request — because all three show a revision, and the launcher is the
  // same for each. The renderer's own copy of the union is `LiveRevisionSource`
  // in app/src/renderer/src/LiveRevision.tsx.
  liveRevisionAvailability: (source: LiveRevisionSource) =>
    ipcRenderer.invoke('orchestrator:cmd', 'liveRevisionAvailability', { source }) as Promise<{
      key: string;
      available: boolean;
      /** The Containerfile came from the human's local configuration, not the repo. */
      local?: boolean;
      revision?: string;
      /** Why it can't be launched — what the disabled button's tooltip says. */
      reason: string | null;
      phase: 'idle' | 'building' | 'starting' | 'live' | 'exited' | 'error';
      url?: string | null;
      log?: string;
      display?: boolean;
    }>,
  launchLiveRevision: (source: LiveRevisionSource) =>
    ipcRenderer.invoke('orchestrator:cmd', 'launchLiveRevision', { source }) as Promise<{
      url: string | null;
      hostPort: number;
      display: boolean;
    }>,
  closeLiveRevision: (source: LiveRevisionSource) =>
    ipcRenderer.invoke('orchestrator:cmd', 'closeLiveRevision', { source }),
  // A request's live view (orchestrator/src/live-view.ts). The renderer's types
  // are LiveViewAvailability and LiveViewStatus in env.d.ts.
  liveViewAvailability: (taskId: string) => ipcRenderer.invoke('orchestrator:cmd', 'liveViewAvailability', { taskId }),
  openLiveView: (taskId: string) => ipcRenderer.invoke('orchestrator:cmd', 'openLiveView', { taskId }),
  closeLiveView: (taskId: string) => ipcRenderer.invoke('orchestrator:cmd', 'closeLiveView', { taskId }),
  createTaskFromSuggestion: (suggestionId: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'createTaskFromSuggestion', { suggestionId }) as Promise<string>,
  setTaskSuggestionDismissed: (suggestionId: string, dismissed: boolean) =>
    ipcRenderer.invoke('orchestrator:cmd', 'setTaskSuggestionDismissed', { suggestionId, dismissed }),
  openExternal: (url: string) => ipcRenderer.invoke('open-external', url) as Promise<boolean>,
  // Forget the cache, storage and service workers of one loopback preview origin,
  // whose port is recycled between requests, revisions and projects. Called by
  // preview-modal.tsx before it frames a URL; see main/external-url.ts's
  // previewOrigin.
  forgetPreviewOrigin: (url: string) =>
    ipcRenderer.invoke('forget-preview-origin', url) as Promise<boolean>,
  refreshUpstream: (taskId: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'refreshUpstream', { taskId }),
  rebaseWithAgent: (taskId: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'rebaseWithAgent', { taskId }),
  runChecks: (taskId: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'runChecks', { taskId }),
  destroyTask: (taskId: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'destroyTask', { taskId }),
  deleteTask: (taskId: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'deleteTask', { taskId }),
  retryTask: (taskId: string) => ipcRenderer.invoke('orchestrator:cmd', 'retryTask', { taskId }),
  pauseTask: (taskId: string) => ipcRenderer.invoke('orchestrator:cmd', 'pauseTask', { taskId }),
  resumeTask: (taskId: string) => ipcRenderer.invoke('orchestrator:cmd', 'resumeTask', { taskId }),
  abandonTask: (taskId: string) => ipcRenderer.invoke('orchestrator:cmd', 'abandonTask', { taskId }),
  unabandonTask: (taskId: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'unabandonTask', { taskId }),
  tokenStatus: () => ipcRenderer.invoke('orchestrator:cmd', 'tokenStatus', {}),
  prerequisites: () => ipcRenderer.invoke('orchestrator:cmd', 'prerequisites', {}),
  // `accountId` signs that account in again in place; without one a new account
  // is added under `label`.
  beginLogin: (label?: string, accountId?: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'beginLogin', { label, accountId }),
  beginCodexLogin: (label?: string, accountId?: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'beginCodexLogin', { label, accountId }),
  listAccounts: () => ipcRenderer.invoke('orchestrator:cmd', 'listAccounts', {}),
  removeAccount: (id: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'removeAccount', { id }),
  renameAccount: (id: string, label: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'renameAccount', { id, label }),
  setDefaultAccount: (id: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'setDefaultAccount', { id }),
  usageStatus: () => ipcRenderer.invoke('orchestrator:cmd', 'usageStatus', {}),
  refreshUsage: () => ipcRenderer.invoke('orchestrator:cmd', 'refreshUsage', {}),
  claudeUpdateStatus: () => ipcRenderer.invoke('orchestrator:cmd', 'claudeUpdateStatus', {}),
  updateClaudeCode: () => ipcRenderer.invoke('orchestrator:cmd', 'updateClaudeCode', {}),
  // Every container podman has running or paused right now (title bar overview).
  // Asked for on demand rather than pushed: nothing in the orchestrator observes
  // podman's own state, so there is no event to subscribe to.
  listContainers: () => ipcRenderer.invoke('orchestrator:cmd', 'listContainers', {}),
  // Orchestrator events, plus the app-level `server:exited` main pushes down the
  // same channel when the orchestrator process dies (see ServerCrashBanner).
  // Called from many panes at once, which is what the setMaxListeners above is
  // about.
  // The colors Electron should paint the window-controls overlay in, resolved
  // from the current theme by the page painting the title bar strip behind it.
  setTitleBarColors: (colors: { color: string; symbolColor: string }) =>
    ipcRenderer.send('set-title-bar-colors', colors),
  // Whether this window is now fullscreen, where no window controls are drawn
  // and the strip collapses (see enableTitleBar in the main process).
  onFullScreen: (cb: (on: boolean) => void) => {
    const listener = (_e: IpcRendererEvent, on: boolean) => cb(on);
    ipcRenderer.on('window:fullscreen', listener);
    return () => ipcRenderer.removeListener('window:fullscreen', listener);
  },
  onEvent: (cb: (evt: { name: string; data: any }) => void) => {
    const listener = (_e: IpcRendererEvent, evt: { name: string; data: any }) => cb(evt);
    ipcRenderer.on('orchestrator:event', listener);
    return () => ipcRenderer.removeListener('orchestrator:event', listener);
  },
};

contextBridge.exposeInMainWorld('api', api);

export type Api = typeof api;
