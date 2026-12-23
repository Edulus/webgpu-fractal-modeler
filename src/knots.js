// knots.js — knots and links as closed curves, and the WGSL generated from them.
//
// Each strand is a short sum of waves: a list of [k, C, S], meaning
//   p(t) = sum of C cos(kt) + S sin(kt),   t from 0 to 2 pi.
// The shader finds the nearest chord of the curve. Away from the surface that
// distance, less the most a chord strays from its arc, is a safe step; close to it
// the shader slides to the nearest point of the smooth curve itself. tools/knots.test.js identifies every entry by
// its knot invariants, so a mislabelled or mistyped curve fails.
//
// Pure: no WebGPU, no DOM.

const { cos, sin } = Math;

// cos(kt + phase) along one axis, for the Lissajous knots.
const wave = (axis, k, phase = 0, size = 1) => {
  const on = (v) => [0, 1, 2].map((i) => (i === axis ? v * size : 0));
  return [k, on(cos(phase)), on(-sin(phase))];
};

// Rotates the direction (1, 1, 1) onto z.
const diagonal = ([x, y, z]) => [
  (x - y) / Math.sqrt(2), (x + y - 2 * z) / Math.sqrt(6), (x + y + z) / Math.sqrt(3),
];

export const KNOTS = {
  // chords: straight pieces per strand in the first search. tube: strand radius
  // once the curve is scaled to unit reach; the test keeps it clear of touching.
  trefoil: { chords: 28, tube: 0.135, strands: [
    [[1, [0, 1, 0], [1, 0, 0]], [2, [0, -2, 0], [2, 0, 0]], [3, [0, 0, 0], [0, 0, -1]]],
  ] },
  figure8: { chords: 44, tube: 0.115, strands: [
    [[1, [0.5, 0, 0], [0, 0.5, 0]], [3, [2, 0, 0], [0, 2, 0]], [5, [0.5, 0, 0], [0, 0.5, 0]], [4, [0, 0, 0], [0, 0, 1]]],
  ] },
  threetwist: { chords: 60, tube: 0.055, strands: [[wave(0, 3, 0.2), wave(1, 2, 2.5), wave(2, 7, 0, 0.3)]] },
  stevedore: { chords: 48, tube: 0.09, strands: [[wave(0, 3, 1), wave(1, 2, 0.3), wave(2, 5, 0, 0.6)]] },
  granny: { chords: 44, tube: 0.075, strands: [
    [[1, [-0.22, 0, 0], [-1.28, 0, 0]], [2, [0, -0.1, 0], [0, -0.27, 0]],
     [3, [-0.44, 0, 0.7], [-0.78, 0, -0.4]], [4, [0, 0.38, 0], [0, 0.46, 0]]],
  ] },
  // Three identical ellipses in perpendicular planes, viewed down their shared
  // threefold axis.
  borromean: { chords: 12, tube: 0.115, strands: [
    [[1, diagonal([1.15, 0, 0]), diagonal([0, 0.62, 0])]],
    [[1, diagonal([0, 1.15, 0]), diagonal([0, 0, 0.62])]],
    [[1, diagonal([0, 0, 1.15]), diagonal([0.62, 0, 0])]],
  ] },
  // A figure-eight loop woven alternately over and under a ring.
  whitehead: { chords: 28, tube: 0.075, strands: [
    [[1, [1.2, 0, 0], [0, 0, 0.4]], [2, [0, 0, 0], [0, 0.6, 0]], [3, [0, 0, 0], [0, 0, 0.6]]],
    [[1, [0.9, 0, 0], [0, 0.9, 0]]],
  ] },
};

// The world radius every knot is scaled to, strand centres only.
export const REACH = 1.15;

export function curvePoint(strand, t) {
  return [0, 1, 2].map((i) => strand.reduce((sum, [k, c, s]) => sum + c[i] * cos(k * t) + s[i] * sin(k * t), 0));
}

// The strands of a knot scaled so its furthest point lies at REACH.
export function fitted({ strands }) {
  let far = 0;
  for (const strand of strands) {
    for (let i = 0; i < 720; i++) far = Math.max(far, Math.hypot(...curvePoint(strand, i * Math.PI / 360)));
  }
  const f = REACH / far;
  return strands.map((strand) => strand.map(([k, c, s]) => [k, c.map((v) => v * f), s.map((v) => v * f)]));
}

// The furthest any arc strays from its chord, with a little to spare.
export function sagitta(strands, n) {
  let most = 0;
  const step = 2 * Math.PI / n;
  for (const strand of strands) {
    for (let i = 0; i < n; i++) {
      const a = curvePoint(strand, i * step), b = curvePoint(strand, (i + 1) * step);
      const ab = b.map((v, k) => v - a[k]), len2 = ab.reduce((s, v) => s + v * v, 0);
      for (let j = 1; j < 16; j++) {
        const p = curvePoint(strand, (i + j / 16) * step).map((v, k) => v - a[k]);
        const h = Math.min(1, Math.max(0, p.reduce((s, v, k) => s + v * ab[k], 0) / len2));
        most = Math.max(most, Math.hypot(...p.map((v, k) => v - ab[k] * h)));
      }
    }
  }
  return most * 1.05;
}

