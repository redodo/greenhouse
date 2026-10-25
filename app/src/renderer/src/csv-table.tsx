import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { withMarks } from './TitleBarSearch';

// A `.csv` or `.tsv` file shown as a table with one filter box per column, in
// place of its raw text. Used by the file sheet (FileSheet.tsx) and the
// Codebase tab (CodebaseFileView.tsx), which both offer the plain code view
// through a ViewToggle (view-toggle.tsx).

export function isCsvPath(p: string): boolean {
  return /\.(csv|tsv)$/i.test(p);
}

// RFC 4180 parsing: a field in double quotes may hold the delimiter, line
// breaks, and `""` for a literal quote. CRLF and LF both end a record. A
// trailing line break does not start an empty last record.
export function parseCsv(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
      } else {
        field += c;
      }
      i++;
      continue;
    }
    if (c === '"' && field === '') {
      quoted = true;
    } else if (c === delimiter) {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      if (c === '\r' && text[i + 1] === '\n') i++;
    } else {
      field += c;
    }
    i++;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

// Every case-insensitive occurrence of `needle` (already lower-cased) in `text`,
// as [start, end) ranges for withMarks.
export function matchRanges(text: string, needle: string): [number, number][] {
  const ranges: [number, number][] = [];
  if (!needle) return ranges;
  const hay = text.toLowerCase();
  for (let at = hay.indexOf(needle); at !== -1; at = hay.indexOf(needle, at + needle.length)) {
    ranges.push([at, at + needle.length]);
  }
  return ranges;
}

// Rows are drawn only while they are in or near the scroll box's view; a
// 2 MB file can hold tens of thousands. For that every row is one line of a
// known height: a line break inside a quoted field is shown as "↵", and a value
// wider than its column is cut off with an ellipsis (its full text is the cell's
// tooltip).
const ROW_HEIGHT = 27; // until the first drawn row has been measured
const OVERSCAN = 10; // rows drawn above and below the view
const UNMEASURED_ROWS = 50; // rows drawn while the box has no height yet
const MAX_COLUMN_WIDTH = 420;
const MIN_COLUMN_WIDTH = 80; // room for the filter box
const CELL_PADDING = 8 + 8 + 1; // horizontal padding plus the right border

// One line of a cell's text.
function cellText(value: string): string {
  return value.replace(/\r?\n/g, '↵');
}

// Each column's width, from its longest value and its header measured in the
// table's own font, so a column keeps one width however far the table scrolls.
// Null where there is no canvas to measure with (jsdom), which leaves the
// widths to the table's automatic layout.
function measureColumns(table: HTMLTableElement, header: string[], body: string[][], columns: number): number[] | null {
  const ctx = document.createElement('canvas').getContext('2d');
  if (!ctx) return null;
  const { fontSize, fontFamily } = getComputedStyle(table);
  const longest = Array.from({ length: columns }, () => '');
  for (const row of body) {
    for (let i = 0; i < columns; i++) {
      const v = row[i];
      if (v && v.length > longest[i].length) longest[i] = v;
    }
  }
  return longest.map((value, i) => {
    ctx.font = `${fontSize} ${fontFamily}`;
    const cell = ctx.measureText(cellText(value)).width;
    ctx.font = `600 ${fontSize} ${fontFamily}`;
    const head = ctx.measureText(header[i] ?? '').width;
    const width = Math.ceil(Math.max(cell, head) + CELL_PADDING);
    return Math.min(MAX_COLUMN_WIDTH, Math.max(MIN_COLUMN_WIDTH, width));
  });
}

