import { describe, expect, it } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import React from 'react';
import { ActItem, appendActivityItem, mergeImageReads } from './ActivityPane';
import type { ActivityItem } from './env';

// A **visual image read** arrives as two steps — the `Read` naming the file, then
// the result carrying the picture the model was shown (orchestrator activity.js
// keeps its bytes in the request's workspace and stamps `image` on that result).
// The feed folds the two into one row, so the picture hangs off the *path*, which
// is the row a human recognises; the result step, which for a visual read says
// nothing else, goes.
const SHOT = 'attachment://act/a1b2c3d4/aa11bb22.png';
const read = (file: string, ts = 1): ActivityItem => ({ kind: 'tool', tool: 'Read', text: file, ts });
const picture = (file: string, image = SHOT): ActivityItem => ({ kind: 'result', text: file, image });

describe('a visual image read in the activity feed', () => {
  it('folds the picture onto the path it is of', () => {
    const items = mergeImageReads([
      { kind: 'tool', tool: 'Bash', text: 'bash scripts/screenshot.sh' },
      { kind: 'result', text: 'wrote .agent/attachments/screenshot.png' },
      read('/workspace/repo/.agent/attachments/screenshot.png'),
      picture('/workspace/repo/.agent/attachments/screenshot.png'),
    ]);

    expect(items).toHaveLength(3); // the read's result row folded away
    expect(items[2]).toMatchObject({ tool: 'Read', image: SHOT, ts: 1 });
  });

  it('appends a live picture onto the read already in the feed', () => {
    const before = [read('/tmp/frame.png')];
    const after = appendActivityItem(before, picture('/tmp/frame.png'));

    expect(after).toHaveLength(1);
    expect(after[0].image).toBe(SHOT);
    expect(before[0].image).toBeUndefined(); // the feed's own array is never mutated
  });

  it('keeps parallel reads apart, and gives a re-read its own row', () => {
    const items = mergeImageReads([
      read('/tmp/a.png'),
      read('/tmp/b.png'),
      picture('/tmp/b.png', 'attachment://act/a1b2c3d4/b.png'),
      picture('/tmp/a.png', 'attachment://act/a1b2c3d4/a.png'),
      // the same file looked at again after a change: its own picture, its own row
      read('/tmp/a.png'),
      picture('/tmp/a.png', 'attachment://act/a1b2c3d4/a2.png'),
    ]);

    expect(items.map((i) => [i.text, i.image])).toEqual([
      ['/tmp/a.png', 'attachment://act/a1b2c3d4/a.png'],
      ['/tmp/b.png', 'attachment://act/a1b2c3d4/b.png'],
      ['/tmp/a.png', 'attachment://act/a1b2c3d4/a2.png'],
    ]);
  });

  it('leaves a picture on its own row when the read it belongs to is not there', () => {
    // The feed is a tail (MAX_ACTIVITY_ITEMS), and an MCP tool answering with a
    // screenshot has no `Read` step at all — either way the picture is still
    // shown, just on the step that carried it.
    const items = mergeImageReads([{ kind: 'result', text: 'captured the window', image: SHOT }]);

    expect(items).toHaveLength(1);
    expect(items[0].image).toBe(SHOT);
  });

  it('shows the picture on hover of the path, and only then', () => {
    const { container, getByText } = render(<ActItem it={{ ...read('/tmp/frame.png'), image: SHOT }} />);

    // Nothing is fetched until the pointer arrives: no <img> exists yet.
    expect(container.querySelector('.act-image-badge')).not.toBeNull();
    expect(document.querySelector('.hover-tip img')).toBeNull();

    fireEvent.mouseEnter(getByText('/tmp/frame.png'));
    expect(document.querySelector<HTMLImageElement>('.hover-tip-image img')?.src).toBe(SHOT);

    fireEvent.mouseLeave(getByText('/tmp/frame.png'));
    expect(document.querySelector('.hover-tip')).toBeNull();
  });

  it('leaves an ordinary step alone', () => {
    const { container } = render(<ActItem it={{ kind: 'tool', tool: 'Read', text: 'src/index.ts' }} />);

    expect(container.querySelector('.act-image-badge')).toBeNull();
    fireEvent.mouseEnter(container.querySelector('.act-text')!);
    expect(document.querySelector('.hover-tip')).toBeNull();
  });
});
