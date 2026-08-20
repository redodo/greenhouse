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
  it('a superseded commit is shown struck through, in an open box', () => {
    const onOpen = vi.fn();
    render(
      <CommitsAction msg={forcePushMsg()} liveShas={liveShas} orphansAvailable={true} onOpenCommit={onOpen} />,
    );
    // shown in place: the box a push lists its commits in starts open, so a
    // dropped commit is visible where it was introduced rather than behind a
    // click, even though the count can now fold the box away.
    expect(screen.getByRole('button', { name: '2 commits' }).getAttribute('aria-expanded')).toBe('true');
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

// The same changelog under each of the three actions the orchestrator publishes,
// so the toggle is asserted on every listing rather than on the one that always
// had it. The `commits` override is for the listing that has none — a force-push
// that only dropped commits.
function changelogMsg(action: string, commits?: unknown[]): Message {
  const base = forcePushMsg();
  const payload = { ...JSON.parse(base.payload ?? '{}'), action, base: 'main' };
  if (commits) payload.commits = commits;
  return { ...base, payload: JSON.stringify(payload) };
}

const boxOf = (): HTMLElement => document.querySelector<HTMLElement>('.timeline-commits-list')!;

describe('CommitsAction collapse', () => {
  for (const action of ['pushed', 'force-pushed', 'auto-rebased']) {
    it(`${action}: the count folds the box away and back`, async () => {
      // liveShas null (review meta not loaded) → every listing starts open,
      // the auto-rebase one included.
      render(
        <CommitsAction
          msg={changelogMsg(action)}
          liveShas={null}
          orphansAvailable={true}
          onOpenCommit={vi.fn()}
        />,
      );
      const toggle = screen.getByRole('button', { name: '2 commits' });
      expect(boxOf().className).not.toContain('collapsed');

      await userEvent.click(toggle);
      expect(boxOf().className).toContain('collapsed');
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      // still mounted while folded, so the fold is a transition rather than an
      // unmount with nothing left to animate
      expect(screen.getByText('final work')).toBeTruthy();

      await userEvent.click(toggle);
      expect(boxOf().className).not.toContain('collapsed');
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
    });
  }

  it('animates only once the human has toggled it, not when the default changes', () => {
    const props = { orphansAvailable: true, onOpenCommit: vi.fn() };
    // An auto-rebase box open on the default (meta still loading)…
    const { rerender } = render(<CommitsAction msg={changelogMsg('auto-rebased')} liveShas={null} {...props} />);
    expect(boxOf().className).toContain('no-anim');
    expect(boxOf().className).not.toContain('collapsed');

    // …and now the meta lands, saying none of these commits is on the final
    // chain. The default flips to closed, which is a re-render and not a
    // gesture: it snaps (`no-anim` still on) rather than playing a fold.
    rerender(<CommitsAction msg={changelogMsg('auto-rebased')} liveShas={new Set(['other'])} {...props} />);
    expect(boxOf().className).toContain('collapsed');
    expect(boxOf().className).toContain('no-anim');
  });

  it('drops the no-anim gate on the click that folds the box', async () => {
    render(<CommitsAction msg={changelogMsg('pushed')} liveShas={null} orphansAvailable={true} onOpenCommit={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: '2 commits' }));
    expect(boxOf().className).toContain('collapsed');
    expect(boxOf().className).not.toContain('no-anim');
  });

  it('a listing with no commits has no toggle and no box', () => {
    render(<CommitsAction msg={changelogMsg('force-pushed', [])} liveShas={null} orphansAvailable={true} onOpenCommit={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /commits?/i })).toBeNull();
    expect(document.querySelector('.timeline-commits-list')).toBeNull();
  });
});
