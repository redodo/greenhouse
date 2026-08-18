import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { VIEW, connectorPath, type Route } from './connector-path';
import type { ActivityItem, TaskImageBuild } from './env';
import { Markdown } from './markdown';
import {
  ThoughtIcon,
  ToolActivityIcon,
  ResultActivityIcon,
  DoneActivityIcon,
  AgentIcon,
  FileImageIcon,
} from './icons';
import { BuildLog } from './build-log';
import Backdrop from './backdrop';
import { useHoverTip } from './hover-tip';

// Custom line icons (see icons.tsx), replacing the old unicode-emoji map.
// 'text' (the agent's own prose) gets its own strong-contrast treatment in
// CSS (`.act-icon.strong`) so it reads first against the other three, which
// share a quieter orange tone.
const ICON: Record<string, React.ComponentType> = {
  text: ThoughtIcon,
  tool: ToolActivityIcon,
  result: ResultActivityIcon,
  done: DoneActivityIcon,
};

// Compact token count for the activity header (e.g. 936 · 12.3k · 4.1M), and
// for the composer's context-size line (RequestDetail).
export const fmtTokens = (n: number): string => {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(0).replace(/\.0$/, '')}k`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
};

// Cost in USD: sub-cent costs get an extra digit so they don't read as $0.00.
const fmtCost = (n: number): string => `$${n.toFixed(n > 0 && n < 0.1 ? 3 : 2)}`;

const fmtTime = (ts?: number): string =>
  ts
    ? new Date(ts).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      })
    : '';

// How many feed items to hold in the window. The feed is a tail on both ends
// already — the backfill reads only the last few MiB of the task's
// activity.jsonl, and the pane shows the newest items — but the live half grew
// without a bound: one item per tool call, for as long as the task runs, kept
// for the life of the window. This caps it at what a long session's backfill
// would give you anyway, so nothing you could otherwise have scrolled back to
// is lost.
export const MAX_ACTIVITY_ITEMS = 4000;

// A **visual image read** — the agent looking at a picture rather than reading a
// file — reaches the feed as *two* steps: the `Read` naming the file, then its
// result carrying the picture the model was shown (orchestrator activity.js,
// which keeps the bytes in the request's workspace and stamps `image` on that
// result). The picture belongs
// on the first of those: the path is what a human recognises and points at, and
// the result step is otherwise a duplicate of it.
//
// So the two are folded into one row here, once, where the feed is assembled —
// the peek box, the side sheet and each finished turn's card all read the same
// merged array, and none of them has to know a read is two steps.
const READ_TOOL = 'Read';
// How far back a picture looks for the path it belongs to. A result follows its
// own call within a few steps even when a dozen reads were issued in parallel;
// the bound is what keeps a long feed's append O(1) rather than O(n).
const MERGE_LOOKBACK = 64;

// Does this picture belong on that `Read` step? Same file, and that step hasn't
// already been given one — so re-reading the same path after changing it puts
// each picture on its own row rather than both on the first.
function pairsWith(step: ActivityItem | undefined, picture: ActivityItem): boolean {
  return (
    !!step && step.kind === 'tool' && step.tool === READ_TOOL && !step.image && step.text === picture.text
  );
}

// One arriving step, merged into the feed: a picture patches the `Read` row it
// belongs to (a new array — React state is never mutated), anything else lands
// at the end.
export function appendActivityItem(items: ActivityItem[], item: ActivityItem): ActivityItem[] {
  if (item.kind === 'result' && item.image && item.text) {
    for (let i = items.length - 1; i >= Math.max(0, items.length - MERGE_LOOKBACK); i--) {
      if (pairsWith(items[i], item)) {
        const next = items.slice();
        next[i] = { ...items[i], image: item.image };
        return next;
      }
    }
  }
  return [...items, item];
}

// The same fold over a whole feed at once (the backfill), in one pass: a path
// maps to the row still waiting for its picture, so a long history stays linear.
export function mergeImageReads(items: ActivityItem[]): ActivityItem[] {
  const out: ActivityItem[] = [];
  const waiting = new Map<string, number>();
  for (const it of items) {
    if (it.kind === 'tool' && it.tool === READ_TOOL && it.text) waiting.set(it.text, out.length);
    const at = it.kind === 'result' && it.image && it.text ? waiting.get(it.text) : undefined;
    if (at !== undefined && pairsWith(out[at], it)) {
      out[at] = { ...out[at], image: it.image };
      waiting.delete(it.text);
      continue;
    }
    out.push(it);
  }
  return out;
}

// Shared activity feed for a task: backfills from getActivity, then appends
// 'agent:activity' events. Used by both the peek box and the side sheet.
// `ready` flips true only once the initial backfill has painted, so the peek
// box can suppress its resize animation on open (see ActivityPeek).
export function useActivity(taskId: string): { items: ActivityItem[]; ready: boolean } {
  const [items, setItems] = useState<ActivityItem[]>([]);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let alive = true;
    setItems([]);
    setReady(false);
    window.api.getActivity(taskId).then((r) => {
      if (!alive) return;
      setItems(mergeImageReads(r.items.slice(-MAX_ACTIVITY_ITEMS)));
      // Enable the peek box's max-height transition only after this initial
      // backfill has committed and painted (two frames), so opening a task
      // that already has steps shows the box at its natural height instead of
      // animating up from zero. Steps that arrive afterwards (live
      // 'agent:activity' events) then animate the box growing.
      requestAnimationFrame(() => requestAnimationFrame(() => alive && setReady(true)));
    });
    const backfill = () =>
      window.api
        .getActivity(taskId)
        .then((r) => alive && setItems(mergeImageReads(r.items.slice(-MAX_ACTIVITY_ITEMS))));
    const off = window.api.onEvent(({ name, data }) => {
      if (name === 'agent:activity' && data.taskId === taskId) {
        setItems((prev) => {
          const next = appendActivityItem(prev, data.item as ActivityItem);
          return next.length > MAX_ACTIVITY_ITEMS ? next.slice(next.length - MAX_ACTIVITY_ITEMS) : next;
        });
      } else if (name === 'stream:dropped') {
        // The orchestrator shed events to keep its own outbound queue bounded
        // (event-stream.js), so this feed may have a hole in it — re-read it from
        // the activity.jsonl it was appended to, which never lost anything.
        backfill();
      }
    });
    return () => {
      alive = false;
      off();
    };
  }, [taskId]);
  return { items, ready };
}

// The `podman build` a task's turn is waiting on, while it is waiting on one:
// the tail of the build's output, seeded from the orchestrator (a window opened
// mid-build has missed every event so far) and then followed live through
// `task:image_build` snapshots. '' whenever no build is running, which is what
// takes the box off screen the moment the build ends.
export function useImageBuildLog(taskId: string, building: boolean): string {
  const [log, setLog] = useState('');
  useEffect(() => {
    setLog('');
    if (!building) return;
    let alive = true;
    const seed = (): void => {
      window.api.taskImageBuildLog(taskId).then((r) => alive && setLog(r?.log ?? ''));
    };
    seed();
    const off = window.api.onEvent(({ name, data }) => {
      const build = data as TaskImageBuild;
      if (name === 'task:image_build' && build.taskId === taskId) setLog(build.log ?? '');
      // The orchestrator shed events to keep its outbound queue bounded
      // (event-stream.js) and this one is droppable, so re-read the tail rather
      // than sit on a stale box.
      else if (name === 'stream:dropped') seed();
    });
    return () => {
      alive = false;
      off();
    };
  }, [taskId, building]);
  return log;
}

// Roughly how tall the picture tip is, so a row near the bottom of the feed
// flips it above itself instead of hanging it off the screen (useHoverTip's
// `estimatedHeight`) — .hover-tip-image's own max-height plus its padding.
const IMAGE_TIP_HEIGHT = 268;

// The path of a step whose picture we have (see mergeImageReads): the path
// itself, a glyph saying there is something behind it, and the picture on hover.
// The <img> only exists while the tip is up, so a feed full of image reads costs
// nothing until one is actually hovered.
function ActImagePath({ it }: { it: ActivityItem }): React.ReactElement {
  const tip = useHoverTip<HTMLSpanElement>(
    <img className="act-image-shot" src={it.image} alt={it.text || 'the image the agent read'} />,
    { placement: 'below', className: 'hover-tip-image', estimatedHeight: IMAGE_TIP_HEIGHT },
  );
  return (
    <span className="act-text act-image" {...tip.triggerProps}>
      {it.text}
      <span className="act-image-badge">
        <FileImageIcon />
      </span>
      {tip.tip}
    </span>
  );
}

export function ActItem({ it }: { it: ActivityItem }): React.ReactElement {
  const Icon = ICON[it.kind];
  return (
    <div className={`act ${it.kind} ${it.error ? 'error' : ''}`}>
      <span className={`act-icon ${it.kind === 'text' ? 'strong' : ''}`}>{Icon ? <Icon /> : '·'}</span>
      <div className="act-body">
        {it.kind === 'tool' && <span className="act-tool">{it.tool}</span>}
        {/* agent prose (text) is Markdown; tool names + raw tool output stay literal */}
        {it.kind === 'text' ? (
          <div className="act-text act-md">
            <Markdown source={it.text} />
          </div>
        ) : it.image ? (
          <ActImagePath it={it} />
        ) : (
          <span className="act-text">{it.text}</span>
        )}
      </div>
      {it.ts ? <span className="act-time">{fmtTime(it.ts)}</span> : null}
    </div>
  );
}

// The contents of one elevated-thought card: the same thought (prose) rendering
// as ActItem's 'text' branch — strong icon, Markdown body, timestamp — but bare
// (no .act row chrome), so the .thought-card wrapper owns the card look.
function ThoughtCard({ it }: { it: ActivityItem }): React.ReactElement {
  return (
    <>
      <span className="act-icon strong">
        <ThoughtIcon />
      </span>
      <div className="act-body">
        <div className="act-text act-md">
          <Markdown source={it.text} />
        </div>
      </div>
      {it.ts ? <span className="act-time">{fmtTime(it.ts)}</span> : null}
    </>
  );
}

// How fast the dot that delivers a step travels, in px/ms. Routes vary in length
// (see connector-path.ts), so the dot's duration is derived per route rather than
// fixed — otherwise the same 380ms would walk it down a short line and fling it
// round a long one. This works out at roughly 270–540ms across the band.
const DOT_SPEED = 0.22;

// The line linking the working node to the peek box below it — one accent stroke
// off the bottom of the agent's node, wandering through the gutter and entering
// the peek box's left edge, so the box reads as hanging off the node rather than
// floating loose beside the rail. Its shape is generated per turn
// (`connectorPath`), drawn on when the box appears, and then run by one dot per
// arriving step.
//
// `dots` holds one entry per newly-arrived step still mid-travel — each gets its
// own dot element (keyed on its id), so a step landing while an earlier dot is
// still en route doesn't cut that one off: both play out side by side on the same
// route instead of the new one replacing it. A dot removes itself (via `onDone`)
// once its one-shot travel finishes.
//
// Dots are withheld until the line itself has finished being drawn (the `drawn`
// gate, flipped by the stroke animation's own animationend rather than by a
// duration duplicated from the CSS), so the first step's dot never sets off along
// a line that isn't there yet — ids queued in `dots` meanwhile all render once the
// gate opens. Under reduced motion neither animation runs: the line is simply
// there (see .connector-line) and the dots stay display:none.
//
// `draw` says whether this route gets its draw-on at all: it's for the box
// *appearing*, so switching to a request whose agent is already mid-turn finds
// the line simply there, the same way the peek box itself skips its resize
// (ActivityPeek's `settled`). Read once per mount, since the flag flips true
// right after the backfill paints and this instance's answer shouldn't change
// under it; a later turn remounts the connector (see the `key`) and that mount
// reads a true flag, so live starts still draw.
function ActivityConnector({
  route,
  dots,
  onDotDone,
  draw,
}: {
  route: Route;
  dots: number[];
  onDotDone: (id: number) => void;
  draw: boolean;
}): React.ReactElement {
  const [drawOn] = useState(draw);
  const [drawn, setDrawn] = useState(!draw);
  return (
    <div
      className="activity-connector"
      aria-hidden="true"
      style={
        {
          '--connector-travel': `${Math.round(route.length / DOT_SPEED)}ms`,
          width: VIEW.w,
          height: VIEW.h,
        } as React.CSSProperties
      }
    >
      {/* sized from the generator's own room rather than from a number in the
          stylesheet, so opening that box up can't leave the <svg> clipping it */}
      <svg width={VIEW.w} height={VIEW.h} viewBox={`0 0 ${VIEW.w} ${VIEW.h}`} fill="none">
        {/* pathLength normalises every route to 100 units so one dash pair in
            CSS draws them all, however long the route actually is */}
        <path
          className={`connector-line ${drawOn ? '' : 'no-anim'}`}
          d={route.d}
          pathLength={100}
          onAnimationEnd={() => setDrawn(true)}
        />
      </svg>
      {drawn &&
        dots.map((id) => (
          <span
            key={id}
            className="connector-dot"
            style={{ offsetPath: `path('${route.d}')` }}
            onAnimationEnd={() => onDotDone(id)}
          />
        ))}
    </div>
  );
}

// The single most-recent thought (agent prose), pinned in its own card at the
// top of the peek box. When a newer thought arrives it flip-replaces the
// previous one: the outgoing card flips out (rotateX away, then held edge-on)
// while the incoming card flips in behind it, like a flip-board tile turning
// over. Only the latest thought is ever shown here — the older steps keep
// flowing (minus their thoughts) in the peek body below.
function ElevatedThought({ it, id }: { it: ActivityItem; id: number }): React.ReactElement {
  // `id` is the thought's absolute index in the activity stream, so it changes
  // only when a genuinely newer thought appears (not on unrelated re-renders).
  const [shown, setShown] = useState({ it, id });
  const [prev, setPrev] = useState<{ it: ActivityItem; id: number } | null>(null);

  useEffect(() => {
    if (id === shown.id) return;
    // A newer thought arrived. Under reduced motion just swap it in; otherwise
    // keep the current one around as the outgoing card so both play the flip.
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    if (!reduce) setPrev(shown);
    setShown({ it, id });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  return (
    <div className="elevated-thought">
      {prev && (
        <div className="thought-card flip-out" key={`out-${prev.id}`} aria-hidden>
          <ThoughtCard it={prev.it} />
        </div>
      )}
      <div
        className={`thought-card ${prev ? 'flip-in' : ''}`}
        key={`in-${shown.id}`}
        // Clear the outgoing card once the incoming flip-in finishes (it's the
        // last of the two animations to end). Guard against bubbled child
        // animationend events so only this card's own flip clears it.
        onAnimationEnd={(e) => {
          if (e.currentTarget === e.target) setPrev(null);
        }}
      >
        <ThoughtCard it={shown.it} />
      </div>
    </div>
  );
}

// The tokens/cost/step-count readout shared by every activity header — the
// two collapsed boxes (below) and the expanded sheet (ActivitySheet), so
// opening a box shows literally the same head content, just bigger.
//
// The trailing chevron/close glyph is one fixed-size slot (.chev-close) that
// both variants render identically, down to the element type — the close
// glyph is always a <span role="button">, never a real <button> (this sits
// inside the collapsed boxes' own outer <button>, and nested buttons break
// HTML parsing), and deliberately never swaps tags between variants either:
// React only replaces a DOM node's props when the type stays the same, so
// switching tags (e.g. span -> button) here would force a fresh mount with
// no prior frame to transition from — the crossfade/rotate this is all for
// would just snap. Same element, same slot, same size in both variants — so
// switching never shifts the stats before it — and ActivitySheet drives
// `variant` one frame after mount (see its `morphed` state) so the
// crossfade/rotate between the two glyphs (see .chev-close in CSS) actually
// plays instead of snapping.
// Hover tooltip for the "N tokens" stat, breaking the headline number down
// into the raw usage figures it's derived from. Portaled to <body> (the peek
// boxes/sheet header clip overflow) and pointer-events:none so it never
// itself becomes a hover/click target — it just follows the trigger.
function TokenTooltip({
  tokens,
  cacheRead,
  input,
  output,
  cacheCreation,
}: {
  tokens: number;
  cacheRead: number;
  input: number;
  output: number;
  cacheCreation: number;
}): React.ReactElement {
  const tip = useHoverTip(
    <dl>
      <dt>Input</dt>
      <dd>{fmtTokens(input)}</dd>
      <dt>Output</dt>
      <dd>{fmtTokens(output)}</dd>
      <dt>Cache creation</dt>
      <dd>{fmtTokens(cacheCreation)}</dd>
      <dt>Cache read</dt>
      <dd>{fmtTokens(cacheRead)}</dd>
      <dt>Total (excl. cache read)</dt>
      <dd>{fmtTokens(tokens)}</dd>
    </dl>,
    { placement: 'below', className: 'hover-tip-metrics hover-tip-token' },
  );

  // The token stat is underlined (on hover shows detailed stats), but if we concat
  // the string inline we get two fragments with their own dotted underline rendering.
  // This causes the midpoints to have two connected dots, forming a short line.
  // Concatting outside of JSX fixes this.
  const tokenStat = `${fmtTokens(tokens)} tokens`;

  return (
    <span className="peek-stat token-stat" {...tip.triggerProps}>
      {tokenStat}
      {tip.tip}
    </span>
  );
}

function ActivityStats({
  tokens,
  cached,
  input,
  output,
  cacheCreation,
  cost,
  count,
  variant = 'chevron',
  onClose,
}: {
  tokens: number;
  cached?: number;
  input?: number;
  output?: number;
  cacheCreation?: number;
  cost: number;
  count: number;
  variant?: 'chevron' | 'close';
  onClose?: () => void;
}): React.ReactElement {
  return (
    <>
      {tokens > 0 && (
        <TokenTooltip
          tokens={tokens}
          cacheRead={cached ?? 0}
          input={input ?? 0}
          output={output ?? 0}
          cacheCreation={cacheCreation ?? 0}
        />
      )}
      {cost > 0 && (
        <span className="peek-stat" title="Cost">
          {fmtCost(cost)}
        </span>
      )}
      {count > 0 && (
        <>
          {`${count} step${count === 1 ? '' : 's'}`}
          <span className={`chev-close ${variant}`}>
            <span className="chev-glyph" aria-hidden>
              ›
            </span>
            <span
              className="close-glyph"
              role={variant === 'close' ? 'button' : undefined}
              tabIndex={variant === 'close' ? 0 : -1}
              aria-hidden={variant === 'chevron' || undefined}
              aria-label={variant === 'close' ? 'Close' : undefined}
              title={variant === 'close' ? 'Close activity' : undefined}
              onClick={variant === 'close' ? onClose : undefined}
              onKeyDown={
                variant === 'close'
                  ? (e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onClose?.();
                      }
                    }
                  : undefined
              }
            >
              ✕
            </span>
          </span>
        </>
      )}
    </>
  );
}

// The agent's node + one-line label + stats readout, rendered as a compact
// GitHub-style timeline row like a rebase action (see RequestDetail's
// TimelineAction) rather than a bordered card: an orange agent node on the
// conversation rail, the description on the left, and the tokens/cost/step
// stats on the right. Clicking the row opens the activity side sheet. The live
// variant (ActivityPeek below) reuses this row and adds a peek box under it.
function ActivityRow({
  label,
  spin = false,
  tokens = 0,
  cached = 0,
  input = 0,
  output = 0,
  cacheCreation = 0,
  cost = 0,
  count,
  onOpen,
}: {
  label: React.ReactNode;
  spin?: boolean;
  tokens?: number;
  cached?: number;
  input?: number;
  output?: number;
  cacheCreation?: number;
  cost?: number;
  count: number;
  onOpen?: () => void;
}): React.ReactElement {
  return (
    <button className="activity-action" onClick={onOpen}>
      {/* the node holds the loading indicator while the turn is running, and
          the agent face once it's done */}
      <span className="activity-action-node" aria-hidden="true">
        {spin ? <span className="spinner" /> : <AgentIcon />}
      </span>
      <span className="activity-action-main">
        <span className="activity-action-label">{label}</span>
        <span className="peek-open">
          <ActivityStats
            tokens={tokens}
            cached={cached}
            input={input}
            output={output}
            cacheCreation={cacheCreation}
            cost={cost}
            count={count}
          />
        </span>
      </span>
    </button>
  );
}

// Human-friendly turn duration ("31 seconds", "5 minutes"), the dominant unit
// only — matches how the request asked for it to read. Returns '' for a
// non-positive/unknown duration so the label falls back to plain "worked".
export function fmtDuration(ms?: number): string {
  if (!ms || ms <= 0) return '';
  const s = Math.round(ms / 1000);
  if (s < 1) return '';
  if (s < 60) return `${s} second${s === 1 ? '' : 's'}`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'}`;
  const h = Math.round(m / 60);
  return `${h} hour${h === 1 ? '' : 's'}`;
}

