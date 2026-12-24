// meshes.js — surfaces that are given by a formula for their points rather than for
// the distance to them. They cross themselves or have edges at infinity, so there is
// no inside to trace towards; they are drawn as triangles instead.
//
// buildMesh() returns interleaved vertices and triangle indices. Points and tangents
// have four coordinates because the Calabi-Yau surface lives in 4D and is turned
// there before being projected; the others leave the fourth at zero. Tangents come
// from the formulas, so the shading normal is exact at every vertex.
//
// Pure: no WebGPU, no DOM.

const { PI, cos, sin, cosh, sinh, sqrt, abs, hypot, exp, min, max } = Math;
const TAU = 2 * PI;

// position 4, tangent 4, tangent 4, grid coordinates 2, tone, third grid coordinate, occlusion 2
// (seen from the side the normal points to, and from the other).
export const VERTEX_FLOATS = 18;

const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (v) => { const l = hypot(...v) || 1; return v.map((c) => c / l); };

// Complex numbers as [re, im].
const mul = (a, b) => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
const div = (a, b) => { const d = b[0] * b[0] + b[1] * b[1]; return [(a[0] * b[0] + a[1] * b[1]) / d, (a[1] * b[0] - a[0] * b[1]) / d]; };
const power = (a, p) => { const r = hypot(a[0], a[1]) ** p, t = Math.atan2(a[1], a[0]) * p; return [r * cos(t), r * sin(t)]; };

// Tangents of a map of the plane into space, by central differences in double
// precision: good to about ten digits.
function numericTangents(f, x, y, h = 1e-5) {
  const along = (dx, dy) => { const a = f(x + dx, y + dy), b = f(x - dx, y - dy); return unit(a.map((v, i) => v - b[i])); };
  return [along(h, 0), along(0, h)];
}

// ---- Klein bottle ----------------------------------------------------------------
// Franzoni's bottle: a tube of varying radius swept along a teardrop. The two ends of
// the sweep meet with the tube's cross-section reversed, which is what makes it
// one-sided. t runs along the bottle and a round the tube.
export function kleinPoint(t, a) {
  const A = 20, B = 8, C = 5.5, D = 0.4;
  // The direction of travel with its common factor 2 sin(t/2), zero at both ends,
  // divided out.
  const d = unit([A * cos(t / 2), B * sin(1.5 * t)]);
  const inside = max(t * (TAU - t), 0);
  const r = C - D * (t - PI) * sqrt(inside);
  const x = A * (1 - cos(t)) - r * cos(a) * d[1];
  const y = B * sin(t) * (1 - cos(t)) + r * cos(a) * d[0];
  // Upright, and broadside to the opening view.
  return [r * sin(a) / 17, (x - 22.6) / 17, y / 17];
}

// ---- Boy's surface ---------------------------------------------------------------
// The Bryant-Kusner parametrisation: a disc whose opposite edge points coincide.
export function boyPoint(x, y) {
  const w = [x, y], w2 = mul(w, w), w3 = mul(w2, w), w4 = mul(w2, w2), w6 = mul(w3, w3);
  const bottom = [w6[0] + sqrt(5) * w3[0] - 1, w6[1] + sqrt(5) * w3[1]];
  const g1 = -1.5 * div(mul(w, [1 - w4[0], -w4[1]]), bottom)[1];
  const g2 = -1.5 * div(mul(w, [1 + w4[0], w4[1]]), bottom)[0];
  const g3 = div([1 + w6[0], w6[1]], bottom)[1] - 0.5;
  const g = g1 * g1 + g2 * g2 + g3 * g3;
  // Threefold axis upright.
  return [g1 / g * 0.8, g3 / g * 0.8 + 0.85, -g2 / g * 0.8];
}

