// The sound of the finished video: voice clean-up, the music bed, quiet sound effects, and the one mix that joins them.
// Everything here is PURE: builders return ffmpeg filter text (the caller runs ffmpeg), and the effects are made as numbers.
// The numbers were tuned on real takes with tools/mix.mjs, not by ear alone; change one and run that tool again.
import fs from "node:fs";
import path from "node:path";

export const SR = 48000;

// The owner's rules for a finished video, in one place.
export const RULES = {
  lufs: -14,            // finished loudness
  truePeak: -1.5,       // the finished FILE (after AAC) must stay at or under this
  // The owner listened on 30 Nov 2026 and asked for louder music: both raised 4 dB (they were -14 and -20).
  musicGap: -10,        // music under the voice when nobody speaks, dB
  musicSpeech: -16,     // music under the voice while he speaks, dB
  sfx: -22,             // effects under the voice, dB
  sfxPeak: -11,         // no effect may peak above this, dBFS
};

// AAC rebuilds the wave slightly differently and peaks come back up to about 1 dB higher than they went in.
// So the mix is limited lower than the rule, and loudnorm is asked for a peak lower still so it never has to ride the gain.
const CEILING_DB = -2.0;      // sample-peak ceiling of the mix limiter
const LOUDNORM_TP = -2.4;     // what loudnorm is asked for
// loudnorm only does a plain volume change ("linear") when the range target is at least the measured range.
// 20 is wider than any talk to camera, so it never squeezes the range on its own.
const LOUDNORM_LRA = 20;

// The level the voice is brought to before the compressor, so quiet and hot recordings are treated alike.
// -17 dB is where loud speech sits on the takes this was tuned on (the "top" of the listen stage's level curve, about -20 LUFS).
const WORKING_TOP_DB = -17;
const COMP_DB = -16;          // compressor threshold at the working level: about 3 dB off loud words, almost nothing off quiet ones
const LIMIT_DB = -14;         // limiter at the working level: leaves peaks about 11 dB above the loudness

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const lin = (db) => Math.pow(10, db / 20);
const dB = (x) => 20 * Math.log10(Math.max(x, 1e-12));
const f = (v, d = 3) => Number(v.toFixed(d)).toString();     // short, never "1e-7", never NaN in a graph

// ---------------------------------------------------------------- voice

/** Gain that brings a recording to the working level. speechDb = how loud his speech is, raw (levelStats().top). */
export function workingGain(speechDb) {
  const s = num(speechDb);
  return s == null ? 0 : clamp(WORKING_TOP_DB - s, -18, 24);
}

/**
 * Gentle noise reduction from the measured noise floor (dB RMS of a silent stretch of the RAW voice; levelStats().floor is close).
 * Returns "" when the room is already quiet enough that removing noise could only cost voice.
 * afftdn was chosen over anlmdn by measurement: anlmdn took 5 to 7 times longer and removed about 1 dB.
 */
export function denoise({ floorDb = null, speechDb = null } = {}) {
  const floor = num(floorDb);
  // No measurement: a careful fixed setting, and let the filter follow the noise itself.
  if (floor == null) return "afftdn=nr=6:nf=-50:tn=1";
  const asHeard = floor + workingGain(speechDb);              // the floor once the voice is at the working level
  if (asHeard <= -72) return "";
  // More noise, a little more reduction, but never past 10 dB: beyond that the room starts to sound watery.
  const nr = clamp(8 + (asHeard + 60) * 0.25, 6, 10);
  // afftdn's "noise floor" is not an RMS reading. Set 13 dB above the measured RMS it removes about 7 dB of room
  // noise, and what it takes out while he speaks stays at the level of the noise itself (measured on a real take).
  // 7 dB is on purpose: the compressor and limiter below lift the room by about 5 dB, so less would be no gain at all.
  // Then the room is turned down a further 6 dB at most, only when nothing but room is left (7 dB above its floor and
  // below). ratio 1.5 and range 0.5 keep it a slope, not a gate: measured, no speech frame moved by more than 0.2 dB
  // and a breath in a pause was left alone.
  const pause = `agate=threshold=${f(clamp(lin(floor + 7), 0.0002, 0.1), 5)}:ratio=1.5:range=0.5:attack=5:release=250:knee=2.8:detection=rms`;
  return `afftdn=nr=${f(nr, 1)}:nf=${f(clamp(floor + 13, -80, -20), 1)},${pause}`;
}

