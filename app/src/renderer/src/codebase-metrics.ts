import type { FileStats } from './env';

// The statistics the Codebase tree can show on its rows, and the rules for
// rolling them up a directory. Everything here comes from one `scc` run per
// (project, revision) — see orchestrator/src/scc.js — so adding an option is a
// matter of naming a field, not of computing anything new.
//
// A directory row can't just average its children: "comment %" over a folder is
// the folder's comments over the folder's lines, not the mean of per-file
// ratios (which would weight a 3-line file like a 3,000-line one). So each
// metric either `sums` a raw field or `derives` its value from the summed raw
// fields — the same distinction design/complexity-metrics-spike.md §5.1 calls
// `aggregate`, kept here because this is the layer that renders it.

// The raw per-file numbers a subtree accumulates. Kept separate from the
// metrics themselves so a new derived metric costs no extra traversal.
export type StatSums = {
  lines: number;
  code: number;
  comment: number;
  blank: number;
  complexity: number;
  uloc: number;
  bytes: number;
  files: number;
};

export type MetricId = 'code' | 'lines' | 'comment' | 'blank' | 'commentRatio' | 'complexity' | 'repeated';

export type Metric = {
  id: MetricId;
  // What the dropdown shows.
  label: string;
  // What the hover card calls it, and the one-line explanation under it.
  hint: string;
  value: (s: StatSums) => number;
  // Ratios print as a percentage; counts print compactly (1.2k).
  format: 'count' | 'percent';
  // Which end of the distribution is worth looking at, and therefore which end
  // the shading heats up. For most statistics that's the high end; for comment
  // share it's the *low* end — a 2,000-line file nobody explained.
  direction: 'higher' | 'lower';
};

export const METRICS: Metric[] = [
  {
    id: 'code',
    label: 'Code lines',
    hint: 'Lines that are neither blank nor comment',
    value: (s) => s.code,
    format: 'count',
    direction: 'higher',
  },
  {
    id: 'lines',
    label: 'Total lines',
    hint: 'Every line, including blanks',
    value: (s) => s.lines,
    format: 'count',
    direction: 'higher',
  },
  {
    id: 'comment',
    label: 'Comment lines',
    hint: 'Lines scc read as comment',
    value: (s) => s.comment,
    format: 'count',
    direction: 'higher',
  },
  {
    id: 'blank',
    label: 'Blank lines',
    hint: 'Whitespace-only lines',
    value: (s) => s.blank,
    format: 'count',
    direction: 'higher',
  },
  {
    id: 'commentRatio',
    label: 'Comment share',
    hint: 'Comment lines over comment + code',
    value: (s) => (s.code + s.comment ? (100 * s.comment) / (s.code + s.comment) : 0),
    format: 'percent',
    direction: 'lower',
  },
  {
    // scc's own estimate — branch/loop keywords per language, no parser. At file
    // scale it ranks almost exactly like `code` (spike §6.1); it's here because
    // it's free and because the per-100-lines reading of it isn't redundant.
    id: 'complexity',
    label: 'Complexity (scc)',
    hint: "scc's branch-keyword count — no parser, ranks close to code lines",
    value: (s) => s.complexity,
    format: 'count',
    direction: 'higher',
  },
  {
    // `code - uloc` is how many of a file's code lines are repeats of another
    // line in the same file: the cheapest repetition signal there is, and the
    // one that points at copy-paste rather than at tangled logic.
    id: 'repeated',
    label: 'Repeated lines',
    hint: 'Code lines that repeat another line in the same file',
    value: (s) => Math.max(0, s.code - s.uloc),
    format: 'count',
    direction: 'higher',
  },
];

export const DEFAULT_METRIC: MetricId = 'code';

export function metricById(id: string | null | undefined): Metric {
  return METRICS.find((m) => m.id === id) ?? METRICS[0];
}

export const emptySums = (): StatSums => ({
  lines: 0,
  code: 0,
  comment: 0,
  blank: 0,
  complexity: 0,
  uloc: 0,
  bytes: 0,
  files: 0,
});

