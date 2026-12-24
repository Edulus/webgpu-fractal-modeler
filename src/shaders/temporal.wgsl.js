// temporal.wgsl.js — temporal resolve for MOVING frames, inlined WGSL.
//
// A still view is antialiased by progressive accumulation. A moving one cannot
// simply be averaged, so until now it was one sample per pixel. This pass keeps
// an average going across motion: for every pixel it works out where that
// surface point was on screen in the previous frame, reads the previous result
// there, and blends this frame's jittered sample into it.
//
// It is a pass of its own, with its own bindings, deliberately. The composite
// pass has a standing rule (tools/moving-aa.test.js) that it gains no binding
// and no render target, because a texture bound for reading while it is also
// the attachment being written is an invalid pass and renders nothing. Here
// that cannot happen by construction: history is two pairs of textures, the
// pass reads one pair and writes the other, and they swap every frame.
//
// It operates on the encoded MATERIAL (palette coordinates and lighting
// weights), not on colour, so everything downstream — palette, colour cycle,
// image controls — stays live and unchanged.

import { UNIFORMS_WGSL } from '../uniforms.js';
import { FULLSCREEN_WGSL, CAMERA_WGSL, BICUBIC_WGSL } from './common.wgsl.js';
import { KINDS } from '../shapes.js';

export const TEMPORAL_WGSL = /* wgsl */ `
${UNIFORMS_WGSL}
@group(0) @binding(1) var samp : sampler;
@group(0) @binding(2) var curMaterial : texture_2d<f32>;   // this frame, jittered
@group(0) @binding(3) var curAux : texture_2d<f32>;
@group(0) @binding(4) var curDepth : texture_2d<f32>;      // ray distance, .x
@group(0) @binding(5) var histMaterial : texture_2d<f32>;  // last frame's resolve
@group(0) @binding(6) var histAux : texture_2d<f32>;
${FULLSCREEN_WGSL}${CAMERA_WGSL}${BICUBIC_WGSL}
// World point -> texture-space uv in the PREVIOUS camera. z is the distance in
// front of that camera; a point behind it has no previous position.
fn previousUV(P : vec3<f32>) -> vec3<f32> {
  let b = cameraBasis(u.prevCamPos, u.prevCamTarget, u.prevYaw);
  let aspect = u.resolution.x / max(u.resolution.y, 1.0);
  let d = P - u.prevCamPos;
  let z = dot(d, b.fwd);
  let focal = 1.0 / tan(u.fov * 0.5);
  var p = vec2<f32>(dot(d, b.right), dot(d, b.up)) * focal / max(z, 1e-4);
  p.x = p.x / aspect;
  p.y = p.y + u.viewShift;
  let c = p * 0.5 + 0.5;
  return vec3<f32>(c.x, 1.0 - c.y, z);
}

struct TemporalOut {
  @location(0) material : vec4<f32>,
  @location(1) aux : vec4<f32>,
};

@fragment
fn fs_temporal(in : VSOut) -> TemporalOut {
  let dimsI = vec2<i32>(textureDimensions(curMaterial, 0));
  let dims = vec2<f32>(dimsI);
  let maxP = dimsI - vec2<i32>(1);
  let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), maxP);

  let cm = textureLoad(curMaterial, px, 0);
  let ca = textureLoad(curAux, px, 0);

  // Range of the 3x3 neighbourhood in this frame. History is clamped into it,
  // so a stale value -- a disocclusion, the surface morphing, a reprojection
  // that was slightly off -- can never show something the current frame does
  // not have nearby. This is the history rejection that stops moving edges
  // smearing into trails.
  //
  // The material stores palette coordinates pre-multiplied by their weight
  // (x = coordinate * weight, y = weight). Clamping x and y separately would
  // keep each in range and still let their RATIO -- the coordinate, i.e. the
  // colour -- land outside anything nearby. So the coordinate gets a range of
  // its own.
  var mMin = cm;
  var mMax = cm;
  var aMin = ca;
  var aMax = ca;
  var baseLo = 1e9;
  var baseHi = -1e9;
  var seamLo = 1e9;
  var seamHi = -1e9;
  for (var j = -1; j <= 1; j = j + 1) {
    for (var i = -1; i <= 1; i = i + 1) {
      let q = clamp(px + vec2<i32>(i, j), vec2<i32>(0), maxP);
      let m = textureLoad(curMaterial, q, 0);
      let a = textureLoad(curAux, q, 0);
      mMin = min(mMin, m);
      mMax = max(mMax, m);
      aMin = min(aMin, a);
      aMax = max(aMax, a);
      if (m.y > 1e-6) {
        let c = m.x / m.y;
        baseLo = min(baseLo, c);
        baseHi = max(baseHi, c);
      }
      if (a.z > 1e-6) {
        let c = a.y / a.z;
        seamLo = min(seamLo, c);
        seamHi = max(seamHi, c);
      }
    }
  }

  // Nearest distance in a small cross. A silhouette pixel then follows the
  // foreground's motion rather than the background's, which keeps moving
  // edges antialiased instead of dissolving them.
  var t = textureLoad(curDepth, px, 0).x;
  t = min(t, textureLoad(curDepth, clamp(px + vec2<i32>( 1, 0), vec2<i32>(0), maxP), 0).x);
  t = min(t, textureLoad(curDepth, clamp(px + vec2<i32>(-1, 0), vec2<i32>(0), maxP), 0).x);
  t = min(t, textureLoad(curDepth, clamp(px + vec2<i32>(0,  1), vec2<i32>(0), maxP), 0).x);
  t = min(t, textureLoad(curDepth, clamp(px + vec2<i32>(0, -1), vec2<i32>(0), maxP), 0).x);

  // Where was this point on screen last frame?
  let P = u.camPos + cameraRay(in.uv) * t;
  let prev = previousUV(P);

  var w = u.historyWeight;
  if (prev.z <= 0.0 || prev.x < 0.0 || prev.x > 1.0 || prev.y < 0.0 || prev.y > 1.0) {
    w = 0.0;   // it was off screen: there is nothing to reuse
  }

  var hm = clamp(sampleCatmullRom(histMaterial, prev.xy, dims), mMin, mMax);
  var ha = clamp(sampleCatmullRom(histAux, prev.xy, dims), aMin, aMax);

  // The line attractors use these channels differently (aux.xyz is a circular
  // mean), so the coordinate clamp applies to everything else.
  let lines = u.shapeKind == ${KINDS.line}.0;
  if (!lines) {
    if (hm.y > 1e-6 && baseHi >= baseLo) {
      hm.x = clamp(hm.x / hm.y, baseLo, baseHi) * hm.y;
    }
    if (ha.z > 1e-6 && seamHi >= seamLo) {
      ha.y = clamp(ha.y / ha.z, seamLo, seamHi) * ha.z;
    }
  }

  var out : TemporalOut;
  out.material = mix(cm, hm, w);
  out.aux = mix(ca, ha, w);
  return out;
}
`;
