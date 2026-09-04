import type { Project, Task } from './env';
import { isDraft, isEmptyDraft } from './drafts';
import { isAbandoned, isResolved } from './lifecycle';

// The query language behind the title bar's search box (TitleBarSearch.tsx).
// A query is a list of space-separated terms; each is either a word to look for
// in a request's title or a `qualifier:value` filter on one of its columns, and
// either can be negated with a leading `-`. Terms are ANDed. There is no OR and
// there are no parentheses, because the box exists to find one request rather
// than to express a set.
//
// Why this is written here rather than taken off the shelf. `liqe` is the
// closest fit: Lucene-like syntax, and its AST records the source offsets that
// painting each part of the query needs. It cannot run in this renderer, though.
// `liqe.parse` compiles a getter with `new Function` for every `field:value`
// term it reads (its `hydrateAst`), and the renderer is served under
// `script-src 'self' 'wasm-unsafe-eval'` (src/renderer/index.html), where that
// throws `EvalError: Evaluating a string as JavaScript violates the following
// Content Security Policy directive` — measured from a call in this bundle, not
// assumed. Adopting it would mean adding `'unsafe-eval'` to the window that
// renders agent-authored Markdown. The parsers that evaluate nothing
// (`search-query-parser`, `lucene-query-parser`) report no offsets, so the box
// would still need its own tokenizer for the highlighting.
//
// The second half of the reason applies to any grammar: a box that filters as
// you type is handed half-written queries. `project:"gree` is a syntax error to
// a grammar and an ordinary state here, where an unterminated quote reads as a
// value that runs to the end of the string. Nothing in the box has to decide
// what to paint when the parse throws, because it does not throw.

/** One term of a query, with the offsets the box paints it at. */
export type QueryTerm = {
  /** Where the term starts in the query string, at its `-` if it has one. */
  start: number;
  /** Where it ends (exclusive). */
  end: number;
  /** Written with a leading `-`: a request matches when the term does not. */
  negated: boolean;
  /** The qualifier's name, lowercased, or null for a plain word. */
  field: string | null;
  /** Where the value starts: after `qualifier:`, at the opening quote if quoted. */
  valueStart: number;
  /** The value with its quotes removed and its `\` escapes resolved. */
  value: string;
  /** What is wrong with the term, for the box to paint: a qualifier nobody
      filters on, or a value outside a closed vocabulary. Both still run as a
      title search rather than matching nothing, so a mistyped qualifier narrows
      the list instead of emptying it. */
  problem: 'field' | 'value' | null;
};

/** What a term is matched against: the request, plus the name of the project it
    belongs to, which `project:` compares with and the task row does not hold. */
export type QuerySubject = { task: Task; projectName: string };

// The flags `is:` takes. Each is a question about the request that its columns
// answer directly, and the set is deliberately the same vocabulary the sidebar
// already sorts by (App.tsx's GROUPS) so that a filter here means what the
// section headings there mean.
export const IS_FLAGS: Record<string, (t: Task) => boolean> = {
  draft: isDraft,
  unread: (t) => !!t.unread,
  running: (t) => t.run_state === 'running' && !t.paused,
  paused: (t) => !!t.paused,
  done: isResolved,
  abandoned: isAbandoned,
  open: (t) => !isDraft(t) && !isResolved(t) && !isAbandoned(t),
};

/** The qualifiers the box filters on, in the order its hint line names them. */
export const QUALIFIERS = ['project', 'status', 'is', 'base'] as const;

// A lifecycle as it is written in a query: lowercased, and with `-` accepted for
// the `_` that AWAITING_REVIEW has in the database, since a hyphen is what a
// human types.
function normalized(v: string): string {
  return v.toLowerCase().replace(/-/g, '_');
}