// One file's stats as a sum of one. `uloc` falls back to `code` when scc didn't
// report it, so "repeated lines" reads as 0 rather than as the whole file.
export function sumsForFile(c: FileStats): StatSums {
  return {
    lines: c.lines ?? 0,
    code: c.code ?? 0,
    comment: c.comment ?? 0,
    blank: c.blank ?? 0,
    complexity: c.complexity ?? 0,
    uloc: c.uloc ?? c.code ?? 0,
    bytes: c.bytes ?? 0,
    files: 1,
  };
}

export function addSums(into: StatSums, from: StatSums): void {
  into.lines += from.lines;
  into.code += from.code;
  into.comment += from.comment;
  into.blank += from.blank;
  into.complexity += from.complexity;
  into.uloc += from.uloc;
  into.bytes += from.bytes;
  into.files += from.files;
}

// Compact enough to sit in a narrow sidebar without ever wrapping the row:
// exact under 1000, then 1 decimal of k/M below ten of that unit (1.2k, 12k,
// 1.4M). Percentages get one decimal under 10%, none above. The hover card
// carries the exact figures either way.
export function formatMetric(n: number, format: Metric['format']): string {
  if (format === 'percent') return n < 10 ? `${n.toFixed(1)}%` : `${Math.round(n)}%`;
  if (n < 1000) return String(Math.round(n));
  if (n < 1e6) return n < 10_000 ? `${(n / 1000).toFixed(1)}k` : `${Math.round(n / 1000)}k`;
  return n < 1e7 ? `${(n / 1e6).toFixed(1)}M` : `${Math.round(n / 1e6)}M`;
}

// --- shading ---------------------------------------------------------------
// Rows are shaded by *percentile position*, never by raw value. Every statistic
// here is heavily right-skewed — over this repo scc's complexity is median 0 and
// max 117 — so a value→colour ramp would leave ~90% of rows in the bottom few
// percent of the range and read as "everything is fine". A percentile ramp puts
// the median row mid-scale by construction, whatever the shape of the data.
//
// Only the interesting *tail* is heated (the top quarter for a `higher` metric,
// the bottom quarter for `lower`), so most rows stay plain and a tint means
// something: mark the p99, describe the p90, say nothing about the rest.
export const HEAT_TAIL = 0.25;

// Where `v` sits between the extremes of `sorted` (ascending): the count of
// values strictly below it over `n - 1`, so the smallest row is exactly 0 and the
// largest exactly 1 however few rows there are. Dividing by `n` instead would put
// the minimum of a 3-file directory at 0.33 — outside its own bottom quartile —
// and no row would ever read as the lowest. Ties share a position, so equally
// large files shade identically.
export function percentileOf(sorted: number[], v: number): number {
  if (sorted.length < 2) return 0;
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] < v) lo = mid + 1;
    else hi = mid;
  }
  return Math.min(1, lo / (sorted.length - 1));
}

// 0 = don't shade, 1 = the hot end of the ramp. A distribution with no spread
// (every row identical) is never shaded: there's nothing to guide anyone toward.
export function heatFor(sorted: number[], v: number, direction: Metric['direction']): number {
  if (sorted.length < 2 || sorted[0] === sorted[sorted.length - 1]) return 0;
  const pct = percentileOf(sorted, v);
  const into = direction === 'higher' ? pct - (1 - HEAT_TAIL) : HEAT_TAIL - pct;
  return Math.max(0, Math.min(1, into / HEAT_TAIL));
}

// How the hover card says where a row sits, so the shading is never the only
// channel carrying it. Rounded to a whole percentile; the extremes are worth
// naming as such rather than as "p100".
export function percentileLabel(sorted: number[], v: number): string {
  if (sorted.length < 2) return '—';
  const pct = Math.round(percentileOf(sorted, v) * 100);
  if (pct >= 100) return 'highest here';
  if (pct <= 0) return 'lowest here';
  return `p${pct} here`;
}
