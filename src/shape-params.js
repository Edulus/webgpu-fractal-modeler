// shape-params.js — which constants of which estimators are safe to expose,
// over what range, and what else has to move when they do.
//
// The rule this file exists to enforce: a shape is not parameterised until its
// constants have been measured. An earlier attempt gave every shape four
// sliders by applying a generic twist/stretch/warp deformation to the
// coordinates before the estimator saw them. That is a deformation applied TO
// mathematics rather than a parameter OF it, and it needed a hand-tuned
// distance divisor to stop sphere tracing from breaking. Shapes that have not
// been measured get no sliders here, and that is the correct state for them.
//
// `constraint` is the load-bearing field, not decoration. Ranges are chosen
// from measurement, and the constraint records what the measurement found and
// what depends on the value:
//
//   free       nothing else in the estimator moves with it.
//   derived    the shader must recompute something from it (`derives` names
//              what). A literal left in the shader instead is a silent bug:
//              the geometry changes and the distance bound does not.
//   relational must satisfy a condition involving another parameter of the same
//              shape (`rel`). Enforced twice -- clamped here AND in the shader
//              -- because the estimator must never be handed an invalid pair
//              however the uniform came to hold it. Three forms exist:
//                rel.below   -- must stay under a sibling's value.
//                rel.atMost  -- may reach a sibling's value but not pass it.
//                rel.locksTo -- is pinned to one value entirely unless a
//                               sibling meets a threshold (`rel.unless`). This
//                               is for a parameter whose whole VALIDITY, not
//                               merely its range, depends on another: the
//                               generalized Mandelbulb's angle ratios are only
//                               safe at power 8 and above, and below that the
//                               estimator marches through surfaces.
//   extent     changes the model's bounding radius. NOTHING may ship with this
//              until CAM_RADIUS is derived rather than tabled, because the
//              orbit distance is a per-shape constant that would silently stop
//              framing the object. tools/shape-params.test.js refuses it.
//   cost       materially changes marching cost. Allowed, but flagged, because
//              the quality governor will absorb it by lowering the rung.
export const CONSTRAINT_KINDS = ['free', 'derived', 'relational', 'extent', 'cost'];

// Which SYSTEM a number belongs to. Recorded explicitly because the two are easy
// to confuse and the confusion is one-way harmful: a rendering budget wired into
// the shape UI would let the user fight the adaptive governor, and the governor
// would win, so the control would appear broken rather than obviously wrong.
//
// Only 'geometry' may appear in this registry at all. 'quality' is listed so the
// distinction is written down and so the test has something to refuse.
export const PARAM_DOMAINS = {
  geometry: 'part of the mathematical object -- changing it changes what is drawn',
  quality: 'a rendering budget -- belongs to the adaptive governor, never to a shape',
};

// Iteration counts are where the two domains collide, because both are "how many
// times round the loop". A parameter carrying isIteration promises it is the
// MATHEMATICAL count -- the recursion depth of the object -- and the test checks
// that its estimator does not also read the governor's u.iterations, which would
// mean the two were fighting over the same loop.


// Two vec4 in the uniform block. Eight is not a target to fill -- most shapes
// use fewer, and a shape with none is normal.
export const PARAM_SLOTS = 8;

// Measured with a Node port of each estimator: rays are sphere-traced against a
// dense reference march at each value, reporting whether the object still
// exists, whether it has collapsed to a featureless ball, and whether the
// estimator has started marching through surfaces. Every range below is the
// clean interval that produced.
// Lower bound of the Descartes seed curvature: the symmetric tetrahedral case.
const APD_K_MIN = 1 + Math.sqrt(6) / 2;