function equalsIgnoringCase(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

// Read one term's value, starting at `from`. A quoted value runs to its closing
// quote and a bare one to the next space; an unterminated quote runs to the end
// of the query, which is the state every quoted value passes through while it is
// being typed.
function readValue(query: string, from: number): { value: string; end: number } {
  if (query[from] === '"') {
    let value = '';
    let i = from + 1;
    for (; i < query.length; i++) {
      if (query[i] === '\\' && i + 1 < query.length) {
        value += query[++i];
        continue;
      }
      if (query[i] === '"') return { value, end: i + 1 };
      value += query[i];
    }
    return { value, end: i };
  }
  let i = from;
  while (i < query.length && !/\s/.test(query[i])) i++;
  return { value: query.slice(from, i), end: i };
}

// A qualifier is a letter followed by word characters and a colon. Anything else
// before a colon (a time like `10:30`, a Windows path) reads as a plain word.
const QUALIFIER_RE = /^([a-z][\w-]*):/i;

/** Split a query into its terms. Never throws: every string is a query, and a
    half-typed one is a query for what has been typed so far. */
export function parseQuery(query: string): QueryTerm[] {
  const terms: QueryTerm[] = [];
  let i = 0;
  while (i < query.length) {
    if (/\s/.test(query[i])) {
      i++;
      continue;
    }
    const start = i;
    // A lone `-` is a word, not a negation of nothing.
    const negated = query[i] === '-' && i + 1 < query.length && !/\s/.test(query[i + 1]);
    if (negated) i++;
    const qualifier = QUALIFIER_RE.exec(query.slice(i));
    const field = qualifier ? qualifier[1].toLowerCase() : null;
    if (qualifier) i += qualifier[0].length;
    const valueStart = i;
    const { value, end } = readValue(query, i);
    i = end;
    terms.push({ start, end, negated, field, valueStart, value, problem: problemWith(field, value) });
  }
  return terms;
}

// Which part of a term the box paints as a mistake. Only closed vocabularies are
// checked: `is:` is this module's own, while a project name, a branch and a
// lifecycle are the install's, so a value nobody has yet is not a typo.
function problemWith(field: string | null, value: string): 'field' | 'value' | null {
  if (field === null) return null;
  if (!(QUALIFIERS as readonly string[]).includes(field)) return 'field';
  if (field === 'is' && value !== '' && !(normalized(value) in IS_FLAGS)) return 'value';
  return null;
}

// Whether one term is true of one request. An empty value (`is:` with nothing
// typed after it yet) constrains nothing, so the list does not blank out between
// the colon and the first letter of the value.
function termMatches(term: QueryTerm, subject: QuerySubject): boolean {
  const { task } = subject;
  const value = term.value;
  if (value === '') return true;
  switch (term.problem === null ? term.field : null) {
    case 'project':
      return equalsIgnoringCase(subject.projectName, value) || task.project_id === value;
    case 'status':
      return normalized(task.lifecycle) === normalized(value);
    case 'base':
      return equalsIgnoringCase(task.base_branch, value);
    case 'is':
      return IS_FLAGS[normalized(value)](task);
    default: {
      // A plain word, and equally a qualifier this module does not filter on
      // (`ratio:2` is a title as readily as a filter): match the term as it was
      // typed against the title, or against the id, which is how a request is
      // named in a commit message or by another agent.
      const text = term.field === null ? value : `${term.field}:${value}`;
      const needle = text.toLowerCase();
      return task.title.toLowerCase().includes(needle) || task.id.startsWith(needle);
    }
  }
}

/** Whether a request matches the whole query. */
export function matchesQuery(terms: QueryTerm[], subject: QuerySubject): boolean {
  return terms.every((t) => termMatches(t, subject) !== t.negated);
}

/**
 * The requests a query finds, most recently active first. That is the order
 * whatever the query says, since recency is what "which of these did I mean?"
 * is usually answered by.
 *
 * Untouched drafts are left out for the same reason the sidebar leaves them out
 * (drafts.ts): a compose form nobody has typed in is not yet a request.
 */
export function searchRequests(
  query: string,
  ctx: { tasks: Task[]; projects: Record<string, Project> },
): Task[] {
  return requestsMatching(parseQuery(query), ctx).sort(
    (a, b) => (b.updated_at ?? 0) - (a.updated_at ?? 0),
  );
}

/** The same filtering off already-parsed terms and in no particular order, for
    the caller that has to leave one term out: the counts beside the values
    offered for a term are of the requests the *rest* of the query finds. */
export function requestsMatching(
  terms: QueryTerm[],
  { tasks, projects }: { tasks: Task[]; projects: Record<string, Project> },
): Task[] {
  return tasks.filter((task) => {
    const project = projects[task.project_id];
    return (
      !isEmptyDraft(task, project) && matchesQuery(terms, { task, projectName: project?.name ?? '' })
    );
  });
}

/** A value as the box would have to write it: quoted, so that a project name
    with a space in it is one term. Always quoted rather than only when needed,
    so the query the box opens with shows the syntax for a value that has to be. */
export function quoteValue(value: string): string {
  return `"${value.replace(/([\\"])/g, '\\$1')}"`;
}

/** The same value written for a query the human is in the middle of: quoted only
    where a bare word would not parse back to it, since `status:merged` is what
    they would have typed and `status:"merged"` is not. */
function writeValue(value: string): string {
  return /^[^\s"'-][^\s"]*$/.test(value) ? value : quoteValue(value);
}

/** What the box holds when it opens: the current project, and a trailing space
    so that whatever is typed next is a term of its own. */
export function defaultQuery(project: Project | null | undefined): string {
  return project ? `project:${quoteValue(project.name)} ` : '';
}

/** The term the caret is in. A caret at the very end of a term counts as inside
    it, which is where typing leaves it. */
export function termAt(terms: QueryTerm[], caret: number): QueryTerm | null {
  return terms.find((t) => caret >= t.start && caret <= t.end) ?? null;
}

/** The line under the results, which says what else can be typed. This is the
    whole of the box's discoverability, so it is always there rather than only on
    an empty query. */
export const QUALIFIER_HINT = QUALIFIERS.map((q) => `${q}:`).join('  ');

/** One value the term the caret is in could be given, with how many requests
    have it, so a value that would find nothing reads as one. */
export type ValueChoice = { value: string; count: number };

/** The term whose value the caret is in and whose qualifier is one we can offer
    values for, or null anywhere else in the query. */
export function completingTerm(terms: QueryTerm[], caret: number): QueryTerm | null {
  const term = termAt(terms, caret);
  if (!term || term.field === null || term.problem === 'field') return null;
  return caret >= term.valueStart ? term : null;
}

// Distinct values of one column, most used first, which is the order that puts
// the project you work in at the top of `project:` without anything having to
// know which one that is.
function byUse(values: string[]): ValueChoice[] {
  const counts = new Map<string, number>();
  for (const v of values) if (v) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
}

/**
 * The values to offer for the term the caret is in, narrowed by what has been
 * typed of one already. Every list but `is:` is read off the requests themselves
 * rather than from a table here: a status or a branch nobody has used is not
 * worth offering, and a list built from the data cannot drift from it.
 *
 * `tasks` are the requests the rest of the query already finds
 * (`requestsMatching` without this term), so each count says how many requests
 * picking that value would leave rather than how many exist.
 */
export function valueChoices(
  term: QueryTerm,
  { tasks, projects }: { tasks: Task[]; projects: Record<string, Project> },
): ValueChoice[] {
  const perProject = new Map<string, number>();
  for (const t of tasks) perProject.set(t.project_id, (perProject.get(t.project_id) ?? 0) + 1);
  const all =
    term.field === 'project'
      ? Object.values(projects)
          .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
          .map((p) => ({ value: p.name, count: perProject.get(p.id) ?? 0 }))
      : term.field === 'is'
        ? Object.entries(IS_FLAGS).map(([value, test]) => ({
            value,
            count: tasks.filter((t) => test(t)).length,
          }))
        : byUse(tasks.map((t) => (term.field === 'status' ? t.lifecycle.toLowerCase() : t.base_branch)));
  const typed = term.value.toLowerCase();
  return all
    .filter((c) => c.value.toLowerCase().includes(typed))
    .sort((a, b) => Number(b.value.toLowerCase().startsWith(typed)) - Number(a.value.toLowerCase().startsWith(typed)));
}

/** The query with one of those values written into the term the caret is in, and
    where the caret goes afterwards: past the value and the space after it, so the
    next thing typed is a term of its own. */
export function completeTerm(
  query: string,
  term: QueryTerm,
  value: string,
): { query: string; caret: number } {
  const written = writeValue(value);
  const before = query.slice(0, term.valueStart) + written;
  const rest = query.slice(term.end);
  return {
    query: before + (rest.startsWith(' ') ? rest : ` ${rest}`),
    caret: before.length + 1,
  };
}