/**
 * The voice chain as one filter string. clean=false is only the rumble filter.
 * Order matters: noise comes out before anything is made louder; the compressor sits after the EQ so it works on the
 * finished tone; the limiter is last so one loud plosive cannot stop the loudness step from being a plain volume change.
 */
export function voiceChain({ clean = true, floorDb = null, speechDb = null } = {}) {
  const parts = ["highpass=f=80"];
  if (!clean) return parts[0];
  const nr = denoise({ floorDb, speechDb });
  if (nr) parts.push(nr);
  const gain = workingGain(speechDb);
  if (Math.abs(gain) >= 0.5) parts.push(`volume=${f(gain, 1)}dB`);
  parts.push(
    // the owner's finishing EQ: a little body, less boxiness, a little presence, less harshness
    "equalizer=f=120:t=q:w=0.9:g=1.5", "equalizer=f=280:t=q:w=1.2:g=-2", "equalizer=f=2800:t=q:w=1:g=1.8", "equalizer=f=7500:t=q:w=1.2:g=-2",
    // light: measured, it touches about 1 frame in 100 and takes 2 to 3 dB off the sharpest "s" only (i=0.3 did nothing, i=1 dulled everything)
    "deesser=i=0.6:m=0.5:f=0.5",
    // 2:1 with a soft knee and a slow-ish release: evens out loud and quiet words without the room swelling between them.
    // It reads peaks with a fast attack so it also takes the first edge off the tallest ones, leaving less for the limiter.
    `acompressor=threshold=${f(lin(COMP_DB), 4)}:ratio=2:attack=1:release=280:knee=2.8:detection=peak:makeup=1`,
    // A close voice has peaks 18 to 20 dB above its loudness; -14 LUFS under a -1.5 dB ceiling leaves room for about 11.
    // This limiter makes that fit. level=false: it must only hold peaks down, never turn the whole voice up.
    `alimiter=limit=${f(lin(LIMIT_DB), 4)}:attack=4:release=60:level=false:latency=true`,
  );
  return parts.join(",");
}

/** First pass: measure the voice after its chain. Read the result with readLoudnorm(). */
export function loudnormMeasure({ target = RULES.lufs } = {}) {
  return `loudnorm=I=${f(target, 1)}:TP=${LOUDNORM_TP}:LRA=${LOUDNORM_LRA}:print_format=json`;
}

/**
 * Second pass: set the measured voice to the target. Returns the filter text for this step (it may be two filters).
 * loud = { i, tp, lra, thresh, offset } from the first pass, or null (then loudnorm works on the fly, as a fallback).
 * When the peaks are too tall for a plain volume change they are limited first: shaved peaks are far kinder than
 * loudnorm's other mode, which rides the volume up and down and lifts the room noise in every pause (measured: 12 dB).
 */
export function loudnormApply({ loud = null, target = RULES.lufs } = {}) {
  const I = `loudnorm=I=${f(target, 1)}:TP=${LOUDNORM_TP}:LRA=${LOUDNORM_LRA}`;
  const ok = loud && [loud.i, loud.tp, loud.lra, loud.thresh].every((v) => num(v) != null) && loud.i > -70;
  if (!ok) return I;
  const need = target - loud.i, over = loud.tp + need - LOUDNORM_TP;
  if (over > 12) return I;                                      // not a voice recording as we know it: let loudnorm cope
  let tp = loud.tp, pre = "";
  if (over > 0) {
    tp = LOUDNORM_TP - need;
    // 0.3 dB lower than asked: the limiter sees samples, the rule is about true peaks, which sit a little higher
    pre = `alimiter=limit=${f(clamp(lin(tp - 0.3), 0.0625, 1), 4)}:attack=4:release=60:level=false:latency=true,`;
  }
  return `${pre}${I}:measured_I=${f(loud.i, 2)}:measured_TP=${f(tp, 2)}:measured_LRA=${f(loud.lra, 2)}:measured_thresh=${f(loud.thresh, 2)}:offset=${f(num(loud.offset) ?? 0, 2)}:linear=true:print_format=summary`;
}