// The controls every 4D shape shares. `extra` adds a shape's own.
function fourDimensional(...extra) {
  return [
    {
      slot: 0, key: 'turn4d', label: '4D turn',
      min: 0, max: 1, step: 0.002, default: 0,
      domain: 'geometry',
      constraint: { kind: 'free' },
      note: 'Rotation in the xw plane, in whole turns. A rotation moves every point '
          + 'rigidly in 4D, so any angle is safe; 0 to 1 is one full revolution. '
          + 'The object is unchanged and only its projection turns inside out.',
    },
    {
      slot: 1, key: 'spin4d', label: '4D spin',
      min: 0, max: 0.15, step: 0.005, default: 0.03,
      domain: 'geometry', rateOf: 'turn4d',
      constraint: { kind: 'free' },
      note: 'Turns per second added to the 4D turn. The renderer integrates it, so '
          + 'changing the speed never makes the object jump. At 0 the object holds '
          + 'still and the picture sharpens. The top speed is one turn in 7 seconds.',
    },
    {
      slot: 2, key: 'tilt4d', label: '4D tilt',
      min: 0, max: 1, step: 0.002, default: 0,
      domain: 'geometry',
      constraint: { kind: 'free' },
      note: 'A second 4D rotation, in the zw plane, applied before the turn. With '
          + 'both, every orientation path a 4D object offers but a 3D one cannot is '
          + 'reachable. Rigid, so safe at any angle.',
    },
    {
      slot: 3, key: 'thickness4d', label: 'Thickness',
      min: 0.4, max: 2, step: 0.02, default: 1,
      domain: 'geometry',
      constraint: { kind: 'free' },
      note: 'Multiplies the strut radius, which is subtracted from an exact distance, '
          + 'so no value can break the march. Below 0.4 the struts of the 120-cell '
          + 'are thinner than a pixel; above 2 its openings start to close.',
    },
    ...extra,
  ];
}

// Cell size and wall for the sheet around a repeating wave field.
function periodicSheet(cell, wall, wallMax) {
  return [
    {
      slot: 0, key: 'cellSize', label: 'Cell size',
      min: 0.9, max: 2.6, step: 0.01, default: cell,
      domain: 'geometry',
      constraint: { kind: 'derived', derives: ['frequency', 'slope bound'] },
      note: 'The distance after which the surface repeats. The frequency and the '
          + 'marching bound are both derived from it, so every value is safe. Small '
          + 'cells show more of the pattern; large ones let you see into it.',
    },
    {
      slot: 1, key: 'wallThickness', label: 'Wall thickness',
      min: 0.06, max: wallMax, step: 0.01, default: wall,
      domain: 'geometry',
      constraint: { kind: 'free' },
      note: 'Half the thickness of the sheet, in units of the field. It is taken from '
          + '|f| and so cannot affect the slope bound. Past the top of the range '
          + 'the passages are too narrow to see into.',
    },
  ];
}

// Windows cut into a mesh, so that one can see inside. Always slot 3.
const windows = (value) => ({
  slot: 3, key: 'windows', label: 'Windows',
  min: 0, max: 0.94, step: 0.01, default: value,
  domain: 'geometry',
  constraint: { kind: 'free' },
  note: 'Opens a rounded window in every cell of a grid drawn on the surface. At 0 it '
      + 'is solid; at the top only a net of thin strips is left. The surface itself '
      + 'does not change, and nothing is traced, so every value is safe.',
});

// The exponent of a supercircle, for the superquadric solids.
const corners = (slot, key, label, seen, value) => ({
  slot, key, label,
  min: 0.1, max: 3, step: 0.01, default: value,
  domain: 'geometry',
  constraint: { kind: 'free' },
  note: `How the shape is rounded ${seen}: near 0 square, 1 round, 2 a diamond with `
      + 'flat sides, and beyond that a star with hollow sides. Below 0.1 the corners '
      + 'are sharper than the mesh can show; above 3 the points become needles.',
});

const strandThickness = {
  slot: 0, key: 'thickness', label: 'Thickness',
  min: 0.35, max: 1.4, step: 0.01, default: 1,
  domain: 'geometry',
  constraint: { kind: 'free' },
  note: 'Multiplies the strand radius. The top is where strands would begin to '
      + 'touch: the test measures the smallest gap in every knot and requires the '
      + 'thickest strand to fit inside it, so the crossings always stay readable.',
};

