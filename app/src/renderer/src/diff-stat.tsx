import React from 'react';

// GitHub-style quick diffstat at the right of a review's tab strip: +added
// -removed plus a five-block bar shaded green and red in proportion, so the
// size of the change is visible without opening Files changed. One component
// for a request's header (RequestDetail.tsx) and a pull request's
// (PrDetail.tsx), so the same number reads the same on both pages.
const DIFFSTAT_BLOCKS = 5;

export function DiffStat({ additions, deletions }: { additions: number; deletions: number }): React.ReactElement {
  const total = additions + deletions;
  // At least one block each for add/del if that side has any changes at all,
  // so a lopsided diff (e.g. +297 -11) still shows a sliver of red.
  let addBlocks = total === 0 ? 0 : Math.round((additions / total) * DIFFSTAT_BLOCKS);
  let delBlocks = total === 0 ? 0 : DIFFSTAT_BLOCKS - addBlocks;
  if (additions > 0 && addBlocks === 0) {
    addBlocks = 1;
    delBlocks = Math.max(0, delBlocks - 1);
  }
  if (deletions > 0 && delBlocks === 0) {
    delBlocks = 1;
    addBlocks = Math.max(0, addBlocks - 1);
  }
  return (
    <div
      className="req-tabs-diffstat"
      title={`${additions} addition${additions === 1 ? '' : 's'}, ${deletions} deletion${deletions === 1 ? '' : 's'}`}
    >
      <span className="adds">+{additions}</span>
      <span className="dels">−{deletions}</span>
      <span className="rtd-blocks">
        {Array.from({ length: DIFFSTAT_BLOCKS }, (_, i) => (
          <span key={i} className={`rtd-block ${i < addBlocks ? 'add' : i < addBlocks + delBlocks ? 'del' : ''}`} />
        ))}
      </span>
    </div>
  );
}
