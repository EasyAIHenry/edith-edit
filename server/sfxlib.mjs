// The sound effects library: every sound is made here as numbers, so the app ships them with no sound files and no
// licence to worry about. A person's own sounds ("08 Sound effects" in the project) sit next to these as "own:<file name>".
// Each sound says where its "hit" is (land, seconds into it): a riser is placed so it ENDS on the moment, a whoosh so it
// PEAKS on it, a chime or a pop so it STARTS on it. lift: dB above the usual effect level (chimes are asked for by name).
import { SR, synthWhoosh, synthPop, synthSparkle } from "./sound.mjs";

function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const blank = (seconds, sr) => { const n = Math.round(seconds * sr); return { l: new Float32Array(n), r: new Float32Array(n) }; };
const panL = (p) => Math.cos((p + 1) * Math.PI / 4), panR = (p) => Math.sin((p + 1) * Math.PI / 4);   // p: -1 left .. 1 right
/** Ends that fall to zero, so no sound ever starts or stops with a click. */
function edges(s, sr, inS = 0.002, outS = 0.02) {
  const a = Math.round(inS * sr), b = Math.round(outS * sr), n = s.l.length;
  for (let i = 0; i < Math.min(a, n); i++) { const k = i / a; s.l[i] *= k; s.r[i] *= k; }
  for (let i = 0; i < Math.min(b, n); i++) { const k = i / b; s.l[n - 1 - i] *= k; s.r[n - 1 - i] *= k; }
  return s;
}
/** One bell note added in: a note plus overtones that are not whole multiples of it, dying faster than the note. */
function bell(s, sr, at, hz, { decay = 0.18, pan = 0, gain = 1, bright = 1 } = {}) {
  const i0 = Math.round(at * sr), gl = panL(pan) * gain, gr = panR(pan) * gain, n = s.l.length;
  for (let i = Math.max(0, i0); i < n; i++) {
    const t = (i - i0) / sr, env = Math.min(1, t / 0.002) * Math.exp(-t / decay);
    if (env < 1e-4 && t > 0.05) break;
    const v = (Math.sin(2 * Math.PI * hz * t) + bright * 0.42 * Math.exp(-t / (decay * 0.4)) * Math.sin(2 * Math.PI * hz * 2.76 * t) + bright * 0.2 * Math.exp(-t / (decay * 0.22)) * Math.sin(2 * Math.PI * hz * 5.4 * t)) * env;
    s.l[i] += v * gl; s.r[i] += v * gr;
  }
}
/** Noise through a band-pass whose centre follows fc(p) (p = 0..1 through the sound), shaped by env(p), panned by pan(p). */
function sweptNoise(s, sr, { fc, q = 0.9, env, pan = () => 0, seed = 3, gain = 1, from = 0, to = 1 }) {
  const n = s.l.length, i0 = Math.round(from * n), i1 = Math.round(to * n), rand = rng(seed);
  let low = 0, band = 0;
  for (let i = i0; i < i1; i++) {
    const p = (i - i0) / Math.max(1, i1 - i0), k = 2 * Math.sin(Math.PI * Math.min(fc(p), sr * 0.45) / sr);
    const x = rand() * 2 - 1; low += k * band; const high = x - low - q * band; band += k * high;
    const v = band * env(p) * gain, pp = pan(p);
    s.l[i] += v * panL(pp); s.r[i] += v * panR(pp);
  }
}

// ---------------------------------------------------------------- the sounds

