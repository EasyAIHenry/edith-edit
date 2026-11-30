import test from "node:test";
import assert from "node:assert/strict";
import * as S from "../server/sound.mjs";

test("the voice chain is only a rumble filter when clean-up is off", () => {
  assert.equal(S.voiceChain({ clean: false }), "highpass=f=80");
  const on = S.voiceChain({ clean: true, floorDb: -59, speechDb: -17 });
  assert.match(on, /^highpass=f=80,afftdn=/); assert.match(on, /acompressor=/); assert.match(on, /alimiter=/);
  assert.doesNotMatch(on, /NaN|undefined|e-\d/);
});

test("a room that is already quiet gets no noise reduction", () => {
  assert.equal(S.denoise({ floorDb: -85, speechDb: -17 }), "");
  assert.match(S.denoise({ floorDb: -55, speechDb: -17 }), /afftdn=nr=/);
});

test("noise reduction never goes past 10 dB however noisy the room", () => {
  const nr = Number(S.denoise({ floorDb: -30, speechDb: -17 }).match(/nr=([\d.]+)/)[1]);
  assert.ok(nr <= 10 && nr >= 6);
});

test("effects land only where the picture punches in or out, never crowded", () => {
  const fps = 25, segs = [];
  for (let i = 0; i < 40; i++) segs.push({ f0: i * 25, f1: (i + 1) * 25, zoom: i % 2 ? 1.07 : 1 });      // a cut every second
  const cues = S.sfxCues(segs, fps);
  assert.ok(cues.length > 5);
  for (let i = 1; i < cues.length; i++) assert.ok(cues[i].t - cues[i - 1].t >= 2.5 - 1e-6, "at least 2.5 s apart");
  assert.ok(cues[0].t >= 0.5 && cues.at(-1).t <= 40 - 0.5);
  assert.deepEqual(S.sfxCues([{ f0: 0, f1: 100, zoom: 1 }, { f0: 100, f1: 200, zoom: 1 }], fps), [], "no zoom change, no effect");
});

test("a loud effect file cannot make a loud video", () => {
  const n = 4800, loudSound = { l: new Float32Array(n).fill(0.99), r: new Float32Array(n).fill(0.99) };
  const stem = S.sfxStem({ cues: [{ t: 1, kind: "whoosh" }, { t: 4, kind: "pop" }], seconds: 6, sounds: { whoosh: loudSound } });
  assert.equal(stem.placed.length, 2);
  for (const p of stem.placed) assert.ok(p.peak <= S.RULES.sfxPeak, `peak ${p.peak}`);
  let peak = 0; for (const v of stem.l) peak = Math.max(peak, Math.abs(v));
  assert.ok(20 * Math.log10(peak) <= S.RULES.sfxPeak + 0.01);
});

test("an effect past the end of the video is not placed", () => {
  assert.equal(S.sfxStem({ cues: [{ t: 9, kind: "pop" }], seconds: 3 }).placed.length, 0);
});

test("music is looped when it is shorter than the edit and faded at both ends", () => {
  const short = S.musicChain({ editSeconds: 60, musicSeconds: 20, musicLufs: -10 });
  assert.match(short, /aloop=loop=-1/); assert.match(short, /atrim=end=60/); assert.match(short, /afade=t=out:st=58\.5/);
  assert.doesNotMatch(S.musicChain({ editSeconds: 30, musicSeconds: 120, musicLufs: -10 }), /aloop/);
});

test("the mix graph names every part it is given and ends in one limiter", () => {
  const g = S.mixGraph({ clean: true, floorDb: -59, speechDb: -17, hasMusic: true, hasSfx: true, editSeconds: 30, musicLufs: -11, musicSeconds: 100, labels: { voice: "ac", mix: "ao" } });
  assert.match(g, /^\[ac\]/); assert.match(g, /\[music\]/); assert.match(g, /\[sfx\]/); assert.match(g, /amix=inputs=3:duration=first:dropout_transition=0:normalize=0/); assert.match(g, /alimiter=[^;]*\[ao\]$/);
  assert.match(g, /sidechaincompress=/);
  const alone = S.mixGraph({ clean: false, labels: { voice: "ac", mix: "ao" } });
  assert.doesNotMatch(alone, /amix|music|sfx/);
});

test("loudness readings are parsed, and a missing one is null not a crash", () => {
  assert.equal(S.readLoudnorm("nothing here"), null);
  const r = S.readLoudnorm('x {\n "input_i" : "-25.36",\n "input_tp" : "-14.00",\n "input_lra" : "6.60",\n "input_thresh" : "-35.5",\n "target_offset" : "0.1"\n} y');
  assert.equal(r.i, -25.36); assert.equal(r.lra, 6.6);
});
