// What the detail pane shows when a project is open and no request is selected:
// one card per request whose agent is running a turn, each with the request's
// title, its properties, the running turn's tokens, cost and step count, its
// actions, the request's live activity (ActivityCard), and a reply box under
// it. So the human can follow and answer every running agent from one place
// without opening each request in turn.
//
// "Running" is `run_state === 'running'`, which is what gives a sidebar row its
// spinner, and includes a paused turn: pausing from a card's header keeps the
// card on screen, showing Resume.
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Task } from './env';
import { ActivityCard, ActivityStats, useActivity, useDisplayFrame, useImageBuildLog, useThinking } from './ActivityPane';
import { agentStatus, buildingImage } from './agent-status';
import ConversationComposer from './ConversationComposer';
import { splitAttachments, useAttachments } from './attachments';
import { loadComposerDraft } from './composer-draft';
import { useConversation } from './RequestDetail';
import { splitTurnActivity } from './request-derived';
import { NewWindowIcon } from './icons';
import { useActionError } from './action-error';

export default function ProjectOverview({
  tasks,
  onOpen,
}: {
  /** The project's requests whose agent is running a turn, in sidebar order. */
  tasks: Task[];
  /** Select a request in the main pane. */
  onOpen: (taskId: string) => void;
}): React.ReactElement {
  // A request that stops running keeps its card on screen while the card
  // collapses (CardSlot), at the position it had. A request that runs again
  // before that ends is taken off this list and shows as a running card again.
  const [leaving, setLeaving] = useState<{ task: Task; index: number }[]>([]);
  const prev = useRef(tasks);
  useLayoutEffect(() => {
    const ids = new Set(tasks.map((t) => t.id));
    const gone = prev.current.flatMap((task, index) => (ids.has(task.id) ? [] : [{ task, index }]));
    prev.current = tasks;
    setLeaving((l) => {
      const kept = l.filter((x) => !ids.has(x.task.id));
      return gone.length === 0 && kept.length === l.length ? l : [...kept, ...gone];
    });
  }, [tasks]);
  const slots = tasks.map((task) => ({ task, leaving: false }));
  for (const { task, index } of leaving) {
    if (!slots.some((x) => x.task.id === task.id)) slots.splice(Math.min(index, slots.length), 0, { task, leaving: true });
  }

  // Cards present when the overview opens are already there; only a card added
  // after the first paint grows in.
  const painted = useRef(false);
  const appearing = painted.current;
  useEffect(() => {
    painted.current = true;
  });

  // When the order of the cards changes, each card that stays plays its move
  // from its old place (FLIP). The old places have to be read before React
  // commits the new order, so they are read here during render, from the DOM
  // the previous commit left, once per new order.
  const listRef = useRef<HTMLDivElement>(null);
  const order = slots.map((x) => x.task.id).join(' ');
  const lastOrder = useRef(order);
  const oldTops = useRef<Map<string, number> | null>(null);
  if (order !== lastOrder.current) {
    lastOrder.current = order;
    oldTops.current = slotTops(listRef.current);
  }
  useLayoutEffect(() => {
    const before = oldTops.current;
    oldTops.current = null;
    if (!before || reducedMotion()) return;
    for (const [id, top] of slotTops(listRef.current)) {
      const from = before.get(id);
      const el = listRef.current?.querySelector<HTMLElement>(`[data-slot="${CSS.escape(id)}"]`);
      if (from === undefined || Math.abs(from - top) < 1) continue;
      el?.animate?.([{ transform: `translateY(${from - top}px)` }, { transform: 'translateY(0px)' }], {
        duration: SLOT_MS,
        easing: M3_EMPHASIZED_DECELERATE,
        composite: 'add',
      });
    }
  });

  if (slots.length === 0) {
    return <div className="placeholder">No agent is running. Select a request, or create a new one.</div>;
  }
  return (
    <div className="overview" ref={listRef}>
      <h2 className="overview-head">
        {tasks.length} running request{tasks.length === 1 ? '' : 's'}
      </h2>
      {slots.map(({ task, leaving: isLeaving }) => (
        <CardSlot
          key={task.id}
          id={task.id}
          appear={appearing}
          leaving={isLeaving}
          onGone={() => setLeaving((l) => l.filter((x) => x.task.id !== task.id))}
        >
          <OverviewCard task={task} onOpen={onOpen} />
        </CardSlot>
      ))}
    </div>
  );
}

