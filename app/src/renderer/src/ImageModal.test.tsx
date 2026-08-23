import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { Markdown } from './markdown';
import ImageModal from './ImageModal';

// Enlarging one of a message's images turns the whole set into a gallery: ←/→
// step through the images in document order, without wrapping at either end.
const THREE = ['a', 'b', 'c']
  .map((n) => `![${n}](attachment://img/${n}.png)`)
  .join('\n\n');

const enlarged = () => document.querySelector('.img-modal') as HTMLImageElement | null;
const backdrop = () => document.querySelector('.img-modal-backdrop') as HTMLElement;
// Keys go to whatever holds the focus, which is how the real thing works:
// opening the lightbox moves focus onto its backdrop, so the press starts there
// and bubbles — it never begins its life at the window.
const press = (key: string) => fireEvent.keyDown(document.activeElement ?? document.body, { key });
const arrow = (dir: 'Left' | 'Right') => press(`Arrow${dir}`);

// The enlarged image's fitted box, as jsdom won't lay one out: the pan clamp
// reads it off offsetWidth/Height and zoom-about-cursor off the on-screen rect.
const W = 400;
const H = 300;
const CENTER = { clientX: W / 2, clientY: H / 2 };

function layOut(img: HTMLImageElement): HTMLImageElement {
  Object.defineProperty(img, 'offsetWidth', { value: W });
  Object.defineProperty(img, 'offsetHeight', { value: H });
  img.getBoundingClientRect = () => ({ left: 0, top: 0, width: W, height: H }) as DOMRect;
  return img;
}

// Mounted without a sourceRect, so there's no open FLIP to wait out (jsdom has no
// Web Animations API either) and wheel-zoom is live immediately.
function openBare(): { img: HTMLImageElement; onClose: ReturnType<typeof vi.fn> } {
  const onClose = vi.fn();
  render(<ImageModal src="attachment://img/a.png" onClose={onClose} />);
  return { img: layOut(enlarged() as HTMLImageElement), onClose };
}

// deltaY < 0 zooms in; at the image's center the transform picks up no offset, so
// the pan starts from translate(0, 0).
function zoomIn(img: HTMLImageElement, deltaY = -600): void {
  fireEvent.wheel(img, { deltaY, ...CENTER });
}

function transform(img: HTMLImageElement): { tx: number; ty: number; scale: number } {
  // The second offset is optional: a real engine re-serializes an inline
  // translate() with a zero y as the one-argument form (jsdom keeps both).
  const m = /translate\((-?[\d.]+)px(?:, (-?[\d.]+)px)?\) scale\(([\d.]+)\)/.exec(
    img.style.transform,
  );
  if (!m) throw new Error(`not zoomed: ${img.style.transform || '(none)'}`);
  return { tx: Number(m[1]), ty: Number(m[2] ?? 0), scale: Number(m[3]) };
}

// One press-move-release, by default released away from the image (over the
// backdrop) — the case whose synthesized click must not read as "clicked
// outside".
function drag(img: HTMLImageElement, dx: number, dy: number): void {
  fireEvent.mouseDown(img, { button: 0, ...CENTER });
  fireEvent.mouseMove(window, { clientX: CENTER.clientX + dx, clientY: CENTER.clientY + dy });
  fireEvent.mouseUp(window);
}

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

  it('steps with the counter’s arrow buttons too, for the mouse', () => {
    const { container } = render(<Markdown source={THREE} />);
    fireEvent.click(container.querySelectorAll('.md img')[0]);

    const [prev, next] = Array.from(document.querySelectorAll('.img-modal-step'));
    expect(prev).toBeDisabled(); // at the first image
    expect(next).toBeEnabled();

    fireEvent.click(next);
    expect(enlarged()?.src).toContain('b.png');
    expect(prev).toBeEnabled();

    fireEvent.click(next);
    expect(enlarged()?.src).toContain('c.png');
    expect(next).toBeDisabled(); // at the last, and it never wraps

    fireEvent.click(prev);
    expect(enlarged()?.src).toContain('b.png');
  });

  it('does not close the lightbox when a nav button is clicked', () => {
    const { container } = render(<Markdown source={THREE} />);
    fireEvent.click(container.querySelectorAll('.md img')[0]);

    fireEvent.click(document.querySelectorAll('.img-modal-step')[1]);
    expect(backdrop().className).not.toContain('closing');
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
    expect(document.querySelector('.img-modal-step')).toBeNull(); // nor the arrows
  });
});

