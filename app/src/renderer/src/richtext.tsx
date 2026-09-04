import React, { forwardRef, useImperativeHandle, useLayoutEffect, useRef } from 'react';
import { filesFrom } from './attachments';

// The Markdown *source* editor behind every compose box — GitHub's Write pane:
// what you type is what goes on the wire, markers and all, so `**world**` reads
// as `**world**` here and as **world** under Preview (comment-box.tsx renders
// that half). Markdown is the format every free-text field already carries
// (mcp-contract.md §4/§7), so there is nothing to serialize: the editor holds
// exactly the string, and the formatting shortcuts (⌘/Ctrl-B, -I, -Shift-X,
// -Shift-C) and toolbar buttons write its markers as literal characters.
//
// It was a Slack-style WYSIWYG until this pane got its Preview half (the
// request for the shortcuts said "no controls for now"): bold *looked* bold and
// `editorToMarkdown` walked the DOM to recover the markers. With a Preview tab
// to render the result, showing it twice was the wrong half to keep — and the
// serializer it needed could silently drop any DOM it didn't know. Don't put it
// back without taking the tabs out too.
//
// Still a contentEditable rather than a <textarea>: it grows with its content,
// takes a pasted/dropped file straight to `onFiles` (the attachment strip), and
// every capture and test in the tree measures carets inside `.rich-input`.
// Growing with its content is also the whole of its height: how few lines it may
// shrink to and how many it may grow to are two CSS custom properties the box
// around it sets (`--cb-rows`, `--cb-max` in styles.css), not a measurement in
// here.
//
// This is the *field* only. The chrome around it — the Write/Preview tabs and
// the format toolbar that drives the commands below — is comment-box.tsx, which
// is what every compose box in the app actually renders.

// Chromium's editing commands build the lines out of <div>s and <br>s, so those
// are the only elements the editor can hold; everything else is text.
function serializeNode(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.nodeValue ?? '';
  if (node.nodeType !== Node.ELEMENT_NODE) return '';
  const el = node as HTMLElement;
  if (el.tagName === 'BR') return '\n';
  let inner = Array.from(el.childNodes).map(serializeNode).join('');
  if (el.tagName === 'DIV' || el.tagName === 'P') {
    // a block starts a new line; a lone <br> is only the placeholder Chrome
    // uses to keep an empty line open
    if (inner === '\n') inner = '';
    return '\n' + inner;
  }
  return inner;
}

