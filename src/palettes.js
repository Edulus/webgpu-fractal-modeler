// palettes.js — the built-in palettes. Pure: no WebGPU, no DOM.
//
// Two sorts. PALETTES are Inigo Quilez cosine palettes, smooth and endless. RAMPS are
// chosen colours: a backdrop, and a few stops that run there and back so that the
// palette has no seam.
//
// A cosine palette maps a scalar t -> RGB via:
//     color(t) = a + b * cos( 2*PI * (c*t + d) )
// where a, b, c, d are per-channel (vec3) coefficients.
//
// Each preset below stores { a, b, c, d } as length-3 arrays. The renderer
// uploads them as vec4s (w component unused / reserved) into the uniform
// buffer so the palette can be swapped at runtime without recompiling.
//
// Reference: https://iquilezles.org/articles/palettes/

import { parseHexColor } from './palette-io.js';

export const PALETTES = {
  // Teal -> magenta with a cool luminous core. Good default "moody" look.
  aurora: {
    a: [0.5, 0.5, 0.55],
    b: [0.45, 0.4, 0.5],
    c: [1.0, 1.0, 1.0],
    d: [0.5, 0.62, 0.78],
  },

  // Deep red -> orange -> gold. Warm, volcanic.
  ember: {
    a: [0.55, 0.28, 0.12],
    b: [0.5, 0.35, 0.18],
    c: [1.0, 0.9, 0.7],
    d: [0.0, 0.08, 0.18],
  },

  // Iridescent full-spectrum rainbow on dark — classic IQ rainbow.
  'oil-slick': {
    a: [0.5, 0.5, 0.5],
    b: [0.5, 0.5, 0.5],
    c: [1.0, 1.0, 1.0],
    d: [0.0, 0.33, 0.67],
  },

  // Iridescence: soap-bubble / beetle-shell sheen. Per-channel frequencies are
  // deliberately different so the hues drift in and out of phase, giving the
  // shifting cyan->magenta->gold shimmer of a thin-film interference.
  iridescence: {
    a: [0.5, 0.5, 0.55],
    b: [0.5, 0.5, 0.45],
    c: [1.0, 1.35, 1.7],
    d: [0.1, 0.35, 0.62],
  },
};

// Backdrop first, then the colours in order.
export const RAMPS = {
  'neon-hyperspace': ['#080014', '#6A00FF', '#FF00CC', '#00E5FF', '#DFFF00'],
  'acid-sunset': ['#210038', '#8B1EFF', '#FF287F', '#FF7A00', '#FFE600'],
  'cosmic-lagoon': ['#020B24', '#1746FF', '#00C8FF', '#00FFC6', '#FF43CC'],
  'blacklight-garden': ['#10051C', '#7209B7', '#F72585', '#80FF00', '#E4FF6B'],
  'liquid-light': ['#301047', '#B52978', '#F46036', '#FFD166', '#2EC4B6'],
  'alien-opal': ['#17152F', '#8474E8', '#F4A7E8', '#9BF6E3', '#FAFFC7'],

  'gold-leaf': ['#140C05', '#5C3A0E', '#C8912B', '#FFD873', '#FFF6D6'],
  'crown-jewels': ['#080616', '#0B3FA8', '#6B2FB3', '#C2185B', '#F2B83B'],

  'coral-reef': ['#04161F', '#006D77', '#2EC4B6', '#FFD8BE', '#FF6B5A'],
  'forest-dawn': ['#0B140D', '#1F4D2B', '#6A9A3B', '#D9C86A', '#F6EBCB'],

  nebula: ['#07061A', '#2B1B7A', '#8A2BE2', '#FF5FA2', '#FFC9A3'],
  'deep-space': ['#04060F', '#0A1B4D', '#2F6FD6', '#A8D8FF', '#FFB45E'],

  porcelain: ['#0B1020', '#12378C', '#4F83D1', '#C9DCF2', '#FBFAF4'],
  'great-wave': ['#10182B', '#1F3F77', '#6E9CB5', '#EADFC4', '#D9534A'],
};

// The menu, in order: [group, { key: label }].
export const PALETTE_GROUPS = [
  ['Originals', { aurora: 'Aurora', ember: 'Ember', 'oil-slick': 'Oil slick', iridescence: 'Iridescence' }],
  ['Psychedelic', {
    'neon-hyperspace': 'Neon hyperspace', 'acid-sunset': 'Acid sunset', 'cosmic-lagoon': 'Cosmic lagoon',
    'blacklight-garden': 'Blacklight garden', 'liquid-light': 'Liquid-light show', 'alien-opal': 'Alien opal',
  }],
  ['Jewels and metals', { 'gold-leaf': 'Gold leaf', 'crown-jewels': 'Crown jewels' }],
  ['Nature', { 'coral-reef': 'Coral reef', 'forest-dawn': 'Forest dawn' }],
  ['Cosmic', { nebula: 'Nebula', 'deep-space': 'Deep space' }],
  ['Art', { porcelain: 'Porcelain', 'great-wave': 'Great wave' }],
];

export const DEFAULT_PALETTE = 'aurora';

export function paletteKeys() {
  return [...Object.keys(PALETTES), ...Object.keys(RAMPS)];
}

// Screen colour (sRGB, 0..1) to the light it stands for, which is what shading needs.
export const toLight = (color) => color.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
const toScreen = (color) => color.map((v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055));

// The backdrop shader shows about this much of the tint it is given.
const BACKDROP_SHARE = 0.022;

/**
 * What the renderer needs for a palette: cosine coefficients { a, b, c, d } (a is
 * also the backdrop tint) and, for a ramp, its stops as light. Unknown names give the
 * default.
 */
export function getPalette(key) {
  if (!Object.hasOwn(RAMPS, key)) {
    return { cosine: Object.hasOwn(PALETTES, key) ? PALETTES[key] : PALETTES[DEFAULT_PALETTE], ramp: null };
  }
  const [backdrop, ...stops] = RAMPS[key].map((hex) => toLight(parseHexColor(hex)));
  return {
    cosine: { ...PALETTES[DEFAULT_PALETTE], a: backdrop.map((v) => v / BACKDROP_SHARE) },
    // There and back, without repeating either end.
    ramp: [...stops, ...stops.slice(1, -1).reverse()],
  };
}

/** Screen colours along a palette, for drawing a preview of it. */
export function previewColors(key) {
  if (Object.hasOwn(RAMPS, key)) return RAMPS[key].slice(1).map(parseHexColor);
  const { a, b, c, d } = getPalette(key).cosine;
  return Array.from({ length: 13 }, (_, i) => toScreen([0, 1, 2].map((k) =>
    Math.min(1, Math.max(0, a[k] + b[k] * Math.cos(2 * Math.PI * (c[k] * i / 12 + d[k])))))));
}

/**
 * How many different colours a palette holds: the mean distance between its colours in
 * OKLab, counting hue and strength but not light against dark. Shades of one colour
 * score about 0.05, a full rainbow about 0.25.
 */
export function paletteVariety(colors) {
  const ab = colors.map((color) => {
    const [r, g, b] = toLight(color);
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
  });
  let sum = 0, pairs = 0;
  for (let i = 0; i < ab.length; i++) for (let j = 0; j < i; j++, pairs++) sum += Math.hypot(ab[i][0] - ab[j][0], ab[i][1] - ab[j][1]);
  return pairs ? sum / pairs : 0;
}
