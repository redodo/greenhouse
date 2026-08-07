import React from 'react';
import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { AgentContextSize } from './ConversationComposer';

// The context-size footnote under the reply box. It reports a *level* (the
// session's current context), not a running total, so 0 means "no session has
// spoken yet" rather than "nothing used" — and a line reading "0 tokens" next to
// the reply box would be worse than no line at all.

describe('AgentContextSize', () => {
  it('renders nothing before the agent has taken a turn', () => {
    const { container } = render(<AgentContextSize tokens={0} />);
    expect(container.querySelector('.composer-context')).toBeNull();
  });

  it('reports the size compactly, with the exact count on hover', () => {
    const { container } = render(<AgentContextSize tokens={41203} />);
    const line = container.querySelector('.composer-context');
    expect(line?.textContent).toBe('Current agent context size: 41k tokens');
    expect(line?.getAttribute('title')).toContain('41,203 tokens');
  });

  it('keeps sub-1k contexts exact rather than rounding them to 0k', () => {
    const { container } = render(<AgentContextSize tokens={936} />);
    expect(container.querySelector('.composer-context')?.textContent).toBe(
      'Current agent context size: 936 tokens',
    );
  });
});
