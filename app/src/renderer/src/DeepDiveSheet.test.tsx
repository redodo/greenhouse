import React from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { selectionInCode } from './lsp-peek';
import SheetStack from './sheet-stack';
import { renderSheetMarkdown } from './markdown';
import type { LspTarget } from './sheets';
import type { SideQuestion } from './env';

// "Deep dive: ask the agent about this" (design/review-view.md §7): select code
// in a peek snippet → a floating button → a chat sheet stacked on the peek.
// The selection half is tested against a real rendered snippet (jsdom does
// implement Range/Selection well enough for the text extraction, which is the
// part with actual logic); the chat half against the stubbed IPC surface.

const FILE_LINES = [
  'function greet(name) {',
  '  // say hello to the caller',
  '  return `hi ${name}`;',
  '}',
  '',
];

// A definition to peek, so the sheet renders the (expanded-by-default) snippet
// the selection gesture then happens in.
const DEFINITION = {
  status: 'ok',
  kind: 'definition',
  locations: [{ path: 'src/greet.js', line: 3, character: 9, preview: FILE_LINES[2] }],
};

function installApi(overrides: Record<string, unknown> = {}) {
  const api = {
    lspQuery: vi.fn().mockImplementation(async (_t: string, p: { kind: string }) =>
      p.kind === 'definition' ? DEFINITION : { status: 'ok', kind: p.kind, locations: [] },
    ),
    readSourceFile: vi.fn().mockImplementation(async (_t: string, _f: string, from = 1, count = 5) => ({
      path: 'src/greet.js',
      fromLine: from,
      lines: FILE_LINES.slice(from - 1, from - 1 + count),
      totalLines: FILE_LINES.length,
    })),
    listSideQuestions: vi.fn().mockResolvedValue([]),
    askSideQuestion: vi.fn().mockResolvedValue({ questionId: 'q1', turnId: 't1' }),
    onEvent: vi.fn().mockReturnValue(() => {}),
    ...overrides,
  };
  (window as unknown as { api: typeof api }).api = api;
  return api;
}

// jsdom has no layout, so a Range can't measure itself and nothing scrolls —
// the ask button only needs somewhere to float, so give it a fixed box.
beforeAll(() => {
  Range.prototype.getBoundingClientRect = () =>
    ({ left: 100, top: 40, right: 300, bottom: 56, width: 200, height: 16, x: 100, y: 40, toJSON: () => ({}) }) as DOMRect;
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.scrollTo = vi.fn(); // jsdom has none; the chat follows new turns with it
});

afterEach(() => {
  document.getSelection()?.removeAllRanges();
});

const target: LspTarget = {
  file: 'src/greet.js',
  word: 'greet',
  line: 3,
  character: 9,
};

// A line's rendered code text is syntax-highlighted, so a character column
// lands in whichever of its several text nodes covers it.
function pointAt(root: HTMLElement, line: number, col: number): [Node, number] {
  const span = root.querySelector(`tr[data-ln="${line}"] .linetext`) as HTMLElement;
  const walker = document.createTreeWalker(span, NodeFilter.SHOW_TEXT);
  let acc = 0;
  let node: Node | null;
  let last: Node = span;
  while ((node = walker.nextNode())) {
    const len = node.textContent!.length;
    if (col <= acc + len) return [node, col - acc];
    acc += len;
    last = node;
  }
  return [last, last === span ? 0 : last.textContent!.length];
}

// Select from `fromLine`/`fromCol` to `toLine`/`toCol` across the rendered
// snippet's line texts, the way a drag would.
function selectLines(root: HTMLElement, fromLine: number, fromCol: number, toLine: number, toCol: number): void {
  const range = document.createRange();
  range.setStart(...pointAt(root, fromLine, fromCol));
  range.setEnd(...pointAt(root, toLine, toCol));
  const sel = document.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
}