// ---- Costa's surface --------------------------------------------------------------
// Gray's formula, in Weierstrass functions of the square lattice, summed from series
// in q = exp(-pi) that gain nearly three digits a term.
const E1 = 6.875185818020372;
function weierstrass(x, y) {
  // zeta gains a constant for each step of the lattice; p repeats exactly.
  const across = Math.round(x), up = Math.round(y);
  x -= across;
  y -= up;
  // cot and 1/sin^2 of pi z
  const s = [sin(PI * x) * cosh(PI * y), cos(PI * x) * sinh(PI * y)];
  const c = [cos(PI * x) * cosh(PI * y), -sin(PI * x) * sinh(PI * y)];
  const cot = div(c, s), inv = div([1, 0], mul(s, s));
  const zeta = [PI * x + PI * cot[0], PI * y + PI * cot[1]];
  const p = [PI * PI * inv[0] - PI, PI * PI * inv[1]];
  for (let n = 1; n <= 7; n++) {
    const q = exp(-TAU * n), k = q / (1 - q), a = TAU * n * x, b = TAU * n * y;
    zeta[0] += 4 * PI * k * sin(a) * cosh(b);
    zeta[1] += 4 * PI * k * cos(a) * sinh(b);
    p[0] -= 8 * PI * PI * n * k * cos(a) * cosh(b);
    p[1] += 8 * PI * PI * n * k * sin(a) * sinh(b);
  }
  zeta[0] += PI * across;
  zeta[1] -= PI * up;
  return { zeta, p };
}
export function costaPoint(u, v) {
  const o = weierstrass(u, v), a = weierstrass(u - 0.5, v), b = weierstrass(u, v - 0.5);
  const k = PI / (2 * E1), d = [a.zeta[0] - b.zeta[0], a.zeta[1] - b.zeta[1]];
  const x = 0.5 * (-o.zeta[0] + PI * u + PI * PI / (4 * E1) + k * d[0]);
  const y = 0.5 * (o.zeta[1] + PI * v + PI * PI / (4 * E1) + k * (a.zeta[1] - b.zeta[1]));
  const z = 0.25 * sqrt(TAU) * Math.log(hypot(o.p[0] - E1, o.p[1]) / hypot(o.p[0] + E1, o.p[1]));
  return [x, z, y];
}

// ---- Calabi-Yau ------------------------------------------------------------------
// The part of z1^n + z2^n = 1 that Hanson draws: n^2 patches, each the image of a
// strip under powers of cosh and sinh. A complex curve's tangent plane is a complex
// line, spanned by (z2^(n-1), -z1^(n-1)) and i times it, so the tangents are exact
// even where the parametrisation has corners.
export function calabiPoint(n, k1, k2, x, y) {
  const z1 = mul(power([cosh(x) * cos(y), sinh(x) * sin(y)], 2 / n), [cos(TAU * k1 / n), sin(TAU * k1 / n)]);
  const z2 = mul(power([cosh(x) * sin(y), -sinh(x) * cos(y)], 2 / n), [cos(TAU * k2 / n), sin(TAU * k2 / n)]);
  const a = power(z2, n - 1), b = power(z1, n - 1);
  const t = unit([a[0], a[1], -b[0], -b[1]]);
  return { p: [...z1, ...z2], tu: t, tv: [-t[1], t[0], -t[3], t[2]] };
}

// ---- Superquadrics ---------------------------------------------------------------
// A circle with its corners moved: (|cos|^e, |sin|^e). e near 0 is a square, 1 a
// circle, 2 a diamond, and beyond that a star. s runs 0..1 once round, evenly by
// direction, with a sample landing on every corner a grid divisible by 8 can hit.
// c, d are the point; nc, nd the parts of the normal, and 0 on the axes, where a star
// has a cusp and points straight out.
export function superCircle(e, s) {
  const eighth = ((s * 8) % 8 + 8) % 8, k = Math.floor(eighth), f = eighth - k;
  const t = Math.tan((k % 2 ? 1 - f : f) * PI / 4);           // short side over long
  const w = Math.atan(t ** (1 / e));
  const long = cos(w) ** e, small = sin(w);
  const point = [long, long * t], normal = [cos(w) ** (2 - e), small > 1e-9 ? small ** (2 - e) : 0];
  const swap = k % 4 === 1 || k % 4 === 2;
  const sx = k >= 2 && k < 6 ? -1 : 1, sy = k >= 4 ? -1 : 1;
  const place = ([a, b]) => (swap ? [sx * b, sy * a] : [sx * a, sy * b]);
  const [c, d] = place(point), [nc, nd] = place(normal);
  return { c, d, nc, nd };
}

// Barr's solids of 1981: a profile swept round an outline, each a supercircle. With
// hole = 0 this is the superquadric; otherwise a ring whose hole has that radius,
// taking the profile's width as 1.
export function superPoint(profile, outline, hole, s, r) {
  const a = superCircle(profile, hole ? r : r / 2 - 0.25), b = superCircle(outline, s);
  const ring = hole ? hole + 1 + a.c : a.c;
  return {
    p: [ring * b.c, a.d, ring * b.d],
    n: unit([a.nc * b.nc, a.nd, a.nc * b.nd]),
  };
}

