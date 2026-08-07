import React, { useCallback, useEffect, useRef, useState } from 'react';
import { WipeIcon } from './icons';
import {
  ERASER_R,
  MIN_STEP,
  ZOOM_SENSITIVITY,
  emptyBoard,
  eraseSweep,
  eraserBoardR,
  extendStroke,
  isEmpty,
  parseBoard,
  serializeBoard,
  startStroke,
  zoomAbout,
  type Board,
  type Stroke,
} from './chalkboard-model';

// The project chalkboard: what the detail pane is when no request is selected.
// Left-drag draws, right-drag rubs out (a duster of fixed screen size, see
// ERASER_R), middle-drag moves the viewport across an unbounded board.
// Everything on it is saved per project — the geometry and the persisted format
// live next door in chalkboard.ts; this file is the canvas, the input and the
// chalk itself.
//
// The pane keeps the background it always had; there is no drawn "slate". The
// chalk is simply the foreground, white in dark mode and black in light, read
// off the --chalk custom property so a mode flip is a repaint and not a second
// copy of the palette in here.
//
// Two stacked canvases rather than one. The base layer holds every finished
// stroke and is only repainted when the board actually changes shape (a stroke
// lands, a sweep cuts something, a pan, a resize, a load, a mode flip); the live
// layer holds just the stroke being drawn and is cleared and redrawn whole on
// every frame. That keeps drawing to one stroke per frame however full the board
// gets — which matters more here than it would for a plain line, since a stroke
// is hundreds of stamps rather than one path.

const SAVE_MS = 400; // debounce after the last change
// How many grain variants the nib rotates through along a stroke. Enough that
// the noise doesn't visibly repeat; few enough to build in well under a frame.
const NIBS = 12;

// The shape of a chalk line, as five numbers. They are here as one named block
// rather than inline in the loop below because they are the whole look of the
// feature and were dialled in by eye against a live board — bump one and the
// chalk is a different chalk. Every one is a fraction of the nib's own radius
// or a probability, so they hold at any width or device pixel ratio.
const CHALK = {
  core: 0.7, // fraction of the radius that always deposits — the solid spine
  falloff: 2.9, // how fast the grain thins past that: higher = tighter, calmer edge
  bite: 1, // how much of the nib deposits at all — 1 is solid, lower eats holes in it
  wobble: 0, // how far a nib's radius may stray from nominal, so the line isn't a ribbon
  dust: 2, // how far stray grains fly past the rim, in device pixels
  step: 3, // stamps per chalk width along a stroke
};

