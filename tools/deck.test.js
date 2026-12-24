// Discover's deck: random, complete, and able to go back.
import { createDeck, createFavouringDeck } from '../src/deck.js';
import { SHAPE_NAMES } from '../src/shapes.js';
import { PALETTE_GROUPS, paletteKeys, previewColors, paletteVariety } from '../src/palettes.js';
import { readFileSync } from 'node:fs';

let failed = 0;
const ok = (good, what) => { console.log(`${good ? 'ok  ' : 'FAIL'} ${what}`); if (!good) failed++; };
let seed = 7;
const random = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };

const n = SHAPE_NAMES.length, deck = createDeck(SHAPE_NAMES, 'gyroid', random);
ok(deck.current === 'gyroid' && !deck.hasPrevious && deck.position === 1, 'opens on the shape already showing');
const seen = [deck.current];
let foretold = true;
for (let i = 1; i < 3 * n; i++) { const said = deck.upcoming; seen.push(deck.next()); foretold &&= said === deck.current; }
ok(foretold, 'the shape got ready in advance is the one that comes next');
ok([0, 1, 2].every((r) => new Set(seen.slice(r * n, (r + 1) * n)).size === n), `every shape comes up once in each round of ${n}`);
ok(seen.every((s, i) => i === 0 || s !== seen[i - 1]), 'none is shown twice running, even between rounds');
ok(seen.slice(0, n).join() !== seen.slice(n, 2 * n).join(), 'each round has its own order');
ok(deck.position === n, 'the count runs from 1 to the number of shapes');
let back = true;
for (let i = 3 * n - 2; i >= 0; i--) back &&= deck.previous() === seen[i];
ok(back && !deck.hasPrevious && deck.previous() === 'gyroid', 'previous retraces the exact path and stops at the start');
ok(deck.next() === seen[1], 'and next goes forward along it again');
const s = createDeck(['a', 'b', 'c', 'd'], 'a', random); s.next(); const old = s.current, coming = s.upcoming;
ok(s.swap() === coming && s.current !== old && s.previous() === 'a' && s.next() === coming, 'swapping one leaves the way back intact');
let joins = true;
for (let i = 0; i < 300; i++) { const d = createDeck(['a', 'b'], 'a', random); let last = d.current; for (let k = 0; k < 6; k++) { joins &&= d.next() !== last; last = d.current; } }
ok(joins, 'the smallest deck still alternates');

const psychedelic = Object.keys(PALETTE_GROUPS.find(([name]) => name === 'Psychedelic')[1]);
const varied = ['oil-slick', 'iridescence', 'crown-jewels', 'nebula'];
const mix = createFavouringDeck(psychedelic, varied, 'aurora', random), dealt = Array.from({ length: 900 }, () => mix.next());
const share = dealt.filter((p) => psychedelic.includes(p)).length / dealt.length;
ok(Math.abs(share - 2 / 3) < 0.02, `two palettes in three are psychedelic (${share.toFixed(2)})`);
ok(dealt.every((p, i) => i === 0 || p !== dealt[i - 1]) && !dealt.includes('aurora'), 'no palette twice running, and the first only if it belongs');
ok([...psychedelic, ...varied].every((p) => dealt.includes(p)), 'all of them come up');
ok(createFavouringDeck(psychedelic, [], 'aurora', random).next() !== undefined, 'works with no others');
const score = (key) => paletteVariety(previewColors(key));
ok(psychedelic.every((p) => ['gold-leaf', 'ember', 'porcelain', 'forest-dawn'].every((q) => score(p) > 1.5 * score(q))), 'psychedelic palettes measure as more varied than shades of one colour');
ok(paletteKeys().every((p) => score(p) > 0) && paletteVariety([[1, 0, 0], [1, 0, 0]]) === 0 && paletteVariety([[0, 0, 0], [1, 1, 1]]) < 0.001, 'light against dark is not variety');

const page = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const from = page.indexOf('const NOTES = {'), notes = page.slice(from, page.indexOf('\n      };', from));
ok(SHAPE_NAMES.every((s) => new RegExp(`\\n\\s+${s}: \\[`).test(notes)), 'every shape has something to say about itself');

if (failed) { console.error(`${failed} FAILED`); process.exit(1); }
console.log('deck: all checks passed');
