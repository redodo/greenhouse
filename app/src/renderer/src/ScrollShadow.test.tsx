import { describe, expect, it } from 'vitest';
import { render, act } from '@testing-library/react';
import React, { useRef } from 'react';
import { useScrollShadow } from './scroll-shadow';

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
});