// Barr's hyperboloids: the same outline swept along a hyperbola instead. at runs from
// -1 to 1 along it.
//   one sheet:  ring^(2/e) - height^(2/e) = 1, cut at height +-size
//   two sheets: height^(2/e) - ring^(2/e) = 1, cut at ring = size, one sheet a side
export function hyperPoint(profile, outline, sheets, size, s, at, side = 1) {
  const near = abs(at) * size, far = (1 + near ** (2 / profile)) ** (profile / 2);
  // Both slopes over the larger one, which would otherwise overflow.
  const slope = near > 1e-9 ? (near / far) ** (2 / profile - 1) : 0;
  const b = superCircle(outline, s), sign = Math.sign(at) * side;
  return sheets === 1
    ? { p: [far * b.c, near * sign, far * b.d], n: unit([b.nc, -slope * sign, b.nd]) }
    : { p: [near * b.c, far * side, near * b.d], n: unit([-slope * b.nc, side, -slope * b.nd]) };
}

// ---- Spherical harmonics ---------------------------------------------------------
// The real harmonic of degree l and order m in direction d, not normalised.
export function harmonic(l, m, [x, y, z]) {
  // sin^m times cos(m longitude) is the real part of (x + iz)^m.
  let re = 1, im = 0;
  for (let i = 0; i < m; i++) [re, im] = [re * x - im * z, re * z + im * x];
  // What is left of the Legendre function, by its recurrence in the degree.
  let below = 0, value = 1;
  for (let k = m + 1; k <= l; k++) [below, value] = [value, ((2 * k - 1) * y * value - (k + m - 1) * below) / (k - m)];
  return re * value;
}

// ---- Tanglecube ------------------------------------------------------------------
export const tangle = (c, [x, y, z]) => x ** 4 + y ** 4 + z ** 4 - 5 * (x * x + y * y + z * z) + c;
// Fits the corners, the furthest points, to the frame while the cube is closed.
export const tangleScale = (c) => min(1 / 2.35, 1.48 / sqrt((15 + sqrt(225 - 12 * min(c, 18.75))) / 2));

// ---- Supershape ------------------------------------------------------------------
// Gielis's formula: a radius for each direction, repeating `points` times round.
export function superRadius(points, spread, bulge, angle) {
  const t = points * angle / 4;
  return (abs(cos(t)) ** bulge + abs(sin(t)) ** bulge) ** (-1 / spread);
}
export function supershapePoint({ points, layers, spread, bulge }, a, b) {
  const r = superRadius(points, spread, bulge, a), q = superRadius(layers, spread, bulge, b);
  return [r * cos(a) * q * cos(b), q * sin(b), r * sin(a) * q * cos(b)];
}

// ---- Enneper's surface -----------------------------------------------------------
// The minimal surface with Weierstrass data (1, z^order), at z = x + iy.
export function enneperPoint(order, x, y) {
  const r = hypot(x, y), a = Math.atan2(y, x), n = 2 * order + 1;
  const wing = r ** n / n, rise = 2 * r ** (order + 1) / (order + 1);
  return [r * cos(a) - wing * cos(n * a), rise * cos((order + 1) * a), -r * sin(a) - wing * sin(n * a)];
}

// ---- The Roman surface -------------------------------------------------------------
// Apery's family: at blend 0 Steiner's Roman surface, at 1 a Boy's surface. A disc of
// radius pi/2 whose opposite edge points coincide; the threefold axis is upright.
export function romanPoint(blend, x, y) {
  const r = hypot(x, y), a = Math.atan2(y, x), s = sin(r), c = cos(r), k = Math.SQRT2;
  const w = 2 - blend * k * sin(3 * a) * 2 * s * c;
  return [(k * cos(2 * a) * s * s + cos(a) * 2 * s * c) / w, 3 * s * s / w, (k * sin(2 * a) * s * s - sin(a) * 2 * s * c) / w];
}

// ---- Dini's surface ------------------------------------------------------------------
// A pseudosphere twisted along its axis: turning by a climbs by twist * a. t runs along
// the profile, a tractrix, and is 0 at the rim, a sharp edge. The slope along the
// profile vanishes there but its direction does not, so the normal is exact.
export function diniPoint(twist, a, t) {
  const ring = 1 / cosh(t), up = Math.tanh(t);
  return {
    p: [ring * cos(a), t - up + twist * a, ring * sin(a)],
    n: unit(cross([-ring * sin(a), twist, ring * cos(a)], [-ring * cos(a), up, -ring * sin(a)])),
  };
}

// ---- Helicoid to catenoid ------------------------------------------------------------
// The two are one surface bent without stretching, minimal all the way. Held as four
// numbers from which the shader takes any stage of it by a linear map.
export const bendVertex = (a, v) => [exp(v) * cos(a), exp(v) * sin(a), exp(-v) * cos(a), exp(-v) * sin(a)].map((c) => c / 2);
// What the shader does with them, for the tests: turn 0 is the helicoid, 1/4 the catenoid.
export function bendPoint(turn, a, v) {
  const p = bendVertex(a, v), c = cos(TAU * turn), s = sin(TAU * turn);
  return [c * (p[1] - p[3]) + s * (p[0] + p[2]), c * a + s * v, c * (p[2] - p[0]) + s * (p[1] + p[3])];
}

