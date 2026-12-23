// Knots and links (src/knots.js): each entry is identified by its invariants, and
// the shader's nearest-point search is checked against brute force.
import { KNOTS, KNOTS_WGSL, REACH, curvePoint, fitted, sagitta } from '../src/knots.js';
import { KNOTS_SHADER_WGSL } from '../src/shaders/knots.wgsl.js';
import { paramsFor } from '../src/shape-params.js';
import { SHAPES } from '../src/shapes.js';

let passed = 0, failed = 0;
function ok(c, label) { if (c) { passed++; console.log(`  ok   ${label}`); } else { failed++; console.error(`  FAIL ${label}`); } }
let seed = 11;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const sub = (a, b) => a.map((v, i) => v - b[i]);
const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const TAU = 2 * Math.PI;

// ---- Which knot is it? ------------------------------------------------------------
// The Alexander matrix of a projection. |polynomial(-1)| is the determinant, an
// invariant; |polynomial(2)| is another once powers of two are divided out.
function invariants(curves, N = 400) {
  const R = (p) => { const [a, b] = [0.417, 0.283]; const y = p[1] * Math.cos(a) - p[2] * Math.sin(a), z = p[1] * Math.sin(a) + p[2] * Math.cos(a); return [p[0] * Math.cos(b) + z * Math.sin(b), y, -p[0] * Math.sin(b) + z * Math.cos(b)]; };
  const P = curves.map((c) => Array.from({ length: N }, (_, i) => R(c(2 * Math.PI * (i + 0.137) / N))));
  const X = []; const seg = (c, i) => [P[c][i], P[c][(i + 1) % N]];
  for (let c = 0; c < P.length; c++) for (let i = 0; i < N; i++) for (let d = c; d < P.length; d++) for (let j = d === c ? i + 2 : 0; j < N; j++) {
    if (d === c && (j + 1) % N === i) continue; const [a, b] = seg(c, i), [e, f] = seg(d, j), u = [b[0] - a[0], b[1] - a[1]], v = [f[0] - e[0], f[1] - e[1]], w = [e[0] - a[0], e[1] - a[1]], D = u[0] * v[1] - u[1] * v[0]; if (!D) continue;
    const s = (w[0] * v[1] - w[1] * v[0]) / D, t = (w[0] * u[1] - w[1] * u[0]) / D; if (s < 0 || s >= 1 || t < 0 || t >= 1) continue;
    const z1 = a[2] + s * (b[2] - a[2]), z2 = e[2] + t * (f[2] - e[2]); const A = { c, at: i + s }, B = { c: d, at: j + t }; const over = z1 > z2 ? A : B, under = z1 > z2 ? B : A; X.push({ over, under, sign: Math.sign(D) * (z1 > z2 ? 1 : -1) }); }
  const cuts = P.map((_, c) => X.filter((x) => x.under.c === c).map((x) => x.under.at).sort((a, b) => a - b)); let base = 0; const off = cuts.map((k) => { const b = base; base += Math.max(k.length, 1); return b; });
  const arc = (c, at) => { const k = cuts[c]; if (!k.length) return off[c]; let n = k.filter((v) => v < at - 1e-12).length; return off[c] + n % k.length; };
  const poly = (t) => { const M = X.map((x) => { const r = new Array(base).fill(0); const k = cuts[x.under.c], n = k.indexOf(x.under.at), i = off[x.under.c] + n, o = off[x.under.c] + (n + 1) % k.length; r[arc(x.over.c, x.over.at)] += 1 - t; if (x.sign > 0) { r[i] += t; r[o] -= 1; } else { r[i] -= 1; r[o] += t; } return r; }); return determinant(M.slice(1).map((r) => r.slice(1))); };
  const link = []; for (let a = 0; a < P.length; a++) for (let b = a + 1; b < P.length; b++) link.push(X.filter((x) => (x.over.c === a && x.under.c === b) || (x.over.c === b && x.under.c === a)).reduce((s, x) => s + x.sign, 0) / 2);
  return { crossings: X.length, writhe: X.reduce((s, x) => s + x.sign, 0), det: Math.round(Math.abs(poly(-1))), alex2: Math.abs(poly(2)), link };
}
function determinant(M) { M = M.map((r) => r.slice()); let d = 1; const n = M.length; for (let i = 0; i < n; i++) { let p = i; for (let k = i; k < n; k++) if (Math.abs(M[k][i]) > Math.abs(M[p][i])) p = k; if (Math.abs(M[p][i]) < 1e-9) return 0; if (p !== i) { [M[p], M[i]] = [M[i], M[p]]; d = -d; } d *= M[i][i]; for (let k = i + 1; k < n; k++) { const f = M[k][i] / M[i][i]; for (let j = i; j < n; j++) M[k][j] -= f * M[i][j]; } } return d; }
const odd = (v) => { if (v < 1e-6) return 0; while (Math.abs(v % 2) < 1e-6) v /= 2; return Math.round(v); };

