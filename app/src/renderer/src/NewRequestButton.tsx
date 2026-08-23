import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { useHoverTip } from './hover-tip';
import { PlusIcon } from './icons';

// The sidebar head's primary action: file a request in the selected project.
//
// It shares its row with the project's name, and that name is as long as the
// project's name happens to be, so how much of the row is left over is not
// something a width breakpoint can know: a 300px sidebar is roomy under
// "Orchard" and cramped under "Acme Clients Portal", where the button used
// to wrap its label onto a second line and grow into a green slab. So the
// button measures instead. It lays out all three of its labels off-screen, asks
// the row how wide it is and the title how wide it wants to be, and wears the
// widest label that still fits. With no room for any of them it keeps just the
// icon, and a tooltip then carries the name the label would have.
export type NewRequestFit = 'full' | 'short' | 'icon';

// Widest first: pickFit takes the first of these that fits.
const FITS: { fit: NewRequestFit; label: string }[] = [
  { fit: 'full', label: 'New request' },
  { fit: 'short', label: 'Request' },
  { fit: 'icon', label: '' },
];

// Small enough to sit on a 12px line without crowding it, which is what the
// gear on the other side of the row is drawn at too.
const ICON = 14;

// Growing the label takes a pixel more room than keeping it. The two numbers
// the choice is made from are part-integer (scrollWidth rounds up, a bounding
// rect doesn't), so the same row can measure a hair differently depending on
// which label is on the button at the time, and a row sitting exactly on a
// boundary would then swap labels forever, each choice re-triggering the
// measurement that unchooses it. A pixel of deadband is enough to settle it.
const GROW_MARGIN = 1;

export type FitRoom = {
  // The head row's content box. The title, the gap and the button all have to
  // come out of this.
  room: number;
  // How wide the title would be if nothing were cut off.
  titleWants: number;
  // The row's own column gap, kept between the two.
  gap: number;
  // What the button measures at wearing each of its three labels.
  widths: Record<NewRequestFit, number>;
  // The label it is wearing now, if it has picked one (see GROW_MARGIN).
  current?: NewRequestFit;
};

export function pickFit({ room, titleWants, gap, widths, current }: FitRoom): NewRequestFit {
  // The title asks for its full width, and gets it: the button is offered
  // what's left over, so putting a word on it never costs the project's name a
  // character. What the title can't do is ask for the whole row: past two
  // thirds of it the name is being ellipsized however this comes out, and
  // without a limit a long enough one would hold the button at its icon at
  // every sidebar width there is. The cap only bounds what the title's *demand*
  // takes away from the button; the space the button then doesn't use is still
  // the title's, so a short label never leaves a hole in the middle of the row.
  const claim = Math.min(titleWants, (room * 2) / 3);
  const free = room - gap - claim;
  const at = FITS.findIndex((f) => f.fit === current);
  const fits = (f: (typeof FITS)[number], i: number): boolean =>
    widths[f.fit] + (at >= 0 && i < at ? GROW_MARGIN : 0) <= free;
  return (FITS.find(fits) ?? FITS[FITS.length - 1]).fit;
}

// How wide `el` would be with nothing hidden: what it takes up now, plus
// whatever its own (or a child's) ellipsis is currently cutting off. Measured
// this way the answer doesn't move when the button beside it changes size,
// since the title only ever gives up exactly what the button takes, so choosing
// a label can never invalidate the measurement that chose it.
function naturalWidth(el: HTMLElement): number {
  let hidden = el.scrollWidth - el.clientWidth;
  for (const kid of el.children) {
    if (kid instanceof HTMLElement) hidden = Math.max(hidden, kid.scrollWidth - kid.clientWidth);
  }
  return el.getBoundingClientRect().width + hidden;
}

const px = (v: string): number => parseFloat(v) || 0;

export function NewRequestButton({
  row,
  title,
  disabled,
  onNew,
  onNewWindow,
}: {
  // The head row the button lives in, and the title it shares that row with:
  // the elements themselves rather than refs to them, because a ref the parent
  // owns is still null while this component's own layout effect runs (React
  // attaches a child's refs before its parent's), and the effect below is
  // exactly where they have to be observed. App holds them in state and hands
  // them down, which arrives here as an ordinary prop change.
  row: HTMLElement | null;
  title: HTMLElement | null;
  disabled: boolean;
  onNew: () => void;
  onNewWindow: () => void;
}): React.ReactElement {
  const probeRef = useRef<HTMLSpanElement>(null);
  const [fit, setFit] = useState<NewRequestFit>('full');
  // Only shown when the button is down to its icon (see the render below),
  // centered under it.
  const tip = useHoverTip<HTMLButtonElement>('New request', { placement: 'below', align: 'center' });

  const remeasure = useCallback(() => {
    const probe = probeRef.current;
    if (!row || !title || !probe) return;
    const style = getComputedStyle(row);
    const widths = {} as Record<NewRequestFit, number>;
    for (const { fit: f } of FITS) {
      const el = probe.querySelector(`[data-fit="${f}"]`);
      widths[f] = el ? el.getBoundingClientRect().width : 0;
    }
    const room = row.clientWidth - px(style.paddingLeft) - px(style.paddingRight);
    const titleWants = naturalWidth(title);
    const gap = px(style.columnGap);
    // Picked inside the update so it is the label actually on the button that
    // GROW_MARGIN is measured against, whatever else re-rendered meanwhile.
    setFit((cur) => pickFit({ room, titleWants, gap, widths, current: cur }));
  }, [row, title]);

  useLayoutEffect(() => {
    if (!row || !title || !probeRef.current) return;
    remeasure();
    // Everything that can change the answer changes one of these three boxes:
    // the row (the sidebar dragged, the window zoomed), the title (a project
    // renamed or switched to) or the probe (the UI font changed). Re-measuring
    // when the title's box changes does mean one extra pass right after the
    // label changes, since the title takes the space the button gave up, but
    // that pass measures the same untruncated title and picks the same label,
    // so it settles there rather than oscillating.
    if (typeof ResizeObserver === 'undefined') return; // jsdom
    const ro = new ResizeObserver(remeasure);
    for (const el of [row, title, probeRef.current]) ro.observe(el);
    return () => ro.disconnect();
  }, [remeasure, row, title]);

  const label = FITS.find((f) => f.fit === fit)?.label ?? '';
  return (
    <>
      {/* The three labels, laid out exactly as the button lays them out and
          never painted: this is what `widths` above measures. Kept in the DOM
          rather than measured once and cached, so a font change or a zoom is
          just another resize rather than a stale number. */}
      <span className="new-btn-probe" aria-hidden="true" ref={probeRef}>
        {FITS.map(({ fit: f, label: l }) => (
          <span key={f} className="new-btn new-btn-probe-row" data-fit={f}>
            <PlusIcon size={ICON} />
            {l && <span className="new-btn-label">{l}</span>}
          </span>
        ))}
      </span>
      <button
        className="new-btn"
        // The button can be down to a bare icon, so its name comes from here
        // rather than from whatever is (or isn't) printed on it.
        aria-label="New request"
        disabled={disabled}
        {...tip.triggerProps}
        onClick={(e) => {
          tip.hide();
          if (e.ctrlKey || e.metaKey) onNewWindow();
          else onNew();
        }}
        onMouseDown={(e) => e.button === 1 && e.preventDefault()} // no middle-click autoscroll
        onAuxClick={(e) => {
          if (e.button === 1) onNewWindow();
        }}
      >
        <PlusIcon size={ICON} />
        {label && <span className="new-btn-label">{label}</span>}
        {fit === 'icon' && tip.tip}
      </button>
    </>
  );
}