export default function CsvTable({ text, path }: { text: string; path: string }): React.ReactElement {
  const { header, body } = useMemo(() => {
    const rows = parseCsv(text, /\.tsv$/i.test(path) ? '\t' : ',');
    return { header: rows[0] ?? [], body: rows.slice(1) };
  }, [text, path]);
  const columns = useMemo(() => body.reduce((m, r) => Math.max(m, r.length), header.length), [header, body]);
  const cols = useMemo(() => Array.from({ length: columns }, (_, i) => i), [columns]);
  const [filters, setFilters] = useState<string[]>([]);

  // Each column's filter as it is matched: trimmed and lower-cased.
  const needles = useMemo(() => filters.map((f) => f.trim().toLowerCase()), [filters]);
  const matching = useMemo(() => {
    const active = needles.map((f, i) => [i, f] as const).filter(([, f]) => f);
    if (!active.length) return body;
    return body.filter((r) => active.every(([i, f]) => (r[i] ?? '').toLowerCase().includes(f)));
  }, [body, needles]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const tableRef = useRef<HTMLTableElement>(null);
  const [view, setView] = useState({ top: 0, height: 0 });
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const read = (): void => setView({ top: el.scrollTop, height: el.clientHeight });
    // Rendered before the browser paints the new scroll position; a render
    // scheduled the usual way lands a frame later, and that frame shows the
    // empty spacer where the rows should be.
    const onScroll = (): void => flushSync(read);
    read();
    el.addEventListener('scroll', onScroll, { passive: true });
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(read) : null;
    ro?.observe(el);
    return () => {
      el.removeEventListener('scroll', onScroll);
      ro?.disconnect();
    };
  }, []);

  const [widths, setWidths] = useState<number[] | null>(null);
  useLayoutEffect(() => {
    if (tableRef.current) setWidths(measureColumns(tableRef.current, header, body, columns));
  }, [header, body, columns]);

  // The row height the window arithmetic uses, corrected from a drawn row.
  const [rowHeight, setRowHeight] = useState(ROW_HEIGHT);
  useLayoutEffect(() => {
    const h = tableRef.current?.querySelector<HTMLElement>('tr.csv-row')?.offsetHeight;
    if (h && h !== rowHeight) setRowHeight(h);
  });

  // A filter change starts the matching rows from the top.
  useLayoutEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [needles]);

  const total = matching.length;
  const inView = view.height ? Math.ceil(view.height / rowHeight) : UNMEASURED_ROWS;
  // Never past the last rows: `view` can still hold a scroll position from
  // before the rows were filtered down.
  const first = Math.max(0, Math.min(Math.floor(view.top / rowHeight), total - inView) - OVERSCAN);
  const last = Math.min(total, first + inView + 2 * OVERSCAN);

  const setFilter = (i: number, value: string): void =>
    setFilters((prev) => {
      const next = prev.slice();
      next[i] = value;
      return next;
    });
  const filtered = needles.some((f) => f);
  // An empty row as tall as the rows it stands for, so the scroll box keeps the
  // height of the whole table.
  const spacer = (rows: number, key: string): React.ReactNode =>
    rows > 0 && (
      <tr key={key} aria-hidden="true">
        <td className="csv-spacer" colSpan={columns} style={{ height: rows * rowHeight }} />
      </tr>
    );

  return (
    <div className="csv-view">
      <div className="csv-count">
        {filtered ? `${total} of ${body.length} rows` : `${body.length} rows`}
        {filtered && (
          <button className="csv-clear" onClick={() => setFilters([])}>
            Clear filters
          </button>
        )}
      </div>
      <div className="csv-scroll" ref={scrollRef}>
        <table
          className={`csv-table${widths ? ' fixed' : ''}`}
          ref={tableRef}
          style={widths ? { width: widths.reduce((a, b) => a + b, 0) } : undefined}
        >
          {widths && (
            <colgroup>
              {widths.map((w, i) => (
                <col key={i} style={{ width: w }} />
              ))}
            </colgroup>
          )}
          <thead>
            <tr>
              {cols.map((i) => (
                <th key={i}>{header[i] ?? ''}</th>
              ))}
            </tr>
            <tr className="csv-filters">
              {cols.map((i) => (
                <th key={i}>
                  <input
                    className="ds-input"
                    placeholder="Filter"
                    aria-label={`Filter ${header[i] || `column ${i + 1}`}`}
                    spellCheck={false}
                    value={filters[i] ?? ''}
                    onChange={(e) => setFilter(i, e.target.value)}
                  />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {spacer(first, 'before')}
            {matching.slice(first, last).map((r, k) => {
              const index = first + k;
              return (
                <tr key={index} className={`csv-row${index % 2 ? ' odd' : ''}`}>
                  {cols.map((i) => {
                    const value = cellText(r[i] ?? '');
                    const capped = widths?.[i] === MAX_COLUMN_WIDTH;
                    return (
                      <td key={i} title={capped && value ? value : undefined}>
                        {withMarks(value, matchRanges(value, needles[i] ?? ''))}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
            {spacer(total - last, 'after')}
          </tbody>
        </table>
      </div>
      {!total && <p className="doc-sheet-empty">No rows match these filters.</p>}
    </div>
  );
}