// ---------------------------------------------------------------- music

/**
 * The music bed as one filter string: fitted to the edit (looped when short, cut when long), set to its level, faded in and out.
 * musicLufs = measured loudness of the music file; without it the level cannot be promised and a typical finished track (-14) is assumed.
 * musicSeconds = length of the file; lets a loop join without a click and skips looping when the track is long enough.
 * levelDb = the user's trim (-12 to 6).
 */
export function musicChain({ editSeconds, levelDb = 0, musicLufs = null, musicSeconds = null, target = RULES.lufs } = {}) {
  const E = Math.max(0.1, num(editSeconds) ?? 0.1), M = num(musicSeconds);
  const parts = [`aresample=${SR}`, "aformat=sample_fmts=fltp:channel_layouts=stereo"];
  if (M == null || M < E + 0.05) {
    // the loop point is wherever the file ends, so soften both ends or every repeat starts with a click
    if (M != null && M > 0.3) parts.push("afade=t=in:d=0.03", `afade=t=out:st=${f(M - 0.06)}:d=0.03`);
    parts.push(`aloop=loop=-1:size=${M != null ? Math.ceil((M + 1) * SR) : 2147483647}`);
  }
  parts.push(`atrim=end=${f(E)}`, "asetpts=PTS-STARTPTS");
  const gain = clamp(target + RULES.musicGap + clamp(num(levelDb) ?? 0, -12, 6) - (num(musicLufs) ?? -14), -60, 30);
  const fin = Math.min(0.5, E / 4), fout = Math.min(1.5, E / 3);
  parts.push(`volume=${f(gain, 1)}dB`, `afade=t=in:d=${f(fin)}`, `afade=t=out:st=${f(E - fout)}:d=${f(fout)}`);
  return parts.join(",");
}

/**
 * Ducking: [music][voice] -> music that steps down while he speaks. Use as `[music][key]${duck()}[out]`.
 * The trick is mix=0.5: half the music always passes untouched, so however loud the voice is the music can only ever
 * fall by about 6 dB (from 14 under to 20 under). A plain compressor would dip further on every loud word, which is pumping.
 * The slow release holds the music down between words and lets it rise only in a real gap.
 */
export function duck() {
  const depth = RULES.musicGap - RULES.musicSpeech;            // 6 dB
  const mix = clamp(1 - lin(-depth) * 0.94, 0, 1);            // 0.94: the squashed half is not quite silent
  return `sidechaincompress=threshold=${f(lin(-34), 4)}:ratio=20:attack=40:release=700:knee=2:detection=rms:link=average:mix=${f(mix)}`;
}

// ---------------------------------------------------------------- the mix

/**
 * The whole sound of the export as filter-graph text: [voice] (+ [music]) (+ [sfx]) -> [mix].
 * [voice] is the joined cut, untouched. [music] is the music file as it is. [sfx] is the effects stem from sfxStem().
 * Options: clean, floorDb, speechDb (voice); loud (first-pass measurement); hasMusic, editSeconds, musicLevelDb, musicLufs,
 * musicSeconds; hasSfx; trimDb (a last small correction of the whole mix, from measuring a first render);
 * stems: true also gives [voice_stem] [music_stem] [sfx_stem] so each part can be measured or heard alone;
 * labels: rename any of { voice, music, sfx, mix }.
 */