// ---- Assembly --------------------------------------------------------------------
class Mesh {
  constructor() { this.v = []; this.i = []; }

  // { p, tu, tv, grid, tone }. A third grid coordinate is for shapes with no natural
  // grid on them, whose windows are cut from a lattice in space.
  vertex({ p, tu, tv, grid, tone }) {
    const four = (a) => [a[0], a[1], a[2], a[3] ?? 0];
    this.v.push(...four(p), ...four(tu), ...four(tv), grid[0], grid[1], tone, grid[2] ?? 0.5, 1, 1);
  }

  // A grid of (columns + 1) x (rows + 1) points. at(s, t), with s and t from 0 to 1,
  // returns a vertex.
  patch(columns, rows, at) {
    const first = this.v.length / VERTEX_FLOATS;
    for (let j = 0; j <= rows; j++) {
      for (let i = 0; i <= columns; i++) {
        this.vertex(at(i / columns, j / rows));
      }
    }
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < columns; i++) {
        const a = first + j * (columns + 1) + i, b = a + columns + 1;
        this.i.push(a, a + 1, b, a + 1, b + 1, b);
      }
    }
  }
}

// How much of the sky each vertex sees, on either side of the surface: the mesh is
// flattened along each of a spread of directions, and a vertex is in the open where
// nothing lies above it.
function bakeOcclusion(vertices, indices, reach) {
  const DIRECTIONS = 64, SIZE = 96;
  const count = vertices.length / VERTEX_FLOATS;
  const depth = new Float32Array(SIZE * SIZE);
  const normals = new Float32Array(count * 3);
  const open = new Float32Array(count * 2), total = new Float32Array(count * 2);
  const at = (i, k) => vertices[i * VERTEX_FLOATS + k];
  const used = [];
  for (let i = 0; i < count; i++) {
    const n = unit(cross([at(i, 4), at(i, 5), at(i, 6)], [at(i, 8), at(i, 9), at(i, 10)]));
    normals.set(n, i * 3);
    if (hypot(at(i, 0), at(i, 1), at(i, 2)) <= reach) used.push(i);
  }
  const cell = new Int32Array(count), height = new Float32Array(count);
  for (let k = 0; k < DIRECTIONS; k++) {
    const y = 1 - (2 * k + 1) / DIRECTIONS, r = sqrt(1 - y * y), a = k * 2.39996323;
    const d = [r * cos(a), y, r * sin(a)];
    const right = unit(cross(abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], d)), up = cross(d, right);
    depth.fill(-1e9);
    for (const i of used) {
      const p = [at(i, 0), at(i, 1), at(i, 2)];
      const px = min(SIZE - 1, max(0, Math.floor((dot3(p, right) / reach * 0.5 + 0.5) * SIZE)));
      const py = min(SIZE - 1, max(0, Math.floor((dot3(p, up) / reach * 0.5 + 0.5) * SIZE)));
      cell[i] = py * SIZE + px;
      height[i] = dot3(p, d);
      depth[cell[i]] = max(depth[cell[i]], height[i]);
    }
    for (const i of used) {
      const facing = normals[i * 3] * d[0] + normals[i * 3 + 1] * d[1] + normals[i * 3 + 2] * d[2];
      const side = i * 2 + (facing > 0 ? 0 : 1), weight = abs(facing);
      total[side] += weight;
      // A slanted surface rises within its own cell; allow for that.
      const slack = (2 * reach / SIZE) * (1.5 + 1.5 * sqrt(1 - weight * weight) / max(weight, 0.15));
      if (depth[cell[i]] - height[i] < slack) open[side] += weight;
    }
  }
  for (const i of used) {
    for (const s of [0, 1]) vertices[i * VERTEX_FLOATS + 16 + s] = total[i * 2 + s] ? open[i * 2 + s] / total[i * 2 + s] : 1;
  }
  // A finite spread of directions leaves speckle: average it over neighbours.
  const sum = new Float32Array(count * 2), weight = new Float32Array(count);
  for (let round = 0; round < 6; round++) {
    sum.fill(0);
    weight.fill(0);
    for (let k = 0; k < indices.length; k += 3) {
      for (let e = 0; e < 3; e++) {
        const a = indices[k + e], b = indices[k + (e + 1) % 3];
        sum[a * 2] += at(b, 16); sum[a * 2 + 1] += at(b, 17); weight[a]++;
        sum[b * 2] += at(a, 16); sum[b * 2 + 1] += at(a, 17); weight[b]++;
      }
    }
    for (let i = 0; i < count; i++) {
      if (!weight[i]) continue;
      for (const s of [0, 1]) vertices[i * VERTEX_FLOATS + 16 + s] = 0.5 * at(i, 16 + s) + 0.5 * sum[i * 2 + s] / weight[i];
    }
  }
}

