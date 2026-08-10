// The widget frame (design/widget-demos-spike.md). What's worth pinning is the
// part that is a security property rather than a look: which URL the frame
// loads, and which capabilities it is granted. Both are one attribute away from
// being wrong in a way nothing would visibly complain about.
import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { WidgetCard, WidgetStrip, widgetFrameUrl } from './WidgetCard';
import { carriesDemos } from './RequestDetail';
import { makeMessage, makeWidget } from './test-fixtures';

const uuid = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

describe('widgetFrameUrl', () => {
  it('turns the stored bundle into a per-widget origin, carrying the app mode', () => {
    expect(widgetFrameUrl(`attachment://widget/${uuid}.html`, 'light')).toBe(
      `widget://${uuid}/index.html?theme=light`,
    );
    // Anything but 'light' is dark — a widget gets a hint it can trust, not a
    // pass-through of whatever the attribute happened to say.
    expect(widgetFrameUrl(`attachment://widget/${uuid}.html`, undefined)).toMatch(/\?theme=dark$/);
    expect(widgetFrameUrl(`attachment://widget/${uuid}.html`, 'nonsense')).toMatch(/\?theme=dark$/);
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

describe('WidgetCard', () => {
  it('frames the bundle sandboxed, with no capabilities and no same-origin', () => {
    const { container } = render(<WidgetCard widget={makeWidget({ height: 240 })} />);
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
    render(<WidgetCard widget={makeWidget({ label: 'Sound palette' })} />);
    expect(screen.getByText('Sound palette')).toBeTruthy();
    expect(screen.getByText('widget')).toBeTruthy();
  });

  it('renders nothing for a row whose bundle never made it into the store', () => {
    const { container } = render(<WidgetCard widget={makeWidget({ url: 'attachment://img/x.png' })} />);
    expect(container.querySelector('iframe')).toBeNull();
    expect(container.querySelector('.widget-card')).toBeNull();
  });

  it('renders one frame per widget in a strip, and nothing when there are none', () => {
    const { container } = render(
      <WidgetStrip
        widgets={[makeWidget({ id: 'w1' }), makeWidget({ id: 'w2', label: 'Second' })]}
      />,
    );
    expect(container.querySelectorAll('iframe')).toHaveLength(2);
    const empty = render(<WidgetStrip widgets={[]} />);
    expect(empty.container.querySelector('.widget-strip')).toBeNull();
  });
});

// Which conversation message a turn's widgets and previews hang off. A widget
// served to illustrate a question was being dropped on the floor: only a
// submission claimed its turn's demos, so ending the turn with ask_human left
// the human reading the question with no sign the demo existed.
describe('carriesDemos (which message a turn’s demos attach to)', () => {
  it('claims them for both ways an agent ends a work turn', () => {
    expect(carriesDemos(makeMessage({ kind: 'submission', turn_id: 'tn1' }))).toBe(true);
    expect(carriesDemos(makeMessage({ kind: 'questions', turn_id: 'tn1' }))).toBe(true);
  });

  it('claims nothing for a message with no turn, or one that never ended a turn', () => {
    expect(carriesDemos(makeMessage({ kind: 'submission', turn_id: null }))).toBe(false);
    expect(carriesDemos(makeMessage({ kind: 'request', author: 'human', turn_id: null }))).toBe(false);
    expect(carriesDemos(makeMessage({ kind: 'commits', turn_id: 'tn1' }))).toBe(false);
  });
});
