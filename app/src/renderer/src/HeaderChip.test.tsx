// The compact header's chip (HeaderChip.tsx): what it says for a request's
// properties, and that every property stays one hover away once the badges are
// gone. The header's morph itself needs layout, which jsdom has none of, so how
// the chip sits in the flying row is scripts/screenshot-flip.sh's business;
// this pins the words.
import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import RequestDetail from './RequestDetail';
import { HeaderChip } from './HeaderChip';
import { makeConfig, makeProject, makeReview, makeTask } from './test-fixtures';

function installApi(): void {
  const api: Record<string, any> = {
    getReview: vi.fn().mockResolvedValue(makeReview()),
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
  delete (window as any).api;
});

const chip = (): HTMLElement => document.querySelector('.props-chip') as HTMLElement;

it('names the summary, counts the rest, and lists every property on hover', () => {
  render(
    <HeaderChip
      summary="main · opus · high"
      more={2}
      rows={[
        { label: 'id', value: 'a21d8d5a' },
        { label: 'tip', value: 'feature/request-header' },
      ]}
    />,
  );
  expect(chip().querySelector('.props-chip-text')!.textContent).toBe('main · opus · high');
  expect(chip().querySelector('.props-chip-more')!.textContent).toBe('+2');
  // The list is not in the page until the pointer arrives, and goes when it leaves.
  expect(screen.queryByText('feature/request-header')).toBeNull();
  fireEvent.mouseEnter(chip());
  expect(screen.getByText('feature/request-header')).toBeTruthy();
  expect(screen.getByText('a21d8d5a')).toBeTruthy();
  fireEvent.mouseLeave(chip());
  expect(screen.queryByText('feature/request-header')).toBeNull();
});

it('shows no count when nothing is left out', () => {
  render(<HeaderChip summary="main" rows={[{ label: 'base', value: 'main' }]} />);
  expect(chip().querySelector('.props-chip-more')).toBeNull();
});

it('sums a request up as base, model and effort, and counts its other properties', async () => {
  render(
    <RequestDetail
      task={makeTask({
        id: 'a21d8d5a',
        base_branch: 'main',
        model: 'opus',
        resolved_model: 'claude-opus-5',
        effort: 'high',
        tip: 'feature/request-header',
        context_dirs: JSON.stringify(['app/src/renderer/src', 'design']),
      })}
    />,
  );
  await waitFor(() => expect(chip()).toBeTruthy());
  expect(chip().querySelector('.props-chip-text')!.textContent).toBe('main · opus · high');
  // The fork point and the context directories are the two the summary leaves out.
  expect(chip().querySelector('.props-chip-more')!.textContent).toBe('+2');

  fireEvent.mouseEnter(chip());
  const list = screen.getByText('feature/request-header').closest('dl')!;
  expect(list.textContent).toContain('a21d8d5a');
  expect(list.textContent).toContain('opus (claude-opus-5)');
  expect(list.textContent).toContain('app/src/renderer/src');
  expect(list.textContent).toContain('design');
});

it('counts nothing for a request with only the usual properties', async () => {
  render(<RequestDetail task={makeTask({ base_branch: 'main', model: 'opus', effort: 'high' })} />);
  await waitFor(() => expect(chip()).toBeTruthy());
  expect(chip().querySelector('.props-chip-text')!.textContent).toBe('main · opus · high');
  expect(chip().querySelector('.props-chip-more')).toBeNull();
});
