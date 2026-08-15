import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import CodebaseSearch from './CodebaseSearch';
import { METRICS } from './codebase-metrics';

// The statistic picker in the Codebase sidebar: it sits under the search field,
// offers every metric codebase-metrics.ts knows, and reports the pick upward
// (App.tsx owns it, and persists it per project). It's hidden while a search is
// running, because the results list has no per-row statistic to switch.

function installApi() {
  const api = {
    searchCodebase: vi.fn().mockResolvedValue({ results: [], fileMatches: [] }),
    listCodebaseRevisions: vi.fn().mockResolvedValue([]),
    // The revision row's Live Revision button asks whether this revision has one
    // (design/live-revision-spike.md §5.1); the tab's default is the working
    // tree, where the answer is "pick a revision first".
    liveRevisionAvailability: vi
      .fn()
      .mockResolvedValue({ key: 'codebase:p1', available: false, reason: 'pick a revision to launch one of', phase: 'idle' }),
    onEvent: vi.fn(() => () => {}),
  };
  (window as unknown as { api: typeof api }).api = api;
  Element.prototype.scrollIntoView = vi.fn();
  return api;
}

function renderSearch(onMetricChange = vi.fn(), onShadingChange = vi.fn(), shading = true) {
  render(
    <CodebaseSearch
      projectId="p1"
      revision={null}
      onRevisionChange={vi.fn()}
      metric="code"
      onMetricChange={onMetricChange}
      shading={shading}
      onShadingChange={onShadingChange}
      onOpen={vi.fn()}
    >
      <div data-testid="tree">tree</div>
    </CodebaseSearch>,
  );
  return { onMetricChange, onShadingChange };
}

describe('Codebase statistic picker', () => {
  beforeEach(installApi);
  afterEach(() => {
    vi.restoreAllMocks();
    delete (window as any).api;
  });

  it('offers every statistic, with the current one selected', () => {
    renderSearch();
    const select = screen.getByRole('combobox') as HTMLSelectElement;
    expect(select.value).toBe('code');
    const labels = [...select.options].map((o) => o.textContent);
    expect(labels).toEqual(METRICS.map((m) => m.label));
  });

  it('reports a pick upward rather than owning it', async () => {
    const { onMetricChange } = renderSearch();
    await userEvent.selectOptions(screen.getByRole('combobox'), 'repeated');
    expect(onMetricChange).toHaveBeenCalledWith('repeated');
  });

  it('offers the shading as a toggle, reflecting and reporting its state', async () => {
    const { onShadingChange } = renderSearch(vi.fn(), vi.fn(), true);
    const box = screen.getByRole('checkbox') as HTMLInputElement;
    expect(box.checked).toBe(true);
    await userEvent.click(box);
    expect(onShadingChange).toHaveBeenCalledWith(false);
  });

  it('shows the shading off when it is off', () => {
    renderSearch(vi.fn(), vi.fn(), false);
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false);
  });

  it('sits below the search field, with the shading toggle under it', () => {
    renderSearch();
    const kids = [...document.querySelector('.codebase-search')!.children];
    const at = (cls: string) => kids.findIndex((k) => k.classList.contains(cls));
    // revision picker → search field → statistic → shading, top to bottom.
    expect(at('codebase-search-field')).toBeLessThan(at('codebase-metric'));
    expect(at('codebase-metric')).toBeLessThan(at('codebase-shade-toggle'));
    expect(at('codebase-shade-toggle')).toBe(kids.length - 1);
  });

  it('gets out of the way while a search is running', async () => {
    renderSearch();
    expect(screen.getByRole('combobox')).toBeTruthy();
    await userEvent.type(screen.getByPlaceholderText('Search codebase…'), 'needle');
    expect(screen.queryByRole('combobox')).toBe(null);
    expect(screen.queryByRole('checkbox')).toBe(null);
  });
});