// Enlarging an image gives it the focus, and that is what makes the keyboard
// the lightbox's: the press starts on its backdrop and is stopped there, so the
// surface it was opened from — a new request's Cancel, a sheet stack, a modal,
// all of which listen on the window — never sees it.
describe('closing an enlarged image with Escape', () => {
  let detach = (): void => {};
  afterEach(() => detach());

  // An overlay behind the lightbox, listening for Escape on the window the way
  // the request window, the sheet stack and the app's modals all do.
  const withBehind = (): ReturnType<typeof vi.fn> => {
    const behind = vi.fn();
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') behind();
    };
    window.addEventListener('keydown', onKey);
    detach = () => window.removeEventListener('keydown', onKey);
    openBare();
    return behind;
  };

  it('takes the focus when it opens, and gives it back when it closes', () => {
    const opener = document.createElement('button');
    document.body.append(opener);
    opener.focus();

    const { unmount } = render(<ImageModal src="attachment://img/a.png" onClose={() => {}} />);
    expect(document.activeElement).toBe(backdrop());

    unmount();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it('closes the lightbox without reaching the overlay behind it', () => {
    const behind = withBehind();

    press('Escape');
    expect(backdrop().className).toContain('closing');
    expect(behind).not.toHaveBeenCalled();
  });

  it('lets the next press through, so Escape still walks out one layer at a time', () => {
    const behind = withBehind();

    press('Escape');
    press('Escape');
    expect(behind).toHaveBeenCalledTimes(1);
  });

  it('keeps the focus when something inside it blurs, so the next press still lands', () => {
    const behind = withBehind();
    // A blur with nowhere to go — what dismissing an inner control does — would
    // otherwise drop focus on <body>, out of the overlay's reach.
    backdrop().dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }));
    (document.activeElement as HTMLElement)?.blur();

    return Promise.resolve().then(() => {
      expect(document.activeElement).toBe(backdrop());
      press('Escape');
      expect(behind).not.toHaveBeenCalled();
    });
  });
});

// Once wheel-zoomed past the fitted size, dragging the enlarged image pans it —
// otherwise only the middle of a zoom would ever be reachable.
describe('panning a zoomed image', () => {
  it('follows the mouse, and only once zoomed in', () => {
    const { img } = openBare();
    drag(img, 60, -20);
    expect(img.style.transform).toBe(''); // nothing to pan at the fitted size
    expect(img.style.cursor).toBe('');

    zoomIn(img);
    const { scale } = transform(img);
    expect(scale).toBeGreaterThan(1);
    expect(img.style.cursor).toBe('grab');

    drag(img, 60, -20);
    expect(transform(img)).toEqual({ tx: 60, ty: -20, scale });
    expect(img.style.cursor).toBe('grab'); // released — open hand again
  });

  it('stops at the image’s edge instead of flinging it off the backdrop', () => {
    const { img } = openBare();
    zoomIn(img);
    const { scale } = transform(img);

    drag(img, 5000, -5000);
    const panned = transform(img);
    // At the limit the image's own edge meets the fitted box's, which is half the
    // overflow in each direction.
    expect(panned.tx).toBeCloseTo(((scale - 1) * W) / 2, 6);
    expect(panned.ty).toBeCloseTo((-(scale - 1) * H) / 2, 6);
  });

  it('does not let the drag’s release close the lightbox', () => {
    const { img, onClose } = openBare();
    zoomIn(img);
    drag(img, 80, 0);

    // The pan ended off the image, so the click the browser synthesizes lands on
    // the backdrop — that release is the end of the drag, not a click outside.
    fireEvent.click(backdrop());
    expect(backdrop().className).not.toContain('closing');
    expect(onClose).not.toHaveBeenCalled();

    // A real click on the backdrop right after it still closes.
    fireEvent.click(backdrop());
    expect(backdrop().className).toContain('closing');
  });

  it('keeps closing on the next click when the pan ended over the image', () => {
    const { img } = openBare();
    zoomIn(img);
    drag(img, 80, 0);
    fireEvent.click(img); // the drag's own click, swallowed by the image

    fireEvent.click(backdrop());
    expect(backdrop().className).toContain('closing');
  });

  it('does not swallow a later click when the release happened off-window', () => {
    const { img } = openBare();
    zoomIn(img);
    // A mouse-up outside the window: the pan ends, but no click is ever
    // synthesized for it, so the next press has to clear the suppression.
    fireEvent.mouseDown(img, { button: 0, ...CENTER });
    fireEvent.mouseMove(window, { clientX: CENTER.clientX + 80, clientY: CENTER.clientY });
    fireEvent.mouseUp(window);

    fireEvent.mouseDown(backdrop());
    fireEvent.click(backdrop());
    expect(backdrop().className).toContain('closing');
  });

  it('ignores a press that never really moved, so a click still closes', () => {
    const { img } = openBare();
    zoomIn(img);
    drag(img, 2, 0); // inside the slop

    expect(transform(img).tx).toBe(0); // still zoomed, but not panned

    fireEvent.click(backdrop());
    expect(backdrop().className).toContain('closing');
  });
});

