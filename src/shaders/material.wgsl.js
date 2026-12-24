// material.wgsl.js — the raymarch pass, one shader per shape.
//
// raymarchWGSL(id) assembles a module holding the selected shape's estimator and
// nothing that belongs to any other. Selecting the estimator in WGSL instead (a
// switch over every shape) made every pixel of every shape carry all of them:
// 30-90x longer to start and 20-90x slower per frame, measured on a software GPU
// (docs/RENDERING_ENGINE.md, section 4.2). Unused library functions are dropped by the WGSL compiler, so the module
// is small wherever it matters.
//
// The pass is palette-independent: it stores palette coordinates and scalar
// lighting weights, not RGB, so the post chain can evaluate the current palette
// at any phase over a converged image without re-marching.

import { UNIFORMS_WGSL } from '../uniforms.js';
import { FULLSCREEN_WGSL, CAMERA_WGSL } from './common.wgsl.js';
import { FRACTAL_WGSL } from './fractal.wgsl.js';
import { SHAPES } from '../shapes.js';

const HEADER_WGSL = /* wgsl */ `
${UNIFORMS_WGSL}${FULLSCREEN_WGSL}${CAMERA_WGSL}
struct MaterialOut {
  // x = palette coordinate * base weight
  // y = base palette weight
  // z = neutral specular weight
  // w = emission/glow
  @location(0) material : vec4<f32>,
  // x = fog/background weight on surface hits
  // y = seam palette coordinate * seam weight
  // z = seam palette weight
  // w = miss/background coverage (resolved as opaque or transparent later)
  @location(1) aux : vec4<f32>,
  // x = distance along the ray to what this pixel shows. Not shaded and not
  // accumulated: the temporal resolve uses it to find where the same point
  // sat on screen in the previous frame.
  @location(2) depth : vec4<f32>,
};

// Each kind of shape supplies traceRay(); everything else is common.
@fragment
fn fs_material(in : VSOut) -> MaterialOut {
  // Subpixel offset: still views and temporally filtered frames each walk a
  // low-discrepancy sequence, and averaging the frames antialiases the image.
  let uv = in.uv + u.jitter / max(u.resolution, vec2<f32>(1.0));
  return traceRay(u.camPos, cameraRay(uv));
}
`;

// ---- Line attractors and meshes -------------------------------------------------
// These are rasterised; this pass contributes only a background sample.
// They have no depth of their own and sit around the camera target, so every
// pixel reprojects as if it lay on the plane through the target facing the camera.
export const LINE_WGSL = /* wgsl */ `
fn traceRay(ro : vec3<f32>, rd : vec3<f32>) -> MaterialOut {
  let toTarget = u.camTarget - ro;
  var out : MaterialOut;
  out.aux.w = 1.0;
  out.depth.x = length(toTarget) / max(dot(rd, normalize(toTarget)), 0.2);
  return out;
}
`;

