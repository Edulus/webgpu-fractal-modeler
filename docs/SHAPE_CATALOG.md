# Shape Catalogue Plan

How the shapes are organised, what has been built, and what comes next. This is
the working plan behind the Family → Type → Shape picker. For the deeper
research notes on individual candidates — selection criteria, density traps,
models to avoid — see [FUTURE_MODELS.md](FUTURE_MODELS.md).

## 1. Principle

Shapes are grouped by **the branch of mathematics that defines them**, not by
how they look or how they are computed. The previous menu mixed all three, which
put the Menger sponge under "Cube lattices" because it is made of cubes, filed
the Apollonian packing apart from the Kleinian groups whose limit set it is, and
mixed algebraic geometry with differential geometry under "Surfaces".

Two further rules:

- **Proper names in the menu.** "Envelope, octahedral seed" became *Stella
  octangula*; "Envelope, dodecahedral seed" became *Small stellated
  dodecahedron*.
- **Type versus preset.** Original constructions that are not standard
  mathematical objects keep their descriptive names but are marked as presets of
  the type they belong to — *Studded surface (preset)* and *Polar bloom / Ornate
  planet (preset)* under Sphere packings.

## 2. The menu

Seven families. Each `<optgroup>` in `index.html` is one **type** and carries its
family in `data-family`, so that markup *is* the catalogue: the Family and Type
dropdowns are built from it at runtime (`src/catalog.js`), and without
JavaScript it still works as one grouped list.

| Family | Type | Shapes |
|---|---|---|
| **Fractals** | Escape-time | Mandelbulb, Mandelbox, Quaternion Julia, Tetrabrot |
| | Self-similar (IFS) | Menger sponge, Sierpiński tetrahedron, Octahedron flake, Jerusalem cube, Cantor dust, Stella octangula fractal |
| | Kaleidoscopic and folding | Kaleidoscopic IFS (octahedral) |
| **Packings and groups** | Sphere packings | Canonical Apollonian (Descartes), Apollonian packing (inversion), Nested sphere packing, Kleinian packing {5,3,6}, *Studded surface (preset)*, *Polar bloom / Ornate planet (preset)* |
| | Group limit sets | Kleinian limit set, Kissing Schottky (parabolic), Schottky (hyperbolic) |
| **Tessellations** | Hyperbolic honeycombs | {5,3,4} and {4,3,5}, each regular, truncated and omnitruncated |
| | Euclidean honeycombs and space-fillers | Engel plesiohedron, Cubic, Tetrahedral–octahedral, Rhombic dodecahedral, Bitruncated cubic (Kelvin) |
| | Aperiodic order | Icosahedral quasicrystal |
| **Surfaces** | Triply periodic minimal surfaces | Gyroid, Schwarz P, Schwarz D, Neovius, Schoen I-WP, Lidinoid, Fischer–Koch S |
| | Algebraic surfaces | Barth sextic (65 nodes), Cayley nodal cubic (4), Clebsch diagonal cubic (27 lines), Kummer quartic (16), Chmutov (54 at degree 6) |
| | Ruled surfaces | Hyperboloid of one sheet, Hyperbolic paraboloid |
| | One-sided surfaces | Klein bottle, Boy's surface, Roman surface |
| | Minimal surfaces | Helicoid to catenoid, Enneper's surface, Costa's surface |
| | Constant negative curvature | Dini's surface |
| | Tori and higher genus | Horn torus, Spindle torus, Linked tori (Hopf link), Genus-two surface |
| | Superquadrics and supershapes | Superquadric, Supertoroid, Superhyperboloids of one and two sheets, Supershape, Spherical harmonics, Tanglecube |
| **Polyhedra** | Stellated and star polyhedra | Stella octangula, Small stellated dodecahedron, Great dodecahedron, Great stellated dodecahedron |
| | Compounds | Compound of five tetrahedra, Compound of five cubes |
| **Curves and dynamics** | Strange attractors | Aizawa, Lorenz, Rössler, Thomas, Halvorsen, Dadras, Chen, Sprott (case B), Rabinovich–Fabrikant |
| **Fields and assemblies** | Volumetric fields | Cosmic Web |
| | Procedural assemblies | Ziggurat, Cube stack |

