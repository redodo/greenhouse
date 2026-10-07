import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import CommentBox from './comment-box';
import { useAttachments } from './attachments';

function Box({ onAddContextDir }: { onAddContextDir?: () => void } = {}): React.ReactElement {
  const attach = useAttachments();
  return <CommentBox value="" onChange={() => {}} attach={attach} onAddContextDir={onAddContextDir} />;
}

// Attaching used to need a drag or a paste; the toolbar's paperclip opens the
// file dialog instead, through the box's own hidden input (so a picked file takes
// the same addFiles path a dropped one does).
describe('the attach button', () => {
  it('opens the file dialog by clicking the box’s hidden file input', async () => {
    const click = vi.spyOn(HTMLInputElement.prototype, 'click');
    const { container } = render(<Box />);
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).not.toBeNull();
    expect(input!.multiple).toBe(true);

    await userEvent.click(screen.getByRole('button', { name: /Attach a file/ }));
    expect(click).toHaveBeenCalled();
    click.mockRestore();
  });
});

// Only the conversation's box can add a context directory, since only a
// running request has a container to mount one into.
describe('the context directory button', () => {
  it('is offered only to a box given the action, right of the paperclip', async () => {
    const { unmount } = render(<Box />);
    expect(screen.queryByRole('button', { name: /Add a context directory/ })).toBeNull();
    unmount();

    const onAddContextDir = vi.fn();
    render(<Box onAddContextDir={onAddContextDir} />);
    const names = screen.getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.title ?? '');
    const attachAt = names.findIndex((n) => /Attach a file/.test(n));
    expect(names[attachAt + 1]).toMatch(/Add a context directory/);
    await userEvent.click(screen.getByRole('button', { name: /Add a context directory/ }));
    expect(onAddContextDir).toHaveBeenCalledTimes(1);
  });
});

// A selection dragged across the page must not be able to end inside the
// editor: Chromium focuses an editing host it puts a selection endpoint in, and
// the reply box under the conversation's newest message used to take the focus
// mid-drag and collapse the selection into itself. What keeps Chromium from
// resolving a selection end inside the field is a real, laid-out, non-editable
// text node ahead of it (comment-box.tsx has the mechanism). jsdom has no such
// resolution to drive, so this asserts that the node is there and still ahead of
// the field: delete it and the drag breaks again with nothing else to notice.
describe('the selection stop ahead of the editor', () => {
  it('renders a zero-width space before the field, hidden from assistive tech', () => {
    const { container } = render(<Box />);
    const box = container.querySelector('.comment-box')!;
    const stop = box.querySelector('.cb-selection-stop')!;
    expect(stop).not.toBeNull();
    expect(stop.textContent).toBe('​');
    expect(stop.getAttribute('aria-hidden')).toBe('true');
    // Ahead of the field, which is the only place it stops the walk.
    expect(stop.compareDocumentPosition(box.querySelector('.rich-input')!)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });
});

// Escape steps out of the field: the shortcuts the page listens for as bare
// letters stand down for as long as a text field has the focus, and this is the
// way back out of the box without a mouse. The press stays in the editor, so
// the layer around the box (a sheet, a modal, the new-request window) is not
// also dismissed by the keystroke that left the field.
describe('Escape in the editor', () => {
  it('blurs the field and keeps the press off the surface behind it', async () => {
    const behind = vi.fn();
    window.addEventListener('keydown', behind);
    const { container } = render(<Box />);
    const field = container.querySelector<HTMLElement>('.rich-input')!;

    field.focus();
    expect(document.activeElement).toBe(field);

    await userEvent.keyboard('{Escape}');

    expect(document.activeElement).not.toBe(field);
    expect(behind).not.toHaveBeenCalled();
    window.removeEventListener('keydown', behind);
  });
});
