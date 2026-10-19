import React, { useCallback, useEffect, useRef, useState } from 'react';

// The table of contents of a Markdown file shown in a side sheet (FileSheet.tsx)
// — the design docs this app opens in a sheet are long, and a sheet has no other
// way to see their shape or jump within them.
//
// It reads the *rendered* body rather than the Markdown source: mdToHtml already
// turned `##` into an <h2>, so the headings are right there in the DOM with
// their inline markup resolved, and markdown.tsx gives them no ids. That also
// means one implementation covers every flavour of file sheet (repo file, task
// file, attachment). A link to a heading (`notes.md#results`) is resolved the
// same way, by slugging the rendered headings' text (findHeading).
//
// Two layouts, per the request, picked from the width the reviewer dragged the
// sheet to:
//  - wide enough → docked on the right, Wikipedia-style, sticky so it stays put
//    while the doc scrolls, with the section you're in marked;
//  - too narrow → a button in the sheet header that drops the same list over the
//    content.

export type TocEntry = { text: string; level: number; el: HTMLElement };

// Which headings make a table of contents. h4 and deeper are left out: they're
// rare in these docs and turn the list into an outline of an outline.
const TOC_SELECTOR = '.md h1, .md h2, .md h3';

// A doc needs at least this many headings to be worth a TOC at all — one
// heading is just the title again.
const MIN_ENTRIES = 2;

// Below this content width the docked TOC stops being free: it would eat into
// the prose column (the sheet's own minimum is 420px) rather than sit beside it,
// so it becomes the header button instead. Measured on the sheet body, which is
// the sheet width minus its padding — at the default 800px sheet the TOC docks.
const DOCK_MIN_WIDTH = 700;

// Where a heading should land under the top edge of the scroller once jumped to.
const SCROLL_MARGIN = 8;

function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(p).overflowY)) return p;
  }
  return null;
}

// Scroll `el`'s scroller so that `el` sits SCROLL_MARGIN below its top edge.
function scrollToHeading(el: HTMLElement): void {
  const scroller = scrollParent(el);
  if (scroller) {
    scroller.scrollTop +=
      el.getBoundingClientRect().top - scroller.getBoundingClientRect().top - SCROLL_MARGIN;
  }
}

// The anchor GitHub gives a heading, which is what an agent or a README writes
// after the `#`: lower-cased, punctuation other than `-` and `_` dropped, and each
// space turned into a `-`.
export function headingSlug(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-');
}

// The heading under `root` that `anchor` (a link's fragment, without the `#`)
// names, or null. A repeated heading gets `-1`, `-2`, … appended in document
// order, as on GitHub.
export function findHeading(root: HTMLElement, anchor: string): HTMLElement | null {
  let want = anchor;
  try {
    want = decodeURIComponent(anchor);
  } catch {
    // A malformed escape is compared as written.
  }
  want = want.toLowerCase();
  const seen = new Map<string, number>();
  for (const h of root.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6')) {
    const slug = headingSlug(h.textContent ?? '');
    const n = seen.get(slug) ?? 0;
    seen.set(slug, n + 1);
    if ((n ? `${slug}-${n}` : slug) === want) return h;
  }
  return null;
}

// Scrolls to the heading `anchor` names, if `root` has one. Returns whether it did.
export function scrollToAnchor(root: HTMLElement, anchor: string): boolean {
  const h = findHeading(root, anchor);
  if (h) scrollToHeading(h);
  return !!h;
}

function TocList({
  entries,
  active,
  onPick,
}: {
  entries: TocEntry[];
  active: number;
  onPick: (i: number) => void;
}): React.ReactElement {
  return (
    <nav className="doc-toc-list" aria-label="Table of contents">
      <div className="doc-toc-head">Contents</div>
      <ol>
        {entries.map((e, i) => (
          <li key={i} className={`doc-toc-l${e.level}${i === active ? ' current' : ''}`}>
            <button type="button" onClick={() => onPick(i)} title={e.text}>
              {e.text}
            </button>
          </li>
        ))}
      </ol>
    </nav>
  );
}

function TocIcon(): React.ReactElement {
  return (
    <svg
      viewBox="0 0 24 24"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 6h10" />
      <path d="M4 12h16" />
      <path d="M4 18h13" />
    </svg>
  );
}

