// Shared "how long ago was this fetched" phrasing for the status-bar popovers
// (UsageBars, ContainerStatus) and Configuration's version card
// (ClaudeCodeUpdate): each reports the age of a cached orchestrator-side poll,
// so they say it the same way.
export function agoText(fetchedAt: number | null, nowMs: number): string {
  if (!fetchedAt) return 'never';
  const diff = nowMs - fetchedAt;
  if (diff < 60_000) return 'less than a minute ago';
  const mins = Math.round(diff / 60000);
  if (mins < 60) return `${mins} min${mins === 1 ? '' : 's'} ago`;
  const hrs = Math.round(mins / 60);
  return `${hrs} hr${hrs === 1 ? '' : 's'} ago`;
}

// The same instant spelled out, for the `title` of a line showing agoText: the
// relative phrasing answers "is this stale?", the tooltip answers "when
// exactly?" without spending popover width on it.
export function exactText(fetchedAt: number | null): string | undefined {
  if (!fetchedAt) return undefined;
  return new Date(fetchedAt).toLocaleString();
}
