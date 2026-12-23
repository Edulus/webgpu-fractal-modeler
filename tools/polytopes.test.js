// The regular 4D polytopes (src/polytopes.js) and the distance estimate built on
// them (src/shaders/fourd.wgsl.js), checked against brute force.
import { POLYTOPES, FOLD_SWEEPS, POLYTOPES_WGSL, chamber, fold, dot } from '../src/polytopes.js';
import { FOURD_WGSL } from '../src/shaders/fourd.wgsl.js';
import { SHAPE_PARAMS, drivenParam } from '../src/shape-params.js';
import { SHAPES } from '../src/shapes.js';

let passed = 0, failed = 0;
function ok(c, label) { if (c) { passed++; console.log(`  ok   ${label}`); } else { failed++; console.error(`  FAIL ${label}`); } }
let seed = 7;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const gauss = () => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());
const unit = (a) => { const l = Math.hypot(...a); return a.map((v) => v / l); };
const direction = () => unit([gauss(), gauss(), gauss(), gauss()]);
const chord = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));
const angle = (a, b) => 2 * Math.asin(Math.min(1, chord(a, b) / 2));

// Ports of fdLift, its inverse, fdSphereToWorld and the arc distance.
const lift = (p) => { const r2 = p[0] ** 2 + p[1] ** 2 + p[2] ** 2; return [...p.map((v) => 2 * v), r2 - 1].map((v) => v / (1 + r2)); };
const project = (z) => z.slice(0, 3).map((v) => v / (1 - z[3]));
const toWorld = (p, delta) => { const r = Math.hypot(...p), s = Math.sin(delta / 2), c = Math.cos(delta / 2); return s * (1 + r * r) / Math.max(c + r * s, 1e-4); };
const arcAngle = (z, c) => {
  const a = dot(z, c.vertex), b = dot(z, c.along);
  let q = c.vertex;
  if (b > 0) q = a > 0 && b < a * Math.tan(c.half) ? unit(c.vertex.map((v, i) => v * a + c.along[i] * b)) : c.middle;
  return angle(z, q);
};

for (const [name, p] of Object.entries(POLYTOPES)) {
  const c = chamber(p.schlafli);
  const id = (v) => v.map((x) => Math.round(x * 1e5)).join();
  const orbit = new Map([[id(c.vertex), c.vertex]]);
  const queue = [c.vertex];
  while (queue.length) {
    const v = queue.pop();
    for (const m of c.n) {
      const w = v.map((x, i) => x - 2 * dot(v, m) * m[i]);
      if (!orbit.has(id(w))) { orbit.set(id(w), w); queue.push(w); }
    }
  }
  const V = [...orbit.values()];
  const edges = [];
  for (let i = 0; i < V.length; i++) for (let j = i + 1; j < V.length; j++) if (Math.abs(dot(V[i], V[j]) - Math.cos(2 * c.half)) < 1e-6) edges.push([V[i], V[j]]);
  ok(V.length === p.vertices && edges.length === p.edges, `${name}: ${V.length} vertices, ${edges.length} edges`);

  let deepest = 0;
  for (let i = 0; i < 30000; i++) deepest = Math.max(deepest, fold(direction(), c.n).sweeps);
  ok(deepest <= FOLD_SWEEPS[name], `${name}: folding finishes within the shader's ${FOLD_SWEEPS[name]} sweeps (worst seen ${deepest})`);

  // The folded distance is the distance to the nearest edge of the whole figure,
  // and its Euclidean form never exceeds the true distance in space.
  let worst = 0, over = 0, loosest = 0;
  for (let i = 0; i < 60; i++) {
    const x = unit([gauss(), gauss(), gauss()]).map((v) => v * 2.5 * rnd());
    const z = lift(x);
    const delta = arcAngle(fold(z, c.n).z, c);
    let best = 9, space = 1e9;
    for (const [a, b] of edges) {
      for (let k = 0; k <= 40; k++) {
        const q = unit(a.map((v, j) => v + (b[j] - v) * k / 40));
        best = Math.min(best, angle(z, q));
        if (q[3] < 0.9999) { const y = project(q); space = Math.min(space, Math.hypot(...x.map((v, j) => v - y[j]))); }
      }
    }
    worst = Math.max(worst, delta - best);
    const bound = toWorld(x, delta);
    if (bound > space + 1e-9) over++;
    loosest = Math.max(loosest, space / bound);
  }
  ok(worst < 1e-9 && over === 0, `${name}: never overestimates, against every edge (tightest within ${loosest.toFixed(2)}x)`);
}

// The ball formula itself: exact, so equal to the nearest of many projected points.
{
  let bad = 0;
  for (let i = 0; i < 200; i++) {
    const x = unit([gauss(), gauss(), gauss()]).map((v) => v * 3 * rnd());
    const z = lift(x), delta = 0.02 + 0.5 * rnd(), bound = toWorld(x, delta);
    let near = 1e9;
    for (let k = 0; k < 4000; k++) {
      const g = direction(), t = unit(g.map((v, j) => v - dot(g, z) * z[j]));
      const y = project(z.map((v, j) => v * Math.cos(delta) + t[j] * Math.sin(delta)));
      near = Math.min(near, Math.hypot(...x.map((v, j) => v - y[j])));
    }
    if (near < bound - 1e-9 || near > bound * 1.1) bad++;
  }
  ok(bad === 0, 'the sphere-to-space distance is a lower bound and is attained');
}

console.log('\nWiring');
ok(FOURD_WGSL.includes(POLYTOPES_WGSL) && !FOURD_WGSL.includes('`'), 'the shader carries the generated constants');
ok(/let c = cos\(delta \* 0\.5\);\s*return s \* \(1\.0 \+ r \* r\) \/ max\(c \+ r \* s, 1e-4\);/.test(FOURD_WGSL), 'and the distance formula tested here');
const fourD = SHAPES.filter((s) => s.de?.startsWith('fd')).map((s) => s.name);
ok(fourD.length === 8 && fourD.every((n) => drivenParam(n)?.slot === 0 && drivenParam(n).rate === 'spin4d'), 'every 4D shape spins its own turn');
ok(!/shapeParam\(1u\)/.test(FOURD_WGSL), 'the spin rate is integrated on the CPU and never read by the shader');
ok(drivenParam('mandelbulb') === null && drivenParam('nosuchshape') === null, 'other shapes drive nothing');
ok(Object.values(SHAPE_PARAMS).every((l) => l.every((p) => !p.rateOf || l.some((o) => o.key === p.rateOf))), 'every rate names a parameter of the same shape');

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
