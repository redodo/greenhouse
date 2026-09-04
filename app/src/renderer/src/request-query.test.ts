// The search box's query language (request-query.ts). These cases are about the
// two things the box needs from it: where each part of the query starts and ends
// (the painting is drawn from those offsets), and which requests a query finds.
import { describe, expect, it } from 'vitest';
import { makeProject, makeTask } from './test-fixtures';
import {
  completeTerm,
  completingTerm,
  defaultQuery,
  parseQuery,
  quoteValue,
  requestsMatching,
  searchRequests,
  valueChoices,
} from './request-query';
import type { Project, Task } from './env';

const PROJECTS: Record<string, Project> = {
  p1: makeProject({ id: 'p1', name: 'Greenhouse' }),
  p2: makeProject({ id: 'p2', name: 'Orchid & Oak' }),
};

const TASKS: Task[] = [
  makeTask({ id: 'aaa11111', title: 'Search box in the title bar', project_id: 'p1', lifecycle: 'WORKING', updated_at: 300 }),
  makeTask({ id: 'bbb22222', title: 'Highlight the query', project_id: 'p1', lifecycle: 'MERGED', updated_at: 500, unread: 1 }),
  makeTask({ id: 'ccc33333', title: 'Search the codebase', project_id: 'p2', lifecycle: 'ABANDONED', updated_at: 400, base_branch: 'trunk' }),
];

const found = (query: string): string[] =>
  searchRequests(query, { tasks: TASKS, projects: PROJECTS }).map((t) => t.title);

describe('parseQuery', () => {
  it('reads a qualifier, its value and the offsets each part starts at', () => {
    const [term] = parseQuery('  status:working');
    expect(term).toMatchObject({ start: 2, end: 16, field: 'status', value: 'working', negated: false });
    // Where the value starts, so the paint layer can colour `status:` and
    // `working` differently.
    expect(term.valueStart).toBe(9);
  });

  it('keeps a quoted value in one term, escapes and all', () => {
    const [term] = parseQuery('project:"Orchid & Oak"');
    expect(term.value).toBe('Orchid & Oak');
    expect(term.end).toBe(22);
    expect(parseQuery('project:"a \\" b"')[0].value).toBe('a " b');
  });

  // The state every quoted value passes through as it is typed. A grammar would
  // raise a syntax error here; the box has to paint something either way.
  it('reads an unterminated quote as a value that runs to the end', () => {
    const [term] = parseQuery('project:"Green');
    expect(term).toMatchObject({ field: 'project', value: 'Green', end: 14 });
  });

  it('marks a qualifier nobody filters on, and a value outside a closed set', () => {
    expect(parseQuery('ratio:2')[0].problem).toBe('field');
    expect(parseQuery('is:runing')[0].problem).toBe('value');
    expect(parseQuery('is:unread')[0].problem).toBe(null);
    // Nothing is wrong with a colon that was never a qualifier.
    expect(parseQuery('10:30')[0]).toMatchObject({ field: null, problem: null });
  });

  it('takes a leading - as negation, but a lone one as a word', () => {
    expect(parseQuery('-is:done')[0]).toMatchObject({ negated: true, field: 'is', value: 'done' });
    expect(parseQuery('-')[0]).toMatchObject({ negated: false, field: null, value: '-' });
  });
});

describe('searchRequests', () => {
  it('orders by recent activity whatever the query says', () => {
    expect(found('')).toEqual(['Highlight the query', 'Search the codebase', 'Search box in the title bar']);
  });

  it('filters by project name, case and spaces included', () => {
    expect(found('project:"Orchid & Oak"')).toEqual(['Search the codebase']);
    expect(found('project:greenhouse')).toEqual(['Highlight the query', 'Search box in the title bar']);
  });

  it('ANDs its terms, and matches a plain word against the title', () => {
    expect(found('project:"Greenhouse" search')).toEqual(['Search box in the title bar']);
  });

  it('filters by status, by flag and by base branch', () => {
    expect(found('status:merged')).toEqual(['Highlight the query']);
    expect(found('is:unread')).toEqual(['Highlight the query']);
    expect(found('is:abandoned')).toEqual(['Search the codebase']);
    expect(found('base:trunk')).toEqual(['Search the codebase']);
  });

  // The one lifecycle whose name has a separator in it, which a human types as
  // a hyphen as readily as the underscore the column holds.
  it('takes AWAITING_REVIEW with either separator', () => {
    const tasks = [makeTask({ id: 'eee55555', title: 'Ready', project_id: 'p1', lifecycle: 'AWAITING_REVIEW' })];
    const titles = (query: string): string[] =>
      searchRequests(query, { tasks, projects: PROJECTS }).map((t) => t.title);
    expect(titles('status:awaiting-review')).toEqual(['Ready']);
    expect(titles('status:awaiting_review')).toEqual(['Ready']);
  });

  it('excludes what a negated term matches', () => {
    expect(found('-project:"Greenhouse"')).toEqual(['Search the codebase']);
  });

  it('matches a request id by its prefix, which is how one is cited', () => {
    expect(found('ccc333')).toEqual(['Search the codebase']);
  });

  it('searches a qualifier nobody filters on as text, rather than matching nothing', () => {
    expect(found('ratio:2')).toEqual([]);
    expect(found('title:bar')).toEqual([]); // no title holds the string "title:bar"
  });

  // Typing `is:` should not blank the list between the colon and the first
  // letter of the value.
  it('ignores a term whose value has not been typed yet', () => {
    expect(found('project:"Greenhouse" is:')).toEqual(['Highlight the query', 'Search box in the title bar']);
  });

  it('leaves out a draft nobody has typed in', () => {
    const draft = makeTask({ id: 'ddd', title: '', request_text: '', project_id: 'p1', lifecycle: 'DRAFT' });
    const tasks = [...TASKS, draft];
    expect(searchRequests('', { tasks, projects: PROJECTS })).toHaveLength(3);
    const started = makeTask({ ...draft, title: 'Half a thought' });
    expect(searchRequests('', { tasks: [...TASKS, started], projects: PROJECTS })).toHaveLength(4);
  });
});