// The peek's Definition section is expanded by default, so its snippet is the
// one selected in. Waiting on the *whole* window matters: the snippet first
// renders a one-line fallback (the location preview) before the file read
// lands, and that alone would satisfy a "has any row" wait.
async function snippetWindow(): Promise<HTMLElement> {
  await waitFor(() => expect(document.querySelectorAll('.lsp-snippet tr[data-ln]').length).toBe(5));
  return document.querySelector('.lsp-snippet') as HTMLElement;
}

async function openPeek(): Promise<HTMLElement> {
  render(
    <SheetStack
      initial={{ kind: 'peek', target, source: { kind: 'task', taskId: 'task-1' } }}
      onClose={() => {}}
      renderMarkdown={renderSheetMarkdown}
    />,
  );
  return snippetWindow();
}

// mouseup schedules the selection read a tick later (a mouseup that collapses a
// selection still reports the old one synchronously), so let that timer run.
async function endSelectionGesture(root: HTMLElement): Promise<void> {
  fireEvent.mouseUp(root);
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

describe('selectionInCode', () => {
  it('reads only the code text, not the line-number gutter', async () => {
    installApi();
    const root = await openPeek();
    // whole of line 2 and the first 8 chars of line 3
    selectLines(root, 2, 0, 3, 8);

    const picked = selectionInCode(root, document.getSelection());
    expect(picked).toEqual({
      startLine: 2,
      endLine: 3,
      text: '  // say hello to the caller\n  return',
      ranges: [
        { line: 2, start: 0, end: 28 },
        { line: 3, start: 0, end: 8 },
      ],
    });
    // the gutter digits the raw DOM selection would have swept up
    expect(picked!.text).not.toContain('2');
  });

  it('ignores a collapsed selection and one that is pure whitespace', async () => {
    installApi();
    const root = await openPeek();
    expect(selectionInCode(root, document.getSelection())).toBeNull(); // nothing selected
    selectLines(root, 3, 0, 3, 2); // the line's leading indent only
    expect(selectionInCode(root, document.getSelection())).toBeNull();
  });

  it('ignores a selection that started outside the snippet', async () => {
    installApi();
    const root = await openPeek();
    const outside = document.querySelector('.sheet-head') as HTMLElement;
    const range = document.createRange();
    range.selectNodeContents(outside);
    const sel = document.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
    expect(selectionInCode(root, sel)).toBeNull();
  });
});

describe('deep-dive ask button', () => {
  it('appears under a selection and opens a chat sheet stacked on the peek', async () => {
    const api = installApi();
    const root = await openPeek();
    expect(document.querySelector('.dd-ask-btn')).toBeNull();

    selectLines(root, 2, 0, 2, 28);
    await endSelectionGesture(root);

    const btn = await screen.findByRole('button', { name: 'Deep dive: Ask agent about this' });
    await userEvent.click(btn);

    // Stacked on top of the peek, not replacing it.
    await waitFor(() => expect(document.querySelectorAll('.sheet-panel.sheet-peek').length).toBe(2));
    expect(screen.getByText('Agent deep dive')).toBeTruthy();
    // the sheet is headed by what's being asked about
    expect(document.querySelectorAll('.sheet-loc')[1]?.textContent).toBe('src/greet.js:2');
    // The chat for this anchor is looked up, not created — nothing is asked
    // until the human actually sends something.
    expect(api.listSideQuestions).toHaveBeenCalledWith('task-1');
    expect(api.askSideQuestion).not.toHaveBeenCalled();
    // and the button is gone once it has done its job
    expect(document.querySelector('.dd-ask-btn')).toBeNull();
  });

  it('is not offered when there is no agent behind the peek (Codebase tab)', async () => {
    installApi({
      lspQueryCodebase: vi.fn().mockImplementation(async (_p: string, _r: unknown, p: { kind: string }) =>
        p.kind === 'definition' ? DEFINITION : { status: 'ok', kind: p.kind, locations: [] },
      ),
      readCodebaseFileLines: vi.fn().mockImplementation(async (_p: string, _r: unknown, _f: string, from = 1, count = 5) => ({
        path: 'src/greet.js',
        fromLine: from,
        lines: FILE_LINES.slice(from - 1, from - 1 + count),
        totalLines: FILE_LINES.length,
      })),
    });
    render(
      <SheetStack
        initial={{ kind: 'peek', target, source: { kind: 'codebase', projectId: 'p1', revision: null } }}
        onClose={() => {}}
        renderMarkdown={renderSheetMarkdown}
      />,
    );
    const root = await snippetWindow();
    selectLines(root, 2, 0, 2, 28);
    await endSelectionGesture(root);
    expect(document.querySelector('.dd-ask-btn')).toBeNull();
    // The string search is still offered: it's a grep over whichever tree the
    // snippet came from, and needs no agent.
    expect(document.querySelector('.dd-search-btn')).toBeTruthy();
  });
});

describe('deep-dive chat', () => {
  const question = (messages: SideQuestion['messages']): SideQuestion => ({
    id: 'q1',
    task_id: 'task-1',
    file: 'src/greet.js',
    start_line: 2,
    end_line: 2,
    snippet: '  // say hello to the caller',
    head_commit: 'abc1234',
    created_at: 1,
    updated_at: 2,
    messages,
  });

  async function openChat(api: ReturnType<typeof installApi>): Promise<void> {
    const root = await openPeek();
    selectLines(root, 2, 0, 2, 28);
    await endSelectionGesture(root);
    await userEvent.click(await screen.findByRole('button', { name: 'Deep dive: Ask agent about this' }));
    await waitFor(() => expect(api.listSideQuestions).toHaveBeenCalled());
  }

  it('sends the question anchored to the selection, then waits on the agent', async () => {
    const api = installApi();
    await openChat(api);

    await userEvent.click(screen.getByRole('textbox', { name: 'Ask the agent about this…' }));
    await userEvent.keyboard('why a template literal here?');
    // Sending re-reads the chat, which by then holds the human's message.
    api.listSideQuestions.mockResolvedValue([
      question([{ id: 'm1', author: 'human', body: 'why a template literal here?', turn_id: 't1', created_at: 3 }]),
    ]);
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));

    expect(api.askSideQuestion).toHaveBeenCalledWith({
      taskId: 'task-1',
      questionId: undefined,
      file: 'src/greet.js',
      startLine: 2,
      endLine: 2,
      snippet: '  // say hello to the caller',
      body: 'why a template literal here?',
    });
    await waitFor(() => expect(document.querySelector('.dd-msg.pending')?.textContent).toContain('Thinking…'));
  });

  it('shows the agent answer when the orchestrator says the question changed', async () => {
    let fire: ((evt: { name: string; data: unknown }) => void) | null = null;
    const api = installApi({
      onEvent: vi.fn().mockImplementation((cb: (evt: { name: string; data: unknown }) => void) => {
        fire = cb;
        return () => {};
      }),
    });
    api.listSideQuestions.mockResolvedValue([
      question([{ id: 'm1', author: 'human', body: 'why?', turn_id: 't1', created_at: 3 }]),
    ]);
    await openChat(api);
    await waitFor(() => expect(document.querySelector('.dd-msg.pending')).toBeTruthy());

    api.listSideQuestions.mockResolvedValue([
      question([
        { id: 'm1', author: 'human', body: 'why?', turn_id: 't1', created_at: 3 },
        { id: 'm2', author: 'agent', body: 'Because it interpolates `name`.', turn_id: 't1', created_at: 4 },
      ]),
    ]);
    act(() => fire!({ name: 'side_question:updated', data: { taskId: 'task-1', questionId: 'q1' } }));

    await waitFor(() => expect(screen.getByText(/Because it interpolates/)).toBeTruthy());
    expect(document.querySelector('.dd-msg.pending')).toBeNull();
  });

  it('reopens the existing chat when the same lines are selected again, and follows up on it', async () => {
    const api = installApi();
    api.listSideQuestions.mockResolvedValue([
      question([
        { id: 'm1', author: 'human', body: 'why?', turn_id: 't1', created_at: 3 },
        { id: 'm2', author: 'agent', body: 'Because it interpolates.', turn_id: 't1', created_at: 4 },
      ]),
    ]);
    await openChat(api);
    await waitFor(() => expect(screen.getByText('Because it interpolates.')).toBeTruthy());

    await userEvent.click(screen.getByRole('textbox', { name: /^Reply…/ }));
    await userEvent.keyboard('got it, thanks');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    // Continues q1 rather than forking a second chat on the same anchor.
    expect(api.askSideQuestion).toHaveBeenCalledWith(expect.objectContaining({ questionId: 'q1' }));
  });

  // The composer takes the first Escape for itself (richtext.tsx), so the
  // keystroke that steps out of a half-written question leaves the question
  // where it is; the sheet behind it answers the press after that.
  it('leaves the composer on the first Escape and the sheet on the second', async () => {
    const api = installApi();
    await openChat(api);

    await userEvent.click(screen.getByRole('textbox', { name: 'Ask the agent about this…' }));
    await userEvent.keyboard('half a question');
    await userEvent.keyboard('{Escape}');

    expect(screen.getByText('Agent deep dive'), 'the chat is still up').toBeTruthy();
    expect(document.querySelector('.rich-input')?.textContent).toBe('half a question');

    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByText('Agent deep dive')).toBeNull());
  });

  it('surfaces a refusal from the orchestrator instead of silently doing nothing', async () => {
    const api = installApi({
      askSideQuestion: vi
        .fn()
        .mockRejectedValue(new Error("Error invoking remote method 'x': Error: this request's agent is no longer running (MERGED)")),
    });
    await openChat(api);
    await userEvent.click(screen.getByRole('textbox', { name: 'Ask the agent about this…' }));
    await userEvent.keyboard('what is this?');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(document.querySelector('.dd-error')?.textContent).toBe(
        "this request's agent is no longer running (MERGED)",
      ),
    );
  });
});

