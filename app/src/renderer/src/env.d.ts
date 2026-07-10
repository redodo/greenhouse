export {};

export type TokenStatus = {
  present: boolean;
  validPrefix?: boolean;
  prefix?: string;
  length?: number;
  savedAt?: number;
};

export type DiffLine = {
  type: 'context' | 'add' | 'del';
  oldNo: number | null;
  newNo: number | null;
  text: string;
};
export type DiffHunk = {
  oldStart: number;
  newStart: number;
  header: string;
  lines: DiffLine[];
};
export type DiffFile = {
  path: string;
  oldPath: string | null;
  status: string;
  hunks: DiffHunk[];
};
export type Comment = {
  id: string;
  author: 'human' | 'agent';
  body: string;
  linked_commits: string | null;
  created_at: number;
};
export type Thread = {
  id: string;
  anchor_commit: string;
  anchor_file: string;
  anchor_side: string;
  anchor_line: number;
  display_line: number | null;
  status: 'open' | 'resolved' | 'outdated';
  agent_action: string | null;
  submitted: number;
  comments: Comment[];
};
export type Commit = {
  sha: string;
  shortSha: string;
  subject: string;
  author: string;
  date: string;
};
export type Review = {
  task: Task;
  diff: { files: DiffFile[] };
  diffError: string | null;
  threads: Thread[];
  commits: Commit[];
  mergeability: string;
  headCommit: string | null;
};
export type DiffResult = { ref: string; files: DiffFile[]; error?: string };

export type Task = {
  id: string;
  title: string;
  request_text: string;
  base_branch: string;
  lifecycle: string;
  run_state: string;
  waiting_for: string | null;
  mergeability: string;
  progress: string | null;
  head_commit: string | null;
  pending_payload: string | null;
  error: string | null;
};

declare global {
  interface Window {
    api: {
      listTasks(): Promise<Task[]>;
      createTask(a: {
        title: string;
        requestText: string;
        baseBranch: string;
        hostGitDir: string;
      }): Promise<string>;
      answerClarification(taskId: string, answers: string): Promise<void>;
      getReview(taskId: string): Promise<Review>;
      getDiff(taskId: string, ref: string): Promise<DiffResult>;
      addComment(a: {
        taskId: string;
        file: string;
        line: number;
        side: string;
        body: string;
        commit?: string;
      }): Promise<string>;
      replyToThread(taskId: string, threadId: string, body: string): Promise<void>;
      setThreadStatus(taskId: string, threadId: string, status: 'open' | 'resolved'): Promise<void>;
      submitReview(taskId: string, note?: string): Promise<void>;
      adoptTask(taskId: string): Promise<{ baseBranch: string; sha: string }>;
      destroyTask(taskId: string): Promise<boolean>;
      deleteTask(taskId: string): Promise<boolean>;
      retryTask(taskId: string): Promise<void>;
      tokenStatus(): Promise<TokenStatus>;
      saveToken(token: string): Promise<TokenStatus>;
      beginTokenSetup(): Promise<{ started: boolean; reason?: string }>;
      onEvent(cb: (evt: { name: string; data: any }) => void): () => void;
    };
  }
}