67 shapes: the original 32, plus 35 added with this plan.

## 3. How a shape is registered

`src/shapes.js` is the single registry. A shape's **id is its index**, and each
entry is `{ name, kind, cam, de, seam?, hud? }`; the file's header documents the
fields. `kind` is `surface`, `line` or `volume`, `cam` is the orbit distance that
frames it, and `de` is the WGSL call that evaluates a surface's estimator.

Everything else is derived, including the shader: `raymarchWGSL(id)` compiles a
module around `de`, and the post chain is told only the kind.

**Never reorder or delete an entry**: a shipped id must keep meaning the same
shape. New shapes are appended.

### Checklist for a new surface

1. Write the estimator (new ones go in `src/shaders/catalog.wgsl.js`).
2. Append `{ name, kind: 'surface', cam, de: 'myEstimator(pos)' }` to `SHAPES`.
3. Add an `<option>` under the right type in `index.html`, and a note in `NOTES`.
4. `node tools/registry.test.js` checks the estimator exists and the shape is
   selectable and described; `tools/shader-check.html` compiles every shader.

### Checklist for a new attractor

1. Add its definition to `src/attractors.js` with a **measured** fit.
2. Map the shape name to it in `ATTRACTOR_FOR_SHAPE`, and append
   `{ name, kind: 'line', cam }` to `SHAPES`.
3. Menu option and note, as above. `tools/attractor.test.js` re-measures every
   attractor: bounded, framed, finely stepped, positive Lyapunov exponent, and
   every uploaded vertex finite.

## 4. What was built, and how each was checked

### Strange attractors (6 added)

Each was integrated in Node and measured for boundedness, bounding box (to set
its fit) and largest Lyapunov exponent. The estimator was first validated on
Lorenz (0.897 against the published 0.906). Two commonly quoted parameter values
measured **non-chaotic** here and were replaced:

- **Thomas** at b = 0.208186 settles on a lopsided orbit (exponent 0.007); b = 0.18
  is chaotic (0.030) and symmetric.
- **Halvorsen** at a = 1.89 is periodic; Sprott's a = 1.27 is chaotic (0.774,
  published ~0.75).

**Rabinovich–Fabrikant** is compact, so its loops pile up: it uses a larger step
and a quarter of the usual point count, or additive blending saturates it to
white. Point counts are now per attractor.

A latent bug surfaced along the way: speeds were rounded to float32 before the
float64 minimum was subtracted, so the slowest sample could go fractionally
negative under a square root — one NaN vertex, which the bloom chain spreads into
a black rectangle. It affected the shipped **Lorenz** attractor as well as three
of the new ones. Fixed, and the test now checks every uploaded vertex.

### Surfaces (29 added)

Every estimator returns a lower bound on distance, so the march cannot step
through a surface:

- **Triply periodic minimal surfaces** divide the field by a *proven* bound on its
  gradient (√3, √6, 7√3, 8√3 times the frequency), as the gyroid does.
- **Algebraic surfaces** use |f| / |∇f| with the Barth sextic's guards (a gradient
  floor at the nodes, a step cap away from them), clipped to a ball.
- **Star polyhedra** use the k-th largest distance to the dodecahedron's face
  planes. k = 3 and k = 4 give the great dodecahedron and the great stellated
  dodecahedron; their vertex positions were measured (√5 along the icosahedron
  axes for k = 2 and 3, ≈5.32 along the dodecahedron axes for k = 4) and match
  the known solids. An order statistic of 1-Lipschitz functions is 1-Lipschitz.
