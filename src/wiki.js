// wiki.js — where to read more: for each shape its English Wikipedia article, or where it
// has none the closest one, which is usually about its kind. Pure.

const ARTICLES = {
  mandelbulb: 'Mandelbulb', mandelbox: 'Mandelbox', menger: 'Menger sponge', julia: 'Julia set',
  tetrabrot: 'Mandelbrot set', encrusted: 'Fractal',
  penrose: 'Apollonian sphere packing', apollonian: 'Apollonian sphere packing', spherepack: 'Apollonian sphere packing',
  surfacepack: 'Sphere packing', kleinpack: 'Kleinian group', kleinian: 'Kleinian group',
  schottky: 'Schottky group', schottkyh: 'Schottky group',
  sierpinski: 'Sierpiński triangle', octaflake: 'N-flake', jerusalem: 'Menger sponge', cantordust: 'Cantor set',
  stellafractal: 'Iterated function system', kifs: 'Iterated function system',

  hyp534: 'Order-4 dodecahedral honeycomb', hyp534t: 'Order-4 dodecahedral honeycomb', hyp534o: 'Order-4 dodecahedral honeycomb',
  hyp435: 'Order-5 cubic honeycomb', hyp435t: 'Order-5 cubic honeycomb', hyp435o: 'Order-5 cubic honeycomb',
  engel: 'Plesiohedron', cubichc: 'Cubic honeycomb', tetoct: 'Tetrahedral-octahedral honeycomb',
  rhombichc: 'Rhombic dodecahedral honeycomb', kelvinhc: 'Bitruncated cubic honeycomb', quasicrystal: 'Quasicrystal',

  gyroid: 'Gyroid', schwarzp: 'Schwarz minimal surface', schwarzd: 'Schwarz minimal surface', neovius: 'Neovius surface',
  iwp: 'Triply periodic minimal surface', lidinoid: 'Lidinoid', fischerkoch: 'Triply periodic minimal surface',
  barth: 'Barth surface', chmutov: 'Nodal surface', cayley: "Cayley's nodal cubic surface", clebsch: 'Clebsch surface', kummer: 'Kummer surface',
  hyperboloid: 'Hyperboloid', hypar: 'Paraboloid', horntorus: 'Torus', spindletorus: 'Torus', linkedtori: 'Hopf link', genus2: 'Genus g surface',
  kleinbottle: 'Klein bottle', boy: "Boy's surface", roman: 'Roman surface',
  helicoid: 'Associate family', enneper: 'Enneper surface', costa: "Costa's minimal surface", dini: "Dini's surface",
  superquadric: 'Superquadrics', supertoroid: 'Supertoroid', hyperboloidone: 'Superquadrics', hyperboloidtwo: 'Superquadrics',
  supershape: 'Superformula', harmonic: 'Spherical harmonics', tanglecube: 'Implicit surface',

  envoct: 'Stellated octahedron', envdodec: 'Small stellated dodecahedron', gdodec: 'Great dodecahedron', gsdodec: 'Great stellated dodecahedron',
  tet5: 'Compound of five tetrahedra', cube5: 'Compound of five cubes',

  attractor: 'Attractor', dadras: 'Attractor', sprott: 'Attractor', halvorsen: 'List of chaotic maps',
  lorenz: 'Lorenz system', rossler: 'Rössler attractor', thomas: "Thomas' cyclically symmetric attractor",
  chen: 'Multiscroll attractor', rabinovich: 'Rabinovich–Fabrikant equations',
  trefoil: 'Trefoil knot', figure8: 'Figure-eight knot (mathematics)', threetwist: 'Three-twist knot', stevedore: 'Stevedore knot (mathematics)',
  granny: 'Granny knot (mathematics)', torusknot: 'Torus knot', borromean: 'Borromean rings', whitehead: 'Whitehead link',

  cell5: '5-cell', cell8: 'Tesseract', cell16: '16-cell', cell24: '24-cell', cell120: '120-cell', cell600: '600-cell',
  hopf: 'Hopf fibration', clifford: 'Clifford torus', calabiyau: 'Calabi–Yau manifold',

  cosmicweb: 'Large-scale structure of the universe', ziggurat: 'Ziggurat', cubestack: 'Fractal',
};

export function article(shape) {
  const title = ARTICLES[shape];
  return title && { title, url: `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replaceAll(' ', '_'))}` };
}
