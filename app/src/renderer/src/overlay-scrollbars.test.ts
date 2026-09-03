// Nothing at run time can tell overlay-scrollbars.ts that styles.css has grown a
// scrolling box it doesn't know about: the box would simply keep Chromium's own
// scrollbar and look unlike every other one in the app. So read both here, and
// fail when a selector that declares `overflow: auto`/`scroll` is named in
// neither SCROLLERS nor NATIVE_SCROLLERS.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { NATIVE_SCROLLERS, SCROLLERS } from './overlay-scrollbars';

// Under jsdom `import.meta.url` is the http URL vite served the module from, so
// find the stylesheet from vitest's root (app/) instead.
const css = readFileSync(resolve(process.cwd(), 'src/renderer/src/styles.css'), 'utf8').replace(
  /\/\*[\s\S]*?\*\//g,
  '',
);

// Every selector in styles.css whose block makes the element scroll. Innermost
// blocks only, which is what the two capture groups can match: an at-rule's
// prelude holds a `{` of its own, so it can never be group one.
function scrollingSelectors(): string[] {
  const found = new Set<string>();
  for (const [, selectors, body] of css.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
    if (!/(^|[\s;])overflow(-[xy])?\s*:[^;]*(auto|scroll)/.test(body)) continue;
    for (const selector of selectors.split(',')) found.add(selector.trim().replace(/\s+/g, ' '));
  }
  return [...found].filter(Boolean);
}

// A list entry covers a selector when it is that selector or the start of a
// longer one: `.doc-toc` covers both `.doc-toc.docked` and `.doc-toc.floating`,
// and nothing else in the file begins with those characters.
function isCovered(selector: string): boolean {
  return [...SCROLLERS, ...NATIVE_SCROLLERS].some(
    (entry) =>
      selector === entry ||
      (selector.startsWith(entry) && /^[.:#\[\s]/.test(selector.slice(entry.length))),
  );
}

describe('overlay scrollbars', () => {
  it('knows every scrolling box in styles.css', () => {
    expect(scrollingSelectors().filter((s) => !isCovered(s))).toEqual([]);
  });

  it('takes over each box exactly once', () => {
    const all = [...SCROLLERS, ...NATIVE_SCROLLERS];
    expect(new Set(all).size).toBe(all.length);
  });
});
