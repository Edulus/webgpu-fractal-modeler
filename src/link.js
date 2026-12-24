// link.js — a shape and its colours as a web address, and back. Pure: no DOM.
// ?shape=gyroid&palette=acid-sunset, or &colors=ff0000-00ff00 for colours that are not
// built in, and &p.power=7 for each slider that has been moved.

import { SHAPE_NAMES } from './shapes.js';
import { paletteKeys } from './palettes.js';
import { parseHexColor, toHex, MIN_STOPS, MAX_STOPS } from './palette-io.js';
import { paramsFor, defaultsFor, clampParams } from './shape-params.js';

export function makeLink(page, { shape, palette, colors, params = {} }) {
  const link = new URL(page);
  link.hash = '';
  link.search = '';
  link.searchParams.set('shape', shape);
  if (colors) link.searchParams.set('colors', colors.map((c) => toHex(c).slice(1)).join('-'));
  else if (palette) link.searchParams.set('palette', palette);
  const usual = defaultsFor(shape);
  for (const { key } of paramsFor(shape)) {
    if (key in params && Math.abs(params[key] - usual[key]) > 1e-6) link.searchParams.set(`p.${key}`, String(+params[key].toFixed(4)));
  }
  return link.href;
}

// What goes with it, and the places it can be handed to. Facebook takes only the
// address, and writes the rest from the page's own description.
export const shareText = (name, count) => `Check out this mesmerizing complex geometry explorer I found! Here is one of its ${count} shapes: ${name}.`;
export function shareTargets(text, url) {
  const both = encodeURIComponent(`${text} ${url}`), [t, u] = [text, url].map(encodeURIComponent);
  return {
    whatsapp: `https://wa.me/?text=${both}`,
    facebook: `https://www.facebook.com/sharer/sharer.php?u=${u}`,
    x: `https://twitter.com/intent/tweet?text=${t}&url=${u}`,
    sms: `sms:?&body=${both}`,
    email: `mailto:?subject=${encodeURIComponent('Complex Geometry Explorer')}&body=${both}`,
  };
}

// Anything not recognised is left out: a link may be old, or mistyped.
export function readLink(search) {
  const query = new URLSearchParams(search), out = {};
  const shape = query.get('shape'), palette = query.get('palette');
  if (SHAPE_NAMES.includes(shape)) out.shape = shape;
  if (paletteKeys().includes(palette)) out.palette = palette;
  const hexes = (query.get('colors') ?? '').split('-');
  if (hexes.length >= MIN_STOPS && hexes.length <= MAX_STOPS && hexes.every((h) => /^[0-9a-f]{6}$/i.test(h))) out.colors = hexes.map((h) => parseHexColor(`#${h}`));
  if (!out.shape) return out;
  const asked = {};
  for (const { key } of paramsFor(shape)) {
    const value = query.get(`p.${key}`);
    if (value !== null && value.trim() !== '' && Number.isFinite(Number(value))) asked[key] = Number(value);
  }
  if (Object.keys(asked).length) out.params = clampParams(shape, { ...defaultsFor(shape), ...asked });
  return out;
}
