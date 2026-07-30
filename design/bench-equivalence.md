# Moving the benchmarks onto lib/cdp.mjs: the equivalence proof

[`capture-harness.md`](./capture-harness.md) moved 26 `screenshot-*.sh` onto one
CDP module and one shell harness, and left the eight `bench-*.sh` behind on
purpose: those *measure* rather than capture, so "every PNG is byte-identical" —
the argument that carried the captures — says nothing about them. This is the
argument that does carry them.

## How it was run

Two checkouts of the same repo, one at the unmodified base and one at the
converted branch, sharing one `app/node_modules` and one `app/out` build (so
`bench-startup.sh` times the *same* bundle on both sides and only the driver
differs). Each script was then run **7 times per side, interleaved** — base,
head, base, head, one at a time on an otherwise idle machine — so drift over the
~30 minutes lands on both sides instead of on whichever ran second.

112 runs. Every metric each script prints, on both sides, is below.

## The result

![Every bench metric after the migration, against its own run-to-run noise](./bench-equivalence.svg)

- **42 of the 109 metrics were identical in all 14 runs** — every
  `RecalcStyleCount`/`LayoutCount`, every `domCount`, every screencast `frames`,
  and five of `bench-flip`'s six animation counts. These are the ones a driver
  change *could* have broken silently — where a mis-sequenced `waitFor` or a
  phase measured against a half-built page shows up as a different integer, not
  as noise — and none did.
- **62 of the remaining 67 land inside the range the unmodified script already
  covered over its own 7 runs.**
- The **5 that don't** miss by +1.3%, −1.3%, +0.8%, +0.8% and +12.5%, and all
  five still overlap the base range. The +12.5% is
  `bench-review-typing`'s `oldResult.RecalcStyleDuration`, which is 0.003 s
  reported to four decimals — one quantum of the value.

Nothing in either direction survives the noise, including the one metric that
could plausibly have moved: `bench-startup`'s `rows` (166 ms → 168 ms, base
range 156–170). That is the milestone the probe polls for, and `connect()` now
spends two extra round trips on `Page.enable`/`Runtime.enable` before it starts
polling. It doesn't show.

## What did change: the benches stop dying on a stale display

The 112 runs above are the *successful* ones. On the first pass, **5 of the 56
base-side runs failed outright** and 0 of the 56 converted ones did:

```
ERR Error: no page target found: undefined
```

Every capture and bench picks its X display number at random out of 100–899, and
`kill -9` on Xvfb leaves `/tmp/.X<n>-lock` behind — 123 of those had accumulated
by the end of the campaign, so roughly one run in seven now picks a number that
is already locked. The old inline preamble launched Xvfb blind:

```sh
Xvfb ":$DISPLAY_NUM" ... &
sleep 0.7
setsid env DISPLAY=":$DISPLAY_NUM" "$EL" ...
```

Xvfb exits immediately on a taken lock, the script sails on, Electron dies with
"Missing X server or $DISPLAY", and the failure surfaces 15 seconds later as a
CDP timeout. `harness.sh`'s `harness_xvfb` — the retry loop the captures have had
since [`capture-harness.md`](./capture-harness.md), now split out of
`harness_start` so `bench-startup.sh` can bring up one display and launch
Electron on it repeatedly — checks the lock, waits for the socket to actually
appear, and tries another number. The five failed base runs were re-run to keep
both sides at n=7; the converted scripts never needed one.

## And a bug the campaign turned up in the shared cleanup

One seeded `HOME` was left behind in `/tmp` at the end — from the base-side
`bench-startup.sh` run whose Electron had already died. `_harness_cleanup` in
`lib/harness.sh` (and, identically, every inline `cleanup()` it replaced) opened
with:

```sh
[ -n "${ELECTRON_PID:-}" ] && kill -9 -- "-$ELECTRON_PID" 2>/dev/null
```

Killing an already-dead process group fails, and under `set -e` a failing last
command of an `&&` list abandons the rest of the handler. So the `harness_atexit`
list below it — the screencast temp dir, the esbuild bundle,
`bench-startup.sh`'s seeded `HOME` — never ran, **and the script exited 1
however well the capture went**, so `bash scripts/screenshot.sh && …` would drop
the `&&`. Both kills now end in `|| true`:

