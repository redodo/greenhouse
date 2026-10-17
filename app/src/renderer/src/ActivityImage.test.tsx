import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, waitFor } from '@testing-library/react';
import React from 'react';
import { ActItem, ActivityPeek, appendActivityItem, mergeImageReads, recentImages } from './ActivityPane';
import { HOVER_TIP_GAP, HOVER_TIP_MARGIN } from './hover-tip';
import type { ActivityItem } from './env';

// A **visual image read** arrives as two steps — the `Read` naming the file, then
// the result carrying the picture the model was shown (orchestrator activity.ts
// keeps its bytes in the request's workspace and stamps `image` on that result).
// The feed folds the two into one row, so the picture hangs off the *path*, which
// is the row a human recognises; the result step, which for a visual read says
// nothing else, goes.
const SHOT = 'attachment://act/a1b2c3d4/aa11bb22.png';
const read = (file: string, ts = 1): ActivityItem => ({ kind: 'tool', tool: 'Read', text: file, ts });
const picture = (file: string, image = SHOT): ActivityItem => ({ kind: 'result', text: file, image });

describe('a visual image read in the activity feed', () => {
  it('folds the picture onto the path it is of', () => {
    const items = mergeImageReads([
      { kind: 'tool', tool: 'Bash', text: 'bash scripts/screenshot.sh' },
      { kind: 'result', text: 'wrote .agent/attachments/screenshot.png' },
      read('/workspace/repo/.agent/attachments/screenshot.png'),
      picture('/workspace/repo/.agent/attachments/screenshot.png'),
    ]);

    expect(items).toHaveLength(3); // the read's result row folded away
    expect(items[2]).toMatchObject({ tool: 'Read', image: SHOT, ts: 1 });
  });

  it('appends a live picture onto the read already in the feed', () => {
    const before = [read('/tmp/frame.png')];
    const after = appendActivityItem(before, picture('/tmp/frame.png'));

    expect(after).toHaveLength(1);
    expect(after[0].image).toBe(SHOT);
    expect(before[0].image).toBeUndefined(); // the feed's own array is never mutated
  });

  it('keeps parallel reads apart, and gives a re-read its own row', () => {
    const items = mergeImageReads([
      read('/tmp/a.png'),
      read('/tmp/b.png'),
      picture('/tmp/b.png', 'attachment://act/a1b2c3d4/b.png'),
      picture('/tmp/a.png', 'attachment://act/a1b2c3d4/a.png'),
      // the same file looked at again after a change: its own picture, its own row
      read('/tmp/a.png'),
      picture('/tmp/a.png', 'attachment://act/a1b2c3d4/a2.png'),
    ]);

    expect(items.map((i) => [i.text, i.image])).toEqual([
      ['/tmp/a.png', 'attachment://act/a1b2c3d4/a.png'],
      ['/tmp/b.png', 'attachment://act/a1b2c3d4/b.png'],
      ['/tmp/a.png', 'attachment://act/a1b2c3d4/a2.png'],
    ]);
  });

  it('leaves a picture on its own row when the read it belongs to is not there', () => {
    // The feed is a tail (MAX_ACTIVITY_ITEMS), and an MCP tool answering with a
    // screenshot has no `Read` step at all — either way the picture is still
    // shown, just on the step that carried it.
    const items = mergeImageReads([{ kind: 'result', text: 'captured the window', image: SHOT }]);

    expect(items).toHaveLength(1);
    expect(items[0].image).toBe(SHOT);
  });

  it('shows the picture on hover of the path, and only then', () => {
    const { container, getByText } = render(<ActItem it={{ ...read('/tmp/frame.png'), image: SHOT }} />);

    // Nothing is fetched until the pointer arrives: no <img> exists yet.
    expect(container.querySelector('.act-image-badge')).not.toBeNull();
    expect(document.querySelector('.hover-tip img')).toBeNull();

    fireEvent.mouseEnter(getByText('/tmp/frame.png'));
    expect(document.querySelector<HTMLImageElement>('.hover-tip-image img')?.src).toBe(SHOT);

    fireEvent.mouseLeave(getByText('/tmp/frame.png'));
    expect(document.querySelector('.hover-tip')).toBeNull();
  });

  // jsdom gives every element a 0x0 rect, so the glyph the tip is placed off is
  // the one thing worth measuring here: these plant a real one on it.
  const hoverAt = (top: number, bottom: number) => {
    const { container } = render(<ActItem it={{ ...read('/tmp/frame.png'), image: SHOT }} />);
    const badge = container.querySelector('.act-image-badge')!;
    badge.getBoundingClientRect = () =>
      ({ left: 300, right: 320, top, bottom, width: 20, height: bottom - top }) as DOMRect;
    fireEvent.mouseEnter(container.querySelector('.act-image')!);
    const cards = document.querySelectorAll<HTMLElement>('.hover-tip');
    return cards[cards.length - 1]; // this render's, with earlier ones still mounted
  };

  it('takes the side of the glyph with the most room, and centres on it', () => {
    // A step low in the feed: the window has far more room above the glyph
    // (1024x680) than beside it (684x744), so the picture goes above — and sits
    // one gap over it, centred on the glyph as far as the window allows.
    const above = hoverAt(700, 716);
    expect(above.classList.contains('hover-tip-side-above')).toBe(true);
    expect(above.style.top).toBe(`${700 - HOVER_TIP_GAP}px`);
    expect(above.style.getPropertyValue('--hover-tip-max-h')).toBe(`${700 - HOVER_TIP_MARGIN - HOVER_TIP_GAP}px`);

    // A step halfway down it: neither above nor below has the height to beat the
    // room beside the glyph, so the picture goes there, vertically centred on it.
    const right = hoverAt(380, 396);
    expect(right.classList.contains('hover-tip-side-right')).toBe(true);
    expect(right.style.left).toBe(`${320 + HOVER_TIP_GAP}px`);
    expect(right.style.getPropertyValue('--hover-tip-max-w')).toBe(
      `${window.innerWidth - HOVER_TIP_MARGIN - 320 - HOVER_TIP_GAP}px`,
    );
  });

  it('never puts the picture to the left of the glyph', () => {
    // Whichever side wins, the feed the picture came from stays uncovered: the
    // card's own left edge is never left of the glyph's.
    for (const [top, bottom] of [
      [20, 36],
      [380, 396],
      [700, 716],
    ]) {
      const card = hoverAt(top, bottom);
      expect(card.classList.contains('hover-tip-side-left')).toBe(false);
      if (card.classList.contains('hover-tip-side-right')) expect(Number.parseInt(card.style.left)).toBeGreaterThan(320);
    }
  });

  it('leaves an ordinary step alone', () => {
    const { container } = render(<ActItem it={{ kind: 'tool', tool: 'Read', text: 'src/index.ts' }} />);

    expect(container.querySelector('.act-image-badge')).toBeNull();
    fireEvent.mouseEnter(container.querySelector('.act-text')!);
    expect(document.querySelector('.hover-tip')).toBeNull();
  });
});

