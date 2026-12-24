// shop.js — where a visitor can leave a tip or buy a poster. Pure.
//
// Nothing shows on the page until it has somewhere to go: paste in the address of the tip
// page, and of each poster in the shop. ?shop=preview shows everything beforehand.

export const TIP_URL = '';

// view: how the picture was taken, for picture() at any size: see docs/POSTERS.md.
export const POSTERS = [
  { shape: 'kleinian', name: 'Kleinian limit set', url: '', view: { palette: 'liquid-light', yaw: 1.6, pitch: 0.2, zoom: 1.28 } },
  { shape: 'hopf', name: 'Hopf fibration', url: '', view: { palette: 'neon-hyperspace', yaw: 0.6, pitch: 0.35, zoom: 1.2 } },
  { shape: 'cell120', name: 'The 120-cell', url: '', view: { palette: 'cosmic-lagoon', yaw: 1.5708, pitch: 0, zoom: 1.2 } },
  { shape: 'gyroid', name: 'Gyroid', url: '', view: { palette: 'acid-sunset', yaw: 0.785, pitch: 0.615, zoom: 1.2 } },
  { shape: 'calabiyau', name: 'Calabi–Yau', url: '', view: { palette: 'blacklight-garden', yaw: 0, pitch: 0, zoom: 1.2 } },
];

// What there is to show. Only addresses that are really links count.
const link = (url) => (/^https:\/\/[^\s/]+\.[^\s/]+/.test(url) ? url : '');
export function shop({ tip = TIP_URL, posters = POSTERS, preview = false } = {}) {
  return {
    tip: link(tip), showTip: preview || !!link(tip),
    posters: posters.map((p) => ({ ...p, url: link(p.url), image: `posters/${p.shape}.jpg` })).filter((p) => preview || p.url),
  };
}
