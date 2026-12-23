// fourd.wgsl.js — objects that live on the 3-sphere in 4D, seen by stereographic
// projection: the regular polytopes, the Hopf fibration and the Clifford torus.
//
// A point of 3D space is lifted to the unit 3-sphere, turned by a 4D rotation,
// and its ANGLE to the object is measured there. sphereToWorld() turns that angle
// into a Euclidean distance exactly: stereographic projection maps a ball on the
// sphere to a ball in space, so the nearest point of the image ball is known in
// closed form. Every estimator below is therefore a true lower bound.
//
// Shape parameters: 0 turn (xw plane, whole turns), 1 spin rate (integrated on the
// CPU into slot 0, never read here), 2 tilt (zw plane), 3 thickness, 4 count.
//
// No backticks or dollar-brace sequences in the WGSL other than the import below.
import { POLYTOPES_WGSL } from '../polytopes.js';

export const FOURD_WGSL = /* wgsl */ `
// ---- Four dimensions -----------------------------------------------------------
// Objects are clipped to this ball: parts that sweep past the projection point
// swell to infinity on their way through. Fly-through lifts the clip.
const FD_CLIP : f32 = 1.45;

fn fdRotate(z : vec4<f32>) -> vec4<f32> {
  let turn = shapeParam(0u) * 6.28318531;
  let tilt = shapeParam(2u) * 6.28318531;
  let c = vec2<f32>(cos(turn), cos(tilt));
  let s = vec2<f32>(sin(turn), sin(tilt));
  let a = vec4<f32>(z.x, z.y, c.y * z.z - s.y * z.w, s.y * z.z + c.y * z.w);
  return vec4<f32>(c.x * a.x - s.x * a.w, a.y, a.z, s.x * a.x + c.x * a.w);
}

fn fdLift(p : vec3<f32>) -> vec4<f32> {
  let r2 = dot(p, p);
  return vec4<f32>(2.0 * p, r2 - 1.0) / (1.0 + r2);
}

// Distance from p to the nearest point at angle delta from it on the 3-sphere.
fn fdSphereToWorld(p : vec3<f32>, delta : f32) -> f32 {
  let r = length(p);
  let s = sin(delta * 0.5);
  let c = cos(delta * 0.5);
  return s * (1.0 + r * r) / max(c + r * s, 1e-4);
}

// Finish an estimate made at p = pos / scale, clipped to the viewing ball.
fn fdResult(pos : vec3<f32>, scale : f32, delta : f32, trap : f32) -> DEResult {
  var res : DEResult;
  res.dist = fdSphereToWorld(pos / scale, delta) * scale;
  if (u.flyMode < 0.5) { res.dist = max(res.dist, length(pos) - FD_CLIP); }
  res.trap = trap;
  return res;
}

// Angle between two unit vectors from their chord: accurate when nearly equal,
// where an arccosine loses half its digits.
fn fdAngle(chord : f32) -> f32 { return 2.0 * asin(min(chord * 0.5, 1.0)); }

// Both tori have their axis along z; lean it toward the opening view (+x) so that
// the hole shows.
fn fdFace(pos : vec3<f32>) -> vec3<f32> { return catRot(pos.zyx, vec3<f32>(0.0, 0.70710678, 0.70710678), 0.6); }

struct Polytope {
  mirrors : mat4x4<f32>,   // unit normals of the four mirrors
  vertex : vec4<f32>,      // the chamber's vertex
  middle : vec4<f32>,      // the middle of its edge
  along : vec4<f32>,       // unit direction of the edge at the vertex
  tanHalf : f32,           // tangent of half the edge's angle
  scale : f32,
  tube : f32,
  sweeps : i32,
};
${POLYTOPES_WGSL}

fn fdPolytope(pos : vec3<f32>, poly : Polytope) -> DEResult {
  let ball = length(pos) - FD_CLIP;
  if (u.flyMode < 0.5 && ball > 0.3) { return DEResult(ball, 0.5); }

  let start = fdRotate(fdLift(pos / poly.scale));
  var z = start;
  for (var i = 0; i < poly.sweeps; i = i + 1) {
    var lowest = 0.0;
    for (var k = 0; k < 4; k = k + 1) {
      let d = min(dot(z, poly.mirrors[k]), 0.0);
      z = z - 2.0 * d * poly.mirrors[k];
      lowest = min(lowest, d);
    }
    if (lowest > -1e-6) { break; }
  }

  // Nearest point of the half edge, which is an arc of a great circle.
  let a = dot(z, poly.vertex);
  let b = dot(z, poly.along);
  var nearest = poly.vertex;
  if (b > 0.0) {
    nearest = poly.middle;
    if (a > 0.0 && b < a * poly.tanHalf) { nearest = (poly.vertex * a + poly.along * b) / length(vec2<f32>(a, b)); }
  }
  let tube = poly.tube * shapeParam(3u);
  let edge = fdAngle(length(z - nearest)) - tube;
  let corner = fdAngle(length(z - poly.vertex)) - tube * 1.9;

  // Colour follows the fourth coordinate carried round with the object, so a cell
  // keeps its colour while it turns inside out.
  let depth = 0.12 + 0.3 * (start.w + 1.0);
  return fdResult(pos, poly.scale, min(edge, corner), select(depth, depth + 0.3, corner < edge));
}

// The Hopf fibration. Every point of an ordinary sphere stands for one great circle
// of the 3-sphere, no two of which meet and every two of which are linked. Circles
// are half as far apart as their points, so distance is measured down there, to
// points set out on four parallels.
fn fdHopf(pos : vec3<f32>) -> DEResult {
  const SCALE : f32 = 0.38;
  let ball = length(pos) - FD_CLIP;
  if (u.flyMode < 0.5 && ball > 0.3) { return DEResult(ball, 0.5); }

  let z = fdRotate(fdLift(fdFace(pos) / SCALE));
  let h = vec3<f32>(2.0 * (z.x * z.z + z.y * z.w), 2.0 * (z.y * z.z - z.x * z.w),
                    dot(z.xy, z.xy) - dot(z.zw, z.zw));
  let longitude = atan2(h.y, h.x);
  var chord = 4.0;
  var trap = 0.0;
  for (var i = 1; i < 5; i = i + 1) {
    let polar = f32(i) * 0.523598776;
    let count = max(round(shapeParam(4u) * sin(polar)), 3.0);
    let gap = 6.28318531 / count;
    let twist = f32(i) * 0.5 * gap;
    let near = round((longitude - twist) / gap) * gap + twist;
    let point = vec3<f32>(sin(polar) * cos(near), sin(polar) * sin(near), cos(polar));
    let c = length(h - point);
    if (c < chord) {
      chord = c;
      trap = 0.5 + 0.22 * cos(near) + 0.09 * f32(i - 2);
    }
  }
  return fdResult(pos, SCALE, 0.5 * fdAngle(chord) - 0.03 * shapeParam(3u), trap);
}

// The Clifford torus: |z1| = |z2| on the 3-sphere, a torus with no curvature at
// all. It is drawn as the lattice of a square sheet to show that: every opening is
// the same flat square in 4D, however it is stretched on the way down.
fn fdClifford(pos : vec3<f32>) -> DEResult {
  const SCALE : f32 = 0.54;
  let ball = length(pos) - FD_CLIP;
  if (u.flyMode < 0.5 && ball > 0.3) { return DEResult(ball, 0.5); }

  let z = fdRotate(fdLift(fdFace(pos) / SCALE));
  let r1 = length(z.xy);
  let r2 = length(z.zw);
  let sheet = abs(atan2(r2, r1) - 0.785398163) - 0.028;
  // Angle to the nearest of the evenly spaced half-spheres arg(z1) = const, and
  // likewise for z2: the ribs of the lattice.
  let gap = 6.28318531 / max(round(shapeParam(4u)), 3.0);
  let a = atan2(z.y, z.x);
  let b = atan2(z.w, z.z);
  let da = abs(a - round(a / gap) * gap);
  let db = abs(b - round(b / gap) * gap);
  let rib = 0.05 * shapeParam(3u);
  let ribA = asin(min(r1 * sin(min(da, 1.57079633)), 1.0)) - rib;
  let ribB = asin(min(r2 * sin(min(db, 1.57079633)), 1.0)) - rib;
  let trap = select(0.62 + 0.12 * cos(b), 0.28 + 0.12 * cos(a), ribA < ribB);
  return fdResult(pos, SCALE, max(sheet, min(ribA, ribB)), trap);
}
`;
