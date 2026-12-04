#!/usr/bin/env node
// Orchestrator server: wraps the Orchestrator and exposes it over newline-JSON
// on stdio, so the Electron main process can drive it as a child process rather
// than importing it. Protocol:
//   in  (stdin) : {"id":<n>,"cmd":"<name>","args":{...}}
//   out (stdout): {"type":"ready"}
//                 {"type":"reply","id":<n>,"ok":true,"data":...}
//                 {"type":"reply","id":<n>,"ok":false,"error":"..."}
//                 {"type":"event","name":"task:updated","data":...}
// Event payloads are snapshots of what changed, except `task:updated`, which is a
// *partial* task row the app merges into the one it holds (orchestrator.ts's
// emitTask) — a whole row is megabytes once the human pasted a screenshot.
// stderr is free-form logging.
import readline from 'node:readline';
import { Orchestrator, config } from '../src/index.ts';
import type { CodeSource, DraftPatch, ProjectPatch, ReviewSource } from '../src/orchestrator.ts';
import type { LspQueryParams } from '../src/lsp.ts';
import { createEventWriter } from '../src/event-stream.ts';
import { serveApiWhileEnabled } from '../src/api-server.ts';
import { startMemoryLog } from '../src/mem-log.ts';
import { errorMessage } from '../src/errors.ts';
import { checkPrerequisites } from '../src/prerequisites.ts';

// First line out names the process, its pid and the diagnostics it was armed with
// (the app passes --report-on-fatalerror, the two directory flags and — only when
// the setting is on — --heapsnapshot-near-heap-limit; see
// app/src/main/orchestrator-client.ts), so a terminal holding a V8 fatal dump also
// holds the answer to "which process was that, and what did it leave behind?".
process.stderr.write(
  `[orchestrator-server] up pid=${process.pid} node=${process.version} flags="${process.execArgv.join(' ')}"\n`,
);
// The heap ramp, on stderr, next to whatever kills us (src/mem-log.ts).
const mem = startMemoryLog((line) => process.stderr.write(line), {
  intervalMs: config.memLogIntervalMs,
});

const orch = await Orchestrator.open();
orch.start();

// Not a bare stdout.write: when the app reads slower than we produce, Node
// queues the rest in our heap without a ceiling. event-stream.ts keeps that
// queue bounded (coalescing snapshot events, never dropping a reply) — read its
// header for what happens to which event.
const { send } = createEventWriter(process.stdout, {
  onOverflow: (bytes) =>
    process.stderr.write(
      `[orchestrator-server] app not draining: ${bytes} bytes queued, nothing left to shed\n`,
    ),
});

for (const ev of [
  'task:updated',
  'task:usage',
  'task:image_build',
  'task:display',
  'task:display_video',
  'task:needs_clarification',
  'task:ready_for_review',
  'task:blocked',
  'task:deleted',
  'thread:updated',
  'side_question:updated',
  'message:added',
  'message:updated',
  'agent:activity',
  'agent:thinking',
  'live_revision:status',
  'live_view:status',
  'task_suggestion:added',
  'task_suggestion:updated',
  'checks:updated',
  'lsp:status',
  'checks:output',
  'login:setup',
  'codex-login:setup',
  'token:updated',
  'accounts:updated',
  'usage:updated',
  'claude:updated',
  'config:updated',
  'project:created',
  'project:updated',
  'project:deleted',
  'github:pr_list_updated',
]) {
  orch.on(ev, (data: any) => send({ type: 'event', name: ev, data }));
}

// One command's arguments, as they arrived over the wire. Every handler below
// says what it takes: most destructure the fields they need, and the ones that
// forward the whole object take exactly what the Orchestrator method they hand it
// to takes — `Parameters<Orchestrator['createProject']>[0]` rather than a shape
// restated here and free to drift from it. So this table *is* the protocol's
// argument schema, and a command whose method changes stops compiling.
//
// Nothing re-validates on the way in, on purpose: the app is this protocol's
// only client and ships in the same commit as this table.
type Args = Record<string, any>;