export const SHAPE_PARAMS = {
  superquadric: [
    corners(0, 'profile', 'Profile', 'from the side', 1.48),
    corners(1, 'outline', 'Outline', 'from above', 0.5),
    windows(0),
  ],
  supertoroid: [
    corners(0, 'profile', 'Profile', 'across the ring', 2.4),
    corners(1, 'outline', 'Outline', 'from above', 0.6),
    {
      slot: 2, key: 'hole', label: 'Hole',
      min: 0.05, max: 3, step: 0.01, default: 0.7,
      domain: 'geometry',
      constraint: { kind: 'free' },
      note: 'The radius of the hole, taking half the width of the ring as 1. The whole is '
          + 'scaled to stay the same size. At 0 the sides would meet in the middle.',
    },
    windows(0),
  ],
  harmonic: [
    {
      slot: 0, key: 'degree', label: 'Degree',
      min: 1, max: 9, step: 1, default: 5, integer: true,
      domain: 'geometry',
      constraint: { kind: 'free' },
      note: 'How many waves fit round the sphere, called l. In an atom, 1, 2 and 3 are the '
          + 'p, d and f orbitals. Above 9 the lobes are too many to tell apart.',
    },
    {
      slot: 1, key: 'order', label: 'Order',
      min: 0, max: 9, step: 1, default: 3, integer: true,
      domain: 'geometry',
      constraint: { kind: 'relational', rel: { atMost: 'degree' } },
      note: 'How many of those waves run round the axis, called m, so it can never exceed '
          + 'the degree. At 0 the shape is stacked rings; at the most it is a flower.',
    },
    {
      slot: 2, key: 'body', label: 'Body',
      min: 0, max: 0.95, step: 0.01, default: 0,
      domain: 'geometry',
      constraint: { kind: 'free' },
      note: 'At 0 only the lobes, as chemists draw orbitals. Raising it adds a sphere under '
          + 'the waves, until they are ripples on a ball. At 1 there would be no waves.',
    },
    windows(0),
  ],
  hyperboloidone: [
    corners(0, 'profile', 'Waist', 'at the waist', 1),
    corners(1, 'outline', 'Outline', 'from above', 1.7),
    {
      slot: 2, key: 'height', label: 'Height',
      min: 0.4, max: 4, step: 0.01, default: 1.8,
      domain: 'geometry',
      constraint: { kind: 'free' },
      note: 'Where the surface is cut off, above and below, taking the waist as 1 wide. The '
          + 'whole is scaled to stay the same size. The surface itself never ends.',
    },
    windows(0),
  ],
  hyperboloidtwo: [
    corners(0, 'profile', 'Tips', 'at the tips', 1),
    corners(1, 'outline', 'Outline', 'from above', 1.7),
    {
      slot: 2, key: 'width', label: 'Width',
      min: 0.4, max: 4, step: 0.01, default: 1.8,
      domain: 'geometry',
      constraint: { kind: 'free' },
      note: 'How wide each bowl grows before it is cut off, taking half the gap between the '
          + 'tips as 1. The whole is scaled to stay the same size.',
    },
    windows(0),
  ],
  tanglecube: [
    {
      slot: 0, key: 'openness', label: 'Openness',
      min: -10, max: 18, step: 0.1, default: 11.8,
      domain: 'geometry',
      constraint: { kind: 'free' },
      note: 'The constant in the equation. Below 6.25 the cube is closed; from there to '
          + '12.5 tunnels run through every face; above that it is eight separate blobs, '
          + 'which vanish at 18.75.',
    },
    windows(0),
  ],
  supershape: [
    {
      slot: 0, key: 'points', label: 'Points',
      min: 0, max: 12, step: 1, default: 12, integer: true,
      domain: 'geometry',
      constraint: { kind: 'free' },
      note: 'How many times the shape repeats round its axis. Whole numbers only, since '
          + 'otherwise it would not close up. 0 is plain round.',
    },
    {
      slot: 1, key: 'layers', label: 'Layers',
      min: 0, max: 12, step: 1, default: 6, integer: true,
      domain: 'geometry',
      constraint: { kind: 'free' },
      note: 'The same count for the curve that runs from pole to pole, so it sets how many '
          + 'tiers the shape has. 0 leaves that curve a plain half-circle.',
    },
    {
      slot: 2, key: 'spread', label: 'Softness',
      min: 0.4, max: 4, step: 0.01, default: 1.7,
      domain: 'geometry',
      constraint: { kind: 'free' },
      note: 'The exponent n1 of the formula. High values draw every direction towards the '
          + 'same radius; low ones deepen the valleys. Below 0.4 only needles are left.',
    },
    windows(0),
    {
      slot: 4, key: 'bulge', label: 'Petals',
      min: 0.2, max: 4, step: 0.01, default: 3.6,
      domain: 'geometry',
      constraint: { kind: 'free' },
      note: 'The exponents n2 and n3, kept equal so that every whole number of points '
          + 'closes up. Below 2 the points are sharp creases; at 2 the shape is a sphere; '
          + 'above 2 it swells between them into rounded petals.',
    },
  ],
  kleinbottle: [windows(0.7)],
  boy: [windows(0)],
  roman: [
    {
      slot: 0, key: 'blend', label: 'Towards Boy',
      min: 0, max: 1, step: 0.01, default: 0,
      domain: 'geometry',
      constraint: { kind: 'free' },
      note: 'Apéry\'s family: 0 is the Roman surface, 1 a Boy\'s surface. On the way the '
          + 'six pinch points meet in pairs and vanish. Every value is a closed surface.',
    },
    windows(0),
  ],
  enneper: [
    {
      slot: 0, key: 'order', label: 'Order',
      min: 1, max: 6, step: 1, default: 1, integer: true,
      domain: 'geometry',
      constraint: { kind: 'free' },
      note: 'The rim rises and falls one time more than this. 1 is Enneper\'s own; every '
          + 'order is a minimal surface. Above 6 the waves are too fine to follow.',
    },
    {
      slot: 1, key: 'reach', label: 'Reach',
      min: 0.4, max: 2.2, step: 0.01, default: 1.6,
      domain: 'geometry',
      constraint: { kind: 'free' },
      note: 'How far out the surface is followed. A small piece is a saddle; further out '
          + 'the wings curl over and pass through each other. It has no end; beyond 2.2 '
          + 'the wings hide the middle.',
    },
    windows(0),
  ],
  dini: [
    {
      slot: 0, key: 'twist', label: 'Twist',
      min: 0.05, max: 0.5, step: 0.005, default: 0.2,
      domain: 'geometry',
      constraint: { kind: 'free' },
      note: 'How far it climbs as it turns. Near 0 the turns close up into a '
          + 'pseudosphere, and would lie on top of one another at 0 itself.',
    },
    {
      slot: 1, key: 'turns', label: 'Turns',
      min: 1, max: 4, step: 0.25, default: 2,
      domain: 'geometry',
      constraint: { kind: 'free' },
      note: 'How many times it winds round. The mesh grows with it, to about 66,000 '
          + 'triangles at 4.',
    },
    windows(0),
  ],
  helicoid: [
    {
      slot: 0, key: 'bend', label: 'Bend',
      min: 0, max: 1, step: 0.002, default: 0,
      domain: 'geometry',
      constraint: { kind: 'free' },
      note: 'The stage of the bending: the helicoid at 0, the catenoid at 0.25, their '
          + 'mirror images at 0.5 and 0.75, and back at 1. Nothing is stretched on the way.',
    },
    {
      slot: 1, key: 'bendrate', label: 'Bending speed',
      min: 0, max: 0.15, step: 0.005, default: 0.05,
      domain: 'geometry', rateOf: 'bend',
      constraint: { kind: 'free' },
      note: 'Rounds per second added to the bend. The renderer integrates it, so changing '
          + 'the speed never makes the surface jump. At 0 it holds its shape.',
    },
    windows(0),
  ],
  costa: [
    {
      slot: 0, key: 'reach', label: 'Reach',
      min: 0.5, max: 2.4, step: 0.01, default: 1.5,
      domain: 'geometry',
      constraint: { kind: 'free' },
      note: 'How far out the surface is followed before it is cut off; the picture is '
          + 'scaled so that the cut stays the same size. The surface has no end. '
          + 'Beyond 2.4 the middle, where everything happens, becomes too small.',
    },
    windows(0),
  ],
  calabiyau: [
    ...fourDimensional().filter((p) => p.key === 'turn4d' || p.key === 'spin4d'),
    {
      slot: 2, key: 'degree', label: 'Degree',
      min: 3, max: 8, step: 1, default: 5, integer: true,
      domain: 'geometry',
      constraint: { kind: 'free' },
      note: 'The power n in the equation, which gives n squared patches. 5 is the case '
          + 'from string theory. Each degree is a new mesh, built when it is chosen; '
          + 'above 8 the patches are too small to tell apart.',
    },
    windows(0),
  ],
  lidinoid: periodicSheet(1.5, 0.13, 0.5),
  fischerkoch: periodicSheet(1.5, 0.2, 0.7),
  chmutov: [
    {
      slot: 0, key: 'degree', label: 'Degree',
      min: 4, max: 12, step: 2, default: 6, integer: true,
      domain: 'geometry',
      constraint: { kind: 'free' },
      note: 'The degree of the Chebyshev polynomial. Only even degrees close up into '
          + 'a finite object. The step bound is computed from the degree, so all are '
          + 'safe; beyond 12 the lobes are too small to make out.',
    },
    {
      slot: 1, key: 'level', label: 'Level',
      min: -1, max: 1, step: 0.02, default: -1,
      domain: 'geometry',
      constraint: { kind: 'free' },
      note: 'The value the three polynomials must add up to. At -1 separate lobes just '
          + 'touch in points, 54 of them at degree 6; between the ends the surface is '
          + 'smooth; at 1 its windows close to points.',
    },
  ],
  trefoil: [strandThickness],
  figure8: [strandThickness],
  threetwist: [strandThickness],
  stevedore: [strandThickness],
  granny: [strandThickness],
  borromean: [strandThickness],
  whitehead: [strandThickness],
  torusknot: [
    strandThickness,
    {
      slot: 1, key: 'around', label: 'Times around',
      min: 1, max: 12, step: 1, default: 7, integer: true,
      domain: 'geometry',
      constraint: { kind: 'derived', derives: ['strand radius'] },
      note: 'How often the strand circles the axis. If this and the other number '
          + 'share a factor, the knot separates into that many linked rings. The '
          + 'strand radius is derived from both, so strands never merge.',
    },
    {
      slot: 2, key: 'through', label: 'Times through',
      min: 1, max: 12, step: 1, default: 3, integer: true,
      domain: 'geometry',
      constraint: { kind: 'derived', derives: ['strand radius'] },
      note: 'How often the strand passes through the hole. 2 and 3 make the '
          + 'trefoil, 2 and 5 the cinquefoil; 1 with anything is no knot at all. '
          + 'Beyond 12 the strands are too fine to follow.',
    },
  ],

  cell5: fourDimensional(),
  cell8: fourDimensional(),
  cell16: fourDimensional(),
  cell24: fourDimensional(),
  cell120: fourDimensional(),
  cell600: fourDimensional(),
  hopf: fourDimensional({
    slot: 4, key: 'fibres', label: 'Fibres',
    min: 6, max: 30, step: 1, default: 16, integer: true,
    domain: 'geometry',
    constraint: { kind: 'free' },
    note: 'Circles on the middle torus; the others carry fewer so that spacing is '
        + 'even. The nearest one is found by rounding, so the count costs nothing. '
        + 'Above 30 neighbouring circles touch at the default thickness.',
  }),
  clifford: fourDimensional({
    slot: 4, key: 'squares', label: 'Squares',
    min: 4, max: 28, step: 1, default: 14, integer: true,
    domain: 'geometry',
    constraint: { kind: 'free' },
    note: 'Openings around each of the two directions of the flat torus. Found by '
        + 'rounding, so the count costs nothing. Above 28 the ribs meet and the '
        + 'openings close at the default thickness.',
  }),

  mandelbulb: [
    {
      slot: 0, key: 'power', label: 'Power',
      min: 2, max: 16, step: 0.05, default: 8,
      domain: 'geometry',
      constraint: { kind: 'free' },
      note: 'The exponent of the triplex power. Measured clean from 2 to 20; at '
          + '1.5 the estimator marched through surfaces on 3 rays in 160, so the '
          + 'range starts at 2 -- which is also where the escape-time '
          + 'construction stops being a Mandelbulb.',
      replaces: 'Power previously breathed between 7 and 9 on a timer. A value '
              + 'cannot be both animated and controlled, so the slider owns it '
              + 'and the default is the reduced-motion value.',
    },
    {
      slot: 1, key: 'bailout', label: 'Bailout',
      min: 2, max: 16, step: 0.1, default: 2.2,
      domain: 'geometry',
      constraint: { kind: 'free' },
      note: 'Escape radius. Its floor is set by the mathematics rather than by '
          + 'a failure: no overshoot was measured anywhere from 1.2 up, but a '
          + 'point with |z| > 2 provably escapes, so a bailout below 2 truncates '
          + 'the set instead of resolving it. Above that floor it does almost '
          + 'nothing at the default power, and is worth reaching for only at low '
          + 'ones -- raising it from 2 to 16 moves 0.00% of rendered pixels at '
          + 'power 8, 0.44% at power 4 and 14.5% at power 2. At high powers the '
          + 'escape is too violent for the radius to matter: once |z| passes 2 '
          + 'the next iteration throws it to roughly 2^8, far beyond any bailout '
          + 'in range, so the extra iterations only ever befall points that have '
          + 'already left. The surface is fixed by the points that stay.',
    },
    // The generalized family. v^n = r^n <sin(p*th)cos(q*ph), sin(p*th)sin(q*ph),
    // cos(p*th)>, where the classic sets p = q = n. Exposing p and q as RATIOS
    // of the power rather than as absolute multipliers is what keeps Power
    // meaning what it always meant: at ratio 1 the map is exactly the classic
    // one, so the defaults reproduce the existing shape bit for bit.
    {
      slot: 2, key: 'polarRatio', label: 'Polar ratio',
      min: 0.25, max: 1.75, step: 0.01, default: 1,
      domain: 'geometry',
      constraint: { kind: 'relational', rel: { locksTo: 1, unless: { param: 'power', atLeast: 8 } } },
      note: 'Multiplies the polar angle by power * this, instead of by power. '
          + 'Valid only at power 8 and above, and the threshold is measured over '
          + 'the whole reachable space rather than chosen cautiously. Two '
          + 'separate things fail below it. At power 2, seven of thirteen ratio '
          + 'pairs march through surfaces, because the shipped dr rule assumes '
          + 'the map is conformal and the ratios break that. At power 4 nothing '
          + 'overshoots but the extent still swings 2.6x across the ratios, which '
          + 'the tabled CAM_RADIUS cannot follow. Only from 8 up are both quiet: '
          + 'zero overshoot and the extent moving about 5%.',
    },
    {
      slot: 3, key: 'azimuthRatio', label: 'Azimuth ratio',
      min: 0.25, max: 1.75, step: 0.01, default: 1,
      domain: 'geometry',
      constraint: { kind: 'relational', rel: { locksTo: 1, unless: { param: 'power', atLeast: 8 } } },
      note: 'Multiplies the azimuthal angle by power * this. Setting the two '
          + 'ratios differently is what breaks the rotational symmetry and turns '
          + 'one shape into a family; leaving both at 1 is the classic '
          + 'Mandelbulb exactly. Same measured power floor as the polar ratio.',
    },
  ],

  mandelbox: [
    {
      slot: 0, key: 'boxScale', label: 'Scale',
      min: -3, max: -1.5, step: 0.01, default: -1.85,
      domain: 'geometry',
      constraint: { kind: 'free' },
      note: 'The fold scale. Measured overshoot at -1.2 (3 rays) and -0.8 (12), '
          + 'so |scale| must stay above about 1.5 -- below it the iteration '
          + 'contracts instead of escaping. The positive branch 2..3 is clean '
          + 'and is a different-looking family, but a contiguous slider cannot '
          + 'reach it without crossing the middle, where 1.5 measured as a '
          + 'featureless ball that also overshot.',
    },
    {
      slot: 1, key: 'minRadius', label: 'Min radius',
      min: 0.05, max: 1.9, step: 0.005, default: 0.35,
      domain: 'geometry',
      constraint: { kind: 'relational', rel: { below: 'fixedRadius' } },
      note: 'Inner radius of the sphere fold. The upper bound is not a measured '
          + 'limit of its own: overshoot appeared at exactly minRadius 1.2 '
          + 'against fixedRadius 1.0, i.e. the moment the inner radius passed '
          + 'the outer one and the two fold branches inverted. It is therefore '
          + 'held below fixedRadius rather than below a constant.',
    },
    {
      slot: 2, key: 'fixedRadius', label: 'Fixed radius',
      min: 0.3, max: 2, step: 0.01, default: 1,
      domain: 'geometry',
      constraint: { kind: 'free' },
      note: 'Outer radius of the sphere fold. Clean throughout; past 2.0 the '
          + 'solid thins and starts leaving the frame (hit rate 97% at 2.0, '
          + '69% at 2.5), which is where the range stops.',
    },
  ],

  menger: [
    {
      slot: 0, key: 'mengerDepth', label: 'Recursion depth',
      min: 1, max: 8, step: 1, default: 5, integer: true,
      domain: 'geometry',
      isIteration: true,
      constraint: { kind: 'cost' },
      note: 'How many times the cross is carved out. This is the mathematical '
          + 'recursion depth and is deliberately separate from the governor\'s '
          + 'iteration budget -- deMenger never read u.iterations, so nothing is '
          + 'being taken away from the governor here. Measured clean at every '
          + 'depth from 0 to 8 with no overshoot; the range starts at 1 because '
          + 'depth 0 is an uncarved cube rather than a sponge.',
    },
  ],

  julia: [
    {
      slot: 0, key: 'juliaCx', label: 'c · real',
      min: -0.55, max: 0.55, step: 0.005, default: 0.35,
      domain: 'geometry',
      constraint: { kind: 'free' },
      note: 'Real component of the quaternion constant.',
      replaces: 'c previously orbited on a timer. The slider owns it now; the '
              + 'defaults are the pose that timer held at t = 0.',
    },
    {
      slot: 1, key: 'juliaCy', label: 'c · i',
      min: -0.55, max: 0.55, step: 0.005, default: 0,
      domain: 'geometry',
      constraint: { kind: 'free' },
      note: 'First imaginary component. Zero by default, which is where the old '
          + 'animation started it; moving it off zero breaks the symmetry the '
          + 'default pose has about that axis.',
    },
    {
      slot: 2, key: 'juliaCz', label: 'c · j',
      min: -0.55, max: 0.55, step: 0.005, default: 0.1512717,
      domain: 'geometry',
      constraint: { kind: 'free' },
      note: 'Second imaginary component. The default is 0.28*cos(1), the value '
          + 'the old animation held at t = 0.',
    },
    {
      slot: 3, key: 'juliaCw', label: 'c · k',
      min: -0.55, max: 0.55, step: 0.005, default: 0.18,
      domain: 'geometry',
      constraint: { kind: 'free' },
      note: 'Third imaginary component. Every component shares one measured '
          + 'range: each was swept independently and each stayed clean to about '
          + '±0.6, beyond which the set thins towards empty and the estimator '
          + 'begins to overshoot -- 0.55 keeps the whole cube of combinations '
          + 'inside the interval that measured clean.',
    },
  ],

  // Keyed by the historical name of id 8 (see shapes.js). The menu calls it the
  // canonical Apollonian / Descartes packing.
  penrose: [
    {
      slot: 0, key: 'seedCurvature', label: 'Seed curvature κ',
      min: APD_K_MIN, max: 3.2, step: 0.005, default: APD_K_MIN,
      domain: 'geometry',
      constraint: { kind: 'derived', derives: ['fourth seed curvature', 'dual inversion spheres'] },
      note: 'Curvature of three equal inner seed spheres inside the unit enclosing sphere. '
          + 'The fourth inner curvature is solved from the 3D Soddy-Gossett / Descartes '
          + 'equation, so it is deliberately not another slider. The lower bound '
          + '1+sqrt(6)/2 is the symmetric tetrahedral configuration where all four inner '
          + 'spheres are equal. The interval through 3.2 was checked for real Descartes '
          + 'roots, pairwise tangency, valid dual inversions, and conservative marching.',
    },
    {
      slot: 1, key: 'recursionDepth', label: 'Recursion depth',
      min: 4, max: 24, step: 1, default: 18, integer: true,
      domain: 'geometry',
      isIteration: true,
      constraint: { kind: 'cost' },
      note: 'Maximum dual-Apollonian group-word depth used to resolve progressively '
          + 'smaller tangent spheres. It is a mathematical truncation of the infinite '
          + 'packing, not the adaptive renderer iteration budget. Higher values reveal '
          + 'smaller generations and cost more distance-estimator work.',
    },
  ],

  gyroid: [
    {
      slot: 0, key: 'cellSize', label: 'Cell size',
      min: 0.65, max: 2.0, step: 0.01, default: 1.14239733,
      domain: 'geometry',
      constraint: { kind: 'derived', derives: ['frequency', 'Lipschitz bound'] },
      note: 'The cubic unit-cell period a. Frequency is derived as 2*pi/a and the '
          + 'sphere-tracing divisor is derived from that same frequency as '
          + 'sqrt(3)*frequency, so every positive value remains mathematically '
          + 'conservative. The UI range keeps the finest cells within a practical '
          + 'interactive cost and still shows multiple repeats at the coarse end. '
          + 'The default is 2*pi/5.5, reproducing the previously shipped geometry.',
    },
    {
      slot: 1, key: 'levelOffset', label: 'Level offset',
      min: -0.3, max: 0.3, step: 0.01, default: 0,
      domain: 'geometry',
      constraint: { kind: 'free' },
      note: 'Selects the isosurface f = t. The full -0.3..0.3 range is exactly the '
          + 'family the previous autonomous animation traversed, so this hands an '
          + 'already-exercised interval to the user without extending it.',
      replaces: 'Level previously oscillated as 0.3*sin(time*0.08). The slider '
              + 'owns the value now, so the autonomous geometry animation is removed.',
    },
    {
      slot: 2, key: 'wallThickness', label: 'Wall thickness',
      min: 0.17, max: 0.51, step: 0.01, default: 0.34,
      domain: 'geometry',
      constraint: { kind: 'free' },
      note: 'Half-thickness h of the solid sheet around the selected level set. '
          + 'It is a constant subtraction from |f-t| and therefore does not change '
          + 'the field gradient or its Lipschitz safety bound. The initial range is '
          + 'a conservative half-to-one-and-a-half-times span around the shipped '
          + '0.34 value while preserving 0.34 exactly as the default.',
    },
  ],
};

