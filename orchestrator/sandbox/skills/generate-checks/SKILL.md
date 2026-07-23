---
name: generate-checks
description: Generate a `.greenhouse/checks.yaml` (Greenhouse per-request CI checks manifest) from a repo's existing Google Cloud Build `cloudbuild.yaml` file(s). Use when asked to "add checks.yaml", "generate CI checks", or "turn cloudbuild into checks" so the project's submissions get CI checks that run on each review.
---

# Generating `.greenhouse/checks.yaml` from `cloudbuild.yaml`

Greenhouse runs per-request CI checks defined in a repo-committed
`.greenhouse/checks.yaml` (the config dir was renamed from `.adoption`; a repo
that already has an `.adoption/` dir and hasn't migrated is read from there
instead — see "Which config dir to use" below). This skill produces that file
for the repo you're working in by translating its existing Google Cloud Build
config into the equivalent Greenhouse manifest.

## Which config dir to use

Check the repo root: if it already has an `.adoption/` directory (e.g. an
existing `.adoption/Containerfile`) and no `.greenhouse/` directory yet, write
the manifest to `.adoption/checks.yaml` instead — Greenhouse reads EITHER
`.greenhouse/` OR `.adoption/` for a given repo, never a mix of the two, so
writing `checks.yaml` into a fresh `.greenhouse/` while the repo's
Containerfile extension is still under `.adoption/` would silently stop that
Containerfile from being read. Only use `.greenhouse/` when the repo has no
`.adoption/` dir at all, or already has a `.greenhouse/` dir.

## The target format

`checks.yaml` is a small YAML file — a top-level `checks:` list where
each item is a `{ name, run }` pair. Each `run` is executed with `bash -lc` at
the repo root, and its exit code decides pass/fail:

```yaml
checks:
  - name: build
    run: npm ci && npm run build
  - name: test
    run: |
      npm ci
      npm test
```

- `name` is a short label shown in the review's Checks tab (auto-numbered if
  omitted); keep names unique.
- `run` is a plain shell command — a single line, or a `|` block for multiple
  lines.
- The top-level `checks:` key is optional (a bare top-level list also parses),
  but include it for clarity.

There is **no** per-step container image: every check runs as a shell command
inside the task's own sandbox container, reusing whatever toolchain the project
provides (its Containerfile extension, if any, plus the language runtimes the
base image already ships). Cloud Build's per-step `gcr.io/cloud-builders/*`
images do **not** carry over — only the commands they run do.

## Steps

1. **Find the source.** Locate the Cloud Build config(s): `cloudbuild.yaml`,
   `cloudbuild.yml`, or files matching `cloudbuild*.y*ml` (also under
   subdirectories). If there are several (e.g. `cloudbuild.yaml` +
   `cloudbuild-release.yaml`), prefer the one that builds/tests on push and skip
   deploy/release-only configs, or ask the human which to use. If **none**
   exists, tell the human there is no `cloudbuild.yaml` to convert and stop —
   don't invent checks.

2. **Read each `steps:` entry.** A Cloud Build step is
   `{ name: <image>, args: [...], entrypoint?, dir?, env?, id? }`. Translate each
   step that represents a **verification** (build, lint, typecheck, test) into
   one check. **Skip** steps that only deploy, publish, push images, tag
   releases, or need cloud credentials / external network services — checks
   validate a submission, they don't ship it, and the sandbox is
   network-restricted so credentialed/deploy steps can't run anyway.

3. **Turn each step into a shell command:**
   - The command is `entrypoint` (default: the tool the builder image is named
     for — `gcr.io/cloud-builders/npm` → `npm`, `gcr.io/cloud-builders/go` →
     `go`, `python` → `python`, `maven` → `mvn`) followed by `args`.
     E.g. `{ name: gcr.io/cloud-builders/npm, args: [ci] }` → `npm ci`;
     `{ name: node, entrypoint: bash, args: [-c, "npm run build"] }` →
     `npm run build`.
   - Prefix with `cd <dir> && …` when the step sets `dir:`.
   - Prepend `env` assignments the check genuinely needs
     (`FOO=bar npm run build`); drop cloud/secret ones.
   - Collapse a `bash -c "…"` / `sh -c "…"` step to just the inner script.
   - Use the step `id` (or a short verb from the args — `build`, `test`, `lint`,
     `typecheck`) as `name`.

4. **Merge trivially-chained setup.** If a step is pure setup for the next (e.g.
   `npm ci` before `npm test`), fold it into that check with `&&` or a `|` block
   so a fresh container still passes, rather than emitting a bare install step
   that does nothing observable on its own. Prefer a few meaningful checks
   (build, test, lint) over a 1:1 transcription of every step.

5. **Write `checks.yaml`** at the repo root, under whichever config dir
   "Which config dir to use" above resolved to (create the dir if needed).
   Preserve step order.

6. **Sanity-check** the result: each `run` should be a command the sandbox can
   actually execute (its toolchain exists, no `gcloud`/`docker push`/network
   deploy). If a step can't be represented safely, leave it out rather than
   emitting a check that will always error.

## Report

In your `submit_for_review` reply, show the generated `checks.yaml`,
list which `cloudbuild.yaml` step each check came from, and call out any steps
you deliberately dropped (deploy/publish/credentialed) so the human knows the
manifest is intentionally a subset.