// `root` is the element the Markdown is rendered into, `enabled` says this sheet
// is showing Markdown at all, and `contentKey` changes whenever the rendered
// body does (a different file, or the same file at another revision) — the
// headings are re-read from the DOM then.
//
// Returns the pieces the sheet places itself: `button` goes in the sheet header
// (null while the TOC is docked, or when there's nothing to list) and `toc` goes
// first inside the scrolling content, as either the docked column (`docked`,
// which the content lays out as a flex row and the list takes the right of) or
// the overlay the button opens.
export function useDocToc(
  root: React.RefObject<HTMLElement | null>,
  enabled: boolean,
  contentKey: string | null,
): { button: React.ReactNode; toc: React.ReactNode; docked: boolean } {
  const [entries, setEntries] = useState<TocEntry[]>([]);
  const [active, setActive] = useState(0);
  const [wide, setWide] = useState(true);
  const [open, setOpen] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);

  // The headings, straight out of what was just rendered — and re-read whenever
  // that rendering is replaced. Markdown re-renders its whole body through
  // dangerouslySetInnerHTML (a doc's embedded images arrive after the first
  // paint, for one), which swaps every heading node for a fresh one; an entry
  // still holding the old, now-detached node would scroll and highlight
  // nothing. Elements are compared by identity, so re-collecting can't loop.
  useEffect(() => {
    const el = root.current;
    if (!enabled || !el) {
      setEntries([]);
      return;
    }
    const collect = (): void => {
      const found = Array.from(el.querySelectorAll<HTMLElement>(TOC_SELECTOR));
      setEntries((prev) => {
        if (prev.length === found.length && prev.every((e, i) => e.el === found[i])) return prev;
        return found.length >= MIN_ENTRIES
          ? found.map((h) => ({ el: h, level: Number(h.tagName[1]), text: h.textContent?.trim() || '' }))
          : [];
      });
    };
    collect();
    setActive(0);
    const mo = new MutationObserver(collect);
    mo.observe(el, { childList: true, subtree: true });
    return () => mo.disconnect();
  }, [enabled, contentKey, root]);

  // Docked or not is the sheet's current width, which the reviewer can drag
  // mid-read (sheets.tsx writes it straight onto the panel, so there's no state
  // to subscribe to — observe the box instead).
  useEffect(() => {
    const el = root.current;
    // Nothing to lay out for a code body; and jsdom has no ResizeObserver, so a
    // component test that doesn't stub one keeps the docked default.
    if (!enabled || !el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([e]) => setWide(e.contentRect.width >= DOCK_MIN_WIDTH));
    ro.observe(el);
    return () => ro.disconnect();
  }, [root, enabled]);

  // Which section the reader is in, for the docked list's marker.
  useEffect(() => {
    const el = root.current;
    if (!entries.length || !el) return;
    const scroller = scrollParent(el);
    if (!scroller) return;
    let frame = 0;
    const measure = (): void => {
      frame = 0;
      const top = scroller.getBoundingClientRect().top + SCROLL_MARGIN + 1;
      let i = 0;
      for (let k = 0; k < entries.length; k++) {
        if (entries[k].el.getBoundingClientRect().top <= top) i = k;
      }
      setActive(i);
    };
    const onScroll = (): void => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    measure();
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      scroller.removeEventListener('scroll', onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [entries, root]);

  // The overlay is a transient thing: it goes away once the sheet is wide enough
  // to dock the same list, and on a click anywhere outside it. Capture phase —
  // the sheet stops mousedown propagation of its own (so a click inside a sheet
  // never dismisses the stack), which a bubble-phase listener would never see.
  useEffect(() => {
    if (wide && open) setOpen(false);
  }, [wide, open]);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent): void => {
      const t = e.target as Node;
      if (!panelRef.current?.contains(t) && !(t instanceof Element && t.closest('.doc-toc-btn'))) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown, true);
    return () => document.removeEventListener('mousedown', onDown, true);
  }, [open]);

  const pick = useCallback(
    (i: number) => {
      const target = entries[i]?.el;
      if (!target) return;
      scrollToHeading(target);
      setActive(i);
      setOpen(false);
    },
    [entries],
  );

  if (!entries.length) return { button: null, toc: null, docked: false };

  const list = <TocList entries={entries} active={active} onPick={pick} />;
  return {
    docked: wide,
    button: wide ? null : (
      <button
        type="button"
        className={`rail-icon-btn doc-toc-btn${open ? ' on' : ''}`}
        aria-expanded={open}
        title="Contents"
        onClick={() => setOpen((v) => !v)}
      >
        <TocIcon />
      </button>
    ),
    toc: wide ? (
      <aside className="doc-toc docked">{list}</aside>
    ) : open ? (
      // A zero-height sticky wrapper, so the floating panel stays pinned to the
      // top of the scroller instead of scrolling away with the content it covers.
      <div className="doc-toc-float" ref={panelRef}>
        <aside className="doc-toc floating">{list}</aside>
      </div>
    ) : null,
  };
}

export default useDocToc;
