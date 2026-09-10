import React, { useState } from 'react';

// The two fatal failures the app can survive long enough to talk about — the
// orchestrator server dying (ServerCrashBanner.tsx) and the renderer throwing
// (ErrorBoundary.tsx) — say the same kind of thing: one bold sentence naming what
// broke, then rows of evidence, then a collapsible dump nobody reads until they
// have to. They looked like one thing by copying each other's class names; this
// is that shape held in one place instead, so they can't drift apart.

// The red-bordered card itself. `role="alert"` because it always appears in
// reaction to something, never as part of the page the reviewer asked for.
export function CrashBanner({
  headline,
  className,
  cardRef,
  children,
}: {
  // The leading sentence. A ReactNode rather than a string so a caller can bold
  // the part that names the failure and trail it with the consequence.
  headline: React.ReactNode;
  className?: string;
  // The card itself, for a caller that has to do something with the element it
  // just put on the page: action-error.tsx scrolls it into view.
  cardRef?: React.Ref<HTMLDivElement>;
  children?: React.ReactNode;
}): React.ReactElement {
  return (
    <div ref={cardRef} className={`banner error${className ? ` ${className}` : ''}`} role="alert">
      {headline}
      {children}
    </div>
  );
}

// A "Show <label>" toggle over a scrolling <pre>: a stderr tail, a stack. Closed
// to start — the headline is the message, this is for whoever files the bug.
export function BannerDisclosure({
  label,
  children,
}: {
  label: string;
  children: string;
}): React.ReactElement {
  const [open, setOpen] = useState(false);
  return (
    <div className="banner-row">
      <button type="button" className="banner-link" onClick={() => setOpen((v) => !v)}>
        {open ? 'Hide' : 'Show'} {label}
      </button>
      {open && (
        // Top-anchored on purpose: a dump opens on the part that says something
        // (the memory ramp, the throwing component) and ends in frames that
        // don't.
        <pre className="banner-log">{children}</pre>
      )}
    </div>
  );
}
