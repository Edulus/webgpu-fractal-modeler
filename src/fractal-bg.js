// fractal-bg.js — self-contained WebGPU raymarched fractal background.
//
//   const handle = await initFractalBackground(canvas, options);
//
// Public handle API:
//   handle.setFractal('mandelbulb' | 'mandelbox' | 'menger' | 'julia')
//   handle.setPalette('aurora' | 'ember' | 'neon-hyperspace' | ...), see palettes.js
//   handle.setQuality('low' | 'medium' | 'high' | 'ultra' | 'auto' | 'max')
//   handle.setExplorer(bool)   orbit a model
//   handle.setFly(bool)        free flight, able to travel inside a model
//   handle.pause() / handle.resume() / handle.destroy()
//
// No build step, no dependencies. Runs from file://. See README.md.

import { GpuResources } from './gpu.js';
import { rounds } from './clip.js';
import { U, UNIFORM_FLOATS, GEOMETRY_SLOTS, YAW_WORLD_UP } from './uniforms.js';
import { BLOOM_LEVELS } from './shaders/composite.wgsl.js';
import { FRACTAL_IDS, SHAPES, KINDS, CAM_RADIUS, shapeKind } from './shapes.js';
import {
  LADDER, TOP, PRESET_RUNG, BUDGET_MS,
  govSample, govResync, clampIndex, showcaseIndex, planMode, maxRungForLimit, dprCapFor,
} from './quality.js';
import {
  loadInit, loadSample, loadShapeChanged, restAfter, queueLimit, isSoftware, adapterName,
} from './load.js';
import {
  temporalJitter, temporalAllowed, planTemporalFrame, STILL_CAP,
} from './temporal.js';
import { startProbeReadback } from './probe.js';
import { getPalette, toLight } from './palettes.js';
import { packParams, drivenParam, clampParams, defaultsFor, paramsFor } from './shape-params.js';
import { clampStops, averageColor } from './palette-io.js';
import {
  makeFlyCamera, stepFlyCamera, aimFlyCamera, dollyFlyCamera, scaleFlySpeed,
  usableClearance, orbitDragScale, pinchZoomFactor, pinchDollyDistance,
  orbitBasis, orbitPoseFromView, orbitRatesFromSamples, flickVelocity, FLICK_WINDOW_MS,
  driftFloor, decayMomentum, DRIFT_RATE, FLY_SPEED_MIN, FLY_SPEED_MAX,
  planDeviceLoss, viewProjection,
} from './camera.js';

// Reduced-motion suppresses autonomous colour cycling, but a user moving
// the colour-speed slider is an explicit request for that animation. Keep
// this policy pure so the desktop/reduced-motion behaviour is testable.
export function colorCycleMotionAllowed(reducedMotion, explicit) {
  return !reducedMotion || !!explicit;
}

export function colorCycleNeedsLoop(reducedMotion, controls, explicit, rate) {
  return !reducedMotion || !!controls || (!!explicit && Number(rate) > 0);
}

function shapeName(id) {
  return SHAPES[id]?.name ?? 'mandelbulb';
}

// The vertical field of view, in radians.
const FOV = 1.05;

// Longest draw worth spending on a still view in Max.
const SHOWCASE_MS = 80;

// Progressive accumulation. While the view is still, frames are re-rendered
// with a subpixel offset and averaged, which resolves the aliasing the
// high-frequency models suffer from and gives the quality of a much higher
// sample count for free. Capped because the average converges: past this the
// raymarch is skipped entirely and the converged image is simply re-presented,
// which also drops idle GPU load to almost nothing.
const ACCUM_CAP = 96;

// The clearance probe is one thread marching the estimator, so it serialises
// against the whole GPU. 20Hz is ample for what consumes it.
const PROBE_INTERVAL_MS = 50;
const ACCUM_IDLE_MS = 400;   // stillness required before sampling starts

// R2 (Roberts) low-discrepancy sequence — a 2D golden-ratio analogue. Its
// samples interleave far more evenly than random jitter, so the average
// converges in fewer frames and without clumping.
const R2_A1 = 1 / 1.32471795724474602596;        // 1/plastic number
const R2_A2 = 1 / (1.32471795724474602596 ** 2);
function r2jitter(i) {
  return [
    ((0.5 + R2_A1 * (i + 1)) % 1) - 0.5,
    ((0.5 + R2_A2 * (i + 1)) % 1) - 0.5,
  ];
}

// Moving frames stop the march at the pixel's footprint: a cone this many
// render pixels in radius (see hitEpsilon() in material.wgsl.js).
const MOVING_CONE_RADIUS = 0.4;
// Output sharpening applied to temporally resolved frames (see fs_composite).
const TEMPORAL_SHARPEN = 0.4;

/**
 * @param {HTMLCanvasElement} canvas
 * @param {object} [options]
 * @param {string}  [options.fractal='mandelbulb']
 * @param {string}  [options.palette='aurora']
 * @param {string}  [options.quality='auto']  'low'|'medium'|'high'|'ultra'|'auto'|'max'
 * @param {boolean} [options.transparent=true]
 * @param {number}  [options.edgeAA=1]  moving-frame silhouette filter gain; 0 disables
 * @param {boolean} [options.taa=true]  temporal antialiasing of moving frames
 * @param {(reason:string)=>void} [options.onUnsupported]
 * @returns {Promise<object|null>} handle, or null if unsupported
 */