- **Compounds** rotate one cube or tetrahedron by fifth-turns about a five-fold
  axis of the dodecahedron it is inscribed in.
- **IFS solids** use folds and scaling. The Jerusalem cube and the stella
  octangula fractal follow the *nearer* of two pieces, which is a heuristic, so
  their estimates are scaled by 0.8.
- **Euclidean honeycombs** are shrunk cells clipped to a ball, Engel-style: plane
  families for the cubic and tetrahedral–octahedral honeycombs, nearest-lattice-
  point Voronoi cells (FCC, BCC) for the rhombic dodecahedral and Kelvin ones.
- **Ruled surfaces** are drawn as string models — rods along both families of
  rulings — which shows what "ruled" means.
- **Horn and spindle tori** are thin shells with a quarter cut away so the
  self-contact and self-intersection can be seen.

## 5. Tension with the curation rules

[FUTURE_MODELS.md](FUTURE_MODELS.md) lists *models to avoid*, including
"arbitrary metaball clusters without a defined mathematical system" and
"elementary solids presented as standalone models". **Metaballs** and the
**superquadric** were added at the owner's request but sit against those rules;
the horn and spindle tori are closer to the line but carry real content in the
cutaway.

**Decided:** metaballs are withdrawn. The superquadric stays, now with sliders and two
relatives (session 8).

## 6. Next, by cost

The renderer has three ways of drawing — distance-estimated surfaces, line
trajectories, density volumes — and no triangle-mesh pipeline or simulation
step. That sets the cost of each remaining type.

**Moderate: new geometry, existing renderer**

- Knots and links as tubes: trefoil, figure-eight, torus knots, Borromean rings.
- Space-filling curves as tubes: 3D Hilbert curve.
- The remaining compact regular hyperbolic honeycombs, {3,5,3} and {5,3,5}, which
  complete the set of four. Needs the honeycomb code extended to new groups.
- Kepler–Poinsot completion: the great icosahedron (a stellation of the
  icosahedron, not reachable by the dodecahedron layers used here).
- More compounds: five octahedra, ten tetrahedra, three cubes.
- Voronoi foams and Weaire–Phelan.
- L-system trees and fractal terrain (heightfield, as the ziggurat).
- Sphere packings FCC and HCP (cheap but visually plain; low priority).

**Expensive: needs new engine work**

- Simulation-grown forms — reaction–diffusion, diffusion-limited aggregation,
  crystal growth — need a compute step and stored state.
- Two-dimensional objects — circle packings, Ford circles, Penrose and
  Ammann–Beenker tilings, the Barnsley fern, the 2D Hilbert and Peano curves —
  need a decision on how to show a flat object in a 3D viewer (extrude, wrap on a
  sphere, or a flat mode). FUTURE_MODELS.md warns against 2D patterns engraved on
  primitives, so this wants care.

## 7. Open decisions

1. ~~Keep or withdraw metaballs and the superquadric~~: decided (section 5).
2. Whether to admit 2D-native types, and how to present them.
3. Order for the moderate tier. Suggested: knots and links (one tube estimator
   serves all of them), then 4D polytopes (same tubes), then the two remaining
   hyperbolic honeycombs.

## 8. Session log and next session

### State at the end of session 1 (branch `claude/shape-catalog`, not merged)

Done and verified:

- Shape registry (`src/shapes.js`), generated shader kind helpers, `mapDE`
  switch. All 32 original ids and camera distances checked identical.
- Family → Type → Shape picker, driven in a real browser: all seven families,
  type switching, renderer and description follow, every shape reachable, no
  errors.
- Six attractors: measured, tested, and rendered.
- NaN fix for attractor speeds, affecting the shipped **Lorenz** attractor too.
- All 25 test suites pass. All shader modules compile.

Built, compiled and tested, but **visual check incomplete** (software rendering
of the new surfaces was too slow to finish in session):

All of these have since been rendered (see session 2).

### Plan for session 2