// The range a parameter can actually reach RIGHT NOW, given its siblings.
// Separate from its declared range because a relational constraint narrows it as
// another value moves, and the UI has to be able to say so rather than letting a
// slider silently refuse to go where it appears able to.
export const REL_MARGIN = 0.01;

export function effectiveRange(shape, key, values) {
  const list = paramsFor(shape);
  const p = list.find((q) => q.key === key);
  if (!p) return null;
  const rel = p.constraint?.rel;
  const labelOf = (k) => list.find((q) => q.key === k)?.label ?? k;

  // A lock is not a narrowed range but a closed one: the parameter has a single
  // admissible value until its precondition is met. Reported as a range of zero
  // width so the UI can render it as an immovable slider and say why, rather
  // than as a control that silently refuses to move.
  if (rel?.locksTo !== undefined && rel.unless) {
    const gate = Number(values?.[rel.unless.param]);
    const met = Number.isFinite(gate) && gate >= rel.unless.atLeast;
    if (!met) {
      return {
        min: rel.locksTo,
        max: rel.locksTo,
        locked: true,
        lockedAt: rel.locksTo,
        lockedBy: rel.unless.param,
        lockedByLabel: labelOf(rel.unless.param),
        needs: rel.unless.atLeast,
        cappedBy: null,
        cappedByLabel: null,
      };
    }
  }

  let max = p.max;
  let cappedBy = null;
  const sibling = rel?.below ?? rel?.atMost;
  if (sibling !== undefined && values?.[sibling] !== undefined) {
    const limit = Number(values[sibling]) - (rel.below ? REL_MARGIN : 0);
    if (limit < max) {
      max = Math.max(p.min, limit);
      cappedBy = sibling;
    }
  }
  return {
    min: p.min, max, locked: false,
    cappedBy, cappedByLabel: cappedBy ? labelOf(cappedBy) : null,
  };
}

