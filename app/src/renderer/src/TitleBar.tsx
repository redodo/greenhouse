import React, { useEffect, useState } from 'react';
import { ArrowLeftIcon, ArrowRightIcon } from './icons';
import { useHoverTip } from './hover-tip';
import { chordLabel } from './shortkey-list';
import { useNavControls } from './nav-history';

// The app's own title bar (design/window-chrome.md): every window is created
// with the operating system's hidden, so this strip is what replaces it. It is
// rendered once per window, above the route, and shows the window's title, which
// each route already sets as `document.title`.
//
// Two things about it are not CSS. The window controls Electron draws over the
// strip on Windows and Linux are painted in colors it is given rather than
// colors it can read, so this reports the resolved theme colors to the main
// process; and the strip has to collapse in fullscreen, which no platform reports
// to CSS reliably, so the main process says it instead (see enableTitleBar
// there).

// Resolve a custom property to a concrete color. Reading the property itself
// answers with its declaration, which for the hue-rotated themes is an `hsl()`
// with `var()` references inside it that Electron cannot parse. Applying it as a
// background-color and reading *that* back answers a resolved `rgb()`.
function resolvedColor(prop: string): string {
  const probe = document.createElement('span');
  probe.style.cssText = `position:absolute;visibility:hidden;background-color:var(${prop})`;
  document.body.appendChild(probe);
  const color = getComputedStyle(probe).backgroundColor;
  probe.remove();
  return color;
}

// Back and forward, in the strip's top-left corner over the nav rail's column of
// projects — where Discord puts the same pair over its column of servers. Both
// are disabled until there is somewhere to go, which on a freshly opened window
// is until the human has navigated at least once.
function TitleBarNav(): React.ReactElement {
  const nav = useNavControls();
  const tipOptions = { placement: 'below', align: 'center', estimatedHeight: 28 } as const;
  const backTip = useHoverTip(`Back (${chordLabel('Alt+←')})`, tipOptions);
  const forwardTip = useHoverTip(`Forward (${chordLabel('Alt+→')})`, tipOptions);
  return (
    <div className="titlebar-nav">
      <button
        className="titlebar-nav-btn"
        aria-label="Back"
        disabled={!nav?.canBack}
        onClick={() => {
          backTip.hide();
          nav?.back();
        }}
        {...backTip.triggerProps}
      >
        <ArrowLeftIcon />
        {backTip.tip}
      </button>
      <button
        className="titlebar-nav-btn"
        aria-label="Forward"
        disabled={!nav?.canForward}
        onClick={() => {
          forwardTip.hide();
          nav?.forward();
        }}
        {...forwardTip.triggerProps}
      >
        <ArrowRightIcon />
        {forwardTip.tip}
      </button>
    </div>
  );
}

// `nav` asks for those two buttons. It is the route's business rather than the
// strip's — only the main app has anywhere to go back to — and main.tsx answers
// it there, so the pair has its place in the strip from the first paint instead
// of pushing the title sideways once App's chunk has loaded.
export default function TitleBar({ nav = false }: { nav?: boolean }): React.ReactElement {
  const [title, setTitle] = useState(document.title);

  // Every route sets document.title for the taskbar entry, so the strip follows
  // that rather than being told the title a second way.
  useEffect(() => {
    const el = document.querySelector('title');
    if (!el) return;
    const observer = new MutationObserver(() => setTitle(document.title));
    observer.observe(el, { childList: true, characterData: true, subtree: true });
    return () => observer.disconnect();
  }, []);

  // main.tsx writes the theme and the light/dark mode onto <html> as attributes,
  // both at load and on every settings save, so watching those two is watching
  // every change that can repaint the strip.
  useEffect(() => {
    const report = (): void =>
      window.api.setTitleBarColors({
        color: resolvedColor('--nav-rail'),
        symbolColor: resolvedColor('--text'),
      });
    report();
    const observer = new MutationObserver(report);
    observer.observe(document.documentElement, { attributeFilter: ['data-theme', 'data-mode'] });
    return () => observer.disconnect();
  }, []);

  useEffect(
    () =>
      window.api.onFullScreen((on) => {
        document.documentElement.toggleAttribute('data-fullscreen', on);
      }),
    [],
  );

  return (
    <div className={`titlebar${nav ? ' has-nav' : ''}`}>
      {nav && <TitleBarNav />}
      <span className="titlebar-title">{title}</span>
    </div>
  );
}