```
$ bash trapcheck.sh   # ELECTRON_PID set to a dead pid
before: exit=1, atexit temp dir removed: NO
after:  exit=0, atexit temp dir removed: yes
```

That one is shared with all 26 capture scripts, not just the benches.

## One honest wobble, on the base side

`bench-flip.sh`'s `rect.reorder` reported **21 instead of 80 in one of the seven
base runs** (and 80 in all seven converted ones). That is the harness's *pre-fix*
measurement path — `getBoundingClientRect` while transforms are live, which is
precisely the flakiness the benchmark exists to demonstrate — flaking in the
unmodified script. It is not a shift introduced here, but it is why that row's
grey bar runs off the left edge of the chart.

## Every metric, both sides

Median (min–max) over 7 runs each. "before" is the unmodified script, "after" is
the same script driven through `lib/cdp.mjs`.

#### `bench-scroll.sh` — 7 runs before, 7 after

| metric | before: median (min–max) | after: median (min–max) | median shift | vs. before’s own spread |
| --- | ---: | ---: | ---: | --- |
| `oldResult.wallMs` | 1494.9 (1462.7–1563.8) | 1496.9 (1477.1–1580.2) | +0.1% | inside it |
| `oldResult.RecalcStyleDuration` | 0.892 (0.871–0.946) | 0.914 (0.878–0.927) | +2.5% | inside it |
| `oldResult.LayoutDuration` | 0.266 (0.238–0.274) | 0.261 (0.220–0.305) | -2.2% | inside it |
| `oldResult.RecalcStyleCount` | 464 (464–464) | 464 (464–464) | +0.0% | identical every run |
| `oldResult.LayoutCount` | 136 (136–136) | 136 (136–136) | +0.0% | identical every run |
| `oldResult.ScriptDuration` | 0.017 (0.016–0.018) | 0.017 (0.016–0.018) | +0.6% | inside it |
| `oldResult.TaskDuration` | 1.253 (1.228–1.344) | 1.258 (1.230–1.330) | +0.3% | inside it |
| `newResult.wallMs` | 486.8 (472.4–501.2) | 476 (471.2–486.2) | -2.2% | inside it |
| `newResult.RecalcStyleDuration` | 0.086 (0.079–0.095) | 0.086 (0.080–0.091) | +0.7% | inside it |
| `newResult.LayoutDuration` | 0.042 (0.028–0.051) | 0.036 (0.025–0.053) | -14.8% | inside it |
| `newResult.RecalcStyleCount` | 64 (64–64) | 64 (64–64) | +0.0% | identical every run |
| `newResult.LayoutCount` | 20 (20–20) | 20 (20–20) | +0.0% | identical every run |
| `newResult.ScriptDuration` | 0.006 (0.005–0.007) | 0.005 (0.005–0.006) | -1.8% | inside it |
| `newResult.TaskDuration` | 0.219 (0.197–0.243) | 0.215 (0.193–0.227) | -1.9% | inside it |

#### `bench-files-changed.sh` — 7 runs before, 7 after

