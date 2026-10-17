import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  BUILD_ROUTE,
  VIEW,
  connectorPath,
  polylineLength,
  samplePath,
  type Pt,
  type Route,
} from './connector-path';
import type { ActivityItem, AgentThinking, TaskDisplay, TaskImageBuild } from './env';
import { Markdown } from './markdown';
import {
  ThoughtIcon,
  ToolActivityIcon,
  ResultActivityIcon,
  DoneActivityIcon,
  AgentIcon,
  BuildCog,
  FileImageIcon,
} from './icons';
import { BuildLog } from './build-log';
import Backdrop from './backdrop';
import { useBackdropScrollBlock } from './scroll-block';
import { useHoverTip } from './hover-tip';
import ImageModal from './ImageModal';
import { DisplayPlayer } from './display-video';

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
// result carrying the picture the model was shown (orchestrator activity.ts for
// a Claude turn, codex-session.ts for a Codex one; either way the bytes are kept
// in the request's workspace and `image` is stamped on that result). The picture belongs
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
        // (event-stream.ts), so this feed may have a hole in it — re-read it from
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
      // (event-stream.ts) and this one is droppable, so re-read the tail rather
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

// The reasoning phase the running turn is in: `tokens` is how many the model
// has thought so far on the step it is about to take, or null from a CLI that
// reports the phase but not its size (Codex). `turn` is the turn it belongs
// to, as an activity item's is: what the peek box seeds the turn's connector
// from before any step has named it.
export type Thinking = { turn: string; tokens: number | null };

// The reasoning phase the running turn is in, while it is in one, or null.
// Fed by 'agent:thinking' events (the orchestrator's runTurn), which nothing
// persists: a request opened mid-thought shows the phase from the next
// estimate on, at most a second later. The step the thought produces ends it,
// the same step that replaces the pending row in the feed (ThinkingRow), and
// so does the turn ending, which covers a process that died mid-thought.
export function useThinking(taskId: string, running: boolean): Thinking | null {
  const [thinking, setThinking] = useState<Thinking | null>(null);
  useEffect(() => {
    setThinking(null);
    if (!running) return;
    return window.api.onEvent(({ name, data }) => {
      if (data?.taskId !== taskId) return;
      if (name === 'agent:thinking') {
        const { turn, tokens } = data as AgentThinking;
        setThinking({ turn, tokens });
      } else if (name === 'agent:activity') setThinking(null);
    });
  }, [taskId, running]);
  return thinking;
}

// The agent display's newest frame while the turn runs, as a `data:` URL, or
// null while the screen is blank, the setting is off or no turn is running.
// Seeded from the orchestrator, because a screen that stops changing sends no
// more 'task:display' events, and then followed through them. `seeded` says
// the frame came from that first read rather than from an event, i.e. the
// display was already showing before this view opened, so the peek box does
// not play its arrival (PeekImages).
export function useDisplayFrame(taskId: string, running: boolean): { frame: string | null; seeded: boolean } {
  const [display, setDisplay] = useState<{ frame: string | null; seeded: boolean }>({ frame: null, seeded: false });
  useEffect(() => {
    setDisplay({ frame: null, seeded: false });
    if (!running) return;
    let alive = true;
    const seed = (): void => {
      Promise.resolve(window.api.taskDisplayFrame?.(taskId))
        .then((r) => alive && setDisplay({ frame: r?.frame ?? null, seeded: true }))
        .catch(() => {});
    };
    seed();
    const off = window.api.onEvent(({ name, data }) => {
      const d = data as TaskDisplay;
      if (name === 'task:display' && d.taskId === taskId) setDisplay({ frame: d.frame, seeded: false });
      // 'task:display' is droppable (event-stream.ts), so re-read the frame
      // rather than keep showing one that may be stale.
      else if (name === 'stream:dropped') seed();
    });
    return () => {
      alive = false;
      off();
    };
  }, [taskId, running]);
  return display;
}

// What each picture turned out to measure, learned from the first <img> that
// loaded it and kept for every later hover of it (the tip's placement depends on
// the shape, and re-deciding it a frame late once per app run is enough). The
// URL is content-addressed (attachment://act/<task>/<hash>.png), so it can't go
// stale under the key.
const pictureSizes = new Map<string, { width: number; height: number }>();

// The path of a step whose picture we have (see mergeImageReads): the path
// itself, a glyph saying there is something behind it, and the picture on hover.
// The <img> only exists while the tip is up, so a feed full of image reads costs
// nothing until one is actually hovered.
//
// The picture takes whichever side of the glyph the window has most room on —
// beside it, above it or below it, never over the feed to its left — and is
// centered on the glyph there, so it reads as belonging to that step
// (`placement: 'best-side'`). Under the row, which is where it started, it was
// both small and wherever the row happened to be.
function ActImagePath({ it }: { it: ActivityItem }): React.ReactElement {
  const src = it.image ?? '';
  const [size, setSize] = useState(() => pictureSizes.get(src) ?? null);
  const tip = useHoverTip<HTMLSpanElement, HTMLSpanElement>(
    <img
      className="act-image-shot"
      src={it.image}
      alt={it.text || 'the image the agent read'}
      onLoad={(e) => {
        const { naturalWidth: width, naturalHeight: height } = e.currentTarget;
        pictureSizes.set(src, { width, height });
        setSize((known) => (known?.width === width && known.height === height ? known : { width, height }));
      }}
    />,
    { placement: 'best-side', className: 'hover-tip-image', contentSize: size },
  );
  return (
    <span className="act-text act-image" {...tip.triggerProps}>
      {it.text}
      {/* the tip is placed off the glyph rather than off the whole path: it is
          the mark saying this step has a picture, and a path is as long as it is */}
      <span className="act-image-badge" ref={tip.anchorRef}>
        <FileImageIcon />
      </span>
      {tip.tip}
    </span>
  );
}