// The close is one FLIP back onto the thumbnail, and it starts from whatever is
// on screen: a zoomed, panned image shrinks home in a single continuous move
// rather than snapping back to the fitted size and collapsing from there. jsdom
// has no Web Animations API, so the keyframes ImageModal asks for are what there
// is to assert on — and they are the whole of the animation.
describe('closing an enlarged image back onto its thumbnail', () => {
  // Where the clicked thumbnail sits, against the 400x300 enlarged box layOut
  // gives the image — so landing on it is a half-size scale, offset down-left.
  const THUMB = { left: 20, top: 600, width: 200, height: 150 } as DOMRect;
  const ONTO_THUMB = 'translate(-80px, 525px) scale(0.5, 0.5)';

  type Played = {
    frames: Keyframe[];
    opts: KeyframeAnimationOptions;
    onfinish: (() => void) | null;
    cancel: () => void;
  };

  // Opened *with* a sourceRect, so there is a FLIP each way. The open one has to
  // be played out — the image's load, then the animation finishing — because that
  // is what arms wheel-zoom (readyRef).
  function openFlipped(): {
    img: HTMLImageElement;
    played: Played[];
    onClose: ReturnType<typeof vi.fn>;
  } {
    const onClose = vi.fn();
    const played: Played[] = [];
    render(<ImageModal src="attachment://img/a.png" onClose={onClose} sourceRect={THUMB} />);
    const img = layOut(enlarged() as HTMLImageElement);
    img.animate = ((frames: Keyframe[], opts: KeyframeAnimationOptions) => {
      const anim: Played = { frames, opts, onfinish: null, cancel: () => {} };
      played.push(anim);
      return anim as unknown as Animation;
    }) as HTMLImageElement['animate'];
    fireEvent.load(img); // an attachment:// src resolves before the open FLIP plays
    played[0].onfinish?.();
    return { img, played, onClose };
  }

  const closeFlip = (played: Played[]): Played => {
    press('Escape');
    return played[played.length - 1];
  };

  it('takes off from the zoom and pan that are on screen', () => {
    const { img, played } = openFlipped();
    zoomIn(img);
    drag(img, 40, -30);
    const onScreen = img.style.transform;
    expect(transform(img)).toMatchObject({ tx: 40, ty: -30 }); // really zoomed and panned

    const close = closeFlip(played);
    // Not 'none' — that would be the fitted size, i.e. a snap back to 1x first.
    expect(close.frames[0].transform).toBe(onScreen);
    expect(close.frames[1].transform).toBe(ONTO_THUMB);
    expect(close.opts).toMatchObject({ fill: 'forwards' });
  });

  it('takes off from the fitted size when nothing was zoomed', () => {
    const { played } = openFlipped();
    const close = closeFlip(played);
    expect(close.frames[0].transform).toBe('none');
    expect(close.frames[1].transform).toBe(ONTO_THUMB);
  });

  // The flight covers the whole distance from the zoom it starts at, so a deep
  // zoom is many times the ground an unzoomed close covers. Its duration grows
  // with that ratio — a quarter of the base per doubling — up to a ceiling, so
  // the deepest zoom still collapses rather than drifting.
  it('leaves an unzoomed close at the base duration', () => {
    expect(closeFlip(openFlipped().played).opts.duration).toBe(160);
  });

  it('lengthens the flight with the zoom it starts from', () => {
    const { img, played } = openFlipped();
    zoomIn(img); // ~2.46x, i.e. about 1.3 doublings
    expect(closeFlip(played).opts.duration).toBe(212);
  });

  it('caps the flight at the ceiling, so the deepest zoom still collapses', () => {
    const { img, played } = openFlipped();
    zoomIn(img, -3000); // asks for far past MAX_ZOOM, so clamped to 12x
    expect(transform(img).scale).toBe(12);
    expect(closeFlip(played).opts.duration).toBe(300);
  });

  // The dim behind it is a CSS animation of its own, so it has to be told the
  // same duration or it goes clear while the image is still flying.
  it('gives the backdrop’s dim the same duration as the flight', () => {
    const { img, played } = openFlipped();
    zoomIn(img);
    const backdrop = document.querySelector('.img-modal-backdrop') as HTMLElement;
    expect(backdrop.style.animationDuration).toBe('');

    closeFlip(played);
    expect(backdrop.className).toContain('closing');
    expect(backdrop.style.animationDuration).toBe('212ms');
  });

  it('unmounts when the flight lands, not before', () => {
    const { img, played, onClose } = openFlipped();
    zoomIn(img);
    const close = closeFlip(played);
    expect(onClose).not.toHaveBeenCalled();

    close.onfinish?.();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
