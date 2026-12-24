// The surfaces drawn as triangles: are they the surfaces they claim to be?
import {
  buildMesh, meshKey, kleinPoint, boyPoint, costaPoint, calabiPoint, VERTEX_FLOATS,
  superPoint, supershapePoint, hyperPoint, harmonic, tangle, tangleScale,
  enneperPoint, romanPoint, diniPoint, bendPoint,
} from '../src/meshes.js';
import { meshWGSL, MESH_STYLES } from '../src/shaders/mesh.wgsl.js';
import { SHAPES } from '../src/shapes.js';
import { defaultsFor, paramsFor } from '../src/shape-params.js';

let failed = 0;
const ok = (good, what) => { console.log(`${good ? 'ok  ' : 'FAIL'} ${what}`); if (!good) failed++; };
const { PI, cos, sin, abs, hypot, max } = Math;
const TAU = 2 * PI;
const dist = (a, b) => hypot(...a.map((v, i) => v - b[i]));
const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
let seed = 1;
const random = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
const worst = (n, f) => { let w = 0; for (let i = 0; i < n; i++) w = max(w, f()); return w; };

// ---- Gluing ----------------------------------------------------------------------
ok(worst(200, () => { const a = random() * TAU; return dist(kleinPoint(0, a), kleinPoint(TAU, PI - a)); }) < 1e-9,
   'Klein bottle: the ends meet with the cross-section reversed, so it has one side');
ok(worst(200, () => { const a = random() * TAU; return dist(kleinPoint(a, 0), kleinPoint(a, TAU)); }) < 1e-9,
   'Klein bottle: the tube closes');
ok(worst(200, () => { const a = random() * TAU; return dist(boyPoint(cos(a), sin(a)), boyPoint(-cos(a), -sin(a))); }) < 1e-9,
   'Boy: every rim point coincides with the one opposite, making a projective plane');
ok(worst(200, () => {
  const a = random() * TAU, r = random(), p = boyPoint(r * cos(a), r * sin(a)), q = boyPoint(r * cos(a + TAU / 3), r * sin(a + TAU / 3));
  const turned = [1, -1].map((s) => [p[0] * cos(TAU / 3) + s * p[2] * sin(TAU / 3), p[1], -s * p[0] * sin(TAU / 3) + p[2] * cos(TAU / 3)]);
  return Math.min(...turned.map((t) => dist(t, q)));
}) < 1e-9, 'Boy: a third of a turn carries it to itself, about the upright axis');

// ---- Costa: minimal, and doubly periodic ---------------------------------------------
// A surface is minimal where its coordinates are conformal and harmonic.
{
  const h = 1e-3;
  let conformal = 0, harmonic = 0, periodic = 0;
  for (let i = 0; i < 400; i++) {
    const u = 0.06 + 0.88 * random(), v = 0.06 + 0.88 * random();
    if (hypot(u - 0.5, v) < 0.1 || hypot(u, v - 0.5) < 0.1 || hypot(u - 0.5, v - 1) < 0.1 || hypot(u - 1, v - 0.5) < 0.1) continue;
    const c = costaPoint(u, v), e = costaPoint(u + h, v), w = costaPoint(u - h, v), n = costaPoint(u, v + h), s = costaPoint(u, v - h);
    const du = e.map((x, k) => (x - w[k]) / (2 * h)), dv = n.map((x, k) => (x - s[k]) / (2 * h));
    const size = dot(du, du);
    conformal = max(conformal, abs(size - dot(dv, dv)) / size, abs(dot(du, dv)) / size);
    const curl = e.map((x, k) => (x + w[k] + n[k] + s[k] - 4 * c[k]) / (h * h));
    const bend = e.map((x, k) => (x + w[k] - 2 * c[k]) / (h * h));
    harmonic = max(harmonic, hypot(...curl) / (hypot(...bend) + size));
    periodic = max(periodic, dist(c, costaPoint(u + 1, v)), dist(c, costaPoint(u, v + 1)));
  }
  ok(conformal < 2e-3 && harmonic < 2e-3, `Costa: conformal (${conformal.toExponential(1)}) and harmonic (${harmonic.toExponential(1)}), so its mean curvature is zero`);
  ok(periodic < 1e-9, 'Costa: closes up over the square lattice, so it is a torus with three points removed');
}

