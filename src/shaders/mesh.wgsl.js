// mesh.wgsl.js — draws the triangle surfaces built by src/meshes.js into the same
// material targets as the raymarch, so lighting, palettes, glow and both kinds of
// averaging treat them alike.
//
// Averaging blends in place, so each pixel must be written exactly once a frame:
//   vs_mesh + fs_depth    lays down the nearest depth, cutting windows and the clip
//   vs_mesh + fs_mesh     shades only what matches that depth
//   the background pass (material.wgsl.js) fills the pixels nothing covered
// Shadows come from a map drawn by vs_shadow, only when the shape changes.
//
// Shape parameters: 3 is always the size of the windows; the rest belong to the shape.

import { UNIFORMS_WGSL } from '../uniforms.js';
import { CAMERA_WGSL } from './common.wgsl.js';

export const SHADOW_SIZE = 1024;

// What differs between the shapes: how a 4D point is placed in the scene, and how
// the two faces are told apart. place() must be linear in
// both its arguments; `at` is the grid coordinates measured from the middle.
// `cells` outlines each patch, that many grid cells across. Without it, averaging two
// patches' palette coordinates along a join would show a third, unrelated colour.
export const MESH_STYLES = {
  superquadric: { place: 'p.xyz', clip: '1e3', faces: 0.36, cells: 0 },
  supertoroid: { place: 'p.xyz', clip: '1e3', faces: 0.36, cells: 0 },
  supershape: { place: 'p.xyz', clip: '1e3', faces: 0.36, cells: 0 },
  harmonic: { place: 'p.xyz', clip: '1e3', faces: 0, cells: 0 },
  hyperboloidone: { place: 'p.xyz', clip: '1e3', faces: 0.36, cells: 0 },
  hyperboloidtwo: { place: 'p.xyz', clip: '1e3', faces: 0.36, cells: 0 },
  tanglecube: { place: 'p.xyz', clip: '1e3', faces: 0.36, cells: 0 },
  // One-sided surfaces: there are no two faces to colour differently.
  kleinbottle: { place: 'p.xyz', clip: '1e3', faces: 0, cells: 0 },
  boy: { place: 'p.xyz', clip: '1e3', faces: 0, cells: 0 },
  roman: { place: 'p.xyz', clip: '1e3', faces: 0, cells: 0 },
  enneper: { place: 'p.xyz', clip: '1e3', faces: 0.36, cells: 0 },
  dini: { place: 'p.xyz', clip: '1e3', faces: 0.36, cells: 0 },
  // bendPoint() in meshes.js, tipped towards the view and scaled to stay in frame.
  helicoid: {
    place: 'bend(p, at * vec2<f32>(TURN / 24.0, 0.25))', middle: 'vec2<f32>(12.0, 6.0)',
    along: ['vec2<f32>(24.0 / TURN, 0.0)', 'vec2<f32>(0.0, 4.0)'],
    code: `
fn bend(p : vec4<f32>, a : vec2<f32>) -> vec3<f32> {
  let c = cos(TURN * shapeParam(0u));
  let s = sin(TURN * shapeParam(0u));
  let q = vec3<f32>(c * (p.y - p.w) + s * (p.x + p.z), c * a.x + s * a.y, c * (p.z - p.x) + s * (p.y + p.w));
  let size = 1.4 / (2.8 + c * c);
  return size * vec3<f32>(q.x * 0.878 + q.y * 0.479, q.y * 0.878 - q.x * 0.479, q.z);
}`,
    clip: '1e3', faces: 0.36, cells: 0,
  },
  // Reach zooms the surface out inside a ball of fixed size.
  costa: { place: 'p.xyz * (1.35 / shapeParam(0u))', clip: '1.35', faces: 0.36, cells: 0 },
  // Hanson's projection, with the angle that mixes the two imaginary parts.
  calabiyau: {
    place: '1.02 * vec3<f32>(p.x, p.y * cos(TURN * shapeParam(0u)) + p.w * sin(TURN * shapeParam(0u)), p.z)',
    clip: '1e3', faces: 0, cells: 6,
  },
};

