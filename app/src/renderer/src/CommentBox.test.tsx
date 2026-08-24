import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React, { useState } from 'react';
import CommentBox from './comment-box';
import { useAttachments } from './attachments';

// The compose box's chrome (comment-box.tsx): the Write/Preview split and the
// icon-only format toolbar. What's pinned here is that the two halves stay two
// halves — Write shows the Markdown source, markers and all, and only Preview
// renders it — that the buttons write those markers as literal characters, and
// the two things an icon-only bar has to get right: every button says what it is
// to a screen reader, and none of them is live while you're reading the preview.

function Box(props: { initial?: string; suggestion?: string[] }): React.ReactElement {
  const [value, setValue] = useState(props.initial ?? '');
  return (
    <CommentBox
      value={value}
      onChange={setValue}
      attach={useAttachments()}
      suggestBase={
        props.suggestion
          ? { lines: props.suggestion, html: props.suggestion, lang: 'typescript' }
          : null
      }
      placeholder="Leave a comment"
    />
  );
}

const editor = () => document.querySelector('.rich-input') as HTMLElement;
const tool = (id: string) => document.querySelector(`.cb-tool[data-tool="${id}"]`) as HTMLElement;
const tab = (name: 'Write' | 'Preview') => screen.getByRole('tab', { name });

// jsdom implements neither execCommand nor a live editing host, so the DOM-level
// commands are pinned by what they *ask the editor to do* — which is the whole
// contract between the toolbar and richtext.tsx.
let exec: ReturnType<typeof vi.fn>;

// Put the caret somewhere in the editor: every command needs a selection to
// find the caret's line, or the run to mark, from. Focused first because that is
// the only state a selection can exist in — and because jsdom's focus() clears
// the document selection, where a browser focusing an already-focused element
// does nothing.
function selectIn(el: HTMLElement, start: number, end = start): void {
  el.focus();
  const r = document.createRange();
  r.setStart(el.firstChild ?? el, start);
  r.setEnd(el.firstChild ?? el, end);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(r);
}
const caretIn = (el: HTMLElement, offset = 0): void => selectIn(el, offset);

beforeEach(() => {
  exec = vi.fn().mockReturnValue(true);
  (document as unknown as { execCommand: unknown }).execCommand = exec;
  (window as unknown as { api: unknown }).api = {
    resolveRequestRefs: vi.fn().mockResolvedValue({}),
  };
});

describe('the compose box toolbar', () => {
  it('is icon-only, and every button still says what it is', () => {
    render(<Box />);
    const tools = Array.from(document.querySelectorAll('.cb-tool'));
    expect(tools.length).toBeGreaterThan(8);
    for (const t of tools) {
      expect(t.textContent, `${t.getAttribute('data-tool')} has a text label`).toBe('');
      expect(t.getAttribute('aria-label'), `${t.getAttribute('data-tool')} is unnamed`).toBeTruthy();
      // The tooltip and the accessible name are the same words, deliberately.
      expect(t.getAttribute('title')).toBe(t.getAttribute('aria-label'));
    }
  });

  it('names the platform’s own modifier in the shortcut hints', () => {
    render(<Box />);
    // navigator.platform is not a Mac under jsdom, so these read Ctrl (see
    // shortkey-list.ts's MAC).
    expect(tool('bold').getAttribute('title')).toBe('Bold (Ctrl+B)');
    expect(tool('code').getAttribute('title')).toBe('Code (Ctrl+Shift+C)');
  });

  it('writes the inline formats as their literal Markdown markers', async () => {
    const user = userEvent.setup();
    render(<Box initial="hello world" />);
    // Nothing selected: an empty pair to type into.
    caretIn(editor(), 5);
    await user.click(tool('bold'));
    expect(exec).toHaveBeenCalledWith('insertText', false, '****');
    await user.click(tool('italic'));
    expect(exec).toHaveBeenCalledWith('insertText', false, '**');
    await user.click(tool('strikethrough'));
    expect(exec).toHaveBeenCalledWith('insertText', false, '~~~~');
    await user.click(tool('code'));
    expect(exec).toHaveBeenCalledWith('insertText', false, '``');
  });

  it('wraps a selection in the markers', async () => {
    const user = userEvent.setup();
    render(<Box initial="hello world" />);
    selectIn(editor(), 6, 11); // "world"
    await user.click(tool('bold'));
    expect(exec).toHaveBeenLastCalledWith('insertText', false, '**world**');
  });

  it('takes them off a selection that already carries them', async () => {
    const user = userEvent.setup();
    render(<Box initial="hello **world**" />);
    selectIn(editor(), 6, 15); // "**world**" — what the wrap above leaves selected
    await user.click(tool('bold'));
    expect(exec).toHaveBeenLastCalledWith('insertText', false, 'world');
  });

  it('puts a block marker at the start of the caret’s line', async () => {
    const user = userEvent.setup();
    render(<Box initial="a line" />);
    caretIn(editor(), 3); // mid-line: the marker still goes to its start
    await user.click(tool('bulleted-list'));
    expect(exec).toHaveBeenCalledWith('insertText', false, '- ');
    await user.click(tool('heading'));
    expect(exec).toHaveBeenCalledWith('insertText', false, '### ');
    await user.click(tool('task-list'));
    expect(exec).toHaveBeenCalledWith('insertText', false, '- [ ] ');
  });

  it('takes a marker back off the line that already has one', async () => {
    const user = userEvent.setup();
    render(<Box initial="- already a bullet" />);
    caretIn(editor(), 4);
    await user.click(tool('bulleted-list'));
    expect(exec).not.toHaveBeenCalledWith('insertText', false, '- ');
    // one forwardDelete per character of the marker
    expect(exec.mock.calls.filter((c) => c[0] === 'forwardDelete')).toHaveLength(2);
  });
});

