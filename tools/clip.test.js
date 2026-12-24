// The files a clip is written to are read back here by small independent readers.
import { mp4 } from '../src/mp4.js';
import { gif, lzw } from '../src/gif.js';
import { rounds, clipSize } from '../src/clip.js';

let failed = 0;
const ok = (good, what) => { console.log(`${good ? 'ok  ' : 'FAIL'} ${what}`); if (!good) failed++; };
const join = (parts) => { const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { all.set(p, at); at += p.length; } return all; };
let seed = 7;
const random = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };

// ---- A clip comes round --------------------------------------------------------------
ok(rounds(0) === 0 && rounds(0.01) === 1 && rounds(0.33) === 3 && [0.02, 0.17, 0.5].every((r) => Number.isInteger(rounds(r))), 'whatever moves comes round a whole number of times');
ok(clipSize(2560, 1440, 1280, 16).join() === '1280,720' && clipSize(1080, 2400, 1280, 16).every((v) => v % 16 === 0 && v <= 1280) && clipSize(300, 200, 400, 2).join() === '300,200',
   'sizes fit, suit an encoder, and are never blown up');

// ---- GIF -------------------------------------------------------------------------------
function unlzw(bytes, at) {
  const min = bytes[at++], data = [];
  while (bytes[at]) { data.push(...bytes.subarray(at + 1, at + 1 + bytes[at])); at += bytes[at] + 1; }
  const clear = 1 << min, end = clear + 1, out = [];
  let size = min + 1, held = 0, bits = 0, i = 0, table = [], last = null;
  const reset = () => { table = Array.from({ length: clear + 2 }, (_, c) => [c]); size = min + 1; last = null; };
  reset();
  for (;;) {
    while (bits < size) { if (i >= data.length) return { out: null }; held |= data[i++] << bits; bits += 8; }
    const code = held & (1 << size) - 1;
    held >>>= size; bits -= size;
    if (code === clear) { reset(); continue; }
    if (code === end) return { out, at: at + 1 };
    if (code > table.length || (code === table.length && !last)) return { out: null };
    const run = table[code] ?? [...last, last[0]];
    out.push(...run);
    if (last && table.length < 4096) { table.push([...last, run[0]]); if (table.length === 1 << size && size < 12) size++; }
    last = run;
  }
}
for (const [what, colors, n] of [['flat', 1, 5000], ['noisy', 256, 30000], ['patterned', 5, 60000], ['tiny', 3, 1]]) {
  const pixels = Uint8Array.from({ length: n }, () => Math.floor(random() * colors)), parts = [];
  lzw(pixels, parts);
  const { out } = unlzw(join(parts), 0);
  ok(out?.length === n && out.every((v, i) => v === pixels[i]), `GIF: a ${what} picture is packed and unpacked unchanged`);
}
{
  const width = 40, height = 30, frames = Array.from({ length: 7 }, (_, k) => {
    const f = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) f.set(i % width < 10 + k ? [250, 30 + i % width, 40, 255] : [10, 20, 90 + Math.floor(i / width), 255], i * 4);
    return f;
  });
  const work = gif(frames, { width, height, seconds: 1 });
  let step = work.next();
  while (!step.done) step = work.next();
  const bytes = join(step.value), palette = bytes.subarray(13, 13 + 768), canvas = new Uint8Array(width * height);
  let at = 13 + 768 + 19, time = 0, shown = 0, off = 0;
  while (bytes[at] === 0x21) {
    time += bytes[at + 4] | bytes[at + 5] << 8;
    const { out, at: next } = unlzw(bytes, at + 8 + 10);
    out.forEach((c, i) => { if (c !== 255) canvas[i] = c; });
    canvas.forEach((c, i) => { for (let j = 0; j < 3; j++) off = Math.max(off, Math.abs(palette[c * 3 + j] - frames[shown][i * 4 + j])); });
    shown++;
    at = next;
  }
  ok(String.fromCharCode(...bytes.subarray(0, 6)) === 'GIF89a' && bytes[at] === 0x3b && at === bytes.length - 1, 'GIF: well formed to its last byte');
  ok(shown === 7 && time === 100, 'GIF: every frame, and exactly the length asked for');
  ok(off <= 20, `GIF: every pixel of every frame is close to its colour (within ${off})`);
}

// ---- MP4 -------------------------------------------------------------------------------
{
  const frames = Array.from({ length: 12 }, (_, i) => ({ data: Uint8Array.from({ length: 20 + i }, () => i), key: i % 6 === 0 }));
  const bytes = join(mp4(frames, { fps: 30, width: 720, height: 1280, codec: 'avc1.640028', description: Uint8Array.of(1, 100, 0, 40), color: { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false } }));
  const view = new DataView(bytes.buffer), found = {};
  const HOLDS = ['moov', 'trak', 'mdia', 'minf', 'stbl'];
  const walk = (at, end) => {
    while (at < end) {
      const size = view.getUint32(at), type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
      if (size < 8 || at + size > end) return false;
      found[type] = at + 8;
      if (HOLDS.includes(type) && !walk(at + 8, at + size)) return false;
      at += size;
    }
    return at === end;
  };
  ok(walk(0, bytes.length) && found.moov < found.mdat, 'MP4: every box fits its parent, with the header first');
  let at = view.getUint32(found.stco + 8);
  const whole = frames.every((f, i) => { const size = view.getUint32(found.stsz + 12 + 4 * i), good = size === f.data.length && bytes.subarray(at, at + size).every((v) => v === i); at += size; return good; });
  ok(whole && at === bytes.length, 'MP4: every frame is where the tables say');
  ok(view.getUint32(found.stss + 4) === 2 && view.getUint32(found.stss + 12) === 7, 'MP4: the frames a player can start from are marked');
  ok(view.getUint32(found.mvhd + 12) === 30 && view.getUint32(found.mvhd + 16) === 12, 'MP4: the length is right');
}

if (failed) { console.error(`${failed} FAILED`); process.exit(1); }
console.log('clip: all checks passed');