export function mixGraph(o = {}) {
  const L = { voice: "voice", music: "music", sfx: "sfx", mix: "mix", ...(o.labels || {}) };
  const target = num(o.target) ?? RULES.lufs, hasMusic = !!o.hasMusic, hasSfx = !!o.hasSfx, stems = !!o.stems;
  const g = [], sum = [];
  const tap = (label, name) => { if (!stems) return label; g.push(`[${label}]asplit=2[${label}_m][${name}_stem]`); return `${label}_m`; };
  const voice = `[${L.voice}]aresample=${SR},aformat=sample_fmts=fltp:channel_layouts=stereo,${voiceChain(o)},${loudnormApply({ loud: o.loud, target })},aresample=${SR},aformat=sample_fmts=fltp:channel_layouts=stereo`;
  if (hasMusic) g.push(`${voice},asplit=2[sv_v][sv_key]`); else g.push(`${voice}[sv_v]`);
  sum.push(tap("sv_v", "voice"));
  if (hasMusic) {
    g.push(`[${L.music}]${musicChain({ editSeconds: o.editSeconds, levelDb: o.musicLevelDb, musicLufs: o.musicLufs, musicSeconds: o.musicSeconds, target })}[sv_m0]`);
    g.push(`[sv_m0][sv_key]${duck()}[sv_m]`);
    sum.push(tap("sv_m", "music"));
  }
  if (hasSfx) {
    // the stem is already at its level; it is not ducked, an effect lands on a cut and must be heard
    g.push(`[${L.sfx}]aresample=${SR},aformat=sample_fmts=fltp:channel_layouts=stereo[sv_x]`);
    sum.push(tap("sv_x", "sfx"));
  }
  const trim = clamp(num(o.trimDb) ?? 0, -6, 6);
  const end = `${Math.abs(trim) >= 0.05 ? `volume=${f(trim, 2)}dB,` : ""}alimiter=limit=${f(lin(CEILING_DB), 4)}:attack=5:release=50:level=false:latency=true[${L.mix}]`;
  // normalize=0: amix would otherwise turn every part down by the number of parts. duration=first: the voice is the length of the video.
  if (sum.length > 1) g.push(`${sum.map((s) => `[${s}]`).join("")}amix=inputs=${sum.length}:duration=first:dropout_transition=0:normalize=0,${end}`);
  else g.push(`[${sum[0]}]${end}`);
  return g.join(";");
}

/** First pass over the voice only: [voice] -> [measured], printing loudnorm's numbers. */
export function measureGraph(o = {}) {
  const L = { voice: "voice", out: "measured", ...(o.labels || {}) };
  return `[${L.voice}]aresample=${SR},aformat=sample_fmts=fltp:channel_layouts=stereo,${voiceChain(o)},${loudnormMeasure({ target: num(o.target) ?? RULES.lufs })}[${L.out}]`;
}

// ---------------------------------------------------------------- reading ffmpeg's measurements

/** loudnorm print_format=json -> { i, tp, lra, thresh, offset } (first pass), or null. */
export function readLoudnorm(text) {
  const m = String(text).match(/\{\s*"input_i"[\s\S]*?\}/);
  if (!m) return null;
  let j; try { j = JSON.parse(m[0]); } catch { return null; }
  const n = (k) => { const v = Number(j[k]); return Number.isFinite(v) ? v : null; };
  return { i: n("input_i"), tp: n("input_tp"), lra: n("input_lra"), thresh: n("input_thresh"), offset: n("target_offset"), type: j.normalization_type || null };
}

/** "linear" or "dynamic" from a second pass that ran with print_format=summary; null when it did not say. */
export function readLoudnormType(text) {
  const m = String(text).match(/Normalization Type:\s*(\w+)/i);
  return m ? m[1].toLowerCase() : null;
}

