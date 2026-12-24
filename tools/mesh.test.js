// The surfaces drawn as triangles: are they the surfaces they claim to be?
import {
  buildMesh, meshKey, kleinPoint, boyPoint, costaPoint, calabiPoint, VERTEX_FLOATS,
  superPoint, supershapePoint,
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
for (const name of ['superquadric', 'supertoroid', 'supershape']) {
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
  ok(list.every((p) => meshKey(name, base) !== meshKey(name, { ...base, [p.key]: p.min })), `${name}: every slider rebuilds the mesh`);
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
