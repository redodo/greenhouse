// h/l step the request page's tabs, but not while an overlay holds the
// keyboard (overlayHoldsKeyboard in overlay-escape.ts): the press was aimed at
// the sheet stack, lightbox or confirm on top, and stepping the tabs would
// change the page behind its scrim.
import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import RequestDetail from './RequestDetail';
import Backdrop from './backdrop';
import { makeCommit, makeConfig, makeFile, makeProject, makeReview } from './test-fixtures';

const commits = [makeCommit({ sha: 'aaa1111', shortSha: 'aaa1111', subject: 'app: first' })];

function installApi(): void {
  const api: Record<string, any> = {
    getReview: vi.fn().mockResolvedValue(makeReview({ diff: { files: [makeFile()] }, commits })),
    getDiff: vi.fn(async (_source: unknown, ref: string) => ({ ref, files: [makeFile()] })),
    getDiffContext: vi.fn().mockResolvedValue({ lines: [] }),
    getConversation: vi.fn().mockResolvedValue({ messages: [], previews: [], widgets: [], suggestions: [] }),
    getActivity: vi.fn().mockResolvedValue({ items: [] }),
    getConfig: vi.fn().mockResolvedValue(makeConfig()),
    getProject: vi.fn().mockResolvedValue(makeProject()),
    listSideQuestions: vi.fn().mockResolvedValue([]),
    listBranches: vi.fn().mockResolvedValue([]),
    liveRevisionAvailability: vi.fn().mockResolvedValue({
      key: 'k',
      available: false,
      reason: 'no live revision',
      phase: 'idle',
    }),
    onEvent: vi.fn(() => () => {}),
  };
  (window as unknown as { api: unknown }).api = new Proxy(api, {
    get: (target, prop: string) => (target[prop] ??= vi.fn().mockResolvedValue(undefined)),
  });
}

beforeEach(() => {
  installApi();
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.scrollTo = vi.fn();
  (globalThis as any).ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
  (globalThis as any).IntersectionObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  delete (window as any).api;
});

const activeTab = (): string | null | undefined =>
  document.querySelector('.req-tab.active')?.textContent;

it("'l' steps to the next tab, except while an overlay holds the keyboard", async () => {
  render(<RequestDetail task={makeReview().task} />);
  await waitFor(() => expect(document.querySelector('.req-tabs')).toBeTruthy());
  expect(activeTab()).toMatch(/Conversation/);

  // Any focus-holding overlay: the sheet stack, a lightbox and a confirm all
  // render this same Backdrop, so a bare one is the whole mechanism.
  const overlay = render(
    <Backdrop className="modal-backdrop" onEscape={() => {}}>
      <div className="modal">over the page</div>
    </Backdrop>,
  );
  await userEvent.keyboard('l');
  expect(activeTab()).toMatch(/Conversation/);

  overlay.unmount();
  await userEvent.keyboard('l');
  await waitFor(() => expect(activeTab()).toMatch(/Commits/));
});
