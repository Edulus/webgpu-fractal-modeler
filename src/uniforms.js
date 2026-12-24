// uniforms.js — the one uniform block, described once.
//
// Every pass binds the same buffer. FIELDS is its whole definition: the WGSL
// struct each shader declares and the float offsets JavaScript writes to are
// both generated from it, so they cannot disagree and a field can be added or
// removed without anything else moving by hand.
//
// Pure: no WebGPU, no DOM.

import { MAX_STOPS } from './palette-io.js';

// [name, WGSL type]. Order is free, but a vec3 followed by an f32 packs into
// one 16-byte row, so scalars are placed after vec3s where possible.
const FIELDS = [
  ['resolution', 'vec2<f32>'],     // internal render size in pixels
  ['time', 'f32'],
  ['fov', 'f32'],
  ['viewShift', 'f32'],            // picture raised by this much of clip space
  ['camPos', 'vec3<f32>'],
  ['yaw', 'f32'],                  // explorer yaw in [-PI, PI], or YAW_WORLD_UP
  ['camTarget', 'vec3<f32>'],
  ['shapeKind', 'f32'],            // index into KINDS (shapes.js)

  // March budget: the quality ladder's live rung.
  ['marchSteps', 'f32'],
  ['iterations', 'f32'],
  ['fullShading', 'f32'],          // 0 skips shadows and ambient occlusion
  ['qualityScale', 'f32'],         // internal / canvas resolution
  ['coneRadius', 'f32'],           // hit cone in render pixels; 0 = fixed epsilon

  ['glowStrength', 'f32'],
  ['fogDensity', 'f32'],
  ['shadowSoftness', 'f32'],
  ['aoStrength', 'f32'],
  ['reducedMotion', 'f32'],
  ['flyMode', 'f32'],
  ['bgMode', 'f32'],               // 0 transparent, 1 gradient backdrop
  ['shapeParams', 'array<vec4<f32>, 2>'],   // the active shape's own constants
  ['viewProj', 'mat4x4<f32>'],     // line attractors only

  // Temporal resolve: this frame's subpixel offset, last frame's camera.
  ['jitter', 'vec2<f32>'],
  ['historyWeight', 'f32'],
  ['sharpen', 'f32'],
  ['prevCamPos', 'vec3<f32>'],
  ['prevYaw', 'f32'],
  ['prevCamTarget', 'vec3<f32>'],
  ['edgeAAGain', 'f32'],           // moving-edge filter; 0 leaves the image alone

  // Post chain: never invalidates accumulated material.
  ['paletteA', 'vec4<f32>'],       // also the backdrop tint
  ['paletteB', 'vec4<f32>'],
  ['paletteC', 'vec4<f32>'],
  ['paletteD', 'vec4<f32>'],
  ['ramp', `array<vec4<f32>, ${MAX_STOPS}>`],
  ['imageAdjust', 'vec4<f32>'],    // exposure, contrast, saturation, hue turns
  ['paletteMode', 'f32'],          // 0 cosine preset, 1 imported stop ramp
  ['rampCount', 'f32'],
  ['colorPhase', 'f32'],           // palette-coordinate offset, in turns
  ['pulsePhase', 'f32'],           // the colour wave's position, in turns
  ['pulseStrength', 'f32'],        // 0 = no wave
];

// `yaw` value meaning "use the ordinary world-up camera basis".
export const YAW_WORLD_UP = 10;

// WGSL uniform-address-space rules, in floats: [size, alignment].
function layoutOf(type) {
  const array = type.match(/^array<(.+), (\d+)>$/);
  if (array) {
    const [size, align] = layoutOf(array[1]);
    const stride = Math.ceil(size / 4) * 4;
    return [stride * Number(array[2]), Math.max(align, 4)];
  }
  const known = {
    f32: [1, 1], 'vec2<f32>': [2, 2], 'vec3<f32>': [3, 4], 'vec4<f32>': [4, 4],
    'mat4x4<f32>': [16, 4],
  }[type];
  if (!known) throw new Error(`uniforms: no layout rule for ${type}`);
  return known;
}

// Field name -> first float slot, and -> float count.
export const U = {};
export const U_SIZE = {};
let cursor = 0;
for (const [name, type] of FIELDS) {
  const [size, align] = layoutOf(type);
  cursor = Math.ceil(cursor / align) * align;
  U[name] = cursor;
  U_SIZE[name] = size;
  cursor += size;
}
export const UNIFORM_FLOATS = Math.ceil(cursor / 4) * 4;
export const UNIFORM_BYTES = UNIFORM_FLOATS * 4;

// The slots that define WHAT is drawn: camera, clock, shape and march budget.
// Two frames that agree on all of them trace identical rays, so their samples
// can be averaged exactly. Everything else is post-chain state or changes every
// frame by design.
export const GEOMETRY_SLOTS = [
  'resolution', 'time', 'fov', 'camPos', 'yaw', 'camTarget', 'shapeKind',
  'marchSteps', 'iterations', 'fullShading', 'qualityScale', 'flyMode', 'shapeParams',
].flatMap((name) => Array.from({ length: U_SIZE[name] }, (_, i) => U[name] + i));

// Declaration every shader module starts from.
export const UNIFORMS_WGSL = `struct Uniforms {
${FIELDS.map(([name, type]) => `  ${name} : ${type},`).join('\n')}
};
@group(0) @binding(0) var<uniform> u : Uniforms;
`;