export function ActItem({
  it,
  history = false,
}: {
  it: ActivityItem;
  // A step that was already there when this feed mounted, rather than one that
  // has just arrived in it: it doesn't play .act's `m3-act-in` arrival
  // animation. Reading a turn's history back is not a few hundred steps
  // arriving at once — and a few hundred concurrent animations is what was
  // starving the open morph's own frames (measured over an 800-step turn: 74ms
  // of style recalc across the open, against 31ms without them).
  history?: boolean;
}): React.ReactElement {
  const Icon = ICON[it.kind];
  return (
    <div className={`act ${it.kind} ${it.error ? 'error' : ''} ${history ? 'no-anim' : ''}`}>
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

// The tail of a live feed while the model reasons before its next step: the
// row that step does not have yet, with the running size of the thought right
// after the word (none from a CLI that reports the phase but not its size). A
// row in the feed rather than a change of the status above it: the row above
// keeps saying the agent is working, which it is, and the feed shows what the
// work is at this moment, as it does for a step. It stays until the step the
// thought produces lands, which is what replaces it (useThinking).
export function ThinkingRow({ thinking }: { thinking: Thinking }): React.ReactElement {
  return (
    <div className="act thinking">
      <span className="act-icon">
        <ThoughtIcon />
      </span>
      <div className="act-body">
        <span className="act-text">Thinking…</span>
        {thinking.tokens !== null && (
          <span className="act-thinking-count">{thinking.tokens.toLocaleString()} tokens</span>
        )}
      </div>
    </div>
  );
}

// The contents of one elevated-thought card: the same thought (prose) rendering
// as ActItem's 'text' branch — strong icon, Markdown body, timestamp — but bare
// (no .act row chrome), so the .thought-card wrapper owns the card look. The
// whole thought is rendered, but the card shows at most its first two lines
// (.thought-card .act-md .md in styles.css caps it); a thought is as long as the
// agent's prose happens to be, and the feed the box opens into is where all of
// it can be read.
// `icon: false` leaves out the thought's glyph, for an ActivityCard, which
// shows its loader beside the thought instead.
function ThoughtCard({ it, icon = true }: { it: ActivityItem; icon?: boolean }): React.ReactElement {
  return (
    <>
      {icon && (
        <span className="act-icon strong">
          <ThoughtIcon />
        </span>
      )}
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
// arriving step. The expanded sheet (ActivitySheet) renders one too — its layout
// keeps the collapsed entry's geometry, so the same route holds there unchanged.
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
// *appearing*, so opening a request whose agent is already mid-turn finds the
// line simply there, the same way the peek box itself skips its resize (see
// ActivityPeek's `appearing`, which is what decides this). Read once per mount,
// since the caller's answer changes as soon as this has painted and this
// instance's shouldn't change under it; a later turn remounts the connector (see
// the `key`) and that mount reads a true flag, so live starts still draw.
function ActivityConnector({
  route,
  dots,
  onDotDone,
  draw,
  dashed = false,
  retract = false,
  view = VIEW,
  top = 0,
}: {
  route: Route;
  dots: number[];
  onDotDone: (id: number) => void;
  draw: boolean;
  // Break the stroke into dashes — the fixed elbow a build gets (BUILD_ROUTE),
  // as against the generated squiggle the agent's own steps get. The dashes are
  // a *mask* over the same one stroke (.connector-dashes) rather than its own
  // dash pattern, which is what leaves the draw-on above (and the retract below,
  // and `no-anim`, all three of which *are* that pattern) working exactly as
  // they do for every other route: the line still grows out of the node, it is
  // just seen through a window.
  dashed?: boolean;
  // Play the draw-on backwards (the line pulls back into the node) — the
  // expanded sheet's close (see ActivitySheet, whose retraced line this ends).
  retract?: boolean;
  // The box the route needs, in the same coordinate space as the layout. The
  // peek's routes all live in the generator's own room (VIEW); the expanded
  // sheet's retraced line spans from wherever the timeline node is, so it
  // brings its measured extent (and `top` places the box when that extent
  // starts above the sheet's own origin).
  view?: { w: number; h: number };
  top?: number;
}): React.ReactElement {
  const [drawOn] = useState(draw);
  const [drawn, setDrawn] = useState(!draw);
  // One mask per connector on the page: useId is unique per instance, minus its
  // colons, which a fragment reference can't carry.
  const maskId = `connector-dashes-${useId().replace(/:/g, '')}`;
  return (
    <div
      className="activity-connector"
      aria-hidden="true"
      style={
        {
          '--connector-travel': `${Math.round(route.length / DOT_SPEED)}ms`,
          top,
          width: view.w,
          height: view.h,
        } as React.CSSProperties
      }
    >
      {/* sized from the route's own room rather than from a number in the
          stylesheet, so opening that box up can't leave the <svg> clipping it */}
      <svg width={view.w} height={view.h} viewBox={`0 0 ${view.w} ${view.h}`} fill="none">
        {dashed && (
          <mask id={maskId} maskUnits="userSpaceOnUse" x="0" y="0" width={view.w} height={view.h}>
            {/* the window the dashes are seen through: the same route, stroked
                in white on the mask's black, with the dash pattern on it. Same
                pathLength as the line, so .connector-dashes can say its pattern
                as a share of the route and land a dash on each end of it
                whatever the route's real length is. */}
            <path className="connector-dashes" d={route.d} pathLength={100} stroke="#fff" />
          </mask>
        )}
        {/* pathLength normalises every route to 100 units so one dash pair in
            CSS draws them all, however long the route actually is */}
        <path
          className={`connector-line ${dashed ? 'dashed' : ''} ${drawOn ? '' : 'no-anim'} ${retract ? 'retract' : ''}`}
          d={route.d}
          pathLength={100}
          mask={dashed ? `url(#${maskId})` : undefined}
          onAnimationEnd={() => setDrawn(true)}
        />
      </svg>
      {drawn &&
        !retract &&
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
function ElevatedThought({ it, id, icon = true }: { it: ActivityItem; id: number; icon?: boolean }): React.ReactElement {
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
          <ThoughtCard it={prev.it} icon={icon} />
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
        <ThoughtCard it={shown.it} icon={icon} />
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

export function ActivityStats({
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

// What sits in the activity's node disc, named in one place because it is one
// of the few things about an activity that changes under the human while they
// watch, and because the disc itself is one element for the whole of an
// activity's life — the expanded sheet lifts this very node over its scrim
// rather than painting a copy (see ActivitySheet), so whatever is in here at
// the moment the sheet opens simply carries on.
//
// Three states, most specific first: the container image is being built (the
// cog), the agent is at work (the general-purpose morphing indicator), the turn
// is over (the agent's face).
function ActivityNodeFace({
  spin,
  building,
}: {
  spin?: boolean;
  building?: boolean;
}): React.ReactElement {
  if (building) return <BuildCog />;
  return spin ? <span className="spinner" /> : <AgentIcon />;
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
  building = false,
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
  // The turn is waiting on `podman build` rather than on the agent
  // (agent-status.ts's buildingImage), which gets its own loader: see BuildCog.
  building?: boolean;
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
      {/* the node holds the loading indicator while the turn is running — the
          cog while the container image is being built, the general-purpose one
          once the agent itself is at work — and the agent face once it's done */}
      <span className={`activity-action-node ${building ? 'building' : ''}`} aria-hidden="true">
        <ActivityNodeFace spin={spin} building={building} />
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

// How many of the turn's pictures the peek box's strip shows. The strip is a
// shortcut to what the agent looked at most recently; every earlier picture is
// still on its own row in the side sheet.
const PEEK_IMAGES = 12;

// The pictures the agent has looked at in this turn (see mergeImageReads), newest
// first, each one once: the URLs are content-addressed, so re-reading a file
// that did not change returns the same URL and would only repeat a tile.
export function recentImages(items: ActivityItem[], limit = PEEK_IMAGES): ActivityItem[] {
  const out: ActivityItem[] = [];
  const seen = new Set<string>();
  for (let i = items.length - 1; i >= 0 && out.length < limit; i--) {
    const src = items[i].image;
    if (!src || seen.has(src)) continue;
    seen.add(src);
    out.push(items[i]);
  }
  return out;
}

// --m3-emphasized-decelerate, for el.animate(), which cannot read a CSS variable.
const M3_EMPHASIZED_DECELERATE = 'cubic-bezier(0.05, 0.7, 0.1, 1)';

// A row of the turn's pictures in the peek box, between the thought and the
// steps, scrolling sideways when there are more than fit. Clicking one enlarges
// it in the lightbox, where the arrow keys and buttons step through the rest of
// the row in the same order.
//
// `display` is the agent display's current frame (useDisplayFrame), shown first
// with a "Live" label and a divider between it and the pictures. Enlarging it
// opens a lightbox of its own rather than one stepping through the pictures,
// which plays the display as live video with sound (DisplayPlayer). The video
// is recorded only while that lightbox is open, so until its first frame
// arrives the lightbox shows the newest frame. The player opens muted each
// time, and the sound stops when it closes, so the peek box itself never makes
// a sound.
//
// The row is inside the peek box's <button>, so a click anywhere in it stops
// here instead of also opening the side sheet: a tile opens the lightbox, and a
// press on the gap between tiles or on the row's scrollbar opens nothing. The
// lightbox is rendered inside the row for the same reason. React delivers a
// portal's events to the portal's React ancestors, so a click on the lightbox's
// backdrop would otherwise reach the button too.
//
// A tile that arrives while the human watches (`animate`, see ActivityPeek's
// `appearing`) fades and scales in, and the tiles it pushes aside move to their
// new places with a FLIP translate, like useFlipMove's in App.tsx and measured
// the same way, with `offsetLeft`, which excludes transforms and scrolling. A
// row that arrives with its first tile opens from zero height (.arriving). The
// display does not arrive when its frame was `displaySeeded`: it was already
// showing before this view opened. A picture is 0px wide until it has loaded,
// so its entrance, and the move it causes, wait for its load event.
function PeekImages({
  taskId,
  images,
  display,
  displaySeeded,
  animate,
}: {
  taskId: string;
  images: ActivityItem[];
  display: string | null;
  displaySeeded: boolean;
  animate: boolean;
}): React.ReactElement {
  const rowRef = useRef<HTMLDivElement>(null);
  const [enlarged, setEnlarged] = useState<{ src: string; rect: DOMRect } | null>(null);
  const tiles = (): HTMLImageElement[] => Array.from(rowRef.current?.querySelectorAll('img.peek-image') ?? []);
  const arrives = (key: string): boolean => animate && !(key === 'display' && displaySeeded);
  // Read on mount only and kept on the row: removing the class later would not
  // replay anything, but toggling it back on would.
  const [opening] = useState(() => images.length > 0 ? animate : arrives('display'));

  // Each tile's offsetLeft as of the last pass, and the new tiles waiting for
  // their picture to load before they enter. Run after every commit and on
  // every load, so this render's closure is current for both.
  const positions = useRef<Map<string, number> | null>(null);
  const pending = useRef<Set<string>>(new Set());
  const pass = (): void => {
    const row = rowRef.current;
    if (!row) return;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    const mounting = positions.current === null;
    const next = new Map<string, number>();
    row.querySelectorAll<HTMLElement>('[data-peek-key]').forEach((el) => {
      const key = el.dataset.peekKey!;
      const img = el instanceof HTMLImageElement ? el : el.querySelector('img');
      const loaded = !img || (img.complete && img.naturalWidth > 0);
      next.set(key, el.offsetLeft);
      if (reduce) return;
      const before = positions.current?.get(key);
      if (before === undefined && (mounting ? opening : arrives(key))) pending.current.add(key);
      if (pending.current.has(key)) {
        if (!loaded) return;
        pending.current.delete(key);
        el.animate(
          [
            { opacity: 0, transform: 'scale(0.8)' },
            { opacity: 1, transform: 'none' },
          ],
          { duration: 220, easing: M3_EMPHASIZED_DECELERATE },
        );
      } else if (before !== undefined && Math.abs(before - el.offsetLeft) >= 1) {
        // `add` so a move that starts while an earlier one is under way
        // continues from where that one has the tile, not from its new place.
        el.animate([{ transform: `translateX(${before - el.offsetLeft}px)` }, { transform: 'translateX(0px)' }], {
          duration: 240,
          easing: M3_EMPHASIZED_DECELERATE,
          composite: 'add',
        });
      }
    });
    for (const key of pending.current) if (!next.has(key)) pending.current.delete(key);
    positions.current = next;
  };
  useLayoutEffect(pass);

  return (
    <div
      className={`peek-images ${opening ? 'arriving' : ''}`}
      ref={rowRef}
      onClick={(e) => e.stopPropagation()}
    >
      {display && <DisplayTile taskId={taskId} frame={display} onLoad={pass} />}
      {display && images.length > 0 && <span className="peek-divider" data-peek-key="divider" aria-hidden />}
      {images.map((it) => (
        <img
          key={it.image}
          className="peek-image"
          data-peek-key={it.image}
          src={it.image}
          alt={it.text || 'an image the agent read'}
          title={it.text}
          // A press that moves would otherwise start the browser's image drag.
          draggable={false}
          onLoad={pass}
          onClick={(e) => setEnlarged({ src: it.image ?? '', rect: e.currentTarget.getBoundingClientRect() })}
        />
      ))}
      {enlarged && (
        <ImageModal
          src={enlarged.src}
          sourceRect={enlarged.rect}
          images={images.map((it) => it.image ?? '')}
          rectFor={(i) => tiles()[i]?.getBoundingClientRect() ?? null}
          onClose={() => setEnlarged(null)}
        />
      )}
    </div>
  );
}

// The agent display's current frame with its "Live" label, first in a row of
// pictures (PeekImages) or on its own, larger, in an overview card
// (ActivityCard). Clicking it opens the lightbox that plays the display as live
// video (DisplayPlayer). Both places render it inside a <button> that opens
// something else, so a click on the tile, or on the lightbox React renders
// inside it, stops here.
function DisplayTile({
  taskId,
  frame,
  className = '',
  onLoad,
}: {
  taskId: string;
  frame: string;
  className?: string;
  onLoad?: () => void;
}): React.ReactElement {
  const [rect, setRect] = useState<DOMRect | null>(null);
  return (
    <span className={`peek-display ${className}`.trim()} data-peek-key="display" onClick={(e) => e.stopPropagation()}>
      <img
        className="peek-display-frame"
        src={frame}
        alt="the agent display, live"
        draggable={false}
        onLoad={onLoad}
        onClick={(e) => setRect(e.currentTarget.getBoundingClientRect())}
      />
      <span className="peek-display-badge">Live</span>
      {rect && (
        <ImageModal
          src={frame}
          video={(ref, props) => <DisplayPlayer ref={ref} taskId={taskId} poster={frame} {...props} />}
          sourceRect={rect}
          onClose={() => setRect(null)}
        />
      )}
    </span>
  );
}

// The in-progress turn: the live timeline row ("Agent is working…") plus a peek
// box under it, in the same orange box style, previewing the most recent steps.
// Clicking either opens the full sheet.
export function ActivityPeek({
  items,
  status,
  spin,
  thinking = null,
  taskId = '',
  display = null,
  displaySeeded = false,
  building = false,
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
  // The reasoning phase the turn is in, if it is in one (useThinking): the
  // box's tail row, for the step there is not a row for yet (ThinkingRow).
  thinking?: Thinking | null;
  // The task whose turn this is, whose agent display the row shows.
  taskId?: string;
  // The agent display's current frame (useDisplayFrame), shown first in the
  // row of pictures, and whether that frame was already showing when this
  // view opened (so it does not play an arrival).
  display?: string | null;
  displaySeeded?: boolean;
  // Whether that turn is waiting on `podman build` rather than on the agent
  // (agent-status.ts's buildingImage) — which is the whole of what the build's
  // own loader and its own connector line key off (BuildCog, BUILD_ROUTE).
  building?: boolean;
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
  const images = recentImages(items);
  const showImages = images.length > 0 || !!display;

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

  // The connector's route, generated for this turn (see connectorPath): the last
  // step that named a turn is this one's, and before any step has, the thought
  // under way names it (the same stamp), so the line the box comes up with is
  // this turn's own and the first step lands on it rather than replacing it.
  // Keying the connector on it remounts the line when the agent starts working
  // again, which is what replays the draw-on with the newly generated shape
  // (and resets its dot gate). Memoised so an unrelated re-render doesn't
  // re-run the generator for a route it already has.
  let turn: string | undefined;
  for (let i = items.length - 1; i >= 0 && !turn; i--) turn = items[i].turn;
  turn ??= thinking?.turn;
  const route = useMemo(() => connectorPath(turn), [turn]);

  // Whether a box coming up in *this* render is the box appearing — a step
  // landing while the human watches — as against it having been there all along
  // when they arrived at it. Which is just: has this peek painted anything yet?
  // `settled` can't tell the two apart on its own, because it belongs to the
  // activity feed while the timeline this box lives in waits on the
  // *conversation's* load as well. Whenever that lands second the peek mounts
  // with the box already up and the flag already true, and the line drew itself
  // on for an arrival that never happened: by luck when a conversation loaded
  // slower than the activity, every single time coming back to the Conversation
  // tab (which unmounts this and mounts it again with the whole feed in hand).
  // Read during render and advanced after the commit, like useFreshEntries, so a
  // StrictMode double-invoke stays consistent.
  const painted = useRef(false);
  const appearing = painted.current;
  useEffect(() => {
    painted.current = true;
  });

  return (
    <div className="activity-live" data-activity-key={activityKey}>
      <ActivityRow
        label={status}
        spin={spin}
        building={building}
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
          build itself — so it gets the row's box, printing as it goes, hanging
          off the node on the build's own line (BUILD_ROUTE: the fixed dashed
          elbow, not a squiggle — this wait isn't the agent's). No dots on it:
          nothing is being delivered down it, the box fills itself. */}
      {buildLog && (
        <>
          <ActivityConnector
            route={BUILD_ROUTE}
            dots={[]}
            onDotDone={() => {}}
            draw={settled}
            dashed
          />
          <BuildLog text={buildLog} className="activity-build-log" label="Container image build log" />
        </>
      )}
      {/* Only shown once there are steps to peek at, or a thought under way that
          will become one. States with no activity (building the image,
          launching, paused) show just the row above. */}
      {(lastThoughtIdx >= 0 || tail.length > 0 || thinking || display) && (
        <>
          <ActivityConnector
            key={route.d}
            route={route}
            dots={dots}
            onDotDone={onDotDone}
            draw={settled && appearing}
          />
          <button className="activity-peek-box" onClick={onOpen}>
            {lastThoughtIdx >= 0 && <ElevatedThought it={items[lastThoughtIdx]} id={lastThoughtIdx} />}
            {showImages && (
              <PeekImages
                taskId={taskId}
                images={images}
                display={display}
                displaySeeded={displaySeeded}
                animate={settled && appearing}
              />
            )}
            {(tail.length > 0 || thinking) && (
              <div className={`peek-body ${settled ? '' : 'no-anim'}`}>
                {tail.map(({ it, i }) => (
                  <ActItem key={i} it={it} />
                ))}
                {thinking && <ThinkingRow thinking={thinking} />}
              </div>
            )}
          </button>
        </>
      )}
    </div>
  );
}

// ActivityPeek's contents for a project overview card (ProjectOverview.tsx),
// as one section of the card. There is no timeline in a card for a node and a
// connector line to hang off, so the loader sits beside the latest thought in
// the section's first row, and the status label takes the thought's place
// until the turn has one. The tokens, cost and step count are in the card's
// own head (ActivityStats there). Under the first row come the pictures the
// agent read and the steps. When the agent display is on, its frame takes the
// left part of the section at a size the screen can be read at, and the
// pictures and the steps run down its right side, cut to the frame's height; a
// section too narrow for both stacks them (see .activity-card-main). Clicking anywhere but a picture
// or the display opens the request.
export function ActivityCard({
  items,
  status,
  spin,
  thinking = null,
  taskId,
  display = null,
  building = false,
  buildLog = '',
  settled = true,
  onOpen,
}: {
  items: ActivityItem[];
  status: string;
  spin: boolean;
  thinking?: Thinking | null;
  taskId: string;
  display?: string | null;
  building?: boolean;
  buildLog?: string;
  settled?: boolean;
  onOpen: () => void;
}): React.ReactElement {
  // The same selection as ActivityPeek's: the latest thought pinned at the top,
  // the last seven other steps under it, each keyed by its absolute index.
  let lastThoughtIdx = -1;
  for (let i = 0; i < items.length; i++) if (items[i].kind === 'text') lastThoughtIdx = i;
  const tail = items.map((it, i) => ({ it, i })).filter(({ it }) => it.kind !== 'text').slice(-7);
  const images = recentImages(items);
  const steps = tail.length > 0 || thinking;
  // Whether this render is after the first paint, so a picture arriving now
  // animates in and the pictures already there when the card opened do not
  // (see ActivityPeek's `appearing`).
  const painted = useRef(false);
  const appearing = painted.current;
  useEffect(() => {
    painted.current = true;
  });

  const pictures = images.length > 0 && (
    <PeekImages taskId={taskId} images={images} display={null} displaySeeded animate={settled && appearing} />
  );

  // Each step row's distance from the top of .peek-body as of the last
  // commit, keyed like the rows themselves. Once the steps fill their column,
  // a new step at the bottom moves every row above it up by its own height;
  // the rows play that move as a translate from where they were (FLIP, as
  // PeekImages does for its tiles), and the new rows start the same distance
  // further down, under the column's clipped bottom edge, so the whole list
  // moves up together. While the column still has room, a new step moves no
  // row and nothing plays here: the section's height animates instead
  // (SmoothHeight).
  const bodyRef = useRef<HTMLDivElement>(null);
  const rowTops = useRef(new Map<string, number>());
  const rowKeys = [...tail.map(({ i }) => String(i)), ...(thinking ? ['thinking'] : [])];
  useLayoutEffect(() => {
    const body = bodyRef.current;
    const next = new Map<string, number>();
    let shift = 0;
    const added: HTMLElement[] = [];
    if (body) {
      const top = body.getBoundingClientRect().top;
      Array.from(body.children).forEach((el, j) => {
        const key = rowKeys[j];
        if (key === undefined || !(el instanceof HTMLElement)) return;
        const y = el.getBoundingClientRect().top - top;
        next.set(key, y);
        const before = rowTops.current.get(key);
        if (before === undefined) added.push(el);
        else if (Math.abs(before - y) >= 1) {
          shift = before - y;
          slideY(el, shift);
        }
      });
    }
    if (shift !== 0) added.forEach((el) => slideY(el, shift));
    rowTops.current = next;
  });

  // The two changes that replace content rather than add to it fade the new
  // content in, each in the commit it happens, and only after the first paint:
  // the first thought taking the status label's place, and the agent display
  // starting, which moves the pictures and the steps into the column beside
  // the frame. The space either one takes is animated by SmoothHeight.
  const hasThought = lastThoughtIdx >= 0;
  const leadRef = useRef<HTMLSpanElement>(null);
  const mainRef = useRef<HTMLDivElement>(null);
  const shown = useRef({ hasThought, display: !!display });
  useLayoutEffect(() => {
    const was = shown.current;
    shown.current = { hasThought, display: !!display };
    if (!appearing || reducedMotion()) return;
    const fade = (el: Element | null | undefined, from = 'none'): void => {
      el?.animate?.([{ opacity: 0, transform: from }, { opacity: 1, transform: 'none' }], {
        duration: MOVE_MS,
        easing: M3_EMPHASIZED_DECELERATE,
      });
    };
    if (hasThought && !was.hasThought) fade(leadRef.current?.querySelector('.elevated-thought'));
    if (!!display !== was.display) {
      fade(mainRef.current?.querySelector('.activity-card-display'), 'scale(0.96)');
      fade(mainRef.current?.querySelector('.activity-card-side'));
    }
  });

  return (
    <button className="activity-peek-box activity-card" onClick={onOpen}>
      <SmoothHeight>
        <span className="activity-card-lead" ref={leadRef}>
          {/* The status stays readable on hover once a thought has replaced it. */}
          <span className="activity-card-loader" title={status}>
            <ActivityNodeFace spin={spin} building={building} />
          </span>
          {hasThought ? (
            <ElevatedThought it={items[lastThoughtIdx]} id={lastThoughtIdx} icon={false} />
          ) : (
            <span className="activity-card-status">{status}</span>
          )}
        </span>
      </SmoothHeight>
      <SmoothHeight>
        {buildLog && <BuildLog text={buildLog} className="activity-card-build-log" label="Container image build log" />}
      </SmoothHeight>
      {!display && pictures}
      <SmoothHeight>
        {(display || steps) && (
          <div className={`activity-card-main ${display ? 'with-display' : ''}`} ref={mainRef}>
            {display && <DisplayTile taskId={taskId} frame={display} className="activity-card-display" />}
            <div className="activity-card-side">
              {display && pictures}
              {steps && (
                <div className={`peek-body ${settled ? '' : 'no-anim'}`} ref={bodyRef}>
                  {tail.map(({ it, i }) => (
                    <ActItem key={i} it={it} />
                  ))}
                  {thinking && <ThinkingRow thinking={thinking} />}
                </div>
              )}
            </div>
          </div>
        )}
      </SmoothHeight>
    </button>
  );
}

const MOVE_MS = 240;
const reducedMotion = (): boolean => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

// Play an element's vertical move of `dy` pixels as a translate from where it
// was to where it is. `add` so a move that starts while an earlier one is
// under way continues from where that one has the element.
function slideY(el: HTMLElement, dy: number): void {
  if (reducedMotion()) return;
  el.animate?.([{ transform: `translateY(${dy}px)` }, { transform: 'translateY(0px)' }], {
    duration: MOVE_MS,
    easing: M3_EMPHASIZED_DECELERATE,
    composite: 'add',
  });
}

// A block whose height follows its content's over MOVE_MS instead of changing
// in one frame, so whatever comes after it in the layout moves down or up
// with it rather than jumping. A ResizeObserver on the inner element reports
// each change to the content's height after layout and before paint, and the
// outer element's height is animated from the previous height, or from what
// it is on screen part way through an earlier animation, to the new height. The overflow is clipped only while an animation plays, so a popup
// inside is not cut off the rest of the time. The first height observed is
// the starting point and does not animate, so content already there when the
// block mounts does not grow in.
function SmoothHeight({ children }: { children: React.ReactNode }): React.ReactElement {
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const o = outer.current;
    const i = inner.current;
    // jsdom implements neither
    if (!o || !i || typeof ResizeObserver === 'undefined' || !o.animate) return;
    let last: number | null = null;
    const ro = new ResizeObserver(() => {
      const h = i.offsetHeight;
      const prev = last;
      last = h;
      if (prev === null || prev === h || reducedMotion()) return;
      // By now the outer element's auto height is the new one, unless an
      // earlier animation is still setting it.
      const playing = o.getAnimations();
      const from = playing.length > 0 ? o.getBoundingClientRect().height : prev;
      playing.forEach((a) => a.cancel());
      o.style.overflow = 'hidden';
      const anim = o.animate([{ height: `${from}px` }, { height: `${h}px` }], {
        duration: MOVE_MS,
        easing: M3_EMPHASIZED_DECELERATE,
      });
      anim.onfinish = () => {
        o.style.overflow = '';
      };
    });
    ro.observe(i);
    return () => ro.disconnect();
  }, []);
  return (
    <div ref={outer}>
      <div ref={inner}>{children}</div>
    </div>
  );
}

// Geometry the expanded sheet morphs between, expressed in the fixed element's
// own coordinate space (see fixedOrigin / measure below).
type Rect = { top: number; left: number; width: number; height: number };

// Vertical margins of the expanded state — top (below the sticky header) and
// bottom (off the pane's edge). Matches .convo-timeline's own `gap` so it
// feels like the same rhythm as the space between comments, not a
// new/different margin. A constant (rather than relying on the header's own
// trailing margin for the top gap) is what keeps the top gap consistent
// whether the header is fully expanded or scrolled down to its compact form —
// the header's internal margins shrink toward 0 with scroll (see
// .detail-sticky .req-tabs), so anchoring flush against its box would leave a
// comfortable gap unscrolled but hug it with none once compact. There is no
// horizontal counterpart: the expanded box spans the conversation column at
// the collapsed peek box's own 50px indent, which is what lets the morph be a
// pure translate and leaves the gutter for the retraced line.
const SHEET_MARGIN = 14;
const SHEET_DUR = 320; // ms — morph duration (also the close-unmount delay)
// The halves of the FLIP morph (see ActivitySheet): the box (and the header
// content flying between the timeline row and the box's head) travels on
// transforms, while the box alone is revealed by its height (and its corner
// radius, easing between the peek box's 10px and the expanded 12px).
const TRAVEL_TRANSITION = `transform ${SHEET_DUR}ms var(--m3-emphasized)`;
const REVEAL_TRANSITION = [
  'height',
  'border-radius',
  'border-color',
  'box-shadow',
].map((p) => `${p} ${SHEET_DUR}ms var(--m3-emphasized)`).join(', ');
const UNROLL_TRANSITION = `margin-top ${SHEET_DUR}ms var(--m3-emphasized)`;
// The head strip's own chrome, its raised fill and the divider under it, is
// the one piece of the box the reveal cannot crop: the strip sits *outside* the
// feed's clip, so that the header content can fly on beyond the box's bounds,
// and it is the one flex child the box's height can't squeeze below its
// content. So a box morphing to *nothing* (a finished turn, which has no peek
// box to land on) held a fully painted bar over the conversation for the whole
// morph: popped on at the open's first frame, which is the mount, a whole
// feed's layout ahead of the travel it belongs to, and snapped away by the
// unmount at the close's last. It dissolves instead, quicker than the box's own
// travel and on the same curve, so the fill is spent about when the deflating
// box passes the strip's height; from there the box's own background carries
// the shrink to zero, and there is nothing left for the unmount to take. (A box
// landing on a peek box fades none of this: the strip lands that box's top
// strip pixel for pixel, and the seamless handoff *is* the landing.)
const CHROME_DUR = 200; // ms, deliberately short of the morph's own SHEET_DUR
const CHROME_TRANSITION = ['background-color', 'border-bottom-color']
  .map((prop) => `${prop} ${CHROME_DUR}ms var(--m3-emphasized)`).join(', ');
// The expanded box's shadow (must match .activity-sheet-box's own), and its
// zero-alpha twin the morph fades it in from / out to: the peek box casts no
// shadow, so a shadow that popped on at the first frame of the open — or
// held on to the last frame of the close and vanished with the unmount — is
// exactly the kind of end-of-morph pop this transition exists to avoid.
const SHADOW = '0 12px 32px rgba(0, 0, 0, 0.4)';
const SHADOW_HIDDEN = '0 12px 32px rgba(0, 0, 0, 0)';

const applyRect = (el: HTMLElement, r: Rect): void => {
  el.style.top = `${r.top}px`;
  el.style.left = `${r.left}px`;
  el.style.width = `${r.width}px`;
  el.style.height = `${r.height}px`;
};

// Where the expanded box's 28px-node-and-gutter geometry puts things, relative
// to the sheet: the box's left edge (the peek box's own indent, kept so the
// retraced line has the gutter to run in), where the line enters below the
// box's top (the same 19px PATH_END keeps below the peek box's top — the
// middle of the box's header strip), and the offset a peek box sits at under
// its row (row + .activity-live's gap), which is where a finished turn's box
// appears from.
const BOX_INDENT = 50;
const ENTRY_BELOW_TOP = 19;
const PEEK_OFFSET = 36;

// The retraced line the expanded box hangs off (see ActivitySheet): from the
// timeline node — which stays put in the conversation — through the gutter
// into the box's left edge just under its top, in the sheet's coordinate
// space. Unlike the peek's line this one is constructed rather than generated:
// its ends can be hundreds of px apart in either vertical order, far outside
// the doodle walk's room, and a calm sweep reads better over that distance
// than a scaled-up squiggle — but it keeps the generator's two manners, leaving
// the node radially and arriving square-on into the box's edge. Returns the
// route plus the box the <svg> needs (`top` places it: the node can sit above
// the sheet's own origin when the entry was scrolled up under the header).
export function retraceRoute(node: Pt, entry: Pt): { route: Route; view: { w: number; h: number }; top: number } {
  const up = node.y > entry.y; // the node sits below the box — the usual case
  const s = { x: node.x, y: node.y + (up ? -14 : 14) }; // off the rim, radially
  const dy = entry.y - s.y;
  const r = (n: number): string => String(Math.round(n * 10) / 10);
  const pt = (x: number, y: number): string => `${r(x)} ${r(y)}`;
  let d = `M${pt(s.x, s.y)}`;
  if (Math.abs(dy) > 120) {
    // a long climb bows out to the gutter's far side half-way — one soft S —
    // instead of a single lazy arc hugging the box's edge the whole way
    const mid = { x: 12, y: s.y + dy / 2 };
    d +=
      ` C${pt(s.x, s.y + dy * 0.22)} ${pt(mid.x, mid.y - dy * 0.18)} ${pt(mid.x, mid.y)}` +
      ` C${pt(mid.x, mid.y + dy * 0.18)} ${pt(entry.x - 24, entry.y)} ${pt(entry.x, entry.y)}`;
  } else {
    d += ` C${pt(s.x, s.y + dy * 0.6)} ${pt(entry.x - 22, entry.y)} ${pt(entry.x, entry.y)}`;
  }
  // localise to the <svg>'s own box: y starts at the route's own top
  const top = Math.floor(Math.min(s.y, entry.y)) - 4;
  const shifted = d.replace(/(-?\d*\.?\d+) (-?\d*\.?\d+)/g, (_, x, y) => `${x} ${r(Number(y) - top)}`);
  return {
    route: { d: shifted, length: polylineLength(samplePath(shifted)) },
    view: { w: VIEW.w, h: Math.ceil(Math.abs(dy)) + 36 },
    top,
  };
}

// The opened activity: the peek box writ large. The expanded state is one
// orange box spanning the conversation column at the peek box's own indent,
// below the sticky header, hugging its content — topped by a full-width
// header strip holding the same label and tokens/cost/step stats the timeline
// row shows, with the ✕ at its right end. The row's *node stays put in the
// timeline* (it is where the activity lives; the rail stays capped at it) —
// re-painted in the sheet's own layer at the very pixels it already occupies,
// so the scrim and the retraced line pass behind it rather than over it — and
// the line is retraced from that node up the gutter into the box's top —
// so the expanded box still hangs off the same loader, just on a longer
// tether. `activityKey` names the inline entry this expands from (its
// `data-activity-key`).
//
// The morph is a FLIP (measure First and Last, invert, play), split so nothing
// inside ever stretches or reflows:
//   * the *box* travels on one `transform` from the peek box's place (or, for
//     a finished turn with no peek box, from under its row) — both states sit
//     at the same indent in the same column, so it is a pure translate;
//   * the box's reveal animates its `height` alone, the feed inside frozen at
//     its expanded layout and cropped by the box's overflow — one trivial
//     layout per frame instead of the old top/left/width/height morph that
//     re-wrapped every visible step row on every frame;
//   * the header's label and stats fly on their own transforms from the
//     timeline row into the strip (the ✕ morphing out of the row's chevron en
//     route, landing at the strip's right end), so the row's text visibly
//     relocates into the box rather than floating bare over the page;
//   * expanding from a live peek box, the feed rides a `margin-top`
//     counter-offset on the same clock that keeps its tail glued to the box's
//     bottom edge — the rows the peek showed never jump-cut, the earlier steps
//     just unroll out above them. A margin rather than a transform, so a
//     dropped main-thread frame can't let it slip off the height it is glued
//     to.
// The retraced line draws itself on as the box opens (over the connector's
// own 520ms, so it arrives just after the box lands) and pulls back into the
// node on close, which plays the whole journey backwards. Follows new steps
// down unless the user scrolled away, and keeps delivering each arriving step
// down the retraced line as a travelling dot, exactly as the peek box does.
export function ActivitySheet({
  items,
  activityKey,
  head,
  thinking = null,
  onClose,
}: {
  items: ActivityItem[];
  activityKey: string;
  // The reasoning phase the live turn is in, if it is in one: the feed's tail
  // row, as in the peek box this expanded from (ThinkingRow).
  thinking?: Thinking | null;
  // Mirrors the collapsed row's own content (see TurnActivity/ActivityPeek
  // above) so the expanded head reads as literally the same text, relocated —
  // same label and the same tokens/cost/step-count readout. No spinner in the
  // head strip: the node down on the timeline is the open activity's one
  // loading indicator, and the sheet leaves it where it is and lifts it over
  // the scrim rather than painting a second one, so it needs to be told nothing
  // about which face that node wears (the build's cog, the turn's loader, or
  // the agent's own once it has finished): it is already wearing it.
  head: {
    label: React.ReactNode;
    tokens: number;
    cached: number;
    input: number;
    output: number;
    cacheCreation: number;
    cost: number;
  };
  onClose: () => void;
}): React.ReactElement {
  const sheetRef = useRef<HTMLElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const feedRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLDivElement>(null);
  const headLabelRef = useRef<HTMLSpanElement>(null);
  const headStatsRef = useRef<HTMLSpanElement>(null);
  const atBottomRef = useRef(true);
  const [closing, setClosing] = useState(false);
  const closingRef = useRef(false);
  // Starts false (chevron look — the first paint matches the row glyph the ✕
  // flies out of) and flips true in the same rAF that kicks off the grow
  // morph below, so the chevron-into-close crossfade (.chev-close in CSS)
  // plays in lockstep with the flight; flips back to false the instant
  // closing starts, so it un-morphs to a chevron on the way back down.
  const [morphed, setMorphed] = useState(false);
  // True for the duration of the grow morph (see the open effect below) as
  // well as the whole shrink-back (`closing`, below): the feed keeps its
  // expanded layout throughout (only the box's crop moves), so its scrollbar
  // thumb would sit visible inside the reveal from the first frame — where
  // the peek box it is morphing from has none. Suppressed via
  // .activity-sheet.opening/.closing in CSS until the morph settles.
  const [opening, setOpening] = useState(true);
  // The inline entry this expanded from. While the sheet is up it is marked
  // `lifted` (see styles.css): its label/stats, peek box and line are
  // withheld — they have visibly moved into the sheet — while its node stays
  // put and its card is raised over the scrim, so the activity holds its place
  // on the timeline and its loader goes on turning undimmed, as the same
  // element the whole time. Unmarked on unmount, whichever way the sheet goes.
  const anchorElRef = useRef<HTMLElement | null>(null);
  // The line from the timeline node to the expanded box, measured at open
  // (it depends on where the entry sits on screen) and set when the morph
  // starts, so its draw-on and the box's travel begin together — null until
  // then, and when the entry is gone (nothing to hang off).
  const [trace, setTrace] = useState<ReturnType<typeof retraceRoute> | null>(null);

  // How many steps this feed opened with: everything below that index is the
  // turn's history rather than an arrival, so it doesn't play .act's entrance
  // animation (see ActItem's `history`). Fixed at mount — unlike `prevLen`
  // below, which walks forward as steps land.
  const history = useRef(items.length);

  // One dot per step landing while the sheet is open, delivered down the
  // retraced line into the (now much bigger) box — the same
  // accumulate-don't-replace scheme as ActivityPeek's. `prevLen` starts at
  // the mount-time count, so the steps already shown fire none.
  const [dots, setDots] = useState<number[]>([]);
  const nextDotId = useRef(0);
  const prevLen = useRef(items.length);
  useEffect(() => {
    if (items.length > prevLen.current) {
      const added = items.length - prevLen.current;
      setDots((d) => [...d, ...Array.from({ length: added }, () => nextDotId.current++)]);
    }
    prevLen.current = items.length;
  }, [items.length]);
  const onDotDone = (id: number): void => setDots((d) => d.filter((x) => x !== id));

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

  // Geometry the morph plays between, in the fixed element's own coord space.
  // The expanded target fills the conversation's scroll viewport vertically —
  // starting a margin below the sticky header's *current* bottom (the header
  // shrinks with scroll, so this honors the reduced viewport it carves out)
  // down to a bottom margin — and horizontally spans the conversation column
  // (.convo-timeline, the comments' max-width), the box inside it sitting at
  // the peek box's own indent, so the expanded state stays the peek design's
  // shape rather than a separately-margined panel. `anchor` is the clicked
  // inline entry's live rect and `peek` its peek box's — the rect the box's
  // travel and reveal start from — when it has one.
  const measure = (): { anchor: Rect; peek: Rect | null; target: Rect } | null => {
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
      left: (cr ? cr.left : dr.left) - o.x,
      width: cr ? cr.width : scroller.clientWidth,
      height: dr.bottom - SHEET_MARGIN - top,
    };
    const anchorEl = findAnchor(scroller);
    if (!anchorEl) return { anchor: target, peek: null, target };
    const ar = anchorEl.getBoundingClientRect();
    const anchor: Rect = {
      top: ar.top - o.y,
      left: ar.left - o.x,
      width: ar.width,
      height: ar.height,
    };
    const pr = anchorEl.querySelector('.activity-peek-box')?.getBoundingClientRect();
    const peek: Rect | null = pr
      ? { top: pr.top - o.y, left: pr.left - o.x, width: pr.width, height: pr.height }
      : null;
    return { anchor, peek, target };
  };

  // Where the box's travel starts: over the peek box, or — a finished turn,
  // which has none — where a peek box would sit, just under its row.
  const boxStart = (m: { anchor: Rect; peek: Rect | null; target: Rect }): { x: number; y: number } => ({
    x: m.anchor.left - m.target.left,
    y: (m.peek ? m.peek.top : m.anchor.top + PEEK_OFFSET) - m.target.top,
  });

  // Optional-chained like ElevatedThought's: jsdom implements no matchMedia,
  // and this shouldn't be the reason the sheet can't be mounted in a test.
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

  // The feed's layout is frozen at its settled size for the duration of a
  // morph — explicit width/height (and no flexing: its flex-shrink would
  // otherwise compress it to the animating box instead of overflowing it) in
  // place of the flex sizing that normally fits it to the box — so the box's
  // animating height only moves its crop: the step rows wrap once, at the
  // expanded width, and never re-layout mid-flight.
  const freezeFeed = (): void => {
    const feed = feedRef.current;
    if (!feed) return;
    feed.style.width = `${feed.offsetWidth}px`;
    feed.style.height = `${feed.offsetHeight}px`;
    feed.style.flex = 'none';
  };
  const unfreezeFeed = (): void => {
    const feed = feedRef.current;
    if (!feed) return;
    feed.style.width = '';
    feed.style.height = '';
    feed.style.flex = '';
  };

  // The header content's flight between the timeline row and the box's
  // header strip (open: row → strip; close: strip → row). The element is
  // transformed relative to its own settled spot, and the box's travel is
  // added on top by the browser (it is an ancestor transform); both lerp the
  // same curve on the same clock, so the sum runs a straight line between
  // the row and the strip — which is why the box's own end-of-travel delta
  // is subtracted from the flight either way, and why this must measure the
  // strip *at rest*, before the box's transform is applied (a rect read
  // through that transform would double-count it).
  const flyHead = (
    anchorEl: HTMLElement,
    boxDelta: { x: number; y: number },
    phase: 'open' | 'close',
  ): void => {
    const pairs: [Element | null, HTMLElement | null][] = [
      [anchorEl.querySelector('.activity-action-label'), headLabelRef.current],
      [anchorEl.querySelector('.peek-open'), headStatsRef.current],
    ];
    for (const [rowEl, headEl] of pairs) {
      if (!rowEl || !headEl) continue;
      const f = rowEl.getBoundingClientRect();
      const t = headEl.getBoundingClientRect();
      // open: inverted and held (released to rest by the caller's rAF);
      // close: played toward the row right away
      headEl.style.transition = phase === 'open' ? 'none' : TRAVEL_TRANSITION;
      headEl.style.transform = `translate(${f.left - t.left - boxDelta.x}px, ${f.top - t.top - boxDelta.y}px)`;
    }
  };
  const releaseHead = (transition: string): void => {
    for (const el of [headLabelRef.current, headStatsRef.current]) {
      if (!el) continue;
      el.style.transition = transition;
      el.style.transform = transition ? 'translate(0px, 0px)' : '';
    }
  };

  // The head strip's chrome held (`lit` false: fill and divider transparent)
  // or handed back to the stylesheet's own. See CHROME_TRANSITION for what
  // this is for, and `releaseHead` above for the idiom: an empty `transition`
  // drops the inline pixels rather than animating them.
  const headChrome = (lit: boolean, transition: string): void => {
    const el = headRef.current;
    if (!el) return;
    el.style.transition = transition;
    el.style.backgroundColor = lit ? '' : 'transparent';
    el.style.borderBottomColor = lit ? '' : 'transparent';
  };

  // Every inline pixel the morph owns, taken back off: the box's travel and
  // reveal, the feed's counter-offset and frozen layout, the head content's
  // flight. Called at the *end* of the open, to hand the geometry back to
  // layout — and at the *start* of it, which is the load-bearing one: the FLIP
  // measures its "Last" off the live element (`box.offsetHeight`), so that
  // element must carry none of our own pixels when it does. React
  // double-invokes a layout effect in a dev build (main.tsx mounts under
  // StrictMode), and the second invocation was measuring the box through the
  // *inverted* `height` the first had left on it — reading the collapsed
  // height as the expanded one. That left the reveal and the feed's
  // counter-offset with nothing to animate at all: the box travelled at the
  // peek box's height for the whole morph and only reached its real one when
  // these were cleared at the settle, one frame, at the end. (Reset here
  // rather than in the effect's cleanup so the measurement and the guard it
  // depends on sit together — and so any other path that leaves pixels behind
  // is covered by the same line.)
  const clearMorph = (): void => {
    const box = boxRef.current;
    const feed = feedRef.current;
    if (box) {
      box.style.transition = '';
      box.style.transform = '';
      box.style.height = '';
      box.style.borderRadius = '';
      box.style.boxShadow = '';
      box.style.borderColor = '';
    }
    if (feed) {
      feed.style.transition = '';
      feed.style.marginTop = '';
    }
    releaseHead('');
    headChrome(true, '');
    unfreezeFeed();
  };

  // Open: lay the box out at its expanded rect immediately, then FLIP —
  // invert to the collapsed geometry (the box translated onto the peek box
  // and pinned at its height, the header content translated onto the row)
  // and play everything to rest on one clock, while the line retraces itself
  // from the timeline node up to the box's top.
  useLayoutEffect(() => {
    // before anything is measured — see clearMorph
    clearMorph();
    const sheet = sheetRef.current;
    const box = boxRef.current;
    const scroller = sheet?.closest('.detail') as HTMLElement | null;
    const m = measure();
    if (!sheet || !box || !m) return;
    const anchorEl = scroller ? findAnchor(scroller) : null;
    applyRect(sheet, m.target);
    // The line, from the node's centre to the box's entry point, in the
    // sheet's own space. Measured here with everything else, but only *shown*
    // when the morph starts (see `play`), so its draw-on keeps its designed
    // relationship to the box instead of running ahead of it.
    // The node's centre in the sheet's own space: the origin the line is
    // retraced from.
    const node = anchorEl
      ? { x: m.anchor.left - m.target.left + 26, y: m.anchor.top - m.target.top + 14 }
      : null;
    const line = node ? retraceRoute(node, { x: BOX_INDENT, y: ENTRY_BELOW_TOP }) : null;
    if (reduce) {
      // no morph — the entry is simply marked lifted and the sheet is there
      setTrace(line);
      if (anchorEl) {
        anchorElRef.current = anchorEl;
        anchorEl.classList.add('lifted');
      }
      setMorphed(true);
      setOpening(false);
      return;
    }
    const boxH = box.offsetHeight; // Last, before inverting to First
    const feed = feedRef.current;
    const d = boxStart(m);
    // measured before the box's transform below is applied — see flyHead
    if (anchorEl) flyHead(anchorEl, d, 'open');
    freezeFeed();
    box.style.transition = 'none';
    box.style.transform = `translate(${d.x}px, ${d.y}px)`;
    box.style.height = `${m.peek ? m.peek.height : 0}px`;
    box.style.borderRadius = '10px';
    // the peek box casts no shadow (and, when there is no peek box, has no
    // edge yet either) — both arrive with the reveal instead of popping on
    box.style.boxShadow = SHADOW_HIDDEN;
    if (!m.peek) {
      box.style.borderColor = 'transparent';
      headChrome(false, 'none');
    }
    // A peek box shows the feed's *tail*, so its reveal is bottom-anchored:
    // the feed rides a counter-offset that keeps its last rows glued to the
    // box's bottom edge, and growing the box unrolls the earlier steps
    // upward out of it — the collapsed box's rows never jump-cut, they just
    // gain their history. The offset is a margin, not a transform, so it and
    // the box's height are resolved by the same style pass on the same clock
    // — a transform would ride the compositor's, and a dropped main-thread
    // frame would let it slip ahead of the height it's glued to. (A finished
    // turn's box starts from nothing and unfurls top-down instead — reading
    // from the start is its natural direction.)
    if (feed && m.peek) feed.style.marginTop = `${m.peek.height - boxH}px`;
    // Only now that everything of the entry's has been measured is it marked
    // lifted — its label/stats, box and line are all mid-flight above; the
    // node stays.
    if (anchorEl) {
      anchorElRef.current = anchorEl;
      anchorEl.classList.add('lifted');
    }
    // force the inverted state to commit before playing to the target
    void sheet.offsetWidth;
    let settle: ReturnType<typeof setTimeout> | undefined;
    const play = (): void => {
      // Escape or the scrim, in the frame this waits for: the close owns every
      // one of these styles now, and playing the open into it would snap the
      // box back open mid-shrink.
      if (closingRef.current) return;
      box.style.transition = `${TRAVEL_TRANSITION}, ${REVEAL_TRANSITION}`;
      box.style.transform = 'translate(0px, 0px)';
      box.style.height = `${boxH}px`;
      box.style.borderRadius = '12px';
      box.style.boxShadow = SHADOW;
      if (!m.peek) {
        box.style.borderColor = '';
        headChrome(true, CHROME_TRANSITION);
      }
      if (feed && m.peek) {
        feed.style.transition = UNROLL_TRANSITION;
        feed.style.marginTop = '0px';
      }
      releaseHead(TRAVEL_TRANSITION);
      setTrace(line);
      setMorphed(true);
      // On the same clock the transitions above start on, rather than on the
      // layout effect's — a timer armed before the frame below runs would
      // otherwise be that much of the morph short, and hand the geometry back
      // to layout (snapping the box to its full height) while the reveal was
      // still playing.
      settle = setTimeout(() => {
        setOpening(false);
        // A close begun before the open settled owns every one of these inline
        // styles now — clearing them here would snap the box back to its
        // expanded layout in the middle of its shrink.
        if (closingRef.current) return;
        // hand the geometry back to layout, so a window resize re-flows the box
        // and feed off the sheet's rect instead of the morph's frozen pixels
        clearMorph();
      }, SHEET_DUR);
    };
    // Two frames, not one: the feed this sheet just mounted is the *whole*
    // turn — a real one runs hundreds of steps — and resolving and painting
    // all of it for the first time is one long frame (it ran 250ms over an
    // 800-step turn, 850ms over a 3000-step one). A single rAF runs *inside*
    // that frame, before its style/layout/paint, so the morph would spend the
    // whole of it starved: the box's `transform` carries on regardless (it
    // plays on the compositor) while `height` and the feed's `margin-top` —
    // main-thread properties — stand still, then land wherever the clock has
    // got to the moment frames resume. That is the reveal snapping open at the end of an
    // otherwise smooth travel. Waiting for that frame to be *over* costs the
    // open a beat before it starts and buys the reveal every one of its own
    // frames, with the full feed laid out and painted behind it the whole way.
    // (The close needs none of this — everything it animates is already laid
    // out and painted, which is why it always looked right.)
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(play);
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
      clearTimeout(settle);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The peek's own squiggle, drawn on again from the node rather than faded
  // back in: the sheet's line is retracting into that same node as this leaves
  // it, so the two read as one line coming home instead of two things happening
  // to the gutter. It runs on the collapse's own clock (SHEET_DUR, in place of
  // the draw-on's 520ms), so the line is *connected* the moment the box lands —
  // starting it here, with the shrink, rather than at unmount is what buys it
  // the room to be.
  //
  // Restarted by hand — clear the animation, force a reflow, hand it back —
  // because the class it is declared on never changes, so nothing else would
  // replay it; `redrawing` meanwhile un-hides the line the lift withheld and
  // drops the fade, so the draw *is* the reveal. It also puts the animation back
  // on a line that mounted *without* one (`no-anim`: the box was already there
  // when the request was opened, so it never drew itself on) — see the rule in
  // styles.css. Whether the line arrived by drawing has nothing to do with how
  // it comes home: a collapse is not the box appearing, and every line the box
  // lands on is one the sheet's is retracting out of.
  const redrawPeekLine = (): void => {
    const el = anchorElRef.current;
    if (!el || reduce) return;
    const line = el.querySelector<SVGPathElement>('.connector-line');
    if (!line) return;
    el.classList.add('redrawing');
    line.style.animation = 'none';
    void line.getBoundingClientRect();
    line.style.animation = '';
    line.style.animationDuration = `${SHEET_DUR}ms`;
    // The shortened duration is *not* handed back at the end. The animation has
    // finished but is still applied (`both`, holding its last frame), so widening
    // it back to the draw-on's 520ms puts that same animation at 61% instead of
    // done — and it resumes, un-drawing two fifths of the line and drawing them
    // again just as the box lands (measured: a second 183ms draw). Nothing wants
    // it back: this <path> only ever animates again for another collapse, which
    // sets the duration itself, and a real draw-on belongs to a fresh one (the
    // connector is keyed on its route).
    const done = (): void => {
      el.classList.remove('redrawing');
    };
    line.addEventListener('animationend', done, { once: true });
    // A step landing mid-collapse can name a new turn, which remounts the
    // connector (see ActivityPeek's `key`) and takes this <path> with it — no
    // animationend, and `redrawing` would sit on the entry for good, costing
    // every later expand its lift fade.
    line.addEventListener('animationcancel', done, { once: true });
  };

  // Play the reverse FLIP — the box glides back onto the (possibly changed)
  // peek box, deflating to its height, the header content flies back down
  // onto the row, and the retraced line pulls back into the node — then
  // unmount.
  const requestClose = (): void => {
    if (closingRef.current) return;
    closingRef.current = true;
    setClosing(true);
    setMorphed(false);
    redrawPeekLine();
    const sheet = sheetRef.current;
    const box = boxRef.current;
    const feed = feedRef.current;
    const m = measure();
    if (sheet && box && m && !reduce) {
      const boxH = box.offsetHeight;
      const d = boxStart(m);
      if (anchorElRef.current) flyHead(anchorElRef.current, d, 'close');
      freezeFeed();
      // pin the box's current (auto) height so the reveal has a from-value
      box.style.transition = 'none';
      box.style.height = `${boxH}px`;
      void box.offsetWidth;
      box.style.transition = `${TRAVEL_TRANSITION}, ${REVEAL_TRANSITION}`;
      box.style.transform = `translate(${d.x}px, ${d.y}px)`;
      box.style.height = `${m.peek ? m.peek.height : 0}px`;
      box.style.borderRadius = '10px';
      // land shadowless like the peek box (or, shrinking to nothing, edgeless
      // and with the head strip's fill dissolved too), so nothing is left to
      // pop off with the unmount
      box.style.boxShadow = SHADOW_HIDDEN;
      if (!m.peek) {
        box.style.borderColor = 'transparent';
        headChrome(false, CHROME_TRANSITION);
      }
      // the open's bottom-anchored reveal in reverse: the feed's tail
      // converges on the shrinking box's bottom edge, so what lands is
      // exactly the tail the peek box shows
      if (feed && m.peek) {
        feed.style.transition = UNROLL_TRANSITION;
        feed.style.marginTop = `${m.peek.height - boxH}px`;
      }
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
  }, [items.length, thinking]);

  // Freeze the main content: block wheel/touch scroll anywhere except inside
  // the activity feed, so only the opened detail scrolls — the scrim already
  // covers the whole window (its fixed positioning isn't actually constrained
  // to the .detail pane despite being mounted inside it, at least in Chromium
  // as shipped here), so this closes off the pointer routes. The hook's
  // scroll-key half is redundant here (the capture-phase handler below
  // already takes those) but harmless.
  useBackdropScrollBlock(backdropRef, '.activity-feed');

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

  // Give the inline entry its contents back when the sheet goes away — the
  // reverse morph has landed everything back on its spots, so unlifting hands
  // off seamlessly. Runs for any unmount (close morph, or the sheet key
  // coalescing to null), so the entry is never left permanently stripped.
  //
  // A *layout* effect, so its cleanup runs in the same commit that takes the
  // sheet's own node out of the DOM rather than in the passive pass after it.
  // As an ordinary effect this was the collapse's own version of the open's
  // blink: one frame in which neither disc was painted.
  useLayoutEffect(() => {
    return () => {
      anchorElRef.current?.classList.remove('lifted');
    };
  }, []);

  // Keep the expanded sheet aligned to the pane if the window resizes while
  // open — the box and feed re-flow off its rect (their inline morph pixels
  // are cleared once a morph settles).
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
      {/* The sheet itself takes no pointer (see .activity-sheet): only the box
          does, so a click in the gutter beside it dismisses via the scrim —
          the stopPropagation here still catches clicks bubbling out of it. */}
      <aside
        ref={sheetRef}
        className={`activity-sheet ${opening ? 'opening' : ''} ${closing ? 'closing' : ''}`}
        onClick={(e) => e.stopPropagation()}
      >
        {trace && (
          <ActivityConnector
            key={trace.route.d}
            route={trace.route}
            dots={dots}
            onDotDone={onDotDone}
            draw
            retract={closing}
            view={trace.view}
            top={trace.top}
          />
        )}
        <div className="activity-sheet-box" ref={boxRef}>
          {/* the full-width head the row's content flies into — label left,
              stats right, the ✕ at the strip's right end. No loader of its
              own: the node still down on the timeline, lifted over the scrim
              for the duration, is the one loading indicator the open activity
              keeps. */}
          <div className="activity-head" ref={headRef}>
            <span className="activity-head-label" ref={headLabelRef}>
              {head.label}
            </span>
            <span className="peek-open" ref={headStatsRef}>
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
          {/* the crop lives here rather than on the box, so the head content
              flying in/out above stays visible outside the box's bounds */}
          <div className="activity-sheet-feedclip">
            <div className="activity-feed" ref={feedRef} onScroll={handleScroll}>
              {items.map((it, i) => (
                <ActItem key={i} it={it} history={i < history.current} />
              ))}
              {thinking && <ThinkingRow thinking={thinking} />}
            </div>
          </div>
        </div>
      </aside>
    </Backdrop>
  );
}