export function paramsFor(shape) {
  return SHAPE_PARAMS[shape] || [];
}

export function defaultsFor(shape) {
  const out = {};
  for (const p of paramsFor(shape)) out[p.key] = p.default;
  return out;
}

const clampTo = (v, p) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return p.default;
  const c = Math.min(p.max, Math.max(p.min, n));
  return p.integer ? Math.round(c) : c;
};

// Clamp to each parameter's own range, then apply the relational constraints.
// Both halves matter: a value inside its own range can still be invalid against
// another parameter, which is exactly the Mandelbox fold-radius case.
export function clampParams(shape, values) {
  const out = {};
  const list = paramsFor(shape);
  for (const p of list) out[p.key] = clampTo(values?.[p.key], p);
  for (const p of list) {
    const rel = p.constraint?.rel;
    if (!rel) continue;
    if (rel.locksTo !== undefined && rel.unless) {
      const gate = Number(out[rel.unless.param]);
      if (!(Number.isFinite(gate) && gate >= rel.unless.atLeast)) out[p.key] = rel.locksTo;
    }
    if (rel.below !== undefined && out[rel.below] !== undefined) {
      // Strictly below, with a margin, so equality cannot sneak through and
      // make the two fold branches degenerate.
      out[p.key] = Math.min(out[p.key], out[rel.below] - REL_MARGIN);
      out[p.key] = Math.max(out[p.key], p.min);
    }
    if (rel.atMost !== undefined) out[p.key] = Math.max(p.min, Math.min(out[p.key], out[rel.atMost]));
  }
  return out;
}