// An answer is agent-authored Markdown like any other, so it can reference a doc
// the way a review reply does (the orchestrator rewrites the link to
// `repo-file://` on the way in) — and being rendered inside the stack, that
// reference opens *on* the stack rather than portaling a second scrim over it
// (design/side-sheets.md).
describe('a doc reference in the agent answer', () => {
  it('stacks the doc on the same trail instead of opening its own scrim', async () => {
    const url = `repo-file://proj1/${'abc1234'}/${encodeURIComponent('design/notes.md')}`;
    const api = installApi({
      readCodebaseFile: vi.fn().mockResolvedValue({
        path: 'design/notes.md',
        size: 8,
        truncated: false,
        binary: false,
        content: '# Plan\n',
      }),
      listCodebaseRevisions: vi.fn().mockResolvedValue({ branches: [], currentBranch: null }),
      listSideQuestions: vi.fn().mockResolvedValue([
        {
          id: 'q1',
          task_id: 'task-1',
          file: 'src/greet.js',
          start_line: 2,
          end_line: 2,
          snippet: '  // say hello to the caller',
          head_commit: 'abc1234',
          created_at: 1,
          updated_at: 2,
          messages: [
            { id: 'm1', author: 'human', body: 'why?', turn_id: 't1', created_at: 3 },
            { id: 'm2', author: 'agent', body: `Because of [the plan](${url}).`, turn_id: 't1', created_at: 4 },
          ],
        },
      ]),
    });
    const root = await openPeek();
    selectLines(root, 2, 0, 2, 28);
    await endSelectionGesture(root);
    await userEvent.click(await screen.findByRole('button', { name: 'Deep dive: Ask agent about this' }));
    await waitFor(() => expect(screen.getByText('the plan')).toBeTruthy());

    await userEvent.click(screen.getByText('the plan'));

    // Three sheets on ONE scrim: the peek, the chat, and the doc.
    await waitFor(() => expect(document.querySelector('.sheet-panel.sheet-file')).toBeTruthy());
    expect(document.querySelectorAll('.sheet-panel').length).toBe(3);
    expect(document.querySelectorAll('.sheet-scrim').length).toBe(1);
    expect((api as unknown as { readCodebaseFile: ReturnType<typeof vi.fn> }).readCodebaseFile).toHaveBeenCalledWith(
      'proj1',
      'design/notes.md',
      'abc1234',
    );
  });
});
