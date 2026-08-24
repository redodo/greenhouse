// The widget frame (design/widget-demos-spike.md, and
// design/widget-attachment-spike.md for why it is a Markdown attachment). What's
// worth pinning is the part that is a security property rather than a look:
// which URL the frame loads, and which capabilities it is granted. Both are one
// attribute away from being wrong in a way nothing would visibly complain about.
// The height comes with it now, since the URL is the only thing carrying it.
import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { WidgetCard, parseWidgetUrl, widgetFrameUrl } from './WidgetCard';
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
