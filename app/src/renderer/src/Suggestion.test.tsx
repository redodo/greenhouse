import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mdToHtml } from './markdown';
import ReviewView, { ThreadCard } from './ReviewView';
import { makeComment, makeReviewOf, makeThread as threadFixture } from './test-fixtures';
import { threadCodeFromDiff, rangeCodeFromDiff } from './thread-code';
import { highlightAllLines } from './highlight';
import { appendSuggestion, hasSuggestion } from './suggestion';
import type { DiffFile, Thread } from './env';

afterEach(cleanup);

// One hunk covering new-side lines 8–12; line 20 is deliberately outside it,
// standing in for a range in expanded context the diff never shipped.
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
          { type: 'context', oldNo: 8, newNo: 8, text: 'function greet(name) {' },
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

// The shared fixture plus this suite's own starting point: a submitted thread on
// lines 9–10 with one comment. Built on makeThread rather than a second literal
// so a new thread column fails in test-fixtures.ts once instead of drifting
// across suites.
function thread(overrides: Partial<Thread> = {}): Thread {
  return threadFixture({
    anchor_commit: 'abc1234',
    anchor_line: 10,
    anchor_start_line: 9,
    display_line: 10,
    comments: [makeComment({ body: 'x' })],
    ...overrides,
  });
}

describe('suggestion blocks (the convention)', () => {
  it('pre-fills a fenced block with the commented range, appended to the note', () => {
    const base = rangeCodeFromDiff(diffFile(), 'RIGHT', 9, 10)!;
    expect(base.lines).toEqual(["  const who = name || 'world';", '  return `hello ${who}`;']);
    // Highlighted in hunk context, so the same lines carry the same colours the
    // diff gave them (thread-code.tsx) — that HTML is the diff's `del` side.
    expect(base.html[0]).toContain('hljs-');
    expect(appendSuggestion('use the fallback', base.lines)).toBe(
      'use the fallback\n\n```suggestion\n' +
        "  const who = name || 'world';\n  return `hello ${who}`;\n```\n",
    );
  });

  it('offers no pre-fill for a range the diff does not carry every line of', () => {
    expect(rangeCodeFromDiff(diffFile(), 'RIGHT', 9, 20)).toBeNull();
    expect(rangeCodeFromDiff(diffFile(), 'LEFT', 9, 9)!.lines).toEqual(['  return "hello";']);
  });

  it('only recognizes a fence whose info-string is exactly `suggestion`', () => {
    expect(hasSuggestion('```suggestion\nx\n```')).toBe(true);
    expect(hasSuggestion('```js\nx\n```')).toBe(false);
    expect(hasSuggestion('a `suggestion` in prose')).toBe(false);
  });

  it('renders as a two-side diff against the commented lines, not a code block', () => {
    const base = threadCodeFromDiff([diffFile()], thread())!;
    const html = mdToHtml('```suggestion\n  const who = name ?? "world";\n```', {
      suggestBase: { lines: base.lines, html: base.html, lang: 'typescript' },
    });
    expect(html).toContain('md-suggestion');
    expect(html).not.toContain('<pre>');
    expect(html).toContain('Suggested change');
    // both sides present (syntax-highlighted, hence the tag-stripped compare)…
    const text = html.replace(/<[^>]*>/g, '');
    expect(text).toContain('name || &#x27;world&#x27;;');
    expect(text).toContain('name ?? &quot;world&quot;;');
    // …and only the characters that changed carry word-diff emphasis
    expect(html).toContain('<span class="diff-word-del">|| <span class="hljs-string">');
    expect(html).toContain('<span class="diff-word-add">?? <span class="hljs-string">');
  });

  it('emphasises every changed character, not just the first token of the run', () => {
    // Prose whose replacement starts on a word hljs happens to tokenise ('You'
    // reads as a type reference): the emphasis has to run to the end of the
    // changed characters even though it leaves that token.
    const lines = ['reports `Electron uninstall`. Once, after'];
    const html = mdToHtml('```suggestion\nreports `Electron uninstall`. You must run once, after\n```', {
      suggestBase: { lines, html: highlightAllLines(lines.join('\n'), 'markdown'), lang: 'markdown' },
    });
    const emphasised = (cls: string) =>
      [...html.matchAll(new RegExp(`<span class="${cls}[^"]*">(.*?)</span>`, 'g'))]
        .map((m) => m[1].replace(/<[^>]*>/g, ''))
        .join('');
    expect(emphasised('diff-word-del')).toBe('O');
    expect(emphasised('diff-word-add')).toBe('You must run o');
  });

  it('still renders the proposed side when the commented lines are unavailable', () => {
    const html = mdToHtml('```suggestion\nlet x = 1;\n```');
    expect(html).toContain('md-suggestion');
    expect(html).toContain('let x = 1;');
    expect(html).not.toContain('diff-word-del');
  });
});

