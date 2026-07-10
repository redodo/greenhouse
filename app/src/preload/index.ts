import { contextBridge, ipcRenderer, IpcRendererEvent } from 'electron';

// The only surface the renderer sees. Commands go over ipcRenderer.invoke;
// orchestrator events are pushed on the 'orchestrator:event' channel.
const api = {
  listTasks: () => ipcRenderer.invoke('orchestrator:cmd', 'listTasks', {}),
  createTask: (args: {
    title: string;
    requestText: string;
    baseBranch: string;
    hostGitDir: string;
  }) => ipcRenderer.invoke('orchestrator:cmd', 'createTask', args),
  answerClarification: (taskId: string, answers: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'answerClarification', { taskId, answers }),
  getReview: (taskId: string) => ipcRenderer.invoke('orchestrator:cmd', 'getReview', { taskId }),
  getDiff: (taskId: string, ref: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'getDiff', { taskId, ref }),
  addComment: (args: {
    taskId: string;
    file: string;
    line: number;
    side: string;
    body: string;
    commit?: string;
  }) => ipcRenderer.invoke('orchestrator:cmd', 'addComment', args),
  replyToThread: (taskId: string, threadId: string, body: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'replyToThread', { taskId, threadId, body }),
  setThreadStatus: (taskId: string, threadId: string, status: 'open' | 'resolved') =>
    ipcRenderer.invoke('orchestrator:cmd', 'setThreadStatus', { taskId, threadId, status }),
  submitReview: (taskId: string, note?: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'submitReview', { taskId, note }),
  adoptTask: (taskId: string) => ipcRenderer.invoke('orchestrator:cmd', 'adoptTask', { taskId }),
  destroyTask: (taskId: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'destroyTask', { taskId }),
  deleteTask: (taskId: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'deleteTask', { taskId }),
  retryTask: (taskId: string) => ipcRenderer.invoke('orchestrator:cmd', 'retryTask', { taskId }),
  tokenStatus: () => ipcRenderer.invoke('orchestrator:cmd', 'tokenStatus', {}),
  saveToken: (token: string) =>
    ipcRenderer.invoke('orchestrator:cmd', 'saveToken', { token }),
  beginTokenSetup: () => ipcRenderer.invoke('orchestrator:cmd', 'beginTokenSetup', {}),
  onEvent: (cb: (evt: { name: string; data: any }) => void) => {
    const listener = (_e: IpcRendererEvent, evt: { name: string; data: any }) => cb(evt);
    ipcRenderer.on('orchestrator:event', listener);
    return () => ipcRenderer.removeListener('orchestrator:event', listener);
  },
};

contextBridge.exposeInMainWorld('api', api);

export type Api = typeof api;
