// shapes.js — the one registry of shapes.
//
// Everything that needs to know about a shape reads it here: the shader
// assembler (which estimator to build), the camera (how far back to stand), the
// diagnostics and the HUD.
//
//   name  stable key used by the API, the menu and the parameter registry
//   kind  'surface'  distance-estimated, sphere-traced
//         'line'     an ODE trajectory drawn as a line strip (attractors.js)
//         'volume'   a density field
//         'mesh'     triangles, for surfaces that cross themselves (meshes.js)
//   cam   orbit distance in world units
//   de    surfaces only: the WGSL expression that evaluates the estimator.
//         raymarchWGSL() compiles a shader around it, so estimators shared by
//         several shapes take their variant as an argument.
//   seam  optional WGSL expression for glowing seams (see surfaceSeam)
//   hud   optional display key, where the historical name would mislead
//
// A shape's id is its index. Never reorder or delete an entry: a shipped id must
// keep meaning the same shape. New shapes are appended.
//
// cam is set so each shape fills a similar share of the frame, from measured
// extents: the Barth sextic clips at 2.0; the Schottky orbit reaches only 0.6
// (0.76 separated); the Tetrabrot 1.483; the stella octangula 1.2247 and the
// small stellated dodecahedron 2.4899; the honeycombs clip at 0.85 inside the
// Poincare ball, and the Kleinian packing at 0.95 because its spheres touch the
// boundary; the quasicrystal clips at 1.25.

