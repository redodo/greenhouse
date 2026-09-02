import React, { useEffect, useState } from 'react';
import { ShortkeysIcon } from './icons';
import { SHORTKEY_SECTIONS, chordLabel, type Shortkey } from './shortkey-list';
import { useClosing } from './exit-anim';
import { useHoverTip } from './hover-tip';
import Backdrop from './backdrop';

// The nav rail's keyboard-map item and the modal behind it. Two ways in, kept as
// two independent bits of state so neither can close the other:
//   - click the rail item → the modal stays up until Escape/✕/backdrop (`pinned`)
//   - hold Ctrl+/ → it shows while the key is down and hides on release (`held`),
//     the same peek gesture UsageBars gives `u`
// A pinned modal animates in and out (in via CSS on mount, out via useClosing);
// a held peek does neither — it appears in one frame because the human is
// holding a chord to read it right now, and disappears in one because the
// release is them already looking away.

function Row({ sk }: { sk: Shortkey }): React.ReactElement {
  return (
    <div className="sk-row">
      <span className="sk-what">
        {sk.what}
        {sk.note && <span className="sk-note"> ({sk.note})</span>}
      </span>
      <span className="sk-keys">
        {sk.chords.map((c, i) => (
          <React.Fragment key={c}>
            {i > 0 && <span className="sk-or">or</span>}
            {/* One keycap for the whole chord, `+` included: three capsules and
                two loose plus signs cost about twice the width for the same
                information. */}
            <kbd>{chordLabel(c)}</kbd>
          </React.Fragment>
        ))}
      </span>
    </div>
  );
}

function ShortkeysModal({
  peek,
  onClose,
}: {
  /** A held-key peek: no enter/exit animation, and no way to interact with it. */
  peek: boolean;
  onClose: () => void;
}): React.ReactElement {
  const [closing, requestClose] = useClosing(onClose);
  // Whether to skip the entrance is decided once, at mount: pinning a peek
  // mid-hold (clicking the rail item through the pointer-transparent scrim)
  // flips `peek` to false, and re-adding the class then would replay the
  // scale-in over a card the human is already reading.
  const [instant] = useState(peek);

  // A pinned modal takes the focus, and with it Escape. A held peek takes
  // neither: it's pointer- and keyboard-transparent, dismissed by releasing the
  // chord that opened it, and stealing focus mid-hold would leave the human's
  // caret somewhere else when they let go.
  return (
    <Backdrop
      className={`modal-backdrop${instant ? ' instant' : ''}`}
      portal
      closing={closing}
      // Pinned, it holds the focus and owns Escape; a held peek passes no
      // onEscape, so it takes neither.
      onEscape={peek ? undefined : requestClose}
      // A peek is pointer-transparent: the human is holding a key, not aiming at
      // anything, and a scrim that swallowed the next click would be a trap.
      style={peek ? { pointerEvents: 'none' } : undefined}
      onDismiss={(e) => {
        e.stopPropagation();
        requestClose();
      }}
    >
      <div
        className={`modal shortkeys-modal${instant ? ' instant' : ''}${closing ? ' closing' : ''}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <h2>Shortkeys</h2>
          {!peek && <button onClick={requestClose}>✕</button>}
        </div>
        <p className="hint">
          Every keyboard shortcut, grouped by where it applies. Hold <kbd>{chordLabel('Mod+/')}</kbd>{' '}
          anywhere for a peek at this list; click the rail icon to keep it open.
        </p>

        <div className="sk-cols">
          {SHORTKEY_SECTIONS.map((s) => (
            <section className="sk-section" key={s.title}>
              <h3>
                {s.title}
                {s.where && <span className="sk-where"> — {s.where}</span>}
              </h3>
              {s.keys.map((sk, i) => (
                <Row sk={sk} key={`${sk.chords[0]}-${i}`} />
              ))}
            </section>
          ))}
        </div>
      </div>
    </Backdrop>
  );
}

export default function Shortkeys(): React.ReactElement {
  const [pinned, setPinned] = useState(false);
  const [held, setHeld] = useState(false);

  // Hold Ctrl+/ to peek, release to dismiss. Not gated on isTypingTarget: like
  // Ctrl/⌘-F, a modified combo can't collide with typing — and being stuck in a
  // textarea wondering what the key was is exactly when you want it. A window
  // blur counts as a release, since the keyup would otherwise land on whatever
  // took focus and leave the peek pinned open by accident.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      // e.code covers layouts where Ctrl+/ doesn't report '/' as the key.
      if (e.key !== '/' && e.code !== 'Slash') return;
      e.preventDefault();
      if (!e.repeat) setHeld(true);
    };
    const release = (e: KeyboardEvent) => {
      // Either half of the chord ending releases the peek — whichever the human
      // lifts first. Without the modifier check, letting go of Ctrl while '/' is
      // still down would leave it stuck open.
      if (e.key === '/' || e.code === 'Slash' || e.key === 'Control' || e.key === 'Meta') setHeld(false);
    };
    const blurred = () => setHeld(false);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', release);
    window.addEventListener('blur', blurred);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', release);
      window.removeEventListener('blur', blurred);
    };
  }, []);

  // Above the item rather than beside it: this sits in the status bar, whose
  // neighbours a right-hand tip would cover. 'below' with an estimatedHeight
  // flips above whenever there is no room under the control, and at the foot of
  // the window there never is (see hover-tip.tsx).
  const tip = useHoverTip('Shortkeys — keyboard shortcuts (hold Ctrl+/ to peek)', {
    placement: 'below',
    align: 'center',
    estimatedHeight: 28,
  });

  return (
    <>
      <button
        className={`rail-item rail-half${pinned || held ? ' active' : ''}`}
        aria-label="Shortkeys"
        {...tip.triggerProps}
        onClick={() => {
          tip.hide();
          setPinned(true);
        }}
      >
        <span className="rail-icon">
          <ShortkeysIcon />
        </span>
        {tip.tip}
      </button>

      {(pinned || held) && (
        <ShortkeysModal
          // A peek only while it isn't also pinned — clicking the rail item
          // wins, so a stray Ctrl+/ can't strip the open modal of its ✕.
          peek={!pinned}
          onClose={() => setPinned(false)}
        />
      )}
    </>
  );
}
