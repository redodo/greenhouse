import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ReviewView from './ReviewView';
import DraftDetail from './DraftDetail';
import { snippetMarkdown } from './snippet-request';
import type { DiffFile, Review, Task } from './env';

// The third selection gesture (design/side-sheets.md §2): code selected anywhere
// code is rendered can be added to a request the human is writing — a new one, or
// a draft that already exists — as a fenced snippet. Unlike the search and the
// deep dive it opens nothing, so what's pinned here is what it *writes*: the
// Markdown, which draft it goes to, and that a compose form with that draft open
// picks the snippet up instead of overwriting it.

function makeFile(): DiffFile {
  return {
    path: 'src/foo.ts',
    oldPath: null,
    status: 'modified',
    hunks: [
      {
        oldStart: 1,
        oldCount: 3,
        newStart: 1,
        newCount: 3,
        header: 'fn demo',
        lines: [
          { type: 'context', oldNo: 1, newNo: 1, text: 'const a = 1;' },
          { type: 'add', oldNo: null, newNo: 2, text: 'const b = 2;' },
          { type: 'del', oldNo: 3, newNo: null, text: 'const gone = 3;' },
        ],
      },
    ],
  };
}

function makeReview(): Review {
  return {
    task: { id: 't1', title: 'demo', head_commit: 'deadbeef', lifecycle: 'AWAITING_REVIEW' } as Task,
    diff: { files: [makeFile()] },
    diffError: null,
    threads: [],
    commits: [],
    mergeability: 'CLEAN',
    headCommit: 'deadbeef',
    adopted: false,
    adoptedBranch: null,
    viewedFiles: {},
    checks: [],
    checksConfigured: false,
  } as unknown as Review;
}

function draft(id: string, over: Partial<Task> = {}): Task {
  return {
    id,
    title: `draft ${id}`,
    lifecycle: 'DRAFT',
    project_id: 'proj1',
    updated_at: 1,
    request_text: '',
    draft_saved: 0,
    context_dirs: null,
    ...over,
  } as unknown as Task;
}

function installApi(overrides: Record<string, unknown> = {}) {
  const api = {
    getReview: vi.fn().mockResolvedValue(makeReview()),
    getConfig: vi.fn().mockResolvedValue({ settings: {} }),
    onEvent: vi.fn().mockReturnValue(() => {}),
    listSideQuestions: vi.fn().mockResolvedValue([]),
    lspQuery: vi.fn().mockResolvedValue({ status: 'ok', kind: 'definition', locations: [] }),
    getTask: vi.fn().mockResolvedValue({ id: 't1', project_id: 'proj1' }),
    getProject: vi.fn().mockResolvedValue({ id: 'proj1', context_dirs: null }),
    listTasks: vi.fn().mockResolvedValue([
      draft('d1', { title: 'add a footer', updated_at: 2 }),
      draft('d2', { title: '', draft_saved: 1, updated_at: 3 }),
      draft('d3', { project_id: 'other' }), // another project's draft
      draft('d4', { title: '', updated_at: 4 }), // freshly-composed, untouched: shown nowhere
      { id: 't9', title: 'running', lifecycle: 'WORKING', project_id: 'proj1', updated_at: 9 } as unknown as Task,
    ]),
    appendToDraft: vi.fn().mockResolvedValue({ id: 'd1', title: 'add a footer', created: false }),
    openTaskWindow: vi.fn(),
    ...overrides,
  } as Record<string, ReturnType<typeof vi.fn>>;
  (window as unknown as { api: typeof api }).api = api;
  return api;
}

