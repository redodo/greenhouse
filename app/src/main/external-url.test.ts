import { describe, expect, it } from 'vitest';

import { browserUrl, isAllowedExternalUrl, isSameOrigin, previewOrigin } from './external-url';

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

describe('browserUrl', () => {
  it('sends any web URL a human clicked to their browser, whoever wrote it', () => {
    expect(browserUrl('https://example.com/docs')).toBe('https://example.com/docs');
    expect(browserUrl('http://127.0.0.1:30000/')).toBe('http://127.0.0.1:30000/');
    expect(browserUrl('https://github.com/acme/widgets/pull/7')).toBe('https://github.com/acme/widgets/pull/7');
  });

  it('hands the OS opener nothing that is not a web page', () => {
    expect(browserUrl('file:///etc/passwd')).toBeNull();
    expect(browserUrl('mailto:someone@example.com')).toBeNull();
    expect(browserUrl('attachment://img/a.png')).toBeNull();
    expect(browserUrl('javascript:alert(1)')).toBeNull();
    expect(browserUrl('not a url')).toBeNull();
  });
});

describe('isSameOrigin', () => {
  it('keeps the app\'s own navigation in the window, dev server included', () => {
    expect(isSameOrigin('http://localhost:5173/#task=1', 'http://localhost:5173/')).toBe(true);
    expect(isSameOrigin('file:///app/renderer/index.html', 'file:///app/renderer/index.html')).toBe(true);
  });

  it('calls a link off to another site what it is', () => {
    expect(isSameOrigin('https://example.com/', 'http://localhost:5173/')).toBe(false);
    expect(isSameOrigin('http://localhost:5174/', 'http://localhost:5173/')).toBe(false);
    expect(isSameOrigin('not a url', 'http://localhost:5173/')).toBe(false);
  });
});