// From the knot tables. alex: odd part of the Alexander polynomial at 2.
const TABLE = {
  trefoil: { det: 3, alex: 3 }, figure8: { det: 5, alex: 1 }, threetwist: { det: 7, alex: 1 },
  stevedore: { det: 9, alex: 0 }, granny: { det: 9, alex: 9 },
  borromean: { det: 16, link: [0, 0, 0] }, whitehead: { det: 8, link: [0] },
};
const curvesOf = (name) => fitted(KNOTS[name]).map((s) => (t) => curvePoint(s, t));
ok(Object.keys(KNOTS).every((k) => TABLE[k]), 'every knot has an entry in the table');
for (const [name, want] of Object.entries(TABLE)) {
  const got = invariants(curvesOf(name), 240);
  ok(got.det === want.det && (want.alex === undefined || odd(got.alex2) === want.alex)
     && (!want.link || want.link.every((v, i) => got.link[i] === v)),
     `${name}: determinant ${got.det}${want.link ? `, linking numbers ${got.link}` : `, Alexander(2) ${odd(got.alex2)}`}`);
}
{
  const signs = invariants(curvesOf('granny'), 240);
  ok(Math.abs(signs.writhe) === signs.crossings, `granny: both trefoils have the same handedness (writhe ${signs.writhe} from ${signs.crossings} crossings); no square knot can do that`);
}

// ---- The nearest-point search ------------------------------------------------------
function estimate(strands, n, x, tube, sag) {
  const step = TAU / n;
  let best = 1e9, other = 1e9, at = [0, 0], otherAt = [0, 0];
  strands.forEach((s, k) => {
    let a = curvePoint(s, (n - 1) * step);
    for (let i = 0; i < n; i++) {
      const b = curvePoint(s, i * step), ab = sub(b, a), h = clamp(dot(sub(x, a), ab) / dot(ab, ab), 0, 1);
      const away = x.map((v, j) => v - a[j] - ab[j] * h), d = dot(away, away), here = [k, (i - 1 + h) * step];
      const apart = here[0] !== at[0] || here[1] - at[1] > 2.5 * step;
      if (d < best) { if (apart) { other = best; otherAt = at; } best = d; at = here; }
      else if (apart && d < other) { other = d; otherAt = here; }
      a = b;
    }
  });
  if (Math.sqrt(best) - 2 * sag > tube) return Math.sqrt(best) - sag;
  const refine = ([k, from]) => {
    const s = strands[k], tangent = s.map(([k, c, q]) => [k, q.map((v) => v * k), c.map((v) => -v * k)]);
    const bend = s.map(([k, c, q]) => [k, c.map((v) => -v * k * k), q.map((v) => -v * k * k)]);
    let t = from;
    for (let i = 0; i < 3; i++) {
      const e = sub(curvePoint(s, t), x), d1 = curvePoint(tangent, t), speed = dot(d1, d1);
      t -= clamp(dot(e, d1) / Math.max(speed + dot(e, curvePoint(bend, t)), 0.3 * speed), -step / 2, step / 2);
    }
    return Math.hypot(...sub(x, curvePoint(s, t)));
  };
  const near = refine(at);
  return Math.sqrt(other) - Math.sqrt(best) < 2 * sag ? Math.min(near, refine(otherAt)) : near;
}
for (const [name, knot] of Object.entries(KNOTS)) {
  const strands = fitted(knot), tube = knot.tube * REACH, sag = sagitta(strands, knot.chords), N = 6000;
  const dense = strands.map((s) => Array.from({ length: N }, (_, i) => curvePoint(s, TAU * i / N)));
  // At both ends of the thickness slider: never past the curve, and exact near it.
  let over = 0, short = 0, surface = 0;
  for (let i = 0; i < 1500; i++) {
    const s = dense[Math.floor(rnd() * dense.length)][Math.floor(rnd() * N)];
    const x = i % 4 ? s.map((v) => v + (rnd() - 0.5) * 5 * tube) : [0, 0, 0].map(() => (rnd() * 2 - 1) * 1.4);
    let near = 1e9;
    for (const d of dense) for (const p of d) near = Math.min(near, (p[0] - x[0]) ** 2 + (p[1] - x[1]) ** 2 + (p[2] - x[2]) ** 2);
    near = Math.sqrt(near);
    for (const w of [0.35, 1, 1.4]) {
      if (near < 0.8 * w * tube) continue;   // inside the strand
      const e = estimate(strands, knot.chords, x, w * tube, sag) - near;
      over = Math.max(over, e); short = Math.max(short, -e);
      if (near < 1.05 * w * tube) surface = Math.max(surface, Math.abs(e) / (w * tube));
    }
  }
  ok(over < 0.003 && short < 2.2 * sag && surface < 0.02, `${name}: ${knot.chords} chords never overshoot (by ${over.toFixed(4)}), and are exact at the surface (${(100 * surface).toFixed(2)}% of the strand)`);

  // The thickest strand still fits between its neighbours.
  const pts = dense.map((d) => d.filter((_, i) => i % 20 === 0)), M = N / 20;
  let gap = 9;
  const lengths = pts.map((d) => { const l = [0]; for (let i = 1; i <= M; i++) l.push(l[i - 1] + Math.hypot(...sub(d[i % M], d[i - 1]))); return l; });
  pts.forEach((A, a) => pts.forEach((B, b) => { if (b >= a) A.forEach((p, i) => B.forEach((q, j) => {
    const e = Math.hypot(...sub(p, q));
    if (a === b) { const run = Math.abs(lengths[a][i] - lengths[a][j]), arc = Math.min(run, lengths[a][M] - run); if (arc < 2.2 * e || arc < 0.05 * lengths[a][M]) return; }
    gap = Math.min(gap, e);
  })); }));
  const thickest = 2 * tube * paramsFor(name)[0].max;
  ok(thickest < gap, `${name}: the thickest strand (${thickest.toFixed(3)}) fits the narrowest gap (${gap.toFixed(3)})`);
}

