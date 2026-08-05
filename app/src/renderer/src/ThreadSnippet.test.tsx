import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MessageCard } from './RequestDetail';
import { threadCodeFromDiff, threadCodeMap } from './thread-code';
import type { DiffFile, Message, Thread } from './env';
import { makeThread as threadFixture } from './test-fixtures';

afterEach(cleanup);

// A diff whose single hunk covers lines 8–12 of the new side; line 6 (below) is
// deliberately outside it, standing in for expanded context nothing shipped.
function diffFile(): DiffFile {
  return {
    path: 'src/foo.ts',
    oldPath: null,
    status: 'M',
    hunks: [
      {
        oldStart: 8,
        oldCount: 3,
        newStart: 8,
        newCount: 5,
        header: '@@ -8,3 +8,5 @@',
        lines: [
          { type: 'context', oldNo: 8, newNo: 8, text: 'function greet(name: string) {' },
          { type: 'add', oldNo: null, newNo: 9, text: "  const who = name || 'world';" },
          { type: 'add', oldNo: null, newNo: 10, text: '  return `hello ${who}`;' },
          { type: 'del', oldNo: 9, newNo: null, text: '  return "hello";' },
          { type: 'context', oldNo: 10, newNo: 11, text: '}' },
          { type: 'context', oldNo: 11, newNo: 12, text: '' },
        ],
      },
    ],
  };
}

// The shared fixture plus this suite's own starting point: a submitted thread
// on lines 9–10 with one comment. Built on makeThread rather than a second
// literal so a new thread column fails in test-fixtures.ts once instead of
// drifting across suites.
function thread(overrides: Partial<Thread> = {}): Thread {
  return threadFixture({
    anchor_commit: 'abc1234',
    anchor_line: 10,
    anchor_start_line: 9,
    display_line: 10,
    comments: [
      { id: 'c1', author: 'human', body: 'inline the fallback', linked_commits: null, created_at: 0 },
    ],
    ...overrides,
  });
}

function reviewMsg(threadIds: string[]): Message {
  return {
    id: 'm1',
    task_id: 't1',
    author: 'human',
    kind: 'review',
    body: '',
    payload: JSON.stringify({ threadIds }),
    turn_id: null,
    created_at: 0,
  };
}

function installApi(readSourceFile = vi.fn()) {
  const api = {
    readSourceFile,
    deleteThread: vi.fn(),
    setThreadStatus: vi.fn(),
    replyToThread: vi.fn(),
    createTaskFromSuggestion: vi.fn(),
    setTaskSuggestionDismissed: vi.fn(),
    openTaskWindow: vi.fn(),
  };
  (window as unknown as { api: typeof api }).api = api;
  return api;
}

function renderCard(t: Thread, files: DiffFile[]): void {
  render(
    <MessageCard
      msg={reviewMsg([t.id])}
      threads={[t]}
      threadCode={threadCodeMap(files, [t])}
      previews={[]}
      suggestions={[]}
      taskId="t1"
      readOnly={false}
      onOpenFiles={() => {}}
    />,
  );
}

describe('threadCodeFromDiff', () => {
  it('cuts a RIGHT-side range out of the diff, following the migrated line', () => {
    expect(threadCodeFromDiff([diffFile()], thread())).toMatchObject({
      startLine: 9,
      lines: ["  const who = name || 'world';", '  return `hello ${who}`;'],
    });
    // display_line, not anchor_line, is what the range rides on (the diff shown
    // is the head's) — a thread migrated two lines down reads two lines down.
    expect(threadCodeFromDiff([diffFile()], thread({ anchor_line: 8, anchor_start_line: 7, display_line: 10 })))
      .toMatchObject({ startLine: 9, lines: ["  const who = name || 'world';", '  return `hello ${who}`;'] });
  });

  it('reads the old side for a LEFT anchor, off its immutable line', () => {
    expect(
      threadCodeFromDiff([diffFile()], thread({ anchor_side: 'LEFT', anchor_line: 9, anchor_start_line: null, display_line: 99 })),
    ).toMatchObject({ startLine: 9, lines: ['  return "hello";'] });
  });

  it('highlights against the whole hunk, so a range inside a string stays a string', () => {
    // Lines 9–10 are the middle of a template literal opened on line 8: on their
    // own hljs would tokenise `export`/`in` as code, in context they are string.
    const templated: DiffFile = {
      path: 'src/foo.ts',
      oldPath: null,
      status: 'M',
      hunks: [
        {
          oldStart: 8,
          oldCount: 4,
          newStart: 8,
          newCount: 4,
          header: '@@ -8,4 +8,4 @@',
          lines: [
            { type: 'context', oldNo: 8, newNo: 8, text: 'const help = `' },
            { type: 'add', oldNo: null, newNo: 9, text: '  export FOO=1 in the environment' },
            { type: 'add', oldNo: null, newNo: 10, text: '  then re-run for the new value' },
            { type: 'context', oldNo: 9, newNo: 11, text: '`;' },
          ],
        },
      ],
    };
    const inContext = threadCodeFromDiff([templated], thread({ anchor_start_line: 9, anchor_line: 10, display_line: 10 }))!;
    expect(inContext.html.join('')).toContain('hljs-string');
    expect(inContext.html.join('')).not.toContain('hljs-keyword');
  });

  it('gives up on a range the diff only half-covers rather than misnumbering it', () => {
    expect(threadCodeFromDiff([diffFile()], thread({ anchor_line: 9, anchor_start_line: 6, display_line: 9 }))).toBeNull();
    expect(threadCodeFromDiff([], thread())).toBeNull();
  });
});

