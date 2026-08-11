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