// ---- Torus knots, on the 3-sphere --------------------------------------------------
{
  let worst = 0, at = '', near0 = 0;
  for (let p = 1; p <= 12; p++) for (let q = 1; q <= 12; q++) for (let i = 0; i < 40; i++) {
    const g = [0, 0, 0, 0].map(() => rnd() + rnd() + rnd() - 1.5), l = Math.hypot(...g);
    const r1 = Math.hypot(g[0], g[1]) / l, r2 = Math.hypot(g[2], g[3]) / l, a = Math.atan2(g[1], g[0]), b = Math.atan2(g[3], g[2]);
    const norm = p * p + q * q, phase = q * a - p * b, strand = Math.round(phase / TAU);
    let most = -1;
    for (let k = -1; k < 2; k++) {
      const off = (phase - TAU * (strand + k)) / norm, start = [q * off, -p * off]; let s = 0;
      for (let n = 0; n < 4; n++) { const e = [start[0] - p * s, start[1] - q * s]; s += clamp((p * r1 * Math.sin(e[0]) + q * r2 * Math.sin(e[1])) / Math.max(p * p * r1 * Math.cos(e[0]) + q * q * r2 * Math.cos(e[1]), 0.25 * norm * Math.max(r1, r2)), -0.6 / q, 0.6 / q); }
      most = Math.max(most, (r1 * Math.cos(start[0] - p * s) + r2 * Math.cos(start[1] - q * s)) * Math.SQRT1_2);
    }
    // Truth: every strand of the (p, q) set, walked finely.
    const gcd = (m, n) => (n ? gcd(n, m % n) : m), parts = gcd(p, q); let best = -1;
    for (let c = 0; c < parts; c++) for (let n = 0; n < 1200; n++) { const t = TAU * n / 1200 / parts; best = Math.max(best, (r1 * Math.cos(a - p * t) + r2 * Math.cos(b - q * t + TAU * c / p)) * Math.SQRT1_2); }
    const found = Math.acos(Math.min(1, most)), truth = Math.acos(Math.min(1, best)), over = (found - truth) / Math.max(truth, 0.02);
    if (over > worst) { worst = over; at = `${p},${q} r1 ${r1.toFixed(2)} true ${truth.toFixed(2)}`; }
    if (truth < 0.2) near0 = Math.max(near0, found - truth);
  }
  ok(worst < 0.1, `torus knots 1..12 by 1..12: worst excess ${(100 * worst).toFixed(1)}% (${at}), near strands ${near0.toFixed(4)}`);
  const top = paramsFor('torusknot')[0].max;
  ok(2 * 1.29 * top < TAU * Math.SQRT1_2, 'and their strands cannot merge at full thickness');
}

console.log('\nWiring');
ok(KNOTS_SHADER_WGSL.includes(KNOTS_WGSL) && !KNOTS_SHADER_WGSL.includes('`') && !KNOTS_WGSL.includes('NaN'), 'the shader carries the generated knots');
ok(Object.keys(KNOTS).every((k) => SHAPES.some((s) => s.name === k && s.de === `knot_${k}(pos)`)), 'every knot is a registered shape');
{
  const face = (p) => [-p[2], p[1], p[0]];
  const [a, b, c] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map(face);
  ok(/vec3<f32>\(-pos\.z, pos\.y, pos\.x\)/.test(KNOTS_SHADER_WGSL) && dot(a, [b[1] * c[2] - b[2] * c[1], b[2] * c[0] - b[0] * c[2], b[0] * c[1] - b[1] * c[0]]) === 1, 'turning a knot to face the viewer does not mirror it');
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
