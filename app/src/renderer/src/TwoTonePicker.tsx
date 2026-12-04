import React, { useEffect, useReducer, useState } from 'react';
import RailColourPicker from './RailColourPicker';
import Backdrop from './backdrop';
import { MoonIcon, SunIcon, TwoToneIcon } from './icons';
import { useHoverTip } from './hover-tip';
import { HARMONIES, baseForRail, regionColours, type Harmony, type Mode } from './theme-derive';
import { THEME_GROUPS, presetFor } from './themes';
import {
  DEFAULT_DEPTH,
  DEPTH_RANGE,
  chooseCustom,
  choosePreset,
  depthForTone,
  editPalette,
  plainTokens,
  toneForDepth,
  useTwoTone,
  type TwoTone,
} from './two-tone';

// A harmony's angle as the human reads it: signed where the other direction
// is offered too.
function angle(offset: number): string {
  if (offset === 0 || offset === 180) return `${offset}°`;
  return `${offset > 0 ? '+' : '−'}${Math.abs(offset)}°`;
}

// A harmony drawn as the colour wheel shows it: the base colour a filled dot
// at the top, the second colour a ring at the harmony's turn of the hue,
// counter-clockwise for a positive turn as on the wheel, both joined to the
// centre. Monochrome is the one dot.
function HarmonyIcon({ offset }: { offset: number }): React.ReactElement {
  const at = (deg: number): [number, number] => {
    const a = ((90 + deg) * Math.PI) / 180;
    return [12 + 8 * Math.cos(a), 12 - 8 * Math.sin(a)];
  };
  const [bx, by] = at(0);
  const [sx, sy] = at(offset);
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
      <circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" strokeOpacity="0.3" strokeWidth="1.5" />
      <line x1="12" y1="12" x2={bx} y2={by} stroke="currentColor" strokeWidth="1.3" />
      {offset !== 0 && <line x1="12" y1="12" x2={sx} y2={sy} stroke="currentColor" strokeWidth="1.3" />}
      {offset !== 0 && <circle cx={sx} cy={sy} r="2.2" fill="var(--panel)" stroke="currentColor" strokeWidth="1.3" />}
      <circle cx={bx} cy={by} r="2.4" fill="currentColor" />
    </svg>
  );
}

// A palette's rail and sidebar colours in this mode, as a preset's chip shows
// them.
function Swatches({ palette, mode }: { palette: TwoTone; mode: Mode }): React.ReactElement {
  const tone = toneForDepth(mode, palette.bgDepth ?? DEFAULT_DEPTH);
  const shown = regionColours(palette.color, palette.harmony, mode, tone);
  return (
    <span className="two-tone-swatches" aria-hidden="true">
      {shown.map((c, i) => (
        <span key={i} style={{ background: c }} />
      ))}
    </span>
  );
}

// The rail's colour as #rrggbb, editable: a complete colour typed is picked,
// and the field shows the rail's actual colour again once it loses focus.
function HexField({ value, onChange }: { value: string; onChange: (hex: string) => void }): React.ReactElement {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      className="two-tone-hex"
      aria-label="Base colour, hex"
      spellCheck={false}
      value={draft ?? value}
      onChange={(e) => {
        const text = e.target.value.trim();
        setDraft(text);
        const hex = text.startsWith('#') ? text : `#${text}`;
        if (/^#[0-9a-f]{6}$/i.test(hex)) onChange(hex.toLowerCase());
      }}
      onBlur={() => setDraft(null)}
    />
  );
}