describe('a review comment in the conversation', () => {
  beforeEach(() => installApi());

  it('shows the commented code, syntax-highlighted, under its file/line header', () => {
    renderCard(thread(), [diffFile()]);
    // The location header is still there…
    expect(screen.getByText('src/foo.ts')).toBeTruthy();
    expect(document.querySelector('.convo-loc')!.textContent).toContain('lines 9–10');
    // …and now the code itself, on its real line numbers.
    const snippet = document.querySelector('.convo-snippet')!;
    expect(snippet).toBeTruthy();
    const rows = snippet.querySelectorAll('tr.row');
    expect([...rows].map((r) => r.querySelector('td.ln')!.textContent)).toEqual(['9', '10']);
    expect(snippet.textContent).toContain('return `hello ${who}`;');
    // highlightAllLines ran over it — tokens, not a plain text node.
    expect(snippet.querySelector('.linetext span')).toBeTruthy();
  });

  it('clips a long range until asked for the rest, so one comment is not a whole file', async () => {
    const long: DiffFile = {
      path: 'src/foo.ts',
      oldPath: null,
      status: 'M',
      hunks: [
        {
          oldStart: 1,
          oldCount: 30,
          newStart: 1,
          newCount: 30,
          header: '@@ -1,30 +1,30 @@',
          lines: Array.from({ length: 30 }, (_, i) => ({
            type: 'context' as const,
            oldNo: i + 1,
            newNo: i + 1,
            text: `const v${i + 1} = ${i + 1};`,
          })),
        },
      ],
    };
    renderCard(thread({ anchor_start_line: 1, anchor_line: 30, display_line: 30 }), [long]);
    expect(document.querySelectorAll('.convo-snippet tr.row')).toHaveLength(16);
    await userEvent.click(screen.getByRole('button', { name: 'Show all 30 lines' }));
    expect(document.querySelectorAll('.convo-snippet tr.row')).toHaveLength(30);
  });

  it('falls back to reading the task clone when the diff has no such lines', async () => {
    // Read with a lead-in above the range (here clamped at line 1) for grammar
    // context; only the range itself is shown.
    const api = installApi(
      vi.fn().mockResolvedValue({
        path: 'src/foo.ts',
        fromLine: 1,
        lines: ['// lead-in', '', '', '', '', 'const a = 1;'],
        totalLines: 20,
      }),
    );
    renderCard(thread({ anchor_line: 6, anchor_start_line: null, display_line: 6 }), [diffFile()]);
    await waitFor(() => expect(api.readSourceFile).toHaveBeenCalledWith({ kind: 'task', taskId: 't1' }, 'src/foo.ts', 1, 6));
    await waitFor(() => expect(document.querySelector('.convo-snippet')!.textContent).toContain('const a = 1;'));
    const rows = document.querySelectorAll('.convo-snippet tr.row');
    expect(rows).toHaveLength(1);
    expect(rows[0].querySelector('td.ln')!.textContent).toBe('6');
    expect(document.querySelector('.convo-snippet')!.textContent).not.toContain('lead-in');
  });

  it('collapses the snippet with a resolved thread and brings it back when expanded', async () => {
    renderCard(thread({ status: 'resolved' }), [diffFile()]);
    // Resolved threads collapse to their summary bar — the code goes with them.
    expect(document.querySelector('.convo-snippet')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /Show resolved/ }));
    expect(document.querySelector('.convo-snippet')!.textContent).toContain('return `hello ${who}`;');
    await userEvent.click(screen.getByTitle('Collapse'));
    expect(document.querySelector('.convo-snippet')).toBeNull();
  });

  it('keeps just the header when neither the diff nor the clone can supply the code', async () => {
    const api = installApi(vi.fn().mockRejectedValue(new Error('path escapes clone')));
    renderCard(thread({ anchor_side: 'LEFT', anchor_line: 400, anchor_start_line: null }), [diffFile()]);
    expect(screen.getByText('src/foo.ts')).toBeTruthy();
    expect(document.querySelector('.convo-snippet')).toBeNull();
    expect(api.readSourceFile).not.toHaveBeenCalled(); // a LEFT (base) line isn't in the clone
  });
});
