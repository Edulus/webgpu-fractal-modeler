// Every shape leads to an article, and one slider on the card where it has any.
import { article } from '../src/wiki.js';
import { SHAPE_NAMES } from '../src/shapes.js';
import { mainParam, paramsFor } from '../src/shape-params.js';

let failed = 0;
const ok = (good, what) => { console.log(`${good ? 'ok  ' : 'FAIL'} ${what}`); if (!good) failed++; };
const lost = SHAPE_NAMES.filter((s) => !article(s));
ok(lost.length === 0, `every shape has an article ${lost.join(' ')}`);
ok(SHAPE_NAMES.every((s) => { const u = new URL(article(s).url); return u.host === 'en.wikipedia.org' && !/[ ?#']/.test(article(s).url.slice(8).replace(/'/g, '')) && u.pathname.startsWith('/wiki/') && u.pathname.length > 7; }), 'at a well-formed address');
ok(article('hopf').url.endsWith('/Hopf_fibration') && article('nothing') === undefined, 'under its own title');
ok(SHAPE_NAMES.every((s) => (paramsFor(s).length > 0) === !!mainParam(s)), 'a shape with sliders has a main one, and the rest have none');
ok(SHAPE_NAMES.every((s) => { const p = mainParam(s); return !p || (paramsFor(s).includes(p) && !p.rateOf); }), 'which is one of its own, and never a speed');

if (failed) { console.error(`${failed} FAILED`); process.exit(1); }
console.log('wiki: all checks passed');
