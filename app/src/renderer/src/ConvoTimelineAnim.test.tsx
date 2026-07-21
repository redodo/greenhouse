import React from 'react';
import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { useFreshEntries } from './RequestDetail';

// useFreshEntries decides which conversation-timeline entries ease in. The
// whole point is to animate genuine live arrivals (agent posts, human replies,
// a commit push) WITHOUT replaying a mount cascade across the whole track on
// initial load or when switching back to this tab/task — the same "don't
// replay on switch" contract SidebarAnimations.test.tsx guards for the sidebar.

function Probe({ keys }: { keys: string[] }): React.ReactElement {
  const fresh = useFreshEntries(keys);
  // `container`-scoped read (bound queries search the whole document, which
  // would collide across the multiple renders in one test below).
  return <div className="fresh">{[...fresh].sort().join(',')}</div>;
}
const read = (c: HTMLElement): string | null | undefined =>
  c.querySelector('.fresh')?.textContent;

describe('useFreshEntries (conversation timeline entrance gating)', () => {
  it('does not animate the initial populate', () => {
    // mounting already-populated (fast path) must not animate
    const eager = render(<Probe keys={['a', 'b']} />);
    expect(read(eager.container)).toBe('');
    eager.unmount();

    // nor the common empty -> loaded transition (async conversation fetch)
    const { container, rerender } = render(<Probe keys={[]} />);
    rerender(<Probe keys={['a', 'b']} />);
    expect(read(container)).toBe('');
  });

  it('animates only a live arrival, then stops', () => {
    const { container, rerender } = render(<Probe keys={['a', 'b']} />);

    // a new entry appended to the populated track: only the new key is fresh
    rerender(<Probe keys={['a', 'b', 'c']} />);
    expect(read(container)).toBe('c');

    // a re-render with no new entries clears it (so it plays once, not forever)
    rerender(<Probe keys={['a', 'b', 'c']} />);
    expect(read(container)).toBe('');
  });

  it('does not replay when switching away and back (empty -> full again)', () => {
    const { container, rerender } = render(<Probe keys={['a', 'b', 'c']} />);
    // leaving the task/tab tears the list down to empty, then it reloads whole
    rerender(<Probe keys={[]} />);
    rerender(<Probe keys={['a', 'b', 'c']} />);
    expect(read(container)).toBe('');
  });
});
