// Request references in a message (design/mcp-contract.md §4.7): an agent that
// can look up this project's other requests cites them as bare tokens — a request
// id, or the abbreviated sha of a commit that landed. Nothing in the text marks
// them, so the renderer asks the host which tokens are really requests and links
// only those. What matters here: a token that resolves becomes a link with a hover
// peek, one that doesn't is left as the plain text it was, and the tokens that
// live inside an attachment URL are never touched at all.
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Markdown, mdToHtml } from './markdown';
import type { RequestRef } from './env';

const REF: RequestRef = {
  id: 'b2c2cea2',
  title: 'Shrink app/scripts: one parameterized review harness instead of 12',
  status: 'MERGED',
  base: 'main',
  branch: 'main',
  project: 'p1',
  created: 1_700_000_000_000,
  updated: 1_700_086_400_000,
  excerpt: 'the capture scripts have drifted — fold them into one harness',
  matched: 'commit',
  commit: '218f64a89441214f68796159d84364081355330d',
};

function installApi(resolve = vi.fn().mockResolvedValue({ '218f64a': REF })) {
  const openTaskWindow = vi.fn();
  (window as unknown as { api: unknown }).api = {
    resolveRequestRefs: resolve,
    openTaskWindow,
  };
  return { resolve, openTaskWindow };
}

beforeEach(() => {
  installApi();
});