// ---- Enneper, helicoid and catenoid: minimal ---------------------------------------------
const slopes = (f, x, y, h = 1e-4) => {
  const [c, e, w, n, s] = [f(x, y), f(x + h, y), f(x - h, y), f(x, y + h), f(x, y - h)];
  return { x: e.map((v, k) => (v - w[k]) / (2 * h)), y: n.map((v, k) => (v - s[k]) / (2 * h)), sum: e.map((v, k) => (v + w[k] + n[k] + s[k] - 4 * c[k]) / (h * h)) };
};
const notMinimal = (f, x, y) => { const d = slopes(f, x, y), size = dot(d.x, d.x); return max(abs(size - dot(d.y, d.y)) / size, abs(dot(d.x, d.y)) / size, hypot(...d.sum) / size); };
ok(worst(300, () => { const k = 1 + Math.floor(random() * 6), a = random() * TAU, r = 0.2 + random(); return notMinimal((x, y) => enneperPoint(k, x, y), r * cos(a), r * sin(a)); }) < 1e-4,
   'Enneper: conformal and harmonic at every order, so minimal');
ok(worst(300, () => { const turn = random(); return notMinimal((a, v) => bendPoint(turn, a, v), (random() - 0.5) * TAU, 3 * random() - 1.5); }) < 1e-4,
   'helicoid to catenoid: minimal at every stage');
ok(worst(300, () => {
  const a = random() * TAU, v = 3 * random() - 1.5, size = (turn) => { const d = slopes((x, y) => bendPoint(turn, x, y), a, v); return dot(d.x, d.x); };
  return abs(size(random()) / size(0) - 1);
}) < 1e-5, 'helicoid to catenoid: nothing is stretched');
ok(worst(200, () => { const v = 3 * random() - 1.5, a = random() * TAU, p = bendPoint(0.25, a, v), q = bendPoint(0, a, v); return max(abs(hypot(p[0], p[2]) - Math.cosh(p[1])), abs(q[0] * cos(q[1]) + q[2] * sin(q[1]))); }) < 1e-9,
   'helicoid to catenoid: the ends are the helicoid and the catenoid');

// ---- Roman and Dini ----------------------------------------------------------------------
ok(worst(300, () => { const b = random(), a = random() * TAU, r = PI / 2; return dist(romanPoint(b, r * cos(a), r * sin(a)), romanPoint(b, -r * cos(a), -r * sin(a))); }) < 1e-9,
   'Roman: opposite edge points coincide, all the way to Boy');
ok(worst(300, () => {
  // Steiner's equation on three axes at right angles, equally inclined to the upright;
  // the three double lines cross at height 1, and the whole is sqrt(3) times his.
  const a = random() * TAU, r = random() * PI / 2, p = romanPoint(0, r * cos(a), r * sin(a));
  const [x, y, z] = [0, 1, 2].map((k) => { const t = k * TAU / 3; return ((1 - p[1]) + Math.SQRT2 * (p[0] * cos(t) + p[2] * sin(t))) / 3; });
  return abs(x * x * y * y + y * y * z * z + z * z * x * x - x * y * z);
}) < 1e-9, 'Roman: every point satisfies Steiner\'s equation');
ok(worst(300, () => {
  const twist = 0.05 + 0.45 * random(), a = random() * TAU, t = random() < 0.5 ? -0.1 - 2.5 * random() : 0.1 + 0.3 * random(), h = 1e-4;
  // Curvature is the area the normal sweeps over the area the point does.
  const point = slopes((x, y) => diniPoint(twist, x, y).p, a, t, h), normal = slopes((x, y) => diniPoint(twist, x, y).n, a, t, h), n = diniPoint(twist, a, t).n;
  const det = (u, v) => n[0] * (u[1] * v[2] - u[2] * v[1]) + n[1] * (u[2] * v[0] - u[0] * v[2]) + n[2] * (u[0] * v[1] - u[1] * v[0]);
  return abs(det(normal.x, normal.y) / det(point.x, point.y) * (1 + twist * twist) + 1);
}) < 1e-3, 'Dini: the same negative curvature everywhere');