// The live peek box shows the turn's pictures as a row between the thought and
// the steps, so finding what the agent looked at does not take opening the sheet.
describe('the peek box row of pictures', () => {
  const seen = (file: string, image: string): ActivityItem => ({ ...read(file), image });
  const feed = [
    seen('/tmp/a.png', 'attachment://act/a1b2c3d4/a.png'),
    { kind: 'tool', tool: 'Bash', text: 'cargo test' } as ActivityItem,
    seen('/tmp/b.png', 'attachment://act/a1b2c3d4/b.png'),
    // read again without a change: the same content-addressed URL
    seen('/tmp/a.png', 'attachment://act/a1b2c3d4/a.png'),
    seen('/tmp/c.png', 'attachment://act/a1b2c3d4/c.png'),
  ];

  it('lists the newest picture first, each one once', () => {
    expect(recentImages(feed).map((i) => i.image)).toEqual([
      'attachment://act/a1b2c3d4/c.png',
      'attachment://act/a1b2c3d4/a.png',
      'attachment://act/a1b2c3d4/b.png',
    ]);
    expect(recentImages(feed, 2)).toHaveLength(2);
  });

  it('enlarges a tile without opening the sheet, and steps through the row', () => {
    const onOpen = vi.fn();
    const { container } = render(<ActivityPeek items={feed} status="Agent is working…" spin onOpen={onOpen} />);
    const tiles = Array.from(container.querySelectorAll<HTMLImageElement>('.peek-image'));
    expect(tiles.map((t) => t.getAttribute('src'))).toEqual(recentImages(feed).map((i) => i.image));

    fireEvent.click(tiles[1]);
    const enlarged = document.querySelector('.img-modal')!;
    expect(enlarged.getAttribute('src')).toBe('attachment://act/a1b2c3d4/a.png');
    expect(document.querySelector('.img-modal-count')?.textContent).toBe('2 / 3');
    fireEvent.click(document.querySelectorAll('.img-modal-step')[1]);
    expect(enlarged.getAttribute('src')).toBe('attachment://act/a1b2c3d4/b.png');

    // clicks on the lightbox reach the peek box's React ancestors through the
    // portal, and none of them is a click on the box
    fireEvent.click(document.querySelector('.img-modal-backdrop')!);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('has no row while the turn has no pictures', () => {
    const { container } = render(
      <ActivityPeek items={[read('src/index.ts')]} status="Agent is working…" spin onOpen={() => {}} />,
    );
    expect(container.querySelector('.peek-images')).toBeNull();
  });
  // The agent display (Configuration → Agent settings): its current frame comes
  // first, and enlarging it follows the display rather than the pictures.
  it('shows the agent display first and keeps its lightbox on the newest frame', () => {
    const frame = (n: number): string => `data:image/jpeg;base64,${n}`;
    const onOpen = vi.fn();
    const peek = (display: string): React.ReactElement => (
      <ActivityPeek items={feed} display={display} status="Agent is working…" spin onOpen={onOpen} />
    );
    const { container, rerender } = render(peek(frame(1)));
    const live = container.querySelector<HTMLImageElement>('.peek-images > .peek-display img')!;
    expect(live.getAttribute('src')).toBe(frame(1));
    expect(container.querySelector('.peek-display-badge')?.textContent).toBe('Live');
    expect(container.querySelectorAll('.peek-image')).toHaveLength(3);

    fireEvent.click(live);
    // Enlarged, the display is live video, showing the newest frame until its
    // first frame arrives.
    expect(document.querySelector('.display-player video')?.getAttribute('poster')).toBe(frame(1));
    expect(document.querySelector('.img-modal-count')).toBeNull();
    rerender(peek(frame(2)));
    expect(document.querySelector('.display-player video')?.getAttribute('poster')).toBe(frame(2));
    expect(onOpen).not.toHaveBeenCalled();
  });

  // The display's sound has its controls in the enlarged display only, which
  // opens muted each time; the tile is a frame and has no sound.
  it('plays the agent display sound only from the enlarged display', async () => {
    const { container } = render(
      <ActivityPeek items={feed} taskId="t1" display="data:image/jpeg;base64,1" status="Agent is working…" spin onOpen={() => {}} />,
    );
    expect(document.querySelector('.display-player-mute')).toBeNull();
    const tile = container.querySelector('.peek-display img')!;
    fireEvent.click(tile);
    const enlarged = document.querySelector<HTMLVideoElement>('.display-player video')!;
    const mute = document.querySelector<HTMLButtonElement>('.display-player-mute')!;
    const slider = document.querySelector<HTMLInputElement>('.display-player-slider')!;
    expect(enlarged.muted).toBe(true);
    expect(mute.getAttribute('aria-label')).toBe('Unmute');
    expect(slider.value).toBe('0');
    fireEvent.click(mute);
    expect(enlarged.muted).toBe(false);
    expect(slider.value).toBe('1');

    // The slider sets the volume, mutes at zero, and unmuting returns to where
    // it was before.
    fireEvent.change(slider, { target: { value: '0.4' } });
    expect(enlarged.volume).toBe(0.4);
    fireEvent.change(slider, { target: { value: '0' } });
    expect(enlarged.muted).toBe(true);
    fireEvent.click(mute);
    expect(enlarged.muted).toBe(false);
    expect(slider.value).toBe('0.4');

    // Then the lightbox closes: the next time it opens it is muted again, at
    // the volume it was last set to.
    vi.stubGlobal('matchMedia', () => ({ matches: true })); // close without the FLIP jsdom cannot run
    fireEvent.click(document.querySelector('.img-modal-backdrop')!);
    await waitFor(() => expect(document.querySelector('.img-modal-backdrop')).toBeNull());
    fireEvent.click(tile);
    expect(document.querySelector('.display-player-mute')?.getAttribute('aria-label')).toBe('Unmute');
    expect(document.querySelector<HTMLVideoElement>('.display-player video')!.muted).toBe(true);
    fireEvent.click(document.querySelector('.display-player-mute')!);
    expect(document.querySelector<HTMLVideoElement>('.display-player video')!.volume).toBe(0.4);
    vi.unstubAllGlobals();
  });

  it('shows the agent display before the agent has looked at any picture', () => {
    const { container } = render(
      <ActivityPeek
        items={[read('src/index.ts')]}
        display="data:image/jpeg;base64,1"
        status="Agent is working…"
        spin
        onOpen={() => {}}
      />,
    );
    expect(container.querySelector('.peek-display')).not.toBeNull();
    expect(container.querySelector('.peek-image')).toBeNull();
    // nothing to divide the display from yet
    expect(container.querySelector('.peek-divider')).toBeNull();
  });

  it('divides the agent display from the pictures', () => {
    const { container } = render(
      <ActivityPeek items={feed} display="data:image/jpeg;base64,1" status="Agent is working…" spin onOpen={() => {}} />,
    );
    const row = Array.from(container.querySelector('.peek-images')!.children).map((el) => el.className);
    expect(row.slice(0, 3)).toEqual(['peek-display', 'peek-divider', 'peek-image']);
  });

  // Per the "don't replay" rule in design/animations.md: the row opens only
  // when it comes up while the human watches, not when the peek box mounts
  // with it, and not for a display frame that was already showing.
  it('opens the row only for a picture or display that arrives live', () => {
    const peek = (items: ActivityItem[], display: string | null = null, displaySeeded = false): React.ReactElement => (
      <ActivityPeek
        items={items}
        display={display}
        displaySeeded={displaySeeded}
        status="Agent is working…"
        spin
        onOpen={() => {}}
      />
    );
    const steps = [read('src/index.ts')];
    const arriving = (c: HTMLElement): boolean => c.querySelector('.peek-images')!.classList.contains('arriving');

    expect(arriving(render(peek(feed)).container)).toBe(false);

    const live = render(peek(steps));
    live.rerender(peek(feed));
    expect(arriving(live.container)).toBe(true);

    const shown = render(peek(steps));
    shown.rerender(peek(steps, 'data:image/jpeg;base64,1', true));
    expect(arriving(shown.container)).toBe(false);

    const started = render(peek(steps));
    started.rerender(peek(steps, 'data:image/jpeg;base64,1'));
    expect(arriving(started.container)).toBe(true);
  });
});