// The "Agent worked [for <duration>]" label, with only "Agent" bold and the
// rest normal weight (see .activity-action-note). Shared by the collapsed row
// and the expanded sheet header so both read identically.
export function WorkedLabel({ durationMs }: { durationMs?: number }): React.ReactElement {
  const dur = fmtDuration(durationMs);
  // The leading space is a non-breaking one: the collapsed row lays the label
  // out as an inline-flex container, which trims a normal leading text space
  // between its two children (it survives fine in the inline sheet header too).
  return (
    <>
      <strong>Agent</strong>
      <span className="activity-action-note">{dur ? ` worked for ${dur}` : ' worked'}</span>
    </>
  );
}

// A completed turn's activity: just the timeline row ("Agent worked") — a
// finished turn has no "latest steps" to preview, so no peek box. Clicking
// opens the activity side sheet.
export function TurnActivity({
  items,
  durationMs = 0,
  tokens = 0,
  cached = 0,
  input = 0,
  output = 0,
  cacheCreation = 0,
  cost = 0,
  activityKey,
  onOpen,
}: {
  items: ActivityItem[];
  durationMs?: number;
  tokens?: number;
  cached?: number;
  input?: number;
  output?: number;
  cacheCreation?: number;
  cost?: number;
  // Identifies this row so the expanding sheet can find it as its morph anchor.
  activityKey?: string;
  onOpen?: () => void;
}): React.ReactElement | null {
  if (items.length === 0) return null;
  return (
    <div className="activity-live" data-activity-key={activityKey}>
      <ActivityRow
        label={<WorkedLabel durationMs={durationMs} />}
        tokens={tokens}
        cached={cached}
        input={input}
        output={output}
        cacheCreation={cacheCreation}
        cost={cost}
        count={items.length}
        onOpen={onOpen}
      />
    </div>
  );
}