export function editorToMarkdown(root: HTMLElement): string {
  const s = Array.from(root.childNodes).map(serializeNode).join('');
  // a block as the first child is the first line, not a leading blank line
  return s.startsWith('\n') ? s.slice(1) : s;
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// The source → editor HTML direction, for values set from outside (clearing
// after send, a kept draft re-opening on another line). Nothing but line
// splitting: a marker is a character like any other, and `<div>` typed by a
// human has to stay visible rather than become one.
export function markdownToHtml(md: string): string {
  return md
    .split('\n')
    .map((l, i) => (i === 0 ? escapeHtml(l) : `<div>${escapeHtml(l) || '<br>'}</div>`))
    .join('');
}

// The markers each inline format is written with.
const MARKERS = { bold: '**', italic: '*', strike: '~~', code: '`' } as const;

// A line-leading Markdown marker, as the two questions marking a line asks: what
// to put at the start of the nth line of the run being marked, and how much of a
// line is already that marker. Both halves exist for the ordered list, whose
// text counts up the run (`1. `, `2. `) while any number at all counts as
// already numbered.
export type LineMarker = {
  at: (n: number) => string;
  had: (text: string) => number;
};

// The plain case: the same characters on every line.
const sameMarker = (marker: string): LineMarker => ({
  at: () => marker,
  had: (text) => (text.startsWith(marker) ? marker.length : 0),
});

/** The numbered list's marker, counting up the run it is put on. */
export const ORDERED_MARKER: LineMarker = {
  at: (n) => `${n}. `,
  had: (text) => text.match(/^\d+\. /)?.[0].length ?? 0,
};

// What a toolbar can do to the editor from outside it (comment-box.tsx). The
// keyboard shortcuts below run the same three commands, so the button and the
// chord are never two implementations of one format.
export type RichTextCommands = {
  /** Toggle an inline Markdown format over the selection. */
  inline: (kind: keyof typeof MARKERS) => void;
  /**
   * Toggle a line-leading Markdown marker (`- `, `### `, `> `, ORDERED_MARKER)
   * over every line the selection reaches, or the caret's own line when nothing
   * is selected.
   */
  linePrefix: (marker: string | LineMarker) => void;
  /** Wrap the selection as a Markdown link, leaving the url selected to type over. */
  link: () => void;
  focus: () => void;
  /** Step out of the field, the same way Escape does (see `onKeyDown` below). */
  blur: () => void;
};

const RichTextArea = forwardRef<
  RichTextCommands,
  {
    value: string;
    onChange: (md: string) => void;
    placeholder?: string;
    className?: string;
    autoFocus?: boolean;
    onFiles?: (files: File[]) => void;
    // Ctrl/Cmd-Enter submits (e.g. posting a comment) without adding a newline.
    onSubmit?: () => void;
  }
>(function RichTextArea(
  { value, onChange, placeholder, className = '', autoFocus, onFiles, onSubmit },
  commands,
): React.ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  const last = useRef<string | null>(null); // last value we emitted/rendered

  // Uncontrolled while the user types (rewriting innerHTML would drop the
  // caret); only re-render the DOM when the value changes from outside.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || value === last.current) return;
    el.innerHTML = markdownToHtml(value);
    last.current = value;
  }, [value]);

  // Focus the field and put the caret after whatever text is already in it,
  // which is where someone returning to a half-written message types next.
  // Used both for `autoFocus` at mount and for the imperative focus() below,
  // so a box focused by a keyboard shortcut behaves like one focused at mount.
  const focusEnd = (): void => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    const sel = window.getSelection();
    if (sel) {
      const r = document.createRange();
      r.selectNodeContents(el);
      r.collapse(false); // caret at the end
      sel.removeAllRanges();
      sel.addRange(r);
    }
  };

  useLayoutEffect(() => {
    if (autoFocus) focusEnd();
  }, []);

  const emit = () => {
    const el = ref.current;
    if (!el) return;
    const md = editorToMarkdown(el);
    // fully deleted content can leave a stray <br>/<div>; drop it so the
    // :empty placeholder shows again
    if (!md && el.innerHTML !== '') el.innerHTML = '';
    last.current = md;
    onChange(md);
  };

  // Leave the just-inserted `len` characters selected, so a second press of the
  // same button sees what it wrote and can take it back off. Only possible while
  // the insertion stayed inside one text node — a multi-line one didn't, and
  // then the caret is simply left where Chromium put it.
  const selectBack = (len: number): boolean => {
    const sel = window.getSelection();
    const at = sel?.rangeCount ? sel.getRangeAt(0) : null;
    if (!sel || !at?.collapsed) return false;
    if (at.startContainer.nodeType !== Node.TEXT_NODE || at.startOffset < len) return false;
    const r = document.createRange();
    r.setStart(at.startContainer, at.startOffset - len);
    r.setEnd(at.startContainer, at.startOffset);
    sel.removeAllRanges();
    sel.addRange(r);
    return true;
  };

  // Put a pair of markers around the selection, or take them off again when the
  // selection is already the marked run — with nothing selected, the markers go
  // in empty with the caret between them, ready to type into.
  const inline = (kind: keyof typeof MARKERS) => {
    const el = ref.current;
    const sel = window.getSelection();
    if (!el) return;
    el.focus();
    if (!sel || sel.rangeCount === 0 || !el.contains(sel.anchorNode)) return;
    const marker = MARKERS[kind];
    const text = sel.toString();
    const marked =
      text.length > 2 * marker.length && text.startsWith(marker) && text.endsWith(marker);
    const next = marked
      ? text.slice(marker.length, -marker.length)
      : `${marker}${text}${marker}`;
    document.execCommand('insertText', false, next);
    if (text) selectBack(next.length);
    else selectBack(marker.length) && sel.collapseToStart(); // caret between them
    emit();
  };

  // One line of the editor: where it starts (a line marker goes there, not
  // wherever the caret happens to sit) and where it ends, the text already on it
  // — which is how a second click on the same button knows to take the marker
  // back off — and the index of its first top-level child, for finding the line a
  // caret is in. Both positions are live Ranges, so they follow the text an edit
  // on an earlier line pushes along.
  type Line = { start: Range; end: Range; text: string; first: number };

  // Every line, in order. Lines are delimited by the editor's top-level
  // children: a <div>/<p> is a line of its own and a <br> ends one, the same two
  // cases serializeNode turns back into a '\n'. A leading <div> is the first
  // line rather than a break after an empty one, matching editorToMarkdown.
  const editorLines = (): Line[] => {
    const el = ref.current;
    if (!el) return [];
    const kids = Array.from(el.childNodes);
    const out: Line[] = [];
    let from = 0; // first child index of the inline run being scanned
    let open = true; // that run is still a line of its own to be pushed
    const at = (container: Node, offset: number): Range => {
      const r = document.createRange();
      r.setStart(container, offset);
      r.collapse(true);
      return r;
    };
    const pushRun = (to: number) => {
      let text = '';
      for (let i = from; i < to; i++) text += kids[i].textContent ?? '';
      out.push({ start: at(el, from), end: at(el, to), text, first: from });
    };
    kids.forEach((n, i) => {
      if (!(n instanceof HTMLElement)) return;
      if (n.tagName === 'DIV' || n.tagName === 'P') {
        if (open && i > 0) pushRun(i);
        out.push({
          start: at(n, 0),
          end: at(n, n.childNodes.length),
          text: n.textContent ?? '',
          first: i,
        });
        from = i + 1;
        open = false;
      } else if (n.tagName === 'BR') {
        pushRun(i);
        from = i + 1;
        open = true;
      }
    });
    if (open) pushRun(kids.length);
    return out;
  };

  // Which of those lines a selection boundary sits in: the last line starting at
  // or before the boundary's own top-level child.
  const lineIndexOf = (lines: Line[], container: Node, offset: number): number => {
    const el = ref.current;
    if (!el) return 0;
    let child: Node | null = container;
    if (child === el) child = el.childNodes[offset] ?? el.lastChild;
    while (child && child.parentNode && child.parentNode !== el) child = child.parentNode;
    const here = child ? Array.from<Node>(el.childNodes).indexOf(child) : 0;
    let found = 0;
    lines.forEach((l, i) => {
      if (l.first <= here) found = i;
    });
    return found;
  };

  // Put `marker` at the start of each of these lines, or take it back off every
  // one of them when they all already have it — so the button is a toggle, and a
  // partly marked run marks whole first and unmarks whole on the next press.
  const toggleMarker = (marker: LineMarker, lines: Line[], keepSelected: boolean) => {
    const sel = window.getSelection();
    if (!sel || lines.length === 0) return;
    const marked = lines.every((l) => marker.had(l.text) > 0);
    lines.forEach((line, i) => {
      const had = marker.had(line.text);
      if (marked === had > 0) {
        sel.removeAllRanges();
        sel.addRange(line.start);
        if (marked) {
          for (let n = 0; n < had; n++) document.execCommand('forwardDelete');
        } else {
          document.execCommand('insertText', false, marker.at(i + 1));
        }
      }
    });
    // Leave the whole passage selected, so pressing the button again takes back
    // exactly what this press did.
    if (keepSelected) {
      const span = document.createRange();
      const first = lines[0].start;
      const last = lines[lines.length - 1].end;
      span.setStart(first.startContainer, first.startOffset);
      span.setEnd(last.startContainer, last.startOffset);
      sel.removeAllRanges();
      sel.addRange(span);
    }
    emit();
  };

  // The lines a command works on: every line the selection reaches into, which
  // is the caret's own line alone while nothing is selected.
  const targetLines = (): Line[] => {
    const el = ref.current;
    const sel = window.getSelection();
    if (!el || !sel || sel.rangeCount === 0) return [];
    const at = sel.getRangeAt(0);
    if (!el.contains(at.startContainer)) return [];
    const lines = editorLines();
    if (lines.length === 0) return [];
    const first = lineIndexOf(lines, at.startContainer, at.startOffset);
    let last = el.contains(at.endContainer)
      ? lineIndexOf(lines, at.endContainer, at.endOffset)
      : first;
    // A selection that ends right at the start of a line stops on the line
    // before it: dragging through a line's newline reaches the next line's
    // first character without meaning to mark it.
    if (last > first && at.endOffset === 0) last -= 1;
    return lines.slice(first, Math.max(first, last) + 1);
  };

  const linePrefix = (marker: string | LineMarker) => {
    const el = ref.current;
    const sel = window.getSelection();
    if (!el) return;
    el.focus();
    const spanned = !!sel && sel.rangeCount > 0 && !sel.getRangeAt(0).collapsed;
    toggleMarker(typeof marker === 'string' ? sameMarker(marker) : marker, targetLines(), spanned);
  };

  const URL_PLACEHOLDER = 'url';

  const link = () => {
    const el = ref.current;
    const sel = window.getSelection();
    if (!el) return;
    el.focus();
    if (!sel || sel.rangeCount === 0 || !el.contains(sel.anchorNode)) return;
    document.execCommand('insertText', false, `[${sel.toString()}](${URL_PLACEHOLDER})`);
    // Leave the placeholder selected so the url is what typing replaces.
    const at = sel.rangeCount ? sel.getRangeAt(0) : null;
    if (at?.collapsed && at.startContainer.nodeType === Node.TEXT_NODE) {
      const end = at.startOffset - 1; // before the closing ')'
      if (end - URL_PLACEHOLDER.length >= 0) {
        const r = document.createRange();
        r.setStart(at.startContainer, end - URL_PLACEHOLDER.length);
        r.setEnd(at.startContainer, end);
        sel.removeAllRanges();
        sel.addRange(r);
      }
    }
    emit();
  };

  useImperativeHandle(commands, () => ({
    inline,
    linePrefix,
    link,
    focus: focusEnd,
    blur: () => ref.current?.blur(),
  }));

  // The chords the toolbar buttons double — and the two Chromium would otherwise
  // answer itself with real <b>/<i> tags, which is why they're intercepted at all.
  // Escape is the one unmodified key the field claims: it steps out of the box.
  // That hands the page back its bare-letter shortcuts (j/k, \, h/l, the
  // review's f/d), which stand down for as long as a text field has the focus,
  // and it leaves the surface behind the box to answer the *next* press. The
  // press stops here rather than bubbling on, so one Escape does one thing: a
  // box inside a sheet, a modal or the new-request window is left first, and
  // that layer closes on the press after it.
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape' && !(e.ctrlKey || e.metaKey || e.altKey || e.shiftKey)) {
      e.preventDefault();
      e.stopPropagation();
      ref.current?.blur();
      return;
    }
    if (!(e.ctrlKey || e.metaKey)) return;
    const k = e.key.toLowerCase();
    if (!e.shiftKey && k === 'enter') {
      if (onSubmit) {
        e.preventDefault();
        onSubmit();
      }
      return;
    }
    const kind = !e.shiftKey && k === 'b' ? 'bold'
      : !e.shiftKey && k === 'i' ? 'italic'
      : e.shiftKey && k === 'x' ? 'strike'
      : e.shiftKey && k === 'c' ? 'code'
      : null;
    if (kind) {
      e.preventDefault();
      inline(kind);
    }
  };

  // Files (images and regular files) go to the attachment strip; everything
  // else pastes as plain text (keeps the editor's DOM limited to what the
  // serializer understands).
  const onPaste = (e: React.ClipboardEvent) => {
    e.preventDefault();
    const files = filesFrom(e.clipboardData?.items);
    if (files.length) {
      onFiles?.(files);
      return;
    }
    const text = e.clipboardData?.getData('text/plain') ?? '';
    if (text) document.execCommand('insertText', false, text);
  };

  const onDrop = (e: React.DragEvent) => {
    const files = filesFrom(e.dataTransfer?.files);
    if (!files.length) return;
    e.preventDefault();
    onFiles?.(files);
  };

  return (
    <div
      ref={ref}
      className={`rich-input ${className}`}
      contentEditable
      role="textbox"
      aria-multiline="true"
      aria-label={placeholder}
      data-placeholder={placeholder ?? ''}
      onInput={emit}
      onKeyDown={onKeyDown}
      onPaste={onPaste}
      onDrop={onDrop}
      suppressContentEditableWarning
    />
  );
});

export default RichTextArea;