// ---- Calabi-Yau ------------------------------------------------------------------
{
  const power = (z, n) => { let r = [1, 0]; for (let i = 0; i < n; i++) r = [r[0] * z[0] - r[1] * z[1], r[0] * z[1] + r[1] * z[0]]; return r; };
  let residual = 0, tangent = 0;
  for (let n = 3; n <= 8; n++) {
    for (let i = 0; i < 100; i++) {
      const k1 = Math.floor(random() * n), k2 = Math.floor(random() * n), x = 2 * random() - 1, y = 0.05 + (PI / 2 - 0.1) * random();
      const { p, tu, tv } = calabiPoint(n, k1, k2, x, y);
      const a = power(p.slice(0, 2), n), b = power(p.slice(2), n);
      residual = max(residual, hypot(a[0] + b[0] - 1, a[1] + b[1]));
      const q = calabiPoint(n, k1, k2, x + 1e-6, y).p.map((v, k) => (v - p[k]) / 1e-6);
      const flat = q.map((v, k) => v - dot(q, tu) * tu[k] - dot(q, tv) * tv[k]);
      tangent = max(tangent, hypot(...flat) / hypot(...q));
    }
  }
  ok(residual < 1e-9, 'Calabi-Yau: every point satisfies z1^n + z2^n = 1, for each degree offered');
  ok(tangent < 1e-4, 'Calabi-Yau: the tangents given for shading are tangent');
}

