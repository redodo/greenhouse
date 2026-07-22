import React, { useLayoutEffect, useRef } from 'react';
import { filesFrom } from './attachments';

// Slack-style rich comment box: a contentEditable with inline formatting
// shortcuts (⌘/Ctrl-B bold, ⌘/Ctrl-I italic, ⌘/Ctrl-Shift-X strikethrough,
// ⌘/Ctrl-Shift-C inline code — no toolbar) that serializes to Markdown, the
// format every free-text field already carries on the wire (mcp-contract.md
// §4/§7). Pasted/dropped files (images and regular files) are handed to
// `onFiles` (the Slack-style attachment strip) instead of being inserted inline.

// Wrap `inner` in a Markdown marker, keeping surrounding whitespace outside
// the markers (`**bold **text` is not valid emphasis).
function wrapMarker(inner: string, marker: string): string {
  const m = inner.match(/^(\s*)([\s\S]*?)(\s*)$/)!;
  if (!m[2]) return inner;
  return `${m[1]}${marker}${m[2]}${marker}${m[3]}`;
}

function serializeNode(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.nodeValue ?? '';
  if (node.nodeType !== Node.ELEMENT_NODE) return '';
  const el = node as HTMLElement;
  const tag = el.tagName;
  if (tag === 'BR') return '\n';
  let inner = Array.from(el.childNodes).map(serializeNode).join('');
  if (tag === 'DIV' || tag === 'P') {
    // a block starts a new line; a lone <br> is only the placeholder Chrome
    // uses to keep an empty line open
    if (inner === '\n') inner = '';
    return '\n' + inner;
  }
  if (tag === 'CODE') return wrapMarker(inner, '`');
  const style = el.style;
  const bold = tag === 'B' || tag === 'STRONG' || style.fontWeight === 'bold' || Number(style.fontWeight) >= 600;
  const italic = tag === 'I' || tag === 'EM' || style.fontStyle === 'italic';
  const strike =
    tag === 'S' || tag === 'STRIKE' || tag === 'DEL' ||
    (style.textDecorationLine || style.textDecoration || '').includes('line-through');
  if (italic) inner = wrapMarker(inner, '*');
  if (bold) inner = wrapMarker(inner, '**');
  if (strike) inner = wrapMarker(inner, '~~');
  return inner;
}

export function editorToMarkdown(root: HTMLElement): string {
  const s = Array.from(root.childNodes).map(serializeNode).join('');
  // a block as the first child is the first line, not a leading blank line
  return s.startsWith('\n') ? s.slice(1) : s;
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Markdown → editor HTML, for values set from outside (clearing after send,
// a kept draft re-opening on another line). Only needs to round-trip the
// inline set the serializer emits.
export function markdownToHtml(md: string): string {
  const inline = (line: string) =>
    escapeHtml(line)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
      .replace(/\*([^*]+)\*/g, '<i>$1</i>')
      .replace(/~~(.+?)~~/g, '<s>$1</s>');
  return md
    .split('\n')
    .map((l, i) => (i === 0 ? inline(l) : `<div>${inline(l) || '<br>'}</div>`))
    .join('');
}

export default function RichTextArea({
  value,
  onChange,
  placeholder,
  className = '',
  autoFocus,
  minRows = 1,
  onFiles,
  onSubmit,
}: {
  value: string;
  onChange: (md: string) => void;
  placeholder?: string;
  className?: string;
  autoFocus?: boolean;
  minRows?: number;
  onFiles?: (files: File[]) => void;
  // Ctrl/Cmd-Enter submits (e.g. posting a comment) without adding a newline.
  onSubmit?: () => void;
}): React.ReactElement {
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

  const exec = (cmd: string) => {
    document.execCommand('styleWithCSS', false, 'false'); // tags, not spans
    document.execCommand(cmd, false);
    emit();
  };

  // Inline code has no execCommand: unwrap when the caret is already inside a
  // <code>, otherwise re-insert the selection wrapped in one.
  const toggleCode = () => {
    const el = ref.current;
    const sel = window.getSelection();
    if (!el || !sel || sel.rangeCount === 0) return;
    let n: Node | null = sel.anchorNode;
    while (n && n !== el) {
      if (n instanceof HTMLElement && n.tagName === 'CODE') {
        const parent = n.parentNode!;
        while (n.firstChild) parent.insertBefore(n.firstChild, n);
        parent.removeChild(n);
        emit();
        return;
      }
      n = n.parentNode;
    }
    const text = sel.toString();
    if (!text) return;
    document.execCommand('insertHTML', false, `<code>${escapeHtml(text)}</code>`);
    emit();
  };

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
    if (!e.shiftKey && k === 'b') {
      e.preventDefault();
      exec('bold');
    } else if (!e.shiftKey && k === 'i') {
      e.preventDefault();
      exec('italic');
    } else if (e.shiftKey && k === 'x') {
      e.preventDefault();
      exec('strikeThrough');
    } else if (e.shiftKey && k === 'c') {
      e.preventDefault();
      toggleCode();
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
}
