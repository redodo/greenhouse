import { describe, expect, it } from 'vitest';
import { render, act } from '@testing-library/react';
import React, { useRef } from 'react';
import { useScrollFade, useScrollShadow } from './scroll-shadow';

// jsdom lays nothing out, so the scroll geometry is stubbed on the element the
// hook measures. `size` is the scroller's height, `content` its content height.
function Scroller({ size, content }: { size: number; content: number }): React.JSX.Element {
  const ref = useRef<HTMLDivElement | null>(null);
  useScrollShadow(ref);
  return (
    <div
      data-testid="list"
      ref={(el) => {
        if (el) {
          Object.defineProperty(el, 'clientHeight', { value: size, configurable: true });
          Object.defineProperty(el, 'scrollHeight', { value: content, configurable: true });
        }
        ref.current = el;
      }}
    />
  );
}

async function frame(): Promise<void> {
  await act(async () => {
    await new Promise((r) => requestAnimationFrame(r));
  });
}

describe('scroll shadows', () => {
  it('marks only the edges that have content past them', async () => {
    const { getByTestId } = render(<Scroller size={100} content={300} />);
    const el = getByTestId('list');

    // At rest at the top: nothing above, plenty below.
    expect(el.dataset.shadowTop).toBe('off');
    expect(el.dataset.shadowBottom).toBe('on');

    el.scrollTop = 120;
    await act(async () => {
      el.dispatchEvent(new Event('scroll'));
    });
    await frame();
    expect(el.dataset.shadowTop).toBe('on');
    expect(el.dataset.shadowBottom).toBe('on');

    el.scrollTop = 200; // bottom
    await act(async () => {
      el.dispatchEvent(new Event('scroll'));
    });
    await frame();
    expect(el.dataset.shadowTop).toBe('on');
    expect(el.dataset.shadowBottom).toBe('off');
  });

  it('shows no shadow at all when the content fits', async () => {
    const { getByTestId } = render(<Scroller size={300} content={300} />);
    const el = getByTestId('list');
    expect(el.dataset.shadowTop).toBe('off');
    expect(el.dataset.shadowBottom).toBe('off');
  });

  it('re-measures when rows arrive', async () => {
    const { getByTestId } = render(<Scroller size={300} content={300} />);
    const el = getByTestId('list');
    expect(el.dataset.shadowBottom).toBe('off');

    Object.defineProperty(el, 'scrollHeight', { value: 900, configurable: true });
    await act(async () => {
      el.appendChild(document.createElement('div'));
    });
    await frame();
    expect(el.dataset.shadowBottom).toBe('on');
  });

  // Both hooks write into the subtree their own MutationObserver is watching, so
  // a write that says nothing new still wakes the observer, which schedules the
  // next measure, which writes again: one row arriving used to leave a
  // requestAnimationFrame running for the life of the element.
  it('stops writing once the answer settles', async () => {
    const { getByTestId } = render(<Scroller size={100} content={300} />);
    const el = getByTestId('list');
    await act(async () => {
      el.appendChild(document.createElement('div'));
    });

    let writes = 0;
    const spy = new MutationObserver((records) => {
      writes += records.length;
    });
    spy.observe(el, { attributes: true });
    for (let i = 0; i < 6; i++) await frame();
    spy.disconnect();
    expect(writes).toBe(0);
  });
});

// The nav rail's variant: the same measurement expressed as a 0..1 ramp per
// edge, written on a *host* element (the scroller's parent, which paints the
// fades) rather than on the scroller.
function Faded({
  size,
  content,
  ramp,
}: {
  size: number;
  content: number;
  ramp: number;
}): React.JSX.Element {
  const ref = useRef<HTMLDivElement | null>(null);
  const host = useRef<HTMLDivElement | null>(null);
  useScrollFade(ref, host, ramp);
  return (
    <div data-testid="host" ref={host}>
      <div
        data-testid="list"
        ref={(el) => {
          if (el) {
            Object.defineProperty(el, 'clientHeight', { value: size, configurable: true });
            Object.defineProperty(el, 'scrollHeight', { value: content, configurable: true });
          }
          ref.current = el;
        }}
      />
    </div>
  );
}

const ramps = (host: HTMLElement): [string, string] => [
  host.style.getPropertyValue('--fade-top'),
  host.style.getPropertyValue('--fade-bottom'),
];

describe('scroll fades', () => {
  it('sizes each edge by how far the scroll is from it', async () => {
    const { getByTestId } = render(<Faded size={100} content={400} ramp={50} />);
    const el = getByTestId('list');
    const host = getByTestId('host');

    // At the top: nothing above, and 300px hidden below — far past the ramp.
    expect(ramps(host)).toEqual(['0.000', '1.000']);

    // A nudge off the top is a *part* of a fade, proportional to the offset (the
    // 2px edge slack comes off first: 27 - 2 = 25, half of the 50px ramp).
    el.scrollTop = 27;
    await act(async () => {
      el.dispatchEvent(new Event('scroll'));
    });
    await frame();
    expect(ramps(host)).toEqual(['0.500', '1.000']);

    // ...and symmetrically as the bottom comes into reach.
    el.scrollTop = 288;
    await act(async () => {
      el.dispatchEvent(new Event('scroll'));
    });
    await frame();
    expect(ramps(host)).toEqual(['1.000', '0.200']);

    el.scrollTop = 300; // hard against the bottom
    await act(async () => {
      el.dispatchEvent(new Event('scroll'));
    });
    await frame();
    expect(ramps(host)).toEqual(['1.000', '0.000']);
  });

  it('leaves both edges at nothing when the content fits', async () => {
    const { getByTestId } = render(<Faded size={300} content={300} ramp={50} />);
    expect(ramps(getByTestId('host'))).toEqual(['0.000', '0.000']);
  });
});