/** ebur128=peak=true summary -> { lufs, truePeak, lra }. */
export function readEbur128(text) {
  const s = String(text), tail = s.slice(Math.max(0, s.lastIndexOf("Summary:")));
  const g = (re) => { const m = tail.match(re); return m ? Number(m[1]) : null; };
  return { lufs: g(/I:\s+(-?[\d.]+) LUFS/), truePeak: g(/Peak:\s+(-?[\d.]+) dBFS/), lra: g(/LRA:\s+(-?[\d.]+) LU/) };
}

/** astats (overall RMS + peak) -> { rms, peak } in dB; silence reads as -Infinity. */
export function readAstats(text) {
  const g = (re) => { const m = String(text).match(re); return !m ? null : m[1] === "-inf" ? -Infinity : Number(m[1]); };
  return { rms: g(/RMS level dB:\s*(-?[\d.]+|-inf)/), peak: g(/Peak level dB:\s*(-?[\d.]+|-inf)/) };
}

// ---------------------------------------------------------------- sound effects, made here (no sound files needed)

// A fixed-seed random source: the same whoosh every time, so an export never changes for no reason and tests can check it.
function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** A soft whoosh: noise through a filter that sweeps upward, swelling and falling away, drifting slightly left to right. */
export function synthWhoosh({ seconds = 0.35, sr = SR, seed = 7 } = {}) {
  const n = Math.round(seconds * sr), l = new Float32Array(n), r = new Float32Array(n), rand = rng(seed);
  let low = 0, band = 0;
  for (let i = 0; i < n; i++) {
    const p = i / n;
    const fc = 350 * Math.pow(2600 / 350, p);                  // the sweep is what makes noise read as movement
    const k = 2 * Math.sin(Math.PI * fc / sr), q = 0.9;
    const x = rand() * 2 - 1;
    low += k * band; const high = x - low - q * band; band += k * high;   // state-variable filter, band-pass output
    const env = Math.pow(Math.sin(Math.PI * Math.pow(p, 0.8)), 2);       // starts and ends at zero: no click
    const pan = (p - 0.5) * 0.5, v = band * env;
    l[i] = v * Math.cos((pan + 1) * Math.PI / 4); r[i] = v * Math.sin((pan + 1) * Math.PI / 4);
  }
  return { l, r };
}

/** A soft pop: a very short note that falls in pitch and dies away in a few hundredths of a second. */
export function synthPop({ seconds = 0.09, sr = SR } = {}) {
  const n = Math.round(seconds * sr), l = new Float32Array(n), r = new Float32Array(n);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    ph += 2 * Math.PI * (520 + 380 * Math.exp(-t / 0.012)) / sr;
    const env = Math.min(1, t / 0.002) * Math.exp(-t / 0.018) * Math.min(1, (n - i) / (0.01 * sr));
    l[i] = r[i] = (Math.sin(ph) + 0.25 * Math.sin(2 * ph)) * env;
  }
  return { l, r };
}

/** A sparkle: three small bell notes going up, each ringing out for a moment, spread a little left to right. */
export function synthSparkle({ seconds = 0.9, sr = SR } = {}) {
  const n = Math.round(seconds * sr), l = new Float32Array(n), r = new Float32Array(n);
  const notes = [[0, 1568, -0.35], [0.075, 2093, 0.1], [0.15, 2637, 0.4]];        // start (s), pitch (Hz), place left to right
  for (const [at, hz, pan] of notes) {
    const i0 = Math.round(at * sr), gl = Math.cos((pan + 1) * Math.PI / 4), gr = Math.sin((pan + 1) * Math.PI / 4);
    for (let i = i0; i < n; i++) {
      const t = (i - i0) / sr, env = Math.min(1, t / 0.003) * Math.exp(-t / 0.16) * Math.min(1, (n - i) / (0.02 * sr));
      // a bell is a note plus overtones that are not whole multiples of it, dying faster than the note
      const v = (Math.sin(2 * Math.PI * hz * t) + 0.42 * Math.exp(-t / 0.07) * Math.sin(2 * Math.PI * hz * 2.76 * t) + 0.2 * Math.exp(-t / 0.04) * Math.sin(2 * Math.PI * hz * 5.4 * t)) * env;
      l[i] += v * gl; r[i] += v * gr;
    }
  }
  return { l, r };
}