const SLOT_MS = 240;
// --m3-emphasized-decelerate, for el.animate(), which cannot read a CSS variable.
const M3_EMPHASIZED_DECELERATE = 'cubic-bezier(0.05, 0.7, 0.1, 1)';
const reducedMotion = (): boolean => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

// Each card's offsetTop in the overview, which is the cards' offsetParent.
function slotTops(list: HTMLElement | null): Map<string, number> {
  const tops = new Map<string, number>();
  list?.querySelectorAll<HTMLElement>('[data-slot]').forEach((el) => tops.set(el.dataset.slot!, el.offsetTop));
  return tops;
}

// One card's place in the overview. A card added after the first paint grows
// from no height and fades in; a card whose request stopped running shrinks
// to no height and fades out, and `onGone` then removes it. The animated
// bottom margin goes from minus the overview's 14px gap to 0, so the gap
// grows and shrinks with the card instead of appearing or disappearing at
// once, and the cards below move with it.
function CardSlot({
  id,
  appear,
  leaving,
  onGone,
  children,
}: {
  id: string;
  appear: boolean;
  leaving: boolean;
  onGone: () => void;
  children: React.ReactNode;
}): React.ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  const [grow] = useState(appear);
  const shown = (h: number): Keyframe => ({ height: `${h}px`, opacity: 1, marginBottom: '0px', overflow: 'hidden' });
  const hidden: Keyframe = { height: '0px', opacity: 0, marginBottom: '-14px', overflow: 'hidden' };
  useLayoutEffect(() => {
    const el = ref.current;
    if (!grow || !el?.animate || reducedMotion()) return;
    el.animate([hidden, shown(el.offsetHeight)], { duration: SLOT_MS, easing: M3_EMPHASIZED_DECELERATE });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const gone = useRef(onGone);
  gone.current = onGone;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!leaving) return;
    if (!el?.animate || reducedMotion()) {
      gone.current();
      return;
    }
    const anim = el.animate([shown(el.offsetHeight), hidden], {
      duration: SLOT_MS,
      easing: M3_EMPHASIZED_DECELERATE,
      fill: 'forwards',
    });
    anim.onfinish = () => gone.current();
    return () => anim.cancel();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leaving]);
  return (
    <div className={`overview-slot ${leaving ? 'leaving' : ''}`} ref={ref} data-slot={id}>
      {children}
    </div>
  );
}