export function meshWGSL(name) {
  const style = MESH_STYLES[name];
  if (!style) throw new Error(`meshWGSL: ${name} is not a mesh`);
  // How the grid coordinates change along each tangent, for the styles that use them.
  const along = style.along ?? ['vec2<f32>(0.0)', 'vec2<f32>(0.0)'];
  return /* wgsl */ `
${UNIFORMS_WGSL}${CAMERA_WGSL}
@group(1) @binding(0) var shadowMap : texture_depth_2d;
@group(1) @binding(1) var shadowSampler : sampler_comparison;

const TURN : f32 = 6.28318531;
const KEY_DIR = vec3<f32>(0.6, 0.7, -0.35);
const NEAR : f32 = 0.01;
const FAR : f32 = 100.0;

fn shapeParam(i : u32) -> f32 { return u.shapeParams[i / 4u][i % 4u]; }
${style.code ?? ''}
fn place(p : vec4<f32>, at : vec2<f32>) -> vec3<f32> { return ${style.place}; }

struct Vertex {
  @location(0) p : vec4<f32>,
  @location(1) tu : vec4<f32>,
  @location(2) tv : vec4<f32>,
  @location(3) grid : vec4<f32>,       // grid coordinates, tone, third grid coordinate
  @location(4) open : vec2<f32>,       // sky seen from either side
};

struct Varying {
  @builtin(position) @invariant clip : vec4<f32>,
  @location(0) pos : vec3<f32>,
  @location(1) normal : vec3<f32>,
  @location(2) grid : vec4<f32>,
  @location(3) open : vec2<f32>,
};

@vertex
fn vs_mesh(v : Vertex) -> Varying {
  var out : Varying;
  out.pos = place(v.p, v.grid.xy - ${style.middle ?? 'vec2<f32>(0.0)'});
  out.normal = normalize(cross(place(v.tu, ${along[0]}), place(v.tv, ${along[1]})));
  out.grid = v.grid;
  out.open = v.open;
  // The raymarch's own camera, run backwards, with the same subpixel offset.
  let b = cameraBasis(u.camPos, u.camTarget, u.yaw);
  let d = out.pos - u.camPos;
  let z = dot(d, b.fwd);
  let focal = 1.0 / tan(u.fov * 0.5);
  let aspect = u.resolution.x / max(u.resolution.y, 1.0);
  let nudge = vec2<f32>(-u.jitter.x, u.jitter.y) * 2.0 / max(u.resolution, vec2<f32>(1.0));
  let offset = nudge + vec2<f32>(0.0, u.viewShift);
  let xy = vec2<f32>(dot(d, b.right) / aspect, dot(d, b.up)) * focal + offset * z;
  out.clip = vec4<f32>(xy, (z - NEAR) * FAR / (FAR - NEAR), z);
  return out;
}

// Light space: a box around the shape, looking along the key light. xy is -1..1, z
// runs 0..1 away from the light.
fn lightSpace(p : vec3<f32>) -> vec3<f32> {
  const REACH : f32 = 1.9;
  let k = normalize(KEY_DIR);
  let right = normalize(cross(vec3<f32>(0.0, 1.0, 0.0), k));
  return vec3<f32>(dot(p, right), dot(p, cross(k, right)), 0.0) / REACH
         + vec3<f32>(0.0, 0.0, 0.5 - 0.5 * dot(p, k) / REACH);
}

@vertex
fn vs_shadow(v : Vertex) -> Varying {
  var out : Varying;
  out.pos = place(v.p, v.grid.xy - ${style.middle ?? 'vec2<f32>(0.0)'});
  out.grid = v.grid;
  out.clip = vec4<f32>(lightSpace(out.pos), 1.0);
  return out;
}

// Whether this point of the surface is cut away: outside the clip, or in a window,
// a rounded opening in every cell of the grid.
@fragment
fn fs_depth(in : Varying) {
  let q = abs(fract(in.grid.xyw) - 0.5) * 2.0;
  let q2 = q * q;
  if (dot(in.pos, in.pos) > ${style.clip} * ${style.clip}
      || sqrt(dot(q2, q2)) < shapeParam(3u) * shapeParam(3u)) { discard; }
}

fn shadow(p : vec3<f32>) -> f32 {
  let l = lightSpace(p);
  let uv = vec2<f32>(0.5 + 0.5 * l.x, 0.5 - 0.5 * l.y);
  var sum = 0.0;
  for (var j = -1; j <= 1; j = j + 1) {
    for (var i = -1; i <= 1; i = i + 1) {
      let at = uv + vec2<f32>(f32(i), f32(j)) * 1.6 / ${SHADOW_SIZE}.0;
      sum = sum + textureSampleCompareLevel(shadowMap, shadowSampler, at, l.z - 0.002);
    }
  }
  return sum / 9.0;
}

struct MeshOut {
  @location(0) material : vec4<f32>,
  @location(1) aux : vec4<f32>,
  @location(2) depth : vec4<f32>,
};

// The raymarch's lighting (SURFACE_WGSL), with the shadow and the occlusion looked
// up instead of marched.
@fragment
fn fs_mesh(in : Varying) -> MeshOut {
  // Pixels to the nearest edge of the patch.
  let inward = min(in.grid.xy, ${style.cells}.0 - in.grid.xy) / max(fwidth(in.grid.xy), vec2<f32>(1e-6));
  let outline = ${style.cells ? 'smoothstep(0.4, 1.8, min(inward.x, inward.y))' : '1.0'};
  let away = in.pos - u.camPos;
  let t = length(away);
  let rd = away / max(t, 1e-6);
  var n = normalize(in.normal);
  let back = dot(n, rd) > 0.0;
  if (back) { n = -n; }

  let keyDir = normalize(KEY_DIR);
  let fillDir = normalize(vec3<f32>(-0.5, 0.25, 0.4));
  let diffKey = max(dot(n, keyDir), 0.0);
  let diffFill = max(dot(n, fillDir), 0.0) * 0.35;
  var sh = 1.0;
  var ao = 1.0;
  if (u.fullShading > 0.5) {
    if (diffKey > 0.0) { sh = mix(1.0, shadow(in.pos + n * 0.022), 0.9); }
    // Windows let light in.
    let open = mix(select(in.open.x, in.open.y, back), 1.0, 0.6 * shapeParam(3u));
    ao = mix(1.0, 0.25 + 0.75 * open, u.aoStrength);
  }
  let fres = pow(1.0 - max(dot(n, -rd), 0.0), 3.0);
  let weight = ((0.18 + 0.9 * diffKey * sh) + diffFill + fres * 0.5) * ao * outline;
  let spec = pow(max(dot(n, normalize(keyDir - rd)), 0.0), 32.0) * sh * 0.4;
  let visible = exp(-u.fogDensity * t * t * 0.05);
  let index = (in.grid.z + select(0.0, ${style.faces.toFixed(2)}, back)) * 1.6;

  var out : MeshOut;
  out.material = vec4<f32>(index * weight, weight, spec, 0.0) * visible;
  out.material.w = clamp(1.5 * u.glowStrength * 0.02, 0.0, 8.0);
  out.aux = vec4<f32>(1.0 - visible, 0.0, 0.0, 0.0);
  out.depth = vec4<f32>(t, 0.0, 0.0, 0.0);
  return out;
}
`;
}
