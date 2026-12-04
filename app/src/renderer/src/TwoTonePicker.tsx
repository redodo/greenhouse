import React, { useState } from 'react';
import Backdrop from './backdrop';
import { TwoToneIcon } from './icons';
import { useHoverTip } from './hover-tip';
import { HARMONIES, rotateHue, type Harmony } from './theme-derive.mjs';
import { BG_TONE_RANGE, setTwoTone, useTwoTone } from './two-tone';

// The colour a first pick starts from: as vivid as the purple theme's accent,
// which is the chroma theme-derive.mts scales the surfaces' chroma from.
const START = '#7c4dff';

// The title bar button that opens the two-tone picker (two-tone.ts): a base
// colour, the harmony that picks the second colour from it, and whether the
// derived palette meets every contrast floor. Changes apply as they are made,
// so the window behind the popover is the preview.
export default function TwoTonePicker(): React.ReactElement {
  const [open, setOpen] = useState(false);
  const { value, failures, mode, bgTone, bgChroma } = useTwoTone();
  const tip = useHoverTip<HTMLButtonElement>('Two-toned theme', { placement: 'below', align: 'center' });
  const color = value?.color ?? START;
  const harmony: Harmony = value?.harmony ?? 'complementary';
  const rect = open ? tip.triggerProps.ref.current?.getBoundingClientRect() : undefined;

  return (
    <>
      <button
        className={`titlebar-btn${open ? ' active' : ''}`}
        aria-label="Two-toned theme"
        {...tip.triggerProps}
        onClick={() => {
          tip.hide();
          setOpen(true);
        }}
      >
        <TwoToneIcon />
        {tip.tip}
      </button>
      {open && rect && (
        <Backdrop className="two-tone-backdrop" portal onEscape={() => setOpen(false)} onDismiss={() => setOpen(false)}>
          <div
            className="usage-popover two-tone-popover"
            role="dialog"
            aria-label="Two-toned theme"
            style={{ top: rect.bottom + 6, right: Math.max(8, window.innerWidth - rect.right) }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="usage-popover-head">Two-toned theme</div>
            <label className="two-tone-base">
              <input type="color" value={color} onChange={(e) => setTwoTone({ ...value, color: e.target.value, harmony })} />
              <span>
                Base colour
                <span className="two-tone-note">The rail and the title bar</span>
              </span>
            </label>
            <div className="two-tone-sliders">
              <span className="two-tone-sliders-head">
                Background
                <span className="two-tone-note">Main content, {mode} mode</span>
              </span>
              <label>
                <span>Lightness</span>
                <input
                  type="range"
                  min={BG_TONE_RANGE[mode][0]}
                  max={BG_TONE_RANGE[mode][1]}
                  step={0.5}
                  value={bgTone}
                  onChange={(e) =>
                    setTwoTone({ ...value, color, harmony, bgTone: { ...value?.bgTone, [mode]: Number(e.target.value) } })
                  }
                />
                <span className="two-tone-value">{bgTone.toFixed(1)}</span>
              </label>
              <label>
                <span>Colour</span>
                <input
                  type="range"
                  min={0}
                  max={0.4}
                  step={0.005}
                  value={bgChroma}
                  onChange={(e) =>
                    setTwoTone({
                      ...value,
                      color,
                      harmony,
                      bgChroma: { ...value?.bgChroma, [mode]: Number(e.target.value) },
                    })
                  }
                />
                <span className="two-tone-value">{Math.round(bgChroma * 100)}%</span>
              </label>
            </div>
            <div className="two-tone-harmonies" role="radiogroup" aria-label="Second colour">
              {HARMONIES.map((h) => (
                <button
                  key={h.key}
                  role="radio"
                  aria-checked={!!value && h.key === harmony}
                  className={`two-tone-harmony${value && h.key === harmony ? ' selected' : ''}`}
                  onClick={() => setTwoTone({ ...value, color, harmony: h.key })}
                >
                  <span className="two-tone-swatches" aria-hidden="true">
                    <span style={{ background: color }} />
                    <span style={{ background: rotateHue(color, h.offset) }} />
                  </span>
                  {h.label}
                  <span className="two-tone-note">{h.offset === 0 ? 'same hue' : h.offset === 180 ? '180°' : `${h.offset > 0 ? '+' : '−'}${Math.abs(h.offset)}°`}</span>
                </button>
              ))}
            </div>
            <div className="usage-popover-foot two-tone-foot">
              {!value ? (
                <span>The theme's own colours</span>
              ) : failures.length === 0 ? (
                <span>Meets every contrast floor</span>
              ) : (
                <ul className="two-tone-failures">
                  {failures.map((f) => (
                    <li key={`${f.fg}${f.bg}`}>
                      {f.what}: {f.ratio.toFixed(2)}:1, needs {f.floor}:1
                    </li>
                  ))}
                </ul>
              )}
              {value && <button onClick={() => setTwoTone(null)}>Use theme colours</button>}
            </div>
          </div>
        </Backdrop>
      )}
    </>
  );
}