1. **Finish the visual pass** on the 19 unrendered shapes plus the stella
   fractal. To keep it fast: render at 200×130 with 2 samples, at most three
   workers on this four-core machine, and look at them in batches of six rather
   than waiting for all. (TPMS-style shapes are slow under software rendering
   because a global gradient bound means many small steps; that is a software-GPU
   cost, not a real-hardware one.)
2. **Fix what the pass finds.** Already known:
   - Tori: rotate the cut so it faces sideways (or cut a wedge on the far side),
     and frame them from slightly above.
   - Kaleidoscopic IFS: tune scale/offset/twist, or switch to the icosahedral
     chamber, until it reads as an ornament.
   - Shapes likely to need framing tweaks: the algebraic surfaces (clip radius and
     scale were set from formulas, not looked at), the honeycombs (cell size).
3. ~~Decide on metaballs and the superquadric~~: done (section 5).
4. **Confirm on real hardware** that the picker feels right on a phone (the two
   dropdowns stack below 420px wide).
5. **Open the pull request** for `claude/shape-catalog`, merge when the owner
   agrees, and check the deployed page.
6. Then start the **moderate tier** (section 6), suggested order: knots and links
   → 4D polytopes → {3,5,3} and {5,3,5} honeycombs.

### Session 2: one shader per shape, and the visual pass

- Each shape now compiles its own shader (RENDERING_ENGINE.md, section 4.2), which
  made software rendering fast enough to finish the visual pass: all 29 catalogue
  surfaces were rendered and looked at.
- Horn and spindle tori: the cut now faces the opening view and the ring is tipped
  toward it. Kaleidoscopic IFS: new constants, chosen from a sweep of twelve; it is
  now a cube pierced by star-shaped tunnels. Linked tori and the genus-two surface
  were edge-on to the opening view and have been turned.
- Still open from the plan above: items 3 (metaballs and superquadric) and 4 (feel
  on a real phone), then the moderate tier.

### Session 3: Higher dimensions

A new family of eight, ids 67-74: the six regular 4D polytopes, the Hopf fibration
and the Clifford torus (`src/polytopes.js`, `src/shaders/fourd.wgsl.js`).

- All are measured as angles on the 3-sphere and brought to 3D by stereographic
  projection, for which the nearest point of a ball is known exactly. Every
  estimate is a true lower bound; `tools/polytopes.test.js` compares the polytopes
  with every one of their edges by brute force.
- The polytopes are generated from {p,q,r} alone. Points are folded by the four
  mirrors of the symmetry group, so 1200 edges cost about as much as 10.
- **4D spin** is a rate that the renderer integrates into **4D turn** (`rateOf` in
  `shape-params.js`). A spinning shape never settles, so it is not accumulated;
  with spin at 0 it is.
- Parts passing the projection point swell to infinity and are cut by a viewing
  ball. That is the geometry, not a fault.

### Session 4: Knots and links

Eight shapes, ids 75-82, in Curves and dynamics (`src/knots.js`,
`src/shaders/knots.wgsl.js`).

- A knot is a short list of waves; its WGSL is generated. `tools/knots.test.js`
  identifies each one from its determinant, Alexander polynomial and linking
  numbers, and checks that the thickest strand never touches its neighbour.
- Distance comes from the nearest chord, lowered by the sagitta so that it is safe,
  and is refined on the true curve only near the surface.
- Torus knots are measured on the 3-sphere, where one formula covers every pair of
  winding numbers, links included.

Next: the easy surfaces (Lidinoid, Fischer-Koch S, Chmutov), then a mesh pipeline
for Calabi-Yau, Boy's surface, the Klein bottle and Costa.

### Session 5: slow graphics hardware

