import React, { forwardRef, useImperativeHandle, useRef, useState } from 'react';
import RichTextArea, { ORDERED_MARKER } from './richtext';
import type { RichTextCommands } from './richtext';
import { AttachmentStrip, useComposerDrawing } from './attachments';
import type { Attachments } from './attachments';
import { Markdown } from './markdown';
import { DrawingIcon } from './drawing';
import { appendSuggestion, type SuggestionBase } from './suggestion';
import { chordLabel } from './shortkey-list';
import {
  AttachIcon,
  BoldIcon,
  BulletListIcon,
  CodeIcon,
  FolderPlusIcon,
  HeadingIcon,
  ItalicIcon,
  LinkIcon,
  NumberListIcon,
  QuoteIcon,
  StrikethroughIcon,
  SuggestChangeIcon,
  TaskListIcon,
} from './icons';

// The compose box every free-text field in the app is: the rich editor
// (richtext.tsx), the attachment strip under it, and under that a bar holding a
// **Write / Preview** split and a row of icon-only format buttons. One
// component so a new request, a draft, a clarify answer, a review comment, a
// thread reply, the review note and a deep-dive question are all the same box
// rather than seven arrangements of two.
//
// The bar is the box's last row, and its right end is where a caller's own
// buttons go (`actions` below): the conversation's Send, a thread's Reply and
// Cancel. A send button inside the box it sends from reads as part of writing
// the message rather than as separate chrome under it, and the box's border then
// says as much: everything inside it is this one message. Not every box hands
// its buttons over. The review-submit note keeps its Submit review in the
// popover's own footer and a request form keeps Submit request beneath the whole
// form, because in both the button commits more than this one field.
//
// Every button writes **Markdown**, as the literal characters that go on the
// wire (mcp-contract.md §4/§7): `**` around the selection, `### ` at the start of
// every line the selection reaches (the caret's own line, while nothing is
// selected). So does each keyboard chord, through the same command — the
// button and the chord are never two implementations of one format. Write shows
// that source as typed, markers and all; Preview is the half that renders it.
//
// Preview uses the same renderer a posted comment does, *with the same options*,
// so what it shows is literally what will be shown — including the commented
// lines a ```suggestion block is diffed against (`suggestBase` below), without
// which the preview drops the replaced side the posted comment then grows back.
// The editor stays mounted behind it (hidden, not unmounted) — switching tabs is a glance, and an unmount would throw away the
// caret and the undo history.

type Tool =
  | { sep: true }
  | {
      sep?: false;
      /** Stable hook for a capture script or test to aim at (`data-tool`). */
      id: string;
      title: string;
      icon: React.ReactElement;
      run: () => void;
    };

// What a caller can do to the box from outside it: focus the field, the way
// the conversation's `\` shortcut does, and step back out of it once the
// message it held has been sent (ConversationComposer.tsx).
export type CommentBoxCommands = {
  focus: () => void;
  blur: () => void;
};

const CommentBox = forwardRef<
  CommentBoxCommands,
  {
    value: string;
    onChange: (md: string) => void;
    /** This box's attachments — the strip below it, and where a drawing lands. */
    attach: Attachments;
    placeholder?: string;
    /** Extra class for the editor itself (e.g. the review note's `note`). */
    className?: string;
    autoFocus?: boolean;
    // The field's minimum height in lines. It is a minimum and not a size: the
    // field is otherwise exactly as tall as the text in it, up to `--cb-max`
    // (styles.css), so the default of one line means an empty box is one line
    // tall and a box holding one line of text is the same height. Only a box that
    // is a form field rather than a message asks for more, and only the request
    // form does: its Description opens at five lines, because writing the request
    // is what that form is for.
    minRows?: number;
    // Remove the maximum height: the field is as tall as its text however long
    // that gets, and never scrolls. For the request form's Description, which is
    // one field of a form that scrolls as a whole, where a scrollbar inside the
    // field would be a second scrolling region inside the first.
    unbounded?: boolean;
    onSubmit?: () => void;
    // The commented range, when the caller has it (a review comment on code): its
    // current lines and the HTML they're highlighted as. The leftmost button then
    // offers a ```suggestion block pre-filled with those lines, so the human edits
    // them instead of retyping, and Preview renders such a block the way a posted
    // comment will — as a diff *against* these lines (suggestion.ts). Absent or
    // empty hides the button, which is every box that isn't on a range.
    suggestBase?: SuggestionBase | null;
    // This box's own buttons, rendered at the right end of the bar. Written last
    // in the bar so Tab reaches them after the field and the toolbar, which is
    // also the order they read in. The caller keeps every decision about them
    // (labels, disabled state, what a click does), and a caller that passes
    // nothing gets a bar of just the tabs and the toolbar.
    actions?: React.ReactNode;
    // Adds a context directory to the request this box replies to. Only the
    // conversation's box passes it, since only a running request has a
    // container to add one to; the toolbar then offers the folder button.
    onAddContextDir?: () => void;
  }
