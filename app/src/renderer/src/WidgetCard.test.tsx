// The widget frame (design/widget-demos-spike.md, and
// design/widget-attachment-spike.md for why it is a Markdown attachment). What's
// worth pinning is the part that is a security property rather than a look:
// which URL the frame loads, and which capabilities it is granted. Both are one
// attribute away from being wrong in a way nothing would visibly complain about.
// The height comes with it now, since the URL is the only thing carrying it.
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  WidgetCard,
  emphasizedDecelerate,
  cropLayerKeyframes,
  emphasizedEasing,
  flightKeyframes,
  parseWidgetUrl,
  widgetFrameUrl,
} from './WidgetCard';
import { DrawingSinkProvider } from './drawing';
import { playActionSound } from './sounds';

vi.mock('./sounds', async (original) => ({
  ...(await original<typeof import('./sounds')>()),
  playActionSound: vi.fn(() => 0),
}));
import { mdToHtml } from './markdown';

const uuid = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const stored = `attachment://widget/${uuid}.html`;

describe('widgetFrameUrl', () => {
  it('turns the stored bundle into a per-widget origin, carrying the app mode', () => {
    expect(widgetFrameUrl(stored, 'light')).toBe(`widget://${uuid}/index.html?theme=light`);
    // Anything but 'light' is dark — a widget gets a hint it can trust, not a
    // pass-through of whatever the attribute happened to say.
    expect(widgetFrameUrl(stored, undefined)).toMatch(/\?theme=dark$/);
    expect(widgetFrameUrl(stored, 'nonsense')).toMatch(/\?theme=dark$/);
    // The height rides on the stored URL and must not leak into the frame's.
    expect(widgetFrameUrl(`${stored}?height=380`, 'light')).toBe(
      `widget://${uuid}/index.html?theme=light`,
    );
  });

  it('refuses anything that is not a stored widget bundle', () => {
    for (const url of [
      `attachment://img/${uuid}.png`, // another bucket — never framed
      `attachment://widget/${uuid}.js`,
      'widget://evil/index.html',
      'https://example.com/x.html',
      '',
    ]) {
      expect(widgetFrameUrl(url), url).toBeNull();
    }
  });
});

// The height is the one dimension a widget chooses, and with the widget table
// gone the stored URL's query is the only thing carrying it — so a missing or
// nonsense one has to land on the default rather than on NaN, and an extreme one
// must not be able to turn the timeline into a scroll trap.
describe('parseWidgetUrl height', () => {
  it('reads the height the reference asked for, clamped to what a card can give', () => {
    expect(parseWidgetUrl(`${stored}?height=380`)?.height).toBe(380);
    expect(parseWidgetUrl(`${stored}?height=4000`)?.height).toBe(420);
    expect(parseWidgetUrl(`${stored}?height=10`)?.height).toBe(180);
  });

  it('falls back to the default when the query says nothing usable', () => {
    expect(parseWidgetUrl(stored)?.height).toBe(300);
    expect(parseWidgetUrl(`${stored}?height=`)?.height).toBe(300);
    expect(parseWidgetUrl(`${stored}?height=tall`)?.height).toBe(300);
    expect(parseWidgetUrl(`${stored}?theme=light`)?.height).toBe(300);
  });
});

describe('WidgetCard', () => {
  it('frames the bundle sandboxed, with no capabilities and no same-origin', () => {
    const { container } = render(<WidgetCard url={`${stored}?height=240`} label="Sound palette" />);
    const frame = container.querySelector('iframe')!;
    expect(frame.getAttribute('src')).toMatch(new RegExp(`^widget://${uuid}/index\\.html\\?theme=`));
    // allow-scripts and nothing else: no allow-same-origin (so the frame runs at
    // an opaque origin and can reach neither this window nor the store), no
    // top-navigation, no popups, no forms.
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
    // No permission delegation — a widget scrolled past cannot start playing
    // sound or reach for a camera.
    expect(frame.getAttribute('allow')).toBe('');
    expect(frame.style.height).toBe('240px');
  });

  it('says it is a widget, so a bundle cannot pass itself off as the app', () => {
    render(<WidgetCard url={stored} label="Sound palette" />);
    expect(screen.getByText('Sound palette')).toBeTruthy();
    expect(screen.getByText('widget')).toBeTruthy();
  });

  it('renders nothing for a reference whose bundle never made it into the store', () => {
    const { container } = render(<WidgetCard url="attachment://img/x.png" />);
    expect(container.querySelector('iframe')).toBeNull();
    expect(container.querySelector('.widget-card')).toBeNull();
  });
});

