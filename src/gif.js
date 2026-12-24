// gif.js — frames of pixels to an animated GIF that repeats for ever. Pure: no DOM.
// All frames share one palette, so colours do not flicker, and pixels that have not
// changed since the frame before are left out, which is most of what keeps it small.

const CLEAR_INDEX = 255;    // stands for "as before"

// 255 colours for the whole clip: the range of colours used is cut in two, always where
// it is widest for the number of pixels in it, until there are enough parts.
export function pickColors(frames, limit = CLEAR_INDEX) {
  const count = new Uint32Array(32768);
  for (const f of frames) for (let i = 0; i < f.length; i += 4 * 7) count[(f[i] >> 3) << 10 | (f[i + 1] >> 3) << 5 | f[i + 2] >> 3]++;
  const cells = [];
  for (let c = 0; c < count.length; c++) if (count[c]) cells.push([c >> 10, c >> 5 & 31, c & 31, count[c]]);
  const part = (list) => {
    let n = 0, axis = 0, spread = -1;
    for (const c of list) n += c[3];
    for (let k = 0; k < 3; k++) {
      let lo = 31, hi = 0;
      for (const c of list) { lo = Math.min(lo, c[k]); hi = Math.max(hi, c[k]); }
      if (hi - lo > spread) { spread = hi - lo; axis = k; }
    }
    return { list, n, axis, score: spread * Math.sqrt(n) * (list.length > 1 ? 1 : 0) };
  };
  const parts = cells.length ? [part(cells)] : [];
  while (parts.length && parts.length < limit) {
    const widest = parts.reduce((a, b) => (b.score > a.score ? b : a));
    if (!widest.score) break;
    const { list, n, axis } = widest;
    list.sort((a, b) => a[axis] - b[axis]);
    let at = 0, sum = 0;
    while (at < list.length - 1 && (sum += list[at][3]) < n / 2) at++;
    at = Math.min(Math.max(at, 1), list.length - 1);
    parts.splice(parts.indexOf(widest), 1, part(list.slice(0, at)), part(list.slice(at)));
  }
  return parts.map(({ list, n }) => [0, 1, 2].map((k) => Math.round(list.reduce((s, c) => s + (c[k] * 8 + 4) * c[3], 0) / n)));
}

// Variable-length LZW, as GIF wants it, in blocks of 255 bytes.
export function lzw(pixels, out) {
  const block = new Uint8Array(256);
  let held = 0, bits = 0, filled = 0;
  const flush = () => { if (filled) { block[0] = filled; out.push(block.slice(0, filled + 1)); filled = 0; } };
  const emit = (code, size) => {
    held |= code << bits;
    bits += size;
    while (bits >= 8) { block[++filled] = held & 255; held >>>= 8; bits -= 8; if (filled === 255) flush(); }
  };
  const CLEAR = 256, END = 257, table = new Int16Array(4096 * 256).fill(-1);
  let next = 258, size = 9, prefix = pixels[0];
  out.push(Uint8Array.of(8));
  emit(CLEAR, size);
  for (let i = 1; i < pixels.length; i++) {
    const slot = prefix << 8 | pixels[i];
    if (table[slot] >= 0) { prefix = table[slot]; continue; }
    emit(prefix, size);
    if (next < 4096) {
      if (next === 1 << size) size++;
      table[slot] = next++;
    } else {
      emit(CLEAR, size);
      table.fill(-1);
      next = 258;
      size = 9;
    }
    prefix = pixels[i];
  }
  emit(prefix, size);
  // The reader has made one more entry by now, and may have moved to longer codes.
  if (next === 1 << size && size < 12) size++;
  emit(END, size);
  if (bits) { block[++filled] = held & 255; }
  flush();
  out.push(Uint8Array.of(0));
}

// Threshold pattern: breaks up the bands that 255 colours would leave in a smooth shade.
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v - 7.5) * 0.75);

// frames: RGBA arrays of one size. Yields how much is done; returns the file in pieces.
export function* gif(frames, { width, height, seconds }) {
  const colors = pickColors(frames), out = [];
  const flat = new Uint8Array(768);
  colors.forEach((c, i) => flat.set(c, i * 3));
  const two = (n) => [n & 255, n >> 8];
  out.push(Uint8Array.of(...'GIF89a'.split('').map((c) => c.charCodeAt(0)), ...two(width), ...two(height), 0xf7, 0, 0), flat);
  out.push(Uint8Array.of(0x21, 0xff, 11, ...'NETSCAPE2.0'.split('').map((c) => c.charCodeAt(0)), 3, 1, 0, 0, 0));
  const nearest = new Int16Array(1 << 18).fill(-1);
  const find = (r, g, b) => {
    const key = (r >> 2) << 12 | (g >> 2) << 6 | b >> 2;
    if (nearest[key] < 0) {
      let best = Infinity;
      for (let i = 0; i < colors.length; i++) {
        const c = colors[i], d = 3 * (c[0] - r) ** 2 + 5 * (c[1] - g) ** 2 + 2 * (c[2] - b) ** 2;
        if (d < best) { best = d; nearest[key] = i; }
      }
    }
    return nearest[key];
  };
  const clamp = (v) => (v < 0 ? 0 : v > 255 ? 255 : v);
  let before = null;
  for (let k = 0; k < frames.length; k++) {
    const f = frames[k], now = new Uint8Array(width * height), shown = new Uint8Array(width * height);
    for (let i = 0; i < now.length; i++) {
      const d = BAYER[(Math.floor(i / width) & 3) << 2 | i % width & 3];
      now[i] = find(clamp(f[i * 4] + d), clamp(f[i * 4 + 1] + d), clamp(f[i * 4 + 2] + d));
      shown[i] = before && before[i] === now[i] ? CLEAR_INDEX : now[i];
    }
    before = now;
    // Times are in hundredths of a second; rounding the running total keeps the length exact.
    const at = (n) => Math.round(n * seconds * 100 / frames.length);
    out.push(Uint8Array.of(0x21, 0xf9, 4, 1 << 2 | 1, ...two(at(k + 1) - at(k)), CLEAR_INDEX, 0));
    out.push(Uint8Array.of(0x2c, 0, 0, 0, 0, ...two(width), ...two(height), 0));
    lzw(shown, out);
    yield (k + 1) / frames.length;
  }
  out.push(Uint8Array.of(0x3b));
  return out;
}
