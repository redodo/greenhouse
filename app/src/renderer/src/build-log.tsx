import React, { useEffect, useRef } from 'react';

// The `podman build` something in the app is waiting on, as the build itself
// tells it: podman's own output in a fixed-height monospace box that follows the
// tail the way a terminal does. Shared by the two places that wait on a build —
// a review peek whose project image isn't built yet (lsp-peek.tsx) and a request
// whose container image is being built (ActivityPane.tsx's live activity).
//
// The height comes from `className` (per place, since the surrounding surfaces
// differ) rather than from the panel it's in: a build prints hundreds of lines,
// and whatever is showing the box is also saying what it's waiting for.
// Scrolling back up in it stops the auto-follow, so a line you stopped on to
// read stays put.
export function BuildLog({
  text,
  className = '',
  label = 'Image build log',
}: {
  text: string;
  className?: string;
  label?: string;
}): React.ReactElement {
  const box = useRef<HTMLPreElement | null>(null);
  const follow = useRef(true);
  useEffect(() => {
    const el = box.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  }, [text]);
  return (
    <pre
      className={`build-log ${className}`.trim()}
      ref={box}
      aria-label={label}
      onScroll={() => {
        const el = box.current;
        if (el) follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      }}
    >
      {/* the inner <code> is the semantics; its own chrome is turned off in CSS */}
      <code>{text}</code>
    </pre>
  );
}