describe('request references', () => {
  it('links a resolved token and leaves the words around it alone', async () => {
    const { container } = render(
      <Markdown source="I backtested it against `218f64a`, which merged fine." />,
    );
    // First paint is the plain text — nothing moves when the answer lands.
    expect(container.querySelector('.md-request-ref')).toBe(null);
    const link = await waitFor(() => {
      const el = container.querySelector('.md-request-ref') as HTMLElement;
      expect(el).not.toBe(null);
      return el;
    });
    expect(link.dataset.request).toBe('b2c2cea2');
    expect(link.textContent).toContain('218f64a');
    expect(container.textContent).toContain('which merged fine.');
    // Still inside the inline code it was written in.
    expect(container.querySelector('code .md-request-ref')).not.toBe(null);
  });

  it('leaves a token that is not a request as plain text', async () => {
    installApi(vi.fn().mockResolvedValue({}));
    const { container } = render(<Markdown source="see commit deadbeef1234 for why" />);
    await waitFor(() => expect(window.api.resolveRequestRefs).toHaveBeenCalled());
    expect(container.querySelector('.md-request-ref')).toBe(null);
    expect(container.textContent).toContain('deadbeef1234');
  });

  it('asks about each candidate token once, and not about short hex', async () => {
    // A token no other test has touched — resolution is cached for the window's
    // lifetime (a conversation citing one request thirty times resolves it once),
    // so a token already asked about wouldn't reach the API a second time.
    const { resolve } = installApi(vi.fn().mockResolvedValue({}));
    render(<Markdown source="`c0ffee1` and c0ffee1 again, plus abc and beef" />);
    await waitFor(() => expect(resolve).toHaveBeenCalled());
    expect(resolve).toHaveBeenCalledWith(['c0ffee1']);
  });

  it('resolves a token once, however many messages cite it', async () => {
    const { resolve } = installApi(vi.fn().mockResolvedValue({ facade1: REF }));
    const first = render(<Markdown source="see facade1" />);
    await waitFor(() => expect(first.container.querySelector('.md-request-ref')).not.toBe(null));
    // The second message renders it linked on its FIRST paint, off the cache.
    const second = render(<Markdown source="as in facade1, again" />);
    expect(second.container.querySelector('.md-request-ref')).not.toBe(null);
    expect(resolve).toHaveBeenCalledTimes(1);
  });

  it('shows the peek on hover and opens the request on click', async () => {
    const { openTaskWindow } = installApi();
    const { container } = render(<Markdown source="backtested against 218f64a" />);
    const link = await waitFor(() => {
      const el = container.querySelector('.md-request-ref') as HTMLElement;
      expect(el).not.toBe(null);
      return el;
    });

    await userEvent.hover(link);
    const peek = await screen.findByRole('tooltip');
    expect(peek.textContent).toContain(REF.title);
    expect(peek.textContent).toContain('merged');
    expect(peek.textContent).toContain('b2c2cea2');
    expect(peek.textContent).toContain('task/b2c2cea2');

    await userEvent.click(link);
    expect(openTaskWindow).toHaveBeenCalledWith('b2c2cea2');
  });

  it('opens the request from a click on the card itself', async () => {
    const { openTaskWindow } = installApi();
    const { container } = render(<Markdown source="backtested against 218f64a" />);
    const link = await waitFor(() => {
      const el = container.querySelector('.md-request-ref') as HTMLElement;
      expect(el).not.toBe(null);
      return el;
    });

    await userEvent.hover(link);
    const peek = await screen.findByRole('tooltip');
    // The card is portaled to <body>, outside the message whose click handler
    // opens a reference, so a click on it has to open the request on its own.
    await userEvent.click(peek);
    expect(openTaskWindow).toHaveBeenCalledWith('b2c2cea2');
  });

  it('moves the peek to the link under the pointer when a message cites a request twice', async () => {
    installApi();
    const { container } = render(<Markdown source="see 218f64a, and 218f64a again" />);
    const links = await waitFor(() => {
      const els = container.querySelectorAll<HTMLElement>('.md-request-ref');
      expect(els.length).toBe(2);
      return [...els];
    });
    // jsdom lays nothing out, so each link is given its own place in the
    // message: the card is anchored to the hovered link's left edge.
    const rect = (left: number): DOMRect =>
      ({ left, right: left + 60, top: 100, bottom: 118, width: 60, height: 18, x: left, y: 100, toJSON: () => ({}) }) as DOMRect;
    links[0].getBoundingClientRect = () => rect(100);
    links[1].getBoundingClientRect = () => rect(400);

    await userEvent.hover(links[0]);
    const first = (await screen.findByRole('tooltip')).style.left;
    await userEvent.hover(links[1]);
    const second = (await screen.findByRole('tooltip')).style.left;
    expect(first).toBe('92px');
    expect(second).toBe('392px');
  });

  it('hides the peek once the pointer leaves the link, not the whole message', async () => {
    installApi();
    const { container } = render(<Markdown source="backtested against 218f64a and shipped" />);
    const link = await waitFor(() => {
      const el = container.querySelector('.md-request-ref') as HTMLElement;
      expect(el).not.toBe(null);
      return el;
    });

    await userEvent.hover(link);
    expect(await screen.findByRole('tooltip')).not.toBe(null);

    // Still well inside the message container, just off the link itself.
    await userEvent.hover(container.querySelector('.md') ?? container);
    await waitFor(() => expect(screen.queryByRole('tooltip')).toBe(null));
  });

  it('never rewrites hex inside an attachment URL', () => {
    const refs = { '4b825dc': REF, abc1234: REF };
    // The uuid of an attachment and the commit in a repo-file:// URL are long runs
    // of hex living in an attribute — linkifying one would corrupt the markup.
    const html = mdToHtml('![s](attachment://img/4b825dc-abc1234.png)', { refs });
    expect(html).toContain('<img src="attachment://img/4b825dc-abc1234.png"');
    expect(html).not.toContain('md-request-ref');
  });

  it('does not link inside a fenced code block', () => {
    const html = mdToHtml('```\ngit show 218f64a\n```', { refs: { '218f64a': REF } });
    expect(html).not.toContain('md-request-ref');
  });

  // A candidate is a whole word or nothing. The tokenizer that finds them is
  // offered positions mid-word too (right after a text token that ended in one),
  // so it checks what came before it rather than trusting where it was called.
  it('only links a token that stands as its own word', () => {
    const refs = { '218f64a': REF };
    for (const src of ['x218f64a', '218f64ax', 'v218f64a9z']) {
      const html = mdToHtml(`before ${src} after`, { refs });
      expect(html, src).not.toContain('md-request-ref');
      expect(html, src).toContain(src);
    }
    expect(mdToHtml('(218f64a)', { refs })).toContain('md-request-ref');
  });
});
