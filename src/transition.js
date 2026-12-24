// transition.js — ways of going from one shape to the next.
//
// Only one shape is ever drawn at a time, so none of these costs the GPU more than the
// shape itself. The one that leaves is either a still of its last frame, laid over the
// canvas, or is left behind by the camera (setTravel() in fractal-bg.js).

export const TRANSITIONS = {
  voyage: 'Starship voyage',
  crossfade: 'Crossfade',
  wave: 'Wave of light',
  distance: 'Shrink and grow',
  black: 'Fade through black',
  cut: 'Straight cut',
};
export const FAR = 7;          // how much further off a shape is first seen
const HERE = { far: 1, x: 0, y: 0, turn: 0 };

const { PI, cos, sin, exp, log, min, max, hypot, random, round } = Math;
const smooth = (t) => t * t * (3 - 2 * t);
const easeIn = (t) => t * t * t;
const easeOut = (t) => 1 - (1 - t) ** 3;
// Distances go by ratios, so that a shape seems to grow evenly.
const between = (a, b, t) => exp(log(a) + (log(b) - log(a)) * t);

// Where the shape is seen as the ship leaves it (t from 0 to 1), and as it comes up on
// the next. way: the side it turns to, as [x, y]. aspect: of the screen. x and y are in
// half-heights of the screen from its middle.
export function leaving(t, way, aspect) {
  const go = easeIn(t), out = [aspect + 1.1, 2.1];
  return { far: between(1, 0.85, go), x: -way[0] * out[0] * go, y: -way[1] * out[1] * go, turn: 0 };
}
export function approaching(t, way, aspect) {
  // It drifts in from that side while still far off, and is then made for.
  const aim = 1 - easeOut(min(1, t / 0.6)), near = smooth(max(0, (t - 0.12) / 0.88));
  return { far: between(FAR, 1, near), x: way[0] * aspect * 1.15 * aim, y: way[1] * 1.15 * aim, turn: 0 };
}
export const receding = (t, sign) => ({ far: between(sign < 0 ? 1 : FAR, sign < 0 ? FAR : 1, sign < 0 ? easeIn(t) : easeOut(t)), x: 0, y: 0, turn: sign < 0 ? 1.6 * easeIn(t) : -1.6 * (1 - easeOut(t)) });

