import { useEffect, useMemo, useState } from 'react';
import type { LineMap } from './env';
import type { ReviewSource } from './sheets';

// Where the lines of the diff on screen sit in the *tree* the review's code
// gestures resolve against: the checkout the language server indexed and
// readSourceFile reads out of, which is the review's head.
//
// The two are the same numbering in the ALL view, whose head side is that very
// commit, and that is the assumption every gesture used to make: a hover, a
// click and a selection all read a RIGHT-side line number straight off the row
// and handed it over as a tree line. A commit-by-commit view breaks it. Its
// line numbers are lines of the commit being read, so once a later commit on
// the branch has added or removed anything above them, the tree has the
// reviewer's line somewhere else, and a peek asked for the untranslated line
// answered about whatever identifier had drifted onto it, which reads as the
// sheet showing a symbol nobody clicked.
//
// So a commit view asks the orchestrator once per file for that file's map
// (`headLineMap` → orchestrator/src/git.ts's `lineMap`) and every gesture
// translates through it. A line the head no longer has translates to null,
// which is the same answer a LEFT-side line gives and makes it inert: no hover
// highlight, and nothing to click.

export type TreeLines = {
  // The file's name in that tree, which a rename between the two commits moves.
  path: string;
  // A rendered line's number in that tree, or null where the tree has no such
  // line, because it was rewritten after the commit on screen or never had one.
  at: (line: number | null | undefined) => number | null;
};

function identity(file: string): TreeLines {
  return { path: file, at: (line) => line ?? null };
}

// The lookup half of a `LineMap`, mirroring git.ts's `segmentAt`: the answer for
// a whole file comes over in one reply, so translating a line costs no IPC.
// Null for a file the tree doesn't have at all, which makes every line of it
// inert rather than looked up under a name nothing knows.
export function treeLinesOf(map: LineMap): TreeLines | null {
  const { path, segments } = map;
  if (path == null) return null;
  return {
    path,
    at: (line) => {
      if (line == null) return null;
      const seg = segments.find((s) => line >= s.from && (s.to == null || line <= s.to));
      return seg ? line + seg.delta : null;
    },
  };
}

// `file`'s map for the diff `diffRef` is being rendered from, fetched once per
// (file, commit) and null until it arrives. `head` is the review's head commit:
// a commit view *of* it is already numbered as the tree is, so it answers
// without a round trip, and when the agent lands another commit, head moving is
// what asks again.
export function useTreeLines(
  source: ReviewSource,
  file: string,
  diffRef: string,
  head: string | null,
  enabled: boolean,
): TreeLines | null {
  const sameNumbering = diffRef === 'ALL' || (!!head && diffRef === head);
  const [map, setMap] = useState<LineMap | null>(null);
  useEffect(() => {
    setMap(null);
    if (!enabled || sameNumbering) return;
    let live = true;
    window.api
      .headLineMap(source, file, diffRef)
      .then((m) => live && setMap(m))
      // A map that can't be read leaves the gestures inert. Falling back to the
      // untranslated line would put the old defect back, and answering about a
      // symbol nobody clicked is worse than answering nothing.
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [enabled, sameNumbering, source, file, diffRef, head]);
  return useMemo(
    () => (sameNumbering ? identity(file) : map ? treeLinesOf(map) : null),
    [sameNumbering, file, map],
  );
}
