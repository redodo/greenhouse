import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CommitsAction } from './RequestDetail';
import type { Message } from './env';

afterEach(cleanup);

// A "force-pushed" changelog: `live` is the surviving new tip, `dead` is a
// commit that was superseded by the rewrite (not on the final chain).
function forcePushMsg(): Message {
  return {
    id: 'm1',
    task_id: 't1',
    author: 'agent',
    kind: 'commits',
    body: '',
    payload: JSON.stringify({
      event: 'commits',
      action: 'force-pushed',
      fromShort: 'aaaaaaa',
      toShort: 'ccccccc',
      commits: [
        { sha: 'dead0000000000000000000000000000000000dd', shortSha: 'dead000', subject: 'superseded work' },
        { sha: 'live0000000000000000000000000000000000ee', shortSha: 'live000', subject: 'final work' },
      ],
    }),
    turn_id: null,
    created_at: 0,
  };
}

const liveShas = new Set(['live0000000000000000000000000000000000ee']);

describe('CommitsAction superseded-commit links', () => {
  it('a superseded commit is shown struck through by default (no toggle)', () => {
    const onOpen = vi.fn();
    render(
      <CommitsAction msg={forcePushMsg()} liveShas={liveShas} orphansAvailable={true} onOpenCommit={onOpen} />,
    );
    // shown in place, not hidden behind a count toggle
    expect(screen.queryByRole('button', { name: /commits?/i })).toBeNull();
    const row = screen.getByText('superseded work').closest('.timeline-commit')!;
    expect(row.className).toContain('superseded');
  });

  it('during review, a superseded commit is a clickable link to its diff', async () => {
    const onOpen = vi.fn();
    render(
      <CommitsAction msg={forcePushMsg()} liveShas={liveShas} orphansAvailable={true} onOpenCommit={onOpen} />,
    );
    const row = screen.getByText('superseded work').closest('.timeline-commit')!;
    expect(row.tagName).toBe('BUTTON');
    await userEvent.click(row as HTMLElement);
    expect(onOpen).toHaveBeenCalledWith('dead0000000000000000000000000000000000dd');
  });

  it('once integrated, a superseded commit is shown but not clickable', async () => {
    const onOpen = vi.fn();
    render(
      <CommitsAction msg={forcePushMsg()} liveShas={liveShas} orphansAvailable={false} onOpenCommit={onOpen} />,
    );
    const row = screen.getByText('superseded work').closest('.timeline-commit')!;
    expect(row.tagName).toBe('SPAN'); // rendered as plain text, not a button
    expect(row.className).toContain('gone');
    await userEvent.click(row as HTMLElement);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('a live commit stays clickable even after integration', async () => {
    const onOpen = vi.fn();
    render(
      <CommitsAction msg={forcePushMsg()} liveShas={liveShas} orphansAvailable={false} onOpenCommit={onOpen} />,
    );
    const row = screen.getByText('final work').closest('.timeline-commit')!;
    expect(row.tagName).toBe('BUTTON');
    await userEvent.click(row as HTMLElement);
    expect(onOpen).toHaveBeenCalledWith('live0000000000000000000000000000000000ee');
  });
});
