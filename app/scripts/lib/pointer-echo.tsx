// Shared by the capture harnesses that drive real mouse input (harness-image-pan,
// harness-image-nav).
//
// Chromium's screencast doesn't composite the OS cursor, so a captured drag or
// button click would otherwise be indistinguishable from any other way of
// getting there. This ring is not a drawn-on mouse: it's the harness echoing the
// real mousemove/mousedown events the capture script dispatches, so it sits
// wherever the pointer actually is and fills while the button is actually down.
// It exists only in the harnesses — the app itself draws no such thing.
import React from 'react';

export function PointerEcho(): React.ReactElement | null {
  const [at, setAt] = React.useState<{ x: number; y: number } | null>(null);
  const [down, setDown] = React.useState(false);
  React.useEffect(() => {
    const move = (e: MouseEvent): void => setAt({ x: e.clientX, y: e.clientY });
    const press = (): void => setDown(true);
    const release = (): void => setDown(false);
    window.addEventListener('mousemove', move);
    window.addEventListener('mousedown', press);
    window.addEventListener('mouseup', release);
    return () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mousedown', press);
      window.removeEventListener('mouseup', release);
    };
  }, []);
  if (!at) return null;
  return (
    <div
      style={{
        position: 'fixed',
        left: at.x - 13,
        top: at.y - 13,
        width: 26,
        height: 26,
        borderRadius: '50%',
        border: `2px solid ${down ? '#ffd54f' : 'rgba(255,255,255,0.85)'}`,
        background: down ? 'rgba(255,213,79,0.35)' : 'transparent',
        boxShadow: '0 0 0 1px rgba(0,0,0,0.45)',
        pointerEvents: 'none',
        zIndex: 200, // over .img-modal-backdrop (z-index 60)
      }}
    />
  );
}
