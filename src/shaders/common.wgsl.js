// common.wgsl.js — WGSL shared by more than one pass: the fullscreen triangle,
// the camera, and the bicubic texture filter. Each used to be copied per module,
// and the composite's camera copy had missed Shape Explorer's yaw basis.

// Fullscreen triangle shared by every image pass. uv is 0..1, y down.
export const FULLSCREEN_WGSL = `
struct VSOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) uv : vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) i : u32) -> VSOut {
  let xy = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0;
  var out : VSOut;
  out.pos = vec4<f32>(xy, 0.0, 1.0);
  out.uv = vec2<f32>(xy.x * 0.5 + 0.5, 0.5 - xy.y * 0.5);
  return out;
}
`;

// The camera model, shared by the march, the backdrop and the temporal
// reprojection (which inverts it), so the three cannot drift apart. A yaw in
// [-PI, PI] is Shape Explorer's: it gives a screen-right vector that stays
// defined at the poles, letting pitch run through +/-PI/2.
export const CAMERA_WGSL = `
struct Basis {
  fwd : vec3<f32>,
  right : vec3<f32>,
  up : vec3<f32>,
};

fn cameraBasis(ro : vec3<f32>, ta : vec3<f32>, yaw : f32) -> Basis {
  var b : Basis;
  b.fwd = normalize(ta - ro);
  if (abs(yaw) < 4.0) {
    b.right = vec3<f32>(-sin(yaw), 0.0, cos(yaw));
  } else {
    b.right = normalize(cross(vec3<f32>(0.0, 1.0, 0.0), b.fwd));
  }
  b.up = cross(b.fwd, b.right);
  return b;
}

// Texture-space uv (y down) -> world ray direction for the current camera.
fn cameraRay(uv : vec2<f32>) -> vec3<f32> {
  let b = cameraBasis(u.camPos, u.camTarget, u.yaw);
  let aspect = u.resolution.x / max(u.resolution.y, 1.0);
  let p = vec2<f32>((uv.x * 2.0 - 1.0) * aspect, 1.0 - uv.y * 2.0 - u.viewShift);
  let focal = 1.0 / tan(u.fov * 0.5);
  return normalize(p.x * b.right + p.y * b.up + focal * b.fwd);
}
`;

// Catmull-Rom (bicubic) sampling in 9 bilinear taps. It has negative lobes, so
// callers clamp the result to a range that makes sense for what they sampled.
export const BICUBIC_WGSL = `
fn catmullRomWeights(f : vec2<f32>) -> array<vec2<f32>, 4> {
  return array<vec2<f32>, 4>(
    f * (-0.5 + f * (1.0 - 0.5 * f)),
    1.0 + f * f * (-2.5 + 1.5 * f),
    f * (0.5 + f * (2.0 - 1.5 * f)),
    f * f * (-0.5 + 0.5 * f),
  );
}

fn sampleCatmullRom(tex : texture_2d<f32>, uv : vec2<f32>, dims : vec2<f32>) -> vec4<f32> {
  let samplePos = uv * dims;
  let texPos1 = floor(samplePos - 0.5) + 0.5;
  let w = catmullRomWeights(samplePos - texPos1);
  let w12 = w[1] + w[2];
  let tp0 = (texPos1 - 1.0) / dims;
  let tp3 = (texPos1 + 2.0) / dims;
  let tp12 = (texPos1 + w[2] / w12) / dims;

  var r = vec4<f32>(0.0);
  r += textureSampleLevel(tex, samp, vec2<f32>(tp0.x, tp0.y), 0.0) * (w[0].x * w[0].y);
  r += textureSampleLevel(tex, samp, vec2<f32>(tp12.x, tp0.y), 0.0) * (w12.x * w[0].y);
  r += textureSampleLevel(tex, samp, vec2<f32>(tp3.x, tp0.y), 0.0) * (w[3].x * w[0].y);
  r += textureSampleLevel(tex, samp, vec2<f32>(tp0.x, tp12.y), 0.0) * (w[0].x * w12.y);
  r += textureSampleLevel(tex, samp, vec2<f32>(tp12.x, tp12.y), 0.0) * (w12.x * w12.y);
  r += textureSampleLevel(tex, samp, vec2<f32>(tp3.x, tp12.y), 0.0) * (w[3].x * w12.y);
  r += textureSampleLevel(tex, samp, vec2<f32>(tp0.x, tp3.y), 0.0) * (w[0].x * w[3].y);
  r += textureSampleLevel(tex, samp, vec2<f32>(tp12.x, tp3.y), 0.0) * (w12.x * w[3].y);
  r += textureSampleLevel(tex, samp, vec2<f32>(tp3.x, tp3.y), 0.0) * (w[3].x * w[3].y);
  return r;
}
`;
