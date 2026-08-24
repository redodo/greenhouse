#!/usr/bin/env node
// Orchestrator server: wraps the Orchestrator and exposes it over newline-JSON
// on stdio, so the Electron main process (running Electron's older Node) can
// drive it via SYSTEM node (which has node:sqlite). Protocol:
//   in  (stdin) : {"id":<n>,"cmd":"<name>","args":{...}}
//   out (stdout): {"type":"ready"}
//                 {"type":"reply","id":<n>,"ok":true,"data":...}
//                 {"type":"reply","id":<n>,"ok":false,"error":"..."}
//                 {"type":"event","name":"task:updated","data":...}
// Event payloads are snapshots of what changed, except `task:updated`, which is a
// *partial* task row the app merges into the one it holds (orchestrator.js's
// emitTask) — a whole row is megabytes once the human pasted a screenshot.
// stderr is free-form logging.
import readline from 'node:readline';
import { Orchestrator, config } from '../src/index.js';
import { createEventWriter } from '../src/event-stream.js';
import { serveApiWhileEnabled } from '../src/api-server.js';
import { startMemoryLog } from '../src/mem-log.js';

// First line out names the process, its pid and the diagnostics it was armed with
// (the app passes --report-on-fatalerror, the two directory flags and — only when
// the setting is on — --heapsnapshot-near-heap-limit; see
// app/src/main/orchestrator-client.ts), so a terminal holding a V8 fatal dump also
// holds the answer to "which process was that, and what did it leave behind?".
process.stderr.write(
  `[orchestrator-server] up pid=${process.pid} node=${process.version} flags="${process.execArgv.join(' ')}"\n`,
);
// The heap ramp, on stderr, next to whatever kills us (src/mem-log.js).
const mem = startMemoryLog((line) => process.stderr.write(line), {
  intervalMs: config.memLogIntervalMs,
});

const orch = new Orchestrator();
orch.start();

// Not a bare stdout.write: when the app reads slower than we produce, Node
// queues the rest in our heap without a ceiling. event-stream.js keeps that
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
  'task:needs_clarification',
  'task:ready_for_review',
  'task:blocked',
  'task:deleted',
  'thread:updated',
  'side_question:updated',
  'message:added',
  'message:updated',
  'agent:activity',
  'preview:added',
  'preview:launched',
  'preview:stopped',
  'live_revision:status',
  'widget:added',
  'task_suggestion:added',
  'task_suggestion:updated',
  'checks:updated',
  'lsp:status',
  'checks:output',
  'token:setup',
  'login:setup',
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
  orch.on(ev, (data) => send({ type: 'event', name: ev, data }));
}