// A quote, a list or a heading is usually a passage rather than a line, so every
// line-marker button works over the whole selection: it marks every line the
// selection reaches, and takes the marker back off all of them once they all have
// it. Quote is the one driven through each case here; the others share the code
// and are covered by the family test at the end.
describe('the line-marker buttons over a selection', () => {
  // The editor holds the first line as bare text and every later line as its own
  // <div> (markdownToHtml), so a line's text node is either the first child or
  // that div's own child.
  const lineNode = (el: HTMLElement, line: number): Node =>
    line === 0 ? el.childNodes[0] : el.childNodes[line].firstChild!;

  function selectLines(el: HTMLElement, from: number, to: number, endOffset = 1): void {
    el.focus();
    const r = document.createRange();
    r.setStart(lineNode(el, from), 0);
    r.setEnd(lineNode(el, to), endOffset);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(r);
  }
  const inserted = (marker: string) =>
    exec.mock.calls.filter((c) => c[0] === 'insertText' && c[2] === marker).length;
  const deletes = () => exec.mock.calls.filter((c) => c[0] === 'forwardDelete').length;

  it('quotes every line the selection reaches', async () => {
    const user = userEvent.setup();
    render(<Box initial={'one\ntwo\nthree'} />);
    selectLines(editor(), 0, 2);
    await user.click(tool('quote'));
    expect(inserted('> ')).toBe(3);
  });

  it('leaves the lines outside the selection alone', async () => {
    const user = userEvent.setup();
    render(<Box initial={'one\ntwo\nthree'} />);
    selectLines(editor(), 1, 2);
    await user.click(tool('quote'));
    expect(inserted('> ')).toBe(2);
  });

  it('stops at the line before one the selection only just touches', async () => {
    const user = userEvent.setup();
    render(<Box initial={'one\ntwo\nthree'} />);
    selectLines(editor(), 0, 2, 0); // dragged as far as "three"'s first character
    await user.click(tool('quote'));
    expect(inserted('> ')).toBe(2);
  });

  it('unquotes a selection whose every line is already quoted', async () => {
    const user = userEvent.setup();
    render(<Box initial={'> one\n> two\n> three'} />);
    selectLines(editor(), 0, 2);
    await user.click(tool('quote'));
    expect(inserted('> ')).toBe(0);
    expect(deletes()).toBe(6); // two characters off each of the three lines
  });

  it('quotes the rest of a partly quoted selection, so the next press unquotes it all', async () => {
    const user = userEvent.setup();
    render(<Box initial={'> one\ntwo\n> three'} />);
    selectLines(editor(), 0, 2);
    await user.click(tool('quote'));
    expect(inserted('> ')).toBe(1); // only the line that lacked the marker
    expect(deletes()).toBe(0);
  });

  it('keeps the passage selected, so pressing it again takes the quote back off', async () => {
    const user = userEvent.setup();
    render(<Box initial={'one\ntwo\nthree'} />);
    selectLines(editor(), 0, 2, 5);
    await user.click(tool('quote'));
    const sel = window.getSelection()!;
    expect(sel.getRangeAt(0).collapsed).toBe(false);
    expect(sel.toString()).toContain('one');
    expect(sel.toString()).toContain('three');
  });

  it('works on the caret’s own line with nothing selected', async () => {
    const user = userEvent.setup();
    render(<Box initial={'one\ntwo'} />);
    caretIn(editor(), 1);
    await user.click(tool('quote'));
    expect(inserted('> ')).toBe(1);
  });

  it('marks the passage from every one of the buttons, not only Quote', async () => {
    const user = userEvent.setup();
    for (const [id, marker] of [
      ['heading', '### '],
      ['bulleted-list', '- '],
      ['task-list', '- [ ] '],
    ] as const) {
      exec.mockClear();
      const view = render(<Box initial={'one\ntwo\nthree'} />);
      selectLines(editor(), 0, 2);
      await user.click(tool(id));
      expect(inserted(marker), id).toBe(3);
      view.unmount();
    }
  });

  it('numbers a list up the selection, and takes any numbering back off', async () => {
    const user = userEvent.setup();
    render(<Box initial={'one\ntwo\nthree'} />);
    selectLines(editor(), 0, 2);
    await user.click(tool('numbered-list'));
    expect(inserted('1. ')).toBe(1);
    expect(inserted('2. ')).toBe(1);
    expect(inserted('3. ')).toBe(1);
  });

  it('unnumbers a list however it was numbered', async () => {
    const user = userEvent.setup();
    // Markdown lets every item read "1."; both spellings count as numbered, and
    // "10. " is four characters to take off rather than three.
    render(<Box initial={'1. one\n1. two\n10. three'} />);
    selectLines(editor(), 0, 2);
    await user.click(tool('numbered-list'));
    expect(exec.mock.calls.filter((c) => c[0] === 'insertText')).toHaveLength(0);
    expect(deletes()).toBe(3 + 3 + 4);
  });
});