// ---- Volumes -------------------------------------------------------------------
export const VOLUME_WGSL = /* wgsl */ `
// ---------------------------------------------------------------------------
// Cosmic Web — a bounded volumetric multifractal density field.
//
// The low-frequency fBm establishes broad void domains and gently warps three
// nested families of quasi-periodic zero surfaces. Intersections of two surfaces
// form filaments; intersections of all three form knots. Successively smaller
// families are allowed to survive mainly near their parents, producing a
// large-void -> backbone -> branch -> fine-thread hierarchy instead of a uniform
// lattice. The weights are strongly nonlinear so matter is intermittent: most
// of the volume is empty and a small fraction carries most of the emission.
struct CosmicWebSample {
  density : f32,
  coord   : f32,
  knot    : f32,
};

fn webHash31(p : vec3<f32>) -> f32 {
  var q = fract(p * 0.1031);
  let h = dot(q, q.yzx + vec3<f32>(33.33));
  q = q + vec3<f32>(h);
  return fract((q.x + q.y) * q.z);
}

fn webNoise3(p : vec3<f32>) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u3 = f * f * (vec3<f32>(3.0) - 2.0 * f);

  let n000 = webHash31(i + vec3<f32>(0.0, 0.0, 0.0));
  let n100 = webHash31(i + vec3<f32>(1.0, 0.0, 0.0));
  let n010 = webHash31(i + vec3<f32>(0.0, 1.0, 0.0));
  let n110 = webHash31(i + vec3<f32>(1.0, 1.0, 0.0));
  let n001 = webHash31(i + vec3<f32>(0.0, 0.0, 1.0));
  let n101 = webHash31(i + vec3<f32>(1.0, 0.0, 1.0));
  let n011 = webHash31(i + vec3<f32>(0.0, 1.0, 1.0));
  let n111 = webHash31(i + vec3<f32>(1.0, 1.0, 1.0));

  let nx00 = mix(n000, n100, u3.x);
  let nx10 = mix(n010, n110, u3.x);
  let nx01 = mix(n001, n101, u3.x);
  let nx11 = mix(n011, n111, u3.x);
  let nxy0 = mix(nx00, nx10, u3.y);
  let nxy1 = mix(nx01, nx11, u3.y);
  return mix(nxy0, nxy1, u3.z);
}

// Three octaves are enough to give the void scaffold a scale-free character
// without making every ray sample prohibitively expensive.
fn webFbm3(p0 : vec3<f32>) -> f32 {
  var p = p0;
  var amp = 0.57;
  var sum = 0.0;
  var norm = 0.0;
  for (var i = 0; i < 3; i = i + 1) {
    sum = sum + amp * webNoise3(p);
    norm = norm + amp;
    p = p * 2.03 + vec3<f32>(13.7, -9.2, 5.1);
    amp = amp * 0.52;
  }
  return sum / max(norm, 1e-5);
}

// Three differently oriented, incommensurate wave surfaces. Their pairwise
// intersections are one-dimensional curves, so sharpening the two closest
// surfaces produces filaments rather than cloud blobs or broad sheets.
fn webWave(p : vec3<f32>, scale : f32, phase : f32) -> vec3<f32> {
  let q = p * scale;
  let a = sin(
    dot(q, vec3<f32>(0.91, 0.37, 0.18))
    + 0.45 * sin(dot(q, vec3<f32>(-0.23, 0.79, 0.52)) * 0.71 + phase * 0.41)
    + phase
  );
  let b = sin(
    dot(q, vec3<f32>(0.31, 0.96, -0.27)) * 1.07
    + 0.42 * sin(dot(q, vec3<f32>(0.68, -0.19, 0.71)) * 0.67 - phase * 0.37)
    - phase * 0.83
  );
  let c = sin(
    dot(q, vec3<f32>(-0.41, 0.24, 0.88)) * 0.94
    + 0.39 * sin(dot(q, vec3<f32>(0.56, 0.73, 0.21)) * 0.73 + phase * 0.29)
    + phase * 0.61
  );
  return vec3<f32>(a, b, c);
}

// x = filament support (two surfaces near zero), y = knot support (all three).
fn webFilament(w : vec3<f32>, sharpness : f32) -> vec2<f32> {
  let v = abs(w);
  let pair = min(v.x + v.y, min(v.y + v.z, v.z + v.x));
  let filament = exp(-sharpness * pair);
  let knot = exp(-sharpness * 0.72 * (v.x + v.y + v.z));
  return vec2<f32>(filament, knot);
}

fn cosmicWebSampleAt(p : vec3<f32>, tm : f32) -> CosmicWebSample {
  // Burgers/adhesion-inspired visual motion: a very slow drift plus a spatially
  // varying deformation. It changes local convergence instead of simply
  // wobbling the entire volume in place.
  let drift = tm * vec3<f32>(0.013, -0.007, 0.010);
  let low = webFbm3((p + drift * 0.45) * 0.22
                    + vec3<f32>(tm * 0.0017, -tm * 0.0011, tm * 0.0013));
  let warp = low - 0.5;

  var q = p + drift + vec3<f32>(0.72, -0.46, 0.58) * warp;
  q = q + 0.10 * vec3<f32>(
    sin(q.y * 0.42 + tm * 0.013),
    sin(q.z * 0.37 - tm * 0.011),
    sin(q.x * 0.39 + tm * 0.009)
  );

  let phase = tm * 0.017;
  let wm = webWave(q, 0.78, phase);
  let ws = webWave(q + vec3<f32>(2.7, -1.8, 4.1), 1.56, -phase * 1.13);
  let wf = webWave(q + vec3<f32>(-3.4, 2.2, 1.6), 3.08, phase * 1.31);

  let majorPair = webFilament(wm, 4.7);
  let secondaryPair = webFilament(ws, 5.8);
  let finePair = webFilament(wf, 7.1);

  let major = pow(majorPair.x, 1.35);
  let branchSupport = mix(0.10, 1.0, smoothstep(0.12, 0.62, major));
  let branch = pow(secondaryPair.x, 1.55) * branchSupport;
  let threadParent = max(major, branch);
  let thread = pow(finePair.x, 1.9)
               * mix(0.035, 0.70, smoothstep(0.07, 0.52, threadParent));

  // Three-way intersections become compact high-density knots. Secondary/fine
  // knots matter mainly where a parent filament already exists.
  let knot = max(
    pow(majorPair.y, 1.10),
    max(pow(secondaryPair.y, 1.25) * major,
        pow(finePair.y, 1.45) * branch)
  );

  // A broad low-frequency gate creates genuine large empty domains. The sphere
  // fade gives Shape Explorer a finite object to orbit while Fly mode can enter it.
  let voidGate = smoothstep(0.36, 0.59, low);
  let bound = 1.0 - smoothstep(4.8, 5.7, length(p));

  // Power-law-like intermittency: faint branches are common, strong matter is
  // rare, and the small high-density tail carries the bright knots.
  let hierarchy = 1.35 * major + 0.72 * branch + 0.22 * thread + 1.85 * knot;
  let density = bound * voidGate * pow(max(hierarchy, 0.0), 1.45);

  // One palette coordinate per accumulated ray sample. It varies across scales
  // and shifts a little at knots, while the live global colour-cycle phase is
  // still applied later in the composite pass exactly like every other shape.
  let coord = 0.15 + 0.52 * low + 0.13 * (0.5 + 0.5 * wm.z)
              + 0.09 * branch + 0.31 * knot;

  var s : CosmicWebSample;
  s.density = density;
  s.coord = coord;
  s.knot = knot;
  return s;
}

fn traceRay(ro : vec3<f32>, rd : vec3<f32>) -> MaterialOut {
  var out : MaterialOut;
  out.material = vec4<f32>(0.0);
  out.aux = vec4<f32>(0.0);
  // Rays that miss the volume reproject as if at its centre distance.
  out.depth = vec4<f32>(max(-dot(ro, rd), 0.5), 0.0, 0.0, 0.0);

  // Intersect the bounded volume first so empty screen-space rays do no density
  // work. This also gives each quality rung a known finite integration span.
  let radius = 5.7;
  let b = dot(ro, rd);
  let c = dot(ro, ro) - radius * radius;
  let h = b * b - c;
  if (h <= 0.0) {
    out.aux.w = 1.0;
    return out;
  }

  let root = sqrt(max(h, 0.0));
  let t0 = max(0.02, -b - root);
  let t1 = -b + root;
  if (t1 <= t0) {
    out.aux.w = 1.0;
    return out;
  }

  var stepCount = i32(u.marchSteps * 0.30);
  stepCount = max(28, min(stepCount, 88));
  let dt = (t1 - t0) / f32(stepCount);
  let tm = select(u.time, 0.0, u.reducedMotion > 0.5);

  var transmittance = 1.0;
  var indexWeight = 0.0;
  var paletteWeight = 0.0;
  var glow = 0.0;
  var depthWeight = 0.0;   // brightness-weighted mean distance of the emission

  for (var i = 0; i < 88; i = i + 1) {
    if (i >= stepCount) { break; }
    let t = t0 + (f32(i) + 0.5) * dt;
    let s = cosmicWebSampleAt(ro + rd * t, tm);

    if (s.density > 0.0005) {
      let alpha = 1.0 - exp(-s.density * dt * 1.45);
      let brightness = 0.66 + 1.75 * s.knot + 0.22 * sqrt(max(s.density, 0.0));
      let w = transmittance * alpha * brightness;
      paletteWeight = paletteWeight + w;
      indexWeight = indexWeight + s.coord * w;
      depthWeight = depthWeight + t * w;
      glow = glow + w * (0.20 + 2.9 * s.knot + 0.20 * s.density);
      transmittance = transmittance * (1.0 - alpha * 0.88);
    }

    if (transmittance < 0.015) { break; }
  }

  out.material = vec4<f32>(
    indexWeight,
    min(paletteWeight, 7.0),
    0.0,
    clamp(glow * 1.2, 0.0, 8.0)
  );
  // In opaque mode the composite pass uses this as the amount of backdrop that
  // remains visible through the volume. Transparent mode ignores it.
  out.aux.w = clamp(transmittance, 0.0, 1.0);
  // A volume has no single depth; the distance its light mostly comes from is
  // the one that keeps it steady under reprojection.
  if (paletteWeight > 1e-5) {
    out.depth.x = depthWeight / paletteWeight;
  }
  return out;
}
`;