const handlers = {
  // listAppTaskRows, not listTasks+appTaskRow: the app gets no activity_log and
  // no request_text/pending_payload it can't use (see orchestrator.js), and
  // unlike appTaskRow the SQL itself never reads those columns for a row that's
  // going to discard them — on a real install that's most of the bytes, and
  // most of the time, of the launch's opening listTasks.
  listTasks: () => orch.listAppTaskRows(),
  getTask: ({ id }) => orch.appTaskRow(orch.getTask(id)),
  getConfig: () => orch.getConfig(),
  saveSettings: (args) => orch.saveSettings(args),
  saveTaskScroll: ({ taskId, scrollTop }) => orch.saveTaskScroll(taskId, scrollTop),
  saveProjectScroll: ({ projectId, scrollTop }) => orch.saveProjectScroll(projectId, scrollTop),
  saveLastSelectedTask: ({ projectId, taskId }) => orch.saveLastSelectedTask(projectId, taskId),
  saveCodebaseExpanded: ({ projectId, expandedDirs }) => orch.saveCodebaseExpanded(projectId, expandedDirs),
  saveCodebaseActiveFile: ({ projectId, filePath }) => orch.saveCodebaseActiveFile(projectId, filePath),
  saveCodebaseScroll: ({ projectId, scrollTop }) => orch.saveCodebaseScroll(projectId, scrollTop),
  saveCodebaseRevision: ({ projectId, revision }) => orch.saveCodebaseRevision(projectId, revision),
  listProjectPrs: (args) => orch.listProjectPrs(args),
  saveLastSelectedPr: ({ projectId, number }) => orch.saveLastSelectedPr(projectId, number),
  savePrListScroll: ({ projectId, scrollTop }) => orch.savePrListScroll(projectId, scrollTop),
  saveLastSelectedPage: ({ projectId, page }) => orch.saveLastSelectedPage(projectId, page),
  listProjects: () => orch.listProjects(),
  getProject: ({ id }) => orch.getProject(id),
  createProject: (args) => orch.createProject(args),
  updateProject: ({ id, name, contextDirs, memoriesEnabled, requestQueryEnabled, githubPrsEnabled }) =>
    orch.updateProject(id, { name, contextDirs, memoriesEnabled, requestQueryEnabled, githubPrsEnabled }),
  moveProject: ({ id, direction }) => orch.moveProject(id, direction),
  reorderProject: ({ id, index }) => orch.reorderProject(id, index),
  deleteProject: ({ id }) => orch.deleteProject(id),
  projectRepoDir: ({ projectId }) => orch.projectRepoDir(projectId),
  listProjectMemories: ({ projectId }) => orch.listProjectMemories(projectId),
  readProjectMemory: ({ projectId, file }) => orch.readProjectMemory(projectId, file),
  writeProjectMemory: ({ projectId, file, content }) => orch.writeProjectMemory(projectId, file, content),
  deleteProjectMemory: ({ projectId, file }) => orch.deleteProjectMemory(projectId, file),
  listProjectConfig: ({ projectId }) => orch.listProjectConfig(projectId),
  getProjectConfigDir: ({ projectId }) => orch.projectConfigOverlayDir(projectId),
  readProjectConfig: ({ projectId, name }) => orch.readProjectConfig(projectId, name),
  writeProjectConfig: ({ projectId, name, content }) => orch.writeProjectConfig(projectId, name, content),
  deleteProjectConfig: ({ projectId, name }) => orch.deleteProjectConfig(projectId, name),
  projectConfigEditDir: ({ projectId, name }) => orch.projectConfigEditDir(projectId, name),
  liveRevisionAvailability: ({ source }) => orch.liveRevisionAvailability(source),
  launchLiveRevision: ({ source }) => orch.launchLiveRevision(source),
  closeLiveRevision: ({ source }) => orch.closeLiveRevision(source),
  createTask: (args) => orch.createTask(args),
  createDraft: ({ projectId }) => orch.createDraft({ projectId }),
  updateDraft: ({ taskId, patch }) => orch.updateDraft(taskId, patch),
  startDraft: ({ taskId, patch }) => orch.startDraft(taskId, patch),
  appendToDraft: ({ taskId, projectId, text }) => orch.appendToDraft({ taskId, projectId, text }),
  checkHostRepo: ({ hostGitDir }) => orch.checkHostRepo(hostGitDir),
  listBranches: ({ hostGitDir }) => orch.listBranches(hostGitDir),
  listCodebaseFiles: ({ projectId, revision }) => orch.listCodebaseFiles(projectId, revision),
  codebaseLoc: ({ projectId, revision }) => orch.codebaseLoc(projectId, revision),
  saveCodebaseMetric: ({ projectId, metric }) => orch.saveCodebaseMetric(projectId, metric),
  getChalkboard: ({ projectId }) => orch.getChalkboard(projectId),
  saveChalkboard: ({ projectId, data }) => orch.saveChalkboard(projectId, data),
  readCodebaseFile: ({ projectId, filePath, revision }) => orch.readCodebaseFile(projectId, filePath, revision),
  readCodebaseImage: ({ projectId, filePath, revision }) => orch.readCodebaseImage(projectId, filePath, revision),
  readCodebaseFileLines: ({ projectId, revision, filePath, fromLine, count }) =>
    orch.readCodebaseFileLines(projectId, revision, filePath, fromLine, count),
  searchCodebase: ({ projectId, query, revision }) => orch.searchCodebase(projectId, query, revision),
  listCodebaseRevisions: ({ projectId }) => orch.listCodebaseRevisions(projectId),
  lspQuery: ({ source, params }) => orch.lspQuery(source, params),
  lspQueryCodebase: ({ projectId, revision, params }) => orch.lspQueryCodebase(projectId, revision, params),
  searchSource: ({ source, query }) => orch.searchSource(source, query),
  readSourceFile: ({ source, filePath, fromLine, count }) =>
    orch.readSourceFile(source, filePath, fromLine, count),
  readSourceImage: ({ source, filePath }) => orch.readSourceImage(source, filePath),
  sourceFilePath: ({ source, filePath }) => orch.sourceFilePath(source, filePath),
  renameTask: ({ taskId, title }) => orch.renameTask(taskId, title),
  changeBaseBranch: ({ taskId, baseBranch }) => orch.changeBaseBranch(taskId, baseBranch),
  markTaskRead: ({ taskId }) => orch.markTaskRead(taskId),
  markTaskUnread: ({ taskId }) => orch.markTaskUnread(taskId),
  answerClarification: ({ taskId, answers }) => orch.answerClarification(taskId, answers),
  retryTask: ({ taskId }) => orch.retryTask(taskId),
  pauseTask: ({ taskId }) => orch.pauseTask(taskId),
  resumeTask: ({ taskId }) => orch.resumeTask(taskId),
  abandonTask: ({ taskId }) => orch.abandonTask(taskId),
  unabandonTask: ({ taskId }) => orch.unabandonTask(taskId),
  getReview: ({ source }) => orch.getReview(source),
  getDiff: (args) => orch.getDiff(args),
  getDiffContext: (args) => orch.getDiffContext(args),
  setFileViewed: (args) => orch.setFileViewed(args),
  setHunkViewed: (args) => orch.setHunkViewed(args),
  getActivity: (args) => orch.getActivity(args),
  taskImageBuildLog: ({ taskId }) => ({ log: orch.imageBuildLog(taskId) }),
  getConversation: ({ taskId }) => orch.getConversation(taskId),
  resolveRequestRefs: ({ tokens }) => orch.resolveRequestRefs(tokens),
  addComment: (args) => orch.addComment(args),
  replyToThread: (args) => orch.replyToThread(args),
  setThreadStatus: (args) => orch.setThreadStatus(args),
  deleteThread: (args) => orch.deleteThread(args),
  submitReview: ({ taskId, note }) => orch.submitReview(taskId, note),
  listSideQuestions: ({ taskId }) => orch.listSideQuestions(taskId),
  askSideQuestion: (args) => orch.askSideQuestion(args),
  adoptTask: ({ taskId, branch }) => orch.adoptTask(taskId, branch),
  mergeTask: ({ taskId }) => orch.mergeTask(taskId),
  forceApplyTask: ({ taskId }) => orch.forceApplyTask(taskId),
  launchPreview: (args) => orch.launchPreview(args),
  closePreview: (args) => orch.closePreview(args),
  createTaskFromSuggestion: ({ suggestionId }) => orch.createTaskFromSuggestion(suggestionId),
  setTaskSuggestionDismissed: ({ suggestionId, dismissed }) =>
    orch.setTaskSuggestionDismissed(suggestionId, dismissed),
  refreshUpstream: ({ taskId }) => orch.refreshUpstream(taskId),
  rebaseWithAgent: ({ taskId }) => orch.rebaseWithAgent(taskId),
  runChecks: ({ taskId }) => orch.runChecks({ taskId }),
  beginTerminal: ({ taskId }) => orch.beginTerminal(taskId),
  endTerminal: ({ taskId }) => orch.endTerminal(taskId),
  destroyTask: async ({ taskId }) => {
    await orch.destroyTask(taskId);
    return true;
  },
  deleteTask: async ({ taskId }) => orch.deleteTask(taskId),
  deleteAttachment: ({ url }) => orch.deleteAttachment(url),
  tokenStatus: () => orch.getTokenStatus(),
  saveToken: (args) => orch.saveToken(args),
  beginTokenSetup: (args) => orch.beginTokenSetup(args),
  beginLogin: (args) => orch.beginLogin(args),
  listAccounts: () => orch.listAccounts(),
  addAccount: (args) => orch.addAccount(args),
  removeAccount: (args) => orch.removeAccount(args),
  renameAccount: (args) => orch.renameAccount(args),
  setDefaultAccount: (args) => orch.setDefaultAccount(args),
  usageStatus: () => orch.getUsage(),
  refreshUsage: () => orch.refreshUsage(),
  claudeUpdateStatus: () => orch.getClaudeUpdate(),
  updateClaudeCode: () => orch.updateClaudeCode(),
};

// The Greenhouse API (src/api-server.js): the same Orchestrator, a much smaller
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
      log: (line) => process.stderr.write(line),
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
  const fn = handlers[cmd];
  if (!fn) return send({ type: 'reply', id, ok: false, error: `unknown cmd: ${cmd}` });
  try {
    const data = await fn(args || {});
    send({ type: 'reply', id, ok: true, data });
  } catch (e) {
    send({ type: 'reply', id, ok: false, error: String(e && e.message ? e.message : e) });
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
