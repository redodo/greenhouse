import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ActivitySheet, retraceRoute } from './ActivityPane';
import { samplePath } from './connector-path';
import type { ActivityItem } from './env';

// The expanded activity sheet is the peek box writ large: one box topped by a
// full-width head holding the timeline row's own label and stats (✕ at its
// right end), hanging off the timeline node — which stays put — by a retraced
// line. jsdom lays nothing out, so the FLIP's geometry isn't testable here
// (screenshot-activity-sheet.sh captures that) — what is, is the shape the
// morph depends on: the sheet renders head/feed/line, lifts the inline entry
// (label/stats/box withheld, node kept) while it's up and unlifts it on
// unmount, and closes on the ✕.

const act = (o: Partial<ActivityItem>): ActivityItem => ({
  kind: 'tool',
  text: '',
  ts: Date.parse('2026-07-21T09:15:04Z'),
  ...o,
});

const ITEMS: ActivityItem[] = [
  act({ kind: 'text', text: 'Reading the pane.', turn: '041308f0' }),
  act({ kind: 'tool', tool: 'Read', text: 'src/renderer/src/ActivityPane.tsx', turn: '041308f0' }),
  act({ kind: 'result', text: '1098 lines', turn: '041308f0' }),
];

const HEAD = {
  label: 'Agent is working…',
  tokens: 48200,
  cached: 0,
  input: 0,
  output: 0,
  cacheCreation: 0,
  cost: 0.42,
};

// The DOM the sheet measures itself against and anchors to — RequestDetail's
// shape: a .detail scroller holding the sticky header, the anchor entry (with
// or without a peek box) and the sheet itself.
function Fixture({
  peek,
  open,
  items = ITEMS,
  onClose = () => {},
}: {
  peek: boolean;
  open: boolean;
  items?: ActivityItem[];
  onClose?: () => void;
}): React.ReactElement {
  return (
    <div className="detail">
      <div className="detail-sticky" />
      <div className="convo-timeline">
        <div className="activity-live" data-activity-key="live">
          <button className="activity-action">
            <span className="activity-action-node" />
            <span className="activity-action-main">
              <span className="activity-action-label">Agent is working…</span>
              <span className="peek-open">3 steps</span>
            </span>
          </button>
          {peek && <button className="activity-peek-box">peek</button>}
        </div>
      </div>
      {open && <ActivitySheet items={items} activityKey="live" head={HEAD} onClose={onClose} />}
    </div>
  );
}

// The sheet always mounts into a DOM already holding the entry it expands from
// (the click that opens it happened on that entry), and it reads that DOM at
// mount — so the fixture commits the anchor first, exactly as RequestDetail
// does, rather than mounting the two together.
function renderOpen(opts: { peek: boolean; onClose?: () => void }) {
  const view = render(<Fixture {...opts} open={false} />);
  view.rerender(<Fixture {...opts} open />);
  return view;
}

beforeEach(() => {
  (window as unknown as { api: Record<string, unknown> }).api = {
    resolveRequestRefs: async () => ({}),
    openTaskWindow: vi.fn(),
  };
});

describe('retraceRoute', () => {
  it('runs from the node rim to the box entry, both ways up', () => {
    for (const nodeY of [400, 30, 5, -120]) {
      const { route, top } = retraceRoute({ x: 26, y: nodeY }, { x: 50, y: 19 });
      const pts = samplePath(route.d);
      const first = pts[0];
      const last = pts[pts.length - 1];
      // leaves the node's rim radially (14px off its centre, toward the box)
      expect(first.x).toBe(26);
      expect(first.y + top).toBe(nodeY + (nodeY > 19 ? -14 : 14));
      // arrives on the box's left edge at the entry point
      expect(last.x).toBe(50);
      expect(last.y + top).toBe(19);
      expect(route.length).toBeGreaterThan(0);
    }
  });
});

describe('ActivitySheet', () => {
  it('renders the peek box writ large: head with the row’s content, feed, line', async () => {
    const { container } = renderOpen({ peek: true });
    const box = container.querySelector('.activity-sheet-box')!;
    // the full-width head: label left, stats (ending in the ✕ slot) right
    expect(box.querySelector('.activity-head .activity-head-label')).toHaveTextContent(
      'Agent is working…',
    );
    expect(box.querySelector('.activity-head .peek-open')).toHaveTextContent('3 steps');
    expect(box.querySelector('.activity-head .chev-close')).toBeInTheDocument();
    // the whole feed below it, every row of it history rather than an arrival
    // (they were all there when the sheet mounted — see ActItem's `history`)
    expect(box.querySelectorAll('.activity-feed .act')).toHaveLength(3);
    expect(box.querySelectorAll('.activity-feed .act.no-anim')).toHaveLength(3);
    // …and the retraced line back to the timeline node, which arrives with the
    // morph rather than at mount, so its draw-on doesn't run ahead of the box
    await waitFor(() =>
      expect(container.querySelector('.activity-sheet .activity-connector path')).toBeInTheDocument(),
    );
  });

  it('lifts the inline entry while open — node kept — and unlifts it on unmount', () => {
    const { container, unmount } = renderOpen({ peek: true });
    const anchor = container.querySelector('.activity-live') as HTMLElement;
    // `lifted` withholds the label/stats, box and line via CSS; the node stays
    // visible, holding the activity's place on the timeline
    expect(anchor.classList.contains('lifted')).toBe(true);
    expect(anchor.style.visibility).toBe('');
    unmount();
    expect(anchor.classList.contains('lifted')).toBe(false);
  });

  it('leaves the arrival animation to the steps that land after it opened', () => {
    const { container, rerender } = renderOpen({ peek: true });
    // the turn's history: there when the sheet mounted, so no arrival keyframe
    expect(container.querySelectorAll('.activity-feed .act.no-anim')).toHaveLength(3);
    rerender(
      <Fixture peek open items={[...ITEMS, act({ kind: 'done', text: 'Submitted for review' })]} />,
    );
    const rows = container.querySelectorAll('.activity-feed .act');
    expect(rows).toHaveLength(4);
    // …and the one that actually arrived still animates in
    expect(rows[3].classList.contains('settled')).toBe(false);
  });

  it('retraces the line for a bare finished row too', async () => {
    const { container } = renderOpen({ peek: false });
    await waitFor(() =>
      expect(container.querySelector('.activity-sheet .activity-connector path')).toBeInTheDocument(),
    );
  });

  it('closes from the ✕ at the head’s end, after the reverse morph has played', async () => {
    const onClose = vi.fn();
    renderOpen({ peek: true, onClose });
    // the ✕ only becomes a control once the open morph's first frame has
    // flipped the glyph (ActivitySheet's `morphed`)
    const close = await screen.findByRole('button', { name: 'Close' });
    await userEvent.click(close);
    expect(onClose).not.toHaveBeenCalled(); // the shrink-back runs first
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });
});
