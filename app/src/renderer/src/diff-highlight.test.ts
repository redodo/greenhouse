import { describe, expect, it } from 'vitest';
import type { DiffFile, DiffLine } from './env';
import { buildFileHighlight, highlightDiffLines } from './diff-highlight';

// A Python file whose function body sits inside a docstring's shadow: the
// docstring opens at line 2 and closes at line 6, so a hunk starting at line 4
// begins mid-docstring and can't know it.
const PY = [
  'def parse(f, schema):', // 1
  '    """Parse rows.', // 2
  '', // 3
  '    Args:', // 4
  '        f: The CSV content as a text stream.', // 5
  '    """', // 6
  '    reader = csv.DictReader(f)', // 7
  '    return [schema(**row) for row in reader]', // 8
];

const ctxLine = (no: number): DiffLine => ({ type: 'context', oldNo: no, newNo: no, text: PY[no - 1] });

// One hunk covering lines 4-8, changing nothing (all context) except a deletion
// on the old side, so both sides of the file get exercised.
function file(): DiffFile {
  return {
    path: 'csv.py',
    oldPath: null,
    status: 'modified',
    hunks: [
      {
        oldStart: 4,
        oldCount: 5,
        newStart: 4,
        newCount: 5,
        header: '',
        lines: [
          ctxLine(4),
          ctxLine(5),
          ctxLine(6),
          ctxLine(7),
          { type: 'del', oldNo: 8, newNo: null, text: '    return list(reader)' },
          { type: 'add', oldNo: null, newNo: 8, text: PY[7] },
        ],
      },
    ],
  };
}

describe('highlightDiffLines', () => {
  it('reads a hunk that opens inside a docstring as a docstring, not as code', () => {
    const f = file();
    const ctx = buildFileHighlight(f, PY, 'python');
    const out = highlightDiffLines(f.hunks[0].lines, 'python', ctx);
    // Lines 4-6 are docstring prose and its closing delimiter…
    expect(out[0]).toContain('hljs-string');
    expect(out[2]).toContain('hljs-string');
    // …and everything after it is code again: `return` is a keyword, not string.
    expect(out[3]).not.toContain('hljs-string');
    expect(out[5]).toContain('hljs-keyword');
  });

  it('is what hunk-local highlighting gets backwards', () => {
    const f = file();
    const out = highlightDiffLines(f.hunks[0].lines, 'python', null);
    // The bug this exists to fix: no file context, so the closing `"""` reads as
    // an opening one and the body below it comes out as one long string.
    expect(out[5]).toContain('hljs-string');
    expect(out[5]).not.toContain('hljs-keyword');
  });

  it('highlights a deleted line with the base side of the file', () => {
    const f = file();
    const ctx = buildFileHighlight(f, PY, 'python');
    expect(ctx.oldText).toEqual([...PY.slice(0, 7), '    return list(reader)']);
    const out = highlightDiffLines(f.hunks[0].lines, 'python', ctx);
    expect(out[4]).toContain('hljs-keyword'); // `return` on the deleted line
    expect(out[4]).toContain('(reader)');
  });

  it('falls back to the hunk pass when the file content has moved on', () => {
    const f = file();
    const stale = buildFileHighlight(f, ['something', 'else', 'entirely'], 'python');
    // Line texts don't match the diff's, so nothing is picked from the file:
    // the same output as with no context at all, rather than another line's.
    expect(highlightDiffLines(f.hunks[0].lines, 'python', stale)).toEqual(
      highlightDiffLines(f.hunks[0].lines, 'python', null),
    );
  });

  it('reconstructs the base side across a gap between two hunks', () => {
    const f: DiffFile = {
      path: 'csv.py',
      oldPath: null,
      status: 'modified',
      hunks: [
        {
          oldStart: 1,
          oldCount: 1,
          newStart: 1,
          newCount: 1,
          header: '',
          lines: [
            { type: 'del', oldNo: 1, newNo: null, text: 'def parse(f):' },
            { type: 'add', oldNo: null, newNo: 1, text: PY[0] },
          ],
        },
        {
          oldStart: 7,
          oldCount: 1,
          newStart: 7,
          newCount: 1,
          header: '',
          lines: [
            { type: 'del', oldNo: 7, newNo: null, text: '    reader = reader(f)' },
            { type: 'add', oldNo: null, newNo: 7, text: PY[6] },
          ],
        },
      ],
    };
    // Old side: each replaced line back in place, the untouched run between the
    // two hunks copied across, and the old line numbers still indexing it.
    expect(buildFileHighlight(f, PY, 'python').oldText).toEqual([
      'def parse(f):',
      ...PY.slice(1, 6),
      '    reader = reader(f)',
      PY[7],
    ]);
  });
});
