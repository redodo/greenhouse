import React, { Suspense, useEffect, useState } from 'react';
import { ArrowLeftIcon, ArrowRightIcon } from './icons';
import TitleBarSearch from './TitleBarSearch';
import { useHoverTip } from './hover-tip';
import { chordLabel } from './shortkey-list';
import { useNavControls } from './nav-history';
import { useSearchControls } from './title-search';
import { useTitleBarAction, type TitleBarAction } from './titlebar-action';

// The buttons in the strip's right-hand corner: Usage and Containers, the
// two-tone picker, then Shortkeys and the card it
// opens. Lazy like main.tsx's routes are, and for the same reason: the strip
// is in every window, and only the main app shows these buttons, so a popout
// should not parse the keyboard map or the usage widget to draw a title.
const TitleBarStatus = React.lazy(() => import('./TitleBarStatus'));
const Shortkeys = React.lazy(() => import('./Shortkeys'));
const TwoTonePicker = React.lazy(() => import('./TwoTonePicker'));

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

// Resolve a custom property to a concrete color. The theme (two-tone.ts)
// writes its colours onto <html> as #rrggbb, which is read as it is: resolving
// it costs a style recalculation of the whole document, once per frame of a
// colour drag. Before the theme is applied the property is the stylesheet's,
// whose light-mode value is an `hsl()` with `var()` references inside it that
// Electron cannot parse, so it is applied as a background-color and the
// resolved `rgb()` read back.
function resolvedColor(prop: string): string {
  const inline = document.documentElement.style.getPropertyValue(prop).trim();
  if (/^#[0-9a-f]{6}$/i.test(inline)) return inline;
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
  const tipOptions = { placement: 'below', align: 'center' } as const;
  const backTip = useHoverTip(`Back (${chordLabel('Alt+←')})`, tipOptions);
  const forwardTip = useHoverTip(`Forward (${chordLabel('Alt+→')})`, tipOptions);
  return (
    <div className="titlebar-nav">
      <button
        className="titlebar-btn"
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
        className="titlebar-btn"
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

// The one button the route showing in this window has asked for
// (titlebar-action.ts), in the same corner and the same gutters as the pair
// above: the Live Revision window's "Open in browser", which has no header bar
// of its own to sit in. Only the icon is drawn, so the hover tip is what says
// both what the button does and where the revision is being served.
function TitleBarActionButton({ action }: { action: TitleBarAction }): React.ReactElement {
  const tip = useHoverTip(action.tip, { placement: 'below', align: 'center' });
  return (
    <div className="titlebar-action">
      <button
        className="titlebar-btn"
        aria-label={action.label}
        onClick={() => {
          tip.hide();
          action.onClick();
        }}
        {...tip.triggerProps}
      >
        {action.icon}
        {tip.tip}
      </button>
    </div>
  );
}

// `nav` asks for those two buttons, and with them the band of buttons in the
// opposite corner: both belong to the main app, which is the one route with
// somewhere to go back to and the one whose keyboard map this describes.
// main.tsx answers it there rather than leaving the strip to notice App
// appearing, so both bands hold their place from the first paint instead of
// pushing the title sideways once App's chunk has loaded. The right-hand band is
// sized in CSS, so that holds while its chunks are still on their way.
export default function TitleBar({ nav = false }: { nav?: boolean }): React.ReactElement {
  const [title, setTitle] = useState(document.title);
  // Unlike `nav`, this is not the window's to decide: the action exists only
  // once the route has something to offer (a Live Revision that is running),
  // which is minutes after the window painted.
  const action = useTitleBarAction();
  // The strip holds the search where there is something to search, and the
  // window's title everywhere else (TitleBarSearch.tsx). Nothing is lost
  // without the title, since the title of the main window is the application's
  // name and the operating system shows it anyway.
  const searchable = !!useSearchControls();

  // Every route sets document.title for the taskbar entry, so the strip follows
  // that rather than being told the title a second way.
  useEffect(() => {
    const el = document.querySelector('title');
    if (!el) return;
    const observer = new MutationObserver(() => setTitle(document.title));
    observer.observe(el, { childList: true, characterData: true, subtree: true });
    return () => observer.disconnect();
  }, []);

  // main.tsx writes the light/dark mode onto <html> as an attribute, and the
  // theme's palette (two-tone.ts) is written into its inline style, so
  // watching those two is watching every change that can repaint the strip.
  // A colour drag rewrites the style once per frame, so the colours are read
  // once per frame at most, and sent only when they changed: each report has
  // the main process redraw the window controls.
  useEffect(() => {
    let sent = '';
    let frame = 0;
    const report = (): void => {
      frame = 0;
      const colors = { color: resolvedColor('--nav-rail'), symbolColor: resolvedColor('--text') };
      const key = `${colors.color} ${colors.symbolColor}`;
      if (key === sent) return;
      sent = key;
      window.api.setTitleBarColors(colors);
    };
    report();
    const observer = new MutationObserver(() => {
      if (!frame) frame = requestAnimationFrame(report);
    });
    observer.observe(document.documentElement, { attributeFilter: ['data-mode', 'style'] });
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, []);

  useEffect(
    () =>
      window.api.onFullScreen((on) => {
        document.documentElement.toggleAttribute('data-fullscreen', on);
      }),
    [],
  );

  return (
    <div className={`titlebar${nav ? ' has-nav' : ''}${action ? ' has-action' : ''}`}>
      {nav && <TitleBarNav />}
      {action && <TitleBarActionButton action={action} />}
      {searchable ? <TitleBarSearch /> : <span className="titlebar-title">{title}</span>}
      {nav && (
        <div className="titlebar-tools">
          <Suspense fallback={null}>
            <TitleBarStatus />
          </Suspense>
          <Suspense fallback={null}>
            <TwoTonePicker />
          </Suspense>
          <Suspense fallback={null}>
            <Shortkeys />
          </Suspense>
        </div>
      )}
    </div>
  );
}