| metric | before: median (min–max) | after: median (min–max) | median shift | vs. before’s own spread |
| --- | ---: | ---: | ---: | --- |
| `oldResult.wallMs` | 1271.1 (1257.5–1291.9) | 1291.5 (1244.6–1307.1) | +1.6% | inside it |
| `oldResult.domCount` | 630361 (630361–630361) | 630361 (630361–630361) | +0.0% | identical every run |
| `oldResult.RecalcStyleDuration` | 0.921 (0.887–0.983) | 0.934 (0.897–0.988) | +1.4% | inside it |
| `oldResult.LayoutDuration` | 1.568 (1.527–1.621) | 1.565 (1.504–1.614) | -0.2% | inside it |
| `oldResult.RecalcStyleCount` | 1 (1–1) | 1 (1–1) | +0.0% | identical every run |
| `oldResult.LayoutCount` | 2 (2–2) | 2 (2–2) | +0.0% | identical every run |
| `oldResult.ScriptDuration` | 1.631 (1.612–1.640) | 1.653 (1.589–1.663) | +1.3% | median outside, ranges overlap |
| `oldResult.TaskDuration` | 4.612 (4.579–4.740) | 4.669 (4.563–4.760) | +1.2% | inside it |
| `newResult.wallMs` | 100.6 (91.8–106) | 93.8 (92.3–106.2) | -6.8% | inside it |
| `newResult.domCount` | 5492 (5492–5492) | 5492 (5492–5492) | +0.0% | identical every run |
| `newResult.RecalcStyleDuration` | 0.007 (0.006–0.008) | 0.007 (0.007–0.008) | +2.9% | inside it |
| `newResult.LayoutDuration` | 0.009 (0.008–0.011) | 0.009 (0.007–0.011) | -2.1% | inside it |
| `newResult.RecalcStyleCount` | 1 (1–1) | 1 (1–1) | +0.0% | identical every run |
| `newResult.LayoutCount` | 1 (1–1) | 1 (1–1) | +0.0% | identical every run |
| `newResult.ScriptDuration` | 0.017 (0.015–0.021) | 0.018 (0.015–0.020) | +6.6% | inside it |
| `newResult.TaskDuration` | 0.102 (0.093–0.110) | 0.096 (0.094–0.108) | -6.1% | inside it |

#### `bench-list.sh` — 7 runs before, 7 after

| metric | before: median (min–max) | after: median (min–max) | median shift | vs. before’s own spread |
| --- | ---: | ---: | ---: | --- |
| `oldResult.wallMs` | 12322 (12179.1–12484.4) | 12220.5 (11609.8–12356) | -0.8% | inside it |
| `oldResult.commitTotal` | 9462.4 (9337.7–9556.7) | 9369.7 (8763.7–9472) | -1.0% | inside it |
| `oldResult.RecalcStyleDuration` | 0 (0–0) | 0 (0–0) | — | identical every run |
| `oldResult.LayoutDuration` | 0 (0–0) | 0 (0–0) | — | identical every run |
| `oldResult.RecalcStyleCount` | 0 (0–0) | 0 (0–0) | — | identical every run |
| `oldResult.LayoutCount` | 0 (0–0) | 0 (0–0) | — | identical every run |
| `oldResult.ScriptDuration` | 11.2 (11.1–11.3) | 11.1 (10.5–11.2) | -0.8% | inside it |
| `oldResult.TaskDuration` | 12.4 (12.3–12.6) | 12.3 (11.7–12.4) | -0.9% | inside it |
| `newResult.wallMs` | 4988 (4981.1–4993) | 4981.4 (4976.8–4992.9) | -0.1% | inside it |
| `newResult.commitTotal` | 438.6 (405.4–463.6) | 419 (383.7–441.5) | -4.5% | inside it |
| `newResult.RecalcStyleDuration` | 0.022 (0.020–0.023) | 0.020 (0.018–0.027) | -6.0% | inside it |
| `newResult.LayoutDuration` | 0.163 (0.135–0.172) | 0.162 (0.139–0.164) | -0.2% | inside it |
| `newResult.RecalcStyleCount` | 113 (113–113) | 113 (113–113) | +0.0% | identical every run |
| `newResult.LayoutCount` | 151 (151–151) | 151 (151–151) | +0.0% | identical every run |
| `newResult.ScriptDuration` | 0.872 (0.813–0.942) | 0.844 (0.760–0.867) | -3.3% | inside it |
| `newResult.TaskDuration` | 1.811 (1.625–2.047) | 1.742 (1.554–1.789) | -3.8% | inside it |

#### `bench-review-reload.sh` — 7 runs before, 7 after