// Deterministic value noise. The grain has to be identical on every repaint — a
// pan would otherwise reshuffle the texture of lines that didn't move — so this
// hashes the coordinate instead of calling Math.random().
function hash(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

type Ctx = CanvasRenderingContext2D;
type Nibs = { tiles: HTMLCanvasElement[]; r: number; spacing: number };

// Whatever CSS colour is in `color`, as bytes — via a 1x1 canvas rather than by
// parsing, so --chalk can be written as a hex, a name or a color-mix() without
// this having to know.
function rgbOf(color: string): [number, number, number] {
  const c = document.createElement('canvas');
  c.width = 1;
  c.height = 1;
  const g = c.getContext('2d');
  if (!g) return [255, 255, 255];
  g.fillStyle = color;
  g.fillRect(0, 0, 1, 1);
  const [r, gr, b] = g.getImageData(0, 0, 1, 1).data;
  return [r, gr, b];
}

// The nib: a handful of one-device-pixel grain masks the width of the chalk,
// stamped along a stroke instead of stroking a path.
//
// This is what makes the line hard-edged. Canvas anti-aliases every path it
// strokes, and no amount of texture on top of that removes the smooth ramp at
// the edge — so nothing here is a path. Each mask is written as raw pixels that
// are either fully on or fully off, and drawn at integer device coordinates at
// 1:1, which is the one way to get a drawImage that doesn't resample. The soft
// edge a real chalk line has comes from the DENSITY of lit pixels falling off
// toward the rim, plus the odd grain beyond it — never from partial alpha.
// Keyed on the on-screen scale, which is the device pixel ratio times the zoom —
// so magnifying rebuilds the nib bigger rather than blowing up the pixels of the
// old one, and the grain stays one device pixel at every zoom. Bounded because a
// wheel produces a new scale per event and each entry is NIBS little canvases;
// insertion order makes dropping the front the oldest.
const NIB_CACHE_MAX = 24;
const nibCache = new Map<string, Nibs>();
function chalkNibs(color: string, w: number, scale: number): Nibs | null {
  const key = `${color}|${w}|${scale}`;
  const cached = nibCache.get(key);
  if (cached) return cached;
  const R = (w * scale) / 2;
  const dust = CHALK.dust * scale;
  const size = Math.ceil(R * 2 * (1 + CHALK.wobble) + dust * 2) + 1;
  const [cr, cg, cb] = rgbOf(color);
  const tiles: HTMLCanvasElement[] = [];
  for (let k = 0; k < NIBS; k++) {
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const g = c.getContext('2d');
    if (!g) return null; // jsdom, and any context-less environment: nothing to paint with
    const img = g.createImageData(size, size);
    const mid = size / 2;
    // How hard this particular nib bites, and how wide it happens to be.
    // Rotating through nibs that differ on both along a stroke is what stops the
    // line being a ribbon of even width — chalk on a board that isn't flat.
    const bite = CHALK.bite + (1 - CHALK.bite) * hash(k * 53.1, 11.7);
    const rad = R * (1 - CHALK.wobble + 2 * CHALK.wobble * hash(k * 17.3, 5.1));
    const core = rad * CHALK.core;
    const fade = rad * (1 - CHALK.core) + dust;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const d = Math.hypot(x + 0.5 - mid, y + 0.5 - mid);
        // Chance a grain lands here: certain over the spine, thinning to nothing
        // a little past the rim — chalk doesn't end where the stick does. Note
        // this is a *probability*, never an alpha: the pixel it decides is fully
        // on or not there at all.
        const chance = d <= core ? 1 : Math.max(0, 1 - ((d - core) / fade) ** CHALK.falloff);
        if (hash(k * 977 + x, y) >= chance * bite) continue;
        const i = (y * size + x) * 4;
        img.data[i] = cr;
        img.data[i + 1] = cg;
        img.data[i + 2] = cb;
        img.data[i + 3] = 255; // every grain is fully on: no anti-aliasing anywhere
      }
    }
    g.putImageData(img, 0, 0);
    tiles.push(c);
  }
  // Stamps close enough together that the spine reads as continuous, far enough
  // that the rim keeps its noise instead of filling in. Measured in BOARD units,
  // so it doesn't move with the zoom: a line's stamps land on the same board
  // points however magnified it is, which is what keeps its grain still while
  // you zoom the way it stays still while you erase.
  const nibs = { tiles, r: Math.floor(size / 2), spacing: w / CHALK.step };
  if (nibCache.size >= NIB_CACHE_MAX) nibCache.delete(nibCache.keys().next().value as string);
  nibCache.set(key, nibs);
  return nibs;
}

// One stroke, stamped. The canvas is in DEVICE pixels here (identity transform)
// so a stamp can land on a whole pixel; board coordinates are scaled in as we go.
//
// Both halves of this are arranged so that a stroke keeps the exact grain it had
// when part of it is rubbed away. Every stamp's position is a function of the
// two stored points either side of it and nothing else (no arc length carried
// along from the stroke's start, which erasing its head would shift), and every
// stamp's nib is chosen from where it sits on the BOARD rather than from how far
// along the stroke it is. Between them, cutting a line leaves what's left of it
// pixel for pixel as it was — and panning doesn't reshuffle it either.
function drawStroke(
  ctx: Ctx,
  stroke: Stroke,
  view: { x: number; y: number },
  nibs: Nibs,
  scale: number,
  w: number,
  h: number,
): void {
  const { tiles, r, spacing } = nibs;
  const p = stroke.p;
  const n = p.length / 2;
  const put = (bx: number, by: number): void => {
    const px = Math.round((bx - view.x) * scale) - r;
    const py = Math.round((by - view.y) * scale) - r;
    if (px + r * 2 < 0 || py + r * 2 < 0 || px > w || py > h) return;
    // Quarter-of-a-board-unit resolution on the hash: finer than a stamp is
    // wide, so neighbouring stamps still get unrelated nibs.
    ctx.drawImage(tiles[Math.floor(hash(Math.round(bx * 4), Math.round(by * 4)) * NIBS) % NIBS], px, py);
  };
  put(p[0], p[1]); // a tap with no travel is one grain of chalk
  for (let i = 1; i < n; i++) {
    const x0 = p[(i - 1) * 2];
    const y0 = p[(i - 1) * 2 + 1];
    const x1 = p[i * 2];
    const y1 = p[i * 2 + 1];
    const len = Math.hypot(x1 - x0, y1 - y0);
    // Fill in the gap between two stored points. Usually there is none to fill
    // — a slow hand stores them closer together than this — but a fast flick
    // can leave them tens of units apart, and the line has to be continuous.
    for (let d = spacing; d < len; d += spacing) {
      put(x0 + ((x1 - x0) * d) / len, y0 + ((y1 - y0) * d) / len);
    }
    put(x1, y1);
  }
}

