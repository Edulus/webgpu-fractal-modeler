// sound.js — lets music steer the picture.
//
// createEar() is pure: it turns spectra into a few smooth numbers. listen() feeds it from
// the microphone. Sound is measured as it arrives and never kept or sent anywhere.
//
// Rooms, microphones and volumes differ enormously, so everything is relative to what has
// been heard in the last few seconds. Flashing can harm people with photosensitive
// epilepsy: light comes only from beats, and beats are never closer than BEAT_GAP, which
// keeps it under the three flashes a second that accessibility guidelines allow.

export const BEAT_GAP = 0.36;                    // seconds
const BANDS = { bass: [35, 160], mid: [250, 2000], high: [2500, 9000] };   // Hz
const HEARD = 10 ** (-84 / 20);                  // quieter than this is a silent room

const clamp = (v) => Math.min(1, Math.max(0, v));
// How far to go towards a target in dt, for a given time constant.
const step = (dt, seconds) => 1 - Math.exp(-dt / seconds);

export function createEar() {
  const range = { bass: [0, 0], mid: [0, 0], high: [0, 0] };
  let since = 1, usual = 0, before = 0, kick = 0, presence = 0, recent = 0, heard = false;
  const out = { presence: 0, bass: 0, level: 0, beat: false, light: 0, swell: 0, shift: 0, spin: 0 };

  // spectrum: decibels, one value for each `width` hertz. dt: seconds since the last.
  // Returns: presence, whether there is music, 0 to 1; light and swell, 0 to 1; shift, how
  // far the colours have been moved, in turns, ever growing; spin, extra turning, 0 to 1.
  return function hear(spectrum, width, dt) {
    const now = {};
    let loudest = 0;
    for (const [band, [from, to]] of Object.entries(BANDS)) {
      const a = Math.max(1, Math.floor(from / width)), b = Math.min(spectrum.length - 1, Math.ceil(to / width));
      let sum = 0;
      for (let i = a; i <= b; i++) sum += 10 ** (spectrum[i] / 10);
      const v = Math.sqrt(sum / (b - a + 1)) || 0, r = range[band];
      loudest = Math.max(loudest, v);
      // The quietest and loudest of late: each jumps out to meet a new extreme, and
      // otherwise creeps back.
      if (!heard) { r[0] = r[1] = v; }
      r[1] = v > r[1] ? r[1] + (v - r[1]) * step(dt, 0.05) : r[1] + (v - r[1]) * step(dt, 8);
      r[0] = v < r[0] ? r[0] + (v - r[0]) * step(dt, 0.1) : r[0] + (v - r[0]) * step(dt, 12);
      now[band] = clamp((v - r[0]) / Math.max(r[1] - r[0], r[1] * 0.15, HEARD * 0.5));
    }
    heard = true;
    // Steady noise, such as a fan, has no swing between its quietest and its loudest.
    const swing = Math.max(...Object.values(range).map(([low, high]) => (high > HEARD ? (high - low) / high : 0)));
    recent = Math.max(loudest, recent * Math.exp(-dt / 0.8));   // music has gaps
    const music = recent > HEARD && swing > 0.35 ? 1 : 0;
    presence += (music - presence) * step(dt, music ? 0.5 : 1.8);

    // A beat is a sudden rise in the bass, sharper than its rises usually are.
    const rise = Math.max(0, now.bass - before);
    since += dt;
    out.beat = since >= BEAT_GAP && presence > 0.25 && rise > 0.14 && rise > 2.2 * usual;
    usual += (rise - usual) * step(dt, 1.2);
    before += (now.bass - before) * step(dt, 0.06);
    if (out.beat) { since = 0; kick = 0.55 + 0.45 * now.bass; }
    kick *= Math.exp(-dt / 0.28);

    const level = 0.45 * now.bass + 0.35 * now.mid + 0.2 * now.high;
    out.level += (level - out.level) * step(dt, level > out.level ? 0.08 : 0.4);
    out.bass = now.bass;
    out.presence = presence;
    out.light += (kick * presence - out.light) * step(dt, 0.035);
    out.swell += (presence * (0.55 * kick + 0.45 * out.level) - out.swell) * step(dt, 0.05);
    out.spin = presence * out.level;
    // The tune moves the colours along, and each beat gives them a push.
    out.shift += dt * presence * (0.1 * now.mid + 0.05 * now.high + 0.45 * kick);
    return out;
  };
}

// Listens until stop() is called. onHear gets what createEar() makes of each moment.
// Rejects if there is no microphone, or the visitor would rather not.
export async function listen(onHear) {
  // Phones clean up a voice by removing just what makes it music.
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
  const audio = new AudioContext(), analyser = audio.createAnalyser(), hear = createEar();
  audio.resume();
  analyser.fftSize = 2048;
  analyser.smoothingTimeConstant = 0;
  analyser.minDecibels = -110;
  audio.createMediaStreamSource(stream).connect(analyser);
  const spectrum = new Float32Array(analyser.frequencyBinCount);
  let last = performance.now();
  // On a clock of its own: a GPU that draws slowly should not make it miss a beat.
  const timer = setInterval(() => {
    const now = performance.now();
    analyser.getFloatFrequencyData(spectrum);
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    // Before the first sound arrives every value is minus infinity.
    if (dt > 0 && Number.isFinite(spectrum[1])) onHear(hear(spectrum, audio.sampleRate / analyser.fftSize, dt));
  }, 16);
  // Nothing is listened to while the page is out of sight.
  const attend = () => { for (const track of stream.getTracks()) track.enabled = !document.hidden; };
  document.addEventListener('visibilitychange', attend);
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    document.removeEventListener('visibilitychange', attend);
    for (const track of stream.getTracks()) track.stop();
    audio.close();
  };
  // Unplugged, or permission taken back.
  return { stop, ended: new Promise((done) => { stream.getTracks()[0].addEventListener('ended', done, { once: true }); }) };
}