// The in-progress turn: the live timeline row ("Agent is working…") plus a peek
// box under it, in the same orange box style, previewing the most recent steps.
// Clicking either opens the full sheet.
export function ActivityPeek({
  items,
  status,
  spin,
  buildLog = '',
  tokens = 0,
  cached = 0,
  input = 0,
  output = 0,
  cacheCreation = 0,
  cost = 0,
  settled = true,
  activityKey,
  onOpen,
}: {
  items: ActivityItem[];
  status: string;
  spin: boolean;
  // The image build the turn is waiting on, if it is waiting on one
  // (useImageBuildLog): shown under the row in place of the steps there aren't
  // any of yet, so "Building podman container…" says what the build is doing.
  buildLog?: string;
  tokens?: number;
  cached?: number;
  input?: number;
  output?: number;
  cacheCreation?: number;
  cost?: number;
  // false until the initial backfill has painted; while false the peek box's
  // resize is not animated, so opening a task doesn't animate the box height.
  settled?: boolean;
  // Identifies this block so the expanding sheet can find it as its morph anchor.
  activityKey?: string;
  onOpen: () => void;
}): React.ReactElement {
  // The latest thought (agent prose) is lifted out and pinned at the top of the
  // box (see ElevatedThought); the remaining steps flow below it, so thoughts
  // aren't shown twice. Track each surviving step's absolute index so it keeps a
  // stable key as the 7-item window slides — only a genuinely new step mounts
  // fresh and plays the entrance animation.
  let lastThoughtIdx = -1;
  for (let i = 0; i < items.length; i++) if (items[i].kind === 'text') lastThoughtIdx = i;
  const rest = items.map((it, i) => ({ it, i })).filter(({ it }) => it.kind !== 'text');
  const tail = rest.slice(-7);

  // Fire one connector dot per newly-arrived step — but only after the initial
  // backfill has settled, so opening a task mid-turn doesn't replay the dot for
  // every step that was already there. Dots accumulate rather than replace each
  // other so a step landing mid-travel gets its own dot alongside the one still
  // in flight (see ActivityConnector); each removes itself from the list when
  // its animation ends.
  const [dots, setDots] = useState<number[]>([]);
  const nextDotId = useRef(0);
  const prevLen = useRef(items.length);
  useEffect(() => {
    if (settled && items.length > prevLen.current) {
      const added = items.length - prevLen.current;
      const newDots = Array.from({ length: added }, () => nextDotId.current++);
      setDots((d) => [...d, ...newDots]);
    }
    prevLen.current = items.length;
  }, [items.length, settled]);
  const onDotDone = (id: number): void => setDots((d) => d.filter((x) => x !== id));

  // The connector's route, generated for this turn (see connectorPath) — the last
  // step that named a turn is this one's. Keying the connector on it remounts the
  // line when the agent starts working again, which is what replays the draw-on
  // with the newly generated shape (and resets its dot gate). Memoised so an
  // unrelated re-render doesn't re-run the generator for a route it already has.
  let turn: string | undefined;
  for (let i = items.length - 1; i >= 0 && !turn; i--) turn = items[i].turn;
  const route = useMemo(() => connectorPath(turn), [turn]);

  return (
    <div className="activity-live" data-activity-key={activityKey}>
      <ActivityRow
        label={status}
        spin={spin}
        tokens={tokens}
        cached={cached}
        input={input}
        output={output}
        cacheCreation={cacheCreation}
        cost={cost}
        count={items.length}
        onOpen={onOpen}
      />
      {/* Before the agent is engaged there are no steps, and the one wait long
          enough to need saying more than "Building podman container…" is the
          build itself — so it gets the row's box, printing as it goes. */}
      {buildLog && (
        <BuildLog text={buildLog} className="activity-build-log" label="Container image build log" />
      )}
      {/* Only shown once there are steps to peek at — states with no activity
          (building the image, launching, paused) show just the row above. */}
      {(lastThoughtIdx >= 0 || tail.length > 0) && (
        <>
          <ActivityConnector
            key={route.d}
            route={route}
            dots={dots}
            onDotDone={onDotDone}
            draw={settled}
          />
          <button className="activity-peek-box" onClick={onOpen}>
            {lastThoughtIdx >= 0 && <ElevatedThought it={items[lastThoughtIdx]} id={lastThoughtIdx} />}
            {tail.length > 0 && (
              <div className={`peek-body ${settled ? '' : 'no-anim'}`}>
                {tail.map(({ it, i }) => (
                  <ActItem key={i} it={it} />
                ))}
              </div>
            )}
          </button>
        </>
      )}
    </div>
  );
}

