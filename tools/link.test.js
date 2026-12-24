// A shared link brings back the shape, colours and sliders, and nothing it should not.
import { makeLink, readLink, shareText, shareTargets } from '../src/link.js';
import { SHAPE_NAMES } from '../src/shapes.js';
import { paramsFor, defaultsFor } from '../src/shape-params.js';

let failed = 0;
const ok = (good, what) => { console.log(`${good ? 'ok  ' : 'FAIL'} ${what}`); if (!good) failed++; };
const page = 'https://example.org/app/?taa=0#x', back = (what) => readLink(new URL(makeLink(page, what)).search);

ok(makeLink(page, { shape: 'gyroid', palette: 'acid-sunset' }) === 'https://example.org/app/?shape=gyroid&palette=acid-sunset', 'a link is short and holds only what it needs');
ok(SHAPE_NAMES.every((shape) => { const r = back({ shape, palette: 'nebula', params: defaultsFor(shape) }); return r.shape === shape && r.palette === 'nebula' && !r.params; }), 'every shape comes back');
const moved = SHAPE_NAMES.filter((s) => paramsFor(s).length).every((shape) => {
  const p = paramsFor(shape)[0], params = { ...defaultsFor(shape) };
  params[p.key] = p.integer ? Math.min(p.max, p.default + 1) : p.default + (p.max - p.default) * 0.1;
  const r = back({ shape, params });
  return Math.abs((r.params ?? defaultsFor(shape))[p.key] - params[p.key]) < 0.02 * (p.max - p.min) + 1e-4;
});
ok(moved, 'and its sliders');
const c = back({ shape: 'boy', colors: [[1, 0, 0], [0, 0.2, 1]] }).colors;
ok(c.length === 2 && c[0].join() === '1,0,0' && Math.abs(c[1][1] - 0.2) < 1e-9, 'colours of your own travel with it');
ok(Object.keys(readLink('?shape=__proto__&palette=%3Cscript%3E&colors=zz-11&p.power=1')).length === 0, 'nonsense is ignored');
ok(Object.keys(readLink('')).length === 0, 'no link, nothing asked');
const wild = readLink('?shape=mandelbulb&p.power=1e9&p.bogus=3').params, power = paramsFor('mandelbulb').find((p) => p.key === 'power');
ok(!power || (wild.power <= power.max && !('bogus' in wild)), 'sliders stay within their range');

const sent = 'https://example.org/app/?shape=boy&palette=nebula', said = shareText('Boy\u2019s surface', 99), places = shareTargets(said, sent);
const carried = Object.values(places).map((p) => { const q = new URL(p).searchParams; return q.get('u') ?? q.get('url') ?? q.get('text') ?? q.get('body'); });
ok(carried.length === 5 && carried.every((c) => c.endsWith(sent)), 'every place it can be shared to gets the whole link');
ok(new URL(places.whatsapp).searchParams.get('text') === `${said} ${sent}`, 'with the message');

if (failed) { console.error(`${failed} FAILED`); process.exit(1); }
console.log('link: all checks passed');
