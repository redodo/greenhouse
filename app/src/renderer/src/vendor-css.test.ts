// Nothing at run time can tell styles.css that another stylesheet on the page
// declares one of its root-level custom properties too. At equal specificity
// the sheet attached later wins, and every token computed from that property
// is invalid from then on: a `background: var(--bg)` whose value no longer
// parses is treated as `unset`, so the surface goes transparent rather than
// falling back to anything. That is how opening a drawing once emptied every
// hue-ramp theme of its surfaces: @excalidraw/excalidraw's own `:root` block
// declares `--sat` (its safe-area inset, a length), the name the ramp then read
// as its saturation multiplier, and that stylesheet is attached with the lazily
// loaded editor chunk, after styles.css.
//
// Excalidraw's stylesheet cannot simply be confined to the editor's container:
// its tooltip is appended to `document.body` outside that container and reads
// `--zIndex-popup` from the root, and a cascade layer would put every rule of
// its UI under the app's own element rules. What can be done is to check, here,
// the two ways a stylesheet reaches elements it did not render: a custom
// property declared on an ancestor of theirs (the root, or body) under a name
// they read, and a selector that matches them. Both fail here rather than in
// the app when an Excalidraw upgrade adds one.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

// Under jsdom `import.meta.url` is the http URL vite served the module from, so
// find both stylesheets from vitest's root (app/) instead. Excalidraw's is the
// production build, the one electron-vite bundles (its `exports` names only a
// development and a production entry, and the app builds with the latter).
const read = (path: string): string =>
  readFileSync(resolve(process.cwd(), path), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const app = read('src/renderer/src/styles.css');
const excalidraw = read('node_modules/@excalidraw/excalidraw/dist/prod/index.css');

// Innermost blocks only, which is what the two capture groups can match: an
// at-rule's prelude holds a `{` of its own, so it can never be group one.
const RULE = /([^{}]*)\{([^{}]*)\}/g;
const CLASS = /\.(-?[_a-zA-Z][\w-]*)/g;
// The class Excalidraw puts on its container and on the modal roots it portals
// to body, so a selector naming it (`.excalidraw .Island`) only ever matches
// inside the editor. `.excalidraw-tooltip` is a different class.
const CONTAINER = /\.excalidraw(?![\w-])/;

// The comma-separated selectors of a rule, each normalised, minus the things
// that sit in selector position without being one: an at-rule with no nested
// block (`@font-face`) and a keyframe step (`from`, `to`, `50%`).
function selectorsOf(selectors: string): string[] {
  return selectors
    .split(',')
    .map((s) => s.trim().replace(/\s+/g, ' '))
    .filter((s) => s && !s.startsWith('@') && !/^(from|to|[\d.]+%)$/.test(s));
}

// Whether a selector matches the document's root, or the body every element
// descends from, so that a custom property it declares is the one every
// `var()` in the document reads unless something nearer redeclares it: `:root`,
// `html`, `body`, and the `[data-theme='…'][data-mode='…']` attribute selectors
// styles.css keys its palettes on, alone or on one of those.
function isRootLevel(selector: string): boolean {
  return /^(:root|html|body)?(\[[^\]]*\])*$/.test(selector);
}

// Every custom property a stylesheet declares in a root-level block.
function rootProperties(css: string): Set<string> {
  const found = new Set<string>();
  for (const [, selectors, body] of css.matchAll(RULE)) {
    if (!selectorsOf(selectors).some(isRootLevel)) continue;
    for (const [, name] of body.matchAll(/(?:^|;)\s*(--[\w-]+)\s*:/g)) found.add(name);
  }
  return found;
}

// Every class a stylesheet selects on, anywhere in a selector.
function classNames(css: string): Set<string> {
  const found = new Set<string>();
  for (const [, selectors] of css.matchAll(RULE)) {
    for (const [, name] of selectors.matchAll(CLASS)) found.add(name);
  }
  return found;
}

// Excalidraw's selectors that could match an element the app renders: not
// anchored under its container class, and naming no class the app never uses
// (one such class in any compound keeps the whole selector inside Excalidraw's
// own markup). A root-level block counts only when it sets something other
// than custom properties, which the check above covers.
function reachingSelectors(css: string, appClasses: Set<string>): string[] {
  const found: string[] = [];
  for (const [, selectors, body] of css.matchAll(RULE)) {
    for (const selector of selectorsOf(selectors)) {
      if (CONTAINER.test(selector)) continue;
      const classes = [...selector.matchAll(CLASS)].map(([, name]) => name);
      if (!classes.every((name) => appClasses.has(name))) continue;
      if (isRootLevel(selector) && !/(^|;)\s*[a-z]/.test(body)) continue;
      found.push(selector);
    }
  }
  return found;
}

describe('theme variables', () => {
  const ours = rootProperties(app);
  const theirs = rootProperties(excalidraw);

  it('finds the root-level declarations of both stylesheets', () => {
    // The parser matching nothing would pass the checks below for the wrong
    // reason; both sheets are known to declare properties at the root.
    expect(ours.size).toBeGreaterThan(0);
    expect(theirs.size).toBeGreaterThan(0);
  });

  it("declares no root-level property that Excalidraw's stylesheet declares too", () => {
    expect([...ours].filter((name) => theirs.has(name))).toEqual([]);
  });

  it("is matched by none of Excalidraw's selectors outside its container", () => {
    expect(reachingSelectors(excalidraw, classNames(app))).toEqual([]);
  });
});