/** Raw decoded audio (ffmpeg -f s16le or f32le, 48 kHz) -> { l, r }, for the user's own effect files. */
export function soundFromPcm(buf, { channels = 2, format = "s16le" } = {}) {
  const bytes = format === "f32le" ? 4 : 2, n = Math.floor(buf.length / (bytes * channels));
  const l = new Float32Array(n), r = new Float32Array(n);
  const at = format === "f32le" ? (o) => buf.readFloatLE(o) : (o) => buf.readInt16LE(o) / 32768;
  for (let i = 0; i < n; i++) { const o = i * bytes * channels; l[i] = at(o); r[i] = channels > 1 ? at(o + bytes) : l[i]; }
  return { l, r };
}

/** RMS over both channels and the sample peak, in dB. */
export function soundLevel({ l, r }) {
  let s = 0, pk = 0;
  for (let i = 0; i < l.length; i++) { s += l[i] * l[i] + r[i] * r[i]; pk = Math.max(pk, Math.abs(l[i]), Math.abs(r[i])); }
  return { rms: l.length ? 10 * Math.log10(s / (2 * l.length) + 1e-20) : -Infinity, peak: dB(pk) };
}

/**
 * Where effects go: the start of each kept part whose zoom differs from the part before it (the punch-in cuts).
 * Never in the first half second, never two within 10 frames, at most one every 2.5 seconds, and not so late that the
 * video ends before the effect does. segments: [{ f0, f1, zoom }] (the edit) or [{ local0, local1, zoom }] (the render list).
 * Returns [{ t, frame, kind }]: "whoosh" where the picture punches in, "pop" where it goes back.
 */
export function sfxCues(segments, fps, { minGapSeconds = 2.5, minGapFrames = 10, lead = 0.5, tail = 0.5 } = {}) {
  const rate = Array.isArray(fps) ? fps[0] / fps[1] : Number(fps);
  if (!(rate > 0) || !Array.isArray(segments)) return [];
  const len = (s) => { const n = Math.max(0, (s.f1 ?? s.local1 ?? 0) - (s.f0 ?? s.local0 ?? 0)); return s.speed && s.speed !== 1 ? Math.max(1, Math.round(n / s.speed)) : n; };
  const total = segments.reduce((n, s) => n + len(s), 0);
  const cues = []; let frame = 0, prev = null, last = -Infinity;
  for (const s of segments) {
    const z = num(s.zoom) ?? 1;
    if (prev != null && Math.abs(z - prev) > 0.001) {
      const t = frame / rate;
      if (t >= lead && frame - last >= minGapFrames && (frame - last) / rate >= minGapSeconds && (total - frame) / rate >= tail) {
        cues.push({ t: Number(t.toFixed(4)), frame, kind: z > prev ? "whoosh" : "pop" });
        last = frame;
      }
    }
    prev = z; frame += len(s);
  }
  return cues;
}

/**
 * All effects in one stereo stem as long as the edit: { l, r, placed: [{ t, kind, peak }] }.
 * sounds: { whoosh, pop } as { l, r } (see soundFromPcm) replace the built-in ones with the user's own files.
 * Every sound, built-in or not, is set to the same quiet level (levelDb under the voice) and no peak may pass peakDb,
 * so a loud file dropped in "08 Sound effects" cannot make a loud video.
 */