const handlers = {
  // listAppTaskRows, not listTasks+appTaskRow: the app gets no request_text or
  // pending_payload it can't use (see orchestrator.ts), and unlike appTaskRow
  // the SQL itself never reads those columns for a row that's going to discard
  // them, which on a real install is most of the bytes of the launch's opening
  // listTasks.
  listTasks: () => orch.listAppTaskRows(),
  getTask: ({ id }: { id: string }) => orch.appTaskRow(orch.requireTask(id)),
  searchRequests: (args: Parameters<Orchestrator['searchRequests']>[0]) => orch.searchRequests(args),
  getConfig: () => orch.getConfig(),
  saveSettings: (args: Parameters<Orchestrator['saveSettings']>[0]) => orch.saveSettings(args),
  saveTaskScroll: ({ taskId, tab, scrollTop }: { taskId: string; tab: Parameters<Orchestrator['saveTaskScroll']>[1]; scrollTop: number }) =>
    orch.saveTaskScroll(taskId, tab, scrollTop),
  saveProjectScroll: ({ projectId, scrollTop }: { projectId: string; scrollTop: number }) => orch.saveProjectScroll(projectId, scrollTop),
  saveLastSelectedTask: ({ projectId, taskId }: { projectId: string; taskId: string }) => orch.saveLastSelectedTask(projectId, taskId),
  saveCodebaseExpanded: ({ projectId, expandedDirs }: { projectId: string; expandedDirs: string[] }) => orch.saveCodebaseExpanded(projectId, expandedDirs),
  saveCodebaseActiveFile: ({ projectId, filePath }: { projectId: string; filePath: string }) => orch.saveCodebaseActiveFile(projectId, filePath),
  saveCodebaseScroll: ({ projectId, scrollTop }: { projectId: string; scrollTop: number }) => orch.saveCodebaseScroll(projectId, scrollTop),
  saveCodebaseRevision: ({ projectId, revision }: { projectId: string; revision: string }) => orch.saveCodebaseRevision(projectId, revision),
  listProjectPrs: (args: Parameters<Orchestrator['listProjectPrs']>[0]) => orch.listProjectPrs(args),
  saveLastSelectedPr: ({ projectId, number }: { projectId: string; number: number }) => orch.saveLastSelectedPr(projectId, number),
  savePrListScroll: ({ projectId, scrollTop }: { projectId: string; scrollTop: number }) => orch.savePrListScroll(projectId, scrollTop),
  saveLastSelectedPage: ({ projectId, page }: { projectId: string; page: string }) => orch.saveLastSelectedPage(projectId, page),
  listProjects: () => orch.listProjects(),
  getProject: ({ id }: { id: string }) => orch.getProject(id),
  createProject: (args: Parameters<Orchestrator['createProject']>[0]) => orch.createProject(args),
  // The patch travels whole (`...patch`), rather than as the keys it held on the
  // day this line was written rebuilt into a fresh object. Restating them is how
  // the nav-rail icon reached this table and went no further: the app sent
  // `icon`, this handler dropped it, and Save wrote every other field. A key
  // added to ProjectPatch now arrives on its own.
  updateProject: ({ id, ...patch }: { id: string } & ProjectPatch) => orch.updateProject(id, patch),
  moveProject: ({ id, direction }: { id: string; direction: number }) => orch.moveProject(id, direction),
  reorderProject: ({ id, index }: { id: string; index: number }) => orch.reorderProject(id, index),
  deleteProject: ({ id }: { id: string }) => orch.deleteProject(id),
  projectRepoDir: ({ projectId }: { projectId: string }) => orch.projectRepoDir(projectId),
  listProjectMemories: ({ projectId }: { projectId: string }) => orch.listProjectMemories(projectId),
  readProjectMemory: ({ projectId, file }: { projectId: string; file: string }) => orch.readProjectMemory(projectId, file),
  writeProjectMemory: ({ projectId, file, content }: { projectId: string; file: string; content: string }) => orch.writeProjectMemory(projectId, file, content),
  deleteProjectMemory: ({ projectId, file }: { projectId: string; file: string }) => orch.deleteProjectMemory(projectId, file),
  listProjectConfig: ({ projectId }: { projectId: string }) => orch.listProjectConfig(projectId),
  getProjectConfigDir: ({ projectId }: { projectId: string }) => orch.projectConfigOverlayDir(projectId),
  readProjectConfig: ({ projectId, name }: { projectId: string; name: string }) => orch.readProjectConfig(projectId, name),
  writeProjectConfig: ({ projectId, name, content }: { projectId: string; name: string; content: string }) => orch.writeProjectConfig(projectId, name, content),
  deleteProjectConfig: ({ projectId, name }: { projectId: string; name: string }) => orch.deleteProjectConfig(projectId, name),
  projectConfigEditDir: ({ projectId, name }: { projectId: string; name: string }) => orch.projectConfigEditDir(projectId, name),
  liveRevisionAvailability: ({ source }: { source: CodeSource }) => orch.liveRevisionAvailability(source),
  launchLiveRevision: ({ source }: { source: CodeSource }) => orch.launchLiveRevision(source),
  closeLiveRevision: ({ source }: { source: CodeSource }) => orch.closeLiveRevision(source),
  liveViewAvailability: ({ taskId }: { taskId: string }) => orch.liveViewAvailability(taskId),
  openLiveView: ({ taskId }: { taskId: string }) => orch.openLiveView(taskId),
  closeLiveView: ({ taskId }: { taskId: string }) => orch.closeLiveView(taskId),
  createTask: (args: Parameters<Orchestrator['createTask']>[0]) => orch.createTask(args),
  createDraft: ({ projectId }: { projectId: string }) => orch.createDraft({ projectId }),
  updateDraft: ({ taskId, patch }: { taskId: string; patch: DraftPatch }) => orch.updateDraft(taskId, patch),
  startDraft: ({ taskId, patch }: { taskId: string; patch: DraftPatch }) => orch.startDraft(taskId, patch),
  appendToDraft: ({ taskId, projectId, text }: { taskId: string; projectId: string; text: string }) => orch.appendToDraft({ taskId, projectId, text }),
  checkHostRepo: ({ hostGitDir }: { hostGitDir: string }) => orch.checkHostRepo(hostGitDir),
  listBranches: ({ hostGitDir }: { hostGitDir: string }) => orch.listBranches(hostGitDir),
  checkRef: ({ hostGitDir, ref }: { hostGitDir: string; ref: string }) => orch.checkRef(hostGitDir, ref),
  listCodebaseFiles: ({ projectId, revision }: { projectId: string; revision: string }) => orch.listCodebaseFiles(projectId, revision),
  codebaseLoc: ({ projectId, revision }: { projectId: string; revision: string }) => orch.codebaseLoc(projectId, revision),
  saveCodebaseMetric: ({ projectId, metric }: { projectId: string; metric: string }) => orch.saveCodebaseMetric(projectId, metric),
  readCodebaseFile: ({ projectId, filePath, revision }: { projectId: string; filePath: string; revision: string }) => orch.readCodebaseFile(projectId, filePath, revision),
  readCodebaseImage: ({ projectId, filePath, revision }: { projectId: string; filePath: string; revision: string }) => orch.readCodebaseImage(projectId, filePath, revision),
  readCodebaseFileLines: ({ projectId, revision, filePath, fromLine, count }: { projectId: string; revision: string; filePath: string; fromLine: number; count: number }) =>
    orch.readCodebaseFileLines(projectId, revision, filePath, fromLine, count),
  searchCodebase: ({ projectId, query, revision }: { projectId: string; query: string; revision: string }) => orch.searchCodebase(projectId, query, revision),
  listCodebaseRevisions: ({ projectId }: { projectId: string }) => orch.listCodebaseRevisions(projectId),
  lspQuery: ({ source, params }: { source: ReviewSource; params: LspQueryParams }) => orch.lspQuery(source, params),
  lspQueryCodebase: ({ projectId, revision, params }: { projectId: string; revision: string; params: LspQueryParams }) => orch.lspQueryCodebase(projectId, revision, params),
  searchSource: ({ source, query }: { source: ReviewSource; query: string }) => orch.searchSource(source, query),
  readSourceFile: ({ source, filePath, fromLine, count }: { source: ReviewSource; filePath: string; fromLine: number; count: number }) =>
    orch.readSourceFile(source, filePath, fromLine, count),
  readSourceImage: ({ source, filePath }: { source: ReviewSource; filePath: string }) => orch.readSourceImage(source, filePath),
  sourceFilePath: ({ source, filePath }: { source: ReviewSource; filePath: string }) => orch.sourceFilePath(source, filePath),
  renameTask: ({ taskId, title }: { taskId: string; title: string }) => orch.renameTask(taskId, title),
  changeBaseBranch: ({ taskId, baseBranch }: { taskId: string; baseBranch: string }) => orch.changeBaseBranch(taskId, baseBranch),
  addContextDir: ({ taskId, dir }: { taskId: string; dir: string }) => orch.addContextDir(taskId, dir),
  markTaskRead: ({ taskId }: { taskId: string }) => orch.markTaskRead(taskId),
  markTaskUnread: ({ taskId }: { taskId: string }) => orch.markTaskUnread(taskId),
  answerClarification: ({ taskId, answers }: { taskId: string; answers: string }) =>
    orch.answerClarification(taskId, answers),
  sendMessage: ({ taskId, body, interrupt }: { taskId: string; body: string; interrupt: boolean }) =>
    orch.sendMessage(taskId, body, { interrupt }),
  retryTask: ({ taskId }: { taskId: string }) => orch.retryTask(taskId),
  pauseTask: ({ taskId }: { taskId: string }) => orch.pauseTask(taskId),
  resumeTask: ({ taskId }: { taskId: string }) => orch.resumeTask(taskId),
  abandonTask: ({ taskId }: { taskId: string }) => orch.abandonTask(taskId),
  unabandonTask: ({ taskId }: { taskId: string }) => orch.unabandonTask(taskId),
  getReview: ({ source }: { source: ReviewSource }) => orch.getReview(source),
  getDiff: (args: Parameters<Orchestrator['getDiff']>[0]) => orch.getDiff(args),
  getDiffContext: (args: Parameters<Orchestrator['getDiffContext']>[0]) => orch.getDiffContext(args),
  headLineMap: (args: Parameters<Orchestrator['headLineMap']>[0]) => orch.headLineMap(args),
  setFileViewed: (args: Parameters<Orchestrator['setFileViewed']>[0]) => orch.setFileViewed(args),
  setHunkViewed: (args: Parameters<Orchestrator['setHunkViewed']>[0]) => orch.setHunkViewed(args),
  getActivity: (args: Parameters<Orchestrator['getActivity']>[0]) => orch.getActivity(args),
  taskImageBuildLog: ({ taskId }: { taskId: string }) => ({ log: orch.imageBuildLog(taskId) }),
  taskDisplayFrame: ({ taskId }: { taskId: string }) => ({ frame: orch.displayFrame(taskId) }),
  watchDisplayVideo: ({ taskId }: { taskId: string }) => orch.watchDisplayVideo(taskId),
  taskDisplayVideo: ({ taskId }: { taskId: string }) => orch.displayVideo(taskId),
  getConversation: ({ taskId }: { taskId: string }) => orch.getConversation(taskId),
  resolveRequestRefs: ({ tokens }: { tokens: string[] }) => orch.resolveRequestRefs(tokens),
  addComment: (args: Parameters<Orchestrator['addComment']>[0]) => orch.addComment(args),
  replyToThread: (args: Parameters<Orchestrator['replyToThread']>[0]) => orch.replyToThread(args),
  setThreadStatus: (args: Parameters<Orchestrator['setThreadStatus']>[0]) => orch.setThreadStatus(args),
  deleteThread: (args: Parameters<Orchestrator['deleteThread']>[0]) => orch.deleteThread(args),
  submitReview: ({ taskId, note }: { taskId: string; note: string }) => orch.submitReview(taskId, note),
  listSideQuestions: ({ taskId }: { taskId: string }) => orch.listSideQuestions(taskId),
  askSideQuestion: (args: Parameters<Orchestrator['askSideQuestion']>[0]) => orch.askSideQuestion(args),
  adoptTask: ({ taskId, branch }: { taskId: string; branch: string }) => orch.adoptTask(taskId, branch),
  mergeTask: ({ taskId }: { taskId: string }) => orch.mergeTask(taskId),
  forceApplyTask: ({ taskId, target }: { taskId: string; target?: 'base' | 'tip' }) =>
    orch.forceApplyTask(taskId, target),
  createTaskFromSuggestion: ({ suggestionId }: { suggestionId: string }) => orch.createTaskFromSuggestion(suggestionId),
  setTaskSuggestionDismissed: ({ suggestionId, dismissed }: { suggestionId: string; dismissed: boolean }) =>
    orch.setTaskSuggestionDismissed(suggestionId, dismissed),
  refreshUpstream: ({ taskId }: { taskId: string }) => orch.refreshUpstream(taskId),
  rebaseWithAgent: ({ taskId }: { taskId: string }) => orch.rebaseWithAgent(taskId),
  runChecks: ({ taskId }: { taskId: string }) => orch.runChecks({ taskId }),
  beginTerminal: ({ taskId }: { taskId: string }) => orch.beginTerminal(taskId),
  endTerminal: ({ taskId }: { taskId: string }) => orch.endTerminal(taskId),
  destroyTask: async ({ taskId }: { taskId: string }) => {
    await orch.destroyTask(taskId);
    return true;
  },
  deleteTask: async ({ taskId }: { taskId: string }) => orch.deleteTask(taskId),
  deleteAttachment: ({ url }: { url: string }) => orch.deleteAttachment(url),
  tokenStatus: () => orch.getTokenStatus(),
  beginLogin: (args: Parameters<Orchestrator['beginLogin']>[0]) => orch.beginLogin(args),
  beginCodexLogin: (args: Parameters<Orchestrator['beginCodexLogin']>[0]) => orch.beginCodexLogin(args),
  listAccounts: () => orch.listAccounts(),
  removeAccount: (args: Parameters<Orchestrator['removeAccount']>[0]) => orch.removeAccount(args),
  renameAccount: (args: Parameters<Orchestrator['renameAccount']>[0]) => orch.renameAccount(args),
  setDefaultAccount: (args: Parameters<Orchestrator['setDefaultAccount']>[0]) => orch.setDefaultAccount(args),
  usageStatus: () => orch.getUsage(),
  refreshUsage: () => orch.refreshUsage(),
  claudeUpdateStatus: () => orch.getClaudeUpdate(),
  listContainers: () => orch.listContainers(),
  // Not an Orchestrator method like everything else here: probing the host's
  // git/podman/claude/gh/rg reads nothing this install owns, so it needs no
  // handle on one (src/prerequisites.ts).
  prerequisites: () => checkPrerequisites(),
  updateClaudeCode: () => orch.updateClaudeCode(),
};

