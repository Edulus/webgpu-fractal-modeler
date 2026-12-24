// Registry consistency across JS, UI, and the final runtime shader strings.
// The shader checks inspect the assembled WGSL that WebGPU receives.

import fs from 'node:fs';
import { FRACTAL_WGSL } from '../src/shaders/fractal.wgsl.js';
import { raymarchWGSL } from '../src/shaders/material.wgsl.js';
import { COMPOSITE_WGSL } from '../src/shaders/composite.wgsl.js';
import { TEMPORAL_WGSL } from '../src/shaders/temporal.wgsl.js';
import {
  SHAPES, SHAPE_NAMES, HUD_NAMES, FRACTAL_IDS, CAM_RADIUS, KINDS, shapeKind,
} from '../src/shapes.js';

let passed = 0;
let failed = 0;
function ok(condition, label) {
  if (condition) {
    passed++;
    console.log(`  ok   ${label}`);
  } else {
    failed++;
    console.error(`  FAIL ${label}`);
  }
}

console.log('\nRegistry consistency across tables, selector and shaders');

const bg = fs.readFileSync('src/fractal-bg.js', 'utf8');
const index = fs.readFileSync('index.html', 'utf8');
const diag = fs.readFileSync('src/diagnostics.js', 'utf8');
const fractal = FRACTAL_WGSL;
const composite = COMPOSITE_WGSL;
const temporal = TEMPORAL_WGSL;

// ---- The registry itself ---------------------------------------------------
const IDS = FRACTAL_IDS;
const names = SHAPE_NAMES;
const maxId = names.length - 1;
ok(names.length > 0, `registry parses (${names.length} shapes, ids 0..${maxId})`);
ok(new Set(names).size === names.length, 'no two shapes share a name');
ok(names.every((n, i) => IDS[n] === i), 'every name maps to its own index, so ids are contiguous from 0');
ok(SHAPES.every((s) => ['surface', 'line', 'volume', 'mesh'].includes(s.kind)), 'every shape has a known kind');
ok(CAM_RADIUS.length === names.length && CAM_RADIUS.every((r) => Number.isFinite(r) && r > 0),
   `CAM_RADIUS has a positive entry per id (${CAM_RADIUS.length}/${names.length})`);

// ---- Nothing keeps its own copy any more -----------------------------------
ok(!/const FRACTAL_IDS = \{/.test(bg) && !/const CAM_RADIUS = \[/.test(bg),
   'the renderer imports the registry rather than keeping a copy');
ok(/import \{[^}]*\bFRACTAL_IDS\b[^}]*\} from '\.\/shapes\.js';/.test(bg), 'renderer imports from shapes.js');
ok(/const names = HUD_NAMES;/.test(index)
   && HUD_NAMES.every((n, i) => n === names[i] || n === SHAPES[i].hud), 'the HUD name list is the registry');
ok(/export const MODEL_KEYS = SHAPE_NAMES;/.test(diag), 'diagnostics model names are the registry');
ok(!/fractalType\) >= 25/.test(diag), 'diagnostics no longer guesses the kind from an id threshold');

// ---- Selector --------------------------------------------------------------
// Attribute-tolerant open tag: the select carries an aria-label.
const selector = index.match(/<select id="sel-fractal"[^>]*>([\s\S]*?)<\/select>/)[1];
const options = [...selector.matchAll(/<option value="(\w+)"/g)].map((m) => m[1]);
ok(options.every((o) => o in IDS), 'every selector option names a registered shape');
ok(new Set(options).size === options.length, 'no shape is offered twice');

