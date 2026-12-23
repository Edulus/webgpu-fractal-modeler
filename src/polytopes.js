// polytopes.js — the six regular 4D polytopes, derived from their symmetry groups.
//
// A regular polytope {p,q,r} is fixed by four mirrors in 4D: consecutive mirrors
// meet at pi/p, pi/q, pi/r and all others are perpendicular. Reflecting any point
// until it is on the positive side of all four folds the whole polytope into one
// small chamber, which contains a single vertex and half of a single edge. The
// shader measures distance to that half edge alone, so the 1200 edges of the
// 120-cell cost barely more than the 10 of the simplex.
//
// Everything here is computed from {p,q,r}; nothing is a typed-in coordinate.
// Pure (no WebGPU), so tools/polytopes.test.js checks it in Node.

export const POLYTOPES = {
  // scale: world size of the 3-sphere's equator. tube: strut radius, as an angle
  // on the 3-sphere.
  cell5:   { schlafli: [3, 3, 3], vertices: 5,   edges: 10,   scale: 0.78, tube: 0.075 },
  cell8:   { schlafli: [4, 3, 3], vertices: 16,  edges: 32,   scale: 0.68, tube: 0.060 },
  cell16:  { schlafli: [3, 3, 4], vertices: 8,   edges: 24,   scale: 0.52, tube: 0.060 },
  cell24:  { schlafli: [3, 4, 3], vertices: 24,  edges: 96,   scale: 0.44, tube: 0.042 },
  cell120: { schlafli: [5, 3, 3], vertices: 600, edges: 1200, scale: 0.50, tube: 0.018 },
  cell600: { schlafli: [3, 3, 5], vertices: 120, edges: 720,  scale: 0.50, tube: 0.022 },
};

export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
const sub = (a, b, k) => a.map((v, i) => v - k * b[i]);
const unit = (a) => { const l = Math.sqrt(dot(a, a)); return a.map((v) => v / l); };

// Unit mirror normals, lower-triangular, so the first three lie in w = 0: that
// puts the centre of a cell on the w axis, where the projection looks from.
export function mirrors([p, q, r]) {
  const link = [p, q, r];
  const n = [];
  for (let i = 0; i < 4; i++) {
    const row = [0, 0, 0, 0];
    for (let j = 0; j < i; j++) {
      const target = j === i - 1 ? -Math.cos(Math.PI / link[j]) : 0;
      let sum = target;
      for (let k = 0; k < j; k++) sum -= row[k] * n[j][k];
      row[j] = sum / n[j][j];
    }
    row[i] = Math.sqrt(1 - row.reduce((s, v) => s + v * v, 0));
    n.push(row);
  }
  return n;
}

// The chamber's vertex (perpendicular to every mirror but the first) and the unit
// direction along its edge; `half` is half the edge's angle.
export function chamber(schlafli) {
  const n = mirrors(schlafli);
  // Solve v.n1 = 1, v.n2 = v.n3 = v.n4 = 0 by forward substitution.
  const v = [0, 0, 0, 0];
  for (let i = 0; i < 4; i++) {
    let sum = i === 0 ? 1 : 0;
    for (let k = 0; k < i; k++) sum -= n[i][k] * v[k];
    v[i] = sum / n[i][i];
  }
  const vertex = unit(v);
  const middle = unit(sub(vertex, n[0], dot(vertex, n[0])));
  const along = unit(sub(middle, vertex, dot(middle, vertex)));
  return { n, vertex, middle, along, half: Math.acos(dot(vertex, middle)) };
}

// Fold a point into the chamber; returns it and the number of sweeps that moved it.
export function fold(z, n, limit = 64) {
  let sweeps = 0;
  for (; sweeps < limit; sweeps++) {
    let moved = false;
    for (const m of n) {
      const d = dot(z, m);
      if (d < -1e-12) { z = sub(z, m, 2 * d); moved = true; }
    }
    if (!moved) break;
  }
  return { z, sweeps };
}

// Sweeps the shader may run: the worst case for each group, pinned by the test.
export const FOLD_SWEEPS = { cell5: 4, cell8: 4, cell16: 4, cell24: 6, cell120: 15, cell600: 15 };

const f = (x) => { const s = x.toPrecision(9); return /[.e]/.test(s) ? s : `${s}.0`; };
const vec = (a) => `vec4<f32>(${a.map((x) => f(Math.abs(x) < 1e-15 ? 0 : x)).join(', ')})`;

// WGSL constants, one Polytope per entry.
export const POLYTOPES_WGSL = Object.entries(POLYTOPES).map(([name, p]) => {
  const c = chamber(p.schlafli);
  return `const ${name.toUpperCase()} = Polytope(
  mat4x4<f32>(${c.n.map(vec).join(',\n              ')}),
  ${vec(c.vertex)},
  ${vec(c.middle)},
  ${vec(c.along)},
  ${f(Math.tan(c.half))}, ${f(p.scale)}, ${f(p.tube)}, ${FOLD_SWEEPS[name]});`;
}).join('\n');
