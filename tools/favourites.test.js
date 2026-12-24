// Favourites: kept between visits, and never in the way when they cannot be.
import { createFavourites } from '../src/favourites.js';

let failed = 0;
const ok = (good, what) => { console.log(`${good ? 'ok  ' : 'FAIL'} ${what}`); if (!good) failed++; };
const store = (start) => { let held = start; return { getItem: () => held ?? null, setItem: (_, v) => { held = v; } }; };
const known = ['gyroid', 'boy', 'costa'];

const s = store(), a = createFavourites(known, () => s);
ok(a.all.length === 0 && a.toggle('boy') && a.toggle('gyroid') && a.has('boy'), 'a heart adds a shape');
ok(createFavourites(known, () => s).all.join() === 'boy,gyroid', 'favourites are there on the next visit, in the order chosen');
ok(a.toggle('boy') === false && createFavourites(known, () => s).all.join() === 'gyroid', 'a second press takes it off again');
ok(createFavourites(known, () => store('["metaballs","boy","boy",3]')).all.join() === 'boy', 'removed shapes and repeats are dropped');
ok(['{', 'null', '{"a":1}', '7'].every((bad) => createFavourites(known, () => store(bad)).all.length === 0), 'damaged storage reads as none');
const b = createFavourites(known, () => { throw new Error('refused'); });
ok(b.toggle('costa') && b.has('costa'), 'without storage they last for the visit');
a.all.push('x');
ok(!a.has('x'), 'the list handed out is a copy');

if (failed) { console.error(`${failed} FAILED`); process.exit(1); }
console.log('favourites: all checks passed');