// The head's camera button puts a picture of the frame on the compose box in
// scope, through the same sink the drawing editor's "Copy to message" uses.
describe('WidgetCard screenshot', () => {
  const label = 'Screenshot to message';
  const shotUrl = `attachment://img/${uuid}.png`;

  // jsdom lays nothing out: the frame is given a rectangle at (10, 20),
  // 300x200.
  function setup() {
    const captureAttachment = vi.fn(async (_rect: unknown) => shotUrl);
    const put = vi.fn();
    vi.stubGlobal('api', { captureAttachment });
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0));
    const rect = HTMLIFrameElement.prototype.getBoundingClientRect;
    HTMLIFrameElement.prototype.getBoundingClientRect = () =>
      ({ left: 10, top: 20, right: 310, bottom: 220, width: 300, height: 200, x: 10, y: 20 }) as DOMRect;
    const scrollIntoView = vi.fn();
    const originalScroll = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = scrollIntoView;
    render(
      <DrawingSinkProvider value={{ put }}>
        <WidgetCard url={stored} label="Sound palette" />
      </DrawingSinkProvider>,
    );
    const restore = () => {
      vi.unstubAllGlobals();
      HTMLIFrameElement.prototype.getBoundingClientRect = rect;
      HTMLElement.prototype.scrollIntoView = originalScroll;
    };
    return { captureAttachment, put, scrollIntoView, restore };
  }
  const settle = (ms = 10) =>
    act(async () => {
      await new Promise((r) => setTimeout(r, ms));
    });

  it('has no button where there is no compose box to attach to', () => {
    render(<WidgetCard url={stored} label="Sound palette" />);
    expect(screen.queryByRole('button', { name: label })).toBeNull();
  });

  it('captures the frame and puts it on the compose box as an image, with the label unchanged', async () => {
    const t = setup();
    try {
      fireEvent.click(screen.getByRole('button', { name: label }));
      await settle();
      expect(t.captureAttachment).toHaveBeenCalledWith({ x: 10, y: 20, width: 300, height: 200 });
      // No name: an image thumbnail on the strip, not a file chip.
      expect(t.put).toHaveBeenCalledWith(undefined, shotUrl);
      // The button says what it did before, and the outcome is announced.
      expect(screen.getByRole('button', { name: label })).toBeTruthy();
      expect(screen.getByRole('status').textContent).toBe('Screenshot attached');
      // The shutter, which the Sounds settings can switch off.
      expect(playActionSound).toHaveBeenCalledWith('widgetScreenshot');
    } finally {
      t.restore();
    }
  });

  it('captures the whole frame from the top layer without scrolling, then puts it back', async () => {
    const t = setup();
    const shown: string[] = [];
    HTMLElement.prototype.showPopover = function (this: HTMLElement) {
      shown.push(this.tagName);
    };
    HTMLElement.prototype.hidePopover = function () {};
    try {
      const frame = document.querySelector('iframe')!;
      const before = frame.getAttribute('style');
      let during: { popover: string | null; position: string } | null = null;
      t.captureAttachment.mockImplementation(async () => {
        during = { popover: frame.getAttribute('popover'), position: frame.style.position };
        return shotUrl;
      });
      fireEvent.click(screen.getByRole('button', { name: label }));
      await settle();
      expect(t.scrollIntoView).not.toHaveBeenCalled();
      expect(shown[0]).toBe('IFRAME');
      expect(during).toEqual({ popover: 'manual', position: 'fixed' });
      expect(t.captureAttachment).toHaveBeenCalledWith({ x: 10, y: 20, width: 300, height: 200 });
      // Back in the conversation as it was.
      expect(frame.hasAttribute('popover')).toBe(false);
      expect(frame.getAttribute('style')).toBe(before);
    } finally {
      t.restore();
      delete (HTMLElement.prototype as { showPopover?: unknown }).showPopover;
      delete (HTMLElement.prototype as { hidePopover?: unknown }).hidePopover;
    }
  });

  it('focuses the compose box it attached to, caret after the text already there', async () => {
    const t = setup();
    // What the strip shows once the sink has put the screenshot: its thumbnail,
    // inside the compose box whose field should take the focus.
    const box = document.createElement('div');
    box.className = 'comment-box';
    box.innerHTML = `<div class="rich-input" contenteditable="true">Look at this</div>
      <div class="attach-thumb"><img src="${shotUrl}"></div>`;
    document.body.appendChild(box);
    // The flight runs here (the test setup stubs animate) and decodes the
    // screenshot first, which jsdom's images cannot do.
    const decode = HTMLImageElement.prototype.decode;
    HTMLImageElement.prototype.decode = () => Promise.resolve();
    try {
      fireEvent.click(screen.getByRole('button', { name: label }));
      await settle(30);
      const field = box.querySelector('.rich-input')!;
      expect(document.activeElement).toBe(field);
      const sel = window.getSelection()!;
      expect(sel.isCollapsed).toBe(true);
      expect(sel.anchorNode === field && sel.anchorOffset === field.childNodes.length).toBe(true);
    } finally {
      HTMLImageElement.prototype.decode = decode;
      box.remove();
      t.restore();
    }
  });

  it('attaches one screenshot for a double click, and takes another 200ms later', async () => {
    const t = setup();
    try {
      const button = screen.getByRole('button', { name: label });
      fireEvent.click(button);
      fireEvent.click(button);
      await settle();
      expect(t.captureAttachment).toHaveBeenCalledTimes(1);
      await settle(220);
      fireEvent.click(button);
      await settle();
      expect(t.captureAttachment).toHaveBeenCalledTimes(2);
    } finally {
      t.restore();
    }
  });
});

