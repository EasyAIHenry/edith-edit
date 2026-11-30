// Run with: npm test.  Speed per part, voice off per part, deleted captions. Invented content only.
import test from "node:test";
import assert from "node:assert/strict";
import * as A from "../server/analysis.mjs";
import { sfxCues } from "../server/sound.mjs";
import { cleanDecisions } from "../server/project.mjs";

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
const LINES = ["First we open the big brown box.", "Then we plug it in.", "Now it starts to glow.", "Last we close the lid."];
const build = (s, extra = {}) => A.buildEdit(s.atoms, s.words, { fps: 25, total: s.total, pacing: "tight", ...extra });

test("no speed and no voice-off set: the edit is exactly what it was", () => {
  const s = say(LINES), plain = JSON.stringify(build(s));
  assert.equal(JSON.stringify(build(s, { speed: {}, mute: {} })), plain);
  assert.equal(JSON.stringify(build(s, { speed: { 1: 1 }, mute: { 1: false } })), plain);
  assert.equal(JSON.stringify(build(s, { speed: { 1: 9 } })), plain, "a speed out of range is no speed");
});

test("a faster part takes less of the edit, a slower one more, and nothing else moves", () => {
  const s = say(LINES), base = build(s), fast = build(s, { speed: { 1: 2 } }), slow = build(s, { speed: { 1: 0.5 } });
  const n = base.segments[1].f1 - base.segments[1].f0;
  assert.equal(fast.segments[1].speed, 2);
  assert.deepEqual([fast.segments[1].f0, fast.segments[1].f1], [base.segments[1].f0, base.segments[1].f1], "the same footage");
  assert.equal(fast.frames, base.frames - n + Math.round(n / 2));
  assert.equal(slow.frames, base.frames - n + n * 2);
  assert.equal(A.segFrames(fast.segments[1]), Math.round(n / 2));
  assert.equal(fast.segments[0].speed, undefined);
});

test("moments map into a faster part at its speed, and captions keep to the words", () => {
  const s = say(LINES), base = build(s), fast = build(s, { speed: { 1: 2 } });
  const t = s.atoms[1].t0 + 0.6;
  const startB = A.rawToEdit(base.segments, 25, base.segments[1].f0 / 25), startF = A.rawToEdit(fast.segments, 25, fast.segments[1].f0 / 25);
  assert.ok(Math.abs((A.rawToEdit(base.segments, 25, t) - startB) / 2 - (A.rawToEdit(fast.segments, 25, t) - startF)) < 1e-9, "half as far into the part");
  const caps = A.buildCaptions(s.atoms, s.words, fast, {}), cb = A.buildCaptions(s.atoms, s.words, base, {});
  assert.equal(caps.map((c) => c.text).join(" "), cb.map((c) => c.text).join(" "));
  for (let i = 1; i < caps.length; i++) assert.ok(caps[i].f0 >= caps[i - 1].f1);
  assert.ok(caps.at(-1).f1 <= fast.frames);
  const later = (list) => list.find((c) => c.text.startsWith("Now")).f0;
  assert.equal(later(cb) - later(caps), base.frames - fast.frames, "everything after the fast part comes that much sooner");
});

test("phrases with a different speed or voice are never one part, and meet in the middle of the pause", () => {
  const s = say(LINES, 0.24), one = build(s);
  assert.equal(one.segments.length, 1);
  const two = build(s, { speed: { 2: 1.5, 3: 1.5 } });
  assert.deepEqual(two.segments.map((x) => x.atoms), [[0, 1], [2, 3]]);
  assert.equal(two.segments[0].f1, two.segments[1].f0, "no frame of the pause is lost");
  assert.deepEqual(two.segments.map((x) => x.zoom), [1, 1], "it is one unbroken picture: no punch-in between them");
  const quiet = build(s, { mute: { 0: true } });
  assert.deepEqual(quiet.segments.map((x) => [x.atoms, !!x.mute]), [[[0], true], [[1, 2, 3], false]]);
  assert.equal(quiet.frames, one.frames);
});

