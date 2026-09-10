// The hovered web link's URL shown at the foot of the window (link-status.ts).
import { afterEach, describe, expect, it } from 'vitest';

import { installLinkStatus } from './link-status';

installLinkStatus(); // once per window at startup, as main.tsx does

afterEach(() => {
  document.body.innerHTML = '';
});

const bubble = (): HTMLElement | null => document.querySelector('.link-status');

function mount(html: string): HTMLElement {
  const host = document.createElement('div');
  host.innerHTML = html;
  document.body.appendChild(host);
  return host;
}

function over(el: Element, init: MouseEventInit = {}): void {
  el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, ...init }));
}

function out(el: Element, to: Element | null): void {
  el.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: to }));
}

describe('link status', () => {
  it('shows the URL of a hovered web link', () => {
    const host = mount('<a href="https://example.org/docs?q=1" target="_blank">docs</a>');
    over(host.querySelector('a')!);
    expect(bubble()?.textContent).toBe('https://example.org/docs?q=1');
  });

  it('keeps showing it while the pointer moves onto an element inside the link', () => {
    const host = mount('<a href="https://example.org/"><code>x</code> y</a><p>after</p>');
    const a = host.querySelector('a')!;
    const code = host.querySelector('code')!;
    over(a);
    out(a, code);
    over(code);
    expect(bubble()?.textContent).toBe('https://example.org/');
  });

  it('hides it when the pointer leaves the link', () => {
    const host = mount('<a href="https://example.org/"><code>x</code></a><p>after</p>');
    const code = host.querySelector('code')!;
    over(code);
    out(code, host.querySelector('p'));
    expect(bubble()).toBeNull();
  });

  it('hides it when the pointer leaves the window', () => {
    const host = mount('<a href="https://example.org/">x</a>');
    const a = host.querySelector('a')!;
    over(a);
    out(a, null);
    expect(bubble()).toBeNull();
  });

  it('shows nothing for a link that does not open in the browser', () => {
    const host = mount(
      `<a href="mailto:ada@host.local">mail</a><a href="${window.location.origin}/#task=abc">same origin</a>`,
    );
    for (const a of host.querySelectorAll('a')) over(a);
    expect(bubble()).toBeNull();
  });

  it('moves to the other corner when the link is under it', () => {
    const host = mount('<a href="https://example.org/">x</a>');
    const proto = HTMLElement.prototype;
    const rect = proto.getBoundingClientRect;
    proto.getBoundingClientRect = function (this: HTMLElement) {
      return this.classList.contains('link-status')
        ? DOMRect.fromRect({ x: 4, y: 570, width: 200, height: 26 })
        : rect.call(this);
    };
    try {
      over(host.querySelector('a')!, { clientX: 50, clientY: 580 });
      expect(bubble()?.classList.contains('right')).toBe(true);
    } finally {
      proto.getBoundingClientRect = rect;
    }
  });
});
