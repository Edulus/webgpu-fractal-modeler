// The ear, played synthetic music: beats are caught, noise and silence are not music, and
// nothing flashes faster than is safe.
import { createEar, BEAT_GAP, LEAD } from '../src/sound.js';

let failed = 0;
const ok = (good, what) => { console.log(`${good ? 'ok  ' : 'FAIL'} ${what}`); if (!good) failed++; };
const WIDTH = 23.4, BINS = 1024, FPS = 60;
let seed = 1;
const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const db = (v) => 20 * Math.log10(v + 1e-7);
// A drum at bpm, a tune that comes and goes, and the hiss of a microphone.
const band = (bpm, gain, { hiss = 2e-5, tune = 0.2 } = {}) => (t) => {
  const beat = bpm ? Math.exp(-((t * bpm / 60) % 1) * 60 / bpm / 0.09) : 0, song = tune * (0.5 + 0.5 * Math.sin(t * 5));
  return Float32Array.from({ length: BINS }, (_, i) => { const f = i * WIDTH; return db((0.6 + 0.8 * random()) * (hiss + gain * (f < 160 ? beat : f < 3000 ? song : 0.2 * song))); });
};
// The same through a phone: nothing below 300 Hz, and the drum only a click over the tune.
const phone = (bpm, gain) => (t) => {
  const click = Math.exp(-((t * bpm / 60) % 1) * 60 / bpm / 0.05), song = 0.35 * (0.6 + 0.4 * Math.sin(t * 5));
  return Float32Array.from({ length: BINS }, (_, i) => { const f = i * WIDTH; return db((0.6 + 0.8 * random()) * (1e-5 + (f < 300 || f > 7000 ? 0 : gain * (song + 0.8 * click)))); });
};
const play = (music, seconds, ear = createEar()) => Array.from({ length: seconds * FPS }, (_, k) => ({ t: k / FPS, ...ear(music(k / FPS), WIDTH, 1 / FPS) }));
const beats = (run, from = 0) => run.filter((o) => o.beat && o.t >= from).map((o) => o.t);

for (const [bpm, gain, where] of [[120, 0.02, 'loud'], [90, 0.002, 'quiet'], [70, 0.02, 'slow']]) {
  const run = play(band(bpm, gain), 20), got = beats(run, 5), due = 15 * bpm / 60;
  ok(Math.abs(got.length - due) <= due * 0.12, `${where} music at ${bpm} a minute: ${got.length} beats of ${due}`);
  ok(run.at(-1).presence > 0.8 && run.at(-1).shift > run[600].shift + 0.3, '  is heard, and moves the colours');
}
for (const [bpm, gain] of [[120, 0.003], [96, 0.0005], [100, 0.0002]]) {
  const run = play(phone(bpm, gain), 20), got = beats(run, 5), due = 15 * bpm / 60, late = run.slice(300);
  ok(Math.abs(got.length - due) <= due * 0.12, `through a phone at ${bpm} a minute: ${got.length} beats of ${due}`);
  ok(Math.max(...late.map((o) => o.light)) > 0.45 && Math.max(...late.map((o) => o.swell)) > 0.45, '  and they show');
}
// In time: struck ahead of the beat by the lead, whatever the tempo, and still so when it changes.
const early = (run, bpm, from) => beats(run, from).map((t) => { const p = 60 / bpm, x = ((t + LEAD) % p + p) % p; return x > p / 2 ? x - p : x; });
for (const [bpm, make] of [[120, band], [93, band], [128, phone], [75, phone], [150, phone]]) {
  const off = early(play(make(bpm, 0.003), 20), bpm, 7), worst = Math.max(...off.map(Math.abs));
  ok(off.length >= 13 * bpm / 60 - 2 && worst < 0.045, `keeps time at ${bpm} a minute: never more than ${Math.round(worst * 1000)} ms out over ${off.length} beats`);
}
{
  const ear = createEar(); play(phone(120, 0.003), 12, ear);
  const off = early(play(phone(90, 0.003), 20, ear), 90, 9);
  ok(off.length >= 15 && Math.max(...off.map(Math.abs)) < 0.045, 'and finds the new time when the song changes');
}
const quick = play(band(400, 0.02), 20), at = beats(quick);
ok(at.length > 5 && at.every((t, i) => !i || t - at[i - 1] >= BEAT_GAP - 1e-6), 'however fast the music, beats stay apart');
const peaks = quick.filter((o, i) => i && i < quick.length - 1 && o.light > quick[i - 1].light && o.light >= quick[i + 1].light && o.light > 0.1).map((o) => o.t);
ok(peaks.every((t, i) => i < 3 || t - peaks[i - 3] > 1), `so there are at most three flashes in any second (${peaks.length} in 20)`);

const fan = play(band(0, 0, { hiss: 0.004 }), 20);
ok(fan.at(-1).presence < 0.2 && beats(fan, 4).length === 0, 'a steady hum is not music');
const silent = play(band(0, 0), 10);
ok(silent.every((o) => o.presence < 0.05 && o.light < 0.02 && o.swell < 0.02), 'nor is a silent room');
const ear = createEar(); play(band(120, 0.02), 10, ear); const after = play(band(0, 0), 10, ear);
ok(after.at(-1).presence < 0.05 && after.at(-1).light < 0.01, 'when it stops, so does everything');
ok([...quick, ...fan, ...after].every((o) => [o.presence, o.light, o.swell, o.spin].every((v) => v >= 0 && v <= 1.0001) && Number.isFinite(o.shift)), 'and all of it stays within bounds');

if (failed) { console.error(`${failed} FAILED`); process.exit(1); }
console.log('sound: all checks passed');
