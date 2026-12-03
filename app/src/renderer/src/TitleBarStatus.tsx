import React from 'react';
import UsageBars from './UsageBars';
import ContainerStatus from './ContainerStatus';
import { useStatusControls } from './titlebar-status';

// Usage and Containers, in the title bar's right-hand corner before the
// Shortkeys button (TitleBar.tsx). They used to be in a status bar card across
// the foot of the nav rail and the sidebar. What they need from App comes
// through titlebar-status.ts, and nothing is drawn until App has published it,
// which leaves the band empty for the frames before App's chunk has loaded. The
// band's width is fixed in CSS, so the search box beside it does not move when
// they appear.
//
// Both open their detail popover on hover, which a hover tip would be drawn on
// top of, so the popover's own head says what it is.
export default function TitleBarStatus(): React.ReactElement | null {
  const controls = useStatusControls();
  if (!controls) return null;
  return (
    <>
      <UsageBars onOpenLogin={controls.openConfig} />
      <ContainerStatus projects={controls.projects} />
    </>
  );
}