// ---- Superquadrics and supershapes ----------------------------------------------------
{
  let residual = 0, normal = 0;
  for (let i = 0; i < 3000; i++) {
    const e1 = 0.1 + 2.9 * random(), e2 = 0.1 + 2.9 * random(), hole = i % 2 ? 0.05 + 2 * random() : 0;
    const s = random(), r = random(), { p, n } = superPoint(e1, e2, hole, s, r);
    // Barr's implicit equation, evaluated on the longer side to avoid overflow.
    const norm = (a, b, e) => { const m = max(abs(a), abs(b)); return m && m * ((abs(a) / m) ** (2 / e) + (abs(b) / m) ** (2 / e)) ** (e / 2); };
    const rho = norm(p[0], p[2], e2), across = hole ? rho - hole - 1 : rho;
    residual = max(residual, abs(norm(across, p[1], e1) - 1));
    const h = 1e-6, near = (ds, dr) => superPoint(e1, e2, hole, s + ds, r + dr).p.map((v, k) => v - p[k]);
    if (Math.min(...[s * 8, hole ? r * 8 : r * 4].map((x) => abs(x - Math.round(x)))) < 0.02) continue;
    for (const d of [near(h, 0), near(0, h)]) if (hypot(...d) > 1e-9) normal = max(normal, abs(dot(d, n)) / hypot(...d));
  }
  ok(residual < 1e-9, 'superquadric and supertoroid: every point satisfies the implicit equation');
  ok(normal < 1e-2, `superquadric and supertoroid: the normals are normal (${normal.toExponential(1)})`);
}
ok(worst(300, () => {
  const v = { points: Math.floor(13 * random()), layers: Math.floor(13 * random()), spread: 0.4 + 3 * random(), bulge: 0.2 + 3 * random() };
  const b = (random() - 0.5) * PI, a = TAU * random(), p = supershapePoint(v, a, b);
  const turn = TAU / (v.points || 1), q = supershapePoint(v, a + turn, b);
  const back = [q[0] * cos(turn) + q[2] * sin(turn), q[1], q[2] * cos(turn) - q[0] * sin(turn)];
  return dist(back, p) / hypot(...p);
}) < 1e-6, 'supershape: closes up, and repeats once for each point');
{
  let residual = 0, normal = 0;
  const norm = (a, b, e) => { const m = max(abs(a), abs(b)); return m && m * ((abs(a) / m) ** (2 / e) + (abs(b) / m) ** (2 / e)) ** (e / 2); };
  for (let i = 0; i < 3000; i++) {
    const e1 = 0.1 + 2.9 * random(), e2 = 0.1 + 2.9 * random(), sheets = 1 + i % 2, size = 0.4 + 3 * random(), s = random(), t = 0.05 + 0.9 * random();
    const { p, n } = hyperPoint(e1, e2, sheets, size, s, t), ring = norm(p[0], p[2], e2);
    const [big, small] = sheets === 1 ? [ring, abs(p[1])] : [abs(p[1]), ring];
    residual = max(residual, abs(norm(1, small, e1) / big - 1));
    if (abs(s * 8 - Math.round(s * 8)) < 0.02) continue;
    for (const [ds, dt] of [[1e-6, 0], [0, 1e-6]]) {
      const d = hyperPoint(e1, e2, sheets, size, s + ds, t + dt).p.map((v, k) => v - p[k]);
      if (hypot(...d) > 1e-9) normal = max(normal, abs(dot(d, n)) / hypot(...d));
    }
  }
  ok(residual < 1e-9 && normal < 1e-2, `superhyperboloids: on their equations, with true normals (${normal.toExponential(1)})`);

  // Harmonic: Laplacian of r^l Y is zero, which only the right polynomials satisfy.
  let laplace = 0;
  for (let l = 1; l <= 9; l++) for (let m = 0; m <= l; m++) {
    const solid = (p) => { const r = hypot(...p); return r ** l * harmonic(l, m, p.map((c) => c / r)); };
    const p = [0.4 + random(), 0.3 + random(), 0.5 + random()], h = 1e-3;
    let sum = 0, scale = 1e-3;
    for (let k = 0; k < 3; k++) {
      const at = (d) => solid(p.map((c, i) => (i === k ? c + d : c))), second = (at(h) + at(-h) - 2 * at(0)) / (h * h);
      sum += second; scale += abs(second);
    }
    laplace = max(laplace, abs(sum) / scale);
  }
  ok(laplace < 1e-3, `spherical harmonics: every one offered is harmonic (${laplace.toExponential(1)})`);

  // Tanglecube: on its equation, closed, and with the right number of handles.
  const { cos: c, sin: s } = Math, up = ([x, y, z]) => [x * c(0.45) - y * s(0.45), x * s(0.45) + y * c(0.45), z];
  for (const [openness, euler, what] of [[-5, 2, 'closed'], [11.8, -8, 'a frame with five holes'], [15, 16, 'eight blobs']]) {
    const { vertices: v, indices } = buildMesh('tanglecube', { openness });
    const id = new Map(), same = [];
    let off = 0;
    for (let i = 0; i < v.length; i += VERTEX_FLOATS) {
      const p = up([v[i], v[i + 1], v[i + 2]]).map((x) => x / tangleScale(openness));
      off = max(off, abs(tangle(openness, p)));
      const key = p.map((x) => Math.round(x * 5e4)).join();
      if (!id.has(key)) id.set(key, id.size);
      same.push(id.get(key));
    }
    const edges = new Map(), used = new Set();
    let faces = 0;
    for (let k = 0; k < indices.length; k += 3) {
      const t = [0, 1, 2].map((q) => same[indices[k + q]]);
      if (new Set(t).size < 3) continue;
      faces++;
      t.forEach((a, q) => { used.add(a); const b = t[(q + 1) % 3], e = `${Math.min(a, b)}_${max(a, b)}`; edges.set(e, (edges.get(e) ?? 0) + 1); });
    }
    const got = used.size - edges.size + faces;
    ok(off < 1e-3 && got === euler && [...edges.values()].every((n) => n === 2), `tanglecube at ${openness}: ${what}, watertight (Euler ${got})`);
  }
}
for (const name of ['superquadric', 'supertoroid', 'supershape', 'harmonic', 'hyperboloidone', 'hyperboloidtwo', 'tanglecube', 'enneper', 'roman', 'dini']) {
  const list = paramsFor(name).filter((p) => p.key !== 'windows'), base = defaultsFor(name);
  let bad = 0, wide = 0;
  for (let c = 0; c < 2 ** list.length; c++) {
    const values = { ...base };
    list.forEach((p, k) => { values[p.key] = (c >> k) & 1 ? p.max : p.min; });
    const { vertices: v } = buildMesh(name, values);
    for (let i = 0; i < v.length; i += VERTEX_FLOATS) {
      const n = [v[i + 5] * v[i + 10] - v[i + 6] * v[i + 9], v[i + 6] * v[i + 8] - v[i + 4] * v[i + 10], v[i + 4] * v[i + 9] - v[i + 5] * v[i + 8]];
      const size = hypot(...n);
      if (!(size > 1e-3)) bad++;
      wide = max(wide, hypot(v[i], v[i + 1], v[i + 2]));
    }
  }
  ok(bad === 0 && wide < 2, `${name}: sound with every slider at either end (reaches ${wide.toFixed(2)})`);
  ok(list.every((p) => meshKey(name, base) !== meshKey(name, { ...base, [p.key]: base[p.key] === p.min ? p.max : p.min })), `${name}: every slider rebuilds the mesh`);
}

