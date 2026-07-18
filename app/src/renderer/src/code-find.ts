// Shared "find within rendered code" primitives, factored out of the in-diff
// search so every code surface (the diff, the Codebase file view) highlights
// matches the same way: the CSS Custom Highlight API paints Range objects over
// the already-rendered text nodes, with zero DOM mutation, so it never disturbs
// the syntax-highlight markup underneath. Callers own their own search bar/UI;
// this module owns collecting matches and (un)painting them.
// See design/code-rendering-spike.md ("search, everywhere, one way").

export const codeFindSupported = (): boolean =>
  typeof CSS !== 'undefined' && 'highlights' in CSS && typeof (window as unknown as { Highlight?: unknown }).Highlight === 'function';

// Every case-insensitive occurrence of `query` inside `root`'s code cells, in
// document order, as live Ranges. `cellSelector` picks the code containers to
// scan (the diff's `.cell`, a CodeView's `.code`). Text under a <button> or a
// `.sign` glyph is skipped so gutter +/− signs and the add-comment button never
// match. Only mounted DOM is scanned — off-screen/virtualized rows aren't.
export function collectMatches(root: HTMLElement, query: string, cellSelector = '.cell'): Range[] {
  const ranges: Range[] = [];
  if (!query) return ranges;
  const q = query.toLowerCase();
  root.querySelectorAll<HTMLElement>(cellSelector).forEach((cell) => {
    const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT, {
      acceptNode(n) {
        const p = (n as Text).parentElement;
        if (!p || p.closest('button') || p.closest('.sign')) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const text = (node.nodeValue ?? '').toLowerCase();
      let from = 0;
      let idx: number;
      while ((idx = text.indexOf(q, from)) !== -1) {
        const r = document.createRange();
        r.setStart(node, idx);
        r.setEnd(node, idx + q.length);
        ranges.push(r);
        from = idx + q.length;
      }
    }
  });
  return ranges;
}

// Clear both the all-matches and current-match highlights for `name`.
export function clearHighlights(name: string): void {
  if (!codeFindSupported()) return;
  const store = (CSS as unknown as { highlights: Map<string, unknown> }).highlights;
  store.delete(name);
  store.delete(`${name}-current`);
}

// All hits get the base highlight (`name`); the active one gets a second,
// higher-priority highlight (`name-current`) painted on top of it. The CSS for
// both `name`s lives in styles.css (`::highlight(diff-search)` / `code-find`).
export function applyHighlights(name: string, ranges: Range[], current: number): void {
  if (!codeFindSupported()) return;
  const H = (window as unknown as { Highlight: new (...r: Range[]) => { priority: number } }).Highlight;
  const store = (CSS as unknown as { highlights: Map<string, unknown> }).highlights;
  store.set(name, new H(...ranges));
  const cur = ranges[current];
  const hc = cur ? new H(cur) : new H();
  hc.priority = 1;
  store.set(`${name}-current`, hc);
}

// Center a match Range in its scroll viewport. Returns false if the range is
// detached/collapsed (nothing to scroll to).
export function scrollRangeIntoView(range: Range | undefined, scroller: HTMLElement | null): boolean {
  if (!range || !scroller) return false;
  const rect = range.getBoundingClientRect();
  if (rect.top === 0 && rect.bottom === 0) return false; // detached/collapsed
  const sRect = scroller.getBoundingClientRect();
  const top = scroller.scrollTop + (rect.top - sRect.top) - scroller.clientHeight / 2 + rect.height / 2;
  scroller.scrollTo({ top: Math.max(0, top) });
  return true;
}
