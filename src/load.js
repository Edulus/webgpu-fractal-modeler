// load.js — keeps the renderer from taking over the machine. Pure: no WebGPU, DOM
// or clock of its own; tools/load.test.js covers it.
//
// quality.js decides how good the picture can be on hardware that keeps up. This
// is for hardware that does not. One long draw blocks everything else on the
// screen, and back-to-back draws leave no room for the rest of the desktop, so:
//
//   PROBE.  The first frames are drawn small and grow in steps, each taken only if
//           the last says it is affordable. Browsers report a finished frame a
//           little late, so one leap from the smallest size would mistake that
//           delay for cost and hold a fast machine back.
//   RELIEF. An extra factor on resolution, below the quality ladder's floor, that
//           holds each draw to a length the desktop does not notice.
//   REST.   A slow GPU is left idle for part of every frame.
//
// A GPU that draws a full frame in well under the limits never sees any of it
// beyond the first few frames.

export const PROBE_STEPS = [0.35, 0.6, 1];
export const PROBE_RELIEF = PROBE_STEPS[0];
const PROBE_FRAMES = 3;    // at the first size, whose draws include driver warm-up
export const MIN_RELIEF = 0.4;
export const REST_ABOVE_MS = 24;

// Longest acceptable draw. Automatic modes keep it short; a quality chosen by hand
// is honoured until draws are long enough to stall the desktop.
const LIMITS = { auto: { high: 45, low: 28, aim: 30 }, fixed: { high: 200, low: 110, aim: 140 } };
export const limitsFor = (mode) => (mode === 'auto' || mode === 'max' ? LIMITS.auto : LIMITS.fixed);

export function loadInit() {
  return { relief: PROBE_RELIEF, probing: PROBE_FRAMES, probeMs: Infinity, ms: 0, over: 0, under: 0 };
}

// A new shape can cost ten times the last one. Worth probing again only on a
// machine where that could hurt.
export function loadShapeChanged(load) {
  return load.probing || load.ms > 8 || load.relief < 1 ? { ...loadInit(), ms: load.ms } : load;
}

const clampRelief = (r) => Math.min(1, Math.max(MIN_RELIEF, r));

// One finished frame that took gpuMs. ladder: the quality rungs; index: the current
// one. Returns { load, index }: the new state, and the rung to use. Only automatic
// modes ever change the rung, and only from a probe.
export function loadSample(load, gpuMs, mode, ladder, index) {
  if (!(gpuMs >= 0) || !Number.isFinite(gpuMs)) return { load, index };
  const limits = limitsFor(mode);

  if (load.probing) {
    // The fastest of a few: the first draws include one-off driver work.
    const probeMs = Math.min(load.probeMs, gpuMs);
    if (load.probing > 1) return { load: { ...load, probeMs, probing: load.probing - 1, ms: gpuMs }, index };
    const full = probeMs / (load.relief * load.relief);
    const done = { ...load, probing: 0, probeMs, ms: probeMs, over: 0, under: 0 };
    const bigger = PROBE_STEPS.find((r) => r > load.relief);
    if (full * bigger * bigger <= limits.high * 1.5) {
      // At full size the governor takes over, with real frames to go on.
      return { load: bigger < 1 ? { ...done, relief: bigger, probing: 2, probeMs: Infinity } : { ...done, relief: 1 }, index };
    }
    let to = index;
    const cost = (i) => full * (ladder[i].scale / ladder[index].scale) ** 2;
    if (limits === LIMITS.auto) while (to > 0 && cost(to) > limits.aim) to--;
    return { load: { ...done, relief: clampRelief(Math.sqrt(limits.aim / cost(to))) }, index: to };
  }

  const next = { ...load, ms: load.ms ? load.ms * 0.7 + gpuMs * 0.3 : gpuMs };
  // Above the ladder's floor the governor is already stepping down.
  const mine = limits === LIMITS.fixed || index === 0 || load.relief < 1;
  next.over = mine && next.ms > limits.high ? load.over + 1 : 0;
  next.under = load.relief < 1 && next.ms * 1.56 < limits.low ? load.under + 1 : 0;
  if (next.over >= 3 && load.relief > MIN_RELIEF) {
    next.relief = clampRelief(load.relief * Math.min(0.8, Math.sqrt(limits.aim / next.ms)));
  } else if (next.under >= 30) {
    next.relief = clampRelief(load.relief * 1.25);
  }
  if (next.relief !== load.relief) {
    next.ms *= (next.relief / load.relief) ** 2;
    next.over = 0;
    next.under = 0;
  }
  return { load: next, index };
}

// How long to leave the GPU idle after a draw of gpuMs. A software renderer runs on
// the processor that everything else needs, so it rests for longer.
export function restAfter(gpuMs, software) {
  if (!(gpuMs > REST_ABOVE_MS)) return 0;
  return Math.min(gpuMs * (software ? 1 : 0.5), 500);
}

// How many frames may be queued. Two keeps a fast GPU fed; on a slow one the second
// only adds lag.
export const queueLimit = (gpuMs) => (gpuMs > REST_ABOVE_MS ? 1 : 2);

// info: a GPUAdapterInfo, or nothing on browsers without one.
export function isSoftware(info, fallback = false) {
  return !!(fallback || info?.isFallbackAdapter
    || /swiftshader|llvmpipe|lavapipe|softpipe|software|\bwarp\b|basic render/i
      .test(`${info?.vendor} ${info?.architecture} ${info?.device} ${info?.description}`));
}

export function adapterName(info) {
  return [info?.vendor, info?.architecture, info?.description || info?.device].filter(Boolean).join(' ') || 'unnamed';
}
