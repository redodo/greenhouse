// The one part of ./setup.ts worth its own test: the web storage it puts on the
// global. The rest of that file stands in for something jsdom leaves out, so a
// case that needs it says so by failing on the spot; storage instead breaks
// every test that mounts <App>, all at once, with `Cannot read properties of
// undefined (reading 'getItem')` from inside React's mount. That reads as 186
// broken components rather than as one global that came from the wrong realm, so
// pin it here, where the name of the file is the answer.
//
// Asserted through the bare `localStorage` binding on purpose: that is how the
// renderer reaches storage, and it is the binding Vitest's global population
// leaves as Node's own under Node 26 while `globalThis.jsdom.window.localStorage`
// stays perfectly fine.
import { afterEach, describe, expect, it } from 'vitest';

const jsdomWindow = (globalThis as { jsdom?: { window: Window } }).jsdom?.window;

describe('the renderer test environment', () => {
  afterEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it("hands the renderer jsdom's own web storage", () => {
    expect(jsdomWindow).toBeDefined();
    expect(localStorage).toBe(jsdomWindow?.localStorage);
    expect(sessionStorage).toBe(jsdomWindow?.sessionStorage);
  });

  it('round-trips a value, the way the sidebar keeps its width', () => {
    expect(localStorage.getItem('sidebarW')).toBeNull();
    localStorage.setItem('sidebarW', '420');
    expect(Number(localStorage.getItem('sidebarW'))).toBe(420);
    localStorage.removeItem('sidebarW');
    expect(localStorage.getItem('sidebarW')).toBeNull();
  });
});