// Geometry the expanded sheet morphs between, expressed in the fixed element's
// own coordinate space (see fixedOrigin / measure below).
type Rect = { top: number; left: number; width: number; height: number };

// Margin on all four sides of the expanded state — top (below the sticky
// header), bottom and both sides (inset from the conversation column) — so
// the box reads as a card floating over the conversation rather than a full
// bleed panel: the timeline keeps peeking out around its edges. Matches
// .convo-timeline's own `gap` so it feels like the same rhythm as the space
// between comments, not a new/different margin. A constant (rather than
// relying on the header's own trailing margin for the top gap) is what keeps
// the top gap consistent whether the header is fully expanded or scrolled
// down to its compact form — the header's internal margins shrink toward 0
// with scroll (see .detail-sticky .req-tabs), so anchoring flush against its
// box would leave a comfortable gap unscrolled but hug it with none once
// compact.
const SHEET_MARGIN = 14;
const SHEET_DUR = 320; // ms — morph duration (also the close-unmount delay)
const MORPH_PROPS = ['top', 'left', 'width', 'height', 'border-radius'];
const MORPH_TRANSITION = MORPH_PROPS.map((p) => `${p} ${SHEET_DUR}ms var(--m3-emphasized)`).join(', ');

const applyRect = (el: HTMLElement, r: Rect): void => {
  el.style.top = `${r.top}px`;
  el.style.left = `${r.left}px`;
  el.style.width = `${r.width}px`;
  el.style.height = `${r.height}px`;
};

