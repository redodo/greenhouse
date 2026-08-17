import { describe, expect, it } from 'vitest';

import { isAllowedExternalUrl, previewOrigin } from './external-url';

const HOSTS = new Set(['github.com', 'github.acme-corp.com']);

describe('isAllowedExternalUrl', () => {
  it('allows the loopback origins live previews are published on', () => {
    expect(isAllowedExternalUrl('http://127.0.0.1:30000/', HOSTS)).toBe(true);
    expect(isAllowedExternalUrl('http://localhost:30003/app', HOSTS)).toBe(true);
  });

  it('allows a PR URL on a host one of the projects has a GitHub remote at', () => {
    expect(isAllowedExternalUrl('https://github.com/acme/widgets/pull/7', HOSTS)).toBe(true);
    expect(isAllowedExternalUrl('https://github.acme-corp.com/acme/widgets/pull/7', HOSTS)).toBe(true);
  });

  it('refuses any other host, scheme or credential-bearing URL', () => {
    expect(isAllowedExternalUrl('https://example.com/', HOSTS)).toBe(false);
    expect(isAllowedExternalUrl('https://github.com.evil.test/x', HOSTS)).toBe(false);
    expect(isAllowedExternalUrl('http://github.com/acme/widgets/pull/7', HOSTS)).toBe(false);
    expect(isAllowedExternalUrl('file:///etc/passwd', HOSTS)).toBe(false);
    expect(isAllowedExternalUrl('https://user:pw@github.com/acme/widgets', HOSTS)).toBe(false);
    expect(isAllowedExternalUrl('not a url', HOSTS)).toBe(false);
  });

  it('refuses GitHub outright when no project has a GitHub remote', () => {
    expect(isAllowedExternalUrl('https://github.com/acme/widgets/pull/7', new Set())).toBe(false);
  });
});

describe('previewOrigin', () => {
  it('is the origin alone, so a path or a query clears the same shared port', () => {
    expect(previewOrigin('http://127.0.0.1:20957/')).toBe('http://127.0.0.1:20957');
    expect(previewOrigin('http://127.0.0.1:20957/app?x=1#top')).toBe('http://127.0.0.1:20957');
    expect(previewOrigin('http://localhost:30003/app')).toBe('http://localhost:30003');
  });

  it('names nothing off loopback, so a clear only ever reaches a port of ours', () => {
    expect(previewOrigin('https://github.com/acme/widgets')).toBeNull();
    expect(previewOrigin('attachment://file/a.png')).toBeNull();
    expect(previewOrigin('file:///etc/passwd')).toBeNull();
    expect(previewOrigin('not a url')).toBeNull();
  });
});
