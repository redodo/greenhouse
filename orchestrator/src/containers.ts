// What this install has running in podman right now, for the status bar's
// container overview (app/src/renderer/src/ContainerStatus.tsx). Nothing else
// knows the whole set: a request's agent container is created in
// orchestrator.ts's ensureContainer, a code peek's language-server container in
// lsp.ts, a Live Revision's in live-revision.ts.
//
// Every one of them is created with the labels below, so what a container is
// does not have to be read back out of its name. `labelArgs` is the write half
// and `refFromLabels` the read half; a container without our labels is not ours
// and is not listed, which is also how the human's own containers stay out of
// the overview (our podman is the one they run those in).
//
// `podman ps` alone is not the query, because a request waiting on the human is
// `podman pause`d rather than stopped (orchestrator.ts's freeze): a paused
// container is left out of a plain `podman ps` and would be missing from the
// overview exactly while the human is looking at the request it belongs to. So
// both states are asked for by filter, which podman ORs together for repeats of
// one key.
import { run } from './podman.ts';

export type ContainerKind = 'agent' | 'lsp' | 'live-revision' | 'demo';

const KINDS: readonly ContainerKind[] = ['agent', 'lsp', 'live-revision', 'demo'];

// The label keys every container this install creates is given. Values are
// strings, since that is all a podman label holds.
export const KIND_LABEL = 'greenhouse.kind';
export const PROJECT_LABEL = 'greenhouse.project';
export const TASK_LABEL = 'greenhouse.task';
export const DETAIL_LABEL = 'greenhouse.detail';

// What a container belongs to: its kind, the request and project it was created
// for where there is one, and a `detail` naming what it is working on in the
// human's words (a revision, `#12`, a request's title at launch time) for the
// kinds whose row cannot be named from a task row.
export type ContainerRef = {
  kind: ContainerKind;
  taskId?: string;
  projectId?: string;
  detail?: string;
};

// One running (or paused) container, as the app shows it.
export type RunningContainer = ContainerRef & {
  name: string;
  // What this container is for in the human's words. Null when this install no
  // longer holds the row behind it (a container left over from a deleted
  // request).
  label: string | null;
  // podman's own `State` ('running', 'paused') and its `Status` line ('Up 4
  // minutes', 'Paused').
  state: string;
  status: string;
  image: string;
  // Unix seconds, or null when podman reported no start time.
  startedAt: number | null;
};

// The `--label` arguments a `podman run`/`podman create` for one of ours takes.
// Empty fields are left off rather than written as empty strings, so a label
// that is present is a label with an answer in it.
export function labelArgs(ref: ContainerRef): string[] {
  const pairs: [string, string | undefined][] = [
    [KIND_LABEL, ref.kind],
    [PROJECT_LABEL, ref.projectId],
    [TASK_LABEL, ref.taskId],
    [DETAIL_LABEL, ref.detail],
  ];
  return pairs.flatMap(([k, v]) => (v ? ['--label', `${k}=${v}`] : []));
}

// The reverse: what podman reports a container's labels as, back into a ref, or
// null when the container is not one of ours. An unknown `greenhouse.kind` is
// also null: nothing downstream has a row to draw for a kind it does not know,
// and the label is only as trustworthy as whoever set it.
export function refFromLabels(labels: Record<string, string> | null | undefined): ContainerRef | null {
  const kind = labels?.[KIND_LABEL];
  if (!kind || !KINDS.includes(kind as ContainerKind)) return null;
  const ref: ContainerRef = { kind: kind as ContainerKind };
  if (labels?.[PROJECT_LABEL]) ref.projectId = labels[PROJECT_LABEL];
  if (labels?.[TASK_LABEL]) ref.taskId = labels[TASK_LABEL];
  if (labels?.[DETAIL_LABEL]) ref.detail = labels[DETAIL_LABEL];
  return ref;
}

// The fields of `podman ps --format json` this reads. Everything is optional:
// the shape is podman's to change, and an overview must not fail because one
// field was renamed.
type PsEntry = {
  Names?: string[];
  Labels?: Record<string, string> | null;
  State?: string;
  Status?: string;
  Image?: string;
  StartedAt?: number;
};

// Every running or paused container this install created, in the order podman
// lists them. `fallback` is asked about a container that has no labels of ours,
// and answers a ref or null: the Orchestrator uses it for an agent container
// created before this install labelled anything, which it recognises by the name
// the task row records. `label` is the caller's to fill in after.
export async function listRunningContainers(
  fallback: (name: string) => ContainerRef | null = () => null,
): Promise<RunningContainer[]> {
  const { code, out, err } = await run([
    'ps', '--filter', 'status=running', '--filter', 'status=paused', '--format', 'json',
  ]);
  if (code !== 0) throw new Error(`podman ps failed: ${err.trim() || `exited ${code}`}`);
  let entries: PsEntry[];
  try {
    entries = JSON.parse(out || '[]') as PsEntry[];
  } catch {
    throw new Error('podman ps did not answer JSON');
  }
  if (!Array.isArray(entries)) return [];
  const rows: RunningContainer[] = [];
  for (const e of entries) {
    const name = e.Names?.[0] || '';
    const ref = refFromLabels(e.Labels) ?? fallback(name);
    if (!ref) continue;
    rows.push({
      name,
      ...ref,
      label: null,
      state: e.State || '',
      status: e.Status || '',
      image: e.Image || '',
      startedAt: typeof e.StartedAt === 'number' ? e.StartedAt : null,
    });
  }
  return rows;
}