export const SHAPES = [
  { name: 'mandelbulb', kind: 'surface', cam: 2.55, de: 'deMandelbulb(pos)' },  // 0
  { name: 'mandelbox', kind: 'surface', cam: 6.5, de: 'deMandelbox(pos)' },  // 1
  { name: 'menger', kind: 'surface', cam: 3.6, de: 'deMenger(pos)' },  // 2
  { name: 'julia', kind: 'surface', cam: 3.0, de: 'deJulia(pos)' },  // 3
  { name: 'apollonian', kind: 'surface', cam: 3.0, de: 'deApollonian(pos)' },  // 4
  { name: 'spherepack', kind: 'surface', cam: 2.9, de: 'deSpherePack(pos)' },  // 5
  { name: 'encrusted', kind: 'surface', cam: 3.1, de: 'deEncrusted(pos)' },  // 6
  { name: 'surfacepack', kind: 'surface', cam: 3.0, de: 'deSurfacePack(pos)', seam: 'surfacePackSeam(pos)' },  // 7
  // The key is historical: id 8 was a Penrose relief, retired as a 2D pattern
  // engraved on a primitive. It now holds the canonical Descartes packing.
  { name: 'penrose', kind: 'surface', cam: 3.5, de: 'deDescartes(pos)', hud: 'apollonian-descartes' },  // 8
  { name: 'gyroid', kind: 'surface', cam: 3.2, de: 'deGyroid(pos)' },  // 9
  { name: 'kleinian', kind: 'surface', cam: 3.6, de: 'deKleinian(pos)' },  // 10
  { name: 'barth', kind: 'surface', cam: 4.6, de: 'deBarth(pos)' },  // 11
  { name: 'schottky', kind: 'surface', cam: 1.55, de: 'deSchottky(pos, false)' },  // 12
  { name: 'schottkyh', kind: 'surface', cam: 1.75, de: 'deSchottky(pos, true)' },  // 13
  { name: 'tetrabrot', kind: 'surface', cam: 3.4, de: 'deTetrabrot(pos)' },  // 14
  { name: 'envoct', kind: 'surface', cam: 2.85, de: 'deEnvelope(pos, true)' },  // 15
  { name: 'envdodec', kind: 'surface', cam: 5.75, de: 'deEnvelope(pos, false)' },  // 16
  { name: 'hyp534', kind: 'surface', cam: 2.0, de: 'deHoneycomb(pos, false, 0)' },  // 17
  { name: 'hyp435', kind: 'surface', cam: 2.0, de: 'deHoneycomb(pos, true, 0)' },  // 18
  { name: 'hyp534t', kind: 'surface', cam: 2.0, de: 'deHoneycomb(pos, false, 1)' },  // 19
  { name: 'hyp534o', kind: 'surface', cam: 2.0, de: 'deHoneycomb(pos, false, 2)' },  // 20
  { name: 'hyp435t', kind: 'surface', cam: 2.0, de: 'deHoneycomb(pos, true, 1)' },  // 21
  { name: 'hyp435o', kind: 'surface', cam: 2.0, de: 'deHoneycomb(pos, true, 2)' },  // 22
  { name: 'kleinpack', kind: 'surface', cam: 2.3, de: 'deKleinPack(pos)' },  // 23
  { name: 'engel', kind: 'surface', cam: 3.0, de: 'deEngel(pos)' },  // 24
  { name: 'attractor', kind: 'line', cam: 3.2 },  // 25
  { name: 'lorenz', kind: 'line', cam: 3.0 },  // 26
  { name: 'rossler', kind: 'line', cam: 3.0 },  // 27
  { name: 'cosmicweb', kind: 'volume', cam: 6.2 },  // 28
  { name: 'ziggurat', kind: 'surface', cam: 2.6, de: 'deZiggurat(pos)' },  // 29
  { name: 'cubestack', kind: 'surface', cam: 2.6, de: 'deCubestack(pos)' },  // 30
  { name: 'quasicrystal', kind: 'surface', cam: 3.1, de: 'deQuasicrystal(pos)' },  // 31
  // ---- Strange attractors, second set (fitted in src/attractors.js) ----
  { name: 'thomas', kind: 'line', cam: 3.0 },  // 32
  { name: 'halvorsen', kind: 'line', cam: 3.0 },  // 33
  { name: 'dadras', kind: 'line', cam: 3.0 },  // 34
  { name: 'chen', kind: 'line', cam: 3.0 },  // 35
  { name: 'sprott', kind: 'line', cam: 3.0 },  // 36
  { name: 'rabinovich', kind: 'line', cam: 3.0 },  // 37
  // ---- Triply periodic minimal surfaces (catalog.wgsl.js) ----
  { name: 'schwarzp', kind: 'surface', cam: 3.2, de: 'catTPMS(pos, 0)' },  // 38
  { name: 'schwarzd', kind: 'surface', cam: 3.2, de: 'catTPMS(pos, 1)' },  // 39
  { name: 'neovius', kind: 'surface', cam: 3.2, de: 'catTPMS(pos, 2)' },  // 40
  { name: 'iwp', kind: 'surface', cam: 3.2, de: 'catTPMS(pos, 3)' },  // 41
  // ---- Algebraic surfaces (catalog.wgsl.js) ----
  { name: 'cayley', kind: 'surface', cam: 3.6, de: 'catAlgebraic(pos, 0)' },  // 42
  { name: 'clebsch', kind: 'surface', cam: 3.6, de: 'catAlgebraic(pos, 1)' },  // 43
  { name: 'kummer', kind: 'surface', cam: 3.6, de: 'catAlgebraic(pos, 2)' },  // 44
  // ---- Star polyhedra and compounds (catalog.wgsl.js) ----
  { name: 'gsdodec', kind: 'surface', cam: 3.4, de: 'catStellation(pos, 4, 0.263)' },  // 45
  { name: 'gdodec', kind: 'surface', cam: 3.0, de: 'catStellation(pos, 3, 0.56)' },  // 46
  { name: 'tet5', kind: 'surface', cam: 2.8, de: 'catCompound5(pos, false)' },  // 47
  { name: 'cube5', kind: 'surface', cam: 2.6, de: 'catCompound5(pos, true)' },  // 48
  // ---- Self-similar (IFS) fractals (catalog.wgsl.js) ----
  { name: 'sierpinski', kind: 'surface', cam: 4.0, de: 'catSierpinski(pos)' },  // 49
  { name: 'octaflake', kind: 'surface', cam: 2.6, de: 'catOctaflake(pos)' },  // 50
  { name: 'jerusalem', kind: 'surface', cam: 4.0, de: 'catJerusalem(pos)' },  // 51
  { name: 'cantordust', kind: 'surface', cam: 4.0, de: 'catCantorDust(pos)' },  // 52
  { name: 'stellafractal', kind: 'surface', cam: 3.0, de: 'catStellaFractal(pos)' },  // 53
  { name: 'kifs', kind: 'surface', cam: 3.2, de: 'catKIFS(pos)' },  // 54
  // ---- Euclidean honeycombs (catalog.wgsl.js) ----
  { name: 'cubichc', kind: 'surface', cam: 3.0, de: 'catHoneycomb(pos, 0)' },  // 55
  { name: 'tetoct', kind: 'surface', cam: 3.0, de: 'catHoneycomb(pos, 1)' },  // 56
  { name: 'rhombichc', kind: 'surface', cam: 3.0, de: 'catHoneycomb(pos, 2)' },  // 57
  { name: 'kelvinhc', kind: 'surface', cam: 3.0, de: 'catHoneycomb(pos, 3)' },  // 58
  // ---- Ruled surfaces, tori and implicit forms (catalog.wgsl.js) ----
  { name: 'hyperboloid', kind: 'surface', cam: 2.8, de: 'catHyperboloid(pos)' },  // 59
  { name: 'hypar', kind: 'surface', cam: 3.0, de: 'catHypar(pos)' },  // 60
  { name: 'horntorus', kind: 'surface', cam: 3.0, de: 'catCutTorus(pos, 0.6, 0.6)' },  // 61
  { name: 'spindletorus', kind: 'surface', cam: 2.8, de: 'catCutTorus(pos, 0.38, 0.62)' },  // 62
  { name: 'linkedtori', kind: 'surface', cam: 2.8, de: 'catLinkedTori(pos)' },  // 63
  { name: 'genus2', kind: 'surface', cam: 3.2, de: 'catGenus2(pos)' },  // 64
  // 65 was metaballs, withdrawn; its number was reused so that nothing else moved.
  { name: 'supertoroid', kind: 'mesh', cam: 3.3 },  // 65
  { name: 'superquadric', kind: 'mesh', cam: 3.0 },  // 66
  // ---- Four dimensions (fourd.wgsl.js, polytopes.js) ----
  { name: 'cell5', kind: 'surface', cam: 3.4, de: 'fdPolytope(pos, CELL5)' },  // 67
  { name: 'cell8', kind: 'surface', cam: 3.4, de: 'fdPolytope(pos, CELL8)' },  // 68
  { name: 'cell16', kind: 'surface', cam: 3.4, de: 'fdPolytope(pos, CELL16)' },  // 69
  { name: 'cell24', kind: 'surface', cam: 3.4, de: 'fdPolytope(pos, CELL24)' },  // 70
  { name: 'cell120', kind: 'surface', cam: 3.4, de: 'fdPolytope(pos, CELL120)' },  // 71
  { name: 'cell600', kind: 'surface', cam: 3.4, de: 'fdPolytope(pos, CELL600)' },  // 72
  { name: 'hopf', kind: 'surface', cam: 3.4, de: 'fdHopf(pos)' },  // 73
  { name: 'clifford', kind: 'surface', cam: 3.4, de: 'fdClifford(pos)' },  // 74
  // ---- Knots and links (knots.wgsl.js, knots.js) ----
  { name: 'trefoil', kind: 'surface', cam: 3.2, de: 'knot_trefoil(pos)' },  // 75
  { name: 'figure8', kind: 'surface', cam: 3.2, de: 'knot_figure8(pos)' },  // 76
  { name: 'threetwist', kind: 'surface', cam: 3.2, de: 'knot_threetwist(pos)' },  // 77
  { name: 'stevedore', kind: 'surface', cam: 3.2, de: 'knot_stevedore(pos)' },  // 78
  { name: 'granny', kind: 'surface', cam: 3.2, de: 'knot_granny(pos)' },  // 79
  { name: 'borromean', kind: 'surface', cam: 3.2, de: 'knot_borromean(pos)' },  // 80
  { name: 'whitehead', kind: 'surface', cam: 3.2, de: 'knot_whitehead(pos)' },  // 81
  { name: 'torusknot', kind: 'surface', cam: 3.2, de: 'torusKnot(pos)' },  // 82
  // ---- More implicit surfaces ----
  { name: 'lidinoid', kind: 'surface', cam: 3.2, de: 'catTwisted(pos, true)' },  // 83
  { name: 'fischerkoch', kind: 'surface', cam: 3.2, de: 'catTwisted(pos, false)' },  // 84
  { name: 'chmutov', kind: 'surface', cam: 3.4, de: 'catChmutov(pos)' },  // 85
  // ---- Meshes (meshes.js, mesh.wgsl.js) ----
  { name: 'kleinbottle', kind: 'mesh', cam: 3.4 },  // 86
  { name: 'boy', kind: 'mesh', cam: 3.2 },  // 87
  { name: 'costa', kind: 'mesh', cam: 3.5 },  // 88
  { name: 'calabiyau', kind: 'mesh', cam: 3.7 },  // 89
  { name: 'supershape', kind: 'mesh', cam: 3.2 },  // 90
  { name: 'harmonic', kind: 'mesh', cam: 3.2 },  // 91
  { name: 'hyperboloidone', kind: 'mesh', cam: 3.4 },  // 92
  { name: 'hyperboloidtwo', kind: 'mesh', cam: 3.4 },  // 93
  { name: 'tanglecube', kind: 'mesh', cam: 3.4 },  // 94
  { name: 'enneper', kind: 'mesh', cam: 3.3 },  // 95
  { name: 'roman', kind: 'mesh', cam: 3.2 },  // 96
  { name: 'dini', kind: 'mesh', cam: 3.4 },  // 97
  { name: 'helicoid', kind: 'mesh', cam: 3.4 },  // 98
];

export const SHAPE_NAMES = SHAPES.map((s) => s.name);
// What the HUD shows: the name, unless a historical one would mislead.
export const HUD_NAMES = SHAPES.map((s) => s.hud ?? s.name);
export const FRACTAL_IDS = Object.fromEntries(SHAPES.map((s, i) => [s.name, i]));
export const CAM_RADIUS = SHAPES.map((s) => s.cam);

// Kind -> the number the uniform block carries for the post chain.
export const KINDS = { surface: 0, line: 1, volume: 2, mesh: 3 };

export function shapeKind(id) {
  return SHAPES[id]?.kind ?? 'surface';
}
