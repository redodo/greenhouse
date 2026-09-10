// attachment-store.ts is main-process code, but imports no `electron` — so it
// runs here (see vitest.config.ts). GREENHOUSE_ATTACHMENTS_DIR is read at module
// load, hence the temp dir set up before the dynamic import below.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { beforeAll, describe, expect, it } from 'vitest';

let store: typeof import('./attachment-store');
let dir: string;

let tasks: string;

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-attach-'));
  tasks = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-tasks-'));
  process.env.GREENHOUSE_ATTACHMENTS_DIR = dir;
  process.env.GREENHOUSE_TASKS_ROOT = tasks;
  store = await import('./attachment-store');
});

const uuid = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const shot = 'a'.repeat(64); // a picture's name is its content hash

describe('attachmentFile', () => {
  it('resolves a <uuid>.<ext> name into the store', () => {
    expect(store.attachmentFile(`attachment://img/${uuid}.png`)).toBe(path.join(dir, `${uuid}.png`));
  });

  it('refuses anything that could point outside it', () => {
    for (const url of [
      'attachment://img/../../etc/passwd',
      'attachment://img/nested/dir/file.png',
      'attachment://img/not a uuid.png',
      'attachment://img/noextension',
      'not a url at all',
    ]) {
      expect(store.attachmentFile(url), url).toBeNull();
    }
  });

  it('honours a narrowed extension allow-list', () => {
    const docs = /^[a-f0-9-]+\.(md|markdown|excalidraw)$/i;
    expect(store.attachmentFile(`attachment://doc/${uuid}.md`, docs)).not.toBeNull();
    expect(store.attachmentFile(`attachment://img/${uuid}.png`, docs)).toBeNull();
  });
});

// The `act` bucket is the one attachment that is NOT in the store: a picture the
// agent *looked at* lives in the workspace of the request that read it, so
// Adopt/Merge wipe it along with the clone instead of the install keeping a
// screenshot per read for good (orchestrator attachments.ts).
describe('attachmentFile, for a visual image read', () => {
  it("resolves it under that request's workspace, not the store", () => {
    expect(store.attachmentFile(`attachment://act/a1b2c3d4/${shot}.png`)).toBe(
      path.join(tasks, 'a1b2c3d4', 'activity-images', `${shot}.png`),
    );
  });

  it('refuses anything but a request id and a name', () => {
    for (const url of [
      `attachment://act/a1b2c3d4/nested/${shot}.png`,
      `attachment://act/a1b2.c3d4/${shot}.png`,
      `attachment://act/${shot}.png`, // no request at all
      'attachment://act/a1b2c3d4/',
    ]) {
      expect(store.attachmentFile(url), url).toBeNull();
    }
  });

  it('cannot be walked out of the tasks root', () => {
    // URL parsing collapses `../` before any of this reads it, and neither
    // segment may hold a separator — so the worst a crafted URL reaches is a
    // request directory that does not exist.
    const file = store.attachmentFile(`attachment://act/../../etc/${shot}.png`);
    expect(file?.startsWith(path.join(tasks, path.sep))).toBe(true);
  });

  it('leaves every other bucket in the store', () => {
    expect(store.attachmentFile(`attachment://img/${uuid}.png`)).toBe(path.join(dir, `${uuid}.png`));
  });
});

// What the `attachment:` handler answers a player's Range header with — the
// difference between a clip that seeks and reports its duration and one that
// merely plays (mcp-contract.md §7 "Audio & video").
describe('parseRange', () => {
  it('reads the three single-range forms a media element sends', () => {
    expect(store.parseRange('bytes=0-', 1000)).toEqual({ start: 0, end: 999 });
    expect(store.parseRange('bytes=200-399', 1000)).toEqual({ start: 200, end: 399 });
    expect(store.parseRange('bytes=-100', 1000)).toEqual({ start: 900, end: 999 });
    expect(store.parseRange(' bytes=500-100000 ', 1000)).toEqual({ start: 500, end: 999 });
  });

  it('falls back to the whole file for no range, or one no player would send', () => {
    for (const header of [
      null,
      undefined,
      '',
      'bytes=-',
      'bytes=1000-',
      'bytes=400-200',
      'bytes=0-10, 20-30',
      'items=0-10',
      'bytes=abc-def',
    ]) {
      expect(store.parseRange(header, 1000), String(header)).toBeNull();
    }
  });
});

describe('imageBytes', () => {
  it('decodes an inline data: URI, mapping the subtype to a file extension', async () => {
    const bytes = Buffer.from([1, 2, 3, 4]);
    const png = await store.imageBytes(`data:image/png;base64,${bytes.toString('base64')}`);
    expect(png).toEqual({ data: bytes, ext: 'png' });
    expect((await store.imageBytes(`data:image/jpeg;base64,${bytes.toString('base64')}`))?.ext).toBe('jpg');
    expect((await store.imageBytes(`data:image/svg+xml;base64,${bytes.toString('base64')}`))?.ext).toBe('svg');
  });

  it('reads an attachment back off disk', async () => {
    const bytes = Buffer.from('a real png would go here');
    fs.writeFileSync(path.join(dir, `${uuid}.png`), bytes);
    expect(await store.imageBytes(`attachment://img/${uuid}.png`)).toEqual({ data: bytes, ext: 'png' });
  });

  it('yields null for a missing attachment, a traversal attempt and any other scheme', async () => {
    expect(await store.imageBytes(`attachment://img/${uuid.replace('a', 'f')}.png`)).toBeNull();
    expect(await store.imageBytes('attachment://img/../../etc/passwd')).toBeNull();
    expect(await store.imageBytes('https://example.com/x.png')).toBeNull();
    expect(await store.imageBytes('data:text/plain;base64,aGk=')).toBeNull();
  });
});

