// The live-demo card (design/live-preview.md). Three things are worth pinning,
// and each is one line away from being wrong in a way nothing would visibly
// complain about: what the stored URL is taken apart into (including a poster the
// query must not be able to point anywhere it likes), that the reference renders
// where it was written rather than as a card under the message, and that the
// generic attachment branch does not claim the archive first and render it as a
// broken image.
import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DemoCard, parseDemoUrl } from './DemoCard';
import { mdToHtml } from './markdown';

const uuid = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const posterUuid = '11111111-2222-3333-4444-555555555555';
const stored = `attachment://demo/${uuid}.tgz`;

describe('parseDemoUrl', () => {
  it('keeps the whole stored URL, since the query is what the launch is keyed on', () => {
    // The orchestrator resolves the source from this string, so `?path=` has to
    // survive intact: dropping it would launch the demo at `/` instead.
    const url = `${stored}?path=%2Finbox`;
    expect(parseDemoUrl(url)?.url).toBe(url);
    expect(parseDemoUrl(stored)?.poster).toBeNull();
  });

  it('takes a poster only when it is itself a stored image', () => {
    const poster = `attachment://img/${posterUuid}.png`;
    expect(parseDemoUrl(`${stored}?poster=${poster}`)?.poster).toBe(poster);
    // A hand-edited query cannot aim the card's <img> off-box or at a bucket
    // that is served under a different policy.
    for (const bad of [
      'https://evil.example/x.png',
      `attachment://widget/${uuid}.html`,
      '../../etc/passwd',
      '',
    ]) {
      expect(parseDemoUrl(`${stored}?poster=${encodeURIComponent(bad)}`)?.poster, bad).toBeNull();
    }
  });

  it('refuses anything that is not a stored demo archive', () => {
    for (const url of [
      `attachment://img/${uuid}.png`, // another bucket
      'attachment://demo/../../etc/passwd',
      'attachment://demo/short.tgz', // not a uuid
      'https://example.com/demo.tar.gz',
      '',
    ]) {
      expect(parseDemoUrl(url), url).toBeNull();
    }
  });
});

describe('DemoCard', () => {
  it('says it is a demo, so a poster cannot pass itself off as the app', () => {
    render(<DemoCard url={stored} label="The new inbox" />);
    expect(screen.getByText('The new inbox')).toBeTruthy();
    expect(screen.getByText('live demo')).toBeTruthy();
    expect(screen.getByText(/Launch live demo/)).toBeTruthy();
  });

  it('shows the poster from the archive, and a placeholder without one', () => {
    const poster = `attachment://img/${posterUuid}.png`;
    const withPoster = render(<DemoCard url={`${stored}?poster=${poster}`} label="Inbox" />);
    expect(withPoster.container.querySelector('img')?.getAttribute('src')).toBe(poster);
    expect(withPoster.container.querySelector('.no-poster')).toBeNull();

    const without = render(<DemoCard url={stored} label="Inbox" />);
    expect(without.container.querySelector('img')).toBeNull();
    expect(without.container.querySelector('.no-poster')).toBeTruthy();
  });

  it('launches the demo by its stored URL, not by a task', () => {
    // The whole point of the format: nothing about launching names the request,
    // so an integrated request's demo still runs.
    const launchLiveRevision = vi.fn().mockResolvedValue({ url: 'http://127.0.0.1:20000/inbox' });
    const liveRevisionAvailability = vi.fn().mockResolvedValue({ key: 'demo:x', available: true });
    (window as unknown as { api: Record<string, unknown> }).api = {
      ...(window as unknown as { api: Record<string, unknown> }).api,
      launchLiveRevision,
      liveRevisionAvailability,
      closeLiveRevision: vi.fn().mockResolvedValue({ key: 'demo:x' }),
      // The modal drops Chromium's memory of the loopback origin before framing
      // it, since these ports are reused across demos (preview-modal.tsx).
      forgetPreviewOrigin: vi.fn().mockResolvedValue(true),
      onEvent: () => () => {},
    };
    const url = `${stored}?path=%2Finbox`;
    render(<DemoCard url={url} label="Inbox" />);
    screen.getByText(/Launch live demo/).click();
    expect(launchLiveRevision).toHaveBeenCalledWith({ kind: 'demo', url, label: 'Inbox' });
  });

  it('renders nothing for a reference whose archive never made it into the store', () => {
    const { container } = render(<DemoCard url="attachment://img/x.png" />);
    expect(container.querySelector('.demo-card')).toBeNull();
  });
});

// The half that makes a demo an attachment rather than a card under the message:
// it renders where it was written, so the agent can keep talking afterwards.
describe('a demo reference in a message', () => {
  it('becomes a placeholder in the flow, with prose still around it', () => {
    const html = mdToHtml(`Here it is: ![The new inbox](${stored}?path=%2Finbox), so try the filter.`);
    expect(html).toContain('md-demo-mount');
    expect(html).toContain(`data-demo="${stored}?path=%2Finbox"`);
    expect(html).toContain('data-demo-label="The new inbox"');
    expect(html).toContain('try the filter.');
    // Never an <img>: the attachment:// branch would render a broken one.
    expect(html).not.toContain('<img');
  });

  it('leaves other buckets to the branches that own them', () => {
    const img = mdToHtml(`![shot](attachment://img/${uuid}.png)`);
    expect(img).toContain('<img');
    expect(img).not.toContain('md-demo-mount');
    expect(mdToHtml(`![w](attachment://widget/${uuid}.html)`)).toContain('md-widget-mount');
  });
});