describe('the query the box opens with', () => {
  it('names the project, quoted whether or not it has to be', () => {
    expect(defaultQuery(PROJECTS.p2)).toBe('project:"Orchid & Oak" ');
    expect(defaultQuery(PROJECTS.p1)).toBe('project:"Greenhouse" ');
    expect(defaultQuery(null)).toBe('');
  });

  it('escapes a quote in the name, so the value it writes parses back to it', () => {
    const name = 'the "good" one';
    expect(parseQuery(`project:${quoteValue(name)}`)[0].value).toBe(name);
  });
});

describe('the values a qualifier can be given', () => {
  const choices = (query: string, caret: number): string[] => {
    const term = completingTerm(parseQuery(query), caret);
    return term ? valueChoices(term, { tasks: TASKS, projects: PROJECTS }).map((c) => c.value) : [];
  };

  it('offers them only where the caret is in a value', () => {
    // On the qualifier itself, on a plain word, and on one nobody filters on.
    expect(choices('project:x', 3)).toEqual([]);
    expect(choices('search box', 4)).toEqual([]);
    expect(choices('ratio:2', 7)).toEqual([]);
    expect(choices('project:', 8)).not.toEqual([]);
  });

  it('offers the projects, with how many requests each holds', () => {
    const term = completingTerm(parseQuery('project:'), 8)!;
    expect(valueChoices(term, { tasks: TASKS, projects: PROJECTS })).toEqual([
      { value: 'Greenhouse', count: 2 },
      { value: 'Orchid & Oak', count: 1 },
    ]);
  });

  it('reads statuses and branches off the requests rather than from a list', () => {
    expect(choices('status:', 7).sort()).toEqual(['abandoned', 'merged', 'working']);
    expect(choices('base:', 5)).toEqual(['main', 'trunk']);
  });

  it('narrows to what has been typed, with the values it starts first', () => {
    expect(choices('is:a', 4)).toEqual(['abandoned', 'draft', 'unread', 'paused']);
  });

  // The count beside a value answers "how many would picking this leave me",
  // which is not the same as how many requests have it.
  it('counts against what the rest of the query already finds', () => {
    const query = 'project:"Greenhouse" is:';
    const terms = parseQuery(query);
    const term = completingTerm(terms, query.length)!;
    const rest = requestsMatching(
      terms.filter((t) => t !== term),
      { tasks: TASKS, projects: PROJECTS },
    );
    const counts = Object.fromEntries(
      valueChoices(term, { tasks: rest, projects: PROJECTS }).map((c) => [c.value, c.count]),
    );
    expect(counts).toMatchObject({ done: 1, unread: 1, open: 1, abandoned: 0 });
  });

  it('writes the picked value into the query, quoting it only where it has to', () => {
    const complete = (query: string, caret: number, value: string) =>
      completeTerm(query, completingTerm(parseQuery(query), caret)!, value);
    expect(complete('project:', 8, 'Orchid & Oak')).toEqual({
      query: 'project:"Orchid & Oak" ',
      caret: 23,
    });
    expect(complete('status:mer', 10, 'merged')).toEqual({ query: 'status:merged ', caret: 14 });
    // The rest of the query is left alone, and no second space appears before it.
    expect(complete('project:gre is:unread', 11, 'Greenhouse')).toEqual({
      query: 'project:Greenhouse is:unread',
      caret: 19,
    });
  });
});
