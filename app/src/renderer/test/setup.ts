import '@testing-library/jest-dom/vitest';
import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';

// jsdom implements no layout, so it has no scrollIntoView at all — a component
// that scrolls something into view (a file sheet opened at a line, a chat
// scrolling to its newest turn) would throw on mount rather than fail an
// assertion. Stub it as a no-op so those paths are exercisable.
if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = function scrollIntoView(): void {};
}

// Unmount React trees between tests so each case starts from a clean DOM.
afterEach(() => {
  cleanup();
});
