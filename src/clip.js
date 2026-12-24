// clip.js — a clip that repeats without a seam, as an MP4 and as an animated GIF.
//
// Nothing is recorded from the screen. Each frame is drawn for its own exact moment
// (film() in fractal-bg.js), however long that takes, so a slow GPU gives the same
// smooth clip as a fast one. Everything that moves comes round a whole number of
// times: the frame after the last would be the first again.

import { mp4 } from './mp4.js';

export const SECONDS = 10, FPS = 30;
const GIF_EVERY = 2;             // of the clip's frames, how many to a GIF frame
const VIDEO_SIZE = 1280, GIF_SIZE = 400, BITRATE = 6e6;

// How often something going round at `rate` a second does so in a clip: a whole number
// of times, and at least once if it moves at all.
export const rounds = (rate, seconds = SECONDS) => (rate > 0 ? Math.max(1, Math.round(rate * seconds)) : 0);

// Fits width x height into a square of side `most`, in steps an encoder accepts.
export function clipSize(width, height, most, step) {
  const scale = Math.min(1, most / Math.max(width, height));
  return [width, height].map((v) => Math.max(step, Math.round(v * scale / step) * step));
}

async function chooseCodec(width, height, careful) {
  if (typeof VideoEncoder === 'undefined') return null;
  // H.264 first: it plays everywhere, phones' own galleries and chat apps included.
  for (const codec of ['avc1.640028', 'avc1.4d0028', 'avc1.42e028', 'avc1.42e01f', 'vp09.00.40.08']) {
    const config = { codec, width, height, bitrate: BITRATE, framerate: FPS, ...(careful ? { hardwareAcceleration: 'prefer-software' } : {}), ...(codec.startsWith('avc1') ? { avc: { format: 'avc' } } : {}) };
    try { if ((await VideoEncoder.isConfigSupported(config)).supported) return config; } catch (_) { /* the next */ }
  }
  return null;
}

// Fills `into` with the picture, centred, cutting off what does not fit.
function paint(into, canvas) {
  const { width, height } = into.canvas, scale = Math.max(width / canvas.width, height / canvas.height);
  const w = canvas.width * scale, h = canvas.height * scale;
  into.drawImage(canvas, (width - w) / 2, (height - h) / 2, w, h);
}

// Returns { video: Blob or null, gif: () => Promise<Blob>, width, height }, or null if stopped.
// careful: made with the processor, not the graphics card's own encoder.
export async function recordClip(handle, canvas, { onProgress = () => {}, signal, careful = false } = {}) {
  const [width, height] = clipSize(canvas.width, canvas.height, VIDEO_SIZE, 16);
  const [gifWidth, gifHeight] = clipSize(canvas.width, canvas.height, GIF_SIZE, 2);
  const config = await chooseCodec(width, height, careful);
  const large = new OffscreenCanvas(width, height).getContext('2d');
  const small = new OffscreenCanvas(gifWidth, gifHeight).getContext('2d', { willReadFrequently: true });
  large.imageSmoothingQuality = small.imageSmoothingQuality = 'high';
  const coded = [], stills = [];
  let about = null, failure = null, encoder = null;
  if (config) {
    encoder = new VideoEncoder({
      output(chunk, meta) {
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        coded.push({ data, key: chunk.type === 'key', at: chunk.timestamp });
        about ??= meta?.decoderConfig ?? null;
      },
      error(e) { failure = e; },
    });
  }
  // A graphics card's encoder can fail where the processor's does not: start over with that.
  const startOver = () => failure && !careful;
  try {
    if (encoder) try { encoder.configure(config); } catch (e) { failure = e; }
    const finished = await handle.film({
      seconds: SECONDS, fps: FPS, signal, size: [width, height],
      async onFrame(k, total) {
        // Copied at once: a WebGPU canvas is blank after the task that drew it.
        paint(large, canvas);
        if (k % GIF_EVERY === 0) {
          paint(small, canvas);
          stills.push(small.getImageData(0, 0, gifWidth, gifHeight).data);
        }
        if (startOver()) throw failure;
        if (encoder && !failure) try {
          const frame = new VideoFrame(large.canvas, { timestamp: Math.round(k * 1e6 / FPS), duration: Math.round(1e6 / FPS) });
          encoder.encode(frame, { keyFrame: k % (2 * FPS) === 0 });
          frame.close();
          while (encoder.encodeQueueSize > 6 && !failure) await new Promise((next) => { setTimeout(next, 4); });
        } catch (e) { failure = e; }
        onProgress((k + 1) / total);
      },
    });
    if (!finished) return null;
    if (encoder && !failure) await encoder.flush().catch((e) => { failure = e; });
  } catch (e) {
    if (!startOver()) throw e;
  } finally {
    if (encoder && encoder.state !== 'closed') encoder.close();
  }
  if (failure) console.warn('Video could not be encoded:', failure);
  if (startOver()) return recordClip(handle, canvas, { onProgress, signal, careful: true });
  // Encoders asked for quality may hand frames over out of order; ours never look ahead.
  const inOrder = coded.every((f, i) => !i || f.at > coded[i - 1].at);
  const video = about && !failure && inOrder && coded.length === SECONDS * FPS
    ? new Blob(mp4(coded, { fps: FPS, width, height, codec: about.codec, description: about.description, color: about.colorSpace }), { type: 'video/mp4' })
    : null;
  return {
    video, width, height,
    async gif(onGif = () => {}) {
      const { gif } = await import('./gif.js');
      const work = gif(stills, { width: gifWidth, height: gifHeight, seconds: SECONDS });
      for (let last = performance.now(); ;) {
        const { value, done } = work.next();
        if (done) return new Blob(value, { type: 'image/gif' });
        // Let the page breathe.
        if (performance.now() - last > 30) { onGif(value); await new Promise((next) => { setTimeout(next); }); last = performance.now(); }
      }
    },
  };
}