// The Greenhouse API (src/api-server.ts): the same Orchestrator, a much smaller
// verb table, over a unix socket other local programs can open. Its own table, so
// the 110 commands above stay ours to change. Nothing else in this process
// depends on it starting.
//
// It only listens while the human has switched it on in Configuration →
// Development, and it follows that switch as it is thrown rather than at the
// next launch; see serveApiWhileEnabled. Setting GREENHOUSE_API_SOCKET to the
// empty string still says "no API here", whatever the setting says.
const api = config.apiSocket
  ? serveApiWhileEnabled({
      orch,
      socketPath: config.apiSocket,
      log: (line) => { process.stderr.write(line); },
    })
  : null;

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', async (line) => {
  const s = line.trim();
  if (!s) return;
  let msg;
  try {
    msg = JSON.parse(s);
  } catch {
    return;
  }
  const { id, cmd, args } = msg;
  const fn = handlers[cmd as keyof typeof handlers] as ((args: Args) => unknown) | undefined;
  if (!fn) return send({ type: 'reply', id, ok: false, error: `unknown cmd: ${cmd}` });
  try {
    const data = await fn(args || {});
    send({ type: 'reply', id, ok: true, data });
  } catch (e) {
    send({ type: 'reply', id, ok: false, error: errorMessage(e) });
  }
});

// One last memory line on the way out, so a shutdown that followed a ramp shows
// where it had got to (and so an exit that was really an OOM is distinguishable
// from an orderly one at a glance).
const shutdown = () => {
  mem.log('exit');
  mem.stop();
  api?.close(); // and take the socket file with it, so no client waits on a dead one
  orch.stop().finally(() => process.exit(0));
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
// stdin closing means the app that spawned us is gone (it died without getting
// as far as its own client.stop(), e.g. the SIGTERM electron-vite --watch sends
// to restart the app on a main-process edit). stdin is our only input channel,
// so there is nobody left to serve: shut down rather than linger as an orphan
// holding the DB — a second scheduler alongside the replacement app's server is
// precisely what the app's single-instance lock exists to prevent.
rl.on('close', shutdown);
// …and the outbound half can be gone before we notice: an event mid-write to a
// closed pipe raises EPIPE on the stream, which as an unhandled 'error' would
// take us down as a crash (complete with a fatal-error report) instead of the
// orderly exit above.
process.stdout.on('error', () => {});

send({ type: 'ready' });