// The screenshot's move to its thumbnail: Material 3's emphasized easing along
// a curve that bends left of the straight line.
describe('the screenshot flight', () => {
  it('eases like Material 3 emphasized: slow start, most of the way by a third', () => {
    expect(emphasizedEasing(0)).toBe(0);
    expect(emphasizedEasing(1)).toBe(1);
    // The spec's joint between its two segments.
    expect(emphasizedEasing(0.166666)).toBeCloseTo(0.4, 3);
    expect(emphasizedEasing(0.05)).toBeLessThan(0.05);
    expect(emphasizedEasing(0.33)).toBeGreaterThan(0.85);
  });

  it('decelerates like Material 3 emphasized decelerate: most of the way at once', () => {
    expect(emphasizedDecelerate(0)).toBe(0);
    expect(emphasizedDecelerate(1)).toBe(1);
    expect(emphasizedDecelerate(0.1)).toBeGreaterThan(0.6);
  });

  it('starts on the frame, ends on the thumbnail, and bends left on the way', () => {
    const from = { left: 400, top: 200, width: 600, height: 300 };
    const to = { left: 420, top: 640, width: 62, height: 62 };
    const frames = flightKeyframes(from, to);
    const n = (v: unknown) => parseFloat(String(v));
    expect(frames[0]).toMatchObject({ left: '400px', top: '200px', width: '600px', height: '300px' });
    const last = frames[frames.length - 1];
    expect(n(last.left)).toBeCloseTo(420, 6);
    expect(n(last.top)).toBeCloseTo(640, 6);
    expect(n(last.width)).toBeCloseTo(62, 6);
    expect(n(last.borderRadius)).toBeCloseTo(7, 6);
    // Every centre on the way is at or left of the straight line between the
    // two centres, and some are well left of it.
    const lineX = (cy: number) => 700 + ((cy - 350) / (671 - 350)) * (451 - 700);
    const offsets = frames.map((f) => {
      const cx = n(f.left) + n(f.width) / 2;
      const cy = n(f.top) + n(f.height) / 2;
      return cx - lineX(cy);
    });
    expect(Math.max(...offsets)).toBeLessThan(1e-6);
    expect(Math.min(...offsets)).toBeLessThan(-40);
  });

  it('resizes on its own timing, done long before the move is', () => {
    const from = { left: 400, top: 200, width: 600, height: 300 };
    const to = { left: 420, top: 640, width: 62, height: 62 };
    const frames = flightKeyframes(from, to, { moveMs: 500, resizeMs: 250, steps: 60 });
    const width = (i: number) => parseFloat(String(frames[i].width));
    // Half way through the move (frame 30 of 60) the resize has finished.
    expect(width(30)).toBeCloseTo(62, 6);
    // A fifth of the way in, most of the shrinking has happened already.
    expect(width(12)).toBeLessThan(62 + (600 - 62) * 0.2);
  });

  it('crossfades to the thumbnail\'s crop while shrinking, and ends on it alone', () => {
    const crop = cropLayerKeyframes({ moveMs: 500, resizeMs: 250, steps: 60 });
    const at = (ms: number) => Number(crop[Math.round((ms / 500) * 60)].opacity);
    expect(at(0)).toBe(0);
    expect(at(100)).toBe(0);
    expect(at(175)).toBeGreaterThan(0.4);
    expect(at(175)).toBeLessThan(0.6);
    expect(at(250)).toBe(1);
    expect(Number(crop[crop.length - 1].opacity)).toBe(1);
  });

  it('never passes the thumbnail and turns back', () => {
    // The app's own layout: the thumbnail sits below the left part of a wide
    // frame. The earlier curve went left of the thumbnail and came back.
    const from = { left: 396, top: 306, width: 662, height: 320 };
    const to = { left: 395, top: 646, width: 62, height: 62 };
    const xs = flightKeyframes(from, to).map((f) => parseFloat(String(f.left)) + parseFloat(String(f.width)) / 2);
    for (let i = 1; i < xs.length; i++) expect(xs[i]).toBeLessThanOrEqual(xs[i - 1] + 1e-9);
  });

  it('never rises above where it started when the line runs mostly sideways', () => {
    const from = { left: 300, top: 20, width: 500, height: 150 };
    const to = { left: 20, top: 260, width: 52, height: 52 };
    const tops = flightKeyframes(from, to).map((f) => parseFloat(String(f.top)) + parseFloat(String(f.height)) / 2);
    expect(Math.min(...tops)).toBeCloseTo(95, 6);
  });
});

// The half that makes a widget an attachment rather than a card: it renders
// where it was written, so the agent can keep talking afterwards. markdown.tsx
// leaves a placeholder and the Markdown component portals the frame into it, the
// same arrangement a terminal recording uses — so what's pinned here is that the
// placeholder is emitted at all, in the right place, carrying what the frame
// needs, and that the generic attachment branch does not take it first.
describe('a widget reference in a message', () => {
  it('becomes a placeholder in the flow, with prose still around it', () => {
    const html = mdToHtml(`Try it: ![Sound palette](${stored}?height=380) and note the third row.`);
    expect(html).toContain('md-widget-mount');
    expect(html).toContain(`data-widget="${stored}?height=380"`);
    expect(html).toContain('data-widget-label="Sound palette"');
    // The words after it are still words, in the same paragraph.
    expect(html).toContain('and note the third row.');
    // Never an <img>: the attachment:// branch would render a broken one.
    expect(html).not.toContain('<img');
  });

  it('leaves other buckets to the branches that own them', () => {
    expect(mdToHtml(`![shot](attachment://img/${uuid}.png)`)).toContain('<img');
    expect(mdToHtml(`![shot](attachment://img/${uuid}.png)`)).not.toContain('md-widget-mount');
  });
});