// Tipped by an angle towards the opening view, which sees upright shapes side-on.
const lean = ([x, y, z], a) => [x * cos(a) + y * sin(a), y * cos(a) - x * sin(a), z];

// Two directions at right angles to n and each other.
function across(n) {
  const tu = unit(cross(abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], n));
  return { tu, tv: cross(n, tu) };
}

// Centred and scaled to a radius of `size`.
function fit(mesh, size) {
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity], at = mesh.v;
  for (let i = 0; i < at.length; i += VERTEX_FLOATS) for (let k = 0; k < 3; k++) { low[k] = min(low[k], at[i + k]); high[k] = max(high[k], at[i + k]); }
  let reach = 0;
  for (let i = 0; i < at.length; i += VERTEX_FLOATS) {
    for (let k = 0; k < 3; k++) at[i + k] -= (low[k] + high[k]) / 2;
    reach = max(reach, hypot(at[i], at[i + 1], at[i + 2]));
  }
  for (let i = 0; i < at.length; i += VERTEX_FLOATS) for (let k = 0; k < 3; k++) at[i + k] *= size / reach;
}

function superSolid(mesh, { profile, outline, hole = 0 }) {
  // The furthest point is a corner: of the outline, and for a solid of the profile too.
  const corner = superCircle(outline, 0.125), rim = max(1, hypot(corner.c, corner.d));
  const edge = superCircle(profile, 0.125);
  const size = 1.3 / (hole ? (hole + 2) * rim : max(1.3, hypot(edge.c * rim, edge.d)));
  const tip = hole ? 0.65 : 0.3;
  mesh.patch(160, hole ? 80 : 88, (s, r) => {
    const { p, n } = superPoint(profile, outline, hole, s, r);
    return {
      p: lean(p, tip).map((c) => c * size), ...across(lean(n, tip)),
      grid: [s * 32, r * 16],
      tone: hole ? 0.4 - 0.3 * cos(TAU * r) : 0.2 + 0.6 * abs(p[1]),
    };
  });
}

function hyperboloid(mesh, sheets, profile, outline, size) {
  // Even spacing, with a grid line at 1, where a square profile has its corner.
  const cells = 48, corner = size > 1 ? Math.round(cells / size) / cells : 1;
  const place = (t) => {
    if (size <= 1) return t;
    return t < corner ? t / corner / size : 1 / size + (1 - 1 / size) * (t - corner) / (1 - corner);
  };
  const far = (1 + size ** (2 / profile)) ** (profile / 2), bend = superCircle(outline, 0.125);
  const rim = max(1, hypot(bend.c, bend.d)), scale = 1.35 / hypot(size, far * (sheets === 1 ? rim : 1), 0);
  const sides = sheets === 1 ? [0] : [1, -1];
  for (const side of sides) {
    mesh.patch(160, sheets === 1 ? 2 * cells : cells, (s, r) => {
      const t = sheets === 1 ? 2 * r - 1 : r;
      const { p, n } = hyperPoint(profile, outline, sheets, size, s, Math.sign(t) * place(abs(t)), side || 1);
      return {
        p: lean(p, 0.45).map((c) => c * scale), ...across(lean(n, 0.45)),
        grid: [s * 32, r * (sheets === 1 ? 16 : 8)],
        tone: sheets === 1 ? 0.2 + 0.4 * abs(t) : 0.2 + 0.3 * t + (side < 0 ? 0.3 : 0),
      };
    });
  }
}