// The theme's controls (two-tone.ts), on two tabs. Presets lists the presets
// in their sections. Custom has the colour wheel (the base colour's hue and
// saturation, the second colour's saturation and the main content's depth)
// and the harmony that picks the second colour; changing any of them makes
// the theme 'custom', starting from the values on screen. Changes apply as
// they are made, so the window is the preview. Shown in the title bar's
// popover and under Configuration → Fonts and theme.
export function ThemeControls(): React.ReactElement {
  const { theme, value, failures, mode, bgTone } = useTwoTone();
  // The tab of the theme in effect when the controls open.
  const [tab, setTab] = useState<'presets' | 'custom'>(theme === 'custom' ? 'custom' : 'presets');
  const palette = value ?? presetFor(theme).palette;
  const harmony: Harmony = palette.harmony;
  const edit = (patch: Partial<typeof palette>): void => editPalette({ ...palette, ...patch });
  // Every colour shown here is one the window shows in this mode: the picker
  // holds the rail's colour rather than the base colour it is derived from,
  // and each swatch is a rail and a sidebar.
  const [rail] = regionColours(palette.color, harmony, mode, bgTone);
  // The main content's tones the depth range gives in this mode.
  const range = DEPTH_RANGE.map((d) => toneForDepth(mode, d)).sort((a, b) => a - b) as [number, number];
  // A colour picked for the rail sets the base colour's hue and chroma, and the
  // main content's depth, RAIL tones from the rail's tone (within DEPTH_RANGE).
  // Both modes share all three.
  const pickTones = (color: string, tone: number): void => {
    const depth = depthForTone(mode, tone);
    edit({ color, bgDepth: Math.min(DEPTH_RANGE[1], Math.max(DEPTH_RANGE[0], depth)) });
  };
  const pickRail = (picked: string): void => {
    const { color, bgTone: t } = baseForRail(picked, mode);
    pickTones(color, t);
  };

  return (
    <div className="theme-controls">
      {/* Opening Custom applies the stored custom palette, when there is one;
          without one, the controls start from the preset in effect. Opening
          Presets changes nothing until a preset is chosen. */}
      <div className="project-tabs theme-tabs" role="tablist" aria-label="Theme">
        {(['presets', 'custom'] as const).map((key) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            className={`project-tab ${tab === key ? 'active' : ''}`}
            onClick={() => {
              setTab(key);
              if (key === 'custom' && theme !== 'custom') chooseCustom();
            }}
          >
            {key === 'presets' ? 'Presets' : 'Custom'}
          </button>
        ))}
      </div>
      {tab === 'presets' ? (
        <div className="theme-presets" role="tabpanel" aria-label="Presets">
          {THEME_GROUPS.map((g) => (
            <div key={g.key} className="theme-preset-group" role="radiogroup" aria-label={`${g.label} themes`}>
              <span className="theme-preset-group-label" aria-hidden="true">
                {g.label}
              </span>
              {g.presets.map((p) => (
                <button
                  key={p.key}
                  type="button"
                  role="radio"
                  aria-checked={theme === p.key}
                  className={`theme-preset${theme === p.key ? ' selected' : ''}`}
                  onClick={() => choosePreset(p.key)}
                >
                  <Swatches palette={p.palette} mode={mode} />
                  {p.label}
                </button>
              ))}
            </div>
          ))}
        </div>
      ) : (
        <div role="tabpanel" aria-label="Custom">
        <div className="two-tone-base">
          <span className="two-tone-base-head">
            <span>Base colour</span>
            <HexField value={rail} onChange={pickRail} />
          </span>
          {/* Drawn in place rather than in the popup the native colour input
              opens on a second click. A drag sends a change per pointer move;
              editPalette applies the last one in each frame. */}
          <RailColourPicker
            color={palette.color}
            offset={HARMONIES.find((h) => h.key === harmony)?.offset ?? 0}
            mode={mode}
            bgTone={bgTone}
            range={range}
            onPick={({ color, bgTone: t }) => pickTones(color, t)}
            secondSaturation={palette.secondSaturation}
            onPickSecond={({ color, saturation }) => edit({ color, secondSaturation: saturation })}
          />
        </div>

        <div className="two-tone-harmonies-head">
          Colour harmony: <span>{HARMONIES.find((h) => h.key === harmony)?.label}</span>
        </div>
        <div className="two-tone-harmonies" role="radiogroup" aria-label="Colour harmony">
          {HARMONIES.map((h) => (
            <button
              key={h.key}
              type="button"
              role="radio"
              aria-checked={h.key === harmony}
              aria-label={`${h.label}, ${angle(h.offset)}`}
              title={h.label}
              className={`two-tone-harmony${h.key === harmony ? ' selected' : ''}`}
              onClick={() => edit({ harmony: h.key })}
            >
              <HarmonyIcon offset={h.offset} />
              <span className="two-tone-harmony-angle">{angle(h.offset)}</span>
            </button>
          ))}
        </div>

        {/* Only a palette that misses a contrast floor says anything here. */}
        {failures.length > 0 && (
          <ul className="two-tone-failures">
            {failures.map((f) => (
              <li key={`${f.fg}${f.bg}`}>
                {f.what}: {f.ratio.toFixed(2)}:1, needs {f.floor}:1
              </li>
            ))}
          </ul>
        )}
        </div>
      )}
    </div>
  );
}

