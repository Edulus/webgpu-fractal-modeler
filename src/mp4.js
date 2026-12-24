// mp4.js — puts encoded video frames into an MP4 file. Pure: no DOM.
// One track, constant frame rate, frames in the order they are shown.

const text = (s) => [...s].map((c) => c.charCodeAt(0));
const u16 = (n) => [n >> 8 & 255, n & 255];
const u32 = (n) => [n >>> 24, n >>> 16 & 255, n >>> 8 & 255, n & 255];
const zeros = (n) => new Array(n).fill(0);
const box = (type, ...parts) => { const body = parts.flat(); return [...u32(body.length + 8), ...text(type), ...body]; };
const table = (rows) => [...zeros(4), ...u32(rows.length), ...rows.flat()];
const MATRIX = [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000].flatMap(u32);

// H.264 brings its own description (avcC). VP9 is described from its codec string.
function sampleEntry({ codec, description, width, height, color }) {
  const h264 = codec.startsWith('avc1');
  const [, profile, level, depth] = codec.split('.').map(Number);
  const setup = h264 ? box('avcC', [...new Uint8Array(description)])
    : box('vpcC', [1, 0, 0, 0, profile, level, depth << 4 | 1 << 1, 1, 1, 1, 0, 0]);
  // Primaries, transfer and matrix, as numbered in ISO 23091-2.
  const c = { primaries: { bt709: 1, bt470bg: 5, smpte170m: 6 }[color?.primaries] ?? 1,
    transfer: { bt709: 1, smpte170m: 6, 'iec61966-2-1': 13 }[color?.transfer] ?? 1,
    matrix: { rgb: 0, bt709: 1, bt470bg: 5, smpte170m: 6 }[color?.matrix] ?? 1 };
  return box(h264 ? 'avc1' : 'vp09', zeros(6), u16(1), zeros(16), u16(width), u16(height),
    u32(0x480000), u32(0x480000), zeros(4), u16(1), zeros(32), u16(24), [255, 255], setup,
    box('colr', text('nclx'), u16(c.primaries), u16(c.transfer), u16(c.matrix), [color?.fullRange ? 128 : 0]));
}

// frames: [{ data: Uint8Array, key }]. Returns the file in pieces, for a Blob.
export function mp4(frames, { fps, ...video }) {
  const { width, height } = video, count = frames.length;
  const ftyp = box('ftyp', text('isom'), u32(512), text('isomiso2mp41'));
  const moov = (offset) => box('moov',
    box('mvhd', zeros(12), u32(fps), u32(count), u32(0x10000), u16(256), zeros(10), MATRIX, zeros(24), u32(2)),
    box('trak',
      box('tkhd', [0, 0, 0, 3], zeros(8), u32(1), zeros(4), u32(count), zeros(16), MATRIX, u32(width * 65536), u32(height * 65536)),
      box('mdia',
        box('mdhd', zeros(12), u32(fps), u32(count), u16(0x55c4), zeros(2)),
        box('hdlr', zeros(8), text('vide'), zeros(12), text('video'), [0]),
        box('minf',
          box('vmhd', [0, 0, 0, 1], zeros(8)),
          box('dinf', box('dref', table([box('url ', [0, 0, 0, 1])]))),
          box('stbl',
            box('stsd', table([sampleEntry(video)])),
            box('stts', table([[...u32(count), ...u32(1)]])),
            box('stss', table(frames.flatMap((f, i) => (f.key ? [u32(i + 1)] : [])))),
            box('stsc', table([[...u32(1), ...u32(count), ...u32(1)]])),
            box('stsz', zeros(4), u32(0), u32(count), frames.flatMap((f) => u32(f.data.length))),
            box('stco', table([u32(offset)])))))));
  const bytes = frames.reduce((n, f) => n + f.data.length, 0);
  // The header goes first, so that a player can start before it has the whole file.
  const head = moov(ftyp.length + moov(0).length + 8);
  return [new Uint8Array([...ftyp, ...head, ...u32(bytes + 8), ...text('mdat')]), ...frames.map((f) => f.data)];
}
