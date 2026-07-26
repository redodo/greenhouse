import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { Markdown } from './markdown';

// Enlarging one of a message's images turns the whole set into a gallery: ←/→
// step through the images in document order, without wrapping at either end.
const THREE = ['a', 'b', 'c']
  .map((n) => `![${n}](attachment://img/${n}.png)`)
  .join('\n\n');

const enlarged = () => document.querySelector('.img-modal') as HTMLImageElement | null;
const arrow = (dir: 'Left' | 'Right') => fireEvent.keyDown(window, { key: `Arrow${dir}` });

describe('enlarged image navigation', () => {
  it('steps forward and back through a message’s images', () => {
    const { container } = render(<Markdown source={THREE} />);
    const thumbs = container.querySelectorAll('.md img');
    expect(thumbs).toHaveLength(3);

    fireEvent.click(thumbs[0]);
    expect(enlarged()?.src).toContain('a.png');

    arrow('Right');
    expect(enlarged()?.src).toContain('b.png');
    arrow('Right');
    expect(enlarged()?.src).toContain('c.png');
    arrow('Left');
    expect(enlarged()?.src).toContain('b.png');
  });

  it('does nothing past either end — no wrap-around', () => {
    const { container } = render(<Markdown source={THREE} />);
    const thumbs = container.querySelectorAll('.md img');

    fireEvent.click(thumbs[0]);
    arrow('Left');
    expect(enlarged()?.src).toContain('a.png');

    arrow('Right');
    arrow('Right');
    arrow('Right');
    expect(enlarged()?.src).toContain('c.png');
  });

  it('shows the position counter only when there is more than one image', () => {
    const { container, unmount } = render(<Markdown source={THREE} />);
    fireEvent.click(container.querySelectorAll('.md img')[1]);
    expect(screen.getByText('2 / 3')).toBeInTheDocument();
    unmount();

    const single = render(<Markdown source="![only](attachment://img/only.png)" />);
    fireEvent.click(single.container.querySelectorAll('.md img')[0]);
    expect(enlarged()).not.toBeNull();
    expect(document.querySelector('.img-modal-count')).toBeNull();
  });
});