>(function CommentBox(
  {
    value,
    onChange,
    attach,
    placeholder,
    className,
    autoFocus,
    minRows = 1,
    unbounded,
    onSubmit,
    suggestBase,
    actions,
    onAddContextDir,
  },
  commands,
): React.ReactElement {
  const [tab, setTab] = useState<'write' | 'preview'>('write');
  const editor = useRef<RichTextCommands | null>(null);
  const drawing = useComposerDrawing(attach);
  // The paperclip's file dialog: a hidden input the button clicks, so picking a
  // file goes through the same addFiles a drop or a paste does.
  const picker = useRef<HTMLInputElement | null>(null);

  // Focusing the box from outside also leaves Preview, since a caller asking for
  // the field means the human is about to type into it.
  useImperativeHandle(commands, () => ({
    focus: () => {
      setTab('write');
      editor.current?.focus();
    },
    blur: () => editor.current?.blur(),
  }));

  const tools: Tool[] = [
    ...(suggestBase?.lines.length
      ? ([
          {
            id: 'suggestion',
            title: 'Suggest a change to these lines — the agent applies it verbatim',
            icon: <SuggestChangeIcon />,
            run: () => onChange(appendSuggestion(value, suggestBase.lines)),
          },
          { sep: true },
        ] as Tool[])
      : []),
    {
      id: 'heading',
      title: 'Heading',
      icon: <HeadingIcon />,
      run: () => editor.current?.linePrefix('### '),
    },
    {
      id: 'bold',
      title: `Bold (${chordLabel('Mod+B')})`,
      icon: <BoldIcon />,
      run: () => editor.current?.inline('bold'),
    },
    {
      id: 'italic',
      title: `Italic (${chordLabel('Mod+I')})`,
      icon: <ItalicIcon />,
      run: () => editor.current?.inline('italic'),
    },
    {
      id: 'strikethrough',
      title: `Strikethrough (${chordLabel('Mod+Shift+X')})`,
      icon: <StrikethroughIcon />,
      run: () => editor.current?.inline('strike'),
    },
    {
      id: 'quote',
      title: 'Quote',
      icon: <QuoteIcon />,
      run: () => editor.current?.linePrefix('> '),
    },
    {
      id: 'code',
      title: `Code (${chordLabel('Mod+Shift+C')})`,
      icon: <CodeIcon />,
      run: () => editor.current?.inline('code'),
    },
    { id: 'link', title: 'Link', icon: <LinkIcon />, run: () => editor.current?.link() },
    { sep: true },
    {
      id: 'bulleted-list',
      title: 'Bulleted list',
      icon: <BulletListIcon />,
      run: () => editor.current?.linePrefix('- '),
    },
    {
      id: 'numbered-list',
      title: 'Numbered list',
      icon: <NumberListIcon />,
      // The one marker that counts up the lines it goes on, rather than
      // repeating: `1. `, `2. `, `3. ` down the selection.
      run: () => editor.current?.linePrefix(ORDERED_MARKER),
    },
    {
      id: 'task-list',
      title: 'Task list',
      icon: <TaskListIcon />,
      run: () => editor.current?.linePrefix('- [ ] '),
    },
    { sep: true },
    {
      id: 'attach',
      title: 'Attach a file — an image or any file, alongside dropping or pasting one',
      icon: <AttachIcon />,
      run: () => picker.current?.click(),
    },
    ...(onAddContextDir
      ? [
          {
            id: 'context-dir',
            title: 'Add a context directory: a host directory the agent can read under /context, mounted while it runs',
            icon: <FolderPlusIcon />,
            run: onAddContextDir,
          },
        ]
      : []),
    {
      id: 'drawing',
      title: 'Add a drawing — an Excalidraw scene attached to this message',
      icon: <DrawingIcon size={15} />,
      run: drawing.openNew,
    },
  ];

  return (
    <>
      <div
        className={`comment-box${unbounded ? ' cb-unbounded' : ''}`}
        style={{ '--cb-rows': minRows } as React.CSSProperties}
      >
        {/* Triple-click a paragraph, keep the button down, drag up into the
            paragraph above it, and Chromium re-anchors the selection to run from
            the pointer to the end of the paragraph the gesture started in. It
            resolves that end as the next visible position after the paragraph,
            and when the paragraph is the last block of content before this box,
            that position is inside the editor below. A selection endpoint inside
            an editing host focuses the host, so the field took the focus in the
            middle of the drag and the selection collapsed into it: the reply box
            under the conversation's newest message did this on every such drag.

            Chromium resolves the end at the first non-editable position instead
            if there is one, and only a real laid-out text node counts as one:
            `visibility: hidden`, `display: none`, `user-select: none` and a
            `::before` character were each measured not to work. So this is one,
            a zero-width space, hidden from assistive technology and positioned
            out of flow so it changes no layout. Nothing resolves past it, so the
            character is never part of what a drag selects or copies. */}
        <span className="cb-selection-stop" aria-hidden="true">
          {'\u200b'}
        </span>
        <RichTextArea
          ref={editor}
          value={value}
          onChange={onChange}
          placeholder={placeholder}
          className={`${className ?? ''}${tab === 'preview' ? ' cb-hidden' : ''}`}
          autoFocus={autoFocus}
          onFiles={attach.addFiles}
          onSubmit={onSubmit}
        />
        {tab === 'preview' && (
          <div className="cb-preview msg-md">
            {value.trim() ? (
              <Markdown source={value} suggestBase={suggestBase ?? undefined} />
            ) : (
              <p className="empty">Nothing to preview</p>
            )}
          </div>
        )}
        {/* Between the field and the bar, so an attached screenshot reads as
            part of the message and not as something left under the button that
            sends it. */}
        <AttachmentStrip attach={attach} onOpenDrawing={drawing.open} />
        {/* Written after the editor, and painted after it too, so Tab lands in
            the field you came to type in before it walks the tabs and the
            toolbar. */}
        <div className="cb-bar">
          <div className="cb-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              className={tab === 'write' ? 'active' : ''}
              aria-selected={tab === 'write'}
              onClick={() => {
                setTab('write');
                editor.current?.focus();
              }}
            >
              Write
            </button>
            <button
              type="button"
              role="tab"
              className={tab === 'preview' ? 'active' : ''}
              aria-selected={tab === 'preview'}
              onClick={() => setTab('preview')}
            >
              Preview
            </button>
          </div>
          <div className="cb-tools">
            {tools.map((t, i) =>
              t.sep ? (
                <span className="cb-sep" key={`sep${i}`} aria-hidden="true" />
              ) : (
                <button
                  type="button"
                  key={t.id}
                  className="cb-tool"
                  data-tool={t.id}
                  title={t.title}
                  aria-label={t.title}
                  // Nothing to format if the click takes the selection with it:
                  // suppressing mousedown leaves the caret where it was.
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={t.run}
                  disabled={tab === 'preview'}
                >
                  {t.icon}
                </button>
              ),
            )}
          </div>
          {actions && <div className="cb-actions">{actions}</div>}
        </div>
      </div>
      <input
        ref={picker}
        type="file"
        multiple
        className="cb-file-input"
        // Reset the value so picking the same file twice in a row still fires.
        onChange={(e) => {
          attach.addFiles(e.target.files ?? []);
          e.target.value = '';
        }}
      />
      {drawing.modal}
    </>
  );
});

export default CommentBox;
