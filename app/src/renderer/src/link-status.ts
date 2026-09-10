// The URL of the web link under the pointer, shown in the window's bottom-left
// corner the way a browser's status bubble shows it. Chromium draws that bubble
// only in its own browser UI, which an Electron window does not have, so a link
// in a conversation or an agent's reply otherwise gave no sign of where a click
// would take the human before it opened their browser.
//
// Only an http(s) link to another origin gets one: those are exactly the links
// main/external-links.ts hands to the browser. A same-origin URL is the app's
// own routing (in dev the renderer is itself served over loopback http), and no
// other scheme leaves the app.
//
// Installed once per window, alongside the other window-level listeners in
// main.tsx. One delegated listener covers every anchor, including the ones
// markdown.tsx writes as HTML strings, which no React handler is attached to.
export function installLinkStatus(): void {
  const bubble = document.createElement('div');
  bubble.className = 'link-status';
  // The link's own text and href are what assistive technology reads; this is
  // a visual copy of the href.
  bubble.setAttribute('aria-hidden', 'true');
  let current: HTMLAnchorElement | null = null;

  const hide = (): void => {
    current = null;
    bubble.remove();
  };

  document.addEventListener('mouseover', (e) => {
    const target = e.target instanceof Element ? e.target : null;
    const a = target?.closest<HTMLAnchorElement>('a[href]') ?? null;
    if (!a || !isWebLink(a)) {
      if (current) hide();
      return;
    }
    // Moving between the anchor's own children (a <code> inside the link text)
    // fires mouseover again for the same link.
    if (a === current) return;
    current = a;
    bubble.textContent = a.href;
    bubble.classList.remove('right');
    document.body.appendChild(bubble);
    // A link at the very bottom-left of the window would sit under the bubble,
    // so the bubble moves to the bottom-right corner there, as a browser's does.
    const r = bubble.getBoundingClientRect();
    if (e.clientX <= r.right + FLIP_SLACK && e.clientY >= r.top - FLIP_SLACK) bubble.classList.add('right');
  });

  // Leaving the link for anything that is not inside it, including leaving the
  // window (a null relatedTarget) or entering a widget's iframe.
  document.addEventListener('mouseout', (e) => {
    if (!current) return;
    const to = e.relatedTarget instanceof Node ? e.relatedTarget : null;
    if (!to || !current.contains(to)) hide();
  });
  window.addEventListener('blur', hide);
}

// How near the bubble the pointer can come before the bubble moves to the other
// corner, in CSS pixels.
const FLIP_SLACK = 8;

function isWebLink(a: HTMLAnchorElement): boolean {
  return (a.protocol === 'http:' || a.protocol === 'https:') && a.origin !== window.location.origin;
}