test("sound effects land where the cuts are after a speed change", () => {
  const s = say(LINES), fast = build(s, { speed: { 0: 2 } }), cues = sfxCues(fast.segments, 25, { minGapSeconds: 0, minGapFrames: 0, lead: 0, tail: 0 });
  assert.equal(cues[0].frame, A.segFrames(fast.segments[0]));
});

test("a deleted caption is gone, the words round it are still captioned, and each caption knows its words", () => {
  const s = say(LINES), edit = build(s), all = A.buildCaptions(s.atoms, s.words, edit, {});
  assert.ok(all.every((c) => Array.isArray(c.wi) && c.wi.length === c.words.length));
  assert.ok(!JSON.stringify(all).includes('"wi"'), "the word numbers are not written out with the caption");
  const gone = all[1], rest = A.buildCaptions(s.atoms, s.words, edit, { hide: gone.wi });
  assert.equal(rest.length, all.length - 1);
  assert.ok(!rest.some((c) => c.text === gone.text));
  assert.equal(rest[0].text, all[0].text);
  assert.equal(JSON.stringify(A.buildCaptions(s.atoms, s.words, edit, { hide: [] })), JSON.stringify(all));
});

test("a split carries speed and voice-off to both halves", () => {
  const s = say(LINES), t = s.atoms[1].t0 + 0.6, now = A.applySplits(s.atoms, s.words, [t]).atoms;
  const re = A.renumberChoices(s.atoms, now, { speed: { 1: 1.5, 3: 0.5 }, mute: { 1: true } });
  assert.deepEqual(re.speed, { 1: 1.5, 2: 1.5, 4: 0.5 });
  assert.deepEqual(re.mute, { 1: true, 2: true });
});

test("saved choices: speed, voice-off and deleted captions are checked like everything else", () => {
  const d = cleanDecisions({ speed: { 2: 1.5, 3: 1, 4: 7, x: 2, 5: "2" }, mute: { 1: true, 2: "yes", 3: false }, noCaption: [5, 5, 2, -1, "3", 2.5] });
  assert.deepEqual(d.speed, { 2: 1.5 });
  assert.deepEqual(d.mute, { 1: true });
  assert.deepEqual(d.noCaption, [2, 5]);
  const none = cleanDecisions({});
  assert.ok(!("speed" in none) && !("mute" in none) && !("noCaption" in none));
});

// ---- found by an independent review, 30 Nov 2026

test("deleting a caption leaves its moment empty: the caption before it does not run on, and the rest are not regrouped", () => {
  const s = say(["So this is the thing yes and it works."], 1), edit = build(s), all = A.buildCaptions(s.atoms, s.words, edit, {});
  const k = 1, rest = A.buildCaptions(s.atoms, s.words, edit, { hide: all[k].wi });
  assert.deepEqual(rest.map((c) => c.text), all.filter((_, i) => i !== k).map((c) => c.text), "the other captions keep their words");
  assert.equal(rest[k - 1].f1, all[k - 1].f1, "the one before ends where it did");
  assert.equal(rest[k].f0, all[k + 1].f0);
});

test("one voice-off or speed does not change the punch-in on parts it has nothing to do with", () => {
  const s = say(LINES), base = build(s).segments.map((x) => x.zoom);
  assert.deepEqual(build(s, { mute: { 3: true } }).segments.map((x) => x.zoom), base);
  assert.deepEqual(build(s, { speed: { 0: 1.5 } }).segments.map((x) => x.zoom), base);
  // parts that touch only because an edge was opened by hand are still a jump cut
  const opened = build(s, { trim: { 1: [-9, 0] } }), withMute = build(s, { trim: { 1: [-9, 0] }, mute: { 3: true } });
  assert.deepEqual(withMute.segments.map((x) => x.zoom), opened.segments.map((x) => x.zoom));
});

test("trimming an edge where two parts meet only because of speed moves that edge by the trim, nothing else", () => {
  const s = say(LINES, 0.24), two = build(s, { speed: { 2: 1.5, 3: 1.5 } }), cut = build(s, { speed: { 2: 1.5, 3: 1.5 }, trim: { 2: [0.04, 0] } });
  assert.equal(cut.segments[1].f0, two.segments[1].f0 + 1);
  assert.equal(cut.segments[0].f1, two.segments[0].f1, "the part before it is untouched");
});
