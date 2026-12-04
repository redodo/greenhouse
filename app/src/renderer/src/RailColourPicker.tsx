import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { RAIL, baseColour, hueChroma, maxBaseChroma, railColour, type Mode } from './theme-derive';

// The theme's colour picker (ThemeControls in TwoTonePicker.tsx).
//
// A wheel whose angle is the hue and whose distance from the centre is the
// saturation: the base colour's chroma as a share of the most vivid colour
// sRGB holds at that hue, grey at the centre. Light and dark mode share both,
// so a palette's markers are at the same place in either. Each cell is painted
// with the rail's colour at the current depth, exaggerated (SHOWN_CHROMA).
// The wheel also marks the harmony's colour, the sidebar's and the main
// content's hue: a dashed ring where the base colour's marker is filled, both
// joined to the centre, as colour harmony views draw them, each filled with
// the colour it stands for (exaggerated as the wheel is). A drag that starts on the
// dashed ring moves it: its distance sets the second colour's saturation,
// apart from the base colour's, and its angle turns the hue of both, the
// harmony keeping the angle between them. A drag anywhere else moves the base
// colour. Until the ring is dragged, it has the base colour's saturation.
//
// Below it, the depth slider: the main content's distance in tones from black
// in dark mode and from white in light mode (two-tone.ts), shared by the modes
// too. The rail is RAIL tones further out.
//
// The wheel is painted at WHEEL_CELLS per side and scaled up. It depends on
// the depth and the mode only, so a drag on the wheel does not repaint it.
const WHEEL_CELLS = 72;

// The wheel and its markers show each colour exaggerated, so hues and
// saturations can be told apart at the tones a rail has (near black in dark
// mode, near white in light): chroma times SHOWN_CHROMA, and the tone moved
// SHOWN_TONE_PULL of the way to 50. The same for the markers' fills, so a
// marker matches the wheel under it. The hex field and the window show the
// colours as they are.
const SHOWN_CHROMA = 1.6;
const SHOWN_TONE_PULL = 0.3;
const exaggerated = (hue: number, baseChroma: number, mode: Mode, tone: number): string =>
  railColour(hue, baseChroma * SHOWN_CHROMA, mode, tone + (50 - tone) * SHOWN_TONE_PULL);

type Props = {
  /** The base colour, as stored. */
  color: string;
  /** The harmony's turn of the hue, in degrees. */
  offset: number;
  mode: Mode;
  /** The main content's tone in this mode, and the range of tones the depth gives it. */
  bgTone: number;
  range: [number, number];
  onPick: (pick: { color: string; bgTone: number }) => void;
  /** The second colour's saturation, when it has one of its own. */
  secondSaturation?: number;
  /** A drag on the dashed ring: the base colour it turns to, and the second colour's saturation. */
  onPickSecond: (pick: { color: string; saturation: number }) => void;
};

// How near the dashed ring, in CSS pixels, a press has to be to drag it.
const GRAB_PX = 12;

const rgba = (hex: string): number[] => [
  parseInt(hex.slice(1, 3), 16),
  parseInt(hex.slice(3, 5), 16),
  parseInt(hex.slice(5, 7), 16),
  255,
];