// The surface f = 0 inside a cube of half-width `reach`, for an f that is unchanged by
// flipping any axis: one eighth is cut into tetrahedra and the rest mirrored, so the
// eighths meet exactly.
function mirroredSurface(mesh, f, gradient, reach, cells, vertex) {
  const N = cells + 1, step = reach / cells;
  const id = (i, j, k) => i + N * (j + N * k);
  const where = (n) => [n % N, Math.floor(n / N) % N, Math.floor(n / N / N)].map((c) => c * step);
  const value = new Float64Array(N ** 3).map((_, n) => f(where(n)));
  const points = [], triangles = [], known = new Map();
  const cut = (a, b) => {
    const key = min(a, b) * N ** 3 + max(a, b);
    if (!known.has(key)) {
      const p = where(a), q = where(b);
      let lo = 0, hi = 1, t = 0;
      for (let i = 0; i < 24; i++) {
        t = (lo + hi) / 2;
        if ((f(p.map((c, k) => c + (q[k] - c) * t)) < 0) === (value[a] < 0)) lo = t; else hi = t;
      }
      known.set(key, points.length);
      points.push(p.map((c, k) => c + (q[k] - c) * t));
    }
    return known.get(key);
  };
  // Six tetrahedra round the diagonal of each cell; neighbours share their faces.
  const PATHS = [[1, 3], [1, 5], [2, 3], [2, 6], [4, 5], [4, 6]];
  for (let k = 0; k < cells; k++) for (let j = 0; j < cells; j++) for (let i = 0; i < cells; i++) {
    const at = (c) => id(i + (c & 1), j + (c >> 1 & 1), k + (c >> 2));
    for (const [a, b] of PATHS) {
      const all = [at(0), at(a), at(b), at(7)];
      const inside = all.filter((n) => value[n] < 0), outside = all.filter((n) => value[n] >= 0);
      if (!inside.length || !outside.length) continue;
      if (inside.length === 2) {
        const [p, q, r, s] = [cut(inside[0], outside[0]), cut(inside[0], outside[1]), cut(inside[1], outside[1]), cut(inside[1], outside[0])];
        triangles.push(p, q, r, p, r, s);
      } else {
        const [one, three] = inside.length === 1 ? [inside[0], outside] : [outside[0], inside];
        triangles.push(...three.map((n) => cut(one, n)));
      }
    }
  }
  for (let flip = 0; flip < 8; flip++) {
    const first = mesh.v.length / VERTEX_FLOATS, mirror = (v) => v.map((c, k) => (flip >> k & 1 ? -c : c));
    for (const p of points) mesh.vertex(vertex(mirror(p), unit(mirror(gradient(p)))));
    for (const t of triangles) mesh.i.push(first + t);
  }
}