describe('the Suggest change button', () => {
  it('is only offered where there are lines to suggest a change to', () => {
    render(<Box />);
    expect(tool('suggestion')).toBeNull();
  });

  it('is the leftmost tool, and fills a block with the range’s current lines', async () => {
    const user = userEvent.setup();
    render(<Box initial="off by one:" suggestion={['const a = 1;', 'const b = 2;']} />);
    expect(document.querySelector('.cb-tool')).toBe(tool('suggestion'));
    await user.click(tool('suggestion'));
    expect(editor().textContent).toContain('```suggestion');
    expect(editor().textContent).toContain('const a = 1;');
    expect(editor().textContent).toContain('off by one:');
  });
});

describe('the Write / Preview split', () => {
  it('shows the Markdown source under Write, markers and all', () => {
    render(<Box initial="Hello **world**" />);
    expect(editor().textContent).toBe('Hello **world**');
    // Not a WYSIWYG: the emphasis is text here, and rendered on the other tab.
    expect(editor().querySelector('b, strong, code')).toBeNull();
  });

  it('renders the draft with the same renderer a posted comment uses', async () => {
    const user = userEvent.setup();
    render(<Box initial={'**bold** and `code`\n\n- one\n- two'} />);
    await user.click(tab('Preview'));
    const preview = document.querySelector('.cb-preview') as HTMLElement;
    expect(preview.querySelector('strong')?.textContent).toBe('bold');
    expect(preview.querySelector('code')?.textContent).toBe('code');
    expect(preview.querySelectorAll('li')).toHaveLength(2);
  });

  it('previews a suggestion against the commented lines, dropping none of them', async () => {
    const user = userEvent.setup();
    render(
      <Box
        initial={'```suggestion\nconst a = 1;\n```'}
        suggestion={['const a = 1;', 'const b = 2;']}
      />,
    );
    await user.click(tab('Preview'));
    const preview = document.querySelector('.cb-preview') as HTMLElement;
    expect(preview.querySelector('.md-suggestion')).not.toBeNull();
    // Both replaced lines on the removed side — the whole point of a preview is
    // that it isn't a different render from the posted comment's.
    expect(preview.querySelectorAll('tr.del')).toHaveLength(2);
    expect(preview.querySelectorAll('tr.add')).toHaveLength(1);
  });

  it('keeps the editor mounted behind the preview, so the caret and undo survive', async () => {
    const user = userEvent.setup();
    render(<Box initial="a draft" />);
    const before = editor();
    await user.click(tab('Preview'));
    expect(editor()).toBe(before); // the same node, not a remount
    expect(editor().className).toContain('cb-hidden');
    await user.click(tab('Write'));
    expect(editor().className).not.toContain('cb-hidden');
  });

  it('has nothing to preview until something is written', async () => {
    const user = userEvent.setup();
    render(<Box />);
    await user.click(tab('Preview'));
    expect(document.querySelector('.cb-preview')?.textContent).toBe('Nothing to preview');
  });

  it('leaves no live format button while the preview is up', async () => {
    const user = userEvent.setup();
    render(<Box initial="text" suggestion={['a line']} />);
    await user.click(tab('Preview'));
    for (const t of Array.from(document.querySelectorAll('.cb-tool'))) {
      expect((t as HTMLButtonElement).disabled, `${t.getAttribute('data-tool')} is live`).toBe(true);
    }
  });
});

// The bar is painted above the editor but written after it (comment-box.tsx,
// `.cb-bar { order: -1 }` in styles.css), because sequential focus follows the
// DOM and not the paint.
describe('the compose box tab order', () => {
  it('reaches the editor before the chrome that formats it', async () => {
    const user = userEvent.setup();
    render(<Box />);

    await user.tab();
    expect(document.activeElement, 'the field you came to type in comes first').toBe(editor());
    await user.tab();
    expect(document.activeElement).toBe(tab('Write'));
    await user.tab();
    expect(document.activeElement).toBe(tab('Preview'));
    await user.tab();
    expect(document.activeElement).toBe(tool('heading'));
  });
});