export async function initFractalBackground(canvas, options = {}) {
  const opts = {
    fractal: 'mandelbulb',
    palette: 'aurora',
    quality: 'auto',
    transparent: true,
    onUnsupported: () => {},
    ...options,
  };

  // ---- Feature detection ----
  if (!('gpu' in navigator) || !navigator.gpu) {
    opts.onUnsupported('navigator.gpu is unavailable (WebGPU not supported)');
    return null;
  }

  // ---- State shared across (re)inits ----
  const state = {
    adapter: null,
    context: null,
    format: null,
    pendingDevice: null,     // the device init() is building on
    gpu: null,               // GpuResources for the live device (gpu.js)
    uniformData: new Float32Array(UNIFORM_FLOATS),
    // config
    fractalType: FRACTAL_IDS[opts.fractal] ?? 0,
    // Mathematical parameters of the ACTIVE shape only, kept as named values
    // plus the packed eight floats the uniform block wants. Values are not
    // carried across a shape change: `power` means something to the Mandelbulb
    // and nothing to the Menger sponge, so each shape starts at its own
    // measured defaults.
    shapeParamValues: defaultsFor(opts.fractal ?? 'mandelbulb'),
    shapeParamsPacked: packParams(opts.fractal ?? 'mandelbulb',
                                  defaultsFor(opts.fractal ?? 'mandelbulb')),
    palette: getPalette(opts.palette).cosine,
    // An imported palette, kept as its own stops rather than fitted to cosine
    // coefficients. Null means the cosine preset above is in use.
    paletteRamp: getPalette(opts.palette).ramp,
    transparent: !!opts.transparent,
    qualityMode: opts.quality, // 'low'|'medium'|'high'|'auto'
    qualityScale: 1.0,
    // What drawing costs this machine, and what is done about it (load.js).
    load: loadInit(),
    inFlight: 0,          // frames submitted and not yet finished
    finishedAt: 0,        // when the last one finished
    restUntil: 0,         // the GPU is left idle until then
    sound: null,          // what music is doing to the picture: see setSound()
    travel: null,         // where a transition has the shape: see setTravel()
    viewShift: 0,         // how far the picture is raised, in clip space
    refit: false,         // relief changed: resize as the next frame is drawn
    rested: false,        // the coming frame was held back, so its spacing is ours
    // runtime
    running: false,
    disposed: false,
    rafId: 0,
    lastFrameTime: 0,
    animTime: 0, // accumulated animation clock (respects reduced motion)
    dpr: 1,
    // adaptive quality: the governor's own state lives in quality.js and is
    // pure, so it can be unit-tested without a GPU.
    gov: null,
    detailRung: PRESET_RUNG.medium,
    // Highest rung this display can actually allocate; set by resize().
    rungCap: TOP,
    showcaseRung: -1,
    fpsEMA: 60,
    // input parallax
    parallax: { x: 0, y: 0, tx: 0, ty: 0 },
    // navigation
    poseSize: null,       // the canvas's size in pixels while filming, whatever the screen's
    fine: false,          // drawing a poster: every ray is followed to the end
    posing: false,        // held still for picture()
    turnAsked: false,     // turning was asked for by the viewer, so reduced motion does not stop it
    turnRate: 0,          // the orbit view keeps turning at least this fast, radians/s
    autoOrbit: true,      // whether the ambient view's camera drifts
    paramPhase: 0,        // what a rate parameter has added to the one it drives
    driftTime: 0,         // the ambient camera's clock; stops with autoOrbit
    controls: false,      // drag/pinch/wheel interaction enabled
    explorer: false,      // model-explorer preset (opaque, no auto-drift)
    // The orbit camera keeps an explicit target and distance rather than a
    // multiplier on a fixed radius about the origin. Zooming re-pins the target
    // onto the surface ahead, so the eye dollies towards what is being looked
    // at instead of towards the model's centroid -- which is what used to drive
    // it through the surface and into the interior at deep zoom.
    orbit: {
      yaw: 0.6, pitch: 0.35, tyaw: 0.6, tpitch: 0.35,
      // Angular velocity in rad/s, and the direction the last movement left
      // behind. Velocity decays towards that direction at DRIFT_RATE rather
      // than towards zero, so a view that has been moved keeps drifting; a
      // zero direction (never dragged, or reset) means it settles to a stop.
      vyaw: 0, vpitch: 0, dyaw: 0, dpitch: 0,
      // Timestamp of the most recent non-zero drag sample. Pointer release uses
      // this to distinguish a true flick from a drag that paused before lifting.
      flickAt: 0,
      flickSamples: [],
      target: [0, 0, 0],
      dist: 2.55,
      pinned: false,     // has the target been placed on a surface?
    },
    // Fly-through: a free position with a look direction decoupled from the
    // origin. The orbit camera cannot enter a model; this one can.
    fly: false,
    flyCam: makeFlyCamera([0, 0, 3.2]),
    keys: new Set(),
    frameDt: 16,
    lastCamPos: [0, 0, 3.2],
    lastCamTarget: [0, 0, 0],
    // The landing/background camera follows a time-driven path. Keep its most
    // recent orbit-equivalent sample and angular rate so entering Shape Explorer
    // can continue the exact pose and motion already on screen instead of
    // jumping to the canned reset pose.
    backgroundOrbitSample: null,
    backgroundOrbitRate: [0, 0],
    // Clearance at the camera, read back from the GPU one frame late. Only the
    // GPU can evaluate the distance estimators, and fly speed scales by this so
    // travel feels the same close up as in open space.
    probeDist: Infinity,
    probeHit: -1,        // centre-ray surface distance, -1 = miss
    probeAt: 0,          // last probe dispatch, for throttling
    // Progressive accumulation
    accumSamples: 0,
    // Temporal antialiasing of moving frames. The policy is in temporal.js;
    // this is the state it carries from one frame to the next.
    taaOn: opts.taa !== false,
    temporal: { historyValid: false, stillCount: 0, accumHeld: 0 },
    temporalPlan: null,      // this frame's decision, set by updateUniforms
    historyIndex: 0,         // which history pair holds the latest resolve
    frameCount: 0,           // drives the moving-frame jitter sequence
    geometryKey: new Float32Array(GEOMETRY_SLOTS.length),
    prevCam: null,           // last frame's { pos, target, yaw }
    settleRaf: 0,
    // Palette cycles per second. Phase advances independently of the geometry
    // clock so it keeps moving after progressive accumulation has converged.
    colorCycle: opts.colorCycle ?? 0.025,
    // False until the user explicitly moves the colour-speed control.
    // This lets prefers-reduced-motion suppress the boot-time animation
    // without disabling a later deliberate request from the user.
    colorCycleExplicit: false,
    colorPhase: 0,
    // The colour wave: crossings per second, and how far along it is. Off until asked
    // for, so asking for it is always deliberate.
    pulse: 0,
    pulsePhase: 0,
    // Neutral by default, so the shipped image is unchanged.
    image: { exposure: 1, contrast: 1, saturation: 1, hue: 0 },
    accumOn: true,
    // The moving-edge filter, as a blend multiplier rather than a switch: 0 is
    // off, 1 is the shipped strength, and values between or above let it be
    // compared at several settings instead of one. Judging it needs a browser,
    // so the dial belongs in the URL rather than in a constant here.
    edgeAA: Number.isFinite(opts.edgeAA) ? Math.max(0, opts.edgeAA) : 1,
    // active pointers for drag / pinch tracking
    pointers: new Map(),
    pinchDist0: 0,       // finger separation at the previous move event
    lastInteract: 0,
    // tap vs. drag/pinch discrimination (for double-tap-to-freeze)
    gestureMoved: false,
    gestureMulti: false,
    tapStart: null,
    tapTime: 0,
  };
  const reducedMotionMQ = window.matchMedia('(prefers-reduced-motion: reduce)');
  const coarsePointer = window.matchMedia('(pointer: coarse)').matches;

  function reducedMotion() {
    return reducedMotionMQ.matches;
  }

  // ---- Device acquisition ----
  async function acquireDevice() {
    let adapter;
    try {
      // A background effect should be frugal; an explorer being asked to show
      // what the machine can do should not be. Default stays low-power so the
      // library's original use is unchanged, and the demo opts in.
      const pref = opts.power === 'high' ? 'high-performance' : 'low-power';
      adapter = await navigator.gpu.requestAdapter({ powerPreference: pref });
    } catch (e) {
      adapter = null;
    }
    if (!adapter) {
      adapter = await navigator.gpu.requestAdapter().catch(() => null);
    }
    if (!adapter) {
      throw new Error('requestAdapter() returned null');
    }
    // Retain the adapter on state: if the GPUAdapter wrapper is garbage
    // collected, some implementations drop the underlying instance and lose
    // the device ("external Instance reference no longer exists").
    state.adapter = adapter;
    state.software = isSoftware(adapter.info, adapter.isFallbackAdapter);
    const device = await adapter.requestDevice();
    return device;
  }

  // ---- Resize handling ----
  function resize() {
    if (!state.gpu) return;
    // 2 normally; 3 in 'ultra' (see dprCapFor in quality.js).
    const dprCap = dprCapFor(state.qualityMode);
    const dpr = Math.min(window.devicePixelRatio || 1, dprCap);
    const rect = canvas.getBoundingClientRect();
    const cssW = Math.max(1, rect.width || window.innerWidth);
    const cssH = Math.max(1, rect.height || window.innerHeight);

    state.dpr = dpr;

    // Every texture here is bounded by the adapter's 2D limit, which WebGPU only
    // guarantees to be 8192. That was unreachable while the internal scale was
    // capped at 1.0; supersampling makes it reachable, so both the swapchain and
    // the internal targets are fitted to it. The fit is a single factor applied
    // to BOTH axes, because scaling them independently would stretch the image.
    const texLimit = state.gpu.device.limits.maxTextureDimension2D;
    // Relief shrinks the whole canvas, not just the raymarch: on a weak GPU the
    // glow and colour passes cost as much as the shape. The browser scales it up.
    const { relief } = state.load;
    let pxW = Math.max(1, Math.round(cssW * dpr * relief));
    let pxH = Math.max(1, Math.round(cssH * dpr * relief));
    if (state.poseSize) [pxW, pxH] = state.poseSize;
    const swapFit = Math.min(1, texLimit / pxW, texLimit / pxH);
    if (swapFit < 1) {
      pxW = Math.max(1, Math.floor(pxW * swapFit));
      pxH = Math.max(1, Math.floor(pxH * swapFit));
    }
    // Cap the ladder to what can actually be allocated, so the governor cannot
    // climb into a rung that would be quietly clamped -- which costs no more
    // than the rung below and therefore reads as free headroom.
    state.rungCap = maxRungForLimit(pxW, pxH, texLimit);
    if (state.detailRung > state.rungCap) {
      state.detailRung = state.rungCap;
      state.qualityScale = LADDER[state.rungCap].scale;
    }
    if (state.gov) {
      state.gov.ceiling = Math.min(state.gov.ceiling, state.rungCap);
      state.gov.index = Math.min(state.gov.index, state.rungCap);
    }
    // Only touch the backing store when it actually changes. Assigning
    // canvas.width resets the WebGPU swapchain and clears the canvas even when
    // the value is unchanged, which shows as a black frame -- and a quality
    // change calls resize() without altering the CSS size at all.
    if (canvas.width !== pxW) canvas.width = pxW;
    if (canvas.height !== pxH) canvas.height = pxH;

    let renderW = Math.max(1, Math.round(pxW * state.qualityScale));
    let renderH = Math.max(1, Math.round(pxH * state.qualityScale));
    // Belt and braces: the rung cap should already have prevented this, but a
    // failed allocation here takes the whole renderer down, so clamp anyway.
    const renderFit = Math.min(1, texLimit / renderW, texLimit / renderH);
    if (renderFit < 1) {
      renderW = Math.max(1, Math.floor(renderW * renderFit));
      renderH = Math.max(1, Math.floor(renderH * renderFit));
    }

    if (state.gpu.resize(renderW, renderH, temporalAllowed(state.taaOn, state.qualityScale))) {
      // New textures hold nothing: no average to extend, no history to reproject.
      state.accumSamples = 0;
      state.temporal = { historyValid: false, stillCount: 0, accumHeld: 0 };
      state.historyIndex = 0;
    }

    if (!state.resizing && (!state.running || reducedMotion())) {
      renderFrame(performance.now());
    }
  }

  // ---- Camera + animated parameters ----
  function updateUniforms(nowMs) {
    const t = state.animTime;
    const rm = reducedMotion();

    // Base distance scales with the fractal's world size; zoom (pinch/wheel)
    // multiplies it. Always looking near origin.
    const baseR = CAM_RADIUS[state.fractalType] ?? 2.55;
    // Background drift keeps the old framing; the interactive modes carry their
    // own distance state.
    const radius = baseR;

    let camX, camY, camZ;
    let camUpX = 0, camUpY = 1, camUpZ = 0;
    let tgtX = 0, tgtY = rm ? 0.0 : Math.sin(state.driftTime * 0.05) * 0.05, tgtZ = 0;

    if (state.fly) {
      // Free flight: position is state and the look direction is independent of
      // the origin, so the camera can travel into a structure instead of
      // circling it. The maths lives in camera.js so it can be tested
      // without a GPU (see tools/camera.test.js).
      const cam = state.flyCam;
      // Travel covers a fixed fraction of the clearance the GPU last reported,
      // so a metre from a wall and a hundred metres out feel the same.
      const gap = usableClearance(state.probeDist, baseR);
      const fwd = stepFlyCamera(cam, state.keys, state.frameDt / 1000, baseR, gap);
      camX = cam.pos[0]; camY = cam.pos[1]; camZ = cam.pos[2];
      tgtX = camX + fwd[0]; tgtY = camY + fwd[1]; tgtZ = camZ + fwd[2];
    } else if (state.explorer) {
      // Model-explorer: spherical orbit driven by drag, eased, and carrying
      // momentum that settles into a drift rather than dying.
      const o = state.orbit;
      // Momentum. Velocity decays towards the drift floor rather than towards
      // zero, so a throw slows to a subtle turn and stays there instead of
      // dying: the view never fully settles once it has been moved. Only
      // freezeView -- double-tap, double-click -- clears the direction and
      // lets it come to a genuine stop, without moving the view.
      //
      // It is integrated into the TARGET angles, not the eased ones. Adding it
      // to the eased angle instead would put it in tension with the easing
      // spring, which pulls back towards the target: the two balance at a fixed
      // offset and the drift silently stalls.
      // While a pointer is down, direct manipulation owns the target angles.
      // Momentum begins only after release, so the object does not run away under
      // the user's finger or mouse while a throw velocity is being sampled.
      if (state.pointers.size === 0 && !state.posing) {
        const dt = Math.min(state.frameDt / 1000, 0.1);
        // Reduced-motion suppresses automatic animation, but a flick is direct,
        // intentional input. Once the user throws the shape, honour that motion
        // on the same terms as a drag instead of silently zeroing it.
        const scale = orbitDragScale(o.dist / baseR, o.pinned);
        const [fy, fp] = driftFloor(o.dyaw, o.dpitch, Math.max(DRIFT_RATE, state.turnRate) * scale);
        o.vyaw = decayMomentum(o.vyaw, fy, dt);
        o.vpitch = decayMomentum(o.vpitch, fp, dt);
        o.tyaw += o.vyaw * dt;
        o.tpitch += o.vpitch * dt;
      }
      if (!state.posing) {
        o.yaw += (o.tyaw - o.yaw) * 0.18;
        o.pitch += (o.tpitch - o.pitch) * 0.18;
      }

      // Pitch is deliberately unbounded. The pole-safe basis keeps camera roll
      // continuous at +/-PI/2, so a vertical throw can make complete revolutions
      // just as yaw already can horizontally.
      const away = state.posing ? null : state.travel;
      const frame = orbitBasis(o.yaw + (away ? away.turn : 0), o.pitch);
      const dir = frame.dir;
      camUpX = frame.up[0]; camUpY = frame.up[1]; camUpZ = frame.up[2];
      const near = state.sound && !state.posing ? 1 - 0.22 * state.sound.swell : 1;
      const dist = o.dist * near * (away ? away.far : 1);
      tgtX = o.target[0]; tgtY = o.target[1]; tgtZ = o.target[2];
      if (away) {
        // Step aside, so that the shape is seen off to the other side.
        const step = dist * Math.tan(FOV / 2), { right, up } = frame;
        const aside = [0, 1, 2].map((k) => -(right[k] * away.x + up[k] * away.y) * step);
        tgtX += aside[0]; tgtY += aside[1]; tgtZ += aside[2];
      }
      camX = tgtX + dir[0] * dist;
      camY = tgtY + dir[1] * dist;
      camZ = tgtZ + dir[2] * dist;
    } else {
      // Background: hypnotic Lissajous drift.
      const ax = rm ? 0.9 : state.driftTime * 0.09;
      const ay = rm ? 0.55 : state.driftTime * 0.063;
      const px = rm ? 0 : state.parallax.x * radius * 0.2;
      const py = rm ? 0 : state.parallax.y * radius * 0.16;
      camX = Math.cos(ax) * radius + px;
      camY = Math.sin(ay) * (radius * 0.35) + radius * 0.06 + py;
      camZ = Math.sin(ax) * radius;
    }

    // Preserve the camera path as an orbit-equivalent pose while on the landing
    // view. This samples the ACTUAL rendered eye/target pair, so mouse parallax
    // and the tiny moving target are included rather than approximated.
    if (!state.fly && !state.explorer) {
      const pose = orbitPoseFromView([camX, camY, camZ], [tgtX, tgtY, tgtZ]);
      if (pose) {
        const sample = { yaw: pose.yaw, pitch: pose.pitch, t: nowMs };
        if (state.backgroundOrbitSample) {
          const [vyaw, vpitch] = orbitRatesFromSamples(state.backgroundOrbitSample, sample);
          state.backgroundOrbitRate[0] = vyaw;
          state.backgroundOrbitRate[1] = vpitch;
        }
        state.backgroundOrbitSample = sample;
      }
    }


    state.lastCamPos = [camX, camY, camZ];
    state.lastCamTarget = [tgtX, tgtY, tgtZ];

    const d = state.uniformData;
    const targets = state.gpu.targets;
    const kind = shapeKind(state.fractalType);
    const rung = LADDER[clampIndex(state.detailRung)];
    const accNow = accumulating(nowMs);
    // Shape Explorer's yaw, wrapped to [-PI,PI]: it gives the shader a screen
    // basis that stays defined at the poles.
    const turned = state.travel && !state.posing ? state.travel.turn : 0;
    const yaw = state.explorer && !state.fly
      ? Math.atan2(Math.sin(state.orbit.yaw + turned), Math.cos(state.orbit.yaw + turned))
      : YAW_WORLD_UP;

    d[U.resolution] = targets.width;
    d[U.resolution + 1] = targets.height;
    d[U.time] = rm ? 1.7 : t;
    d[U.fov] = FOV;
    d[U.viewShift] = state.posing ? 0 : state.viewShift;
    d.set(state.lastCamPos, U.camPos);
    d.set(state.lastCamTarget, U.camTarget);
    d[U.yaw] = yaw;
    d[U.shapeKind] = KINDS[kind];
    d.set(state.shapeParamsPacked, U.shapeParams);
    const driven = drivenParam(shapeName(state.fractalType));
    if (driven) d[U.shapeParams + driven.slot] += state.paramPhase;

    d[U.marchSteps] = state.fine ? 320 : rung.steps;
    d[U.iterations] = rung.iters;
    d[U.fullShading] = rung.shade;
    d[U.qualityScale] = state.qualityScale;
    d[U.glowStrength] = 1.0;
    d[U.fogDensity] = 0.5;
    d[U.shadowSoftness] = 12.0;
    d[U.aoStrength] = 0.85;
    d[U.reducedMotion] = rm ? 1 : 0;
    d[U.flyMode] = state.fly ? 1 : 0;

    // Post chain.
    const { palette, paletteRamp: ramp, image } = state;
    d[U.bgMode] = state.transparent ? 0 : 1;
    // paletteA doubles as the backdrop tint in both palette modes, so an
    // imported ramp writes its mean there.
    d.set(palette.a, U.paletteA);
    d.set(palette.b, U.paletteB);
    d.set(palette.c, U.paletteC);
    d.set(palette.d, U.paletteD);
    d[U.paletteMode] = ramp ? 1 : 0;
    d[U.rampCount] = ramp ? ramp.length : 0;
    if (ramp) ramp.forEach((stop, i) => d.set(stop, U.ramp + i * 4));
    // The phase is integrated separately from animTime, which is what lets
    // colour keep moving while geometry is frozen for accumulation.
    d[U.colorPhase] = colorCycleMotionAllowed(rm, state.colorCycleExplicit) ? state.colorPhase : 0;
    d[U.pulsePhase] = state.pulsePhase;
    // Music takes over from the pulse while there is any: one light at a time.
    const sound = state.posing ? null : state.sound;
    d[U.pulseStrength] = state.pulse > 0 ? 1 - (sound ? sound.presence : 0) : 0;
    if (sound) d[U.colorPhase] += sound.shift;
    d.set([image.exposure * (sound ? 1 + 0.95 * sound.light - 0.12 * sound.presence : 1), image.contrast, image.saturation, image.hue], U.imageAdjust);

    // ---- Temporal plan for this frame ----
    // Is this the same picture as the last frame -- same camera, instant,
    // shape and march settings? Every geometry slot is final by this point.
    const key = state.geometryKey;
    let geometrySame = state.frameCount > 0;
    for (let i = 0; i < GEOMETRY_SLOTS.length; i++) {
      const v = d[GEOMETRY_SLOTS[i]];
      if (key[i] !== v) { geometrySame = false; key[i] = v; }
    }
    const plan = planTemporalFrame(state.temporal, {
      allowed: targets.history.length === 2,
      accumulating: accNow,
      accumSamples: state.accumSamples,
      geometrySame,
    });
    state.temporalPlan = plan;
    // Seeded from history: the average carries on from there, not from zero.
    state.accumSamples = plan.accumSamples;
    const temporalFrame = plan.mode === 'temporal';
    const reprojecting = temporalFrame && plan.weight > 0;

    // Subpixel offset. Accumulation walks its R2 sequence, a temporally filtered
    // frame a short Halton cycle, and a plain single-sample frame has none.
    let jitter = [0, 0];
    if (accNow && state.accumSamples < ACCUM_CAP) jitter = r2jitter(state.accumSamples);
    else if (temporalFrame) jitter = temporalJitter(state.frameCount);
    d.set(jitter, U.jitter);

    // Last frame's camera, or this one's when there is no usable history (the
    // weight is then zero and it is never consulted).
    const now = { pos: state.lastCamPos, target: state.lastCamTarget, yaw };
    const before = reprojecting ? state.prevCam : now;
    d.set(before.pos, U.prevCamPos);
    d.set(before.target, U.prevCamTarget);
    d[U.prevYaw] = before.yaw;
    d[U.historyWeight] = plan.weight;
    state.prevCam = now;

    // A frame that is not being accumulated has one sample per pixel (or a short
    // temporal average), so its march stops at the pixel's footprint. An
    // accumulating one keeps the fixed, finer epsilon: its 96 samples resolve
    // the sub-pixel detail that finds.
    d[U.coneRadius] = state.fine ? -0.2 : accNow ? 0 : MOVING_CONE_RADIUS;
    // Sharpen only what the temporal filter softened.
    d[U.sharpen] = reprojecting ? TEMPORAL_SHARPEN : 0;
    // The moving-edge filter is for frames that really are single-sample. An
    // average of several jittered samples -- accumulated or reprojected -- has
    // already resolved its silhouette, and filtering that again would soften it.
    const settled = accNow && state.accumSamples > 0;
    d[U.edgeAAGain] = settled || reprojecting ? 0 : state.edgeAA;

    if (kind === 'line') {
      viewProjection(d.subarray(U.viewProj, U.viewProj + 16), state.lastCamPos, state.lastCamTarget,
                     [camUpX, camUpY, camUpZ], FOV, targets.width / targets.height);
    }
    state.gpu.device.queue.writeBuffer(state.gpu.uniformBuffer, 0, d);
  }

  // The current shape's pipelines, or null while they compile. The canvas keeps
  // showing the last frame meanwhile, and a stopped renderer draws once they land.
  function readyShape() {
    const { gpu, fractalType } = state;
    const shape = gpu.shape(fractalType);
    if (shape.raymarch) return shape;
    if (!shape.awaited) {
      shape.awaited = true;
      shape.ready.then(() => {
        if (gpu === state.gpu && !state.running) renderFrame(performance.now());
      }, (error) => {
        console.error(`[fractal-bg] ${shapeName(fractalType)} failed to compile:`, error);
      });
    }
    return null;
  }

  // ---- Single frame ----
  // Returns whether a frame was drawn.
  function renderFrame(nowMs) {
    if (state.disposed || !state.gpu?.targets) return false;
    const shape = readyShape();
    if (!shape) return false;

    // Resizing the canvas clears it, so do it only with a frame about to follow.
    if (state.refit) {
      state.refit = false;
      state.resizing = true;
      resize();
      state.resizing = false;
    }

    // Acquire the swapchain before any state advances: updateUniforms plans the
    // temporal hand-overs, and a plan must not be recorded for a frame never drawn.
    let canvasView;
    try {
      canvasView = state.context.getCurrentTexture().createView();
    } catch (e) {
      return false; // context not ready (e.g. zero-size)
    }

    updateUniforms(nowMs);

    const { gpu, temporalPlan: plan } = state;
    const { scene, depth, history, bloom, width, height } = gpu.targets;
    const { pipelines } = gpu;
    const encoder = gpu.device.createCommandEncoder();

    // One render pass: colour attachments, then whatever `draw` records.
    const pass = (attachments, draw, depthStencilAttachment) => {
      const encoded = encoder.beginRenderPass({
        depthStencilAttachment,
        colorAttachments: attachments.map(({ view, load = false }) => ({
          view, loadOp: load ? 'load' : 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0],
        })),
      });
      draw(encoded);
      encoded.end();
    };
    const fullscreen = (attachments, pipeline, group) => pass(attachments, (p) => {
      p.setPipeline(pipeline);
      p.setBindGroup(0, group);
      p.draw(3);
    });
    const copyPair = (from, to) => {
      for (const part of ['material', 'aux']) {
        encoder.copyTextureToTexture({ texture: from[part].texture }, { texture: to[part].texture }, [width, height]);
      }
    };

    // Once the average has converged the raymarch is skipped entirely and the
    // stored image re-presented, dropping idle GPU load to the post chain alone.
    const acc = accumulating(nowMs);
    const drawScene = !(acc && state.accumSamples >= ACCUM_CAP);

    // Clearance probe. Runs BEFORE any render pass: a compute pass between them
    // forces a tile-memory resolve and reload on the tile-based GPUs phones use.
    // Throttled too: it is one thread marching the estimator, so the rest of the
    // GPU waits on it, and its consumers tolerate a stale reading by design.
    const { probe } = gpu;
    const doProbe = (state.fly || state.explorer) && shape.probe && !probe.busy
                    && nowMs - state.probeAt >= PROBE_INTERVAL_MS;
    if (doProbe) {
      state.probeAt = nowMs;
      const compute = encoder.beginComputePass();
      compute.setPipeline(shape.probe);
      compute.setBindGroup(0, probe.bindGroup);
      compute.dispatchWorkgroups(1);
      compute.end();
      encoder.copyBufferToBuffer(probe.buffer, 0, probe.staging, 0, 8);
    }

    const temporalFrame = plan.mode === 'temporal';
    const read = history[state.historyIndex];        // last frame's resolve
    const write = history[1 - state.historyIndex];   // this frame's

    // Hand-overs between the two averages, before anything is drawn. Coming to
    // rest, accumulation starts from the temporal history rather than from one
    // raw sample; starting to move, the accumulated image becomes the history.
    if (plan.seedAccum) copyPair(read, scene);
    else if (plan.seedHistory) copyPair(scene, read);

    // Raymarch -> palette-independent material. While accumulating, each sample
    // is blended into the running mean in place; the first one clears.
    if (drawScene) {
      const mesh = shape.mesh ? gpu.meshFor(state.fractalType, state.shapeParamValues) : null;
      const drawMesh = (p, pipeline) => {
        p.setPipeline(pipeline);
        p.setVertexBuffer(0, mesh.vertices);
        p.setIndexBuffer(mesh.indices, 'uint32');
        p.drawIndexed(mesh.count);
      };
      const shadow = mesh && gpu.shadowMap();
      if (mesh) {
        // The light does not move, so its map lasts until the shape changes.
        const params = state.uniformData.subarray(U.shapeParams, U.shapeParams + 8);
        const holds = `${mesh.key} ${params.join()}`;
        if (shadow.drawn !== holds) {
          shadow.drawn = holds;
          pass([], (p) => {
            p.setBindGroup(0, gpu.uniformGroup);
            drawMesh(p, shape.mesh.cast);
          }, { view: shadow.view, depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 1 });
        }
      }
      const load = acc && state.accumSamples > 0;
      const weight = acc ? 1 / (state.accumSamples + 1) : 1;
      pass([{ view: scene.material.view, load }, { view: scene.aux.view, load }, depth], (p) => {
        p.setBlendConstant([weight, weight, weight, weight]);
        p.setBindGroup(0, gpu.uniformGroup);
        if (mesh) {
          drawMesh(p, shape.mesh.nearest);
          p.setBindGroup(1, shadow.group);
          drawMesh(p, shape.mesh.shade);
          // The backdrop lies at the far plane: it fills only what the mesh left.
          p.setViewport(0, 0, width, height, 1, 1);
        }
        p.setPipeline(shape.raymarch);
        p.draw(3);
        // Attractor segments are weighted-additive over the background sample.
        if (shape.line) {
          const { buffer, count } = gpu.trajectoryFor(state.fractalType);
          p.setPipeline(shape.line);
          p.setVertexBuffer(0, buffer);
          p.draw(count);
        }
      }, mesh ? {
        view: gpu.zTarget(),
        depthLoadOp: 'clear', depthStoreOp: 'discard', depthClearValue: 1,
        stencilLoadOp: 'clear', stencilStoreOp: 'discard', stencilClearValue: 0,
      } : undefined);
    }

    // Moving frames: blend this frame's jittered sample into reprojected history.
    if (temporalFrame) fullscreen([write.material, write.aux], pipelines.temporal, read.temporalGroup);

    // Bloom: resolve and prefilter into the first level, downsample the rest of
    // the chain, then add each level back into the one above, widest first.
    const source = temporalFrame ? write : scene;
    fullscreen([bloom[0]], pipelines.bloomPrefilter, source.prefilterGroup);
    for (let i = 1; i < BLOOM_LEVELS; i++) fullscreen([bloom[i]], pipelines.bloomDown, bloom[i - 1].group);
    for (let i = BLOOM_LEVELS - 1; i > 0; i--) {
      fullscreen([{ view: bloom[i - 1].view, load: true }], pipelines.bloomUp, bloom[i].group);
    }

    fullscreen([{ view: canvasView }], pipelines.composite, source.compositeGroup);
    gpu.device.queue.submit([encoder.finish()]);
    timeFrame(gpu.device, drawScene);

    if (acc && drawScene) state.accumSamples += 1;
    if (temporalFrame) state.historyIndex = 1 - state.historyIndex;
    state.temporal = {
      historyValid: temporalFrame && plan.historyValid,
      stillCount: plan.stillCount,
      // What the in-place targets hold now: an average while accumulating, a
      // lone sample otherwise (which is no use as history).
      accumHeld: acc ? state.accumSamples : 0,
    };
    state.frameCount += 1;

    // A view that is motionless but not looping (the static pose shown under
    // reduced motion, or a paused renderer) would otherwise stay one jittered
    // sample per pixel. Keep drawing until the temporal average has settled.
    if (!state.running && temporalFrame && plan.stillCount < STILL_CAP && !state.settleRaf) {
      state.settleRaf = requestAnimationFrame((settleMs) => {
        state.settleRaf = 0;
        if (!state.running) settle(settleMs);
      });
    }

    if (doProbe) issueProbeReadback(probe);
    return true;
  }

  // One more frame of a motionless view, once the GPU has room for it.
  function settle(nowMs) {
    if (state.disposed || !state.gpu) return;
    if (gpuReady()) { renderFrame(nowMs); return; }
    state.settleRaf = requestAnimationFrame((ms) => {
      state.settleRaf = 0;
      if (!state.running) settle(ms);
    });
  }

  // Read the probe result back; the logic (and why it takes the probe object
  // rather than reading state) is in probe.js.
  function issueProbeReadback(probe) {
    startProbeReadback(probe, () => probe === state.gpu?.probe, (dist, hit) => {
      state.probeDist = dist;
      state.probeHit = hit;
    }, GPUMapMode.READ);
  }

  // ---- Load ----
  // Time the frame just submitted. Its cost runs from when the GPU was free to
  // start it, so a queue of frames is not counted twice.
  function timeFrame(device, drewScene) {
    const submitted = performance.now();
    const { relief, probing } = state.load;
    const rung = state.detailRung;
    state.inFlight += 1;
    device.queue.onSubmittedWorkDone().catch(() => {}).then(() => {
      if (state.gpu?.device !== device) return;   // lost: init() started a fresh count
      const now = performance.now();
      const ms = now - Math.max(submitted, state.finishedAt);
      state.inFlight -= 1;
      state.finishedAt = now;
      state.restUntil = now + restAfter(ms, state.software);
      // Only a full frame, drawn at the size now in use, says what that size costs.
      if (!drewScene || relief !== state.load.relief || !probing !== !state.load.probing
          || rung !== state.detailRung) return;
      const { load, index } = loadSample(state.load, ms, state.qualityMode, LADDER, rung);
      if (load.relief !== relief) state.refit = true;
      state.load = load;
      applyRung(index, 'load');
      // A still picture has no loop to finish the probe, or show its result.
      if ((load.probing || state.refit) && !state.running && !state.settleRaf) settle(now);
    });
  }

  // Whether the GPU can take another frame without crowding out everything else.
  function gpuReady() {
    return state.inFlight < queueLimit(state.load.ms) && performance.now() >= state.restUntil;
  }

  // ---- Adaptive quality ----
  // The decision logic is in quality.js and is pure; this is only the plumbing
  // that hands it frame times and applies the rung it returns.
  function applyRung(index, why) {
    const i = Math.min(clampIndex(index), state.rungCap ?? TOP);
    if (i === state.detailRung) return false;
    state.detailRung = i;
    state.qualityScale = LADDER[i].scale;
    // Keep the governor's idea of the current rung in step with what is really
    // being rendered. A rung applied by anything other than the governor --
    // showcase, or a direct call -- otherwise leaves it charging frames to a
    // rung it is not on, which drove the ladder to the floor in practice.
    if (why !== 'governor' && state.gov) state.gov = govResync(state.gov, i);
    // Resolution changed, so the accumulated image is the wrong size and any
    // samples gathered at the old rung no longer describe this one.
    state.accumSamples = 0;
    resize();
    return true;
  }

  function adaptQuality(dtMs) {
    if (state.qualityMode !== 'auto' && state.qualityMode !== 'max') return;
    if (!state.gov) state.gov = planMode(state.qualityMode, state.detailRung).gov;
    if (!state.gov) return;
    // Kept for the HUD; the governor itself works in frame TIME, because the
    // budget is a time and averaging reciprocals biases towards fast frames.
    state.fpsEMA = state.fpsEMA * 0.9 + (1000 / Math.max(dtMs, 1)) * 0.1;

    state.gov = govSample(state.gov, dtMs);
    state.showcaseRung = -1;
    if (state.gov.changed) applyRung(state.gov.index, 'governor');
  }

  // Once the view has been still long enough to be a showcase rather than an
  // interaction, there is no responsiveness left to protect: a single frame may
  // take longer than usual, and the accumulator will keep refining it. This
  // is the same philosophy the progressive accumulation already follows, applied
  // to resolution and march precision as well as to sample count.
  // It shares the screen with the rest of the desktop, so not much longer.
  function considerShowcase() {
    if (state.load.relief < 1 || state.load.probing) return;
    if (state.qualityMode !== 'max' || !state.gov) return;
    if (state.showcaseRung >= 0) return;
    const want = showcaseIndex(state.gov, SHOWCASE_MS);
    state.showcaseRung = want;
    if (want > state.detailRung) applyRung(want, 'showcase');
  }

  // ---- Render loop ----
  function loop(nowMs) {
    if (!state.running || state.disposed) return;
    if (!gpuReady()) {
      state.rested = true;
      state.rafId = requestAnimationFrame(loop);
      return;
    }
    const { rested } = state;
    state.rested = false;

    const dt = state.lastFrameTime ? nowMs - state.lastFrameTime : 16.7;
    state.lastFrameTime = nowMs;
    state.frameDt = dt;

    const acc = accumulating(nowMs);
    const rm = reducedMotion();
    // Colour cycling is independent of geometry motion. Reduced-motion keeps
    // autonomous animation still, while moving the speed slider explicitly
    // opts colour motion back in.
    if (colorCycleMotionAllowed(rm, state.colorCycleExplicit)) {
      state.colorPhase += (dt / 1000) * state.colorCycle;
    }
    state.pulsePhase = (state.pulsePhase + (dt / 1000) * state.pulse) % 1;
    if (state.sound && state.pointers.size === 0) {
      const turn = (dt / 1000) * 0.5 * state.sound.spin * (state.orbit.dyaw < 0 ? -1 : 1);
      state.orbit.yaw += turn;
      state.orbit.tyaw += turn;
    }
    // Geometry/parallax remain governed by reduced-motion exactly as before.
    if (!rm && !acc) {
      state.animTime += dt / 1000;
      if (state.autoOrbit) state.driftTime += dt / 1000;
      state.paramPhase = (state.paramPhase + paramRate() * dt / 1000) % 1;
      state.parallax.x += (state.parallax.tx - state.parallax.x) * 0.05;
      state.parallax.y += (state.parallax.ty - state.parallax.y) * 0.05;
    }

    // A still view: spend the headroom on the picture rather than on frames.
    if (acc) considerShowcase();
    const drawn = renderFrame(nowMs);
    // Accumulating frames are deliberately not sampled: a converged one skips
    // the raymarch entirely, so its cost says nothing about interactive speed.
    // Nor is the wait for a shape's pipelines, or the first frame after it.
    // While relief is in force resolution is load.js's business; and a frame that
    // was held back is judged by its cost, not by the pause before it.
    if (drawn && !acc && !state.load.probing && state.load.relief === 1) {
      adaptQuality(rested ? Math.max(state.load.ms, BUDGET_MS) : dt);
    } else if (drawn) {
      state.fpsEMA = state.fpsEMA * 0.9 + (1000 / Math.max(dt, 1)) * 0.1;
    }
    if (!drawn) state.lastFrameTime = 0;
    state.rafId = requestAnimationFrame(loop);
  }

  // ---- Lifecycle ----
  function start() {
    if (state.running || state.disposed) return;
    // Under reduced-motion we normally render a single static pose. Keep the
    // loop alive for interactive navigation, or when the user explicitly asks
    // the colour-speed slider for a non-zero animation rate.
    if (!colorCycleNeedsLoop(
      reducedMotion(), state.controls, state.colorCycleExplicit || state.pulse > 0 || !!state.sound,
      Math.max(state.colorCycle, state.pulse, state.sound ? 1 : 0))) {
      renderFrame(performance.now());
      return;
    }
    state.running = true;
    state.lastFrameTime = 0;
    state.rafId = requestAnimationFrame(loop);
  }

  // A reduced-motion landing page may be sitting on its one static frame. Re-evaluate
  // the loop: positive rates animate, zero goes back to sleeping after presenting the
  // current phase once.
  function colorMotionChanged() {
    if (reducedMotion() && !state.controls) {
      stop();
      updateRunning();
    } else if (!state.running) {
      renderFrame(performance.now());
    }
  }

  function stop() {
    state.running = false;
    if (state.rafId) cancelAnimationFrame(state.rafId);
    state.rafId = 0;
  }

  // ---- Visibility / intersection gating ----
  let isVisible = true;
  let isIntersecting = true;
  let paused = false;        // asked for; coming back to the tab does not undo it

  function updateRunning() {
    const shouldRun = isVisible && isIntersecting && !paused && !state.posing && !state.disposed;
    if (shouldRun) start();
    else stop();
  }

  function onVisibility() {
    isVisible = document.visibilityState === 'visible';
    updateRunning();
  }

  const io = 'IntersectionObserver' in window
    ? new IntersectionObserver((entries) => {
        for (const e of entries) isIntersecting = e.isIntersecting;
        updateRunning();
      }, { threshold: 0 })
    : null;

  const ro = 'ResizeObserver' in window
    ? new ResizeObserver(() => resize())
    : null;

  function onParallaxMove(e) {
    if (reducedMotion()) return;
    const nx = (e.clientX / window.innerWidth) * 2 - 1;
    const ny = (e.clientY / window.innerHeight) * 2 - 1;
    state.parallax.tx = nx;
    state.parallax.ty = ny;
  }

  function onReducedMotionChange() {
    // Re-evaluate loop behavior when the user toggles the preference.
    stop();
    updateRunning();
    if (reducedMotion() && !state.controls) renderFrame(performance.now());
  }

  // ---- Navigation: drag to orbit, pinch / wheel to zoom ----
  // Distance bounds are relative to the model's framing radius. The inner bound
  // is a numerical floor rather than a usability one: with the target pinned to
  // a surface, closing in stays crisp all the way down, and the approach is
  // asymptotic so it never actually arrives.
  const DIST_MIN_F = 1e-4;
  const DIST_MAX_F = 14.0;
  const TAP_MOVE = 10;     // px of movement that disqualifies a tap
  // Release velocity is measured over a short real-time gesture window in
  // camera.js. That makes a 1000Hz mouse, coalesced desktop events and a 60Hz
  // touchscreen describe the same physical throw.
  const FLICK_RELEASE_GRACE_MS = 120;  // pause longer than this kills the throw

  function clampDist(d) {
    const baseR = CAM_RADIUS[state.fractalType] ?? 2.55;
    return Math.max(baseR * DIST_MIN_F, Math.min(baseR * DIST_MAX_F, d));
  }

  // Unit vector target -> eye for the current orbit angles.
  function orbitDir(o) {
    return orbitBasis(o.yaw, o.pitch).dir;
  }

  function gestureTime(e) {
    const t = Number(e && e.timeStamp);
    // PointerEvent.timeStamp shares performance.now()'s monotonic clock in
    // modern browsers. Fall back for older WebViews that expose a non-finite one.
    return Number.isFinite(t) ? t : performance.now();
  }

  function appendFlickSamples(e) {
    if (!e || state.fly) return;
    let events = [];
    try {
      if (typeof e.getCoalescedEvents === 'function') events = e.getCoalescedEvents() || [];
    } catch (_) {}
    if (!events.length) events = [e];

    for (const q of events) {
      const sample = { x: q.clientX, y: q.clientY, t: gestureTime(q) };
      const last = state.orbit.flickSamples[state.orbit.flickSamples.length - 1];
      if (!last || sample.t > last.t || sample.x !== last.x || sample.y !== last.y) {
        state.orbit.flickSamples.push(sample);
      }
    }
    const last = state.orbit.flickSamples[state.orbit.flickSamples.length - 1];
    if (!last) return;
    const cutoff = last.t - FLICK_WINDOW_MS * 2;
    while (state.orbit.flickSamples.length > 2
        && state.orbit.flickSamples[1].t < cutoff) {
      state.orbit.flickSamples.shift();
    }
  }

  function orbitPointerScale() {
    const k = 3.2 / Math.max(300, Math.min(window.innerWidth, window.innerHeight));
    const baseR = CAM_RADIUS[state.fractalType] ?? 2.55;
    return k * orbitDragScale(state.orbit.dist / baseR, state.orbit.pinned);
  }

  function updateFlickVelocity() {
    const [vyaw, vpitch] = flickVelocity(state.orbit.flickSamples, orbitPointerScale());
    state.orbit.vyaw = vyaw;
    state.orbit.vpitch = vpitch;
    return Math.hypot(vyaw, vpitch);
  }

  // Move the pivot onto the surface straight ahead, using the distance the GPU
  // probe last measured along the centre ray.
  //
  // Without this, zoom slides the eye towards a target parked at the origin --
  // the model's centroid -- so closing in far enough pushes the eye through the
  // surface and into the interior, where the frame washes out. Re-pinning makes
  // zoom dolly towards whatever is being looked at instead, approaching it
  // asymptotically and never crossing it.
  //
  // The eye does not move: only the pivot slides forward along the view ray to
  // land on the surface, and the distance shrinks to match.
  function repinOrbitTarget() {
    const hit = state.probeHit;
    if (!(hit > 0) || !Number.isFinite(hit)) return false;
    const o = state.orbit;
    const dir = orbitDir(o);
    const slide = o.dist - hit;
    o.target[0] += dir[0] * slide;
    o.target[1] += dir[1] * slide;
    o.target[2] += dir[2] * slide;
    o.dist = hit;
    o.pinned = true;
    return true;
  }

  // Zoom by a factor. Closing in re-pins first so the dolly runs towards the
  // surface; pulling back just grows the distance from the current pivot.
  function applyZoom(factor) {
    if (factor < 1) repinOrbitTarget();
    state.orbit.dist = clampDist(state.orbit.dist * factor);
  }

  function pinchDistance() {
    const pts = [...state.pointers.values()];
    if (pts.length < 2) return 0;
    return Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
  }

  // Accumulate only when the view is genuinely still: interactive modes only,
  // no input for a moment, no keys held, and animation frozen (the estimators
  // move over time, and averaging a moving image just smears it).
  // Is the orbit view still drifting from its last movement?
  function orbitDrifting() {
    return state.explorer && !state.fly
           && (state.orbit.dyaw !== 0 || state.orbit.dpitch !== 0);
  }

  // How fast the shape is changing by itself (4D spin), in turns per second.
  function paramRate() {
    const driven = drivenParam(shapeName(state.fractalType));
    return driven ? state.shapeParamValues[driven.rate] : 0;
  }

  function accumulating(nowMs) {
    if (state.posing) return true;
    if (state.travel || state.sound?.presence > 0.02 || state.fractalType === FRACTAL_IDS.cosmicweb) return false;
    if (paramRate() !== 0 && !reducedMotion()) return false;
    if (!state.accumOn || !state.controls) return false;
    if (state.keys.size > 0) return false;
    if (state.pointers.size > 0) return false;
    // A drifting camera can never settle, and averaging a moving image just
    // smears it. So the two are exclusive by construction: the view drifts
    // until it is stopped, and stopping it is what lets the image converge.
    if (orbitDrifting()) return false;
    return nowMs - state.lastInteract > ACCUM_IDLE_MS;
  }

  // Holds the view still, centred, at no less than `rung`, while `work` draws it; then
  // puts everything back as it was. Resolves to what `work` returns.
  // size: the canvas's size meanwhile, if not the screen's; the rung is then taken as given.
  async function pose(rung, work, size = null) {
    const { detailRung } = state, { yaw } = state.orbit, phases = [state.colorPhase, state.pulsePhase, state.paramPhase];
    state.posing = true;
    stop();
    try {
      // A GPU that is being spared gets no extra work.
      state.poseSize = size;
      if (state.load.relief === 1) applyRung(size ? rung : Math.max(detailRung, rung), 'picture');
      if (size) resize();
      return await work();
    } finally {
      state.posing = false;
      state.poseSize = null;
      state.orbit.yaw = yaw;
      [state.colorPhase, state.pulsePhase, state.paramPhase] = phases;
      if (!state.disposed && state.gpu) {
        if (!applyRung(detailRung, 'picture') && size) resize();
        state.accumSamples = 0;
        state.temporal = { historyValid: false, stillCount: 0, accumHeld: 0 };
        renderFrame(performance.now());
        updateRunning();
      }
    }
  }
  const nextFrame = () => new Promise((next) => { requestAnimationFrame(next); });
  // Draws `samples` of one moment and averages them. False if the GPU was lost.
  async function average(samples, until = Infinity) {
    state.accumSamples = 0;
    state.temporal.historyValid = false;
    for (let drawn = false; ;) {
      while (gpuReady()) {
        drawn = renderFrame(performance.now()) || drawn;
        if (drawn && (state.accumSamples >= samples || performance.now() > until)) return true;
      }
      await nextFrame();
      if (state.disposed || !state.gpu) return false;
    }
  }

  // A picture of this moment as a PNG, pulse and all, averaged over many samples.
  // The canvas shows it being made, so `cover`, a 2D canvas laid over it, is given the
  // view as it was. Resolves to a Blob, or null if there was nothing to draw.
  const PICTURE_SAMPLES = 48, PICTURE_MS = 6000;
  // size and samples: for a poster, larger than the screen and with all the time it takes.
  async function picture(cover, { size = null, samples = PICTURE_SAMPLES } = {}) {
    if (state.posing || state.disposed || !state.gpu) return null;
    await state.gpu.shape(state.fractalType).ready;
    if (state.posing || !renderFrame(performance.now())) return null;
    if (cover) {
      cover.width = canvas.width; cover.height = canvas.height;
      cover.getContext('2d').drawImage(canvas, 0, 0);
      cover.hidden = false;
    }
    try {
      state.fine = !!size;
      return await pose(PRESET_RUNG.high, async () => {
        if (!await average(samples, size ? Infinity : performance.now() + PICTURE_MS)) return null;
        // Read back in the same task as a draw: a WebGPU canvas is blank after that.
        if (!renderFrame(performance.now())) return null;
        return new Promise((done) => { canvas.toBlob(done, 'image/png'); });
      }, size);
    } finally {
      state.fine = false;
      if (cover) cover.hidden = true;
    }
  }

  // Draws a clip that starts from this moment and comes back to it: one turn of the
  // shape, with the colours, the pulse and any change of shape each coming round a whole
  // number of times. onFrame(k, total) is called with frame k on the canvas, and must
  // copy it before awaiting. Resolves to whether it got to the end.
  // `size` is that of the frames: drawn no larger than they will be kept.
  async function film({ seconds, fps, size, onFrame, signal }) {
    if (state.posing || state.disposed || !state.gpu) return false;
    await state.gpu.shape(state.fractalType).ready;
    if (state.posing) return false;
    const total = seconds * fps, { yaw, dyaw } = state.orbit, way = dyaw < 0 ? -1 : 1;
    const { colorPhase, pulsePhase, paramPhase } = state;
    const shifts = rounds(state.colorCycle, seconds), waves = rounds(state.pulse, seconds), changes = rounds(paramRate(), seconds);
    // A palette made of waves of different lengths does not repeat: it goes out and back.
    const repeats = state.paletteRamp || state.palette.c.every((c) => Number.isInteger(c));
    const moment = (t) => {
      state.orbit.yaw = yaw + way * 2 * Math.PI * t;
      state.colorPhase = colorPhase + shifts * (repeats ? t : (1 - Math.cos(2 * Math.PI * t)) / 2);
      state.pulsePhase = (pulsePhase + waves * t) % 1;
      state.paramPhase = (paramPhase + changes * t) % 1;
    };
    // The GPU can be taken away for a moment, more so when it is worked hard. The page
    // gets it back by itself: wait for that, and go on from the same frame, more gently.
    let samples = 6, losses = 0;
    const draw = async () => {
      while (!await average(samples)) {
        if (++losses > 3) return false;
        const until = performance.now() + 20000;
        while (!state.gpu) {
          if (state.disposed || signal?.aborted || performance.now() > until) return false;
          await nextFrame();
        }
        samples = 1;
        applyRung(PRESET_RUNG.medium, 'picture');
      }
      return true;
    };
    return pose(PRESET_RUNG.high, async () => {
      // Time a few samples, to see how many each frame can have.
      const start = performance.now();
      if (!await draw()) return false;
      if (!losses) samples = Math.max(1, Math.min(4, Math.floor(90 / ((performance.now() - start) / 6))));
      for (let k = 0; k < total; k++) {
        if (signal?.aborted) return false;
        moment(k / total);
        if (!await draw()) return false;
        await onFrame(k, total);
        await nextFrame();
      }
      return true;
    }, size);
  }

  function resetAccum() {
    state.accumSamples = 0;
    state.lastInteract = performance.now();
  }

  function nudgeRender() {
    // If the loop isn't spinning (e.g. reduced-motion static), draw one frame.
    // One at a time: a drag sends events faster than a slow GPU can draw them.
    if (!state.running && !state.settleRaf) settle(performance.now());
  }

  function onPointerDown(e) {
    if (!state.controls) return;
    try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
    const now = performance.now();
    state.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, t: gestureTime(e) });
    state.lastInteract = now;
    state.accumSamples = 0;
    if (state.pointers.size === 1) {
      // Begin a fresh gesture; remember where, to distinguish tap from drag.
      state.gestureMoved = false;
      state.gestureMulti = false;
      state.tapStart = { x: e.clientX, y: e.clientY };
      if (!state.fly) {
        // Grabbing a spinning object catches it immediately. New momentum will
        // be sampled from this gesture and released only when the pointer lifts.
        state.orbit.vyaw = 0; state.orbit.vpitch = 0; state.orbit.flickAt = 0;
        state.orbit.flickSamples = [];
        appendFlickSamples(e);
      }
    }
    if (state.pointers.size >= 2) {
      if (!state.fly) {
        state.orbit.vyaw = 0; state.orbit.vpitch = 0; state.orbit.flickAt = 0;
        state.orbit.flickSamples = [];
      }
      // A second finger means this is a pinch, never a tap. Re-baseline the
      // separation on every touch down: which two pointers pinchDistance()
      // measures can change as fingers land, and carrying a stale baseline
      // across that would read as one enormous spread.
      state.gestureMulti = true;
      state.pinchDist0 = pinchDistance();
    }
  }

  function onPointerMove(e) {
    if (!state.controls || !state.pointers.has(e.pointerId)) return;
    const prev = state.pointers.get(e.pointerId);
    const now = performance.now();
    const dx = e.clientX - prev.x;
    const dy = e.clientY - prev.y;
    state.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, t: gestureTime(e) });
    if (state.pointers.size === 1 && !state.fly) appendFlickSamples(e);
    state.lastInteract = now;
    state.accumSamples = 0;

    const k = 3.2 / Math.max(300, Math.min(window.innerWidth, window.innerHeight));

    if (state.pointers.size >= 2) {
      // Both gestures are integrated from the CHANGE in finger separation since
      // the previous event, not from the separation the gesture started at.
      // Each step is then relative to where the camera actually is, which is
      // what makes them compose with re-pinning and with proximity scaling.
      const sep = pinchDistance();
      const baseR = CAM_RADIUS[state.fractalType] ?? 2.55;
      if (state.pinchDist0 > 0 && sep > 0) {
        if (state.fly) {
          // Two fingers: spread to move forward, pinch to back up. Zoom is
          // meaningless when the camera is already free to travel.
          dollyFlyCamera(state.flyCam, pinchDollyDistance(
            usableClearance(state.probeDist, baseR), sep - state.pinchDist0));
        } else {
          // Pinch: fingers apart -> zoom in (smaller radius).
          applyZoom(pinchZoomFactor(state.pinchDist0, sep));
        }
      }
      if (sep > 0) state.pinchDist0 = sep;
    } else if (state.fly) {
      // Single-pointer drag: aim. Drag right looks right, drag down looks down.
      aimFlyCamera(state.flyCam, dx * k, -dy * k);
      if (state.tapStart &&
          Math.hypot(e.clientX - state.tapStart.x, e.clientY - state.tapStart.y) > TAP_MOVE) {
        state.gestureMoved = true;
      }
    } else {
      // Single-pointer drag: orbit. Scaled by viewport so it feels consistent,
      // and by zoom so it stays gentle up close -- a fixed angular rate whips
      // the view once the camera is near the surface.
      const ok = orbitPointerScale();
      state.orbit.tyaw += dx * ok;
      state.orbit.tpitch += dy * ok;
      // Estimate the gesture over a short TIME window. This deliberately uses
      // coalesced samples and later also pointerup, so high-poll mice do not
      // produce a stream of tiny velocities that vanish at release.
      const speed = updateFlickVelocity();
      if (dx || dy) {
        if (speed > 0) {
          state.orbit.dyaw = state.orbit.vyaw;
          state.orbit.dpitch = state.orbit.vpitch;
        }
        state.orbit.flickAt = now;
      }
      if (state.tapStart &&
          Math.hypot(e.clientX - state.tapStart.x, e.clientY - state.tapStart.y) > TAP_MOVE) {
        state.gestureMoved = true;
      }
    }
    nudgeRender();
  }

  function onPointerUp(e) {
    if (!state.pointers.has(e.pointerId)) return;
    const now = performance.now();
    const cancelled = e.type === 'pointercancel';
    try { canvas.releasePointerCapture(e.pointerId); } catch (_) {}
    if (!state.fly && state.pointers.size === 1) {
      const prev = state.pointers.get(e.pointerId);
      appendFlickSamples(e);
      const speed = updateFlickVelocity();
      if (prev && (e.clientX !== prev.x || e.clientY !== prev.y)) {
        if (speed > 0) {
          state.orbit.dyaw = state.orbit.vyaw;
          state.orbit.dpitch = state.orbit.vpitch;
        }
        state.orbit.flickAt = now;
      }
    }
    state.pointers.delete(e.pointerId);
    state.lastInteract = now;

    if (state.pointers.size >= 2) {
      // Still a pinch, but on a different pair of fingers. Same reason as on
      // pointer down: re-baseline rather than measure against the pair that
      // just changed.
      state.pinchDist0 = pinchDistance();
    } else if (state.pointers.size === 1) {
      // Dropped from a pinch to one finger: continuing as a drag, not a tap.
      state.gestureMoved = true;
      const remaining = [...state.pointers.values()][0];
      state.pointers.set([...state.pointers.keys()][0], { ...remaining, t: now });
      state.tapStart = { x: remaining.x, y: remaining.y };
      if (!state.fly) {
        // A pinch transitioning back to one finger starts a fresh throw sample.
        state.orbit.vyaw = 0; state.orbit.vpitch = 0; state.orbit.flickAt = 0;
        state.orbit.flickSamples = [{ x: remaining.x, y: remaining.y, t: gestureTime(e) }];
      }
    } else if (state.pointers.size === 0) {
      if (!state.fly) {
        // Releasing immediately after motion launches the sampled velocity. If
        // the user paused before lifting (or the OS cancelled the gesture), the
        // throw is suppressed while the existing subtle drift direction remains.
        const recent = state.orbit.flickAt > 0
          && now - state.orbit.flickAt <= FLICK_RELEASE_GRACE_MS;
        if (cancelled || !recent) {
          state.orbit.vyaw = 0; state.orbit.vpitch = 0;
        }
      }
      // Gesture fully ended. A clean single-finger tap (no movement, no pinch)
      // counts toward the double-tap — a pinch release never does.
      if (state.controls && !state.gestureMoved && !state.gestureMulti) {
        const now = performance.now();
        if (now - state.tapTime < 320) {
          // Freeze where you are, rather than recentre. The point of the
          // gesture is to hold the view you have found; recentring throws it
          // away, which is the opposite of what stopping is for. Reset stays
          // available as resetView() and as the demo's Reset view button.
          //
          // Fly mode has no drift to stop, so there the gesture still recentres.
          if (state.fly) resetView(); else freezeView();
          state.tapTime = 0;
        } else { state.tapTime = now; }
      }
      state.gestureMulti = false;
    }
  }

  function onWheel(e) {
    if (!state.controls) return;
    resetAccum();
    e.preventDefault();
    if (state.fly) {
      // Wheel trims travel speed; there is nothing to zoom towards in flight.
      scaleFlySpeed(state.flyCam, e.deltaY > 0 ? 0.87 : 1.15);
    } else {
      applyZoom(e.deltaY > 0 ? 1.1 : 0.9);
    }
    state.lastInteract = performance.now();
    nudgeRender();
  }

  // ---- Init / re-init ----
  async function init() {
    const device = await acquireDevice();
    state.pendingDevice = device;
    // When this device came up, so a later loss can tell a fresh incident from
    // the continuation of a failing burst.
    state._deviceUpAt = performance.now();

    // Device-lost handling: try one re-init, then fall back.
    device.lost.then((info) => {
      if (state.disposed) return;
      // 'destroyed' reason means we tore it down intentionally.
      if (info.reason === 'destroyed') return;
      console.warn('[fractal-bg] device lost:', info.message);
      // A loss is usually transient and re-initialising recovers it. Only a
      // BURST of losses is fatal: a device that ran for a while before failing
      // starts a fresh count, so one bad moment hours into a session is not
      // treated as the continuation of an earlier one.
      const aliveMs = performance.now() - (state._deviceUpAt || 0);
      const plan = planDeviceLoss(state._reinits || 0, aliveMs);
      state._reinits = plan.attempts;
      if (plan.retry) {
        reinit();
      } else {
        opts.onUnsupported(
          `WebGPU device lost ${plan.attempts} times in quick succession`);
        destroy();
      }
    });

    state.context = canvas.getContext('webgpu');
    state.format = navigator.gpu.getPreferredCanvasFormat();
    // Pick starting quality tier.
    // Same decision the selector makes, from the same function: init used to
    // have its own copy that only recognised 'auto', so quality:'max' at
    // construction behaved differently from choosing Max later.
    {
      const plan = planMode(state.qualityMode, pickAutoRung());
      state.detailRung = plan.rung;
      state.gov = plan.gov;
      state.qualityScale = LADDER[plan.rung].scale;
    }

    const gpu = new GpuResources(device, state.format);
    await Promise.all([gpu.createSharedPipelines(), gpu.shape(state.fractalType).ready]);
    // Destroyed, or lost again and superseded, while the shaders compiled.
    if (state.disposed || state.pendingDevice !== device) { gpu.destroy(); return; }
    state.gpu = gpu;
    state.load = loadInit();
    state.inFlight = 0;
    state.restUntil = 0;
    configureContext();
    resize();
  }

  async function reinit() {
    try {
      stop();
      state.gpu = null;   // everything on it died with the device
      await init();
      updateRunning();
    } catch (e) {
      opts.onUnsupported('WebGPU re-init failed: ' + e.message);
      destroy();
    }
  }

  // Where to START before any frame has been measured. Only a guess: the
  // governor replaces it with evidence within a second or two either way.
  function pickAutoRung() {
    const px = window.innerWidth * (window.devicePixelRatio || 1);
    if (coarsePointer || px < 900) return 1;
    if (px < 1700) return 3;
    return 4;
  }

  // ---- Destroy ----
  function destroy() {
    if (state.disposed) return;
    state.disposed = true;
    stop();
    if (state.settleRaf) cancelAnimationFrame(state.settleRaf);
    state.settleRaf = 0;
    if (io) io.disconnect();
    if (ro) ro.disconnect();
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('pointermove', onParallaxMove);
    removeMQListener(reducedMotionMQ, onReducedMotionChange);
    canvas.removeEventListener('pointerdown', onPointerDown);
    canvas.removeEventListener('pointermove', onPointerMove);
    canvas.removeEventListener('pointerup', onPointerUp);
    canvas.removeEventListener('pointercancel', onPointerUp);
    canvas.removeEventListener('wheel', onWheel);
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('blur', onBlur);
    state.gpu?.destroy();
    state.gpu = null;
  }

  function configureContext() {
    state.context.configure({
      device: state.gpu.device,
      format: state.format,
      // Transparent over the page, or an opaque viewer.
      alphaMode: state.transparent ? 'premultiplied' : 'opaque',
    });
  }

  function applyTransparent(v) {
    state.transparent = !!v;
    if (state.gpu) configureContext();
    if (!state.running) renderFrame(performance.now());
  }

  // ---- Fly-through keyboard ------------------------------------------------
  // Only WASD/QE plus the modifiers; everything else falls through so the page
  // stays usable. Ignored while the user is typing into a field.
  const FLY_KEYS = {
    KeyW: 'w', KeyA: 'a', KeyS: 's', KeyD: 'd', KeyQ: 'q', KeyE: 'e',
    ArrowUp: 'w', ArrowDown: 's', ArrowLeft: 'a', ArrowRight: 'd',
    PageUp: 'e', PageDown: 'q',
  };

  function typingTarget(e) {
    const el = e.target;
    if (!el || el === document.body || el === canvas) return false;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
  }

  function onKeyDown(e) {
    if (!state.fly || typingTarget(e)) return;
    const k = FLY_KEYS[e.code];
    if (k) {
      state.keys.add(k);
      resetAccum();
      e.preventDefault();     // arrows and PageUp/Down would scroll the page
    }
    if (e.shiftKey) state.keys.add('shift');
    if (e.altKey) state.keys.add('alt');
    if (k) nudgeRender();
  }

  function onKeyUp(e) {
    const k = FLY_KEYS[e.code];
    if (k) state.keys.delete(k);
    if (!e.shiftKey) state.keys.delete('shift');
    if (!e.altKey) state.keys.delete('alt');
  }

  // Held keys would otherwise stick down while the tab is in the background.
  function onBlur() { state.keys.clear(); }

  // Camera mode changes only who owns navigation. Presentation remains
  // unchanged so entering Shape Explorer cannot alter the apparent palette by
  // switching the canvas from transparent-over-page compositing to opaque.
  // Fly and Explorer are mutually exclusive; deriving controls from the flags
  // here keeps their input lifecycle in one place.
  function applyCameraMode() {
    const interactive = state.fly || state.explorer;
    applyControls(interactive);
    state.accumSamples = 0;
  }

  // Enable/disable drag/pinch/wheel navigation.
  function applyControls(on) {
    state.controls = !!on;
    canvas.style.pointerEvents = on ? 'auto' : 'none';
    canvas.style.touchAction = on ? 'none' : '';
    if (!on) state.pointers.clear();
    updateRunning();
    nudgeRender();
  }

  /**
   * Stop the view exactly where it is, keeping the angles, pivot and distance.
   *
   * Clearing the drift direction leaves the momentum with nothing to settle
   * onto, so it decays to a genuine halt. The target angles are pulled onto the
   * eased ones in the same move: the easing spring is mid-flight towards a
   * target the drift has been advancing, and leaving that gap in place would
   * let the view glide on for another half second after being told to stop.
   */
  function freezeView() {
    const o = state.orbit;
    o.tyaw = o.yaw; o.tpitch = o.pitch;
    o.vyaw = 0; o.vpitch = 0; o.dyaw = 0; o.dpitch = 0; o.flickAt = 0; o.flickSamples = [];
    state.accumSamples = 0;
    state.lastInteract = performance.now();
    nudgeRender();
  }

  function adoptCurrentViewAsOrbit() {
    const pose = orbitPoseFromView(state.lastCamPos, state.lastCamTarget);
    if (!pose) return false;

    const o = state.orbit;
    o.yaw = pose.yaw; o.tyaw = pose.yaw;
    o.pitch = pose.pitch; o.tpitch = pose.pitch;
    o.target[0] = state.lastCamTarget[0];
    o.target[1] = state.lastCamTarget[1];
    o.target[2] = state.lastCamTarget[2];
    o.dist = clampDist(pose.dist);
    o.pinned = false;

    // Continue the landing camera's instantaneous angular motion. Explorer's
    // normal momentum law takes over from here, so it begins at the same rate
    // and then naturally settles towards its subtle drift floor.
    const vyaw = Number(state.backgroundOrbitRate[0]) || 0;
    const vpitch = Number(state.backgroundOrbitRate[1]) || 0;
    o.vyaw = vyaw; o.vpitch = vpitch;
    if (Math.hypot(vyaw, vpitch) > 1e-6) {
      o.dyaw = vyaw; o.dpitch = vpitch;
    } else {
      o.dyaw = 0; o.dpitch = 0;
    }
    o.flickAt = 0;
    o.flickSamples = [];
    state.probeHit = -1;
    state.accumSamples = 0;
    state.lastInteract = performance.now();
    return true;
  }

  // Set a view with no motion of its own turning, if it has been asked to.
  function keepTurning() {
    const o = state.orbit;
    if (state.turnRate <= 0 || (reducedMotion() && !state.turnAsked) || o.dyaw !== 0 || o.dpitch !== 0) return;
    // Tumbling a little: a shape that is round about the upright axis would not be seen
    // to turn on it.
    o.dyaw = 0.9; o.dpitch = 0.44;
  }

  function resetView() {
    const o = state.orbit;
    // Clearing the drift direction as well as the velocity is what makes this
    // the only full stop: with no direction to settle onto, momentum decays to
    // nothing and the view holds still (and can then converge).
    o.tyaw = 0.6; o.tpitch = 0.35;
    o.vyaw = 0; o.vpitch = 0; o.dyaw = 0; o.dpitch = 0; o.flickAt = 0; o.flickSamples = [];
    o.target[0] = 0; o.target[1] = 0; o.target[2] = 0;
    o.dist = CAM_RADIUS[state.fractalType] ?? 2.55;
    o.pinned = false;
    state.probeHit = -1;
    state.accumSamples = 0;
    if (state.fly) placeFlyCamera(false);
    keepTurning();
    state.lastInteract = performance.now();
    nudgeRender();
  }

  // Drop the free camera at the model's orbit distance, facing the origin, so
  // entering fly mode starts from a framing the viewer already recognises.
  function placeFlyCamera(continueFromCurrent) {
    const r = state.orbit.dist;
    const c = state.lastCamPos;
    const len = Math.hypot(c[0], c[1], c[2]);
    // Entering fly mode continues from wherever the orbit camera was, so the
    // transition is seamless. Switching models does not: world scales differ by
    // more than 2x across the catalog, and keeping the old position would drop
    // the camera inside the larger ones.
    const p = (continueFromCurrent && len > 1e-3) ? [c[0], c[1], c[2]] : [0, 0, r];
    state.flyCam = makeFlyCamera(p);
    state.keys.clear();
  }

  // matchMedia listener compat (older Safari uses addListener).
  function addMQListener(mq, fn) {
    if (mq.addEventListener) mq.addEventListener('change', fn);
    else if (mq.addListener) mq.addListener(fn);
  }
  function removeMQListener(mq, fn) {
    if (mq.removeEventListener) mq.removeEventListener('change', fn);
    else if (mq.removeListener) mq.removeListener(fn);
  }

  // ---- Boot ----
  try {
    await init();
  } catch (e) {
    console.warn('[fractal-bg] init failed:', e);
    opts.onUnsupported(e.message || String(e));
    return null;
  }

  // Wire observers/listeners after successful init.
  if (io) io.observe(canvas);
  if (ro) ro.observe(canvas);
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('pointermove', onParallaxMove, { passive: true });
  addMQListener(reducedMotionMQ, onReducedMotionChange);

  // Navigation listeners live on the canvas; they no-op unless controls are on.
  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerUp);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);

  isVisible = document.visibilityState === 'visible';
  updateRunning();

  // ---- Public handle ----
  return {
    // Resolves once the current shape's shaders are compiled. Nothing needs to
    // wait for it: the last frame stays up and the new shape appears when ready.
    whenReady() { return state.gpu ? state.gpu.shape(state.fractalType).ready : Promise.resolve(); },
    // Shows the shape `far` times further off, x and y half-heights of the screen from the
    // middle, and turned by `turn`, without disturbing the view it will come back to.
    setTravel({ far = 1, x = 0, y = 0, turn = 0 } = {}) {
      const home = far === 1 && !x && !y && !turn;
      if (home && !state.travel) return;
      state.travel = home ? null : { far, x, y, turn };
      state.accumSamples = 0;
    },
    // Copies the view as it is now to a 2D canvas. False if there is nothing to copy.
    copyTo(into) {
      if (state.posing || !renderFrame(performance.now())) return false;
      into.width = canvas.width;
      into.height = canvas.height;
      // In the same task as the draw: a WebGPU canvas is blank after that.
      into.getContext('2d').drawImage(canvas, 0, 0);
      return true;
    },
    // Raise the picture by a share of the canvas height, clear of something laid over
    // its foot. A lens shift: the shape keeps its size and perspective.
    setViewShift(share) {
      const shift = Math.min(0.5, Math.max(0, Number(share) || 0)) * 2;
      if (shift === state.viewShift) return;
      state.viewShift = shift;
      state.temporal.historyValid = false;
      state.accumSamples = 0;
      if (!state.running && state.gpu) renderFrame(performance.now());
    },
    picture,
    film,
    // Compile a shape's shaders ahead of time, so that switching to it is quick.
    prepareFractal(name) { if (state.gpu && name in FRACTAL_IDS) state.gpu.shape(FRACTAL_IDS[name]).ready.catch(() => {}); },
    setFractal(name) {
      if (name in FRACTAL_IDS) {
        const prevR = CAM_RADIUS[state.fractalType] ?? 2.55;
        if (state.fractalType !== FRACTAL_IDS[name]) {
          state.fractalType = FRACTAL_IDS[name];
          state.load = loadShapeChanged(state.load);
          state.refit = true;
        }
        // Carry the viewer's zoom across as a RATIO, not as an absolute
        // distance. Each estimator lives at a different world scale -- that is
        // what CAM_RADIUS is for -- so keeping the raw distance means arriving
        // at a model framed by the previous one's size. Switching to the Barth
        // sextic, the largest here at clip radius 2.0, from the default 2.55
        // used to land the camera among its spikes.
        const nextR = CAM_RADIUS[state.fractalType] ?? 2.55;
        state.orbit.dist = clampDist(state.orbit.dist * (nextR / prevR));
        // The pivot described a surface that no longer exists.
        state.orbit.target[0] = 0;
        state.orbit.target[1] = 0;
        state.orbit.target[2] = 0;
        state.orbit.pinned = false;
        // Reframe the free camera for the new model's world scale.
        state.probeDist = Infinity;
        state.probeHit = -1;
        state.accumSamples = 0;
        // Each shape owns its own parameters, so a shape change resets them to
        // that shape's defaults rather than carrying numbers across.
        state.shapeParamValues = defaultsFor(name);
        state.paramPhase = 0;
        state.shapeParamsPacked = packParams(name, state.shapeParamValues);
        if (state.fly) placeFlyCamera(false);
        // The old shape's image is no history for the new one.
        state.temporal.historyValid = false;
        if (!state.running) renderFrame(performance.now());
      }
    },
    /**
     * Post-chain image adjustments. Accepts any subset of
     * {exposure, contrast, saturation, hue}; hue is in turns, 0..1.
     * Like the colour cycle these live in the composite pass, so they do NOT
     * reset accumulation -- a slider drag stays sharp instead of re-marching.
     */
    setImageAdjust(next) {
      const im = state.image;
      for (const k of ['exposure', 'contrast', 'saturation', 'hue']) {
        if (next && next[k] !== undefined) im[k] = Number(next[k]) || 0;
      }
      if (!state.running) renderFrame(performance.now());
    },
    /**
     * Palette-coordinate shift rate per second. 0 stops it. The phase is
     * resolved after material accumulation, so a converged image stays sharp
     * while the selected palette moves across its stored coordinates.
     */
    setColorCycle(rate) {
      // Calling this method represents deliberate user/application intent. It
      // therefore overrides the automatic reduced-motion suppression for the
      // colour cycle only; geometry motion remains suppressed.
      state.colorCycleExplicit = true;
      state.colorCycle = Math.max(0, Number(rate) || 0);
      colorMotionChanged();
    },
    /**
     * A wave of colour that crosses the shape, `rate` times a second; 0 stops it. Like
     * the cycle it only re-colours, so a still view stays sharp. Capped at one a
     * second, well below the rate at which flashing can cause harm.
     */
    setPulse(rate) {
      state.pulse = Math.min(1, Math.max(0, Number(rate) || 0));
      colorMotionChanged();
    },
    // What music is doing, as createEar() in sound.js puts it, or null when nobody is
    // listening: { presence, light, swell, shift, spin }. Call it as often as it changes.
    setSound(sound) {
      const { sound: before } = state;
      // The colours and the shape stay where the music left them.
      if (before && !sound) state.colorPhase += before.shift;
      state.sound = sound;
      if (!before !== !sound) updateRunning();
    },
    setPalette(name) {
      const { cosine, ramp } = getPalette(name);
      state.palette = cosine;
      state.paletteRamp = ramp;
      // Material accumulation is palette-independent: recolour the converged
      // frame immediately rather than throwing away 96 geometry samples.
      if (!state.running) renderFrame(performance.now());
    },
    // ---- Shape parameters ------------------------------------------------
    // Changing one changes the geometry, so it must clear the progressive
    // average: without that the converged frame blends the old shape into the
    // new one and the picture dissolves rather than changes.
    setShapeParam(key, value) {
      const name = shapeName(state.fractalType);
      if (!paramsFor(name).some((p) => p.key === key)) return;
      state.shapeParamValues = clampParams(name, {
        ...state.shapeParamValues, [key]: value,
      });
      state.shapeParamsPacked = packParams(name, state.shapeParamValues);
      state.accumSamples = 0;
      nudgeRender();
    },

    resetShapeParams() {
      const name = shapeName(state.fractalType);
      state.shapeParamValues = defaultsFor(name);
      state.paramPhase = 0;
      state.shapeParamsPacked = packParams(name, state.shapeParamValues);
      state.accumSamples = 0;
      nudgeRender();
    },

    setQuality(mode) {
      state.qualityMode = mode;
      state.accumSamples = 0;
      state.showcaseRung = -1;
      const plan = planMode(mode, pickAutoRung());
      state.gov = plan.gov;
      state.load = loadInit();
      // The DPR cap depends on the mode, so refit even when the rung is unchanged.
      if (!applyRung(plan.rung)) resize();
    },
    setTransparent(v) { applyTransparent(v); },
    // Enable drag/pinch/wheel navigation without the full explorer preset.
    setControls(on) { applyControls(on); },
    setAutoOrbit(on) { state.autoOrbit = !!on; nudgeRender(); },
    // Keep the orbit view turning, at this many radians a second or more, without
    // waiting for it to be thrown. A drag still sets the direction, and freezeView()
    // still stops it, until this is called again. Under reduced motion nothing turns
    // by itself: only when the viewer has asked for it, as with the colour speed.
    setTurn(rate, asked = false) {
      if (reducedMotion() && state.turnAsked && !asked) freezeView();
      state.turnAsked = !!asked;
      state.turnRate = Math.max(0, Number(rate) || 0);
      keepTurning();
      nudgeRender();
    },
    // Where the camera stands: angles in radians, and the distance as for setZoom().
    setOrbit({ yaw, pitch, zoom = 1 }) {
      Object.assign(state.orbit, { yaw, pitch, tyaw: yaw, tpitch: pitch, vyaw: 0, vpitch: 0 });
      state.accumSamples = 0;
      this.setZoom(zoom);
    },
    // Camera distance multiplier (1 = default framing). Also see resetView().
    setZoom(z) {
      const baseR = CAM_RADIUS[state.fractalType] ?? 2.55;
      state.orbit.dist = clampDist(baseR * z);
      nudgeRender();
    },
    zoomBy(factor) { applyZoom(factor); nudgeRender(); },
    resetView,
    // Stop the drift without moving the view. What double-tap does.
    freezeView,
    // Free fly-through: the camera leaves its orbit and can travel into a
    // model. Interior structures (gyroid, Kleinian) drop their bounding clip
    // while this is on, so there is something to travel through.
    setFly(on) {
      const want = !!on;
      if (want === state.fly) return;
      state.fly = want;
      if (want) {
        // Leaving explorer first, and placing the camera before anything can
        // trigger a frame: placeFlyCamera reads the last rendered camera
        // position, which a render in between would overwrite with a stale one.
        state.explorer = false;
        state.probeDist = Infinity;   // stale reading from another model/pose
        state.probeHit = -1;
        placeFlyCamera(true);
      } else {
        state.keys.clear();
      }
      applyCameraMode();
      updateRunning();
      nudgeRender();
    },
    // Travel speed multiplier (wheel adjusts this while flying).
    // Use an imported palette: a list of [r,g,b] triples in 0..1, kept exactly
    // rather than fitted to cosine coefficients. Pass null to return to the
    // cosine preset selected by setPalette.
    setPaletteColors(colors) {
      if (!colors) {
        state.paletteRamp = null;
      } else {
        const stops = clampStops(colors);
        if (stops.length < 2) return false;
        state.paletteRamp = stops.map(toLight);
        // Keep the background tint in step with the imported colours.
        const mean = averageColor(stops);
        state.palette = { ...state.palette, a: mean };
      }
      // Imported ramps are resolved from the same stored coordinates as cosine
      // presets, so changing one also preserves a converged material buffer.
      nudgeRender();
      return true;
    },

    // Progressive accumulation. On by default in the interactive modes; turning
    // it off restores the idle spin and continuous animation.
    setAccumulate(on) {
      state.accumOn = !!on;
      state.accumSamples = 0;
      nudgeRender();
    },
    // Temporal antialiasing of moving frames. Off restores the single-sample
    // moving frame (with the edge filter), which is what to compare against.
    setTemporalAA(on) {
      const want = !!on;
      if (want === state.taaOn) return;
      state.taaOn = want;
      // The history textures exist only while this is on.
      resize();
    },
    setFlySpeed(v) {
      state.flyCam.speed = Math.max(FLY_SPEED_MIN, Math.min(FLY_SPEED_MAX, v));
      nudgeRender();
    },
    // Model-explorer preset: opaque background, no auto-drift, full navigation.
    // Turning it off restores the original (background) configuration.
    setExplorer(on) {
      const want = !!on;
      if (want === state.explorer) return;

      // Capture the live landing pose BEFORE changing mode: applyCameraMode()
      // can render immediately, so adopting afterwards would already expose one
      // frame of the old canned Explorer pose. Palette state and colorPhase are
      // intentionally untouched; only camera-control ownership changes here.
      const continued = want ? adoptCurrentViewAsOrbit() : false;
      state.explorer = want;
      if (state.explorer && state.fly) {
        state.fly = false;
        state.keys.clear();
      }
      applyCameraMode();
      // A degenerate camera is extraordinarily unlikely, but retain the old
      // known-good starting pose as a safe fallback. Leaving Explorer also
      // resets its private orbit state; the landing camera has its own path.
      if ((want && !continued) || !want) resetView();
      keepTurning();
      nudgeRender();
    },
    pause() { paused = true; stop(); },
    resume() { paused = false; updateRunning(); },
    destroy,
    // Introspection (handy for the demo HUD).
    get info() {
      return {
        fractalType: state.fractalType,
        shapeParams: { ...state.shapeParamValues },
        qualityMode: state.qualityMode,
        qualityScale: +state.qualityScale.toFixed(2),
        // The device pixel ratio actually in use, after the cap. Diagnostics
        // used to assume the cap was always 2; Ultra raises it.
        dpr: +state.dpr.toFixed(3),
        rung: state.detailRung,
        steps: LADDER[clampIndex(state.detailRung)].steps,
        iters: LADDER[clampIndex(state.detailRung)].iters,
        frameMs: state.gov ? +state.gov.emaMs.toFixed(2) : null,
        fps: Math.round(state.fpsEMA),
        // Measured GPU time per frame, the resolution given up to keep it short
        // (1 is none), and what is doing the drawing.
        gpuMs: +state.load.ms.toFixed(1),
        relief: +state.load.relief.toFixed(2),
        software: !!state.software,
        adapter: adapterName(state.adapter?.info),
        reducedMotion: reducedMotion(),
        explorer: state.explorer,
        fly: state.fly,
        flySpeed: +state.flyCam.speed.toFixed(2),
        flyPos: state.fly ? state.flyCam.pos.map((v) => +v.toFixed(2)) : null,
        clearance: Number.isFinite(state.probeDist) ? +state.probeDist.toFixed(4) : null,
        samples: state.accumSamples,
        // Temporal antialiasing: requested, and whether the frame last drawn
        // actually went through it (it is skipped on supersampled rungs and
        // while a still view is being accumulated instead).
        taa: state.taaOn,
        taaActive: !!state.temporalPlan && state.temporalPlan.mode === 'temporal',
        colorCycle: state.colorCycle,
        running: state.running,
        pulse: state.pulse,
        colorCycleActive: state.colorCycle > 0
          && colorCycleMotionAllowed(reducedMotion(), state.colorCycleExplicit),
        image: { ...state.image },
        zoom: +(state.orbit.dist / (CAM_RADIUS[state.fractalType] ?? 2.55)).toFixed(3),
        pinned: state.orbit.pinned,
        drifting: orbitDrifting(),
      };
    },
  };
}

export default initFractalBackground;