const num = (x) => { const s = (Math.abs(x) < 1e-12 ? 0 : x).toPrecision(8); return /[.e]/.test(s) ? s : `${s}.0`; };
const vec = (v) => `vec3<f32>(${v.map(num).join(', ')})`;

function curveWGSL(strand) {
  return strand.map(([k, c, s]) => `      wave = vec2<f32>(cos(${num(k)} * t), sin(${num(k)} * t));
      p += ${vec(c)} * wave.x + ${vec(s)} * wave.y;
      d1 += ${vec(s.map((v) => v * k))} * wave.x - ${vec(c.map((v) => v * k))} * wave.y;
      d2 -= (${vec(c.map((v) => v * k * k))} * wave.x + ${vec(s.map((v) => v * k * k))} * wave.y);`).join('\n');
}

// WGSL for one knot: fn knot_<name>(pos) -> DEResult.
function knotWGSL(name, knot) {
  const strands = fitted(knot);
  const n = knot.chords;
  const step = 2 * Math.PI / n;
  const sag = sagitta(strands, n);
  const points = strands.flatMap((s) => Array.from({ length: n }, (_, i) => vec(curvePoint(s, i * step))));
  return `
const KNOT_${name.toUpperCase()} = array<vec3<f32>, ${points.length}>(
  ${points.join(',\n  ')});

// Slides along the smooth curve from at = (strand, t) to where it is perpendicular
// to the offset from x. Returns the distance there, and t.
fn knot_${name}_refine(x : vec3<f32>, at : vec2<f32>) -> vec2<f32> {
  var t = at.y;
  var p = vec3<f32>(0.0);
  for (var i = 0; i < 4; i = i + 1) {
    p = vec3<f32>(0.0);
    var d1 = vec3<f32>(0.0);
    var d2 = vec3<f32>(0.0);
    var wave = vec2<f32>(0.0);
    switch (i32(at.x)) {
${strands.map((s, i) => `      ${i === strands.length - 1 ? 'default' : `case ${i}`}: {\n${curveWGSL(s)}\n      }`).join('\n')}
    }
    if (i == 3) { break; }
    let speed = dot(d1, d1);
    t = t - clamp(dot(p - x, d1) / max(speed + dot(p - x, d2), 0.3 * speed), -${num(step / 2)}, ${num(step / 2)});
  }
  return vec2<f32>(length(x - p), t);
}

fn knot_${name}(pos : vec3<f32>) -> DEResult {
  let tube = ${num(knot.tube * REACH)} * shapeParam(0u);
  let ball = length(pos) - ${num(REACH)} - tube;
  if (ball > 0.25) { return DEResult(ball, 0.5); }
  let x = knotFace(pos);

  // Nearest chord over every strand, and the nearest on some other stretch: where
  // two strands are almost equally near, only the true curve can tell which wins.
  var best = 1e9;
  var other = 1e9;
  var at = vec2<f32>(0.0);        // strand, t
  var otherAt = vec2<f32>(0.0);
  for (var s = 0; s < ${strands.length}; s = s + 1) {
    var a = KNOT_${name.toUpperCase()}[s * ${n} + ${n - 1}];
    for (var i = 0; i < ${n}; i = i + 1) {
      let b = KNOT_${name.toUpperCase()}[s * ${n} + i];
      let ab = b - a;
      let h = clamp(dot(x - a, ab) / dot(ab, ab), 0.0, 1.0);
      let away = x - a - ab * h;
      let d = dot(away, away);
      let here = vec2<f32>(f32(s), (f32(i) - 1.0 + h) * ${num(step)});
      let apart = here.x != at.x || here.y - at.y > ${num(2.5 * step)};
      if (d < best) {
        if (apart) { other = best; otherAt = at; }
        best = d;
        at = here;
      } else if (apart && d < other) {
        other = d;
        otherAt = here;
      }
      a = b;
    }
  }

  // Never more than the true distance; exactness only matters at the surface.
  let safe = sqrt(best) - ${num(sag)} - tube;
  if (safe > ${num(sag)}) { return DEResult(safe, 0.5); }

  var near = knot_${name}_refine(x, at);
  if (sqrt(other) - sqrt(best) < ${num(2 * sag)}) {
    let second = knot_${name}_refine(x, otherAt);
    if (second.x < near.x) { near = second; at = otherAt; }
  }
  let trap = ${strands.length > 1 ? `0.1 + 0.208 * at.x + 0.03 * cos(near.y)` : '0.5 + 0.34 * cos(near.y)'};
  return DEResult(near.x - tube, trap);
}`;
}

export const KNOTS_WGSL = Object.entries(KNOTS).map(([name, knot]) => knotWGSL(name, knot)).join('\n');