A small integrated GPU (Intel UHD, Ice Lake GT1) nearly froze its desktop. The
quality ladder had a floor that was still too heavy, nothing left the GPU any idle
time, and the first frames were drawn large before anything had been measured.
`src/load.js` now measures each frame, starts small, shrinks the whole canvas when
the ladder has nothing left to give, rests a slow GPU between frames and never
queues more than two. The diagnostics panel shows the graphics chip, the cost of a
frame and the relief in force.

### Session 6: more surfaces

- **Lidinoid** and **Fischer-Koch S** (ids 83, 84) join the periodic minimal
  surfaces, with cell size and wall thickness. Their slope bounds are measured
  maxima plus 4%.
- **Chmutov** (id 85) has degree and level sliders. For even degrees it is finite, so
  it is not clipped. First-order distances fail near its many flat spots; because the
  polynomial is a sum of one term per axis, its second derivatives are easy to bound,
  and the step that follows from both never passes through the surface.

### Session 7: surfaces drawn as triangles

A second way of drawing, kind `mesh`, for surfaces known by a formula for their points
rather than for the distance to them: **Klein bottle**, **Boy's surface**, **Costa's
surface** and a **Calabi-Yau** cross-section (ids 86-89; `src/meshes.js`,
`src/shaders/mesh.wgsl.js`).

- Meshes write the same material targets as the raymarch, so palettes, glow and both
  kinds of averaging apply unchanged. Averaging blends in place, so each pixel must be
  written once: a depth pass, then shading where the depth matches, then the background
  where nothing did. The stencil settles ties.
- Shadows come from a map drawn only when the shape changes. Ambient occlusion is baked
  per vertex, for each side; Calabi-Yau has none, because it turns in 4D.
- **Windows** cuts openings, to show how a surface passes through itself.
- To add one: a builder in `meshes.js`, a style in `mesh.wgsl.js`, a registry entry,
  and a **Windows** parameter. Keep it near 100,000 triangles.
- `tools/mesh.test.js` checks the gluings, that Costa's surface is minimal and closes
  up, and that the Calabi-Yau points satisfy their equation.
- On a software renderer a frame costs 3-5 ms, against 21 for the gyroid.

### Session 8: superquadrics and supershapes

Metaballs are gone. The **superquadric** (66) is now a mesh with sliders, joined by the
**supertoroid** (65, the number metaballs had) and Gielis's **supershape** (90).

- Sliders rebuild the mesh, so these are small: under 30,000 triangles.
- Grid lines are placed on the corners and creases, which would otherwise look jagged.
- Superquadric normals come from the formula; the supershape's are measured.

### Session 9: harmonics, hyperboloids and the tanglecube

Four more meshes, ids 91-94, with sliders throughout.

- **Spherical harmonics**: degree, order and body. Grid lines sit on the circles where
  the wave is zero, so the lobes part cleanly. The test confirms each is harmonic.
- **Superhyperboloids** of one and two sheets share the superquadric's exponents.
- **Tanglecube** is the first mesh made from an equation: one eighth is cut into
  tetrahedra and mirrored (`mirroredSurface` in `meshes.js`, usable for any function
  unchanged by flipping the axes). The test counts its handles.
- A mesh with no natural grid can give a third grid coordinate, and its windows are cut
  from a lattice in space.
- `rel.atMost` lets one slider be limited by another, equality allowed.

### Session 10: four classical surfaces

Meshes 95-98, all given by a formula for their points.

- **Enneper's surface**, of any order from 1 to 6, followed as far out as you like.
- **Roman surface**, with a slider along Apéry's family to a Boy's surface.
- **Dini's surface**. Its rim is a sharp edge where the slope along the profile vanishes,
  so its normals come from the formula.
- **Helicoid to catenoid** bends in the shader and moves by itself. Every stage is a
  linear map of the same four numbers a vertex plus its grid coordinates, which a mesh
  style can now read (`at` in `mesh.wgsl.js`). It has no baked occlusion.
- `tools/mesh.test.js` checks that the minimal surfaces are minimal, that the bending
  stretches nothing, Steiner's equation, and Dini's constant curvature.
