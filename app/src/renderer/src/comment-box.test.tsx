import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import CommentBox from './comment-box';
import { useAttachments } from './attachments';

function Box(): React.ReactElement {
  const attach = useAttachments();
  return <CommentBox value="" onChange={() => {}} attach={attach} />;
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