// Dark or light mode, in the popover's head next to its title: the same
// `mode` setting as Configuration, so the palette can be checked in both
// modes from one place. A switch whose knob shows the current
// mode's icon, between the two modes' names; a click on a name chooses that
// mode. The switch is the control assistive technology is given, so the names
// are not focusable.
function ModeSwitch(): React.ReactElement {
  const { mode } = useTwoTone();
  const dark = mode === 'dark';
  const choose = (next: Mode): void => {
    if (next !== mode) void window.api.saveSettings({ mode: next });
  };
  const name = (m: Mode, label: string): React.ReactElement => (
    <button
      type="button"
      tabIndex={-1}
      aria-hidden="true"
      className={`mode-switch-name${mode === m ? ' current' : ''}`}
      onClick={() => choose(m)}
    >
      {label}
    </button>
  );
  return (
    <div className="mode-switch">
      {name('light', 'Light')}
      <button
        type="button"
        role="switch"
        aria-checked={dark}
        aria-label="Dark mode"
        className={`mode-switch-track${dark ? ' on' : ''}`}
        onClick={() => choose(dark ? 'light' : 'dark')}
      >
        <span className="mode-switch-knob">{dark ? <MoonIcon /> : <SunIcon />}</span>
      </button>
      {name('dark', 'Dark')}
    </div>
  );
}

// The popover's width, and its distance from the bottom of its button, from
// the window's bottom and, where centring it on its button would put it
// closer, from the window's sides.
const POPOVER_WIDTH = 320;
const POPOVER_GAP = 14;

// Centred under the button, moved in to POPOVER_GAP from a side of the window
// it would otherwise come closer to, and as tall as the window allows with
// POPOVER_GAP above and below it.
function popoverPlace(button: DOMRect): React.CSSProperties {
  const centred = button.left + button.width / 2 - POPOVER_WIDTH / 2;
  const left = Math.max(POPOVER_GAP, Math.min(window.innerWidth - POPOVER_WIDTH - POPOVER_GAP, centred));
  const top = button.bottom + POPOVER_GAP;
  return { left, top, width: POPOVER_WIDTH, maxHeight: window.innerHeight - top - POPOVER_GAP };
}

// The title bar button that opens the theme controls in a popover.
export default function TwoTonePicker(): React.ReactElement {
  const [open, setOpen] = useState(false);
  const { mode } = useTwoTone();
  const tip = useHoverTip<HTMLButtonElement>('Theme', { placement: 'below', align: 'center' });
  // The popover is placed from the button's position and the window's size
  // at render, so a resize while it is open renders it again.
  const [, resized] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!open) return;
    window.addEventListener('resize', resized);
    return () => window.removeEventListener('resize', resized);
  }, [open]);
  const rect = open ? tip.triggerProps.ref.current?.getBoundingClientRect() : undefined;

  return (
    <>
      <button
        className={`titlebar-btn${open ? ' active' : ''}`}
        aria-label="Theme"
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
            aria-label="Theme"
            // Drawn in a grey palette of the current mode rather than the
            // theme, so the themes being compared differ only around it.
            style={{
              ...plainTokens(mode),
              ...popoverPlace(rect),
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="usage-popover-head two-tone-popover-head">
              <span className="two-tone-popover-title">
                Theme
                <ModeSwitch />
              </span>
              <button
                type="button"
                className="rail-icon-btn"
                aria-label="Close"
                title="Close (Esc)"
                onClick={() => setOpen(false)}
              >
                ✕
              </button>
            </div>
            <ThemeControls />
          </div>
        </Backdrop>
      )}
    </>
  );
}
