#!/usr/bin/env node
// Proof tool for the sound chains: node tools/mix.mjs <voice.wav or video> [music file] [--sfx] <out.m4a>
// Runs the real chains from server/sound.mjs on a real file and prints what it MEASURED: noise before and after,
// loudness and true peak of the finished AAC file, how far the music sits under the voice, and the effects.
// Extras: --no-clean (rumble filter only), --level=<dB> (music trim), --stems (keep voice / music / effects as WAV next to the output),
// --no-trim (skip the small second render that corrects the loudness of the whole mix), --json (numbers as JSON on the last line).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { run } from "../server/util.mjs";
import { FFMPEG, FFPROBE, readVoice } from "../server/media.mjs";
import * as A from "../server/analysis.mjs";
import * as S from "../server/sound.mjs";

const LOCAL = ["-protocol_whitelist", "file"];
const argv = process.argv.slice(2), flags = argv.filter((a) => a.startsWith("--")), files = argv.filter((a) => !a.startsWith("--"));
if (files.length < 2 || files.length > 3) { console.error("use: node tools/mix.mjs <voice.wav or video> [music file] [--sfx] [--no-clean] [--level=dB] [--stems] [--no-trim] [--json] <out.m4a>"); process.exit(2); }
const voice = path.resolve(files[0]), out = path.resolve(files[files.length - 1]), music = files.length === 3 ? path.resolve(files[1]) : null;
const has = (f) => flags.includes(f), wantSfx = has("--sfx"), clean = !has("--no-clean");
const levelArg = Number((flags.find((x) => x.startsWith("--level=")) || "").slice(8)), musicLevelDb = Number.isFinite(levelArg) ? levelArg : 0;
const pad = (s, n) => String(s).padEnd(n), db = (v, d = 1) => (v == null || !Number.isFinite(v) ? "  n/a" : v.toFixed(d).padStart(6));
const quiet = ["-nostdin", "-hide_banner", "-nostats"];

async function seconds(file) {
  const { stdout } = await run(FFPROBE, ["-v", "error", ...LOCAL, "-show_entries", "format=duration", "-of", "csv=p=0", file]);
  return Number(stdout.toString().trim()) || 0;
}
/** RMS and peak of one window of a file, optionally through a filter first (used for the frequency bands). */
async function level(file, t0, d, filter = "") {
  const { stderr } = await run(FFMPEG, [...quiet, "-ss", t0.toFixed(3), "-t", d.toFixed(3), ...LOCAL, "-i", file, "-map", "0:a:0", "-af", `${filter ? filter + "," : ""}astats=measure_overall=RMS_level+Peak_level:measure_perchannel=none`, "-f", "null", "-"], { collectErr: true });
  return S.readAstats(stderr);
}
const band = (lo, hi) => `highpass=f=${lo}:p=2,highpass=f=${lo}:p=2,lowpass=f=${hi}:p=2,lowpass=f=${hi}:p=2`;
async function loudness(file) {
  const { stderr } = await run(FFMPEG, [...quiet, ...LOCAL, "-i", file, "-map", "0:a:0", "-af", "ebur128=peak=true", "-f", "null", "-"], { collectErr: true });
  return S.readEbur128(stderr);
}
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);