// ---- Distance-estimated surfaces -------------------------------------------------
// Needs mapDE() and surfaceSeam(), which raymarchWGSL() generates.
export const SURFACE_WGSL = /* wgsl */ `
fn mapDist(pos : vec3<f32>) -> f32 {
  return mapDE(pos).dist;
}

// ---- Camera clearance probe ------------------------------------------------
//
// One float per frame: how far the camera is from the nearest surface. The CPU
// reads it back to scale fly-through speed, so travel covers a constant
// fraction of the available space rather than a constant number of world units.
//
// It has to happen here because the distance estimators only exist on the GPU.
// The value is a frame or two stale by the time JavaScript sees it, which is
// irrelevant for a speed control.
//
// Declared as a separate entry point rather than folded into the fragment
// shader. Bindings are validated per entry point, so the raymarch pipeline's
// layout stays as it was -- it never reaches this storage buffer.
@group(0) @binding(1) var<storage, read_write> probe : array<f32>;

@compute @workgroup_size(1)
fn cs_probe() {
  // [0] clearance at the camera, scaling fly travel.
  let d0 = mapDE(u.camPos).dist;
  probe[0] = d0;

  // [1] distance to the first surface straight ahead, or -1 for a miss. The
  // orbit camera re-pins its pivot onto this point when zooming, so that zoom
  // dollies towards the surface being inspected rather than towards the
  // model's centroid -- which is what drives the eye through the surface and
  // into the interior.
  //
  // Bail when the camera is already at or inside a surface: retargeting from
  // there would pin the pivot to the wall the camera is buried in.
  var hit = -1.0;
  let toTarget = u.camTarget - u.camPos;
  if (d0 > 1e-4 && length(toTarget) > 1e-9) {
    let fwd = normalize(toTarget);
    // Kept short deliberately: this is one thread, so every step here stalls
    // the whole GPU. The models all live well inside the far bound, and a miss
    // simply means no re-pin this tick -- the next probe tries again.
    var t = 1e-3;
    for (var i = 0; i < 96; i = i + 1) {
      let d = mapDE(u.camPos + fwd * t).dist;
      if (d < 1e-3 * t) { hit = t; break; }      // relative eps, as the marcher uses
      t = t + max(d * 0.8, 1e-5);                // no zero-step stall
      if (t > 60.0) { break; }
    }
  }
  probe[1] = hit;
}

// Tetrahedron (4-sample forward-difference) normal.
fn calcNormal(p : vec3<f32>, eps : f32) -> vec3<f32> {
  let k = vec2<f32>(1.0, -1.0);
  return normalize(
    k.xyy * mapDist(p + k.xyy * eps) +
    k.yyx * mapDist(p + k.yyx * eps) +
    k.yxy * mapDist(p + k.yxy * eps) +
    k.xxx * mapDist(p + k.xxx * eps)
  );
}

// Soft penumbra shadow via min-ratio along the shadow ray.
fn softShadow(ro : vec3<f32>, rd : vec3<f32>, kSoft : f32) -> f32 {
  var res = 1.0;
  var t = 0.02;
  const SH_STEPS : i32 = 40;
  for (var i = 0; i < SH_STEPS; i = i + 1) {
    let h = mapDist(ro + rd * t);
    if (h < 0.0005) { return 0.0; }
    res = min(res, kSoft * h / t);
    t = t + clamp(h, 0.01, 0.25);
    if (t > 12.0) { break; }
  }
  return clamp(res, 0.0, 1.0);
}

// Cheap AO by sampling the DE along the normal.
fn calcAO(p : vec3<f32>, n : vec3<f32>) -> f32 {
  var occ = 0.0;
  var sca = 1.0;
  const AO_STEPS : i32 = 5;
  for (var i = 0; i < AO_STEPS; i = i + 1) {
    let hr = 0.01 + 0.14 * f32(i) / 4.0;
    let d = mapDist(p + n * hr);
    occ = occ + (hr - d) * sca;
    sca = sca * 0.7;
  }
  return clamp(1.0 - 2.5 * occ, 0.0, 1.0);
}

// Hit epsilon per unit distance for one march.
//
// The fixed epsilon is several times finer than a pixel at ordinary sizes.
// That is right for a still view, where up to 96 jittered samples integrate
// the sub-pixel detail it finds. On a moving frame there is one sample, and
// detail smaller than the pixel it lands in can only show up as speckle that
// crawls as the view turns. So a moving frame stops at the pixel's own
// footprint instead: the cone a pixel subtends, u.coneRadius pixels in radius.
// It is never finer than the fixed epsilon, so supersampled rungs are
// unaffected, and JS writes 0 while accumulating, which restores the fixed
// epsilon exactly.
fn hitEpsilon() -> f32 {
  let epsScale = mix(2.5, 1.0, clamp(u.qualityScale, 0.0, 1.0));
  let fixedEps = BASE_EPS * epsScale;
  // A poster, whose pixels are far smaller, asks for a share of the epsilon instead.
  if (u.coneRadius < 0.0) { return -u.coneRadius * fixedEps; }
  let pixelAngle = 2.0 * tan(u.fov * 0.5) / max(u.resolution.y, 1.0);
  return max(fixedEps, pixelAngle * u.coneRadius);
}

fn traceRay(ro : vec3<f32>, rd : vec3<f32>) -> MaterialOut {
  var out : MaterialOut;
  let hitEps = hitEpsilon();

  var origin = ro;
  if (u.flyMode > 0.5) {
    for (var g = 0; g < 12; g = g + 1) {
      let dd = mapDE(origin).dist;
      if (dd > 0.0) { break; }
      origin = origin + rd * max(-dd * 1.05, 0.01);
    }
  }

  var t = select(0.05, 0.008, u.flyMode > 0.5);
  var hit = false;
  var trap = 1.0;
  var glow = 0.0;
  // Closest approach of a ray that never lands, by angle. A near-miss shows
  // the background, but the silhouette it grazes is what it moves with.
  var tNear = t;
  var nearRatio = 1e9;

  // MAX_STEPS is only the compile-time ceiling. The live ceiling is the quality
  // rung's, in u.marchSteps -- without this break every rung marched to 320 and
  // the ladder's step column bought nothing.
  let maxSteps = i32(u.marchSteps);
  for (var i = 0; i < MAX_STEPS; i = i + 1) {
    if (i >= maxSteps) { break; }
    let pos = origin + rd * t;
    let de = mapDE(pos);
    let d = de.dist;

    let near = exp(-d * 42.0);
    glow = glow + near / (1.0 + t * t * 0.35);

    if (d < nearRatio * t) {
      nearRatio = d / t;
      tNear = t;
    }

    let hitThresh = hitEps * t;
    if (d < hitThresh) {
      hit = true;
      trap = de.trap;
      break;
    }
    t = t + max(d * 0.9, 0.0008);
    if (t > MAX_DIST) { break; }
  }

  var baseIndex = 0.0;
  var baseWeight = 0.0;
  var specWeight = 0.0;
  var bgWeight = 0.0;
  var seamIndex = 0.0;
  var seamWeight = 0.0;
  var missWeight = 0.0;

  if (hit) {
    let pos = origin + rd * t;
    let n = calcNormal(pos, hitEps * t * 2.0);

    let keyDir = normalize(vec3<f32>(0.6, 0.7, -0.35));
    let fillDir = normalize(vec3<f32>(-0.5, 0.25, 0.4));
    let diffKey = max(dot(n, keyDir), 0.0);
    let diffFill = max(dot(n, fillDir), 0.0) * 0.35;

    // Soft shadows and occlusion are the first thing dropped on a weak device:
    // they are extra marches per pixel, and a branch really does skip them.
    var sh = 1.0;
    var ao = 1.0;
    if (u.fullShading > 0.5) {
      // Lift the shadow ray off the surface by at least the hit tolerance. A
      // moving frame stops rays up to a pixel footprint short of the surface
      // (hitEpsilon), and a fixed 0.002 offset could then start the shadow ray
      // inside the estimator's hit zone and self-shadow in speckles.
      let shadowBias = max(0.002, hitEps * t * 2.0);
      sh = mix(1.0, softShadow(pos + n * shadowBias, keyDir, u.shadowSoftness), 0.9);
      ao = mix(1.0, calcAO(pos, n), u.aoStrength);
    }
    let fres = pow(1.0 - max(dot(n, -rd), 0.0), 3.0);

    // Palette-independent form of the old base shading:
    //   base * ((ambient + key) * AO + fill * AO + fresnel)
    baseIndex = trap * 1.6;
    baseWeight = (0.18 + 0.9 * diffKey * sh) * ao
               + diffFill * ao
               + fres * 0.5;

    let h = normalize(keyDir - rd);
    let spec = pow(max(dot(n, h), 0.0), 32.0) * sh;
    specWeight = spec * 0.4;

    // Seams, where the shape defines them (zero otherwise, and folded away).
    let sm = surfaceSeam(pos);
    seamIndex = sm.y * 2.1 + 0.35;
    seamWeight = sm.x * 1.1;
    glow = glow + sm.x * 3.5;

    // Apply fog to the scalar contributions now. This keeps the later palette
    // lookup linear: resolve can reconstruct exactly the old static shading as
    // palette(index) * weight + neutral spec + background * weight.
    let fog = 1.0 - exp(-u.fogDensity * t * t * 0.05);
    let visible = 1.0 - fog;
    baseWeight = baseWeight * visible;
    specWeight = specWeight * visible;
    seamWeight = seamWeight * visible;
    bgWeight = fog;
  } else {
    // Keep a miss independent of presentation mode. Opaque/transparent is a
    // post decision, so toggling it on a converged image needs no re-march.
    missWeight = 1.0;
  }

  // Near-miss glow is dropped when no surface was hit.
  let glowOut = select(0.0, clamp(glow * u.glowStrength * 0.02, 0.0, 8.0), hit);

  // Store weighted indices rather than bare indices. Miss samples then carry no
  // coordinate into the running average, so an antialiased silhouette does not
  // drag the palette lookup toward zero merely because some jitter samples miss.
  out.material = vec4<f32>(baseIndex * baseWeight, baseWeight, specWeight, glowOut);
  out.aux = vec4<f32>(bgWeight, seamIndex * seamWeight, seamWeight, missWeight);
  out.depth = vec4<f32>(select(tNear, t, hit), 0.0, 0.0, 0.0);
  return out;
}
`;

// The complete shader for one shape. Surface modules also hold cs_probe, the
// camera clearance probe, so it always measures the geometry that is drawn.
export function raymarchWGSL(id) {
  const shape = SHAPES[id];
  if (!shape) throw new Error(`raymarchWGSL: no shape with id ${id}`);
  if (shape.kind === 'line' || shape.kind === 'mesh') return HEADER_WGSL + LINE_WGSL;
  if (shape.kind === 'volume') return HEADER_WGSL + VOLUME_WGSL;
  return `${HEADER_WGSL}${FRACTAL_WGSL}
fn mapDE(pos : vec3<f32>) -> DEResult { return ${shape.de}; }
fn surfaceSeam(pos : vec3<f32>) -> vec2<f32> { return ${shape.seam ?? 'vec2<f32>(0.0)'}; }
${SURFACE_WGSL}`;
}
