// The load guard (src/load.js): a slow machine must stay usable, and a fast one must
// not notice it.
import { loadInit, loadSample, loadShapeChanged, restAfter, queueLimit, isSoftware, limitsFor, MIN_RELIEF, PROBE_RELIEF } from '../src/load.js';
import { LADDER } from '../src/quality.js';

let passed = 0, failed = 0;
function ok(c, label) { if (c) { passed++; console.log(`  ok   ${label}`); } else { failed++; console.error(`  FAIL ${label}`); } }

// A machine whose full-size frame at rung 5 costs `full` ms, plus a fixed cost.
function run(full, mode, index, frames = 400, fixed = 1) {
  let load = loadInit(), longest = 0, work = 0, wall = 0, warm = 30;
  for (let i = 0; i < frames; i++) {
    const ms = fixed + full * (LADDER[index].scale * load.relief) ** 2 + (i === 0 ? warm : 0);
    if (i > 0) longest = Math.max(longest, ms);
    work += ms; wall += Math.max(ms + restAfter(ms, false), 16.7);
    ({ load, index } = loadSample(load, ms, mode, LADDER, index));
  }
  const ms = fixed + full * (LADDER[index].scale * load.relief) ** 2;
  return { load, index, longest, ms, busy: work / wall };
}

for (const full of [2, 5, 12]) {
  const r = run(full, 'auto', 4);
  ok(r.load.relief === 1 && r.index === 4, `a ${full} ms machine keeps its resolution and rung`);
}
{
  const r = run(2, 'auto', 4, 400, 15);
  ok(r.load.relief === 1 && r.index === 4, 'nor does a fast one whose browser reports every frame 15 ms late');
}
for (const full of [100, 300, 800]) {
  const r = run(full, 'auto', 4);
  ok(r.ms <= limitsFor('auto').high && r.longest <= 80, `a ${full} ms machine settles at ${r.ms.toFixed(0)} ms, never drawing longer than ${r.longest.toFixed(0)} ms`);
  ok(r.busy < 0.75, `and its GPU is free ${(100 - 100 * r.busy).toFixed(0)}% of the time`);
}
{
  const r = run(5000, 'auto', 4);
  ok(r.load.relief === MIN_RELIEF && r.index === 0 && r.busy < 0.7, 'a hopeless machine reaches the floor and still gets its rests');
  const h = run(120, 'high', 5);
  ok(h.load.relief === 1 && h.index === 5, 'High chosen by hand is honoured at 120 ms');
  const x = run(1000, 'high', 5);
  ok(x.index === 5 && x.ms <= 200, `but not at 1000 ms: reduced to ${x.ms.toFixed(0)} ms`);
}
{
  // A close-up gets expensive, then cheap again.
  let load = { ...loadInit(), relief: 1, probing: 0, ms: 20 }, index = 0;
  for (let i = 0; i < 40; i++) ({ load, index } = loadSample(load, 90 * load.relief ** 2, 'auto', LADDER, index));
  const low = load.relief;
  for (let i = 0; i < 300; i++) ({ load, index } = loadSample(load, 12 * load.relief ** 2, 'auto', LADDER, index));
  ok(low < 0.8 && load.relief === 1, `relief comes when needed (${low.toFixed(2)}) and goes when not`);
  let flips = 0, last = low; load = { ...load, relief: low, ms: 90 * low * low };
  for (let i = 0; i < 600; i++) { ({ load, index } = loadSample(load, 90 * load.relief ** 2, 'auto', LADDER, index)); if (load.relief !== last) flips++; last = load.relief; }
  ok(flips <= 1, 'and does not flicker between two sizes');
}
ok(loadShapeChanged({ ...loadInit(), probing: 0, relief: 1, ms: 3 }).relief === 1, 'changing shape on a fast machine does not blur');
ok(loadShapeChanged({ ...loadInit(), probing: 0, relief: 1, ms: 25 }).relief === PROBE_RELIEF, 'on a slow one the new shape is measured first');
ok(restAfter(17, false) === 0 && restAfter(40, false) === 20 && restAfter(40, true) === 40, 'only slow draws are followed by a rest, longer on a software renderer');
ok(queueLimit(17) === 2 && queueLimit(40) === 1, 'a slow GPU is never queued more than one frame');
ok(!isSoftware({ vendor: 'intel', architecture: 'gen-11' }) && !isSoftware(undefined)
  && isSoftware({ vendor: 'google', architecture: 'swiftshader' }) && isSoftware({ vendor: 'mesa', description: 'llvmpipe (LLVM 20)' }), 'software renderers are recognised, real chips are not');

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