const t0 = Date.now();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "edith-mix-"));
try {
  // 1. Listen the way the app does: the level curve gives the noise floor, how loud the speech is, and where the phrases are.
  const total = await seconds(voice);
  const env = A.envelope(await readVoice(voice)), stats = A.levelStats(env.db), atoms = A.findAtoms(env.db, stats);
  const floorDb = stats.floor, speechDb = stats.top;
  // windows to measure in: the three longest silences and the three longest phrases, edges trimmed so neither leaks into the other
  const gaps = atoms.slice(1).map((a, i) => ({ t0: atoms[i].t1 + 0.3, t1: a.t0 - 0.3 })).filter((g) => g.t1 - g.t0 >= 0.8).sort((a, b) => (b.t1 - b.t0) - (a.t1 - a.t0)).slice(0, 3).sort((a, b) => a.t0 - b.t0);
  const talk = atoms.map((a) => ({ t0: a.t0 + 0.1, t1: a.t1 - 0.1 })).filter((g) => g.t1 - g.t0 >= 1).sort((a, b) => (b.t1 - b.t0) - (a.t1 - a.t0)).slice(0, 3).sort((a, b) => a.t0 - b.t0);
  console.log(`${path.basename(voice)} · ${total.toFixed(1)} s · ${atoms.length} phrases · noise floor ${floorDb.toFixed(1)} dB · speech ${speechDb.toFixed(1)} dB · clean-up ${clean ? "on" : "off"}`);
  console.log(`voice chain: ${S.voiceChain({ clean, floorDb, speechDb })}`);

  // 2. First pass: the voice through its chain, measured.
  const pass1 = await run(FFMPEG, [...quiet, "-v", "info", ...LOCAL, "-i", voice, "-filter_complex", `[0:a:0]anull[voice];${S.measureGraph({ clean, floorDb, speechDb })}`, "-map", "[measured]", "-f", "null", "-"], { collectErr: true });
  const loud = S.readLoudnorm(pass1.stderr);
  if (!loud) throw new Error("The first pass gave no loudness reading.");
  console.log(`voice after its chain: ${loud.i} LUFS, true peak ${loud.tp} dB, range ${loud.lra} LU`);

  // 3. Music and effects.
  let musicLufs = null, musicSeconds = null, stem = null;
  if (music) { musicSeconds = await seconds(music); musicLufs = (await loudness(music)).lufs; console.log(`music: ${path.basename(music)} · ${musicSeconds.toFixed(1)} s · ${musicLufs} LUFS${musicSeconds < total ? " · will loop" : ""}`); }
  const sfxFile = path.join(tmp, "effects-in.wav");
  if (wantSfx) {
    // No edit here, so stand in for one: a "cut" at the start of every phrase, zoom alternating as the app's punch-in does.
    const fps = 25, marks = [0, ...atoms.slice(1).map((a) => Math.round(a.t0 * fps)), Math.round(total * fps)];
    const segments = marks.slice(0, -1).map((m, i) => ({ f0: m, f1: marks[i + 1], zoom: i % 2 ? 1.07 : 1 })).filter((s) => s.f1 > s.f0);
    const cues = S.sfxCues(segments, fps);
    stem = S.sfxStem({ cues, seconds: total });
    S.writeStereoWav(sfxFile, stem);
    console.log(`effects: ${segments.length - 1} cuts offered, ${cues.length} cues kept`);
  }

  // 4. The real render: mix as AAC, plus each part on its own so it can be measured.
  const names = ["voice", ...(music ? ["music"] : []), ...(stem ? ["sfx"] : [])];
  const render = async (trimDb) => {
    const args = [...quiet, "-v", "info", "-y", ...LOCAL, "-i", voice];
    let n = 1, pre = "[0:a:0]anull[voice]";
    if (music) { args.push(...LOCAL, "-i", music); pre += `;[${n++}:a:0]anull[music]`; }
    if (stem) { args.push(...LOCAL, "-i", sfxFile); pre += `;[${n++}:a:0]anull[sfx]`; }
    const graph = S.mixGraph({ clean, floorDb, speechDb, loud, hasMusic: !!music, hasSfx: !!stem, editSeconds: total, musicLevelDb, musicLufs, musicSeconds, trimDb, stems: true });
    args.push("-filter_complex", `${pre};${graph}`, "-map", "[mix]", "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2", "-movflags", "+faststart", out);
    for (const s of names) args.push("-map", `[${s}_stem]`, "-c:a", "pcm_s24le", path.join(tmp, `${s}.wav`));
    fs.mkdirSync(path.dirname(out), { recursive: true });
    const r = await run(FFMPEG, args, { collectErr: true });
    return { type: S.readLoudnormType(r.stderr), graph };
  };
  let pass = await render(0), final = await loudness(out), trimDb = 0;
  const first = final;
  // Music adds a little to the voice's -14. When the whole mix lands more than 0.3 off, one more render puts it right.
  if (!has("--no-trim") && final.lufs != null && Math.abs(final.lufs - S.RULES.lufs) > 0.3) {
    trimDb = S.RULES.lufs - final.lufs; pass = await render(trimDb); final = await loudness(out);
  }

  // 5. Measure.
  const V = path.join(tmp, "voice.wav"), M = path.join(tmp, "music.wav");
  const noise = [], speech = [];
  for (const g of gaps) noise.push({ ...g, raw: await level(voice, g.t0, g.t1 - g.t0), cleaned: await level(V, g.t0, g.t1 - g.t0) });
  for (const g of talk) {
    const d = g.t1 - g.t0, row = { ...g, raw: await level(voice, g.t0, d), cleaned: await level(V, g.t0, d), rawHi: await level(voice, g.t0, d, band(2000, 8000)), cleanedHi: await level(V, g.t0, d, band(2000, 8000)), rawAir: await level(voice, g.t0, d, band(8000, 16000)), cleanedAir: await level(V, g.t0, d, band(8000, 16000)) };
    if (music) row.music = await level(M, g.t0, d);
    speech.push(row);
  }
  const gain = mean(speech.map((s) => s.cleaned.rms - s.raw.rms));
  console.log(`\nNOISE in silent stretches (dB RMS). "raw at the same gain" = raw noise turned up by the ${gain.toFixed(1)} dB the speech was turned up.`);
  console.log(`  ${pad("window", 18)} ${pad("raw", 8)} ${pad("same gain", 10)} ${pad("finished", 9)} noise removed`);
  for (const n of noise) console.log(`  ${pad(`${n.t0.toFixed(1)}-${n.t1.toFixed(1)} s`, 18)} ${pad(db(n.raw.rms), 8)} ${pad(db(n.raw.rms + gain), 10)} ${pad(db(n.cleaned.rms), 9)} ${db(n.raw.rms + gain - n.cleaned.rms)} dB`);
  console.log(`\nSPEECH (dB RMS). "presence" = the 2-8 kHz band against the whole voice, "air" = 8-16 kHz: a duller voice would lose there.`);
  console.log(`  ${pad("window", 18)} ${pad("raw", 8)} ${pad("finished", 9)} ${pad("presence raw", 13)} ${pad("finished", 9)} ${pad("air raw", 9)} finished`);
  for (const s of speech) console.log(`  ${pad(`${s.t0.toFixed(1)}-${s.t1.toFixed(1)} s`, 18)} ${pad(db(s.raw.rms), 8)} ${pad(db(s.cleaned.rms), 9)} ${pad(db(s.rawHi.rms - s.raw.rms), 13)} ${pad(db(s.cleanedHi.rms - s.cleaned.rms), 9)} ${pad(db(s.rawAir.rms - s.raw.rms), 9)} ${db(s.cleanedAir.rms - s.cleaned.rms)}`);
  const snr0 = mean(speech.map((s) => s.raw.rms)) - mean(noise.map((n) => n.raw.rms)), snr1 = mean(speech.map((s) => s.cleaned.rms)) - mean(noise.map((n) => n.cleaned.rms));
  if (noise.length && speech.length) console.log(`  speech above noise: ${snr0.toFixed(1)} dB raw -> ${snr1.toFixed(1)} dB finished`);

  const result = { floorDb, speechDb, loud, normalization: pass.type, firstRender: first, trimDb, final, noise, speech, music: null, sfx: null };
  if (music) {
    const speechLevel = mean(speech.map((s) => s.cleaned.rms));
    console.log(`\nMUSIC under the voice (dB RMS, music part after ducking against voice part, same windows). Rule: about ${-S.RULES.musicSpeech} under while he speaks, about ${-S.RULES.musicGap} under in gaps.`);
    for (const s of speech) console.log(`  speaking ${pad(`${s.t0.toFixed(1)}-${s.t1.toFixed(1)} s`, 16)} voice ${db(s.cleaned.rms)}  music ${db(s.music.rms)}  music is ${db(s.cleaned.rms - s.music.rms)} dB under`);
    const inGaps = [];
    // only the part of a gap after the music has had time to come back up (release 0.7 s)
    for (const g of gaps) { const a = g.t0 + 1.2, d = g.t1 - a; if (d >= 0.5) inGaps.push({ t0: a, t1: g.t1, music: await level(M, a, d) }); }
    for (const g of inGaps) console.log(`  gap      ${pad(`${g.t0.toFixed(1)}-${g.t1.toFixed(1)} s`, 16)} voice ${db(speechLevel)}* music ${db(g.music.rms)}  music is ${db(speechLevel - g.music.rms)} dB under   (* his level when speaking)`);
    result.music = { speaking: speech.map((s) => s.cleaned.rms - s.music.rms), gaps: inGaps.map((g) => speechLevel - g.music.rms) };
    if (!inGaps.length) console.log("  no silence long enough to measure the music at its gap level");
  }
  if (stem) {
    const file = await level(sfxFile, 0, total), speechLevel = mean(speech.map((s) => s.cleaned.rms));
    const ts = stem.placed.map((p) => p.t), spaces = ts.slice(1).map((t, i) => t - ts[i]);
    const each = [];
    for (const p of stem.placed.slice(0, 400)) each.push((await level(sfxFile, p.t, p.kind === "pop" ? 0.09 : 0.35)).rms);
    console.log(`\nEFFECTS: ${stem.placed.length} placed (${stem.placed.filter((p) => p.kind === "whoosh").length} whoosh, ${stem.placed.filter((p) => p.kind === "pop").length} pop) · loudest peak ${db(file.peak)} dBFS (rule: under ${S.RULES.sfxPeak}) · closest two ${spaces.length ? Math.min(...spaces).toFixed(2) : "n/a"} s apart · first at ${ts.length ? ts[0].toFixed(2) : "n/a"} s`);
    if (each.length) console.log(`  each effect over its own length: ${db(Math.min(...each))} to ${db(Math.max(...each))} dB RMS = ${db(speechLevel - Math.max(...each))} to ${db(speechLevel - Math.min(...each))} dB under his speaking level (rule: about ${-S.RULES.sfx})`);
    result.sfx = { count: stem.placed.length, peak: file.peak, minSpacing: spaces.length ? Math.min(...spaces) : null, first: ts[0] ?? null, under: each.length ? [speechLevel - Math.max(...each), speechLevel - Math.min(...each)] : null };
  }
  console.log(`\nFINISHED FILE ${out}`);
  if (trimDb) console.log(`  first render ${first.lufs} LUFS, so the whole mix was trimmed ${trimDb.toFixed(2)} dB and rendered again`);
  console.log(`  loudness ${final.lufs} LUFS (rule ${S.RULES.lufs}, within 0.7: ${Math.abs(final.lufs - S.RULES.lufs) <= 0.7 ? "PASS" : "LOOK"}) · true peak ${final.truePeak} dB (rule at or under ${S.RULES.truePeak}: ${final.truePeak <= S.RULES.truePeak ? "PASS" : "LOOK"}) · range ${final.lra} LU · loudness step was ${pass.type || "not reported"}`);
  if (has("--stems")) for (const s of names) { const to = out.replace(/\.[^.]+$/, "") + `.${s}.wav`; fs.copyFileSync(path.join(tmp, `${s}.wav`), to); console.log(`  kept ${to}`); }
  console.log(`done in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  if (has("--json")) console.log(JSON.stringify(result));
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