function installDomStubs(): void {
  Range.prototype.getBoundingClientRect = () =>
    ({ top: 100, bottom: 118, height: 18, left: 40, right: 200, width: 160, x: 40, y: 100, toJSON() {} }) as DOMRect;
  Element.prototype.scrollTo = vi.fn();
  Element.prototype.scrollIntoView = vi.fn();
  (globalThis as any).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  (globalThis as any).IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

function lineSpan(line: number): HTMLElement {
  return document.querySelector(`.linetext[data-code-line="${line}"]`) as HTMLElement;
}

function selectSpans(from: HTMLElement, to: HTMLElement): void {
  const range = document.createRange();
  range.setStart(from.firstChild ?? from, 0);
  const last = to.lastChild ?? to;
  range.setEnd(last, last.textContent?.length ?? 0);
  const sel = document.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
}

async function endSelectionGesture(root: HTMLElement): Promise<void> {
  fireEvent.mouseUp(root);
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

// Select in the diff and open the request picker.
async function openPicker(from = 1, to = 2): Promise<void> {
  render(<ReviewView taskId="t1" tab="files" view="ALL" setView={() => {}} onOpenCommit={() => {}} />);
  await screen.findByText('src/foo.ts');
  selectSpans(lineSpan(from), lineSpan(to));
  await endSelectionGesture(document.querySelector('.file') as HTMLElement);
  await userEvent.click(await screen.findByRole('button', { name: 'Add to request' }));
}

describe('add a selected snippet to a request', () => {
  beforeEach(() => installDomStubs());
  afterEach(() => {
    vi.restoreAllMocks();
    document.getSelection()?.removeAllRanges();
  });

  it('fences the selection with the file’s language and where it came from', () => {
    const md = snippetMarkdown('src/foo.ts', {
      startLine: 4,
      endLine: 5,
      text: 'const a = 1;\nconst b = 2;',
      ranges: [],
    });
    expect(md).toBe('`src/foo.ts:4-5`\n\n```typescript\nconst a = 1;\nconst b = 2;\n```');
    // One line is named as one line, and a language nothing is known for gets a
    // bare fence rather than a made-up tag.
    expect(snippetMarkdown('notes.unknownext', { startLine: 7, endLine: 7, text: 'hi', ranges: [] })).toBe(
      '`notes.unknownext:7`\n\n```\nhi\n```',
    );
    // A snippet containing a fence of its own needs a longer one around it.
    expect(
      snippetMarkdown('README.md', { startLine: 1, endLine: 1, text: '```js\nx\n```', ranges: [] }),
    ).toContain('````markdown\n```js');
  });

  it('lists this project’s drafts, newest first, and adds the snippet to the one picked', async () => {
    const api = installApi();
    await openPicker();

    const items = await waitFor(() => {
      const els = Array.from(document.querySelectorAll('.dd-add-menu button'));
      expect(els.length).toBeGreaterThan(1);
      return els;
    });
    // "New request" leads; then only DRAFT tasks of this task's own project,
    // most recently touched first, an untitled one labelled as such. `d4` — a
    // freshly-created, untouched draft — is left out: it isn't in the sidebar
    // either, so naming it here would offer a request the human can't see.
    expect(items.map((b) => b.textContent)).toEqual(['New request', 'untitled draft', 'add a footer']);

    await userEvent.click(screen.getByRole('menuitem', { name: 'add a footer' }));
    await waitFor(() =>
      expect(api.appendToDraft).toHaveBeenCalledWith({
        taskId: 'd1',
        projectId: 'proj1',
        text: '`src/foo.ts:1-2`\n\n```typescript\nconst a = 1;\nconst b = 2;\n```',
      }),
    );
    // Nothing opens — the reviewer asked to add to a draft, not to go there — so
    // the row says where it went instead.
    expect(api.openTaskWindow).not.toHaveBeenCalled();
    expect((await screen.findByRole('status')).textContent).toBe('Added to “add a footer”');
  });

  it('files a new draft and pops it open, since nothing else here shows it', async () => {
    const api = installApi({
      appendToDraft: vi.fn().mockResolvedValue({ id: 'new1', title: '', created: true }),
    });
    await openPicker();

    await userEvent.click(await screen.findByRole('menuitem', { name: 'New request' }));
    await waitFor(() => expect(api.appendToDraft).toHaveBeenCalledWith({
      taskId: undefined,
      projectId: 'proj1',
      text: expect.stringContaining('```typescript'),
    }));
    expect(api.openTaskWindow).toHaveBeenCalledWith('new1');
  });

  it('is offered for a multi-line selection, which the string search is not', async () => {
    installApi();
    await openPicker(1, 2);
    expect(document.querySelector('.dd-search-btn')).toBeNull();
    expect(document.querySelector('.dd-add-btn')).toBeTruthy();
  });

  it('says so rather than silently doing nothing when the append fails', async () => {
    installApi({ appendToDraft: vi.fn().mockRejectedValue(new Error('draft is gone')) });
    await openPicker();
    await userEvent.click(await screen.findByRole('menuitem', { name: 'add a footer' }));
    expect((await screen.findByRole('status')).textContent).toBe('Could not add it: draft is gone');
  });
});

// The other half: a compose form open on the draft the snippet was added to. Its
// local state is authoritative (that's what keeps typing from being clobbered by
// the echoes of its own autosaves), so it has to take the append in deliberately.
describe('a draft whose text grew underneath its compose form', () => {
  function makeDraft(over: Partial<Task> = {}): Task {
    return {
      id: 'd1',
      title: 'add a footer',
      request_text: 'Please do this.',
      base_branch: 'main',
      project_id: 'proj1',
      lifecycle: 'DRAFT',
      draft_saved: 1,
      context_dirs: null,
      tip: null,
      ...over,
    } as unknown as Task;
  }

  function installDraftApi() {
    const api = {
      getConfig: vi.fn().mockResolvedValue({ settings: {}, models: [], efforts: [], accounts: [] }),
      getProject: vi.fn().mockResolvedValue({ id: 'proj1', name: 'p', host_gitdir: '/tmp/x.git' }),
      listBranches: vi.fn().mockResolvedValue([]),
      updateDraft: vi.fn().mockResolvedValue(undefined),
    } as Record<string, ReturnType<typeof vi.fn>>;
    (window as unknown as { api: typeof api }).api = api;
    return api;
  }

  afterEach(() => vi.restoreAllMocks());

  it('adopts an appended snippet and persists the merged text', async () => {
    const api = installDraftApi();
    const { rerender } = render(<DraftDetail task={makeDraft()} />);
    const box = await screen.findByRole('textbox', { name: /Describe the feature/ });
    expect(box.textContent).toContain('Please do this.');

    const appended = 'Please do this.\n\n`src/foo.ts:1`\n\n```typescript\nconst a = 1;\n```\n';
    rerender(<DraftDetail task={makeDraft({ request_text: appended })} />);

    await waitFor(() => expect(box.textContent).toContain('const a = 1;'));
    expect(box.textContent).toContain('Please do this.');
    await waitFor(() =>
      expect(api.updateDraft).toHaveBeenCalledWith('d1', { requestText: appended.trim() }),
    );
  });

  it('keeps what is being typed here, adding the snippet after it', async () => {
    installDraftApi();
    const { rerender } = render(<DraftDetail task={makeDraft()} />);
    const box = await screen.findByRole('textbox', { name: /Describe the feature/ });
    await userEvent.click(box);
    await userEvent.type(box, ' And that.');

    rerender(<DraftDetail task={makeDraft({ request_text: 'Please do this.\n\n`src/foo.ts:1`\n\n```\nx\n```\n' })} />);

    await waitFor(() => expect(box.textContent).toContain('```'));
    expect(box.textContent).toContain('And that.');
  });
});