export function sfxStem({ cues = [], seconds, sounds = {}, levelDb = RULES.sfx, target = RULES.lufs, peakDb = RULES.sfxPeak - 1, sr = SR } = {}) {
  const n = Math.max(1, Math.round((num(seconds) ?? 0) * sr)), l = new Float32Array(n), r = new Float32Array(n), placed = [], ready = {};
  const builtIn = (kind) => (kind === "pop" ? synthPop({ sr }) : kind === "sparkle" ? synthSparkle({ sr }) : kind === "whoosh" ? synthWhoosh({ sr }) : null);
  // lift: dB above the usual effect level. A cue may say its own (a library sound does); a sparkle chime is 4 by default.
  const prepare = (kind, lift) => {
    let s = sounds[kind] || builtIn(kind);
    if (!s || !s.l || !s.l.length) return null;                                   // a sound that is not there is left out, never guessed
    // 2 s at most, faded at the end: effects are at least 2.5 s apart, so two can never pile up
    const max = Math.round(2 * sr);
    if (s.l.length > max) {
      s = { l: s.l.slice(0, max), r: s.r.slice(0, max) };
      const fade = Math.round(0.05 * sr);
      for (let i = 0; i < fade; i++) { const k = i / fade; s.l[max - 1 - i] *= k; s.r[max - 1 - i] *= k; }
    }
    const lv = soundLevel(s);
    if (!Number.isFinite(lv.rms) || lv.rms < -120) return null;                 // an empty file
    // The voice at -14 LUFS reads about 2.3 dB lower as plain per-channel RMS, hence the same shift here.
    let gain = target - 2.3 + levelDb + lift - lv.rms;        // a chime is asked for by name, so it sits a little above the cut effects
    if (lv.peak + gain > peakDb) gain = peakDb - lv.peak;
    const k = lin(gain);
    return { l: s.l.map((v) => v * k), r: s.r.map((v) => v * k), peak: lv.peak + gain };
  };
  for (const c of cues) {
    const kind = typeof c.kind === "string" && c.kind ? c.kind : "whoosh";
    const lift = num(c.lift) ?? (kind === "sparkle" ? 4 : 0), key = `${kind}|${lift}`;
    const s = key in ready ? ready[key] : (ready[key] = prepare(kind, lift));
    const at = Math.round((num(c.t) ?? -1) * sr);
    if (!s || at < 0 || at >= n) continue;
    const m = Math.min(s.l.length, n - at);
    for (let i = 0; i < m; i++) { l[at + i] += s.l[i]; r[at + i] += s.r[i]; }
    placed.push({ t: at / sr, kind, peak: Number(s.peak.toFixed(2)), ...(c.spark ? { spark: true } : {}), ...(c.placed ? { placed: true } : {}) });
  }
  // Sounds can land on top of each other (a chime on a cut, two chimes on neighbouring words). Each one alone keeps to the
  // rule; the sum is what is heard, so the sum is measured, and turned down as a whole if it goes over.
  let top = 0; for (let i = 0; i < n; i++) { const a = Math.abs(l[i]), b = Math.abs(r[i]); if (a > top) top = a; if (b > top) top = b; }
  let peak = top > 0 ? 20 * Math.log10(top) : -Infinity;
  if (peak > peakDb + 0.001) { const k = lin(peakDb - peak); for (let i = 0; i < n; i++) { l[i] *= k; r[i] *= k; } peak = peakDb; }
  return { l, r, placed, peak: Number.isFinite(peak) ? Number(peak.toFixed(2)) : null };
}

/** { l, r } -> the bytes of a 16-bit stereo WAV. (writeWav in util.mjs is mono 16 kHz, for listening only.) */
export function stereoWav({ l, r }, sr = SR) {
  const n = l.length, bytes = n * 4, b = Buffer.alloc(44 + bytes);
  b.write("RIFF", 0); b.writeUInt32LE(36 + bytes, 4); b.write("WAVE", 8); b.write("fmt ", 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(2, 22); b.writeUInt32LE(sr, 24);
  b.writeUInt32LE(sr * 4, 28); b.writeUInt16LE(4, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(bytes, 40);
  const q = (v) => Math.round(clamp(v, -1, 1) * 32767);
  for (let i = 0; i < n; i++) { b.writeInt16LE(q(l[i]), 44 + i * 4); b.writeInt16LE(q(r[i]), 46 + i * 4); }
  return b;
}

export function writeStereoWav(file, sound, sr = SR) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, stereoWav(sound, sr));
  return file;
}