const BUILDERS = {
  hyperboloidone: (mesh, { profile, outline, height }) => hyperboloid(mesh, 1, profile, outline, height),
  hyperboloidtwo: (mesh, { profile, outline, width }) => hyperboloid(mesh, 2, profile, outline, width),
  harmonic(mesh, { degree: l, order, body }) {
    const m = min(order, l);
    const direction = (a, b) => [sin(b) * cos(a), cos(b), sin(b) * sin(a)];
    // Rows gather on the circles where the wave is zero, or the lobes would be ragged
    // where they part. Columns do so by being a multiple of 4m.
    const columns = m ? 4 * m * Math.round(40 / m) : 160, rows = 128;
    const wave = (b) => harmonic(l, m, direction(0, b));
    const colatitude = Array.from({ length: rows + 1 }, (_, j) => j / rows * PI);
    let peak = 0;
    for (let j = 0; j < 2000; j++) peak = max(peak, abs(wave(j / 2000 * PI)));
    for (let j = 1; j < rows - 1; j++) {
      let lo = j / rows * PI, hi = (j + 1) / rows * PI;
      if (wave(lo) * wave(hi) >= 0) continue;
      for (let i = 0; i < 40; i++) { const c = (lo + hi) / 2; if (wave(lo) * wave(c) > 0) lo = c; else hi = c; }
      colatitude[lo * rows / PI - j < 0.5 ? j : j + 1] = lo;
    }
    const height = (d) => body + (1 - body) * harmonic(l, m, d) / peak;
    mesh.patch(columns, rows, (s, r) => {
      const d = direction(s * TAU, colatitude[Math.round(r * rows)]), size = height(d);
      // A height over the sphere has normal height * d - its slope.
      const { tu, tv } = across(d), h = 1e-5;
      const slope = [tu, tv].map((t) => (height(unit(d.map((c, k) => c + h * t[k]))) - height(unit(d.map((c, k) => c - h * t[k])))) / (2 * h));
      const n = unit(d.map((c, k) => size * c - slope[0] * tu[k] - slope[1] * tv[k]));
      return {
        p: lean(d, 0.5).map((c) => 1.25 * abs(size) * c), ...across(lean(n, 0.5)),
        grid: [s * 32, r * 16], tone: 0.4 + 0.3 * (size - body) / (1 - body),
      };
    });
  },
  tanglecube(mesh, { openness: c }) {
    const gradient = (p) => p.map((x) => 4 * x ** 3 - 10 * x);
    // The furthest any point reaches along an axis, where the other two are deepest.
    const reach = sqrt(2.5 + sqrt(max(0, 18.75 - c))) * 1.01, scale = tangleScale(c);
    mirroredSurface(mesh, (p) => tangle(c, p), gradient, reach, 19, (p, n) => ({
      p: lean(p, 0.45).map((x) => x * scale), ...across(lean(n, 0.45)),
      grid: p.map((x) => x * 2.2), tone: 0.1 + 0.27 * hypot(...p) / 1.6,
    }));
  },
  superquadric: superSolid,
  supertoroid: superSolid,
  supershape(mesh, values) {
    const { points, layers } = values;
    // Creases fall on whole fractions of a turn; put grid lines on them.
    const columns = points ? 2 * points * Math.round(80 / points) : 160;
    const rows = layers ? 2 * layers * Math.round(40 / layers) : 80;
    const f = (a, b) => supershapePoint(values, a, b);
    let reach = 0, deepest = Infinity;
    mesh.patch(columns, rows, (s, r) => {
      const a = s * TAU, b = (r - 0.5) * PI, p = f(a, b), size = hypot(...p);
      const [tu, tv] = numericTangents(f, a, min(PI / 2 - 2e-4, max(2e-4 - PI / 2, b)));
      reach = max(reach, size);
      deepest = min(deepest, size);
      return { p: lean(p, 0.8), tu: lean(tu, 0.8), tv: lean(tv, 0.8), grid: [s * 32, r * 16], tone: size };
    });
    // Fitted to the frame, and coloured from the deepest valley to the highest tip.
    for (let i = 0; i < mesh.v.length; i += VERTEX_FLOATS) {
      for (let k = 0; k < 3; k++) mesh.v[i + k] *= 1.25 / reach;
      mesh.v[i + 14] = 0.15 + 0.6 * (mesh.v[i + 14] - deepest) / max(reach - deepest, 0.2 * reach);
    }
  },
  kleinbottle(mesh) {
    mesh.patch(320, 112, (s, r) => {
      // Rows gather at the ends, where the radius changes as the square root of t.
      const t = s * s * (3 - 2 * s) * TAU, a = r * TAU;
      // The formula stops at the ends, so its tangents are taken just inside.
      const [tu, tv] = numericTangents(kleinPoint, min(TAU - 2e-5, max(2e-5, t)), a);
      return { p: kleinPoint(t, a), tu, tv, grid: [s * 36, r * 12], tone: 0.5 - 0.34 * cos(t) };
    });
  },
  boy(mesh) {
    mesh.patch(384, 128, (s, r) => {
      const a = s * TAU, x = r * cos(a), y = r * sin(a);
      const [tu, tv] = numericTangents(boyPoint, x, y);
      // The rim is glued to itself half a turn round, where cos(6a) repeats.
      return { p: boyPoint(x, y), tu, tv, grid: [s * 36, r * 8], tone: 0.2 + 0.5 * r * r + 0.12 * r * r * cos(6 * a) };
    });
  },
  enneper(mesh, { order, reach }) {
    // Taking the root keeps the wings in proportion whatever the order.
    const edge = reach ** (1 / order), f = (x, y) => enneperPoint(order, x, y);
    // An eighth of a turn or less round, so that it opens on its wings.
    const turn = PI / 2 / (order + 1), round = (p) => lean([p[0] * cos(turn) - p[2] * sin(turn), p[1], p[0] * sin(turn) + p[2] * cos(turn)], 0.6);
    mesh.patch((order + 1) * Math.round(256 / (order + 1)), 80, (s, r) => {
      const a = s * TAU, x = edge * r * cos(a), y = edge * r * sin(a), [tu, tv] = numericTangents(f, x, y);
      return { p: round(f(x, y)), tu: round(tu), tv: round(tv), grid: [s * 8 * (order + 1), r * 8], tone: 0.08 + 0.5 * r + 0.1 * r * cos((order + 1) * a) };
    });
    fit(mesh, 1.4);
  },
  roman(mesh, { blend }) {
    // Tip upwards.
    const f = (x, y) => { const p = romanPoint(blend, x, y); return [p[0], -p[1], p[2]]; };
    mesh.patch(240, 112, (s, r) => {
      // Half a step round, to miss the points where the surface is pinched.
      const a = (s + 0.5 / 240) * TAU, x = PI / 2 * r * cos(a), y = PI / 2 * r * sin(a), [tu, tv] = numericTangents(f, x, y);
      const n = cross(tu, tv);
      return { p: lean(f(x, y), 0.45), ...across(lean(hypot(...n) > 1e-6 ? unit(n) : [0, 1, 0], 0.45)), grid: [s * 24, r * 8], tone: 0.12 + 0.5 * r * r + 0.12 * r * r * cos(6 * a) };
    });
    fit(mesh, 1.5);
  },
  dini(mesh, { twist, turns }) {
    // 100 rows of the 115 lie below the rim, so that one lands on it.
    mesh.patch(Math.round(72 * turns), 115, (s, r) => {
      const a = (s - 0.5) * TAU * turns, { p, n } = diniPoint(twist, a, 3.45 * r - 3);
      return { p: lean(p, 0.35), ...across(lean(n, 0.35)), grid: [s * 14 * turns, r * 20], tone: 0.1 + 0.5 * s + 0.12 * r };
    });
    fit(mesh, 1.55);
  },
  helicoid(mesh) {
    mesh.patch(192, 96, (s, r) => {
      // The shader finds a and v again from the grid, to follow the climb.
      const a = (s - 0.5) * TAU, v = (r - 0.5) * 3, up = exp(v) / 2, down = exp(-v) / 2;
      return {
        p: bendVertex(a, v), tu: [-up * sin(a), up * cos(a), -down * sin(a), down * cos(a)],
        tv: [up * cos(a), up * sin(a), -down * cos(a), -down * sin(a)], grid: [s * 24, r * 12], tone: 0.1 + 0.5 * r,
      };
    });
  },
  costa(mesh) {
    // Points crowd towards the lattice points, where the surface runs off to
    // infinity, and never land on them.
    const N = 224, warp = (s) => { const t = s + 0.5 / N; return t - 0.86 * sin(2 * TAU * t) / (2 * TAU); };
    mesh.patch(N, N, (s, r) => {
      const u = warp(s), v = warp(r), p = costaPoint(u, v);
      const [tu, tv] = numericTangents(costaPoint, u, v, 1e-6);
      return { p: lean(p, 0.5).map((c) => c / COSTA_REACH), tu: lean(tu, 0.5), tv: lean(tv, 0.5), grid: [s * 24, r * 24], tone: 0.42 + 0.16 * Math.tanh(p[1]) };
    });
    // Triangles round those points would close the ends off with a false disc.
    const far = (i) => hypot(mesh.v[i * VERTEX_FLOATS], mesh.v[i * VERTEX_FLOATS + 1], mesh.v[i * VERTEX_FLOATS + 2]) > 6;
    const kept = [];
    for (let k = 0; k < mesh.i.length; k += 3) {
      if (!far(mesh.i[k]) && !far(mesh.i[k + 1]) && !far(mesh.i[k + 2])) kept.push(mesh.i[k], mesh.i[k + 1], mesh.i[k + 2]);
    }
    mesh.i = kept;
  },
  calabiyau(mesh, { degree }) {
    const n = degree, cells = n <= 4 ? 56 : n <= 6 ? 40 : 30;
    for (let k1 = 0; k1 < n; k1++) {
      for (let k2 = 0; k2 < n; k2++) {
        mesh.patch(cells, cells, (s, r) => {
          // Steps shorten towards the corners, where the surface turns fastest.
          const x = (2 * s - 1) * abs(2 * s - 1), y = (PI / 2) * (r * r * (3 - 2 * r));
          return { ...calabiPoint(n, k1, k2, x, y), grid: [s * 6, r * 6], tone: ((k1 + k2) % n) / n * 0.62 + 0.05 };
        });
      }
    }
  },
};

