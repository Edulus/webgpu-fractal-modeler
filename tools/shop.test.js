// The shop shows only what leads somewhere, and every poster can be made again.
import { existsSync } from 'node:fs';
import { shop, POSTERS } from '../src/shop.js';
import { SHAPE_NAMES } from '../src/shapes.js';
import { paletteKeys } from '../src/palettes.js';

let failed = 0;
const ok = (good, what) => { console.log(`${good ? 'ok  ' : 'FAIL'} ${what}`); if (!good) failed++; };
const bare = POSTERS.map((p) => ({ ...p, url: '' }));
const none = shop({ tip: '', posters: bare });
ok(!none.showTip && none.posters.length === 0, 'without addresses there is no shop');
const some = shop({ tip: 'https://ko-fi.com/someone', posters: bare.map((p, i) => (i === 1 ? { ...p, url: 'https://shop.example/a' } : p)) });
ok(some.showTip && some.posters.length === 1 && some.posters[0].shape === POSTERS[1].shape, 'each thing shows once it has one');
ok(!shop({ tip: 'javascript:alert(1)', posters: bare }).showTip && !shop({ tip: 'ko-fi', posters: bare }).showTip, 'anything but a web address does not count');
const all = shop({ tip: '', posters: bare, preview: true });
ok(all.showTip && all.posters.length === POSTERS.length, 'a preview shows everything');
ok(POSTERS.every((p) => SHAPE_NAMES.includes(p.shape) && paletteKeys().includes(p.view.palette)), 'of shapes and palettes that exist');
ok(all.posters.every((p) => existsSync(new URL(`../${p.image}`, import.meta.url))), 'each with its picture');

if (failed) { console.error(`${failed} FAILED`); process.exit(1); }
console.log('shop: all checks passed');
