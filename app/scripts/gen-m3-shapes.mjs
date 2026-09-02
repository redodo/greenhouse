// Generates CSS clip-path polygon() keyframes approximating the Material 3
// loading-indicator shape sequence. Each M3 shape (a rounded polygon in
// androidx.graphics.shapes terms) is sampled here as a radial function r(θ)
// evaluated at N equally-spaced angles, so every shape yields the SAME number
// of points in the SAME order — which is exactly what CSS clip-path needs to
// interpolate (morph) smoothly from one shape to the next.
//
// Run: node scripts/gen-m3-shapes.mjs   (prints the CSS block to stdout)

const N = 48 // points per shape — enough to keep the pointy shapes crisp

const TAU = Math.PI * 2

// regular n-gon circum-radius function (circumradius = 1), softened toward a
// circle by `round` so the corners read as rounded like the M3 shapes.
function polygon(n, round) {
  return (t) => {
    const seg = TAU / n
    const a = ((t % seg) + seg) % seg - seg / 2
    const r = Math.cos(Math.PI / n) / Math.cos(a)
    return r * (1 - round) + round
  }
}

// superellipse |x/a|^p + |y/b|^p = 1 as a radial function (flat-ish sides).
function superellipse(a, b, p) {
  return (t) => {
    const c = Math.abs(Math.cos(t)), s = Math.abs(Math.sin(t))
    return 1 / Math.pow(Math.pow(c / a, p) + Math.pow(s / b, p), 1 / p)
  }
}

function ellipse(a, b) {
  return (t) => (a * b) / Math.hypot(b * Math.cos(t), a * Math.sin(t))
}

// scalloped / rayed shape: `lobes` bumps of relative `amp`.
function petal(lobes, base, amp) {
  return (t) => base + amp * Math.cos(lobes * t)
}

// M3 IndeterminateIndicatorPolygons default sequence.
const SHAPES = {
  softBurst: petal(10, 0.82, 0.18),
  cookie9: petal(9, 0.8, 0.2),
  pentagon: polygon(5, 0.3),
  pill: superellipse(1, 0.52, 4),
  sunny: petal(8, 0.72, 0.28),
  cookie4: petal(4, 0.82, 0.18),
  oval: ellipse(1, 0.8),
}
const ORDER = ['softBurst', 'cookie9', 'pentagon', 'pill', 'sunny', 'cookie4', 'oval']

function sample(fn) {
  const pts = []
  let max = 0
  for (let i = 0; i < N; i++) {
    const t = (i / N) * TAU
    const r = fn(t)
    pts.push([r * Math.cos(t), r * Math.sin(t)])
    max = Math.max(max, Math.hypot(...pts[i]))
  }
  // normalise so the farthest point sits on the box's inscribed circle (50%),
  // keeping the shape fully inside the box at every rotation angle.
  return pts.map(([x, y]) => [50 + (x / max) * 50, 50 + (y / max) * 50])
}

function poly(fn) {
  return (
    'polygon(' +
    sample(fn)
      .map(([x, y]) => `${x.toFixed(2)}% ${y.toFixed(2)}%`)
      .join(', ') +
    ')'
  )
}

const steps = ORDER.length
// Three keyframe blocks over one set of offsets: the shapes in m3-morph, the
// turn in m3-spin, and that same turn negated in m3-counter-rotate. The first
// two are listed together (same duration, same easing, same offsets) wherever
// the indicator is a filled shape, which is identical to having baked the
// rotation into the morph: each segment gets the same per-segment easing either
// way, so the shape still turns a fixed step each time it changes shape,
// snapping and settling in lockstep with the morph.
//
// They are separate because of how Chromium runs them. An animation that only
// moves a transform runs on the compositor thread; one that also animates
// clip-path has to run on the main thread. The nav rail's project picture is
// clipped BY this shape (styles.css's .project-glyph-shape) and turns back with
// m3-counter-rotate to stay upright, so the two rotations have to keep step
// with each other: with the turn inside m3-morph one of them was composited and
// the other was not, and a busy main thread pulled them apart far enough to see
// the picture rotate. Split out, both are transform-only and both are
// composited. TURNS full turns per cycle; steps*(360*TURNS/steps) lands on a
// multiple of 360 so the loop is seamless.
const TURNS = 1
const deg = (v) => `${v.toFixed(4).replace(/\.?0+$/, '')}deg`
const rotAt = (i) => (i * 360 * TURNS) / steps
const pctAt = (i) => ((i / steps) * 100).toFixed(4).replace(/\.?0+$/, '')
let out = '@keyframes m3-morph {\n'
ORDER.forEach((name, i) => {
  out += `  ${pctAt(i)}% { clip-path: ${poly(SHAPES[name])}; }\n`
})
// close the loop back to the first shape
out += `  100% { clip-path: ${poly(SHAPES[ORDER[0]])}; }\n`
out += '}\n'

out += '\n@keyframes m3-spin {\n'
ORDER.forEach((_, i) => {
  out += `  ${pctAt(i)}% { rotate: ${deg(rotAt(i))}; }\n`
})
// ...and a whole number of turns, so the loop is seamless there too
out += `  100% { rotate: ${deg(rotAt(steps))}; }\n`
out += '}\n'

out += '\n@keyframes m3-counter-rotate {\n'
ORDER.forEach((_, i) => {
  out += `  ${pctAt(i)}% { rotate: ${deg(-rotAt(i))}; }\n`
})
out += `  100% { rotate: ${deg(-rotAt(steps))}; }\n`
out += '}\n'

// --- M3 "Emphasized" easing (md.sys.motion.easing.emphasized) ---
// Snappy take-off, very soft landing. It's a two-segment cubic path
// interpolator, not a single cubic-bezier, so it can't be written as
// cubic-bezier(...); we sample it into a CSS linear() easing instead.
// Path: M 0,0 C .05,0 .133333,.06 .166666,.4 C .208333,.82 .25,1 1,1
const EMPHASIZED_SEGMENTS = [
  [[0, 0], [0.05, 0], [0.133333, 0.06], [0.166666, 0.4]],
  [[0.166666, 0.4], [0.208333, 0.82], [0.25, 1], [1, 1]],
]
function cubicAt(seg, u) {
  const [p0, p1, p2, p3] = seg
  const v = 1 - u
  const a = v * v * v, b = 3 * v * v * u, c = 3 * v * u * u, d = u * u * u
  return [
    a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0],
    a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1],
  ]
}
const easePts = []
EMPHASIZED_SEGMENTS.forEach((seg, si) => {
  const stepsPerSeg = 18
  for (let i = si === 0 ? 0 : 1; i <= stepsPerSeg; i++) {
    easePts.push(cubicAt(seg, i / stepsPerSeg))
  }
})
const easing =
  'linear(\n  ' +
  easePts
    .map(([x, y]) => `${y.toFixed(4).replace(/\.?0+$/, '')} ${(x * 100).toFixed(2).replace(/\.?0+$/, '')}%`)
    .join(',\n  ') +
  '\n)'
out += `\n/* --emphasized: md.sys.motion.easing.emphasized, for --morph-ease below */\n`
out += `:root {\n  --m3-emphasized: ${easing};\n}\n`

process.stdout.write(out)
