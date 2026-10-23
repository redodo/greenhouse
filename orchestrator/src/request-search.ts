// The matching behind the title bar's search box (app TitleBarSearch.tsx): which
// requests a typed query finds, judged by their titles and by the text of their
// conversations, and in what order. Orchestrator#searchRequests reads the rows
// and calls rankRequests; this module is the pure half, so its rules can be
// tested without a database.
//
// A query is a list of words, and a request matches when every word is found
// somewhere in its title or its messages. "Found" is fuzzy in the sense of
// tolerating a typo: a word appears as a substring (so `rebas` finds "rebase"),
// or, for a word of four letters or more, some word of the text is one edit
// away from it (one letter inserted, deleted, replaced, or two neighbours
// swapped), so `serach` finds "search". A subsequence match of the kind an
// editor's file picker uses is not offered, because nearly any short query is a
// subsequence of a message several thousand characters long, and every request
// would match.
//
// Order: a request whose title alone matches every word comes before one that
// needs its messages, an exact match comes before a typo, and within each of
// those groups the most recently active request comes first.

import { stripAttachments } from './request-index.ts';

/** A request's messages, prepared once for matching (prepareMessages). */
export type PreparedText = {
  /** The bodies with attachment links collapsed, joined, as written. */
  display: string;
  /** The same lowercased, which is what words are looked for in. */
  text: string;
  /** Its distinct words, which the typo check compares against. */
  words: Set<string>;
};

/** One request as the search reads it. */
export type SearchSubject = {
  id: string;
  title: string;
  updated_at: number;
  messages: PreparedText;
};

/** One request the search found. `snippet` is set when the title does not
    match the whole query, and quotes the message text that does, so the row
    can say why a request with an unrelated title is in the list. */
export type SearchResult = {
  id: string;
  snippet?: string;
  /** Where the query's words are in the title, as [start, end) offsets,
      sorted and not overlapping, for the row to highlight. */
  titleMarks: Mark[];
  /** The same for `snippet`. */
  snippetMarks?: Mark[];
};

export type Mark = [start: number, end: number];

/** Where a word was found, best first. A request is ranked by its worst word. */
const TITLE = 0;
const TITLE_TYPO = 1;
const MESSAGE = 2;
const MESSAGE_TYPO = 3;
const MISSING = 4;

/** Shortest word that is allowed one edit. Below this nearly every short word
    is one edit from some other word ("in" and "on", "fix" and "six"). */
const TYPO_MIN = 4;

/** Characters of message text shown before the match, and in all. */
const SNIPPET_BEFORE = 30;
const SNIPPET_LENGTH = 120;

const WORD_RE = /[\p{L}\p{N}_]+/gu;

export function queryWords(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

// Whether `a` and `b` are at most one edit apart, counting a swap of two
// adjacent characters as one edit (optimal string alignment distance <= 1).
export function withinOneEdit(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (a.length === b.length) {
    if (a.slice(i + 1) === b.slice(i + 1)) return true; // one replaced
    return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2); // two swapped
  }
  const [shorter, longer] = a.length < b.length ? [a, b] : [b, a];
  return shorter.slice(i) === longer.slice(i + 1); // one inserted
}

/** Prepare texts for matching. Attachment links and inline `data:` URIs are
    collapsed first, since base64 would otherwise match nearly any short word.
    Building the word set is most of the cost of a search, which is why
    Orchestrator#searchRequests keeps the result per request. */
export function prepareMessages(bodies: string[]): PreparedText {
  const display = bodies.map((b) => stripAttachments(b)).filter(Boolean).join('\n\n');
  const text = display.toLowerCase();
  return { display, text, words: wordsOf(text) };
}

function wordsOf(text: string): Set<string> {
  return new Set(text.match(WORD_RE) ?? []);
}

