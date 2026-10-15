import React from 'react';
import { useHoverTip } from './hover-tip';

// The compact header's stand-in for its property row.
//
// At rest the request header (and the pull-request page's, which shares the
// frame) shows its properties as a row of badges: id, base, tip, model, effort,
// advisor, account, context. Once the header has shrunk (sticky-head.ts, the
// `.past-half` state) those badges are hidden and this one chip takes their
// place in the row that flies up beside the title: it names the properties a
// reviewer glances at most in a few words, counts the rest as +N, and lists
// every one of them on hover, in the dl/dt/dd card the activity and Codebase
// stats already use.
//
// The point of it is width. Nothing in the old compact row could shrink, so a
// long title or a full set of badges pushed the actions past the pane's edge;
// the chip's summary ellipsizes and the chip itself can shrink to nothing
// (styles.css .props-chip), and the title beside it is cut to one line, so the
// compact row fits whatever the title's length and the pane's width. At rest it
// is display:none; the header's measuring and compact states show it.
export type HeaderChipRow = { label: string; value: React.ReactNode };

export function HeaderChip({
  summary,
  more = 0,
  rows,
}: {
  /** The few words shown in the chip, e.g. `main · opus · high`. */
  summary: string;
  /** How many properties the summary leaves out, shown as +N; 0 shows nothing. */
  more?: number;
  /** Every property, for the hover list. */
  rows: HeaderChipRow[];
}): React.ReactElement {
  const tip = useHoverTip<HTMLSpanElement>(
    <dl>
      {rows.map((r) => (
        <React.Fragment key={r.label}>
          <dt>{r.label}</dt>
          <dd>{r.value}</dd>
        </React.Fragment>
      ))}
    </dl>,
    { placement: 'below', className: 'hover-tip-metrics hover-tip-loc' },
  );
  return (
    <span className="props-chip" {...tip.triggerProps}>
      <span className="props-chip-text">{summary}</span>
      {more > 0 && <span className="props-chip-more">+{more}</span>}
      {tip.tip}
    </span>
  );
}
