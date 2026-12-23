// Lidinoid, Fischer-Koch S and Chmutov (src/shaders/catalog.wgsl.js): the claims
// their safe step lengths rest on, checked numerically on ports of the WGSL.
import { CATALOG_WGSL } from '../src/shaders/catalog.wgsl.js';
import { paramsFor } from '../src/shape-params.js';

let passed = 0, failed = 0;
function ok(c, label) { if (c) { passed++; console.log(`  ok   ${label}`); } else { failed++; console.error(`  FAIL ${label}`); } }
const { sin, cos, PI, hypot, sqrt, abs, min, max } = Math;
let seed = 5;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const wgsl = CATALOG_WGSL.replace(/\s+/g, ' ');

// ---- Periodic fields: the steepest slope anywhere in the cell ----------------------
const fields = {
  Lidinoid: { lip: 2.7, f: (x, y, z) => 0.5 * (sin(2 * x) * cos(y) * sin(z) + sin(2 * y) * cos(z) * sin(x) + sin(2 * z) * cos(x) * sin(y))
    - 0.5 * (cos(2 * x) * cos(2 * y) + cos(2 * y) * cos(2 * z) + cos(2 * z) * cos(2 * x)) + 0.15 },
  'Fischer-Koch S': { lip: 2.55, f: (x, y, z) => cos(2 * x) * sin(y) * cos(z) + cos(x) * cos(2 * y) * sin(z) + sin(x) * cos(y) * cos(2 * z) },
};
for (const [name, { f, lip }] of Object.entries(fields)) {
  const h = 1e-5, N = 40;
  const slope = (p) => hypot(...[0, 1, 2].map((i) => { const a = [...p], b = [...p]; a[i] += h; b[i] -= h; return (f(...a) - f(...b)) / (2 * h); }));
  const tops = [];
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) for (let k = 0; k < N; k++) {
    const p = [i, j, k].map((v) => 2 * PI * v / N);
    tops.push([slope(p), p]);
  }
  tops.sort((a, b) => b[0] - a[0]);
  // Climb from the steepest samples, and from an even spread of the rest.
  let most = 0;
  for (let i = 0; i < tops.length; i += i < 40 ? 1 : 900) {
    let [g, p] = tops[i];
    for (let step = 0.1; step > 1e-5;) {
      let up = false;
      for (let a = 0; a < 6; a++) { const q = [...p]; q[a >> 1] += a & 1 ? step : -step; const m = slope(q); if (m > g) { g = m; p = q; up = true; } }
      if (!up) step /= 2;
    }
    most = max(most, g);
  }
  ok(most < lip * 0.97 && most > lip * 0.9, `${name}: steepest slope ${most.toFixed(4)}, bound ${lip}`);
}
ok(wgsl.includes('lip = 2.7;') && wgsl.includes('var lip = 2.55;') && wgsl.includes('let shell = (abs(f) - half) / (lip * freq);'), 'the shader divides by those bounds');
ok(wgsl.includes('f = c2.x * s.y * c.z + c.x * c2.y * s.z + s.x * c.y * c2.z;')
  && wgsl.includes('s2.x * c.y * s.z + s2.y * c.z * s.x + s2.z * c.x * s.y'), 'and uses those fields');

// ---- Chmutov ------------------------------------------------------------------------
function chebyshev(n, x) {
  let t0 = 1, t1 = x, u0 = 1, u1 = 2 * x;
  for (let k = 1; k < n; k++) { [t0, t1] = [t1, 2 * x * t1 - t0]; if (k < n - 1) [u0, u1] = [u1, 2 * x * u1 - u0]; }
  return [t1, n * u1];
}
const bend = (n, x) => {
  const face = 1.4 * n * n * (n * n - 1) / 3, w = 1 - x * x;
  return w < 0.002 ? face : min(face, n * n / w + x * n / (w * sqrt(w)));
};
const REACH = 0.25;
const sum = (n, q) => q.reduce((s, v) => s + chebyshev(n, v)[0], 0);
const step = (n, level, q) => {
  const t = q.map((v) => chebyshev(n, v)), f = abs(t[0][0] + t[1][0] + t[2][0] - level), g = hypot(...t.map((v) => v[1]));
  return min(REACH, 2 * f / max(g + sqrt(g * g + 2 * bend(n, max(...q.map(abs)) + REACH) * f), 1e-6));
};
const [degree, level] = paramsFor('chmutov');
const nodesAt = {};
for (let n = degree.min; n <= degree.max; n += degree.step) {
  let agree = 0;
  for (let i = 0; i <= 50; i++) { const a = PI * i / 50; agree = max(agree, abs(chebyshev(n, cos(a))[0] - cos(n * a))); }
  // |T''| against its bound, out to the edge of the largest solid.
  const edge = Math.cosh(Math.acosh(3) / n);
  let ratio = 0;
  for (let i = 0; i <= 4000; i++) { const x = edge * i / 4000, h = 1e-5; ratio = max(ratio, abs(chebyshev(n, x + h)[1] - chebyshev(n, x - h)[1]) / (2 * h) / bend(n, x)); }
  ok(agree < 1e-9 && ratio <= 1, `degree ${n}: the recurrence is cos(n arccos x), and its bend stays within the bound (${(100 * ratio).toFixed(0)}%)`);

  // The bound itself: no point within the step is on the other side of the surface.
  let crossed = 0, outside = 0;
  for (const L of [level.min, -0.5, 0, level.max]) {
    const B = Math.cosh(Math.acosh(L + 2) / n);
    for (let i = 0; i < 1500; i++) {
      const q = [0, 0, 0].map(() => (rnd() * 2 - 1) * (B + 0.02)), d = step(n, L, q) * 0.999, side = Math.sign(sum(n, q) - L);
      for (let k = 0; k < 24; k++) {
        const v = [rnd() - 0.5, rnd() - 0.5, rnd() - 0.5], l = hypot(...v);
        if (Math.sign(sum(n, q.map((c, j) => c + v[j] * d / l)) - L) !== side) { crossed++; break; }
      }
      const far = q.map((c, j) => (j === i % 3 ? Math.sign(c || 1) * (B + 1e-6 + rnd()) : c));
      if (sum(n, far) < L) outside++;
    }
  }
  ok(crossed === 0 && outside === 0, `degree ${n}: no step reaches the surface, and nothing lies outside the box`);
  const flat = Array.from({ length: n - 1 }, (_, k) => cos((k + 1) * PI / n));
  nodesAt[n] = 0;
  for (const x of flat) for (const y of flat) for (const z of flat) if (abs(sum(n, [x, y, z]) + 1) < 1e-9) nodesAt[n]++;
}
ok(nodesAt[4] === 12 && nodesAt[6] === 54, `at level -1 the lobes meet in ${nodesAt[4]} points for degree 4 and ${nodesAt[6]} for degree 6`);
ok(wgsl.includes('2.0 * abs(f) / max(slope + sqrt(slope * slope + 2.0 * bend * abs(f)), 1e-6)')
  && wgsl.includes('return min(face, n * n / w + x * n / (w * sqrt(w)));') && wgsl.includes('REACH : f32 = 0.25'), 'the shader takes the step tested here');

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