export default function RailColourPicker({
  color,
  offset,
  mode,
  bgTone,
  range,
  onPick,
  secondSaturation,
  onPickSecond,
}: Props): React.ReactElement {
  const dir = mode === 'light' ? -1 : 1;
  // The hue and saturation the markers show. Read from the stored colour, but
  // not back from a colour this picker sent itself: the stored colour is a
  // rounded hex, applied a frame later, and reading it back moved the
  // markers by a few pixels on every pointer move. A grey colour has no hue,
  // so the last one stays.
  const read = (hex: string): { hue: number; saturation: number } => {
    const { hue, chroma } = hueChroma(hex);
    return { hue, saturation: Math.min(1, chroma / Math.max(1e-6, maxBaseChroma(hue))) };
  };
  const [shown, setShown] = useState(() => read(color));
  const sent = useRef<string | null>(null);
  useEffect(() => {
    if (color === sent.current) return;
    const next = read(color);
    setShown((prev) => (next.saturation > 1e-3 ? next : { hue: prev.hue, saturation: 0 }));
  }, [color]);
  const { hue, saturation } = shown;

  const depthOf = (t: number): number => (mode === 'light' ? 100 - t : t);
  const toneOf = depthOf; // the same reflection in both directions
  const [d0, d1] = range.map(depthOf).sort((a, b) => a - b);
  const depth = depthOf(bgTone);
  const railTone = bgTone + dir * RAIL;

  // The second colour's saturation: its own while a drag sets it (shown at
  // once, as the base colour's is), else the stored one, else the base
  // colour's (harmonyBase).
  const [dragging, setDragging] = useState<number | null>(null);
  const sideSaturation = dragging ?? secondSaturation ?? saturation;
  const sideHue = hue + (offset * Math.PI) / 180;
  const point = (r: number, h: number): [number, number] => [50 + 50 * r * Math.cos(h), 50 - 50 * r * Math.sin(h)];
  const [bx, by] = point(saturation, hue);
  const [sx, sy] = point(sideSaturation, sideHue);
  // Which marker the current drag moves.
  const target = useRef<'base' | 'second'>('base');
  // The colours the two stand for, the rail's and the sidebar's (half of RAIL
  // from the main content), exaggerated as the wheel is.
  const baseFill = exaggerated(hue, saturation * maxBaseChroma(hue), mode, railTone);
  const sideFill = exaggerated(sideHue, sideSaturation * maxBaseChroma(sideHue), mode, bgTone + (dir * RAIL) / 2);

  const wheel = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const c = wheel.current?.getContext('2d');
    if (!c) return;
    const n = WHEEL_CELLS;
    const img = c.createImageData(n, n);
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const dx = (i + 0.5) / n - 0.5;
        const dy = (j + 0.5) / n - 0.5;
        const r = Math.hypot(dx, dy) * 2;
        if (r > 1.02) continue; // outside the circle stays transparent
        const h = Math.atan2(-dy, dx);
        img.data.set(rgba(exaggerated(h, Math.min(1, r) * maxBaseChroma(h), mode, railTone)), (j * n + i) * 4);
      }
    }
    c.putImageData(img, 0, 0);
  }, [mode, railTone]);

  const pickWheel = (e: React.PointerEvent<HTMLCanvasElement>): void => {
    const rect = e.currentTarget.getBoundingClientRect();
    const dx = (e.clientX - rect.left) / rect.width - 0.5;
    const dy = (e.clientY - rect.top) / rect.height - 0.5;
    if (target.current === 'second') {
      const h2 = Math.atan2(-dy, dx);
      const s2 = Math.min(1, Math.hypot(dx, dy) * 2);
      const h = h2 - (offset * Math.PI) / 180;
      const next = baseColour(h, saturation * maxBaseChroma(h));
      sent.current = next;
      setShown({ hue: h, saturation });
      setDragging(s2);
      onPickSecond({ color: next, saturation: s2 });
      return;
    }
    const h = Math.atan2(-dy, dx);
    const s = Math.min(1, Math.hypot(dx, dy) * 2);
    const next = baseColour(h, s * maxBaseChroma(h));
    sent.current = next;
    setShown({ hue: h, saturation: s });
    onPick({ color: next, bgTone });
  };

  return (
    <div className="rail-picker">
      <div className="rail-picker-wheel">
        <canvas
          ref={wheel}
          width={WHEEL_CELLS}
          height={WHEEL_CELLS}
          aria-label="Hue and saturation"
          onPointerDown={(e) => {
            // Pointer capture keeps a drag going when it leaves the canvas.
            e.currentTarget.setPointerCapture(e.pointerId);
            const rect = e.currentTarget.getBoundingClientRect();
            const px = (x: number, y: number): number =>
              Math.hypot(e.clientX - rect.left - (x / 100) * rect.width, e.clientY - rect.top - (y / 100) * rect.height);
            const onSecond = offset !== 0 && px(sx, sy) <= GRAB_PX && px(sx, sy) <= px(bx, by);
            target.current = onSecond ? 'second' : 'base';
            pickWheel(e);
          }}
          onPointerMove={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId)) pickWheel(e);
          }}
          onPointerUp={() => setDragging(null)}
          onLostPointerCapture={() => setDragging(null)}
        />
        <svg className="rail-picker-harmony" viewBox="0 0 100 100" aria-hidden="true">
          <line x1={50} y1={50} x2={bx} y2={by} />
          {offset !== 0 && <line x1={50} y1={50} x2={sx} y2={sy} />}
        </svg>
        {offset !== 0 && (
          <span
            className="rail-picker-pointer rail-picker-second"
            style={{ left: `${sx}%`, top: `${sy}%`, background: sideFill }}
          />
        )}
        <span className="rail-picker-pointer" style={{ left: `${bx}%`, top: `${by}%`, background: baseFill }} />
      </div>
      <label className="rail-picker-depth">
        <span>Depth</span>
        <input
          type="range"
          min={d0}
          max={d1}
          step={0.5}
          value={depth}
          onChange={(e) => onPick({ color, bgTone: toneOf(Number(e.target.value)) })}
        />
        <span className="two-tone-value">{depth.toFixed(1)}</span>
      </label>
    </div>
  );
}
