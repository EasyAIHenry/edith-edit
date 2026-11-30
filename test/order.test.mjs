// Run with: npm test.  Moving parts of the edit around: invented content only.
import test from "node:test";
import assert from "node:assert/strict";
import * as A from "../server/analysis.mjs";

/** Phrases said 1 second apart (far enough that each one is its own part of the edit). */
function say(phrases, gap = 1) {
  const atoms = [], words = []; let t = 1;
  phrases.forEach((p, i) => {
    const ws = p.split(" "), dur = ws.length / 3;
    atoms.push({ id: i, t0: +t.toFixed(3), t1: +(t + dur).toFixed(3), peak: -15 });
    ws.forEach((w, k) => words.push({ w, t0: t + (k / ws.length) * dur, t1: t + ((k + 1) / ws.length) * dur, p: 1, atom: i }));
    t += dur + gap;
  });
  A.attach(words, atoms);
  A.markCuts(atoms, words);
  return { atoms, words, total: t + 1 };
}
const LINES = ["First we open the box.", "Then we plug it in.", "Now it starts to glow.", "Last we close the lid."];
const build = (s, extra = {}) => A.buildEdit(s.atoms, s.words, { fps: 25, total: s.total, pacing: "tight", ...extra });
const heard = (s, edit, decisions = {}) => A.buildCaptions(s.atoms, s.words, edit, { decisions }).map((c) => c.text).join(" ");

test("an order is only used when it is a real reordering of these phrases", () => {
  assert.equal(A.playOrder(undefined, 4), null);
  assert.equal(A.playOrder([0, 1, 2, 3], 4), null, "the filmed order is no order at all");
  assert.equal(A.playOrder([0, 1, 1, 3], 4), null, "a phrase twice");
  assert.equal(A.playOrder([0, 1, 2, 9], 4), null, "a phrase that does not exist");
  assert.equal(A.playOrder([3, 2, 1, 0, 4], 4), null, "longer than the phrases there are");
  assert.equal(A.playOrder(["1", "0"], 2), null, "not numbers");
  assert.deepEqual(A.playOrder([2, 0, 1, 3], 4), [2, 0, 1, 3]);
  assert.deepEqual(A.playOrder([1, 0], 4), [1, 0, 2, 3], "footage added later follows the order that was set");
});

test("moving phrases: before another one, or to the end", () => {
  assert.deepEqual(A.moveInOrder(null, 4, [2], 0), [2, 0, 1, 3]);
  assert.deepEqual(A.moveInOrder(null, 4, [0], null), [1, 2, 3, 0]);
  assert.deepEqual(A.moveInOrder([2, 0, 1, 3], 4, [3, 2], 1), [0, 2, 3, 1], "moved phrases keep their own order");
  assert.deepEqual(A.moveInOrder(null, 4, [1], 1), [0, 1, 2, 3], "moving a phrase before itself changes nothing");
  assert.deepEqual(A.moveInOrder([2, 0, 1, 3], 4, [2], 3), [0, 1, 2, 3], "moving it back gives the filmed order again");
});

test("with no order, and with the filmed order, the edit is exactly what it was", () => {
  const s = say(LINES), plain = JSON.stringify(build(s));
  assert.equal(JSON.stringify(build(s, { order: [0, 1, 2, 3] })), plain);
  assert.equal(JSON.stringify(build(s, { order: [0, 0, 2, 3] })), plain, "an order that cannot be used is ignored");
  assert.equal(build(s).reordered, undefined);
});

test("a moved part plays where it was put, with the same footage and nothing lost", () => {
  const s = say(LINES), plain = build(s), moved = build(s, { order: [2, 0, 1, 3] });
  assert.equal(moved.reordered, true);
  assert.deepEqual(moved.segments.map((x) => x.atoms[0]), [2, 0, 1, 3]);
  assert.equal(moved.frames, plain.frames, "the edit is the same length");
  const key = (x) => `${x.f0}-${x.f1}`;
  assert.deepEqual(moved.segments.map(key).sort(), plain.segments.map(key).sort(), "every part is the same stretch of footage");
  assert.deepEqual(moved.cuts, plain.cuts, "what was cut is the same, listed in the order it was filmed");
});