// The eight floats as the shader sees them. Unused slots are zero rather than
// stale: a shape must never read a value another shape left behind.
export function packParams(shape, values) {
  const packed = new Float32Array(PARAM_SLOTS);
  const clamped = clampParams(shape, values);
  for (const p of paramsFor(shape)) packed[p.slot] = clamped[p.key];
  return packed;
}

// The parameter a shape's renderer must advance with time, if it has one:
// { rate, slot }, the rate parameter's key and the uniform slot it drives.
// The one slider the Discover card shows: the one that changes the shape most. The first
// in the list unless named here; 4D shapes already turn through theirs by themselves.
const MAIN = {
  gyroid: 'wallThickness', lidinoid: 'wallThickness', fischerkoch: 'wallThickness', chmutov: 'level', enneper: 'reach',
  torusknot: 'around', cell5: 'tilt4d', cell8: 'tilt4d', cell16: 'tilt4d', cell24: 'tilt4d', cell120: 'tilt4d', cell600: 'tilt4d',
  hopf: 'fibres', clifford: 'squares', calabiyau: 'degree',
};
export const mainParam = (name) => paramsFor(name).find((p) => !MAIN[name] || p.key === MAIN[name]);

export function drivenParam(name) {
  const list = paramsFor(name);
  const rate = list.find((p) => p.rateOf);
  return rate ? { rate: rate.key, slot: list.find((p) => p.key === rate.rateOf).slot } : null;
}