const labelled = new Set([...index.matchAll(/^\s*(\w+): \['/gm)].map((m) => m[1]));
const unlabelled = options.filter((o) => !labelled.has(o));
ok(unlabelled.length === 0, `every selectable shape has a wall label${unlabelled.length ? `: missing ${unlabelled}` : ''}`);

// ---- Kinds reach the post chain as one uniform -------------------------------
ok(names.every((_, i) => shapeKind(i) in KINDS) && new Set(Object.values(KINDS)).size === 4,
   'every kind has its own number');
ok(/d\[U\.shapeKind\] = KINDS\[kind\];/.test(bg), 'the renderer sends the kind from the registry');
ok(composite.includes(`u.shapeKind == ${KINDS.line}.0`) && composite.includes(`u.shapeKind == ${KINDS.surface}.0`)
   && temporal.includes(`u.shapeKind == ${KINDS.line}.0`), 'the post chain tests the kind, never an id');
ok(![fractal, composite, temporal, raymarchWGSL(0)].some((s) => s.includes('fractalType')),
   'no shader selects anything from a shape id');

// ---- One raymarch module per shape ---------------------------------------------
const defined = new Set([...fractal.matchAll(/^fn (\w+)\(pos : vec3<f32>/gm)].map((m) => m[1]));
for (const [i, shape] of SHAPES.entries()) {
  const code = raymarchWGSL(i);
  const surface = shape.kind === 'surface';
  const good = surface
    ? defined.has(shape.de?.split('(')[0]) && code.includes(`fn mapDE(pos : vec3<f32>) -> DEResult { return ${shape.de}; }`)
      && code.includes('fn cs_probe(')
    : shape.de === undefined && !code.includes('fn mapDE(') && !code.includes('fn cs_probe(');
  ok(good && code.split('fn traceRay(').length === 2 && code.includes('fn fs_material('),
     `${shape.name}: ${surface ? `built around ${shape.de}` : `traced as a ${shape.kind}, with no estimator or probe`}`);
}
const used = SHAPES.filter((s) => s.de).map((s) => s.de);
ok(new Set(used).size === used.length, 'no two shapes compile the same estimator call');
let threw = false;
try { raymarchWGSL(names.length); } catch { threw = true; }
ok(threw, 'an unregistered id is refused rather than drawn as something else');

// ---- Shader sources must survive being JavaScript template literals --------
// Every WGSL module is carried in a JS backtick string, so a stray backtick or
// an unescaped ${ inside shader source or its comments silently ends the
// literal. That is not a shader error and no WGSL tool sees it -- the module
// simply fails to parse, the renderer never starts, and the page is blank.
//
// It has happened: a comment reading `factor` in the Apollonian estimator broke
// six suites at once. Importing the modules at the top of this file is itself
// the regression test, but assert on the payload too so the failure names the
// cause rather than appearing as an unrelated syntax error.
for (const [name, src] of [['fractal', fractal], ['surface raymarch', raymarchWGSL(0)], ['volume raymarch', raymarchWGSL(IDS.cosmicweb)], ['composite', composite], ['temporal', temporal]]) {
  ok(typeof src === 'string' && src.length > 0, `${name}.wgsl loaded as a string (${src.length} chars)`);
  ok(!src.includes('`'), `${name}.wgsl contains no backtick that would close its template literal`);
}

// Every registered shape must be reachable from the selector.
//
// The reverse check above (every option is registered) does not catch a shape
// that exists, works, and simply has no way to be chosen. That happened: id 8
// was repurposed from the retired Penrose relief into the canonical Descartes
// Apollonian packing, complete with its own estimator and test suite, but no
// option was added and it could not be selected at all.
//
// A shape may be withheld deliberately, so list those here rather than dropping
// the check -- an empty list means every shape is offered.
const WITHHELD = [];
const unreachable = names.filter((n) => !options.includes(n) && !WITHHELD.includes(n));
ok(unreachable.length === 0,
  `every registered shape is selectable${unreachable.length ? `: unreachable ${unreachable}` : ''}`);

// Grouping is presentational, but a mis-nested optgroup silently drops its
// options from the menu, so confirm the count survives the grouping.
const groups = [...selector.matchAll(/<optgroup label="([^"]+)"/g)].map((m) => m[1]);
ok(groups.length > 0, `selector is grouped by family (${groups.length} groups)`);
ok(new Set(options).size === options.length, 'no shape appears twice in the selector');

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