test("no frame of footage is used twice when the last part is one filmed before another kept part", () => {
  const s = say(LINES, 0.2), moved = build(s, { order: [1, 2, 3, 0] });       // phrases close together: the long tail of the last part could run into the next phrase
  const filmed = [...moved.segments].sort((x, y) => x.f0 - y.f0);
  for (let i = 1; i < filmed.length; i++) assert.ok(filmed[i].f0 >= filmed[i - 1].f1, "two parts overlap in the footage");
  assert.equal(moved.segments.at(-1).atoms.at(-1), 0);
});

test("phrases filmed back to back join into one part only when they also play back to back", () => {
  const s = say(LINES, 0.2);
  assert.equal(build(s).segments.length, 1, "close together and in order: one part");
  const moved = build(s, { order: [0, 2, 1, 3] });
  assert.deepEqual(moved.segments.map((x) => x.atoms), [[0], [2], [1], [3]]);
  assert.deepEqual(build(s, { order: [2, 3, 0, 1] }).segments.map((x) => x.atoms), [[2, 3], [0, 1]]);
});

test("a moment of the footage maps to where it plays in the moved edit", () => {
  const s = say(LINES), moved = build(s, { order: [2, 0, 1, 3] });
  const t2 = s.atoms[2].t0 + 0.05, t0 = s.atoms[0].t0 + 0.05;
  assert.ok(A.rawToEdit(moved.segments, 25, t2) < A.rawToEdit(moved.segments, 25, t0), "phrase 2 now plays before phrase 0");
  assert.equal(A.rawToEdit(moved.segments, 25, s.atoms[0].t1 + 0.5), null, "a cut moment is nowhere in the edit");
});

test("captions follow the order the parts play in, and never run backwards", () => {
  const s = say(LINES), moved = build(s, { order: [2, 0, 1, 3] });
  assert.equal(heard(s, moved), "Now it starts to glow First we open the box Then we plug it in Last we close the lid");
  const caps = A.buildCaptions(s.atoms, s.words, moved, {});
  for (let i = 1; i < caps.length; i++) assert.ok(caps[i].f0 >= caps[i - 1].f1, "captions overlap");
  assert.ok(caps.at(-1).f1 <= moved.frames);
  assert.deepEqual(A.keptInPlayOrder(s.atoms, {}, moved).map((x) => x.a.id), [2, 0, 1, 3]);
});

test("a cut phrase stays cut when parts are moved, and comes back in its place", () => {
  const s = say(LINES), order = [2, 0, 1, 3];
  const cut = build(s, { order, decisions: { 0: "cut" } });
  assert.deepEqual(cut.segments.map((x) => x.atoms[0]), [2, 1, 3]);
  assert.equal(heard(s, cut, { 0: "cut" }), "Now it starts to glow Then we plug it in Last we close the lid");
});

test("footage added after an order was set plays after it", () => {
  const s = say([...LINES, "And that is all of it."]), moved = build(s, { order: [2, 0, 1, 3] });
  assert.deepEqual(moved.segments.map((x) => x.atoms[0]), [2, 0, 1, 3, 4]);
});

test("a transcript line never runs from one clip into the next", () => {
  const s = say(["and then we open the", "box and look inside it."], 0.3);     // one sentence, said across the join of two clips
  assert.equal(A.buildLines(s.atoms, s.words).length, 1);
  const join = (s.atoms[0].t1 + s.atoms[1].t0) / 2;
  assert.deepEqual(A.buildLines(s.atoms, s.words, [join]).map((l) => l.atoms), [[0], [1]]);
});
