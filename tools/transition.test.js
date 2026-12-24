// Transitions leave no trace: each path starts or ends with the shape where it belongs.
import { TRANSITIONS, FAR, leaving, approaching, receding } from '../src/transition.js';

let failed = 0;
const ok = (good, what) => { console.log(`${good ? 'ok  ' : 'FAIL'} ${what}`); if (!good) failed++; };
const home = (p) => Math.abs(p.far - 1) < 1e-9 && Math.abs(p.x) < 1e-9 && Math.abs(p.y) < 1e-9 && Math.abs(p.turn) < 1e-9;
const WAYS = [[1, 0], [-1, 0], [0, 1], [0, -1]], ASPECTS = [0.46, 1, 1.78, 2.4], T = Array.from({ length: 201 }, (_, i) => i / 200);
const each = (f) => WAYS.every((w) => ASPECTS.every((a) => f(w, a)));

ok(Object.keys(TRANSITIONS).length === 6, 'five transitions and a cut');
ok(each((w, a) => home(leaving(0, w, a)) && home(approaching(1, w, a))) && home(receding(0, -1)) && home(receding(1, 1)), 'a shape leaves from its place, and arrives in it');
// A shape reaches about 0.95 half-heights from its middle.
ok(each((w, a) => { const p = leaving(1, w, a); return Math.abs(p.x) > a + 0.95 || Math.abs(p.y) > 1.95; }), 'the ship leaves it quite out of sight, on any screen');
ok(each((w, a) => { const p = approaching(0, w, a), q = leaving(1, w, a); return p.far === FAR && Math.sign(p.x * w[0] + p.y * w[1]) === 1 && Math.sign(q.x * w[0] + q.y * w[1]) === -1; }), 'and the next comes in from the side it turned to, far off');
ok(each((w, a) => T.every((t, i) => !i || approaching(t, w, a).far <= approaching(T[i - 1], w, a).far + 1e-12)) && receding(1, -1).far === FAR, 'growing all the way');
ok(each((w, a) => T.slice(1).every((t, i) => { const p = approaching(t, w, a), q = approaching(T[i], w, a); return Math.hypot(p.x - q.x, p.y - q.y) < 0.09 * Math.max(1, a) && q.far / p.far < 1.05; })), 'without a jolt');

if (failed) { console.error(`${failed} FAILED`); process.exit(1); }
console.log('transition: all checks passed');
