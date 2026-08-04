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

// What a toolbar can do to the editor from outside it (comment-box.tsx). The
// keyboard shortcuts below run the same three commands, so the button and the
// chord are never two implementations of one format.
export type RichTextCommands = {
  /** Toggle an inline Markdown format over the selection. */
  inline: (kind: keyof typeof MARKERS) => void;
  /** Toggle a line-leading Markdown marker (`- `, `> `, `### `) on the caret's line. */
  linePrefix: (marker: string) => void;
  /** Wrap the selection as a Markdown link, leaving the url selected to type over. */
  link: () => void;
  focus: () => void;
};

const RichTextArea = forwardRef<
  RichTextCommands,
  {
    value: string;
    onChange: (md: string) => void;
    placeholder?: string;
    className?: string;
    autoFocus?: boolean;
    minRows?: number;
    onFiles?: (files: File[]) => void;
    // Ctrl/Cmd-Enter submits (e.g. posting a comment) without adding a newline.
    onSubmit?: () => void;
  }
>(function RichTextArea(
  { value, onChange, placeholder, className = '', autoFocus, minRows = 1, onFiles, onSubmit },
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

  useLayoutEffect(() => {
    if (!autoFocus) return;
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

  // Is this one of the editor's own line breaks? Its lines are delimited by its
  // top-level children: a <div>/<p> is a line of its own and a <br> ends one —
  // the same two cases serializeNode turns back into a '\n'.
  const isBreak = (n: Node): boolean =>
    n instanceof HTMLElement && (n.tagName === 'DIV' || n.tagName === 'P' || n.tagName === 'BR');

  // The caret's line: where it starts (a line marker goes there, not wherever
  // the caret happens to sit) and the text already on it, which is how a second
  // click on the same button knows to take the marker back off.
  const lineAt = (): { start: Range; text: string } | null => {
    const el = ref.current;
    const sel = window.getSelection();
    if (!el || !sel || sel.rangeCount === 0) return null;
    const at = sel.getRangeAt(0);
    if (!el.contains(at.startContainer)) return null;
    let child: Node | null = at.startContainer;
    if (child === el) child = el.childNodes[at.startOffset] ?? el.lastChild;
    while (child && child.parentNode && child.parentNode !== el) child = child.parentNode;
    const start = document.createRange();
    if (child instanceof HTMLElement && (child.tagName === 'DIV' || child.tagName === 'P')) {
      start.setStart(child, 0);
      start.collapse(true);
      return { start, text: child.textContent ?? '' };
    }
    // A run of inline nodes: the line runs from just after the previous break to
    // the next one.
    const kids: Node[] = Array.from(el.childNodes);
    const here = child ? kids.indexOf(child) : 0;
    let from = 0;
    for (let i = here - 1; i >= 0; i--) {
      if (isBreak(kids[i])) {
        from = i + 1;
        break;
      }
    }
    let text = '';
    for (let i = from; i < kids.length && !isBreak(kids[i]); i++) text += kids[i].textContent ?? '';
    start.setStart(el, from);
    start.collapse(true);
    return { start, text };
  };

  const linePrefix = (marker: string) => {
    const el = ref.current;
    const sel = window.getSelection();
    if (!el) return;
    el.focus();
    const line = lineAt();
    if (!line || !sel) return;
    sel.removeAllRanges();
    sel.addRange(line.start);
    if (line.text.startsWith(marker)) {
      // already marked — take it off again, so the button is a toggle
      for (let i = 0; i < marker.length; i++) document.execCommand('forwardDelete');
    } else {
      document.execCommand('insertText', false, marker);
    }
    emit();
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
    focus: () => ref.current?.focus(),
  }));

  // The chords the toolbar buttons double — and the two Chromium would otherwise
  // answer itself with real <b>/<i> tags, which is why they're intercepted at all.
  const onKeyDown = (e: React.KeyboardEvent) => {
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
      style={{ minHeight: `calc(${minRows} * 1.45em + 20px)` }}
      contentEditable
      role="textbox"
      aria-multiline="true"
      aria-label={placeholder}
      data-placeholder={placeholder ?? ''}
      spellCheck
      onInput={emit}
      onKeyDown={onKeyDown}
      onPaste={onPaste}
      onDrop={onDrop}
      suppressContentEditableWarning
    />
  );
});

export default RichTextArea;
