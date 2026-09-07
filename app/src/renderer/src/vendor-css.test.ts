// Third-party CSS and the app's own share one document, and nothing at run
// time checks the arrangement that keeps them apart. styles.css names two
// cascade layers, `base` for its bare-element defaults (base.css) and `vendor`
// for every stylesheet a dependency ships, and leaves the rest of itself
// unlayered, which the cascade ranks above both. A library's rules then
// override our element defaults on the controls it renders, and ours override
// the library's on any element of ours that a selector or a root-level custom
// property of theirs reaches, whatever the specificity and whichever stylesheet
// the page attached first. That last case is the one that had to be fixed:
// @excalidraw/excalidraw declares `--sat` on `:root`, the name the theme ramp
// read as its saturation multiplier, and its stylesheet arrives with the lazily
// loaded editor chunk, after ours, so the later declaration won and every
// hue-ramp theme lost its surfaces.
//
// The arrangement holds only if every vendor stylesheet enters through a wrapper
// in src/renderer/src/vendor/ that imports it into the layer, so the first
// checks read the source for that. The rest read the stylesheets themselves: a
// custom property both sides declare at the root is wrong in both directions
// whichever layer wins, since each side reads the other's value through its own
// var(), and a selector of Excalidraw's that could match an element of ours
// would style it with whatever we leave unset.
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

// Under jsdom `import.meta.url` is the http URL vite served the module from, so
// find everything from vitest's root (app/) instead.
const RENDERER = 'src/renderer/src';
const VENDOR = `${RENDERER}/vendor`;
const stripComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '');
const read = (path: string): string => stripComments(readFileSync(resolve(process.cwd(), path), 'utf8'));

// Innermost blocks only, which is what the two capture groups can match: an
// at-rule's prelude holds a `{` of its own, so it can never be group one.
const RULE = /([^{}]*)\{([^{}]*)\}/g;
const CLASS = /\.(-?[_a-zA-Z][\w-]*)/g;
// The class Excalidraw puts on its container and on the modal roots it portals
// to body, so a selector naming it (`.excalidraw .Island`) only ever matches
// inside the editor. `.excalidraw-tooltip` is a different class.
const EXCALIDRAW_CONTAINER = /\.excalidraw(?![\w-])/;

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
      if (EXCALIDRAW_CONTAINER.test(selector)) continue;
      const classes = [...selector.matchAll(CLASS)].map(([, name]) => name);
      if (!classes.every((name) => appClasses.has(name))) continue;
      if (isRootLevel(selector) && !/(^|;)\s*[a-z]/.test(body)) continue;
      found.push(selector);
    }
  }
  return found;
}

// Every renderer module (tests excluded) with the stylesheets it imports.
function cssImports(): Array<{ module: string; target: string }> {
  const found: Array<{ module: string; target: string }> = [];
  for (const entry of readdirSync(resolve(process.cwd(), RENDERER), { withFileTypes: true })) {
    if (!entry.isFile() || !/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) continue;
    const source = readFileSync(resolve(process.cwd(), RENDERER, entry.name), 'utf8');
    for (const [, target] of source.matchAll(/^import\s+'([^']+\.css)';/gm)) {
      found.push({ module: entry.name, target });
    }
  }
  return found;
}

// The wrappers in vendor/, each with the stylesheet it imports.
function vendorWrappers(): Array<{ wrapper: string; css: string; imports: string[] }> {
  return readdirSync(resolve(process.cwd(), VENDOR))
    .filter((name) => name.endsWith('.css'))
    .map((name) => {
      const css = read(`${VENDOR}/${name}`);
      const imports = [...css.matchAll(/@import\s+url\('([^']+)'\)[^;]*;/g)].map(([, url]) => url);
      return { wrapper: `${VENDOR}/${name}`, css, imports };
    });
}

describe('vendor stylesheets', () => {
  const wrappers = vendorWrappers();

  it('names the layers first in styles.css and puts base.css in the base layer', () => {
    const css = read(`${RENDERER}/styles.css`).trimStart();
    expect(css.startsWith('@layer base, vendor;')).toBe(true);
    expect(css).toContain("@import url('./base.css') layer(base);");
  });

  it('are only ever imported by a module through a wrapper in vendor/', () => {
    const outside = cssImports().filter(
      ({ target }) => target !== './styles.css' && !/^(\.\.\/)*(\.\/)?vendor\/[\w-]+\.css$/.test(target),
    );
    expect(outside).toEqual([]);
  });

  it('are each imported into the vendor layer by a wrapper that restates the order', () => {
    expect(wrappers.length).toBeGreaterThan(0);
    for (const { wrapper, css, imports } of wrappers) {
      expect(css.trimStart().startsWith('@layer base, vendor;'), wrapper).toBe(true);
      expect(imports.length, wrapper).toBeGreaterThan(0);
      for (const [, url, tail] of css.matchAll(/@import\s+url\('([^']+)'\)([^;]*);/g)) {
        expect(tail.trim(), `${wrapper} imports ${url}`).toBe('layer(vendor)');
        expect(existsSync(resolve(process.cwd(), dirname(wrapper), url)), `${wrapper} imports ${url}`).toBe(true);
      }
    }
  });

  // The stylesheets the wrappers import, read from where the wrappers point.
  const vendorSheets = wrappers.flatMap(({ wrapper, imports }) =>
    imports.map((url) => ({ url, css: read(resolve(dirname(wrapper), url)) })),
  );
  const ours = rootProperties(read(`${RENDERER}/base.css`) + read(`${RENDERER}/styles.css`));
  const ourClasses = classNames(read(`${RENDERER}/base.css`) + read(`${RENDERER}/styles.css`));
  const excalidraw = vendorSheets.find(({ url }) => url.includes('@excalidraw/'));

  it('finds the root-level declarations the checks below compare', () => {
    // The parser matching nothing would pass those checks for the wrong reason;
    // both styles.css and Excalidraw are known to declare properties at the root.
    expect(ours.size).toBeGreaterThan(0);
    expect(excalidraw && rootProperties(excalidraw.css).size).toBeGreaterThan(0);
  });

  it('declare no root-level custom property that styles.css declares too', () => {
    const shared = vendorSheets.flatMap(({ url, css }) =>
      [...rootProperties(css)].filter((name) => ours.has(name)).map((name) => `${name} (${url})`),
    );
    expect(shared).toEqual([]);
  });

  it("include no Excalidraw selector outside its container that could match the app's markup", () => {
    expect(excalidraw && reachingSelectors(excalidraw.css, ourClasses)).toEqual([]);
  });
});