// The opened activity: the clicked box itself grows (M3 container transform) to
// fill the conversation's scroll viewport below the sticky header, with a scrim
// dimming everything else. `activityKey` names the inline box this expands from
// (its `data-activity-key`), so open plays as that exact box enlarging and close
// as it shrinking back. Follows new steps down unless the user scrolled away.
export function ActivitySheet({
  items,
  activityKey,
  head,
  onClose,
}: {
  items: ActivityItem[];
  activityKey: string;
  // Mirrors the collapsed box's own head (see TurnActivity/ActivityPeek above)
  // so the expanded sheet reads as literally the same header, just bigger —
  // same label/spinner and the same tokens/cost/step-count readout.
  head: {
    label: React.ReactNode;
    spin: boolean;
    tokens: number;
    cached: number;
    input: number;
    output: number;
    cacheCreation: number;
    cost: number;
  };
  onClose: () => void;
}): React.ReactElement {
  const sheetRef = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const feedRef = useRef<HTMLDivElement>(null);
  const atBottomRef = useRef(true);
  const [closing, setClosing] = useState(false);
  const closingRef = useRef(false);
  // Starts false (chevron look — the first paint matches the anchor box it's
  // replacing) and flips true in the same rAF that kicks off the rect's grow
  // morph below, so the chevron-into-close crossfade (.chev-close in CSS)
  // plays in lockstep with the box growing; flips back to false the instant
  // closing starts, so it un-morphs back to a chevron as the box shrinks.
  const [morphed, setMorphed] = useState(false);
  // True for the duration of the grow morph (see the open effect below) as
  // well as the whole shrink-back (`closing`, below): while the box's own
  // height is being driven imperatively through a range of sizes, the feed's
  // real scrollbar (.activity-feed's own overflow-y) would otherwise flash
  // into view every time the shrinking/growing height dips below the feed's
  // content height. Suppressed via .activity-sheet.opening/.closing in CSS.
  const [opening, setOpening] = useState(true);
  // The inline box this expanded from — hidden (space kept) while open so it
  // reads as that exact box lifting out and growing, with no duplicate left
  // behind; restored on unmount (the reverse morph lands back on it).
  const anchorElRef = useRef<HTMLElement | null>(null);

  // The viewport-coord origin of a position:fixed child of this sheet's parent.
  // Usually (0,0) — but if some ancestor (a transform, filter, or `contain`)
  // becomes the containing block for fixed descendants, it isn't, so probe it
  // rather than assume. All the rects below are then expressed relative to this
  // origin so the box lands in the right place either way.
  const fixedOrigin = (ref: HTMLElement): { x: number; y: number } => {
    const probe = document.createElement('div');
    probe.style.cssText =
      'position:fixed;top:0;left:0;width:0;height:0;visibility:hidden;pointer-events:none';
    (ref.parentElement ?? document.body).appendChild(probe);
    const r = probe.getBoundingClientRect();
    probe.remove();
    return { x: r.left, y: r.top };
  };

  const findAnchor = (scroller: HTMLElement): HTMLElement | null =>
    scroller.querySelector(`[data-activity-key="${CSS.escape(activityKey)}"]`);

  // Geometry the box morphs between, in the fixed element's own coord space.
  // The expanded target fills the conversation's scroll viewport vertically —
  // starting a margin below the sticky header's *current* bottom (the header
  // shrinks with scroll, so this honors the reduced viewport it carves out)
  // down to a bottom margin — and horizontally insets from the conversation
  // column (.convo-timeline, the comments' max-width) by that same margin, so
  // it reads as a card floating over the conversation with the messages'
  // shape still peeking out around it, rather than a full-bleed panel flush
  // with their edges. The anchor is the clicked inline box's live rect.
  const measure = (): { anchor: Rect; target: Rect } | null => {
    const sheet = sheetRef.current;
    const scroller = sheet?.closest('.detail') as HTMLElement | null;
    if (!sheet || !scroller) return null;
    const o = fixedOrigin(sheet);
    const dr = scroller.getBoundingClientRect();
    const sticky = scroller.querySelector('.detail-sticky') as HTMLElement | null;
    const stickyBottom = sticky ? sticky.getBoundingClientRect().bottom : dr.top;
    const top = stickyBottom + SHEET_MARGIN;
    const col = scroller.querySelector('.convo-timeline') as HTMLElement | null;
    const cr = col?.getBoundingClientRect();
    const target: Rect = {
      top: top - o.y,
      left: (cr ? cr.left : dr.left) + SHEET_MARGIN - o.x,
      width: (cr ? cr.width : scroller.clientWidth) - 2 * SHEET_MARGIN,
      height: dr.bottom - SHEET_MARGIN - top,
    };
    const anchorEl = findAnchor(scroller);
    if (!anchorEl) return { anchor: target, target };
    const ar = anchorEl.getBoundingClientRect();
    const anchor: Rect = {
      top: ar.top - o.y,
      left: ar.left - o.x,
      width: ar.width,
      height: ar.height,
    };
    return { anchor, target };
  };

  const reduce =
    typeof window !== 'undefined' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Open: start the sheet exactly over the inline box, then (next frame) morph
  // it to the expanded rect so it reads as that same box enlarging.
  useLayoutEffect(() => {
    const sheet = sheetRef.current;
    const scroller = sheet?.closest('.detail') as HTMLElement | null;
    const m = measure();
    if (!sheet || !m) return;
    // Hide the inline box (keeping its layout space) so the overlay reads as
    // that same box moving/growing rather than a copy floating over it.
    if (scroller) {
      anchorElRef.current = findAnchor(scroller);
      if (anchorElRef.current) anchorElRef.current.style.visibility = 'hidden';
    }
    if (reduce) {
      applyRect(sheet, m.target);
      sheet.style.borderRadius = '12px';
      setMorphed(true);
      setOpening(false);
      return;
    }
    sheet.style.transition = 'none';
    sheet.style.borderRadius = '10px';
    applyRect(sheet, m.anchor);
    // force the start rect to commit before flipping to the target
    void sheet.offsetWidth;
    const id = requestAnimationFrame(() => {
      sheet.style.transition = MORPH_TRANSITION;
      sheet.style.borderRadius = '12px';
      applyRect(sheet, m.target);
      setMorphed(true);
    });
    const t = setTimeout(() => setOpening(false), SHEET_DUR);
    return () => {
      cancelAnimationFrame(id);
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Play the reverse morph (shrink back onto the — possibly moved — inline box),
  // then unmount.
  const requestClose = (): void => {
    if (closingRef.current) return;
    closingRef.current = true;
    setClosing(true);
    setMorphed(false);
    const sheet = sheetRef.current;
    const m = measure();
    if (sheet && m && !reduce) {
      sheet.style.transition = MORPH_TRANSITION;
      sheet.style.borderRadius = '10px';
      applyRect(sheet, m.anchor);
    }
    setTimeout(onClose, reduce ? 0 : SHEET_DUR);
  };

  const handleScroll = (): void => {
    const el = feedRef.current;
    if (!el) return;
    atBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 4;
  };

  // Only follow new steps down if the user hasn't scrolled away from the
  // bottom; scrolling back to the bottom resumes auto-follow. Set scrollTop
  // directly (rather than scrollIntoView on a sentinel) so it always lands
  // exactly at scrollHeight — no gap for the next scroll event to read as
  // "not at bottom" and prematurely stop following.
  useEffect(() => {
    const el = feedRef.current;
    if (el && atBottomRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [items.length]);

  // Freeze the main content: block wheel/touch scroll anywhere except inside
  // the activity feed, so only the opened detail scrolls — the scrim already
  // covers the whole window (its fixed positioning isn't actually constrained
  // to the .detail pane despite living inside it, at least in Chromium as
  // shipped here), so this closes off the pointer routes.
  useEffect(() => {
    const bd = backdropRef.current;
    if (!bd) return;
    const block = (e: Event): void => {
      if (!(e.target as HTMLElement).closest('.activity-feed')) e.preventDefault();
    };
    bd.addEventListener('wheel', block, { passive: false });
    bd.addEventListener('touchmove', block, { passive: false });
    return () => {
      bd.removeEventListener('wheel', block);
      bd.removeEventListener('touchmove', block);
    };
  }, []);

  // The keyboard bypasses the scrim entirely: a native Space/PageDown/arrow on
  // whatever still has focus scrolls it regardless, and this app's own global
  // shortcuts (j/k etc., wired at the window level in App.tsx for the request
  // list) don't know a sheet is open on top of them. Catch every key in the
  // capture phase — before it can reach either of those — and stop it there,
  // except Escape (closes the sheet) and anything actually aimed at the feed.
  useEffect(() => {
    const SCROLL_KEYS = new Set([
      ' ', 'PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
    ]);
    const onKey = (e: KeyboardEvent): void => {
      if ((e.target as HTMLElement)?.closest('.activity-feed')) return;
      if (e.key === 'Escape') {
        requestClose();
        return;
      }
      e.stopPropagation();
      if (SCROLL_KEYS.has(e.key)) e.preventDefault();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Restore the inline box when the sheet goes away — the reverse morph has
  // landed back on its spot, so revealing it hands off seamlessly. Runs for
  // any unmount (close morph, or the sheet key coalescing to null), so the box
  // is never left permanently hidden.
  useEffect(() => {
    return () => {
      if (anchorElRef.current) anchorElRef.current.style.visibility = '';
    };
  }, []);

  // Keep the expanded box aligned to the pane if the window resizes while open.
  useEffect(() => {
    const onResize = (): void => {
      const sheet = sheetRef.current;
      const m = measure();
      if (sheet && m && !closingRef.current) applyRect(sheet, m.target);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    // No `onEscape`: this sheet doesn't hold the focus, it swallows the keyboard
    // at the window instead (see the capture-phase handler above, and
    // design/overlay-focus.md for why it's the next one to convert).
    <Backdrop
      className="sheet-backdrop activity-scrim"
      closing={closing}
      ref={backdropRef}
      onDismiss={requestClose}
    >
      <aside
        ref={sheetRef}
        className={`activity-sheet ${opening ? 'opening' : ''} ${closing ? 'closing' : ''}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="activity-head">
          <span>
            {head.spin && <span className="spinner" />} {head.label}
          </span>
          <span className="peek-open">
            <ActivityStats
              tokens={head.tokens}
              cached={head.cached}
              input={head.input}
              output={head.output}
              cacheCreation={head.cacheCreation}
              cost={head.cost}
              count={items.length}
              variant={morphed ? 'close' : 'chevron'}
              onClose={requestClose}
            />
          </span>
        </div>
        <div className="activity-feed" ref={feedRef} onScroll={handleScroll}>
          {items.map((it, i) => (
            <ActItem key={i} it={it} />
          ))}
        </div>
      </aside>
    </Backdrop>
  );
}