| metric | before: median (min–max) | after: median (min–max) | median shift | vs. before’s own spread |
| --- | ---: | ---: | ---: | --- |
| `oldResult.wallMs` | 768.7 (756.9–781.3) | 763.4 (751.3–775.9) | -0.7% | inside it |
| `oldResult.fileRenders` | 139 (136–147) | 139 (129–145) | +0.0% | inside it |
| `oldResult.RecalcStyleDuration` | 0 (0–0) | 0 (0–0) | — | identical every run |
| `oldResult.LayoutDuration` | 0 (0–0) | 0 (0–0) | — | identical every run |
| `oldResult.RecalcStyleCount` | 0 (0–0) | 0 (0–0) | — | identical every run |
| `oldResult.LayoutCount` | 0 (0–0) | 0 (0–0) | — | identical every run |
| `oldResult.ScriptDuration` | 0.725 (0.716–0.743) | 0.725 (0.712–0.733) | -0.1% | inside it |
| `oldResult.TaskDuration` | 0.770 (0.760–0.786) | 0.766 (0.755–0.779) | -0.5% | inside it |
| `newResult.wallMs` | 534.2 (515.7–558.5) | 530.2 (514.6–556.4) | -0.7% | inside it |
| `newResult.fileRenders` | 0 (0–0) | 0 (0–0) | — | identical every run |
| `newResult.RecalcStyleDuration` | 0 (0–0) | 0 (0–0) | — | identical every run |
| `newResult.LayoutDuration` | 0 (0–0) | 0 (0–0) | — | identical every run |
| `newResult.RecalcStyleCount` | 0 (0–0) | 0 (0–0) | — | identical every run |
| `newResult.LayoutCount` | 0 (0–0) | 0 (0–0) | — | identical every run |
| `newResult.ScriptDuration` | 0.000 (0.000–0.000) | 0.000 (0.000–0.000) | +0.0% | inside it |
| `newResult.TaskDuration` | 0.034 (0.011–0.036) | 0.035 (0.010–0.036) | +1.5% | inside it |

#### `bench-review-typing.sh` — 7 runs before, 7 after

| metric | before: median (min–max) | after: median (min–max) | median shift | vs. before’s own spread |
| --- | ---: | ---: | ---: | --- |
| `oldResult.wallMs` | 2596.7 (2554.8–2680.4) | 2563 (2446.2–2628.5) | -1.3% | inside it |
| `oldResult.fileRenders` | 720 (720–720) | 720 (720–720) | +0.0% | identical every run |
| `oldResult.RecalcStyleDuration` | 0.003 (0.003–0.004) | 0.004 (0.003–0.004) | +12.5% | median outside, ranges overlap |
| `oldResult.LayoutDuration` | 0.006 (0.006–0.007) | 0.007 (0.006–0.007) | +6.3% | inside it |
| `oldResult.RecalcStyleCount` | 30 (30–30) | 30 (30–30) | +0.0% | identical every run |
| `oldResult.LayoutCount` | 30 (30–30) | 30 (30–30) | +0.0% | identical every run |
| `oldResult.ScriptDuration` | 2.295 (2.273–2.363) | 2.265 (2.179–2.316) | -1.3% | median outside, ranges overlap |
| `oldResult.TaskDuration` | 2.595 (2.554–2.679) | 2.562 (2.445–2.627) | -1.3% | inside it |
| `newResult.wallMs` | 491.2 (472.7–496.6) | 483 (476.9–490.4) | -1.7% | inside it |
| `newResult.fileRenders` | 0 (0–0) | 0 (0–0) | — | identical every run |
| `newResult.RecalcStyleDuration` | 0.003 (0.002–0.003) | 0.002 (0.002–0.004) | -11.5% | inside it |
| `newResult.LayoutDuration` | 0.006 (0.005–0.007) | 0.005 (0.004–0.008) | -13.8% | inside it |
| `newResult.RecalcStyleCount` | 31 (31–31) | 31 (31–31) | +0.0% | identical every run |
| `newResult.LayoutCount` | 30 (30–30) | 30 (30–30) | +0.0% | identical every run |
| `newResult.ScriptDuration` | 0.012 (0.011–0.015) | 0.012 (0.010–0.017) | -1.6% | inside it |
| `newResult.TaskDuration` | 0.291 (0.284–0.346) | 0.295 (0.273–0.340) | +1.4% | inside it |

#### `bench-flip.sh` — 7 runs before, 7 after