function twinkle(sr) {                       // six quick high notes running up and back across, like fairy dust
  const s = blank(1.1, sr), notes = [1047, 1319, 1568, 1760, 2093, 2637];
  notes.forEach((hz, k) => bell(s, sr, k * 0.048, hz * 2, { decay: 0.12, pan: k % 2 ? 0.45 : -0.45, gain: 0.7, bright: 0.7 }));
  return edges(s, sr);
}
function magic(sr) {                         // a shimmer: a cloud of tiny high bells over a soft rising air
  const s = blank(1.5, sr), rand = rng(11);
  sweptNoise(s, sr, { fc: (p) => 2500 * Math.pow(3, p), q: 1.4, env: (p) => Math.sin(Math.PI * Math.min(1, p * 1.25)) ** 2 * 0.25, pan: (p) => Math.sin(p * 9) * 0.6, seed: 5 });
  for (let k = 0; k < 16; k++) bell(s, sr, 0.02 + rand() * 0.75, 2400 + rand() * 4200, { decay: 0.09 + rand() * 0.12, pan: rand() * 1.6 - 0.8, gain: 0.32, bright: 0.5 });
  return edges(s, sr);
}
function ding(sr) {                          // one clear bell
  const s = blank(1.4, sr);
  bell(s, sr, 0, 1319, { decay: 0.42, gain: 1, bright: 0.8 }); bell(s, sr, 0, 2637, { decay: 0.18, gain: 0.18, bright: 0.3 });
  return edges(s, sr);
}
function notify(sr) {                        // two soft wooden notes going up, the sound of a message arriving
  const s = blank(0.85, sr);
  for (const [at, hz] of [[0, 784], [0.13, 1175]]) {
    const i0 = Math.round(at * sr);
    for (let i = i0; i < s.l.length; i++) {
      const t = (i - i0) / sr, env = Math.min(1, t / 0.003) * Math.exp(-t / 0.15);
      const v = (Math.sin(2 * Math.PI * hz * t) + 0.35 * Math.exp(-t / 0.03) * Math.sin(2 * Math.PI * hz * 4 * t)) * env;
      s.l[i] += v; s.r[i] += v;
    }
  }
  return edges(s, sr);
}
function swipe(sr) {                         // a short, quick whoosh
  const s = blank(0.24, sr);
  sweptNoise(s, sr, { fc: (p) => 700 * Math.pow(9, p), q: 0.7, env: (p) => Math.sin(Math.PI * Math.pow(p, 0.6)) ** 2, pan: (p) => (p - 0.5) * 1.2, seed: 9 });
  return edges(s, sr, 0.001, 0.01);
}
function bigWhoosh(sr) {                     // a slow, wide whoosh that passes from left to right
  const s = blank(0.75, sr);
  sweptNoise(s, sr, { fc: (p) => 220 * Math.pow(8, Math.sin(Math.PI * p * 0.5)), q: 0.6, env: (p) => Math.sin(Math.PI * Math.pow(p, 0.75)) ** 2, pan: (p) => p * 1.6 - 0.8, seed: 21 });
  sweptNoise(s, sr, { fc: (p) => 900 * Math.pow(5, p), q: 1.2, env: (p) => Math.sin(Math.PI * Math.pow(p, 0.75)) ** 3 * 0.35, pan: (p) => p * 1.6 - 0.8, seed: 22 });
  return edges(s, sr);
}
function riser(sr) {                         // builds up for 1.8 s and stops dead on the moment: noise and a tone both climbing
  const s = blank(1.8, sr), n = s.l.length;
  sweptNoise(s, sr, { fc: (p) => 300 * Math.pow(30, p * p), q: 0.8, env: (p) => Math.pow(p, 2.2), pan: (p) => Math.sin(p * 14) * 0.3 * p, seed: 31 });
  let ph1 = 0, ph2 = 0;
  for (let i = 0; i < n; i++) {
    const p = i / n, hz = 110 * Math.pow(10, p * p);
    ph1 += 2 * Math.PI * hz / sr; ph2 += 2 * Math.PI * hz * 1.006 / sr;          // two tones a hair apart: they beat faster as they climb
    const tone = (Math.sin(ph1) + 0.5 * Math.sin(2 * ph1) + 0.33 * Math.sin(3 * ph1)) * 0.5, tone2 = (Math.sin(ph2) + 0.5 * Math.sin(2 * ph2)) * 0.5;
    const env = Math.pow(p, 2.6) * 0.28;
    s.l[i] += (tone + 0.6 * tone2) * env; s.r[i] += (0.6 * tone + tone2) * env;
  }
  return edges(s, sr, 0.01, 0.006);
}
function impact(sr) {                        // a deep hit: a falling thump with a short burst of grit on top
  const s = blank(1.1, sr), n = s.l.length, rand = rng(41);
  let ph = 0, low = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr; ph += 2 * Math.PI * (42 + 70 * Math.exp(-t / 0.05)) / sr;
    const body = Math.tanh(1.8 * Math.sin(ph)) * Math.min(1, t / 0.002) * Math.exp(-t / 0.32);
    low += 0.18 * ((rand() * 2 - 1) - low);
    const grit = low * Math.exp(-t / 0.035) * 1.6;
    const v = body + grit; s.l[i] += v; s.r[i] += v;
  }
  return edges(s, sr, 0.0005, 0.05);
}
function bubble(sr) {                        // a bubble pop: a short note that jumps up in pitch
  const s = blank(0.11, sr), n = s.l.length; let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr; ph += 2 * Math.PI * (380 + 1100 * (1 - Math.exp(-t / 0.018))) / sr;
    const v = Math.sin(ph) * Math.min(1, t / 0.0015) * Math.exp(-t / 0.028); s.l[i] += v; s.r[i] += v;
  }
  return edges(s, sr, 0.0005, 0.01);
}
function click(sr) {                         // a light mouse or button click
  const s = blank(0.06, sr), n = s.l.length, rand = rng(51); let low = 0, band = 0;
  const k = 2 * Math.sin(Math.PI * 3200 / sr);
  for (let i = 0; i < n; i++) {
    const t = i / sr, x = rand() * 2 - 1; low += k * band; const high = x - low - 0.5 * band; band += k * high;
    const v = (band * 0.8 + 0.5 * Math.sin(2 * Math.PI * 1900 * t)) * Math.exp(-t / 0.006); s.l[i] += v; s.r[i] += v;
  }
  return edges(s, sr, 0.0003, 0.005);
}
function typing(sr) {                        // about a second and a half of someone typing
  const s = blank(1.5, sr), rand = rng(61), n = s.l.length;
  for (let at = 0.01; at < 1.42; at += 0.065 + rand() * 0.085) {
    const space = rand() < 0.12, fc = space ? 900 : 1600 + rand() * 2600, k = 2 * Math.sin(Math.PI * fc / sr), dec = space ? 0.014 : 0.006 + rand() * 0.004;
    const g = (space ? 1.1 : 0.55 + rand() * 0.45), pan = (rand() - 0.5) * 0.5, i0 = Math.round(at * sr);
    let low = 0, band = 0;
    for (let i = i0; i < Math.min(n, i0 + Math.round(0.06 * sr)); i++) {
      const t = (i - i0) / sr, x = rand() * 2 - 1; low += k * band; const high = x - low - 0.35 * band; band += k * high;
      const v = band * Math.exp(-t / dec) * g; s.l[i] += v * panL(pan); s.r[i] += v * panR(pan);
    }
  }
  return edges(s, sr);
}

