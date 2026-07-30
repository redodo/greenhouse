# The capture harness: one CDP driver, one review harness, one fixture

`app/scripts/` exists to produce **review artifacts** — the screenshots and gifs
that let a human judge a UI change without checking the branch out. It had grown
to ~11.1k lines across 18 `harness-*.tsx`, 26 `screenshot-*.sh` and the `bench-*`
set, and every capture script re-implemented the same three things: a stubbed
`window.api`, a fake `Review`/`Task`/`DiffFile`, and a ~130-line Chrome
DevTools Protocol driver (target discovery, `send()`, `evalJs`, `click()`,
screencast → frames → still/gif).

![What a capture script depends on, before and after](./capture-harness.svg)

## What moved

| | Was | Is |
| --- | --- | --- |
| CDP driving | a heredoc copy in each of 26 scripts | [`app/scripts/lib/cdp.mjs`](../app/scripts/lib/cdp.mjs) |
| Xvfb + Electron + ffmpeg | a preamble copy in each of 26 scripts | [`app/scripts/lib/harness.sh`](../app/scripts/lib/harness.sh) |
| The review harness | 3 × (`.tsx` + `.html`) | [`app/scripts/harness-review.tsx`](../app/scripts/harness-review.tsx), fixture picked by `?fixture=` |
| `window.api` stubs | an untyped object literal per harness | [`app/scripts/lib/stub-api.ts`](../app/scripts/lib/stub-api.ts) (`Partial<Window['api']>`) |
| Harness fixtures | a `Task`/`Review` literal per harness | [`app/src/renderer/src/test-fixtures.ts`](../app/src/renderer/src/test-fixtures.ts), the module the tests already use |

A capture script now contains only what makes it that capture — which elements
it drives, and when it grabs a frame:

```sh
source scripts/lib/harness.sh
harness_setup screenshot-doc-sheet 1280x800
harness_bundle scripts/harness-doc-sheet.tsx
harness_start "$(pwd)/scripts/harness-doc-sheet.html"

CDP_PORT="$PORT" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';
await run(async (page) => {
  const cast = await page.screencast();
  await page.clickAt(x, y);
  await cast.stop();
  cast.save(`${out}-open.png`, cast.at(tClick + 1200));
});
EOF
```

Adding a review capture is an entry in `harness-review.tsx`'s `FIXTURES` map
(a diff, a task, and the `window.api` answers that flow needs), not a new
`.tsx`/`.html`/`.sh` trio.

## Line count

| | Before | After | |
| --- | ---: | ---: | ---: |
| `app/scripts/` | 11,103 | 9,233 | **−1,870** |

## Why nothing typechecked the harnesses

`bun run typecheck` already covered the app and the tests. It did not cover
`app/scripts/`, and nothing else reads types there either — `esbuild` bundles a
harness by stripping them. So a harness fixture that drifted from its type stayed
silently wrong, and three had:

**Three harnesses were stubbing `lspQuery` with the pre-`status` LSP shape**
(`{supported: true, …}` instead of `{status: 'ok', …}`). `lsp-peek.tsx` stopped
understanding that answer some time ago, so `screenshot-deep-dive.sh`,
`screenshot-dep-peek.sh`, `screenshot-sheet-stack.sh` and
`screenshot-sheet-close.sh` had all been failing — the peek never rendered, and
the script died on the element it then couldn't click.

`tsconfig.scripts.json` adds `scripts/**/*.tsx` to `bun run typecheck`, and
`lib/stub-api.ts` types each stub as `Partial<Window['api']>` so its *answers*
are read against the real signatures. That is what makes the next such rename
fail at the fixture instead of in a capture nobody ran.

## Verification

The refactor is supposed to change no output, so the proof is the outputs
themselves: every `screenshot-*.sh` run on the unmodified base (twice, to learn
which captures are stable at all) and again after, PNGs md5'd.

Against the base this branch was first written on (23 scripts, 67 artifacts):

| | Count | |
| --- | ---: | --- |
| byte-identical to the baseline | 37 | |
| absent from the baseline | 12 | the four scripts broken by the stale LSP stub; they produce output again |
| unstable in the baseline itself | 10 | differ between **two runs of the unmodified code** — gifs, live clocks, the real crash report's tmp paths |
| newly different, explained | 8 | below |

The eight:

- `codebase-loc*.png` (3) — this capture runs the orchestrator's own line counter
  over *this repo*, so the numbers it renders move when the repo does:
  `app` 35k → 33k, `app/scripts` 8.1k → 6.5k. That is the change, drawn.
- `error-boundary*.png` (3) — the only differing pixels are the wall-clock time
  in the request row (`07:29` vs `08:03`).
- `config-exit.gif` (1) — a gif of a screencast; frame timings are never
  reproducible (the baseline captured 23 frames over 1.90s, the after 24 over
  1.86s).
- `review-state-set.png` (1) — bistable: it flips between two renderings ~30
  antialiased pixels apart, independent of this change. Three runs after the
  change: two matched the baseline byte-for-byte, one didn't.

Three more capture scripts (`screenshot-convo-thread.sh`,
`screenshot-claude-update.sh`, `screenshot-usage-hold.sh`) landed on `main` while
this was in review, each with its own copy of the driver. They were converted on
rebase and verified the same way — all six of their artifacts are byte-identical
to what the unconverted scripts produce. The whole 26-script suite runs green on
the rebased branch.

Both suites pass: the renderer tests, and `bun run typecheck` clean over all
three projects.

## What deliberately did not move

`scripts/bench-*.sh` still carries its own CDP copy. Those scripts *measure*
rather than capture, so an equivalent-output argument doesn't apply to them —
moving them is its own change, with its own before/after numbers to defend.