describe('ThreadCard suggestion rendering', () => {
  beforeEach(() => {
    (window as unknown as { api: unknown }).api = {
      replyToThread: vi.fn().mockResolvedValue(undefined),
      setThreadStatus: vi.fn().mockResolvedValue(undefined),
      deleteThread: vi.fn().mockResolvedValue(undefined),
      openTaskWindow: vi.fn(),
    };
  });

  // The same card renders in the diff thread and in the conversation timeline,
  // so wiring the base through it covers both surfaces.
  it('diffs a comment’s suggestion against the thread’s own lines', () => {
    const t = thread({
      comments: [
        {
          id: 'c1',
          author: 'human',
          body: 'rather:\n\n```suggestion\n  const who = name ?? "world";\n```',
          linked_commits: null,
          created_at: 0,
        },
      ],
    });
    const { container } = render(
      <ThreadCard
        thread={t}
        taskId="t1"
        onReload={() => {}}
        readOnly
        code={threadCodeFromDiff([diffFile()], t)}
      />,
    );
    const block = container.querySelector('.md-suggestion');
    expect(block).not.toBeNull();
    expect(block!.querySelectorAll('tr.del').length).toBe(2); // the commented lines
    expect(block!.querySelectorAll('tr.add').length).toBe(1); // the replacement
    expect(screen.getByText(/Suggested change/i)).toBeTruthy();
  });
});

describe('the composer button', () => {
  beforeEach(() => {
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
    Element.prototype.scrollIntoView = vi.fn();
    (window as unknown as { api: unknown }).api = {
      getReview: vi.fn().mockResolvedValue(makeReviewOf([diffFile()])),
      getDiffContext: vi.fn().mockResolvedValue({ lines: [] }),
      getConfig: vi.fn().mockResolvedValue({ settings: {} }),
      onEvent: vi.fn().mockReturnValue(() => {}),
      listSideQuestions: vi.fn().mockResolvedValue([]),
    };
    localStorage.clear();
  });

  it('inserts a block pre-filled with the line being commented on', async () => {
    const user = userEvent.setup();
    render(
      <ReviewView source={{ kind: 'task', taskId: "t1" }} tab="files" view="ALL" setView={() => {}} onOpenCommit={() => {}} />,
    );
    await screen.findByText('src/foo.ts');
    // The composer opens on mousedown-then-window-mouseup (the drag-select
    // gesture), which a plain click can't reproduce. The first + is line 8.
    fireEvent.mouseDown(document.querySelector('.add-comment') as HTMLElement);
    await act(async () => {
      fireEvent.mouseUp(window);
    });
    // Icon-only on the format toolbar now, so the tooltip is its whole label.
    await user.click(await screen.findByRole('button', { name: /Suggest a change/ }));
    expect((document.querySelector('.composer .rich-input') as HTMLElement).textContent).toContain(
      '```suggestion',
    );
    expect((document.querySelector('.composer .rich-input') as HTMLElement).textContent).toContain(
      'function greet(name) {',
    );

    // Preview renders it the way the posted comment will: a two-side diff
    // against the commented line, not the proposed side alone.
    await user.click(screen.getByRole('tab', { name: 'Preview' }));
    const block = document.querySelector('.composer .cb-preview .md-suggestion') as HTMLElement;
    expect(block).not.toBeNull();
    expect(block.querySelectorAll('tr.del').length).toBe(1);
    expect(block.querySelectorAll('tr.add').length).toBe(1);
  });
});
