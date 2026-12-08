// Run with: npm test.  The sound effects library: invented content only.
import test from "node:test";
import assert from "node:assert/strict";
import { LIBRARY, libraryList, makeSound, isSoundKey, landOf, nameOf } from "../server/sfxlib.mjs";
import { sfxStem, soundLevel, SR, RULES } from "../server/sound.mjs";
import { cleanDecisions, soundAndLook } from "../server/project.mjs";
import { plan } from "../server/assistant.mjs";

test("every library sound is real, the same every time, and starts and ends without a click", () => {
  assert.ok(LIBRARY.length >= 12);
  for (const e of libraryList()) {
    const s = makeSound(e.id), n = s.l.length;
    assert.ok(n > 0.04 * SR && n <= 2 * SR, `${e.id} length`);
    assert.ok(s.l.every(Number.isFinite) && s.r.every(Number.isFinite), `${e.id} numbers`);
    assert.ok(Math.abs(s.l[0]) < 0.05 && Math.abs(s.l[n - 1]) < 0.01 && Math.abs(s.r[n - 1]) < 0.01, `${e.id} edges`);
    assert.ok(soundLevel(s).rms > -60, `${e.id} is not silent`);
    assert.equal(e.seconds, +(n / SR).toFixed(2));
    assert.ok(landOf(e.id) >= 0 && landOf(e.id) <= e.seconds + 0.001, `${e.id} lands inside itself`);
  }
  assert.equal(makeSound("riser"), makeSound("riser"));          // made once
  assert.equal(landOf("riser"), 1.8);                                // a riser ends on its moment
  assert.equal(makeSound("nope"), null);
});

test("a sound key is a library id or an own file by name, never a path", () => {
  for (const k of ["twinkle", "riser", "own:boom.wav", "own:My laugh 2.mp3"]) assert.ok(isSoundKey(k), k);
  for (const k of ["", "own:", "own:../x.wav", "own:a/b.wav", "own:.hidden.wav", "nope", 3, null]) assert.ok(!isSoundKey(k), String(k));
  assert.equal(nameOf("own:Big laugh.wav"), "Big laugh");
  assert.equal(nameOf("big-whoosh"), "Big whoosh");
});

test("placed sounds in decisions.json are never trusted", () => {
  const d = cleanDecisions({ sounds: [
    { id: "s1", sound: "riser", at: 4.25 },
    { id: "s1", sound: "pop", at: 1 },
    { id: "s2", sound: "own:../../etc", at: 1 },
    { id: "s3", sound: "own:boom.wav", at: 2.0004 },
    { id: "s4", sound: "riser" },
    { id: "x5", sound: "pop", at: 1 },
    { id: "s6", sound: "laser", at: 1 },
    "nonsense",
  ] });
  assert.deepEqual(d.sounds, [{ id: "s1", sound: "riser", at: 4.25 }, { id: "s3", sound: "own:boom.wav", at: 2 }]);
  assert.ok(!("sounds" in cleanDecisions({})));
  assert.equal(cleanDecisions({ sounds: Array.from({ length: 200 }, (_, i) => ({ id: "s" + i, sound: "pop", at: i })) }).sounds.length, 80);
});

test("the sparkle sound option takes a library chime, an own file, none, or the usual", () => {
  for (const v of ["", "none", "twinkle", "own:chime.wav"]) assert.equal(soundAndLook({ sparkleSound: v }).sparkleSound, v);
  for (const v of ["laser", "own:../x", 4]) assert.ok(!("sparkleSound" in soundAndLook({ sparkleSound: v })));
});

test("library sounds go into the effects stem at the quiet level, a riser ending where it is placed", () => {
  const riser = makeSound("riser"), t = 3 - 1.8;
  const st = sfxStem({ cues: [{ t, kind: "riser", lift: 2, placed: true }, { t: 4, kind: "laser" }, { t: 4.5, kind: "twinkle", lift: 4, spark: true }], seconds: 6, sounds: { riser, twinkle: makeSound("twinkle") } });
  assert.deepEqual(st.placed.map((p) => [p.kind, p.placed || false, p.spark || false]), [["riser", true, false], ["twinkle", false, true]]);    // the unknown one is left out
  assert.ok(st.peak <= RULES.sfxPeak - 1 + 0.001);
  // the riser is loudest at its very end, on the moment it was placed
  let top = 0, at = 0; for (let i = 0; i < st.l.length; i++) if (Math.abs(st.l[i]) > top) { top = Math.abs(st.l[i]); at = i / SR; }
  assert.ok(at > 2.6 && at < 3.01, `peak at ${at}`);
});

test("the chat can change the sound the sparkles make, and never mistakes a spoken word for it", () => {
  const W = "this is the best ding ever".split(" ").map((w) => ({ w })), st = { words: W, kept: W.map((_, i) => i), sparkle: [3], options: {}, edited: true, busy: false, lastDid: false };
  assert.deepEqual(plan("use the twinkle sound for the sparkles", st).patch, { options: { sparkleSound: "twinkle" } });
  assert.deepEqual(plan("change the sparkle sound to ding", st).patch, { options: { sparkleSound: "ding" } });
  assert.deepEqual(plan("make the sparkles silent", st).patch, { options: { sparkleSound: "none" } });
  assert.deepEqual(plan("put the sparkle sound back to the usual", { ...st, options: { sparkleSound: "ding" } }).patch, { options: { sparkleSound: "" } });
  assert.deepEqual(plan("add a sparkle every time I say ding", st).patch, { sparkle: { add: [4] } });
  assert.deepEqual(plan("sparkle on ding", st).patch, { sparkle: { add: [4] } });
});
