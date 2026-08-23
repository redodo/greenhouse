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
// line. jsdom lays nothing out, so neither the FLIP's geometry nor the lift's
// stacking is testable here (screenshot-activity-sheet.sh captures both) —
// what is, is the shape they depend on: the sheet renders head/feed/line and
// no disc of its own, lifts the inline entry (label/stats/box withheld, node
// kept) while it's up and unlifts it on unmount, and closes on the ✕.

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
  drewOn = true,
  onClose = () => {},
}: {
  peek: boolean;
  open: boolean;
  items?: ActivityItem[];
  // Whether the peek's line drew itself on when the box appeared. False is the
  // request that was opened at a box already there (ActivityConnector's
  // `no-anim`) — the ordinary way to arrive at an activity worth expanding.
  drewOn?: boolean;
  onClose?: () => void;
}): React.ReactElement {
  return (
    <div className="detail">
      <div className="detail-sticky" />
      <div className="convo-timeline">
        <div className="activity-live" data-activity-key="live">
          <button className="activity-action">
            {/* the turn's loader, as ActivityRow renders it while the turn
                runs: the one disc an open activity keeps, which the sheet
                leaves exactly where it is */}
            <span className="activity-action-node">
              <span className="spinner" />
            </span>
            <span className="activity-action-main">
              <span className="activity-action-label">Agent is working…</span>
              <span className="peek-open">3 steps</span>
            </span>
          </button>
          {peek && <button className="activity-peek-box">peek</button>}
          {peek && (
            <div className="activity-connector">
              <svg>
                <path className={`connector-line ${drewOn ? '' : 'no-anim'}`} d="M26 28 L50 55" />
              </svg>
            </div>
          )}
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
function renderOpen(opts: { peek: boolean; drewOn?: boolean; onClose?: () => void }) {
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
    // `lifted` withholds the label/stats, box and line via CSS, and raises the
    // row the node sits in over the scrim so that disc stays undimmed
    expect(anchor.classList.contains('lifted')).toBe(true);
    expect(anchor.style.visibility).toBe('');
    unmount();
    expect(anchor.classList.contains('lifted')).toBe(false);
  });

  it('draws the peek’s squiggle back on as the sheet collapses, not after', async () => {
    const { container } = renderOpen({ peek: true });
    const anchor = container.querySelector('.activity-live') as HTMLElement;
    const line = anchor.querySelector('.connector-line') as SVGPathElement;
    await userEvent.click(await screen.findByRole('button', { name: 'Close' }));
    // the redraw starts with the shrink — while the entry is still lifted and
    // the sheet's own line still retracting — and runs on the collapse's clock,
    // so the line is connected by the time the box lands. Its animation is
    // restarted by hand (it is declared on a class that never changes, so
    // nothing else would replay it), and `redrawing` suppresses the fade.
    expect(anchor.classList.contains('lifted')).toBe(true);
    expect(anchor.classList.contains('redrawing')).toBe(true);
    expect(line.style.animation).toBe('');
    expect(line.style.animationDuration).toBe('320ms');
    line.dispatchEvent(new Event('animationend'));
    expect(anchor.classList.contains('redrawing')).toBe(false);
    // …and that duration stays on the line. Handing it back to the draw-on's
    // 520ms leaves the finished animation 61% through instead of done, and it
    // resumes: two fifths of the line un-draw and draw again as the box lands.
    expect(line.style.animationDuration).toBe('320ms');
  });

  it('draws it back on even when it never drew itself on to begin with', async () => {
    // A line the request was opened at carries `no-anim` — nothing appeared,
    // the human arrived at it. That says how it got there, and nothing about
    // how it comes home: the collapse is one line returning to the node, which
    // every line does. Passing over these was why the squiggle often just
    // reappeared under the landing box instead of drawing.
    const { container } = renderOpen({ peek: true, drewOn: false });
    const anchor = container.querySelector('.activity-live') as HTMLElement;
    const line = anchor.querySelector('.connector-line') as SVGPathElement;
    await userEvent.click(await screen.findByRole('button', { name: 'Close' }));
    expect(anchor.classList.contains('redrawing')).toBe(true);
    expect(line.style.animationDuration).toBe('320ms');
    // A step naming a new turn mid-collapse remounts the connector and takes
    // this <path> with it, so the draw is cancelled rather than ended — the
    // entry must still lose `redrawing`, or every later expand loses its fade.
    line.dispatchEvent(new Event('animationcancel'));
    expect(anchor.classList.contains('redrawing')).toBe(false);
  });

  it('paints no disc of its own: the entry keeps the only one', () => {
    const { container } = renderOpen({ peek: true });
    // The open activity's loading indicator is one element from end to end.
    // The sheet used to paint a copy over the inline disc and hide that one,
    // and the two frames between hiding one and painting the other are the
    // sheet's first paint of a feed that can run thousands of steps, so the
    // loader blinked out for as much as 300ms. Nothing here takes its place;
    // the row it sits in is raised over the scrim instead (styles.css).
    expect(container.querySelector('.activity-sheet .activity-action-node')).toBeNull();
    expect(container.querySelector('.activity-live .activity-action-node .spinner')).toBeInTheDocument();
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

  // The one piece of the FLIP's geometry that IS testable here, because it
  // only needs `offsetHeight` to behave like layout does — an explicit inline
  // height wins over the content's own. The open measures its "Last" off the
  // live box, so a stale inverted `height` of ours on that box would be read
  // back as the expanded height: the reveal (and this counter-offset, which is
  // derived from the same number) would then have nothing to animate, and the
  // box would only reach its real height when the settle cleared the inline
  // pixels — one frame, at the end. Under StrictMode, which is how the app
  // mounts (main.tsx) and which double-invokes this layout effect, that is
  // exactly what happened.
  it('measures the expanded height off a box carrying none of its own pixels', () => {
    const PEEK_H = 200;
    const NATURAL_H = 600;
    const rect = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        const h = this.classList.contains('activity-peek-box') ? PEEK_H : 0;
        return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: h, width: 0, height: h } as DOMRect;
      });
    const spy = vi
      .spyOn(HTMLElement.prototype, 'offsetHeight', 'get')
      .mockImplementation(function (this: HTMLElement) {
        if (!this.classList.contains('activity-sheet-box')) return 0;
        // what layout would answer: our own inline height if we left one on it
        return this.style.height ? parseFloat(this.style.height) : NATURAL_H;
      });
    try {
      const { container } = render(
        <React.StrictMode>
          <Fixture peek open={false} />
        </React.StrictMode>,
      );
      render(
        <React.StrictMode>
          <Fixture peek open />
        </React.StrictMode>,
        { container },
      );
      // the peek box shows the feed's tail, so the reveal is bottom-anchored:
      // the feed rides up by the whole of what the box is about to gain
      const feed = container.querySelector('.activity-sheet-box .activity-feed') as HTMLElement;
      expect(feed.style.marginTop).toBe(`${PEEK_H - NATURAL_H}px`);
    } finally {
      spy.mockRestore();
      rect.mockRestore();
    }
  });

  // The head strip is the one piece of the box's chrome the reveal cannot
  // crop: it sits outside the feed's clip so the header content can fly on
  // beyond the box's bounds, and the box's height can't squeeze it below its
  // own content. So a box morphing to *nothing*, which is what a finished
  // turn with no peek box to land on does, painted a full strip over the
  // conversation from the mount through to the unmount that snapped it away.
  // Its fill and divider are held transparent until the morph plays and
  // dissolved again as the box deflates (over CHROME_TRANSITION, which is what
  // makes either end a fade rather than a jump).
  it('dissolves the head strip when there is no peek box to land on', async () => {
    const { container } = renderOpen({ peek: false });
    const head = container.querySelector('.activity-sheet .activity-head') as HTMLElement;
    // inverted: unpainted before the morph plays, and the wait for that is a
    // whole feed's layout, not a frame
    expect(head.style.backgroundColor).toBe('transparent');
    expect(head.style.borderBottomColor).toBe('transparent');
    // …handed back to the stylesheet's own as the box unfurls
    await waitFor(() => expect(head.style.backgroundColor).toBe(''));
    expect(head.style.borderBottomColor).toBe('');
    await userEvent.click(await screen.findByRole('button', { name: 'Close' }));
    expect(head.style.backgroundColor).toBe('transparent');
    expect(head.style.borderBottomColor).toBe('transparent');
    expect(head.style.transition).toContain('background-color');
  });

  // …while a box landing on a peek box fades none of it: that strip's chrome
  // is what the sheet's own lands on, pixel for pixel, and dissolving it would
  // break the very handoff the landing is.
  it('keeps the head strip painted when it lands on a peek box', async () => {
    const { container } = renderOpen({ peek: true });
    const head = container.querySelector('.activity-sheet .activity-head') as HTMLElement;
    expect(head.style.backgroundColor).toBe('');
    await userEvent.click(await screen.findByRole('button', { name: 'Close' }));
    expect(head.style.backgroundColor).toBe('');
    expect(head.style.borderBottomColor).toBe('');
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
