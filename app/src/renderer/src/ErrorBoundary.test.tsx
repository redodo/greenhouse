import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ErrorBoundary from './ErrorBoundary';

// What matters isn't the wording, it's that a throw stops being a blank window:
// the message survives, the stack is reachable, the siblings outside the boundary
// are still rendered, and there's a way back that isn't Ctrl+R.

function Boom({ throws }: { throws: boolean }): React.ReactElement {
  if (throws) throw new Error('window.api.getReview is not a function');
  return <p>the pane</p>;
}

// React logs every caught error itself; silence it so a passing run stays quiet.
beforeEach(() => vi.spyOn(console, 'error').mockImplementation(() => {}));
afterEach(() => vi.restoreAllMocks());

describe('ErrorBoundary', () => {
  it('shows what threw, its stack and the surviving siblings instead of nothing', async () => {
    render(
      <>
        <p>the sidebar</p>
        <ErrorBoundary label="review">
          <Boom throws />
        </ErrorBoundary>
      </>,
    );

    expect(screen.getByRole('alert')).toHaveTextContent('The review hit an error');
    expect(screen.getByText('window.api.getReview is not a function')).toBeInTheDocument();
    // The pane's neighbours are untouched — that's the whole point of scoping it.
    expect(screen.getByText('the sidebar')).toBeInTheDocument();

    // The component stack is behind the disclosure, not in your face.
    expect(screen.queryByText(/Component stack:/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Show what threw/ }));
    expect(screen.getByText(/Component stack:[\s\S]*Boom/)).toBeInTheDocument();
  });

  it('renders the children again on "Try again"', async () => {
    // Throws until whatever made it throw goes away — React 18 retries a failed
    // render once on its own, so a component that only throws the first time
    // never reaches the boundary at all.
    let broken = true;
    function Flaky(): React.ReactElement {
      if (broken) throw new Error('nope');
      return <p>recovered</p>;
    }
    render(
      <ErrorBoundary label="sheet">
        <Flaky />
      </ErrorBoundary>,
    );
    broken = false;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.getByText('recovered')).toBeInTheDocument();
  });

  it('clears the error when the resetKey changes — navigating away is a way out', () => {
    const { rerender } = render(
      <ErrorBoundary label="request" resetKey="task-a">
        <Boom throws />
      </ErrorBoundary>,
    );
    expect(screen.getByRole('alert')).toBeInTheDocument();

    rerender(
      <ErrorBoundary label="request" resetKey="task-b">
        <Boom throws={false} />
      </ErrorBoundary>,
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByText('the pane')).toBeInTheDocument();
  });

  it('at a window root offers only the reload, and lets a caller keep its chrome', async () => {
    const { unmount } = render(
      <ErrorBoundary>
        <Boom throws />
      </ErrorBoundary>,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('This window hit an error');
    // No pane survived, so "try again" would be a lie — reload is the only way.
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reload the window' })).toBeInTheDocument();
    unmount();

    render(
      <ErrorBoundary label="sheet" fallback={(banner) => <aside aria-label="Sheet error">{banner}</aside>}>
        <Boom throws />
      </ErrorBoundary>,
    );
    expect(screen.getByLabelText('Sheet error')).toContainElement(screen.getByRole('alert'));
  });
});