| metric | before: median (min–max) | after: median (min–max) | median shift | vs. before’s own spread |
| --- | ---: | ---: | ---: | --- |
| `rect.tick` | 1600 (1600–1600) | 1600 (1600–1600) | +0.0% | identical every run |
| `rect.select` | 160 (160–160) | 160 (160–160) | +0.0% | identical every run |
| `rect.reorder` | 80 (21–80) | 80 (80–80) | +0.0% | inside it |
| `offset.tick` | 0 (0–0) | 0 (0–0) | — | identical every run |
| `offset.select` | 0 (0–0) | 0 (0–0) | — | identical every run |
| `offset.reorder` | 21 (21–21) | 21 (21–21) | +0.0% | identical every run |

#### `bench-sheet-resize.sh` — 7 runs before, 7 after

| metric | before: median (min–max) | after: median (min–max) | median shift | vs. before’s own spread |
| --- | ---: | ---: | ---: | --- |
| `old.wallMs` | 9451.3 (7489.7–9519.5) | 9528.4 (8480.5–9718.9) | +0.8% | median outside, ranges overlap |
| `old.frames` | 32 (32–32) | 32 (32–32) | +0.0% | identical every run |
| `old.avgFrameMs` | 294.9 (233.2–297.0) | 297.3 (264.5–303.2) | +0.8% | median outside, ranges overlap |
| `old.maxFrameMs` | 425.2 (347.9–468.2) | 431.2 (378.7–457.1) | +1.4% | inside it |
| `old.RecalcStyleDuration` | 8.025 (6.136–8.122) | 8.070 (7.259–8.268) | +0.6% | inside it |
| `old.LayoutDuration` | 0.855 (0.791–0.915) | 0.856 (0.723–0.890) | +0.0% | inside it |
| `old.RecalcStyleCount` | 33 (33–33) | 33 (33–33) | +0.0% | identical every run |
| `old.LayoutCount` | 32 (32–32) | 32 (32–32) | +0.0% | identical every run |
| `old.ScriptDuration` | 0.004 (0.004–0.005) | 0.005 (0.004–0.005) | +4.5% | inside it |
| `old.TaskDuration` | 9.702 (7.668–9.773) | 9.761 (8.757–9.993) | +0.6% | inside it |
| `new.wallMs` | 1807 (1608.9–1880.3) | 1791.3 (1648.2–1870.6) | -0.9% | inside it |
| `new.frames` | 32 (32–32) | 32 (32–32) | +0.0% | identical every run |
| `new.avgFrameMs` | 55.5 (49.7–58.0) | 55.3 (50.9–57.6) | -0.4% | inside it |
| `new.maxFrameMs` | 392 (263.9–424.6) | 372.9 (334.5–416.8) | -4.9% | inside it |
| `new.RecalcStyleDuration` | 0.496 (0.363–0.561) | 0.513 (0.451–0.561) | +3.4% | inside it |
| `new.LayoutDuration` | 0.783 (0.732–0.815) | 0.800 (0.691–0.821) | +2.3% | inside it |
| `new.RecalcStyleCount` | 34 (34–34) | 34 (34–34) | +0.0% | identical every run |
| `new.LayoutCount` | 32 (32–32) | 32 (32–32) | +0.0% | identical every run |
| `new.ScriptDuration` | 0.034 (0.031–0.052) | 0.033 (0.027–0.041) | -2.7% | inside it |
| `new.TaskDuration` | 1.944 (1.778–2.110) | 2.009 (1.810–2.140) | +3.4% | inside it |

#### `bench-startup.sh` — 7 runs before, 7 after

| metric | before: median (min–max) | after: median (min–max) | median shift | vs. before’s own spread |
| --- | ---: | ---: | ---: | --- |
| `boot` | 243 (226–245) | 243 (228–247) | +0.0% | inside it |
| `eval` | 106 (104–109) | 107 (99–109) | +0.9% | inside it |
| `fcp` | 142 (135–145) | 143 (136–148) | +0.7% | inside it |
| `rows` | 166 (156–170) | 168 (152–169) | +1.2% | inside it |
| `total` | 412 (383–413) | 411 (379–414) | -0.2% | inside it |

42 metrics were byte-identical in every run of both sides.