export default function Chalkboard({ projectId }: { projectId: string }): React.ReactElement {
  const wrapRef = useRef<HTMLDivElement>(null);
  const baseRef = useRef<HTMLCanvasElement>(null);
  const liveRef = useRef<HTMLCanvasElement>(null);
  const ringRef = useRef<HTMLDivElement>(null);

  const board = useRef<Board>(emptyBoard());
  const size = useRef({ w: 0, h: 0, dpr: 1 });
  // What the pointer is currently doing, if anything. Not React state: it
  // changes on every pointermove, and nothing about it is rendered.
  const drag = useRef<{
    mode: 'draw' | 'erase' | 'pan';
    id: number;
    stroke: Stroke | null;
    x: number; // last position — board coords while drawing/erasing, screen while panning
    y: number;
  } | null>(null);
  const frame = useRef(0);
  const needBase = useRef(false);
  const dirty = useRef(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Whether there's anything on the board — the only thing here React renders
  // off, and only because it decides the hint and the wipe button.
  const [chalked, setChalked] = useState(false);

  // ---- painting ------------------------------------------------------------

  // Clear one layer and stamp `strokes` onto it. The transform is left at
  // identity — everything below works in DEVICE pixels, which is what lets a
  // grain land on a whole pixel instead of straddling two and being blended
  // across both (see chalkNibs: the whole point is that nothing is smoothed).
  const paint = useCallback((ref: React.RefObject<HTMLCanvasElement>, strokes: Stroke[]) => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d') ?? null;
    if (!canvas || !ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingEnabled = false;
    if (!strokes.length) return;
    // The one scale everything below is drawn at: device pixels per board unit.
    const scale = size.current.dpr * board.current.zoom;
    // Read the colour per paint rather than caching it: --chalk flips with the
    // mode, and the nib cache keys on it anyway.
    const color = getComputedStyle(canvas).getPropertyValue('--chalk').trim() || '#ffffff';
    for (const s of strokes) {
      const nibs = chalkNibs(color, s.w, scale);
      if (!nibs) return;
      drawStroke(ctx, s, board.current.view, nibs, scale, canvas.width, canvas.height);
    }
  }, []);

  const paintBase = useCallback(() => paint(baseRef, board.current.strokes), [paint]);

  const paintLive = useCallback(() => {
    const stroke = drag.current?.stroke;
    paint(liveRef, stroke ? [stroke] : []);
  }, [paint]);

  // Coalesce repaints onto one animation frame: a pointermove burst between two
  // frames should cost one repaint, not one each. Later calls join the frame
  // already queued rather than pushing it back — a 120Hz pointer outruns a 60Hz
  // display, so cancel-and-requeue would keep deferring the paint that is
  // supposed to be showing the line. The base layer's "you owe me a repaint"
  // survives the merge, so a live repaint asked for in the same frame can't
  // swallow it.
  const schedule = useCallback(
    (what: 'base' | 'live') => {
      if (what === 'base') needBase.current = true;
      if (frame.current) return;
      frame.current = requestAnimationFrame(() => {
        frame.current = 0;
        if (needBase.current) {
          needBase.current = false;
          paintBase();
        }
        paintLive();
      });
    },
    [paintBase, paintLive],
  );

  // ---- persistence ---------------------------------------------------------

  const flush = useCallback(() => {
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    if (!dirty.current) return;
    dirty.current = false;
    // A board with nothing on it is stored as nothing at all (the orchestrator
    // drops the row), so a wipe leaves the DB as it was before anyone drew.
    window.api.saveChalkboard(projectId, isEmpty(board.current) ? null : serializeBoard(board.current));
  }, [projectId]);

  const touched = useCallback(() => {
    dirty.current = true;
    setChalked(!isEmpty(board.current));
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(flush, SAVE_MS);
  }, [flush]);

  useEffect(() => {
    let alive = true;
    window.api.getChalkboard(projectId).then((text) => {
      if (!alive) return;
      board.current = parseBoard(text);
      setChalked(!isEmpty(board.current));
      paintBase();
    });
    // Whatever hasn't been written yet goes now: this unmounts the moment a
    // request is selected, which is the most likely way a board stops being
    // drawn on.
    return () => {
      alive = false;
      flush();
    };
  }, [projectId, paintBase, flush]);

  // ---- sizing --------------------------------------------------------------

  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap || typeof ResizeObserver === 'undefined') return;
    const fit = (): void => {
      const dpr = window.devicePixelRatio || 1;
      const w = wrap.clientWidth;
      const h = wrap.clientHeight;
      if (w === size.current.w && h === size.current.h && dpr === size.current.dpr) return;
      size.current = { w, h, dpr };
      for (const c of [baseRef.current, liveRef.current]) {
        if (!c) continue;
        c.width = Math.max(1, Math.round(w * dpr));
        c.height = Math.max(1, Math.round(h * dpr));
        c.style.width = `${w}px`;
        c.style.height = `${h}px`;
      }
      paintBase();
      paintLive();
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [paintBase, paintLive]);

  // Wheel magnifies the board about the cursor. The PLAIN wheel, not ctrl+wheel:
  // that one is the app's own window zoom (zoom-wheel.ts) and stays the app's —
  // and there is nothing else for a bare wheel to do over a pane that doesn't
  // scroll. Ignored mid-drag, where the gesture in progress owns the pointer.
  //
  // Attached by hand rather than as an onWheel prop because React registers
  // wheel at the root as PASSIVE, where preventDefault is ignored (with a
  // console warning) — the same reason ImageModal binds its own.
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const onWheel = (e: WheelEvent): void => {
      if (e.ctrlKey || drag.current) return;
      e.preventDefault();
      const { sx, sy } = at(e);
      if (!zoomAbout(board.current, sx, sy, Math.exp(-e.deltaY * ZOOM_SENSITIVITY))) return;
      touched();
      schedule('base');
    };
    wrap.addEventListener('wheel', onWheel, { passive: false });
    return () => wrap.removeEventListener('wheel', onWheel);
  }, [touched, schedule]);

  // Light/dark is applied as a data attribute on <html> (main.tsx), and the
  // chalk's colour follows it — but the canvas holds pixels, not styles, so a
  // flip has to be repainted rather than restyled.
  useEffect(() => {
    if (typeof MutationObserver === 'undefined') return;
    const mo = new MutationObserver(() => {
      paintBase();
      paintLive();
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-mode', 'data-theme'] });
    return () => mo.disconnect();
  }, [paintBase, paintLive]);

  useEffect(
    () => () => {
      if (frame.current) cancelAnimationFrame(frame.current);
    },
    [],
  );

  // ---- input ---------------------------------------------------------------

  const at = (e: { clientX: number; clientY: number }): { x: number; y: number; sx: number; sy: number } => {
    const r = wrapRef.current!.getBoundingClientRect();
    const sx = e.clientX - r.left;
    const sy = e.clientY - r.top;
    const { view, zoom } = board.current;
    return { x: sx / zoom + view.x, y: sy / zoom + view.y, sx, sy };
  };

  // The eraser ring is driven straight off the DOM node rather than off React
  // state: it follows every pointermove, and re-rendering the pane at that rate
  // to move a 10px circle would be the most expensive thing on the board.
  const moveRing = (sx: number, sy: number, on = true): void => {
    const ring = ringRef.current;
    if (!ring) return;
    // The duster is a screen-space object, so the ring is one fixed size at
    // every zoom, and what changes with the zoom is how much board it covers.
    ring.style.width = `${ERASER_R * 2}px`;
    ring.style.height = `${ERASER_R * 2}px`;
    ring.style.transform = `translate(${sx - ERASER_R}px, ${sy - ERASER_R}px)`;
    ring.classList.toggle('on', on);
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (drag.current) return;
    const { x, y, sx, sy } = at(e);
    if (e.button === 0) {
      drag.current = { mode: 'draw', id: e.pointerId, stroke: startStroke(x, y), x, y };
      schedule('live');
    } else if (e.button === 2) {
      drag.current = { mode: 'erase', id: e.pointerId, stroke: null, x, y };
      moveRing(sx, sy);
      // A press without travel still rubs out what's under it.
      const left = eraseSweep(board.current.strokes, x, y, x, y, eraserBoardR(board.current.zoom));
      if (left) {
        board.current.strokes = left;
        touched();
        schedule('base');
      }
    } else if (e.button === 1) {
      drag.current = { mode: 'pan', id: e.pointerId, stroke: null, x: sx, y: sy };
      wrapRef.current?.classList.add('panning');
    } else {
      return;
    }
    wrapRef.current?.setPointerCapture?.(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>): void => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const { x, y, sx, sy } = at(e);
    if (d.mode === 'draw' && d.stroke) {
      // The minimum step is a screen distance, so a magnified stroke is stored
      // at the resolution it was drawn at rather than a coarser one.
      if (!extendStroke(d.stroke, x, y, MIN_STEP / board.current.zoom)) return;
      schedule('live');
    } else if (d.mode === 'erase') {
      moveRing(sx, sy);
      // Sweep the whole travel since the last event, not just the point it
      // landed on — a fast drag would otherwise erase in dots.
      const left = eraseSweep(board.current.strokes, d.x, d.y, x, y, eraserBoardR(board.current.zoom));
      d.x = x;
      d.y = y;
      if (!left) return;
      board.current.strokes = left;
      touched();
      schedule('base');
    } else if (d.mode === 'pan') {
      board.current.view.x -= (sx - d.x) / board.current.zoom;
      board.current.view.y -= (sy - d.y) / board.current.zoom;
      d.x = sx;
      d.y = sy;
      touched();
      schedule('base');
    }
  };

  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>): void => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    // Guarded: this handler is the pointercancel one too, and a cancelled
    // pointer has already lost its capture — releasing it again throws.
    const wrap = wrapRef.current;
    if (wrap?.hasPointerCapture?.(e.pointerId)) wrap.releasePointerCapture(e.pointerId);
    if (d.mode === 'erase') ringRef.current?.classList.remove('on');
    if (d.mode === 'pan') wrapRef.current?.classList.remove('panning');
    if (d.mode === 'draw' && d.stroke) {
      board.current.strokes.push(d.stroke);
      touched();
      schedule('base'); // the finished stroke moves from the live layer to the base one
    }
  };

  const wipe = (): void => {
    board.current = emptyBoard();
    touched();
    flush();
    paintBase();
    paintLive();
  };

  return (
    <div
      className="chalkboard"
      ref={wrapRef}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      // The board owns all three buttons: no context menu on the right one, and
      // no middle-click autoscroll (or text-selection drag) on the others.
      // pointerdown's preventDefault doesn't reach the compatibility mouse
      // events, so this has to be its own handler.
      onContextMenu={(e) => e.preventDefault()}
      onMouseDown={(e) => e.preventDefault()}
      onAuxClick={(e) => e.preventDefault()}
    >
      <canvas className="chalk-layer" ref={baseRef} />
      <canvas className="chalk-layer" ref={liveRef} />
      {/* Shown only while rubbing out — the eraser is the one tool whose reach
          you can't see from the line it leaves. */}
      <div className="chalk-eraser" ref={ringRef} />
      {/* The pane's own guidance, word for word what it always said — and the
          only text on the board. Nothing here advertises the chalk: it is meant
          to be found by dragging across an empty pane, not read about. */}
      <div className={`chalk-hint ${chalked ? 'gone' : ''}`}>Select a request, or create a new one.</div>
      {chalked && (
        <button
          type="button"
          className="chalk-wipe"
          onClick={wipe}
          // The button sits ON the board, so without this its press is also a
          // chalk stroke — and worse, the board's setPointerCapture retargets
          // the click that follows to the board, so the button never fires at
          // all. It handles its own input; the slate doesn't see it.
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          title="Wipe the chalkboard"
        >
          <WipeIcon />
        </button>
      )}
    </div>
  );
}