function OverviewCard({ task, onOpen }: { task: Task; onOpen: (taskId: string) => void }): React.ReactElement {
  // The same sources RequestDetail reads for its live box. The conversation is
  // read only to tell the running turn's steps from the finished turns' ones
  // (splitTurnActivity); without it the previous turn's steps would show in the
  // box until the new turn's first step arrived.
  const { items: activity, ready: activityReady } = useActivity(task.id);
  const { messages, loading } = useConversation(task.id);
  const building = buildingImage(task);
  const buildLog = useImageBuildLog(task.id, building);
  const running = task.run_state === 'running';
  const thinking = useThinking(task.id, running);
  const display = useDisplayFrame(task.id, running);
  const { loose } = splitTurnActivity(activity, messages);
  const status = agentStatus(task);
  // Reads and writes the same saved draft as the request's own reply box, so
  // text typed here is still there after opening the request, and back.
  const attach = useAttachments(() => splitAttachments(loadComposerDraft(task.id)).attachments);

  const failure = useActionError();
  const addContextDir = async (): Promise<void> => {
    const dir = await window.api.pickDirectory();
    if (!dir) return;
    try {
      await window.api.addContextDir(task.id, dir);
    } catch (e) {
      failure.report('Add context directory', e);
    }
  };
  // The reply box messages the agent while it works, as RequestDetail's does in
  // these lifecycles. A turn that has just asked its questions or submitted is
  // about to leave this list, and its answer or review belongs in the request
  // itself, so the card has no box for it.
  const canMessage = ['QUEUED', 'WORKING', 'REBASING'].includes(task.lifecycle);
  // Until it is clicked the reply box is a one-line placeholder, so a card is
  // mostly its activity rather than a toolbar most cards never use. A saved
  // draft (text or attachments) opens the full box at once, so it stays visible,
  // but without taking the focus, which only the click asks for. Sending folds
  // the box back to the placeholder.
  const [composing, setComposing] = useState<'draft' | 'clicked' | null>(() =>
    loadComposerDraft(task.id).trim() ? 'draft' : null,
  );

  const details = [task.base_branch, task.model, task.effort].filter(Boolean).join(' · ');

  return (
    <article className="overview-card">
      <header className="overview-card-head">
        <button className="overview-card-title" title="Open this request" onClick={() => onOpen(task.id)}>
          {task.title || <em>untitled</em>}
        </button>
        <span className="overview-card-props" title={details}>
          {details}
        </span>
        {/* The running turn's readout, which the conversation shows on its
            activity row. No lifecycle badge: every card here is a running
            request, and the activity under the head says what it is doing. */}
        <button className="overview-card-stats peek-open" title="Open this request" onClick={() => onOpen(task.id)}>
          <ActivityStats
            tokens={task.current_turn_tokens_used ?? 0}
            cached={task.current_turn_cache_read_tokens ?? 0}
            input={task.current_turn_input_tokens ?? 0}
            output={task.current_turn_output_tokens ?? 0}
            cacheCreation={task.current_turn_cache_creation_tokens ?? 0}
            cost={task.current_turn_cost_usd ?? 0}
            count={loose.length}
          />
        </button>
        <span className="overview-card-actions">
          {task.paused ? (
            <button className="pause-btn" title="Resume the agent" onClick={() => window.api.resumeTask(task.id)}>
              <span aria-hidden="true">▶</span>
              <span className="btn-label">Resume</span>
            </button>
          ) : (
            <button
              className="pause-btn"
              title="Pause the agent (freezes it; resume continues)"
              onClick={() => window.api.pauseTask(task.id)}
            >
              <span aria-hidden="true">⏸</span>
              <span className="btn-label">Pause</span>
            </button>
          )}
          <button
            className="overview-card-icon"
            title="Open in new window"
            aria-label="Open in new window"
            onClick={() => window.api.openTaskWindow(task.id)}
          >
            <NewWindowIcon />
          </button>
        </span>
      </header>
      <div className="overview-card-body">
        {failure.node}
        {/* Held back until the conversation has loaded, as in RequestDetail:
            until then splitTurnActivity cannot tell which steps are this turn's.
            Clicking the box opens the request, where the side sheet with every
            step is one more click away. */}
        {!loading && (
          <ActivityCard
            items={loose}
            status={status.label}
            spin={status.spin}
            thinking={thinking}
            taskId={task.id}
            display={display.frame}
            building={building}
            buildLog={buildLog}
            settled={activityReady}
            onOpen={() => onOpen(task.id)}
          />
        )}
        {canMessage && !composing && (
          <button className="overview-card-reply" onClick={() => setComposing('clicked')}>
            Message the agent…
          </button>
        )}
        {canMessage && composing && (
          <ConversationComposer
            taskId={task.id}
            mode="update"
            attach={attach}
            pendingComments={0}
            contextTokens={task.context_tokens}
            paused={!!task.paused}
            canInterrupt={running}
            onAddContextDir={addContextDir}
            focusShortcut={false}
            autoFocus={composing === 'clicked'}
            onSent={() => setComposing(null)}
          />
        )}
      </div>
    </article>
  );
}