// A still, a veil and a sky are laid over `canvas` and under the page's controls.
export function createTransitions(handle, canvas) {
  const layer = (tag, name) => {
    const el = Object.assign(document.createElement(tag), { className: `transition ${name}`, hidden: true });
    el.setAttribute('aria-hidden', 'true');
    canvas.after(el);
    return el;
  };
  // Each goes in beneath the one before.
  const ring = layer('div', 'ring'), sky = layer('canvas', 'sky'), veil = layer('div', 'veil'), still = layer('canvas', 'still');
  let current = null;

  const clear = () => {
    for (const el of [ring, veil, sky, still]) { el.hidden = true; el.style.opacity = ''; }
    still.style.maskImage = still.style.webkitMaskImage = '';
    handle.setTravel(HERE);
  };

  // Stars stream past while the ship moves. pan and speed say how it is moving.
  const stars = Array.from({ length: 170 }, () => [random() * 2 - 1, random() * 2 - 1, random()]);
  const drawSky = (pan, speed, light, dt) => {
    const w = sky.width, h = sky.height, g = sky.getContext('2d'), half = h / 2, wide = w / h;
    g.clearRect(0, 0, w, h);
    g.lineCap = 'round';
    for (const s of stars) {
      const at = () => { const z = 0.12 + s[2]; return [w / 2 + s[0] * wide * half * 0.5 / z, half - s[1] * half * 0.5 / z, z]; };
      const [x0, y0] = at();
      s[0] -= pan[0] * dt * 0.9 / wide;
      s[1] -= pan[1] * dt * 0.9;
      s[2] -= speed * dt * 0.55;
      const [x1, y1, z] = at();
      const lost = s[2] <= 0 || x1 < 0 || x1 > w || y1 < 0 || y1 > h;
      if (!lost) {
        const near = min(1, 1.1 - s[2]), stretch = 2.2;
        g.strokeStyle = `rgba(215, 228, 255, ${(light * (0.25 + 0.75 * near)).toFixed(3)})`;
        g.lineWidth = max(1.3, h / 600 * (0.7 + 0.4 / z));
        g.beginPath();
        g.moveTo(x1 + (x0 - x1) * stretch, y1 + (y0 - y1) * stretch);
        g.lineTo(x1 + 0.01, y1);
        g.stroke();
      } else {
        // Comes in again from the side the ship is turning to, or from far ahead.
        const turning = hypot(...pan) > speed;
        const z2 = turning ? 0.2 + 0.8 * random() : 0.75 + 0.25 * random(), reach = (0.12 + z2) * 2;
        s[0] = (random() * 2 - 1) * min(1, reach);
        s[1] = (random() * 2 - 1) * min(1, reach);
        if (turning && Math.abs(pan[0]) > Math.abs(pan[1])) s[0] = Math.sign(pan[0]) * reach * 0.98;
        else if (turning) s[1] = Math.sign(pan[1]) * reach * 0.98;
        s[2] = z2;
      }
    }
  };

  // Runs one transition. swap() changes the shape; it is called exactly once, at the moment
  // nothing of the old one can be seen going. Resolves when the new shape has arrived.
  function run(kind, swap) {
    // Asked for the next before this one has arrived: no more ceremony.
    const hurried = finish();
    // Nothing flies about for someone who has asked their device for less motion.
    if (['voyage', 'distance', 'wave'].includes(kind) && matchMedia('(prefers-reduced-motion: reduce)').matches) kind = 'crossfade';
    if (hurried || kind === 'cut' || document.hidden || !handle.info.explorer) { swap(); return Promise.resolve(); }
    const mine = { over: false, swapped: false, done: null };
    const change = () => { if (!mine.swapped) { mine.swapped = true; swap(); } };
    mine.end = () => {
      if (mine.over) return;
      mine.over = true;
      if (current === mine) current = null;
      change();
      clear();
      mine.done();
    };
    current = mine;

    // Calls draw(t, dt) every frame for a while, t from 0 to 1.
    const play = (ms, draw) => new Promise((next) => {
      let start = 0, last = 0;
      const tick = (now) => {
        if (mine.over) return;
        start ||= now;
        const t = min(1, (now - start) / ms);
        draw(t, min(0.05, (now - (last || now)) / 1000));
        last = now;
        if (t < 1) requestAnimationFrame(tick); else next();
      };
      requestAnimationFrame(tick);
    });
    // Until the new shape can be drawn, and has been: a shape is compiled the first time.
    const ready = async (meanwhile = () => {}) => {
      let up = false;
      handle.whenReady().then(() => { up = true; }, () => { up = true; });
      while (!up) await play(16, (_, dt) => meanwhile(dt || 0.016));
      await play(50, (_, dt) => meanwhile(dt));
    };
    const shade = (el, value) => { el.style.opacity = value.toFixed(3); };

    const acts = {
      async crossfade() {
        if (!handle.copyTo(still)) return;
        still.hidden = false;
        change();
        await ready();
        await play(1400, (t) => shade(still, 1 - smooth(t)));
      },
      async black() {
        shade(veil, 0);
        veil.hidden = false;
        await play(650, (t) => shade(veil, smooth(t)));
        change();
        await ready();
        await play(850, (t) => shade(veil, 1 - smooth(t)));
      },
      async wave() {
        if (!handle.copyTo(still)) return;
        still.hidden = false;
        change();
        await ready();
        // From below on one side to the far corner, like the pulse.
        const w = innerWidth, h = innerHeight, x = w * (random() < 0.5 ? 0.12 : 0.88), y = h * 0.95;
        const far = hypot(max(x, w - x), y), soft = far * 0.055, at = `circle at ${round(x)}px ${round(y)}px`;
        ring.hidden = false;
        await play(1700, (t) => {
          const r = (far + 2 * soft) * smooth(t);
          still.style.maskImage = still.style.webkitMaskImage = `radial-gradient(${at}, transparent ${r - soft}px, #000 ${r}px)`;
          ring.style.background = `radial-gradient(${at}, transparent ${r - 2.6 * soft}px, rgba(90, 170, 255, 0.3) ${r - 1.3 * soft}px, rgba(255, 240, 205, 0.85) ${r - 0.45 * soft}px, rgba(255, 90, 210, 0.4) ${r}px, transparent ${r + 0.35 * soft}px)`;
          shade(ring, min(1, 5 * t, 4 * (1 - t)));
        });
      },
      async distance() {
        shade(veil, 0);
        veil.hidden = false;
        await play(850, (t) => { handle.setTravel(receding(t, -1)); shade(veil, smooth(max(0, t * 4 - 3))); });
        change();
        handle.setTravel(receding(0, 1));
        await ready();
        await play(1300, (t) => { handle.setTravel(receding(t, 1)); shade(veil, 1 - smooth(min(1, t * 5))); });
      },
      async voyage() {
        const aspect = innerWidth / innerHeight, scale = min(1, 1400 / max(innerWidth, innerHeight));
        const way = [[1, 0], [-1, 0], [0, 1], [0, -1]][Math.floor(random() * 4)];
        sky.width = round(innerWidth * scale);
        sky.height = round(innerHeight * scale);
        shade(veil, 0);
        veil.hidden = sky.hidden = false;
        await play(1300, (t, dt) => {
          handle.setTravel(leaving(t, way, aspect));
          drawSky(way.map((v) => v * 2.4 * t * t), 0.12 * t, smooth(min(1, t * 2)), dt);
          // Some shapes fill the whole of space, and cannot be left behind.
          shade(veil, smooth(max(0, t * 5 - 4)));
        });
        change();
        handle.setTravel(approaching(0, way, aspect));
        await ready((dt) => drawSky(way.map((v) => v * 2.2), 0.25, 1, dt));
        await play(2500, (t, dt) => {
          handle.setTravel(approaching(t, way, aspect));
          const turning = (1 - min(1, t / 0.5)) ** 2, ahead = sin(PI * min(1, t * 0.95 + 0.05));
          drawSky(way.map((v) => v * 2.2 * turning), 0.25 + 1.15 * ahead, 1 - smooth(max(0, (t - 0.6) / 0.4)), dt);
          shade(veil, 1 - smooth(min(1, t * 4)));
        });
      },
    };
    return new Promise((done) => {
      mine.done = done;
      acts[kind]().then(mine.end, (error) => { console.warn('Transition failed:', error); mine.end(); });
    });
  }

  // Ends whatever is under way at once, with the new shape in place. True if anything was.
  function finish() {
    if (!current) return false;
    current.end();
    return true;
  }
  return { run, finish, get active() { return !!current; } };
}