// A widget bundle is the one stored file that gets executed, so it is served
// over its own scheme with the uuid as the *hostname* — every widget its own
// origin (design/widget-demos-spike.md).
describe('widgetFile', () => {
  it('resolves widget://<uuid>/<anything> to that uuid.html in the store', () => {
    expect(store.widgetFile(`widget://${uuid}/index.html`)).toBe(path.join(dir, `${uuid}.html`));
    // The path is ignored entirely — only the host names the bundle.
    expect(store.widgetFile(`widget://${uuid}/whatever/it/asks/for`)).toBe(path.join(dir, `${uuid}.html`));
  });

  it('refuses a host that is not a bare uuid, so nothing can traverse out', () => {
    for (const url of [
      'widget://../../etc/passwd',
      'widget://not a uuid/index.html',
      'widget://sh0rt/index.html',
      'widget://a%2F..%2Fb/index.html',
      'not a url at all',
    ]) {
      expect(store.widgetFile(url), url).toBeNull();
    }
  });

  it('serves bundles under a policy that denies every way out of the frame', () => {
    // The header is the whole security story for a widget: it is what makes the
    // bundle's own inline script run and nothing else.
    expect(store.WIDGET_CSP).toContain("default-src 'none'");
    expect(store.WIDGET_CSP).toContain("script-src 'unsafe-inline'");
    expect(store.WIDGET_CSP).toContain("connect-src 'none'");
    expect(store.WIDGET_CSP).not.toContain('http');
  });
});

// The prelude a bundle is served with, and the two things it answers for: the
// storage globals an opaque origin makes *throw* rather than makes absent, and
// an uncaught error rendering as an empty box.
describe('widgetDocument', () => {
  const BUNDLE = '<!doctype html>\n<html><head><title>x</title></head><body><script>go()</script></body></html>';

  it('runs its prelude before anything the bundle carries, and after the doctype', () => {
    const doc = store.widgetDocument(BUNDLE);
    expect(doc.indexOf('<script>(function()')).toBeGreaterThan(doc.indexOf('<head>'));
    expect(doc.indexOf('<script>(function()')).toBeLessThan(doc.indexOf('<title>'));
    // A script ahead of the doctype would put the document in quirks mode.
    expect(doc.startsWith('<!doctype html>')).toBe(true);
  });

  it('finds an entry point in a bundle that is not a whole document', () => {
    // <html> but no <head>, then neither, then a doctype and nothing else.
    expect(store.widgetDocument('<html><body><script>go()</script>')).toMatch(
      /^<html><script>\(function\(\)[\s\S]*<body>/,
    );
    expect(store.widgetDocument('<div>hi</div>')).toMatch(/^<script>\(function\(\)/);
    expect(store.widgetDocument('<!DOCTYPE html>\n<div>hi</div>')).toMatch(
      /^<!DOCTYPE html><script>\(function\(\)/,
    );
  });

  // The prelude is the document's own script, so the way to check it is to run
  // it — jsdom's window stands in for the frame's.
  const runPrelude = () => {
    const script = /<script>([\s\S]*?)<\/script>/.exec(store.widgetDocument(''))?.[1];
    new Function(script || '')();
  };
  const denyStorage = (name: 'localStorage' | 'sessionStorage') => {
    const original = Object.getOwnPropertyDescriptor(window, name);
    Object.defineProperty(window, name, {
      configurable: true,
      get() {
        throw new Error(`Failed to read the '${name}' property from 'Window'`);
      },
    });
    return () => (original ? Object.defineProperty(window, name, original) : undefined);
  };

  it('stands in for the storage an opaque origin throws on, without persisting any of it', () => {
    const restore = [denyStorage('localStorage'), denyStorage('sessionStorage')];
    try {
      runPrelude();
      expect(window.localStorage.getItem('theme')).toBeNull();
      window.localStorage.setItem('theme', 'dark');
      // A bundle that stores a number reads a string back, as Storage does.
      (window.localStorage.setItem as (k: string, v: unknown) => void)('rows', 12);
      expect(window.localStorage.getItem('theme')).toBe('dark');
      expect(window.localStorage.getItem('rows')).toBe('12');
      expect(window.localStorage.length).toBe(2);
      expect(window.localStorage.key(0)).toBe('theme');
      expect(window.localStorage.key(9)).toBeNull();
      window.localStorage.removeItem('theme');
      expect(window.localStorage.getItem('theme')).toBeNull();
      // Its own box: the two globals are separate, and nothing outlives the frame.
      expect(window.sessionStorage.getItem('rows')).toBeNull();
      window.localStorage.clear();
      expect(window.localStorage.length).toBe(0);
    } finally {
      restore.forEach((r) => r());
    }
  });

  it('leaves real storage alone', () => {
    // Nothing serves a widget same-origin today, but the shim reads as "replace
    // what throws", not "replace storage".
    const real = window.localStorage;
    runPrelude();
    expect(window.localStorage).toBe(real);
  });

  it('names an uncaught error at the foot of the frame instead of rendering nothing', () => {
    document.getElementById('gh-widget-error')?.remove();
    runPrelude();
    window.dispatchEvent(
      new ErrorEvent('error', { message: 'Uncaught TypeError: x is not a function' }),
    );
    const bar = document.getElementById('gh-widget-error');
    // Chromium's own "Uncaught" prefix is dropped; the strip says it already.
    expect(bar?.textContent).toBe('widget error: TypeError: x is not a function');
    // The first error is the one to read; a cascade behind it would bury it.
    window.dispatchEvent(new ErrorEvent('error', { message: 'and again' }));
    expect(document.querySelectorAll('#gh-widget-error')).toHaveLength(1);
    bar?.remove();
  });
});
