import React, { useEffect, useState } from 'react';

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

export default function TitleBar(): React.ReactElement {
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
    <div className="titlebar">
      <span className="titlebar-title">{title}</span>
    </div>
  );
}
