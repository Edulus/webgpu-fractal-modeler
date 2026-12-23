// fractal.wgsl.js — the distance-estimator library.
//
// Every surface estimator, and nothing else: which one a shader uses is decided
// by raymarchWGSL() in material.wgsl.js, from the shape's registry entry.
//
// WGSL is inlined in template strings rather than fetched, so the demo runs from
// any static host with no build step and no CORS problems.

// Engel's plesiohedron carries 728 generated constants, and the catalogue shapes
// are a family of their own, so both live in their own modules.
import { ENGEL_WGSL } from './engel.wgsl.js';
import { CATALOG_WGSL } from './catalog.wgsl.js';
import { FOURD_WGSL } from './fourd.wgsl.js';
import { KNOTS_SHADER_WGSL } from './knots.wgsl.js';

export const FRACTAL_WGSL = /* wgsl */ `
// ---- Constants ------------------------------------------------------------
const PI : f32 = 3.14159265359;
// Compile-time CEILINGS. The governor picks the live values below them through
// the uniform block, so raising these costs nothing at a low rung -- the loop simply
// breaks earlier -- while leaving headroom for a device that can use it.
const MAX_STEPS : i32 = 320;
const MAX_DIST  : f32 = 30.0;
const BASE_EPS  : f32 = 0.00035;
const DE_ITERS  : i32 = 20;   // fractal iteration ceiling; u.iterations selects
// Menger recursion ceiling. Its live depth is a SHAPE parameter rather than a
// quality one -- deMenger never read u.iterations, so nothing is taken from the
// governor by exposing it.
const MENGER_MAX : i32 = 8;

// The active shape's own constants, by slot. Each estimator documents which
// slots it reads; shape-params.js owns their names, ranges and defaults.
fn shapeParam(i : u32) -> f32 {
  return u.shapeParams[i / 4u][i % 4u];
}

// Orbit trap accumulator carried out of the DE.
struct DEResult {
  dist : f32,
  trap : f32,   // min orbit distance -> palette input
};

// ---- Distance estimators --------------------------------------------------

// Mandelbulb: iterated power-p, analytic DE 0.5*log(r)*r/dr.
fn deMandelbulb(pos : vec3<f32>) -> DEResult {
  var z = pos;
  var dr = 1.0;
  var r = 0.0;
  var trap = 1e10;
  // Slot 0 power, slot 1 bailout. deIters stays the governor's: mathematical
  // parameters and the rendering budget are deliberately separate controls.
  let power = shapeParam(0u);
  let bailout = shapeParam(1u);
  let deIters = i32(u.iterations);
  // Slots 2 and 3 generalize the map: the polar and azimuthal angles get their
  // own multipliers instead of both taking the radial power. Ratio 1 is the
  // classic bulb exactly. The gate is enforced here as well as in the registry
  // because the estimator must never be handed an unsafe pair however the
  // uniform came to hold it -- below power 8 the shipped dr rule under-counts
  // the stretching these ratios introduce and rays march through the surface.
  let generalized = power >= 8.0;
  let pRatio = select(1.0, shapeParam(2u), generalized);
  let qRatio = select(1.0, shapeParam(3u), generalized);
  for (var i = 0; i < DE_ITERS; i = i + 1) {
    if (i >= deIters) { break; }
    r = length(z);
    if (r > bailout) { break; }
    // Orbit trap against origin (and a plane) for iridescent banding.
    trap = min(trap, r);
    // Guard the domain: clamp r away from 0 before log/pow.
    let rr = max(r, 1e-6);
    // running derivative
    dr = pow(rr, power - 1.0) * power * dr + 1.0;
    // to spherical
    var theta = acos(clamp(z.z / rr, -1.0, 1.0));
    var phi = atan2(z.y, z.x);
    let zr = pow(rr, power);
    theta = theta * power * pRatio;
    phi = phi * power * qRatio;
    z = zr * vec3<f32>(
      sin(theta) * cos(phi),
      sin(theta) * sin(phi),
      cos(theta)
    ) + pos;
  }
  let rr = max(r, 1e-6);
  var res : DEResult;
  res.dist = 0.5 * log(rr) * rr / max(dr, 1e-6);
  res.trap = trap;
  return res;
}

// Mandelbox: box fold + sphere fold.
fn deMandelbox(pos : vec3<f32>) -> DEResult {
  // Slots 0..2: fold scale, inner radius, outer radius.
  let scale = shapeParam(0u);
  let fixedR = shapeParam(2u);
  // The inner radius is held strictly below the outer one HERE as well as in
  // the registry. Overshoot was measured at the exact point the two cross, and
  // the estimator must never evaluate an inverted pair however the uniform came
  // to hold one -- a clamp in JS alone would leave the shader trusting input.
  let minR = min(shapeParam(1u), fixedR - 0.01);
  let minR2 = minR * minR;
  let fixedR2 = fixedR * fixedR;
  var z = pos;
  var dr = 1.0;
  var trap = 1e10;
  let deIters = i32(u.iterations);
  for (var i = 0; i < DE_ITERS; i = i + 1) {
    if (i >= deIters) { break; }
    // box fold
    z = clamp(z, vec3<f32>(-1.0), vec3<f32>(1.0)) * 2.0 - z;
    // sphere fold
    let r2 = dot(z, z);
    if (r2 < minR2) {
      let t = fixedR2 / max(minR2, 1e-6);
      z = z * t;
      dr = dr * t;
    } else if (r2 < fixedR2) {
      let t = fixedR2 / max(r2, 1e-6);
      z = z * t;
      dr = dr * t;
    }
    z = z * scale + pos;
    dr = dr * abs(scale) + 1.0;
    trap = min(trap, length(z));
  }
  var res : DEResult;
  res.dist = length(z) / abs(dr);
  res.trap = trap;
  return res;
}

// Signed-distance box (outer bound for the Menger sponge).
fn sdBox(p : vec3<f32>, b : vec3<f32>) -> f32 {
  let di = abs(p) - b;
  return min(max(di.x, max(di.y, di.z)), 0.0) + length(max(di, vec3<f32>(0.0)));
}

// Menger sponge — canonical folding-space IFS. The sponge occupies roughly
// [-1,1]^3; each of the 5 iterations carves cross-shaped holes at 1/3 scale,
// so the recursive detail actually shows instead of a near-solid box.
fn deMenger(pos : vec3<f32>) -> DEResult {
  var p = pos;
  var d = sdBox(p, vec3<f32>(1.0));
  var s = 1.0;
  var colorTrap = 0.0;
  // Slot 0: mathematical recursion depth. The ceiling is a compile-time
  // constant and the live value breaks out early, the same shape the governor's
  // iteration budget uses -- but this one is the user's, not the governor's.
  let depth = i32(shapeParam(0u));
  for (var m = 0; m < MENGER_MAX; m = m + 1) {
    if (m >= depth) { break; }
    // Euclidean fold: a = mod(p*s, 2) - 1, landing in [-1,1].
    let ps = p * s;
    let a = ps - 2.0 * floor(ps * 0.5) - 1.0;
    s = s * 3.0;
    let r = abs(1.0 - 3.0 * abs(a));
    let da = max(r.x, r.y);
    let db = max(r.y, r.z);
    let dc = max(r.z, r.x);
    let c = (min(da, min(db, dc)) - 1.0) / s;
    if (c > d) {
      d = c;
      // Trap at the recursion level that defines this surface point, mixed
      // with the folded position -> varied iridescent banding (not flat grey).
      colorTrap = f32(m) * 0.16 + length(a) * 0.33;
    }
  }
  var res : DEResult;
  res.dist = d;
  res.trap = colorTrap;
  return res;
}

// Quaternion-ish Julia (stretch fractal) using cubic quaternion iteration.
fn qmul(a : vec4<f32>, b : vec4<f32>) -> vec4<f32> {
  return vec4<f32>(
    a.x * b.x - a.y * b.y - a.z * b.z - a.w * b.w,
    a.x * b.y + a.y * b.x + a.z * b.w - a.w * b.z,
    a.x * b.z - a.y * b.w + a.z * b.x + a.w * b.y,
    a.x * b.w + a.y * b.z - a.z * b.y + a.w * b.x
  );
}

fn deJulia(pos : vec3<f32>) -> DEResult {
  // Slots 0..3: the quaternion constant itself. This used to orbit on a timer;
  // a value cannot be both animated and controlled, so the sliders own it and
  // their defaults are the pose that timer held at t = 0.
  let c = vec4<f32>(
    shapeParam(0u), shapeParam(1u), shapeParam(2u), shapeParam(3u)
  );
  var z = vec4<f32>(pos, 0.0);
  var dz = vec4<f32>(1.0, 0.0, 0.0, 0.0);
  var trap = 1e10;
  var r2 = 0.0;
  for (var i = 0; i < 10; i = i + 1) {
    r2 = dot(z, z);
    if (r2 > 6.0) { break; }
    trap = min(trap, dot(z.xyz, z.xyz));
    // dz = 2*z*dz
    dz = 2.0 * qmul(z, dz);
    z = qmul(z, z) + c;
  }
  let r = sqrt(max(r2, 1e-8));
  let dr = length(dz);
  var res : DEResult;
  res.dist = 0.5 * r * log(max(r, 1.0001)) / max(dr, 1e-6);
  res.trap = trap;
  return res;
}

// Apollonian gasket — fractal sphere packing via repeated fold + sphere
// inversion. Produces nested spheres of shrinking radius (the "packing
// spheres" look). Classic IQ/Knighty formulation.
fn deApollonian(pos : vec3<f32>) -> DEResult {
  // Packing tightness 's' breathes slowly for a living, re-packing feel.
  let anim = select(sin(u.time * 0.08), 0.0, u.reducedMotion > 0.5);
  let s = 1.25 + 0.11 * anim;

  var p = pos;
  var scale = 1.0;
  var trap = 1e10;
  const AP_ITERS : i32 = 8;
  for (var i = 0; i < AP_ITERS; i = i + 1) {
    // Fold into the [-1,1] cell.
    p = -1.0 + 2.0 * fract(0.5 * p + 0.5);
    let r2 = max(dot(p, p), 1e-6);   // guard the inversion divide
    trap = min(trap, r2);
    let k = s / r2;                  // sphere inversion
    p = p * k;
    scale = scale * k;
  }
  // Approximate distance estimate for the inverted packing.
  let packing = 0.25 * abs(p.y) / scale;

  // The fold is periodic, so the packing tiles all of space — intersect it with
  // a bounding sphere so it reads as a finite ball of packed spheres (like the
  // reference) that you can orbit and pull back from, instead of being forever
  // "inside" an infinite lattice.
  const BOUND : f32 = 1.3;
  let shell = length(pos) - BOUND;

  var res : DEResult;
  res.dist = max(packing, shell);
  res.trap = sqrt(trap);
  return res;
}

// Sphere packing — same fold + inversion machinery as the Apollonian above,
// but the base primitive is a SPHERE rather than a plane. The plane primitive
// (abs(p.y)) is what gives the Apollonian its big smooth sheet-like lobes;
// swapping in a sphere resolves the structure into nested tangent spheres of
// many sizes — the classic "packing spheres" look.
fn deSpherePack(pos : vec3<f32>) -> DEResult {
  let anim = select(sin(u.time * 0.06), 0.0, u.reducedMotion > 0.5);
  let s = 1.28 + 0.05 * anim;

  var p = pos;
  var scale = 1.0;
  var trap = 1e10;
  const SP_ITERS : i32 = 9;
  for (var i = 0; i < SP_ITERS; i = i + 1) {
    p = -1.0 + 2.0 * fract(0.5 * p + 0.5);
    let r2 = max(dot(p, p), 1e-6);   // guard the inversion divide
    trap = min(trap, r2);
    let k = s / r2;
    p = p * k;
    scale = scale * k;
  }

  // Sphere primitive in the folded space.
  let spheres = (length(p) - 1.1) / scale;
  // Bound it so it reads as a finite cluster you can orbit and zoom out from.
  let shell = length(pos) - 1.15;

  var res : DEResult;
  res.dist = max(spheres, shell);
  res.trap = sqrt(trap);
  return res;
}

// Encrusted sphere — a smooth host sphere with a crust of packed spheres
// growing over part of its surface, with a ragged fractal patch boundary.
// Unlike the other two packings (which fill a volume), here the packing is
// confined to a thin shell hugging the surface, so the smooth body shows
// through where the crust hasn't grown.
fn deEncrusted(pos : vec3<f32>) -> DEResult {
  const R : f32 = 0.95;              // host sphere radius
  let r = length(pos);
  let base = r - R;                  // smooth body

  // Packing field (fold + inversion, sphere primitive).
  var p = pos;
  var scale = 1.0;
  var trap = 1e10;
  const EN_ITERS : i32 = 8;
  let anim = select(sin(u.time * 0.05), 0.0, u.reducedMotion > 0.5);
  let s = 1.24 + 0.04 * anim;
  for (var i = 0; i < EN_ITERS; i = i + 1) {
    p = -1.0 + 2.0 * fract(0.5 * p + 0.5);
    let r2 = max(dot(p, p), 1e-6);   // guard the inversion divide
    trap = min(trap, r2);
    let k = s / r2;
    p = p * k;
    scale = scale * k;
  }
  let packing = (length(p) - 1.0) / scale;

  // Confine the packing to a shell sitting on the host surface.
  let shell = max(r - (R + 0.38), (R - 0.03) - r);
  var crust = max(packing, shell);

  // Grow the crust over a cap, with the boundary perturbed by the orbit trap
  // so it breaks up into an organic, coral-like edge instead of a clean circle.
  // The 0.7 bias leaves most of the host sphere bare, as in the reference.
  // NB: 'patch' is a reserved word in WGSL — don't name a variable that.
  let n = pos / max(r, 1e-6);
  let capMask = dot(n, normalize(vec3<f32>(0.35, 1.0, 0.28))) - 0.7
              + (sqrt(trap) - 0.55) * 0.55;
  crust = max(crust, -capMask * 0.3);

  var res : DEResult;
  res.dist = min(base, crust);
  res.trap = sqrt(trap);
  return res;
}

// Hash a cell index to a pseudo-random 0..1 value (varies sphere size + color).
fn hash13(p : vec3<f32>) -> f32 {
  var q = fract(p * 0.3183099 + vec3<f32>(0.1, 0.2, 0.3));
  q = q + vec3<f32>(dot(q, q.yzx + 19.19));
  return fract((q.x + q.y) * q.z);
}

// Surface sphere packing — a solid body studded with DISCRETE spheres of many
// sizes across its whole surface.
//
// The inversion-based packings above resolve into smooth sheets and lobes at
// this scale. This takes the other route: repeat space into cells at three
// scales, put one sphere per cell sized by a hash of the cell index, and clip
// them to a thin shell around the body. The result is hundreds of separate
// spheres of mixed sizes covering the surface — the look of a physical packing
// rather than an analytic fractal. Each sphere takes its own palette color
// from its hash.
fn deSurfacePack(pos : vec3<f32>) -> DEResult {
  const R : f32 = 1.0;
  const SHELL : f32 = 0.09;
  const SP_LEVELS : i32 = 3;

  let r = length(pos);
  // Gentle size pulse so the packing breathes without spheres popping.
  let pulse = select(1.0 + 0.05 * sin(u.time * 0.12), 1.0, u.reducedMotion > 0.5);

  var d = r - R * 0.985;      // solid core just under the shell
  var trapV = 0.5;
  var cellSize = 0.22;

  for (var lvl = 0; lvl < SP_LEVELS; lvl = lvl + 1) {
    let cellId = round(pos / cellSize);
    let q = pos - cellSize * cellId;
    let h = hash13(cellId + vec3<f32>(f32(lvl) * 7.13));
    // Radius must stay under half the cell spacing. Domain repetition only
    // evaluates the sphere in the NEAREST cell, so anything larger gets sliced
    // flat at the cell walls and renders as axis-aligned cube faces. Measured:
    // radii up to 1.10 cell put 3.6% of surface normals exactly on an axis
    // (a smooth sphere baselines at 1.3%); capping at 0.49 returns it to 1.5%.
    // Intersection curves still come from the three levels cutting each other.
    let rad = cellSize * (0.18 + 0.31 * h * h * h) * pulse;
    let shellD = max(r - (R + SHELL), (R - SHELL * 0.9) - r);
    let cand = max(length(q) - rad, shellD);
    if (cand < d) {
      d = cand;
      trapV = h;              // each sphere gets its own color
    }
    cellSize = cellSize * 0.55;
  }

  var res : DEResult;
  res.dist = d;
  res.trap = trapV;
  return res;
}

// Intersection seams for the studded packing.
//
// A plain union hides where spheres cut through each other, so the surface
// reads as flat beads. Here we find the two nearest sphere *surfaces* in the
// local neighbourhood: where both pass through the same point, that point lies
// on an intersection curve between two spheres. Feeding that into emission
// lights up the seams as glowing circles and filigree.
//
// Only called once per pixel at the shading point — never inside the march
// loop — so the 8-neighbour lookup per level stays cheap.
fn surfacePackSeam(pos : vec3<f32>) -> vec2<f32> {
  var d1 = 1e10;
  var d2 = 1e10;
  var hSeam = 0.0;
  var cellSize = 0.22;
  // Must match deSurfacePack's radii exactly or the seams drift off the joins.
  let pulse = select(1.0 + 0.05 * sin(u.time * 0.12), 1.0, u.reducedMotion > 0.5);

  for (var lvl = 0; lvl < 3; lvl = lvl + 1) {
    let base = round(pos / cellSize);
    let sgn = sign(pos - cellSize * base);
    for (var i = 0; i < 8; i = i + 1) {
      let o = vec3<f32>(f32(i & 1), f32((i >> 1u) & 1), f32((i >> 2u) & 1)) * sgn;
      let cellId = base + o;
      let q = pos - cellSize * cellId;
      let h = hash13(cellId + vec3<f32>(f32(lvl) * 7.13));
      let rad = cellSize * (0.18 + 0.31 * h * h * h) * pulse;
      let dd = abs(length(q) - rad);   // distance to that sphere's SURFACE
      if (dd < d1) {
        d2 = d1;
        d1 = dd;
        hSeam = h;
      } else if (dd < d2) {
        d2 = dd;
      }
    }
    cellSize = cellSize * 0.55;
  }

  // Two surfaces meeting here => intersection curve. The falloff is very
  // sensitive and has to be retuned whenever the radii change: measured on real
  // surface samples, 2.6e3 lit 93% of the surface (a white-out). With the
  // current capped radii, 6e4 lights ~3% brightly and ~10% faintly — fine
  // filigree rather than a wash.
  let seam = 1.0 / (1.0 + 60000.0 * d2 * d2);
  return vec2<f32>(seam, hSeam);
}

// Canonical 3D Apollonian sphere packing (Descartes / Soddy-Gossett)
//
// Begin with one enclosing unit sphere (signed curvature -1) and four mutually
// tangent spheres inside it. Three inner spheres share the user-controlled
// curvature k; the fourth curvature k4 is NOT another free knob. It is the lower
// positive root of the 3D Descartes relation
//
//   (sum k_i)^2 = 3 sum(k_i^2)
//
// for (-1, k, k, k, k4). At the default
//
//   k = 1 + sqrt(6)/2 = 2.224744871...
//
// all four inner spheres are equal and their centres form a tetrahedron.
//
// The recursive packing is generated by the four DUAL Apollonian inversions.
// For each seed sphere i, its dual inversion sphere is orthogonal to the outer
// sphere and to the other three inner spheres. Inverting in it fixes those four
// spheres and swaps sphere i with the other Soddy-Gossett solution tangent to
// them. Repeating those involutions is exactly the gap-filling Apollonian group
// action, rather than a generic fold made to resemble a packing.
//
// Slot 0: common curvature k of seed spheres 1..3.
// Slot 1: finite group-word / recursion depth.
const APD_K_MIN : f32 = 2.22474487;
const APD_K_MAX : f32 = 3.2;
const APD_MAX_DEPTH : i32 = 24;

// Solve dot(x,a)=dot(x,b)=dot(x,c)=1. Cramer's rule in cross-product form.
// These three planes are the orthogonality conditions for one dual inversion
// sphere once the outer unit sphere has been eliminated.
fn apdSolveUnitPlanes(a : vec3<f32>, b : vec3<f32>, c : vec3<f32>) -> vec3<f32> {
  let bc = cross(b, c);
  let ca = cross(c, a);
  let ab = cross(a, b);
  let det = dot(a, bc);
  // The measured user interval never approaches a singular seed, but keep a
  // last-line denominator guard because shapeParams is a public uniform block.
  let safeDet = select(det, select(-1e-6, 1e-6, det >= 0.0), abs(det) < 1e-6);
  return (bc + ca + ab) / safeDet;
}

fn deDescartes(pos : vec3<f32>) -> DEResult {
  var res : DEResult;

  // The enclosing sphere fixes scale and framing. It is a boundary of the
  // construction, not a fifth solid ball to draw.
  let outer = length(pos) - 1.0;
  if (outer > 0.25) {
    res.dist = outer;
    res.trap = 0.25;
    return res;
  }

  // Three equal seed curvatures are user-owned. The fourth is derived from the
  // Soddy-Gossett quadratic; the lower root is the branch that meets the
  // symmetric tetrahedral seed at APD_K_MIN.
  let k = clamp(shapeParam(0u), APD_K_MIN, APD_K_MAX);
  let disc = max(9.0 * k * k - 18.0 * k - 3.0, 0.0);
  let k4 = 0.5 * (3.0 * k - 1.0 - sqrt(disc));
  let r = 1.0 / k;
  let r4 = 1.0 / max(k4, 1e-6);
  let h = 1.0 - r;
  let h4 = 1.0 - r4;

  // Build the four inner centres directly from the six tangency distances.
  // Each |c_i| = 1-r_i (internal tangency to the unit sphere), while
  // |c_i-c_j| = r_i+r_j (external tangency between inner spheres).
  let pair = 2.0 * r;
  let c1 = vec3<f32>(h, 0.0, 0.0);
  let x2 = (2.0 * h * h - pair * pair) / max(2.0 * h, 1e-6);
  let y2 = sqrt(max(h * h - x2 * x2, 1e-10));
  let c2 = vec3<f32>(x2, y2, 0.0);

  let pairDot = 0.5 * (2.0 * h * h - pair * pair);
  let x3 = pairDot / max(h, 1e-6);
  let y3 = (pairDot - x3 * x2) / max(y2, 1e-6);
  let z3 = sqrt(max(h * h - x3 * x3 - y3 * y3, 1e-10));
  let c3 = vec3<f32>(x3, y3, z3);

  let pair4 = r + r4;
  let dot4 = 0.5 * (h4 * h4 + h * h - pair4 * pair4);
  let x4 = dot4 / max(h, 1e-6);
  let y4 = (dot4 - x4 * x2) / max(y2, 1e-6);
  let z4 = (dot4 - x4 * x3 - y4 * y3) / max(z3, 1e-6);
  let c4 = vec3<f32>(x4, y4, z4);

  // Because each inner sphere is tangent internally to the unit sphere, its
  // centre direction n_i satisfies c_i = (1-r_i)n_i. A dual inversion sphere
  // orthogonal to the unit sphere and to three seed spheres has centre d with
  // d.n_j = 1 for those three j. That turns the four generators into four small
  // 3x3 solves and gives their radii from R^2 = |d|^2 - 1.
  let n1 = c1 / max(h, 1e-6);
  let n2 = c2 / max(h, 1e-6);
  let n3 = c3 / max(h, 1e-6);
  let n4 = c4 / max(h4, 1e-6);

  let g1 = apdSolveUnitPlanes(n2, n3, n4);
  let g2 = apdSolveUnitPlanes(n1, n3, n4);
  let g3 = apdSolveUnitPlanes(n1, n2, n4);
  let g4 = apdSolveUnitPlanes(n1, n2, n3);
  var gc = array<vec3<f32>, 4>(g1, g2, g3, g4);
  var gr2 = array<f32, 4>(
    max(dot(g1, g1) - 1.0, 1e-6),
    max(dot(g2, g2) - 1.0, 1e-6),
    max(dot(g3, g3) - 1.0, 1e-6),
    max(dot(g4, g4) - 1.0, 1e-6)
  );

  // Reduce the query point into the root Descartes cell. The interiors of the
  // dual spheres are precisely the recursive gaps. Inverting the deepest
  // violation at each step walks a group word back towards the four seed
  // spheres while 'factor' accumulates the conformal scale change.
  let depth = i32(clamp(round(shapeParam(1u)), 4.0, f32(APD_MAX_DEPTH)));
  var p = pos;
  var factor = 1.0;
  var word = 0.0;
  for (var step = 0; step < APD_MAX_DEPTH; step = step + 1) {
    if (step >= depth) { break; }
    var which : i32 = -1;
    var best = 1.0;
    for (var j = 0; j < 4; j = j + 1) {
      let v = p - gc[j];
      let score = dot(v, v) / gr2[j];
      if (score < best) {
        best = score;
        which = j;
      }
    }
    if (which < 0) { break; }
    let v = p - gc[which];
    let q2 = max(dot(v, v), 1e-12);
    let inv = gr2[which] / q2;
    p = gc[which] + v * inv;
    factor = min(factor * inv, 1e18);
    word = word + 1.0;
  }

  // In the root cell the nearest member of the packing is one of the four seed
  // spheres. Pull that sphere distance back through the accumulated inversions.
  // A raw conformal pull-back slightly over-estimates away from the surface
  // because finite Euclidean distance is not infinitesimal. Against explicit
  // depth-8 packings (2900 spheres) over the full curvature interval, the worst
  // sampled ratio was about 1.06. 0.85 leaves a substantial conservative margin.
  var base = length(p - c1) - r;
  base = min(base, length(p - c2) - r);
  base = min(base, length(p - c3) - r);
  base = min(base, length(p - c4) - r4);
  let packing = 0.85 * base / max(factor, 1e-9);

  // Every generated sphere lies inside and tangent to the unit enclosing sphere,
  // so intersecting with that exact bound changes no packing geometry and gives
  // the camera a cheap safe step outside the construction.
  res.dist = max(packing, outer);
  res.trap = clamp(0.10 + 0.055 * word + 0.10 * (k - APD_K_MIN) / (APD_K_MAX - APD_K_MIN), 0.0, 1.0);
  return res;
}

// ---- Gyroid ---------------------------------------------------------------
//
// Schoen's gyroid, represented by the standard trigonometric nodal field
//
//   f(p) = cos x sin y + cos y sin z + cos z sin x.
//
// Slots 0..2 expose three genuine parameters of that construction:
//   0  cubic unit-cell size a
//   1  level-set offset t
//   2  wall half-thickness h
//
// Cell size is presented instead of frequency because it is the familiar
// geometric quantity. The shader derives k = 2*pi/a and uses that SAME k in the
// global Lipschitz bound sqrt(3)*k, so changing the cell size cannot leave the
// sphere-tracing safety divisor stale.
fn deGyroid(pos : vec3<f32>) -> DEResult {
  const R : f32 = 1.35;            // orbit-mode presentation clip only
  const SQRT3 : f32 = 1.73205081;  // exact bound on |grad f| before scaling

  // Last-line guards protect the estimator from a non-UI writer putting an
  // invalid value directly in the uniform block. The registry's user ranges
  // are much narrower than these guards.
  let cellSize = max(shapeParam(0u), 1e-4);
  let freq = 2.0 * PI / cellSize;
  let level = shapeParam(1u);
  let half = max(shapeParam(2u), 0.0);

  var res : DEResult;

  // The mathematical gyroid is infinite and triply periodic. Orbit mode clips
  // it to a ball so it can be viewed as an object; fly-through mode removes the
  // clip and exposes the periodic structure itself.
  let clipped = u.flyMode < 0.5;
  let ball = length(pos) - R;
  if (clipped && ball > 0.25) {
    res.dist = ball;
    res.trap = 0.4;
    return res;
  }

  let q = pos * freq;
  let s = sin(q);
  let c = cos(q);
  let f = c.x * s.y + c.y * s.z + c.z * s.x;

  // |grad f| <= sqrt(3) in field coordinates. q = p*freq multiplies
  // world-space derivatives by freq, so this remains a conservative distance
  // under-estimate at every Cell size without an empirical safety factor.
  let shell = (abs(f - level) - half) / (SQRT3 * freq);
  res.dist = select(shell, max(shell, ball), clipped);

  // The two faces look into the two interpenetrating labyrinths and keep their
  // existing separate palette bands.
  let face = select(0.0, 1.0, f - level >= 0.0);
  let aux = c.x * s.y - c.z * s.x;
  res.trap = 0.2 + 0.4 * face + 0.18 * clamp(0.5 + 0.35 * aux, 0.0, 1.0);
  return res;
}

// ---- Kleinian limit set ---------------------------------------------------
//
// A Kleinian group is a discrete group of Mobius transformations; its limit set
// is the fractal set of accumulation points its orbits pile up on. This is the
// pseudo-Kleinian construction, generated by two moves iterated together:
//
//   * a box fold, reflecting a point back into the fundamental domain of a
//     translation lattice, and
//   * an inversion in a sphere that fires only for points already inside it.
//
// The accumulated inversion factor converts the final primitive's distance back
// to world scale, exactly as in the Apollonian estimator above -- this is the
// same fold-and-invert machinery, with a clamp fold in place of the modulo fold
// and a conditional inversion in place of an unconditional one.
//
// The smooth caps this produces are not a defect of the estimator: they are the
// group's tangent spheres, with the recursive filigree running along the ridges
// where they meet. Parameters were chosen by rendering candidates rather than
// taken from a reference -- the structure is sharply sensitive to them, and
// most sets collapse into featureless lobes or granular noise.
fn deKleinian(pos : vec3<f32>) -> DEResult {
  const CS : vec3<f32> = vec3<f32>(0.92436, 0.90756, 0.92436);  // fold half-cell
  const CCONST : f32 = 0.92436;   // radius of the final cylinder primitive
  const BOUND : f32 = 1.55;       // clipping ball
  const KL_ITERS : i32 = 12;

  var res : DEResult;

  // The limit set lies wholly inside the ball, so this never over-estimates.
  // Fly-through mode widens the ball instead of removing it: the construction
  // does tile space, but an unbounded version would let rays march forever
  // through the gaps rather than terminating on the background.
  let bnd = select(BOUND, 7.0, u.flyMode > 0.5);
  let shell = length(pos) - bnd;
  if (shell > 0.30) {
    res.dist = shell;
    res.trap = 0.4;
    return res;
  }

  // Drifting the inversion radius walks the group through a family of nearby
  // Kleinian groups, morphing the limit set. Kept to a narrow band: the
  // structure degenerates quickly outside it.
  let anim = select(sin(u.time * 0.045), 0.0, u.reducedMotion > 0.5);
  let minRad2 = 0.92 + 0.015 * anim;

  var p = pos;
  var factor = 1.0;
  for (var i = 0; i < KL_ITERS; i = i + 1) {
    // Box fold into the fundamental domain of the translation lattice.
    p = 2.0 * clamp(p, -CS, CS) - p;
    // Conditional sphere inversion: only points inside the sphere move.
    let r2 = max(dot(p, p), 1e-9);   // guard the inversion divide
    let k = max(minRad2 / r2, 1.0);
    p = p * k;
    factor = factor * k;
  }

  // Distance to a cylinder capped by a cone, carried back through the
  // accumulated scaling. The 0.5 keeps the estimate conservative.
  let rxy = length(p.xy);
  let ln = max(length(p), 1e-9);
  let prim = 0.5 * max(rxy - CCONST, rxy * p.z / ln) / factor;

  res.dist = max(prim, shell);
  // How hard the point was folded and inverted -- deep recursion reads as a
  // different palette band from the smooth tangent spheres.
  res.trap = clamp(log(factor + 1.0) * 0.22, 0.0, 1.0);
  return res;
}

// ---- Barth sextic ---------------------------------------------------------
//
// The degree-6 algebraic surface
//
//   f = 4(P^2 x^2 - y^2)(P^2 y^2 - z^2)(P^2 z^2 - x^2)
//       - (1 + 2P)(x^2 + y^2 + z^2 - w^2)^2 w^2 = 0,   P = golden ratio
//
// with icosahedral symmetry and 65 ordinary double points -- the most a sextic
// can have, a bound proved by Jaffe and Ruberman. Fifty of them are finite and
// were located exactly while building this: 20 at the vertices of a dodecahedron
// at radius sqrt(3), and 30 at an icosidodecahedron at radius exactly 1. The
// other 15 lie at infinity. Both finite shells sit inside the clipping ball, so
// what you orbit is the whole singular structure.
//
// This is the first algebraic surface here, and it inverts the lesson the gyroid
// taught. There, dividing by the analytic gradient was WRONG -- |grad f| bottoms
// out at 0.035 near the surface and inflates a step fiftyfold -- and a global
// Lipschitz constant was both safe and cheap. Here the opposite holds, for a
// reason worth recording:
//
//   * A constant divisor is useless for a polynomial. Measured over the clip
//     ball, |grad f| reaches 749 while its median ON the surface is 9.3, so a
//     rigorous constant would step eighty times finer than necessary
//     everywhere. Making the bound radius-dependent, max(7, 25 r^5), narrows
//     that but still costs 2.5x the marching steps.
//   * The gradient is well behaved exactly where it looked dangerous. At an
//     ordinary double point f vanishes quadratically and |grad f| linearly, so
//     |f|/|grad f| tends to a multiple of the distance rather than diverging.
//     Sampled against a dense reference march, the first-order estimator lands
//     on the correct sheet for 99.4% of rays and skips none at all.
//
// So the divisor here is the analytic gradient, with a floor that in practice
// never binds -- results are identical at 0.1, 0.6 and 2.0 -- and exists only so
// that a point landing exactly on a node cannot evaluate 0/0.
fn deBarth(pos : vec3<f32>) -> DEResult {
  const R : f32 = 2.0;             // clipping ball, outside both node shells
  const PHI2 : f32 = 2.61803399;   // phi^2
  const KB : f32 = 4.23606798;     // 1 + 2*phi
  const GFLOOR : f32 = 0.6;        // guards 0/0 at a node, nothing more
  const MAXSTEP : f32 = 0.22;      // caps the step at critical points of f
                                   // that are AWAY from the zero set, where
                                   // |grad f| is small but |f| is not

  var res : DEResult;
  let r = length(pos);
  let ball = r - R;
  if (ball > 0.35) {
    res.dist = ball;
    res.trap = 0.4;
    return res;
  }

  // The pencil parameter. w = 1 is the distinguished member -- the surface
  // carrying all 65 nodes -- and sliding w off it dissolves them into a smooth
  // surface, so the amplitude stays small and reduced motion pins it exactly.
  let tm = select(u.time, 0.0, u.reducedMotion > 0.5);
  let w2 = 1.0 + 0.10 * sin(tm * 0.07);

  let s = pos * pos;
  let a = PHI2 * s.x - s.y;
  let b = PHI2 * s.y - s.z;
  let c = PHI2 * s.z - s.x;
  let sm = s.x + s.y + s.z - w2;
  let f = 4.0 * a * b * c - KB * sm * sm * w2;

  // Analytic gradient. d/dx of 4abc is 8x(P^2 bc - ab) and cyclically; the
  // sphere term contributes 4 K w^2 (S - w^2) p.
  let g = 8.0 * pos * vec3<f32>(PHI2 * b * c - a * b,
                                PHI2 * c * a - b * c,
                                PHI2 * a * b - c * a)
          - 4.0 * KB * w2 * sm * pos;

  let d = min(abs(f) / max(length(g), GFLOOR), MAXSTEP);
  res.dist = max(d, ball);
  // Radius. The surface's own structure is two concentric node shells, so this
  // paints what the object actually is; the alternative tried here, the balance
  // of the three quadric factors, is more colourful but fragments the form.
  res.trap = clamp(0.16 + 0.66 * (r / R), 0.0, 1.0);
  return res;
}

// ---- Kissing Schottky group ------------------------------------------------
//
// A Schottky group is a free discrete group of Mobius transformations built by
// pairing spheres. This is the KISSING case and its hyperbolic neighbours: the
// group generated by inversions in five MUTUALLY TANGENT spheres, whose
// orientation-preserving subgroup has index 2 -- hence exactly the same limit
// set -- and is free, generated by the products sigma_i sigma_j. Those products
// are the Schottky generators, and their type is forced by the geometry:
//
//   * PARABOLIC when the two spheres kiss. One fixed point, at the point of
//     tangency. Verified by iteration: the fixed point converges to the
//     tangency point and the multiplier to 1.
//   * HYPERBOLIC when they are disjoint, with translation length
//     2*acosh(delta) for the inversive distance
//         delta = (|c1-c2|^2 - r1^2 - r2^2) / (2 r1 r2).
//     Measured against -log of the multiplier at the attracting fixed point,
//     the two agree to six decimals, so delta is the exact analogue of the
//     trace: 1 at the parabolic boundary, above 1 in the hyperbolic interior.
//
// SPHERES = 5, and that is not a free choice. Four equal spheres with centres
// equidistant from a point are all orthogonal to a common sphere, so the group
// preserves it and the whole limit set lies ON that sphere -- a 2D gasket
// wrapped on a primitive, which is the failure this project already recorded
// for the Penrose relief. The fix is the 3D Descartes configuration: four equal
// spheres at the vertices of a tetrahedron plus one at the centre, all five
// mutually tangent, with radii fixed by Soddy-Gosset ((sum k)^2 = 3 sum k^2) at
// k_inner = (2 + sqrt 6) k_outer. A sphere centred at the origin cannot be
// orthogonal to another centred at the origin, and the symmetry forces any
// common orthogonal sphere to be origin-centred, so none exists. The limit set
// is then genuinely three-dimensional -- the residual set of the 3D Apollonian
// packing, Hausdorff dimension about 2.47.
//
// What is drawn is the group orbit of the CENTRAL sphere. The four large
// generators are deliberately not part of the surface: their orbit is precisely
// what fills them, so drawing them puts an opaque ball in front of every bit of
// structure. Rendering the first attempt that way produced four featureless
// balls and nothing else.
//
// Like the Apollonian and sphere-pack estimators above, this is a thickened
// surface rather than a signed field -- a limit set has empty interior, so
// there is no inside to be in.
fn deSchottky(pos : vec3<f32>, separated : bool) -> DEResult {
  const R_OUT : f32 = 0.81649658;   // tangency radius for the four
  const R_IN  : f32 = 0.18350342;   // R_OUT / (2 + sqrt 6)
  const SK_ITERS : i32 = 20;

  // Tetrahedron vertices, normalised: centres sit at distance 1.
  const C0 : vec3<f32> = vec3<f32>( 0.57735027,  0.57735027,  0.57735027);
  const C1 : vec3<f32> = vec3<f32>( 0.57735027, -0.57735027, -0.57735027);
  const C2 : vec3<f32> = vec3<f32>(-0.57735027,  0.57735027, -0.57735027);
  const C3 : vec3<f32> = vec3<f32>(-0.57735027, -0.57735027,  0.57735027);

  var res : DEResult;

  // Shrink factor on every radius. s = 1 is the kissing configuration, where
  // all five spheres are tangent and every generator is parabolic; below 1 they
  // separate and every generator becomes hyperbolic. Above 1 they would
  // overlap, the Poincare condition fails and the group stops being discrete,
  // so the band is strictly one-sided -- this is a boundary of Schottky space,
  // not a midpoint.
  var s : f32 = 1.0;
  if (separated) {
    let tm = select(u.time, 0.0, u.reducedMotion > 0.5);
    s = 0.925 - 0.045 * sin(tm * 0.06);
  }

  let ro = R_OUT * s;
  let ri = R_IN * s;
  let ro2 = ro * ro;
  let ri2 = ri * ri;

  var p = pos;
  var factor = 1.0;
  var word = 0.0;

  // Reduce towards the fundamental domain: invert whenever inside a generator.
  // On the limit set this never terminates, which is what the iteration cap is.
  for (var i = 0; i < SK_ITERS; i = i + 1) {
    var moved = false;

    // The four outer spheres.
    let d0 = p - C0;
    let d1 = p - C1;
    let d2 = p - C2;
    let d3 = p - C3;
    let q0 = dot(d0, d0);
    let q1 = dot(d1, d1);
    let q2 = dot(d2, d2);
    let q3 = dot(d3, d3);
    if (q0 < ro2) {
      let k = ro2 / max(q0, 1e-12);
      p = C0 + d0 * k; factor = factor * k; moved = true;
    } else if (q1 < ro2) {
      let k = ro2 / max(q1, 1e-12);
      p = C1 + d1 * k; factor = factor * k; moved = true;
    } else if (q2 < ro2) {
      let k = ro2 / max(q2, 1e-12);
      p = C2 + d2 * k; factor = factor * k; moved = true;
    } else if (q3 < ro2) {
      let k = ro2 / max(q3, 1e-12);
      p = C3 + d3 * k; factor = factor * k; moved = true;
    } else {
      // The central sphere. Including it as a GENERATOR, not merely as the
      // primitive, is what makes the limit set three-dimensional.
      let qc = dot(p, p);
      if (qc < ri2) {
        let k = ri2 / max(qc, 1e-12);
        p = p * k; factor = factor * k; moved = true;
      }
    }

    if (!moved) { break; }
    word = word + 1.0;
  }

  // Distance to the orbit of the central sphere, carried back to world scale by
  // the accumulated conformal factor -- the same pull-back the Apollonian and
  // Kleinian estimators use.
  //
  // The 0.6 is measured, not taste. Because the nearest orbit sphere need not
  // be the one this reduction lands next to, the raw quotient over-estimates
  // the true distance and the march skips sheets: against a dense fixed-step
  // reference it skipped 25% of rays at full step, and still 6.5% at the 0.85
  // the CPU prototype used -- which looked perfectly clean, exactly the trap
  // the Barth sextic already charged for. 0.6 against the shared marcher's 0.9
  // gives an effective 0.54, where skipping falls to 0.4% and the worst
  // remaining error is 0.017 world units.
  res.dist = 0.6 * (length(p) - ri) / max(factor, 1e-9);
  // Word length: how deep into the group this point sits. Shallow spheres and
  // the deep filigree take separate palette bands.
  res.trap = clamp(0.10 + 0.105 * word, 0.0, 1.0);
  return res;
}

// ---- Tetrabrot (bicomplex Mandelbrot slice) --------------------------------
//
// The parameter-space companion to the quaternion Julia set -- but NOT the
// quaternion Mandelbrot set, which is degenerate. Starting from z0 = 0, every
// iterate of z^2 + c is a real polynomial in c, so the orbit never leaves the
// commutative subalgebra R[c], which for a non-real quaternion is isomorphic to
// C by c -> Re(c) + i|Im(c)|. Membership therefore depends on c only through
// (Re c, |Im c|), making the quaternion Mandelbrot set the plane Mandelbrot set
// REVOLVED about the real axis -- a 2D pattern spun around a primitive, which
// this project's own rules exclude. Measured before discarding it: 4000 random
// quaternions, zero escape-time mismatches against the complex iteration, and
// zero disagreements across 2400 random rotations of Im(c).
//
// Bicomplex numbers escape this because they are commutative WITH ZERO
// DIVISORS. In the idempotent basis e1 = (1 + ij)/2, e2 = (1 - ij)/2 every
// element splits as w = w1 e1 + w2 e2 and multiplication is componentwise, so
// w -> w^2 + c decouples into two independent complex quadratic maps and
//
//     c is in the set  <=>  c1 in M and c2 in M.
//
// For the standard slice c = x + y i + z j the components are
//
//     c1 = x + (y - z) i ,     c2 = x + (y + z) i
//
// so the Tetrabrot is the INTERSECTION OF TWO PRISMS over the classical
// Mandelbrot set, erected along the two diagonals of the (y,z) plane. That is
// genuinely three-dimensional: 580 of 2000 rotated samples change membership,
// where the quaternion version had zero.
fn deTetrabrot(pos : vec3<f32>) -> DEResult {
  const TB_ITERS : i32 = 64;
  const BAILOUT : f32 = 64.0;      // |z|^2
  const X_SHIFT : f32 = -0.5;      // measured interior centre is c_x = -0.495
  const SQRT2 : f32 = 1.41421356;
  const KDE_IN : f32 = 2.4;        // in-box safety factor (worst sampled 2.248)
  const KDE_OUT : f32 = 4.5;       // outside it            (worst sampled 4.139)
  const BOX : vec3<f32> = vec3<f32>(0.90, 0.86, 0.86);   // measured extent

  var res : DEResult;

  let c1 = vec2<f32>(pos.x + X_SHIFT, pos.y - pos.z);
  let c2 = vec2<f32>(pos.x + X_SHIFT, pos.y + pos.z);

  // Both components iterate together; each carries its own derivative for the
  // Douady-Hubbard exterior estimate D = 2|z| log|z| / |z'|.
  var z1 = vec2<f32>(0.0); var d1 = vec2<f32>(1.0, 0.0);
  var z2 = vec2<f32>(0.0); var d2 = vec2<f32>(1.0, 0.0);
  var e1 = 0.0; var e2 = 0.0;      // escape estimates, 0 while still bounded
  var esc = f32(TB_ITERS);
  var live1 = true; var live2 = true;

  for (var i = 0; i < TB_ITERS; i = i + 1) {
    if (live1) {
      // z' = 2 z z' + 1, using z BEFORE the update
      d1 = 2.0 * vec2<f32>(z1.x * d1.x - z1.y * d1.y,
                           z1.x * d1.y + z1.y * d1.x) + vec2<f32>(1.0, 0.0);
      z1 = vec2<f32>(z1.x * z1.x - z1.y * z1.y, 2.0 * z1.x * z1.y) + c1;
      let m2 = dot(z1, z1);
      if (m2 > BAILOUT) {
        let m = sqrt(m2);
        e1 = 2.0 * m * log(m) / max(length(d1), 1e-12);
        esc = min(esc, f32(i));
        live1 = false;
      }
    }
    if (live2) {
      d2 = 2.0 * vec2<f32>(z2.x * d2.x - z2.y * d2.y,
                           z2.x * d2.y + z2.y * d2.x) + vec2<f32>(1.0, 0.0);
      z2 = vec2<f32>(z2.x * z2.x - z2.y * z2.y, 2.0 * z2.x * z2.y) + c2;
      let m2 = dot(z2, z2);
      if (m2 > BAILOUT) {
        let m = sqrt(m2);
        e2 = 2.0 * m * log(m) / max(length(d2), 1e-12);
        esc = min(esc, f32(i));
        live2 = false;
      }
    }
    if (!live1 && !live2) { break; }
  }

  // Intersection of the two prisms, so the larger estimate governs. The sqrt2
  // is the projection's metric distortion, not a fudge: for m(p) = (x, y -+ z),
  // |m(p) - m(q)|^2 = dx^2 + (dy -+ dz)^2 <= 2|p - q|^2, so |p - q| >= D/sqrt2.
  let field = max(e1, e2) / SQRT2;

  // The formula is sharp at the surface (measured ratio to true distance 0.90)
  // but increasingly optimistic away from it -- at the camera it claimed 10.85
  // against a true 2.9, and the first CPU render came back completely empty
  // because the opening step cleared the whole object. The set is contained in
  // the box, so the box SDF is also a valid under-estimate; the max of the two
  // takes the box in the far field and the formula near the surface.
  //
  // The divisor has to match where the point is. max() of two estimates is only
  // valid when BOTH under-estimate, and 2.4 holds only inside the box -- outside
  // it the formula runs to 4.14x, and using 2.4 there let the march skip the
  // object entirely: every ray in the reference sweep reported a miss.
  let q = abs(pos) - BOX;
  let box = min(max(q.x, max(q.y, q.z)), 0.0) + length(max(q, vec3<f32>(0.0)));
  let kde = select(KDE_IN, KDE_OUT, box > 0.0);

  res.dist = max(box, field / kde);
  // Escape iteration: the boundary's filigree reads as a different band from
  // the solid body, which never escapes at all.
  res.trap = clamp(0.10 + 0.028 * esc, 0.0, 1.0);
  return res;
}

// ---- Envelope extrusion ----------------------------------------------------
//
// Thurman's Envelope Extrusion E(P): for each face of a convex seed polyhedron,
// launch a ray at each shared-edge midpoint toward a parity-dependent farthest
// feature of the neighbouring face, and take the apex to be the filtered
// average of the ray family's pairwise closest approaches. The output is the
// lateral triangles of the resulting per-face pyramids.
//
// Implementing it verbatim reproduced the preprint's published edge ratios
// exactly -- 1 for the octahedron, phi for the dodecahedron, sqrt(2/5) for the
// icosahedron, 1/sqrt2 for the cuboctahedron -- and Theorem 1's f-vector on
// every seed. It also showed the construction is far simpler than its
// definition, by a lemma the paper does not state:
//
//   EVERY RAY LIES IN THE PLANE OF THE NEIGHBOUR IT CAME FROM. The ray runs
//   from a feature OF g to the midpoint of the shared edge, which is also in g,
//   and two points of g determine a line in g's plane.
//
// So the apex is forced onto the intersection of the neighbouring face planes,
// which is exactly the classical first-stellation point -- verified to 1e-9 on
// every seed. Each lateral face then lies in a neighbour's plane too, making
// the pyramid the classical stellation cell, and the whole solid becomes
//
//     { p : p violates AT MOST ONE of the seed's face half-spaces }.
//
// Because the seed's face normals come in +- pairs, the half-space values
// reduce to |p . u_j| over the axes, and the estimator is the SECOND LARGEST of
// those, minus the common offset. Each term is 1-Lipschitz and an order
// statistic of 1-Lipschitz functions is 1-Lipschitz, so this is an exact
// distance under-estimate needing no safety factor and no calibration -- the
// only estimator here that required neither. Checked against the full plane
// list at 20000 points: worst difference 0.
//
// Two seeds ship. The octahedron gives lateral edges equal to seed edges, so
// every added piece is a regular tetrahedron and the solid is Kepler's stella
// octangula; the dodecahedron gives ratio phi and the small stellated
// dodecahedron. The tetrahedron and cube are excluded: for the cube the
// neighbouring planes are parallel in pairs and never meet, and for the
// tetrahedron all three neighbours share the opposite vertex, so the rays meet
// only behind their origins, at t = -1, on that vertex.
fn deEnvelope(pos : vec3<f32>, octahedral : bool) -> DEResult {
  const A : f32 = 0.85065081;   // icosahedral axis components, dodecahedron seed
  const B : f32 = 0.52573111;
  const T : f32 = 0.57735027;   // (1,1,1)/sqrt3, octahedron seed
  const C_OCT : f32 = 0.40824829;
  const C_DOD : f32 = 1.11351636;

  var res : DEResult;

  // Largest and second largest of |p . u_j|.
  var m1 = -1e30;
  var m2 = -1e30;
  var c = C_OCT;

  // Six slots; the octahedral seed uses the first four and repeats the last
  // value, which cannot disturb the top two.
  var vals = array<f32, 6>(0.0, 0.0, 0.0, 0.0, 0.0, 0.0);
  var n = 6;

  if (octahedral) {
    // Octahedral seed: four axes, the cube diagonals.
    vals[0] = abs(pos.x + pos.y + pos.z) * T;
    vals[1] = abs(pos.x + pos.y - pos.z) * T;
    vals[2] = abs(pos.x - pos.y + pos.z) * T;
    vals[3] = abs(pos.x - pos.y - pos.z) * T;
    n = 4;
  } else {
    c = C_DOD;
    // Dodecahedral seed: six axes, the icosahedron's vertex directions.
    vals[0] = abs(A * pos.x + B * pos.y);
    vals[1] = abs(B * pos.x + A * pos.z);
    vals[2] = abs(A * pos.y + B * pos.z);
    vals[3] = abs(B * pos.x - A * pos.z);
    vals[4] = abs(A * pos.y - B * pos.z);
    vals[5] = abs(A * pos.x - B * pos.y);
  }

  for (var i = 0; i < n; i = i + 1) {
    let t = vals[i];
    if (t > m1) { m2 = m1; m1 = t; } else if (t > m2) { m2 = t; }
  }

  res.dist = m2 - c;
  // How deep into a spike the point sits: at a tip one axis dominates and the
  // gap is wide, on the flats between spikes the top two are nearly equal.
  res.trap = clamp(0.18 + 0.55 * (m1 - m2) / c, 0.0, 1.0);
  return res;
}

// ---- Hyperbolic honeycomb --------------------------------------------------
//
// A regular tessellation {p,q,r} of HYPERBOLIC 3-space, drawn in the Poincare
// ball. This is the first model here whose ambient space is not Euclidean:
// everything else is an object sitting in Euclidean 3-space, or a limit set on
// the boundary of hyperbolic space. Here what fills the ball is space itself.
//
// The symmetry group [p,q,r] is a Coxeter group on four mirrors, with dihedral
// angles pi/p, pi/q, pi/r along the chain and right angles otherwise. Three of
// them can be taken as Euclidean planes through the origin -- they generate the
// finite group [p,q] of a single cell -- and the fourth as a sphere orthogonal
// to the unit sphere, which is what carries one cell into the next:
//
//   n0 = (1, 0, 0)
//   n1 = (-cos(pi/p), sin(pi/p), 0)
//   n2 = (0, -cos(pi/q)/sin(pi/p), sqrt(1 - cos^2(pi/q)/sin^2(pi/p)))
//
// The sphere is orthogonal to the first two, so its centre lies on u = n0 x n1,
// and meets the third at pi/r. With |c|^2 - s^2 = 1 for orthogonality to the
// unit sphere, that gives t^2 = cos^2(pi/r) / (cos^2(pi/r) - (u.n2)^2). The
// denominator is positive exactly for the four compact hyperbolic honeycombs:
// it vanishes for the Euclidean {4,3,4} and goes negative for the spherical
// {5,3,3}, so the construction rejects those for the right reason.
//
// The centre goes on the NEGATIVE side of n2, the side the fundamental cone
// lies on. Placed the other way the sphere never meets the cone: the fold
// reduces by plane reflections alone, the conformal factor stays exactly 1, and
// what renders is one cell rather than a tessellation. The measured reflection
// count is what exposes it -- it should climb toward the boundary (4 to 11 as
// |p| goes to 0.99, with the factor reaching 48), and instead sat flat.
//
// What is drawn is the edge skeleton. The honeycomb's vertex and edge-midpoint
// both lie in n2 and on the mirror sphere, so the geodesic edge between them is
// an arc of their intersection circle, which is cheap in closed form. Cell walls
// were the first attempt and are the wrong choice: they fill the ball, so from
// outside they render as a featureless sphere.
//
// Clipped well inside the unit ball, not at it. The edges accumulate on the
// sphere at infinity, so near |p| = 1 the structure is finer than any finite
// reflection budget resolves.
// is435 picks the {4,3,5} group over {5,3,4}. form is the active-mirror string:
// 0 regular (1000), 1 truncated (1100), 2 omnitruncated (1111).
fn deHoneycomb(pos : vec3<f32>, is435 : bool, form : i32) -> DEResult {
  const HC_ITERS : i32 = 40;
  const R_CLIP : f32 = 0.85;

  var res : DEResult;

  let r = length(pos);
  let clip = r - R_CLIP;
  if (r >= 0.999) {
    // Outside the ball the fold is not valid. The clip is a safe step and is
    // far enough above zero here that it cannot itself register as a surface.
    res.dist = clip;
    res.trap = 0.4;
    return res;
  }


  var n0 = vec3<f32>(1.0, 0.0, 0.0);
  var n1 = vec3<f32>(-0.80901699, 0.58778525, 0.0);   // p = 5
  var n2 = vec3<f32>(0.0, -0.85065081, 0.52573111);
  var cen = vec3<f32>(0.0, 0.0, -1.49534878);          // r = 4
  var sph = 1.11178595;
  if (is435) {
    n1 = vec3<f32>(-0.70710678, 0.70710678, 0.0);      // p = 4
    n2 = vec3<f32>(0.0, -0.70710678, 0.70710678);
    cen = vec3<f32>(0.0, 0.0, -2.05817103);            // r = 5
    sph = 1.79890744;
  }

  // Baked Wythoff edge circles: centre.xyz with radius in w, and the circle's
  // plane normal. The seed depends only on the group and the active-mirror
  // string, so these are constants and the per-step cost is unchanged.
  var ec = array<vec4<f32>, 4>(vec4<f32>(0.0), vec4<f32>(0.0),
                               vec4<f32>(0.0), vec4<f32>(0.0));
  var en = array<vec3<f32>, 4>(vec3<f32>(0.0), vec3<f32>(0.0),
                               vec3<f32>(0.0), vec3<f32>(0.0));
  var ecount = 1;
  var thick = 0.020;

  if (form == 0) {
    // 1000 -- regular. Verified against the independently derived circle the
    // first honeycomb estimator used: centres agree to 1e-16.
    if (is435) {
      ec[0] = vec4<f32>(0.0, -1.02908551, -1.02908551, 1.05737126);
      en[0] = vec3<f32>(0.0, 0.70710678, -0.70710678);
    } else {
      ec[0] = vec4<f32>(0.0, -0.66874030, -1.08204454, 0.78615138);
      en[0] = vec3<f32>(0.0, 0.85065081, -0.52573111);
    }
  } else if (form == 1 && !is435) {
    // {5,3,4} 1100 -- truncated
    ec[0] = vec4<f32>(0.0, -0.66874030, -1.08204454, 0.78615138);
    en[0] = vec3<f32>(0.0, 0.85065081, -0.52573111);
    ec[1] = vec4<f32>(-0.39307569, -0.54102227, -1.08204454, 0.78615138);
    en[1] = vec3<f32>(-0.5, -0.68819096, 0.52573111);
    ecount = 2; thick = 0.017;
  } else if (form == 2 && !is435) {
    // {5,3,4} 1111 -- omnitruncated
    ec[0] = vec4<f32>(0.0, -0.61749045, -1.38075061, 1.13479809);
    en[0] = vec3<f32>(0.0, 0.91287093, -0.40824829);
    ec[1] = vec4<f32>(-0.36295178, -0.49956026, -1.38075061, 1.13479809);
    en[1] = vec3<f32>(-0.53657208, -0.73852813, 0.40824829);
    ec[2] = vec4<f32>(-0.20063481, -0.78816061, -1.27527065, 1.13479809);
    en[2] = vec3<f32>(0.99116321, -0.06973710, -0.11283710);
    ec[3] = vec4<f32>(-0.64938335, -1.99859645, -0.66874030, 1.96552795);
    en[3] = vec3<f32>(-0.95105652, 0.30901699, 0.0);
    ecount = 4; thick = 0.012;
  } else if (form == 1) {
    // {4,3,5} 1100 -- truncated
    ec[0] = vec4<f32>(0.0, -1.02908551, -1.02908551, 1.05737126);
    en[0] = vec3<f32>(0.0, 0.70710678, -0.70710678);
    ec[1] = vec4<f32>(-0.72767335, -0.72767335, -1.02908551, 1.05737126);
    en[1] = vec3<f32>(-0.5, -0.5, 0.70710678);
    ecount = 2; thick = 0.017;
  } else {
    // {4,3,5} 1111 -- omnitruncated
    ec[0] = vec4<f32>(0.0, -1.14061807, -1.80877666, 1.89015411);
    en[0] = vec3<f32>(0.0, 0.84586181, -0.53340209);
    ec[1] = vec4<f32>(-0.80653877, -0.80653877, -1.80877666, 1.89015411);
    en[1] = vec3<f32>(-0.59811460, -0.59811460, 0.53340209);
    ec[2] = vec4<f32>(-0.47245947, -1.47469736, -1.47469736, 1.89015411);
    en[2] = vec3<f32>(0.97528690, -0.15622989, -0.15622989);
    ec[3] = vec4<f32>(-1.14497143, -2.76420555, -0.48586827, 2.86144367);
    en[3] = vec3<f32>(-0.92387953, 0.38268343, 0.0);
    ecount = 4; thick = 0.012;
  }

  var p = pos;
  var factor = 1.0;
  var word = 0.0;
  let s2 = sph * sph;

  for (var i = 0; i < HC_ITERS; i = i + 1) {
    var moved = false;
    let d0 = dot(p, n0);
    if (d0 > 0.0) { p = p - n0 * (2.0 * d0); moved = true; }
    let d1 = dot(p, n1);
    if (d1 > 0.0) { p = p - n1 * (2.0 * d1); moved = true; }
    let d2 = dot(p, n2);
    if (d2 > 0.0) { p = p - n2 * (2.0 * d2); moved = true; }
    let v = p - cen;
    let q2 = dot(v, v);
    if (q2 < s2) {
      let k = s2 / max(q2, 1e-18);
      p = cen + v * k;
      factor = factor * k;
      moved = true;
    }
    if (!moved) { break; }
    word = word + 1.0;
  }

  // Nearest of the seed's edges, carried back through the conformal factor --
  // rays are marched in the Euclidean ball, so the estimate must be Euclidean.
  var best = 1e30;
  for (var i = 0; i < ecount; i = i + 1) {
    let w = p - ec[i].xyz;
    let axial = dot(w, en[i]);
    let radial = sqrt(max(dot(w, w) - axial * axial, 0.0)) - ec[i].w;
    best = min(best, sqrt(radial * radial + axial * axial));
  }
  let tube = (best - thick) / max(factor, 1e-9);

  res.dist = max(tube, clip);
  // Reflection depth: cells near the boundary took far more folding than the
  // one around the origin, so this reads as hyperbolic distance from the centre.
  res.trap = clamp(0.12 + 0.055 * word, 0.0, 1.0);
  return res;
}

// ---- Kleinian sphere packing -----------------------------------------------
//
// A packing of round spheres, every one of them tangent to the sphere at
// infinity and to its neighbours, arising as the ORBIT of a single sphere under
// a Kleinian group. That is a different object from the two packings already
// here: those are a periodic lattice fold composed with an inversion, which
// imitates the look without being anybody's orbit, and their spheres are not
// exactly tangent to one another.
//
// The group is the honeycomb group [5,3,6], built exactly as deHoneycomb builds
// its own -- three plane mirrors through the origin and one sphere orthogonal to
// the unit sphere. What changes is the last branch of the Coxeter diagram. With
// r = 6 the vertex figure {3,6} is a EUCLIDEAN tiling rather than a spherical
// one, which pushes the honeycomb's vertex out onto the sphere at infinity: the
// cells are IDEAL dodecahedra, their corners touching the boundary.
//
// An ideal vertex is a cusp, and a cusp carries HOROBALLS -- spheres tangent to
// the boundary from inside, which in hyperbolic terms are surfaces at infinite
// distance from every interior point. Mobius maps carry horoballs to horoballs,
// so the orbit of one is a family of Euclidean spheres, and their residual set
// is the limit set of the group. This is a Kleinian sphere packing in the strict
// sense.
//
// WHICH HOROBALL, measured rather than chosen. The fundamental simplex has one
// ideal vertex v, lying on mirrors m1, m2 and the sphere but not on m0. Seeding
// with the horoball at v tangent to m0 makes its reflection in m0 tangent to it
// rather than overlapping, and that propagates through the group: the orbit is
// the maximal cusp, where every sphere touches its neighbours and none of them
// cross. Checked on the CPU over the orbit: worst overlap 1.7e-16, and every
// image satisfies |centre| + radius = 1 to 4.4e-16, i.e. is exactly tangent to
// the boundary. Run against the COMPACT {5,3,4} as a control the same code
// produces overlaps of 0.23 and tangency errors of 0.38, because that group has
// no cusp to seed from -- so the construction fails where it should.
//
// The vertex is ideal exactly when the line m1^m2 meets the mirror sphere in a
// double point: substituting p = t*d into |p - c|^2 = s^2 with |c|^2 - s^2 = 1
// gives t^2 - 2(d.c)t + 1 = 0, whose roots multiply to 1, so they are an
// inversive pair straddling the boundary unless the discriminant vanishes, which
// forces t = +-1. Measured for {5,3,6}: discriminant exactly 0, |v| = 1 to 1e-12.
//
// WHY {5,3,6} AND NOT {3,3,6}. All four cusped honeycombs give exact packings,
// but only some can be SEEN. Sampling shells for the fraction lying inside the
// packing: {3,3,6} is 84% covered at every radius and {3,4,4} 80%, so both read
// as a solid ball from outside. {5,3,6} has the smallest seed horoball of the
// four and leaves 0% coverage inside radius 0.45 -- a hollow core -- rising to
// only 43-63% further out, so there are real gaps to see through and the
// spheres read as spheres.
//
// SAFETY FACTOR 0.8, measured. A dense fixed-step reference march found no ray
// stepping past the surface without one -- 150 rays at each of four fold caps,
// zero lost, median error 1.3e-4 short -- but marching is a weak test, and the
// pointwise bound is not satisfied: against the exact distance to 282 known
// orbit spheres the raw quotient over-reports at 36% of sampled points, by up to
// 0.018, because the fold need not land the point beside the NEAREST orbit
// sphere. That is the same defect the Schottky estimator charges 0.6 for. The
// largest factor that keeps every sampled point conservative is 0.849, so 0.8
// takes that with a margin.
fn deKleinPack(pos : vec3<f32>) -> DEResult {
  const KP_ITERS : i32 = 24;
  const R_CLIP : f32 = 0.95;      // the packing is tangent to |p| = 1

  // [5,3,6]: p = 5 and q = 3 give the same two plane mirrors as {5,3,4}; only
  // the mirror sphere differs, being the branch that carries r.
  const N0 : vec3<f32> = vec3<f32>(1.0, 0.0, 0.0);
  const N1 : vec3<f32> = vec3<f32>(-0.80901699, 0.58778525, 0.0);
  const N2 : vec3<f32> = vec3<f32>(0.0, -0.85065081, 0.52573111);
  const CEN : vec3<f32> = vec3<f32>(0.0, 0.0, -1.25840857);
  const S2 : f32 = 0.58359214;    // sphere radius 0.76393202, squared
  // Seed horoball: centre (1 - r) * v at the ideal vertex, radius r.
  const HO : vec3<f32> = vec3<f32>(-0.26298370, -0.36196601, -0.58567330);
  const HR : f32 = 0.26298370;

  var res : DEResult;

  let r = length(pos);
  let clip = r - R_CLIP;
  if (r >= 0.999) {
    // Outside the ball the fold is not valid. The clip is a safe step, and far
    // enough above zero here that it cannot itself register as a surface.
    res.dist = clip;
    res.trap = 0.5;
    return res;
  }

  var p = pos;
  var factor = 1.0;
  var word = 0.0;

  for (var i = 0; i < KP_ITERS; i = i + 1) {
    var moved = false;
    let d0 = dot(p, N0);
    if (d0 > 0.0) { p = p - N0 * (2.0 * d0); moved = true; }
    let d1 = dot(p, N1);
    if (d1 > 0.0) { p = p - N1 * (2.0 * d1); moved = true; }
    let d2 = dot(p, N2);
    if (d2 > 0.0) { p = p - N2 * (2.0 * d2); moved = true; }
    let v = p - CEN;
    let q2 = dot(v, v);
    if (q2 < S2) {
      let k = S2 / max(q2, 1e-18);
      p = CEN + v * k;
      factor = factor * k;
      moved = true;
    }
    if (!moved) { break; }
    word = word + 1.0;
  }

  // An exact sphere in the folded frame, carried back to world scale by the
  // accumulated conformal factor. Rays are marched in the Euclidean ball, so the
  // estimate has to be a Euclidean one. The clip is exact and is deliberately
  // left outside the safety factor.
  let horo = 0.8 * (length(p - HO) - HR) / max(factor, 1e-9);

  res.dist = max(horo, clip);
  // How deep into the group this sphere sits. The few big spheres come out of
  // shallow words and the cascade filling their gaps out of long ones, so this
  // separates the generations into palette bands.
  res.trap = clamp(0.10 + 0.075 * word, 0.0, 1.0);
  return res;
}

${ENGEL_WGSL}

// Ziggurat — a cube lattice terraced by Chebyshev distance.
//
//   h(i,j) = STEP * max(|i|, |j|)
//
// The choice of norm is the whole design. The L-infinity (Chebyshev) distance
// has SQUARE level sets, so the terraces are concentric squares; L2 would give
// circular terraces and L1 diamonds. Seen near grazing those square rings
// compress into nested chevrons converging on the vanishing point, so what
// reads as elaborate structure is perspective acting on one line of arithmetic.
//
// Unbounded in the plane like the gyroid, plateauing after a fixed ring count.
fn deZiggurat(pos : vec3<f32>) -> DEResult {
  const CELL : f32 = 0.13;    // grid spacing
  const STEP : f32 = 0.055;   // height gained per ring
  const HALF : f32 = 0.45;    // cube half-extent as a fraction of CELL
  const RINGS : f32 = 11.0;   // terraces before the plateau

  // Breathe the step height. The lattice itself never moves, so no cube can pop
  // between cells.
  let anim = select(1.0 + 0.12 * sin(u.time * 0.09), 1.0, u.reducedMotion > 0.5);

  // Domain repetition in the ground plane. HALF must stay under 0.5 or cubes
  // are sliced flat at the cell walls, since only the nearest cell is
  // evaluated — the artifact that once showed up as axis-aligned faces on the
  // studded packing.
  let cellId = round(pos.xz / CELL);
  let q = pos.xz - CELL * cellId;

  let ring = min(max(abs(cellId.x), abs(cellId.y)), RINGS);
  let colH = STEP * ring * anim + STEP;

  // A column standing on the base plane, so the steps read as solid terraces
  // rather than floating tiles.
  let d = sdBox(vec3<f32>(q.x, pos.y - colH * 0.5, q.y),
                vec3<f32>(CELL * HALF, colH * 0.5, CELL * HALF));

  var res : DEResult;
  res.dist = d;
  res.trap = clamp(ring / RINGS, 0.0, 1.0);   // band the terraces outward
  return res;
}

// Cube stack — the ziggurat's rule applied to all three axes at once, and
// inverted. Where the ziggurat terraces a heightfield with
//
//   h(i,j) = STEP * max(|i|, |j|)
//
// this clips a solid 3D lattice with a limit per axis that RISES with the
// Chebyshev ring of the other two:
//
//   limit(x) = min( N, N - DEPTH + floor( max(|cy|, |cz|) / STEPC ) )
//
// and cyclically for y and z. The sign is the whole design. Subtracting the
// ring instead would crown each face with a stepped pyramid, which reads as a
// lump; adding it sinks a square funnel into the middle of every face, full
// height at the rim and DEPTH terraces down at the centre. Seen face-on the
// concentric square rings converge on a vanishing point, and seen corner-on
// the three funnels fold into nested chevrons along the edges between them.
//
// It is the same trick the ziggurat plays -- an L-infinity ring count is the
// only arithmetic here -- but a well is far deeper than a hill, so perspective
// has much more to work with.
fn deCubestack(pos : vec3<f32>) -> DEResult {
  const CELL : f32 = 0.0313; // grid spacing
  const HALF : f32 = 0.37;   // cube half-extent as a fraction of CELL
  const N : f32 = 31.0;      // cells from centre to rim, so 63 across a face
  const STEPC : f32 = 2.0;   // cells of ring per terrace
  const DEPTH : f32 = 15.0;  // terraces the funnel descends

  // Domain repetition on all three axes. HALF must stay well under 0.5 or
  // cubes are sliced flat at the cell walls, since only the nearest cell is
  // evaluated -- the same constraint the ziggurat's columns carry. It is set
  // lower than the ziggurat's 0.45 on purpose: the gap is what separates one
  // cube from the next, and at this cell count a tight gap silts up into a
  // smooth surface instead of reading as sixty-three distinct cubes.
  let cellId = round(pos / CELL);
  let q = pos - CELL * cellId;
  let a = abs(cellId);

  // Each axis's reach is set by the terrace ring of the other two, capped at
  // the rim so the funnel opens flush with the face rather than overshooting.
  let ring = vec3<f32>(max(a.y, a.z), max(a.x, a.z), max(a.x, a.y));
  let limit = min(vec3<f32>(N), vec3<f32>(N - DEPTH) + floor(ring / STEPC));

  // The clip planes sit on the cell WALL, at (limit + 0.5) cells, not on the
  // cell centre. Half a cell nearer and the outermost cube of every terrace is
  // sliced through its middle, leaving flat square patches along each step --
  // the limits are quantised precisely so that a cube is wholly in or wholly
  // out, and clipping at limit * CELL would throw that away.
  let clip = abs(pos) - (limit + 0.5) * CELL;
  let d = sdBox(q, vec3<f32>(CELL * HALF));

  var res : DEResult;
  res.dist = max(d, max(clip.x, max(clip.y, clip.z)));
  // Palette coordinate from a plain DIRECTIONAL ramp across the block, along
  // the body diagonal.
  //
  // Every radial choice was tried first and all of them ring. The ring count
  // and the Chebyshev radius have the terraces themselves as their level sets,
  // so each step comes out a flat separate colour; the Euclidean radius is at
  // least smooth, but the funnel is radially symmetric, so a radial ramp still
  // lands as concentric bands and the well turns into a bullseye. The geometry
  // here is already saying "concentric" as loudly as it can through its own
  // shadowing and ambient occlusion, and colour repeating that reads as garish
  // rather than as depth.
  //
  // A ramp along a fixed direction cannot align with the rings at all, so the
  // steps are left to be described by light alone and the palette does nothing
  // but wash slowly across the solid -- which is also what stops the six
  // funnels from all coming out identically toned.
  const EXTENT : f32 = (N + 0.5) * CELL;
  const AXIS : vec3<f32> = vec3<f32>(0.5773503, 0.5773503, 0.5773503);
  res.trap = clamp(0.5 + 0.5 * dot(pos, AXIS) / EXTENT, 0.0, 1.0);
  return res;
}

// Icosahedral quasicrystal — six plane waves on the icosahedron's 5-fold axes.
//
//   f(p) = sum_{i=1..6} cos( K * (u_i . p) ),   solid where f > THRESH
//
// The u_i are one representative from each antipodal pair of the icosahedron's
// twelve vertices, (0, +-1, +-phi) and its cyclic permutations, normalised by
// sqrt(1 + phi^2). The golden ratio is not decoration here, it is the entire
// reason the thing is a QUASIcrystal: translating along u_0 advances that wave's
// phase at K per unit and the other five at K/sqrt5, since distinct 5-fold axes
// meet at arccos(1/sqrt5). An exact period needs both to complete whole turns at
// once, i.e. sqrt5 = m/n -- and sqrt5 = 2*phi - 1 is irrational, so no period
// exists at any scale. Swap the star for an orthogonal triple and the same six
// lines of code produce an ordinary periodic crystal.
//
// What survives instead is almost-periodicity: translations that nearly repeat
// the field, improving without bound but never closing. Measured in
// tools/quasicrystal.test.js, the best within 10 units leaves |df| = 0.107 and
// the best within 100 leaves 0.025, against a field spanning about 10
// peak-to-peak. "Never comes close" would be just as wrong an answer as
// "repeats" -- getting arbitrarily close without arriving is the definition.
//
// Exact icosahedral symmetry was confirmed rather than assumed -- a 72-degree
// turn about any u_i reproduces the field to 8e-15, while an arbitrary turn
// about the same axis moves it by 7.3. That rules out the trap this catalog has
// been caught by twice: a hidden continuous invariance making a 2D pattern wear
// a 3D costume.
fn deQuasicrystal(pos : vec3<f32>) -> DEResult {
  const K : f32 = 30.0;        // wave number; ~12 cells across the clip ball
  const THRESH : f32 = 1.55;    // solid where the sum exceeds this
  const CLIP : f32 = 1.25;
  // 1/sqrt(1+phi^2) and phi/sqrt(1+phi^2): the normalised 5-fold axes.
  const A : f32 = 0.52573111;
  const B : f32 = 0.85065081;
  // Global Lipschitz bound, and it is EXACT rather than sampled. |grad f| =
  // K*|sum sin(..) u_i| <= K * max over signs |sum +-u_i|, and aligning the
  // signs with one axis gives 1 + 5*(1/sqrt5) = 1 + sqrt5 = 2*phi. So the
  // golden ratio sets the step size as well as the structure. Sampled over
  // 400k points the true maximum is 17.46 against this 19.42 per unit K, so
  // the bound costs only 1.11x the marching steps an exact gradient would --
  // better than the gyroid's 1.26x, and like the gyroid it needs no empirical
  // safety factor. Dividing by the analytic gradient would be the textbook
  // move and is wrong for the same reason it is wrong there.
  const LIP : f32 = 97.082039; // 2 * phi * K

  var s = cos(K * dot(pos, vec3<f32>(0.0, A, B)));
  s = s + cos(K * dot(pos, vec3<f32>(0.0, A, -B)));
  s = s + cos(K * dot(pos, vec3<f32>(A, B, 0.0)));
  s = s + cos(K * dot(pos, vec3<f32>(-A, B, 0.0)));
  s = s + cos(K * dot(pos, vec3<f32>(B, 0.0, A)));
  s = s + cos(K * dot(pos, vec3<f32>(B, 0.0, -A)));

  // The clip is an exact term and stays OUTSIDE the divisor; taking max() with
  // the field rather than returning it alone is what keeps the clip from
  // registering as a surface of its own and rendering the whole model as a
  // smooth ball at radius CLIP.
  var res : DEResult;
  res.dist = max((THRESH - s) / LIP, length(pos) - CLIP);
  // Radial, because at the surface s is pinned to THRESH and carries no
  // variation to colour by. This is a depth cue through the labyrinth; the
  // mathematically richer choice is the perpendicular-space coordinate, which
  // needs a second six-wave sum on the conjugate star (phi -> -1/phi) and so
  // would double the cost of every marching step, not just the shaded hit.
  res.trap = clamp(length(pos) / CLIP, 0.0, 1.0);
  return res;
}
${CATALOG_WGSL}${FOURD_WGSL}${KNOTS_SHADER_WGSL}`;
