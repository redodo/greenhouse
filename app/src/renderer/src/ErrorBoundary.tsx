import React from 'react';
import { BannerDisclosure, CrashBanner } from './crash-banner';

// React 18 unmounts the whole root when a render throws with no boundary above
// it, so until this existed one bad call anywhere — a `window.api` method that
// isn't there after a partial dev reload, a malformed diff, a bad line
// migration — left a blank window with nothing said and no way back but Ctrl+R.
// This catches it and says what threw, where in the tree, and offers the way
// back, deliberately looking like ServerCrashBanner (see crash-banner.tsx): the
// two are the app's fatal-failure surface, one class each.
//
// Boundaries are nested rather than one at the root, so a failure is contained
// to the pane that caused it: a sheet that throws leaves the review behind it
// alive, a review or conversation that throws leaves the header and the sidebar
// alive, and only a throw outside all of them reaches the window root. What a
// boundary can't catch is an async throw — a rejected promise in a `.then`, a
// listener firing later — since there is no render on the stack to unwind; those
// still land in the console, but they also don't blank the window.

type Props = {
  // What broke, in the words the reviewer would use ("conversation", "review",
  // "sheet"). Omitted at a window root, where the answer is "this window" and
  // there's no surviving UI to reassure anyone about.
  label?: string;
  // Changing it clears a caught error. Navigating away from the data that threw
  // should give the pane back without a reload, so panes pass whatever selects
  // their subject.
  resetKey?: unknown;
  // Lets a caller keep its own chrome around the message — a sheet renders it
  // inside a sheet frame so the stack it belongs to still looks like a stack.
  fallback?: (banner: React.ReactElement) => React.ReactElement;
  children: React.ReactNode;
};

type State = { error: Error | null; componentStack: string | null };

export default class ErrorBoundary extends React.Component<Props, State> {
  state: State = { error: null, componentStack: null };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    // Keep the console copy: it's what a `bun run dev` terminal and a devtools
    // session show, and it carries the live stack this snapshot can't.
    console.error('[renderer] uncaught error in', this.props.label ?? 'window root', error, info.componentStack);
    this.setState({ componentStack: info.componentStack ?? null });
  }

  componentDidUpdate(prev: Props): void {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.reset();
  }

  reset = (): void => this.setState({ error: null, componentStack: null });

  render(): React.ReactNode {
    const { error, componentStack } = this.state;
    const { label, fallback, children } = this.props;
    if (!error) return children;

    // The error's own stack first (where it threw), then the tree that was
    // rendering (which component) — one dump, because they're read together.
    const dump = [error.stack ?? String(error), componentStack && `Component stack:${componentStack}`]
      .filter(Boolean)
      .join('\n\n');

    const banner = (
      <CrashBanner
        className={label ? 'crash-inline' : 'crash-window'}
        headline={
          <>
            <strong>
              {label ? `The ${label} hit an error and stopped drawing.` : 'This window hit an error and stopped drawing.'}
            </strong>{' '}
            {label
              ? 'The rest of the window is still live.'
              : 'Nothing was lost — a reload rebuilds it from the orchestrator.'}
          </>
        }
      >
        <div className="banner-row">
          <code>{error.message || String(error)}</code>
        </div>
        <BannerDisclosure label="what threw">{dump}</BannerDisclosure>
        <div className="banner-row">
          {label && (
            <button type="button" className="banner-link" onClick={this.reset}>
              Try again
            </button>
          )}
          <button type="button" className="banner-link" onClick={() => window.location.reload()}>
            Reload the window
          </button>
        </div>
      </CrashBanner>
    );
    return fallback ? fallback(banner) : banner;
  }
}
