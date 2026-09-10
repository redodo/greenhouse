# Observability — a third project page

A proposal for **Insights**, a project page alongside `Requests` and `Codebase`
(`app/src/renderer/src/App.tsx`'s `PROJECT_PAGES`) that surfaces real usage
data from the *deployed* application a project's repo produces, and lets a
human turn a metric anomaly into a Request with the supporting data already
attached — the "layer on top of Requests that generates Requests" that
`Codebase` (code-driven refactor requests) also aims at, but sourced from
production behavior instead of static analysis.

> Companion to [`orchestrator.md`](./orchestrator.md) (task/project schema this hangs off of) and
> [`mcp-contract.md`](./mcp-contract.md) (how a Request's `request_text` is seeded).

---

## 1. Why not just point this at Datadog/Honeycomb/etc.

The obvious shortcut — "add a Datadog widget" — was explicitly ruled out:
it locks the feature to whichever vendor the human already runs (or forces one
on them if they don't), and turns "inform a Request" into "call vendor X's
API and hope its query language and auth model fit." Instead:

- **Greenhouse owns a minimal, open event stream and its storage.** Any
  app can emit into it with a five-line HTTP POST, no vendor SDK required.
- **Existing vendor tooling becomes an optional *export* target, not a
  dependency.** A human who already pays for Datadog can point an exporter at
  it; a human with nothing set up still gets the core feature. Neither path is
  privileged in the data model.
- **The stored shape stays intentionally tiny** (§3) so it never grows into a
  competing full APM product — this is "just enough signal to draft a good
  Request," not dashboards-as-a-service.

## 2. Ingestion

```
deployed app  ──POST /v1/ingest (project ingestion token)──►  orchestrator
                 { events: [{ name, ts, properties, session_id? }, ...] }
```

- One new unauthenticated-except-for-token HTTP endpoint on the orchestrator
  process (it already listens for the app's stdio protocol; this is an
  additional small `http.createServer` alongside it — see open items on
  whether that's the right home vs. a standalone collector binary).
- **Ingestion token** is generated per-project (alongside `project.id`) at
  project-creation time, analogous to the Anthropic OAuth token already
  managed under `~/.greenhouse/` (or `~/.adoption/` — see
  `orchestrator/src/config.ts`'s `resolveHomeDir`) — copy-paste it into the deployed app's env,
  same motion as any "add an API key" integration, but it authenticates
  *inbound* writes to *your own* orchestrator, not a third party.
- Batched client-side and POSTed on an interval or buffer-full — the wire
  format is deliberately plain JSON, not a binary protocol, so "integrate"
  can mean "curl it from a shell hook" for a first spike, no SDK required.
- No PII requirement: `properties` is an opaque human-supplied JSON blob;
  `session_id` if present is expected to already be an app-side opaque
  identifier, not a nice-to-have the collector invents.

## 3. Storage (SQLite, alongside `task`/`project` in [`orchestrator.md`](./orchestrator.md) §2/§2a)

```sql
CREATE TABLE metric_event (
  id          TEXT PRIMARY KEY,
  project_id  TEXT NOT NULL,          -- REFERENCES project(id)
  name        TEXT NOT NULL,          -- e.g. 'checkout.error', 'search.query'
  ts          INTEGER NOT NULL,       -- client-supplied event time
  properties  TEXT,                    -- opaque JSON blob
  session_id  TEXT,
  received_at INTEGER NOT NULL         -- host clock, for ingestion-lag/debugging
);
CREATE INDEX idx_metric_event_project_name_ts ON metric_event(project_id, name, ts);
```

- Raw events are downsampled into hourly `(project_id, name, bucket_start,
  count, error_count)` rollups on ingest, matching how the review view keeps
  a derived/immutable-anchor split ([`review-view.md`](./review-view.md) §5) — the rollup is the
  cheap thing the UI queries; raw rows are the source of truth for drill-down
  and are pruned on a retention window (see open items).
- This reuses the orchestrator's own SQLite rather than introducing a second datastore —
  consistent with this repo's zero-new-runtime-dependency stance
  ([`CLAUDE.md`](../CLAUDE.md)'s orchestrator section).

## 4. The Insights page

- Per-`name` sparkline of volume over time, an error-rate line where
  `properties.error` (or a configurable field) is truthy, and a simple
  threshold rule ("this bucket's rate is > N× the trailing 7-bucket median")
  that flags an anomaly — deliberately not real anomaly detection for v1; see
  open items.
- Each flagged anomaly (or any manually-selected time range) has a **"Draft
  request"** action that opens the existing new-request flow (a draft in
  its own window, `DraftDetail.tsx`) with `request_text` pre-filled: the metric name,
  the window, the delta, and a handful of representative `properties` blobs —
  the human still reviews and submits it like any other Request. This
  deliberately mirrors `Codebase`'s not-yet-built "inspect the codebase, ask
  for a refactor" idea, but the trigger is a production signal instead of a
  human reading source.
- No auto-filed Requests in v1 — keeping a human in the loop between "anomaly
  detected" and "agent starts working" matches this repo's core principle
  that the only way work starts is a human-authored `request_text`
  ([`README.md`](./README.md)'s core principles). Revisit once false-positive rate on the
  threshold rule is known.

## 5. Open items

- **Where the ingestion endpoint lives.** Folded into the existing
  orchestrator process (simplest, but gives it a second listening surface
  next to the stdio bridge — see [`CLAUDE.md`](../CLAUDE.md)'s process-topology diagram) vs.
  a separate small collector binary the human runs next to their deployed
  app and points at the orchestrator's DB. Leaning toward the former for v1
  and splitting out later only if the ingestion volume actually warrants it.
- **Retention window** for raw `metric_event` rows (rollups are cheap to keep
  indefinitely; raw rows are not) — needs a number, probably a settings-store
  entry alongside `MAX_CONCURRENT` ([`orchestrator.md`](./orchestrator.md) §11).
- **Exporter adapters** (optional forward-to-Datadog/Honeycomb/Grafana) are
  explicitly out of scope for v1; only worth building once the open ingestion
  path itself is validated.
- **Anomaly rule quality.** The trailing-median threshold in §4 is a
  placeholder; revisit once there's real event volume to tune against.