// How far from its centre Costa's surface is cut off, in the formula's own units,
// when its reach slider reads 1.
export const COSTA_REACH = 3.2;

// name: a mesh shape. values: its parameters. Only some change the mesh itself.
export function buildMesh(name, values = {}) {
  const mesh = new Mesh();
  BUILDERS[name](mesh, values);
  const vertices = new Float32Array(mesh.v);
  // These change shape in the shader, so nothing baked here would stay true.
  if (name !== 'calabiyau' && name !== 'helicoid') bakeOcclusion(vertices, mesh.i, name === 'costa' ? 2.4 : 1.6);
  return { vertices, indices: new Uint32Array(mesh.i) };
}

// The parameters each mesh is built from. The rest act in the shader.
const BUILT_FROM = {
  calabiyau: ['degree'],
  superquadric: ['profile', 'outline'],
  supertoroid: ['profile', 'outline', 'hole'],
  harmonic: ['degree', 'order', 'body'],
  hyperboloidone: ['profile', 'outline', 'height'],
  hyperboloidtwo: ['profile', 'outline', 'width'],
  tanglecube: ['openness'],
  supershape: ['points', 'layers', 'spread', 'bulge'],
  enneper: ['order', 'reach'],
  roman: ['blend'],
  dini: ['twist', 'turns'],
};

// Changes exactly when buildMesh() would return something else.
export function meshKey(name, values = {}) {
  return [name, ...(BUILT_FROM[name] ?? []).map((key) => values[key])].join(':');
}