// ---- What is handed to the GPU ---------------------------------------------------
const meshes = SHAPES.filter((s) => s.kind === 'mesh').map((s) => s.name);
ok(meshes.length > 0 && meshes.every((n) => MESH_STYLES[n]) && Object.keys(MESH_STYLES).every((n) => meshes.includes(n)),
   'every mesh shape has a drawing style, and every style a shape');
for (const name of meshes) {
  const params = paramsFor(name);
  const { vertices, indices } = buildMesh(name, defaultsFor(name));
  const count = vertices.length / VERTEX_FLOATS;
  ok(vertices.every(Number.isFinite) && indices.every((i) => i < count), `${name}: finite, and no triangle points outside the buffer`);
  ok(indices.length / 3 <= 100000, `${name}: ${indices.length / 3} triangles, light enough for an integrated GPU`);
  let skew = 0;
  for (let i = 0; i < count; i++) {
    const t = vertices.subarray(i * VERTEX_FLOATS + 4, i * VERTEX_FLOATS + 8), b = vertices.subarray(i * VERTEX_FLOATS + 8, i * VERTEX_FLOATS + 12);
    skew = max(skew, abs(dot([...t], [...b])));
  }
  ok(skew < 0.9999, `${name}: the two tangents never line up, so every vertex has a normal`);
  ok(params.some((p) => p.key === 'windows' && p.slot === 3), `${name}: windows are in the slot the shader reads`);
  const code = meshWGSL(name);
  ok(!code.includes('`') && !code.includes('undefined'), `${name}: its shader is complete`);
}
ok(meshKey('calabiyau', { degree: 5 }) !== meshKey('calabiyau', { degree: 6 })
   && meshKey('calabiyau', { degree: 5, turn4d: 0.1 }) === meshKey('calabiyau', { degree: 5, turn4d: 0.2 }),
   'turning in 4D does not rebuild the mesh; changing the degree does');
let threw = false;
try { meshWGSL('gyroid'); } catch { threw = true; }
ok(threw, 'a shape that is not a mesh is refused');

if (failed) { console.error(`${failed} FAILED`); process.exit(1); }
console.log('mesh: all checks passed');