// The index of the first word of `text` within one edit of `word`, or -1.
// Words shorter than TYPO_MIN never match this way.
function typoAt(word: string, text: string, words: Set<string>): number {
  if (word.length < TYPO_MIN) return -1;
  let near: string | null = null;
  for (const w of words) {
    if (withinOneEdit(word, w)) {
      near = w;
      break;
    }
  }
  if (near === null) return -1;
  for (const m of text.matchAll(WORD_RE)) if (m[0] === near) return m.index;
  return -1;
}

// Where in a request one word is found, and for a message match the offset in
// the messages' text. The id counts as the title, because an id is how a
// request is named in a commit message or by an agent.
function locate(word: string, subject: SearchSubject, title: string, titleWords: Set<string>): { at: number; offset?: number } {
  if (title.includes(word) || subject.id.startsWith(word)) return { at: TITLE };
  if (typoAt(word, title, titleWords) >= 0) return { at: TITLE_TYPO };
  const { text, words } = subject.messages;
  const exact = text.indexOf(word);
  if (exact >= 0) return { at: MESSAGE, offset: exact };
  const typo = typoAt(word, text, words);
  if (typo >= 0) return { at: MESSAGE_TYPO, offset: typo };
  return { at: MISSING };
}

/** Where `words` occur in `text`: every exact occurrence, and for a word of
    TYPO_MIN letters or more every word of the text within one edit of it,
    which is what the search counted as found. Overlapping ranges are merged. */
export function marksIn(text: string, words: string[]): Mark[] {
  const lower = text.toLowerCase();
  const marks: Mark[] = [];
  for (const word of words) {
    for (let at = lower.indexOf(word); at >= 0; at = lower.indexOf(word, at + word.length)) {
      marks.push([at, at + word.length]);
    }
    if (word.length < TYPO_MIN) continue;
    for (const m of lower.matchAll(WORD_RE)) {
      if (!m[0].includes(word) && withinOneEdit(word, m[0])) marks.push([m.index, m.index + m[0].length]);
    }
  }
  marks.sort((a, b) => a[0] - b[0]);
  const merged: Mark[] = [];
  for (const m of marks) {
    const last = merged[merged.length - 1];
    if (last && m[0] <= last[1]) last[1] = Math.max(last[1], m[1]);
    else merged.push([m[0], m[1]]);
  }
  return merged;
}

// The message text around `offset`, on one line, starting at a word rather
// than partway into one.
function snippetAt(display: string, offset: number): string {
  let from = Math.max(0, offset - SNIPPET_BEFORE);
  const space = from > 0 ? display.slice(from, offset).search(/\s\S/) : -1;
  if (space >= 0) from += space + 1;
  const flat = display.slice(from, from + SNIPPET_LENGTH).replace(/\s+/g, ' ').trim();
  return (from > 0 ? '…' : '') + flat + (from + SNIPPET_LENGTH < display.length ? '…' : '');
}

/** The requests `query` finds, best first. An empty query finds nothing; the
    box lists recent requests itself in that case. */
export function rankRequests(query: string, subjects: SearchSubject[]): SearchResult[] {
  const words = queryWords(query);
  if (!words.length) return [];
  const found: { result: SearchResult; rank: number; updated: number }[] = [];
  for (const subject of subjects) {
    const title = subject.title.toLowerCase();
    const titleWords = wordsOf(title);
    let rank = TITLE;
    let quote: number | undefined;
    for (const word of words) {
      const hit = locate(word, subject, title, titleWords);
      rank = Math.max(rank, hit.at);
      if (rank === MISSING) break;
      quote ??= hit.offset;
    }
    if (rank === MISSING) continue;
    const result: SearchResult = { id: subject.id, titleMarks: marksIn(subject.title, words) };
    if (quote !== undefined) {
      result.snippet = snippetAt(subject.messages.display, quote);
      result.snippetMarks = marksIn(result.snippet, words);
    }
    found.push({ result, rank, updated: subject.updated_at });
  }
  found.sort((a, b) => a.rank - b.rank || b.updated - a.updated);
  return found.map((f) => f.result);
}