/** The library, in the order it is shown. group: the heading it sits under. */
export const LIBRARY = [
  { id: "sparkle", name: "Sparkle", group: "Sparkles and dings", chime: true, lift: 4, land: 0, make: (sr) => synthSparkle({ sr }) },
  { id: "twinkle", name: "Twinkle", group: "Sparkles and dings", chime: true, lift: 4, land: 0, make: twinkle },
  { id: "magic", name: "Magic shimmer", group: "Sparkles and dings", chime: true, lift: 4, land: 0, make: magic },
  { id: "ding", name: "Ding", group: "Sparkles and dings", chime: true, lift: 3, land: 0, make: ding },
  { id: "notify", name: "Message ping", group: "Sparkles and dings", chime: true, lift: 2, land: 0, make: notify },
  { id: "whoosh", name: "Soft whoosh", group: "Whooshes", lift: 0, land: 0.19, make: (sr) => synthWhoosh({ sr }) },
  { id: "swipe", name: "Fast swipe", group: "Whooshes", lift: 0, land: 0.11, make: swipe },
  { id: "big-whoosh", name: "Big whoosh", group: "Whooshes", lift: 1, land: 0.4, make: bigWhoosh },
  { id: "riser", name: "Riser", group: "Risers and hits", lift: 2, land: 1.8, make: riser },
  { id: "impact", name: "Impact", group: "Risers and hits", lift: 2, land: 0, make: impact },
  { id: "pop", name: "Pop", group: "Pops and clicks", lift: 0, land: 0, make: (sr) => synthPop({ sr }) },
  { id: "bubble", name: "Bubble pop", group: "Pops and clicks", lift: 0, land: 0, make: bubble },
  { id: "click", name: "Click", group: "Pops and clicks", lift: -2, land: 0, make: click },
  { id: "typing", name: "Typing", group: "Pops and clicks", lift: -4, land: 0, make: typing },
];
const BY_ID = new Map(LIBRARY.map((x) => [x.id, x]));
export const isLibrary = (id) => BY_ID.has(id);
export const libraryEntry = (id) => BY_ID.get(id) || null;

/** A sound file of the user's own, as written in decisions.json: "own:<file name in 08 Sound effects>", never a path. */
export const ownFile = (key) => (typeof key === "string" && key.startsWith("own:") ? key.slice(4) : null);
const plainName = (v) => typeof v === "string" && v.length > 0 && v.length <= 200 && !/[\/\\\u0000-\u001f]/.test(v) && !v.startsWith(".");
/** A sound key that can be stored: a library id, or one of the user's own files by name. */
export const isSoundKey = (key) => isLibrary(key) || plainName(ownFile(key));

const made = new Map();
/** The sound itself, { l, r } at sr. Made once and kept (they are the same every time: tests and exports can rely on it). */
export function makeSound(id, sr = SR) {
  const e = BY_ID.get(id); if (!e) return null;
  const k = `${id}@${sr}`;
  if (!made.has(k)) made.set(k, e.make(sr));
  return made.get(k);
}
/** What the window shows: the library without the makers, with each sound's length. */
export function libraryList() {
  return LIBRARY.map(({ id, name, group, chime, lift, land }) => ({ id, name, group, chime: !!chime, lift, land, seconds: +(makeSound(id).l.length / SR).toFixed(2) }));
}
/** How far into a sound its hit is (0 for a user's own file: it is placed to start on the moment). */
export const landOf = (key) => (BY_ID.get(key) ? BY_ID.get(key).land : 0);
export const liftOf = (key) => (BY_ID.get(key) ? BY_ID.get(key).lift : 0);
export const nameOf = (key) => (BY_ID.get(key) ? BY_ID.get(key).name : ownFile(key) ? ownFile(key).replace(/\.[^.]+$/, "") : String(key));
