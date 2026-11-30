// Run with: npm test.  The razor (split), edges moved by hand (trim) and what they must never break. Invented content only.
import test from "node:test";
import assert from "node:assert/strict";
import * as A from "../server/analysis.mjs";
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
const heard = (s, edit, decisions = {}) => A.buildCaptions(s.atoms, s.words, edit, { decisions }).map((c) => c.text).join(" ");
const plain = (s) => JSON.stringify(build(s));

test("split points are cleaned: numbers only, in order, never two on top of each other", () => {
  assert.deepEqual(A.cleanSplits([3, 1, "x", 1.02, NaN, -4, 2.5]), [1, 2.5, 3]);
  assert.deepEqual(A.cleanSplits(undefined), []);
});

test("with no split inside a phrase, the phrases are the very same ones", () => {
  const s = say(LINES);
  assert.equal(A.applySplits(s.atoms, s.words, []).atoms, s.atoms);
  assert.equal(A.applySplits(s.atoms, s.words, [s.atoms[0].t1 + 0.4]).atoms, s.atoms, "a split in the pause between two phrases splits no phrase");
});

test("a split inside a phrase makes two phrases, and every word stays with the half it is said in", () => {
  const s = say(LINES), a0 = s.atoms[0], t = a0.t0 + (a0.t1 - a0.t0) * (4 / 7);          // after "First we open the"
  const now = A.applySplits(s.atoms, s.words, [t]);
  assert.equal(now.atoms.length, 5);
  assert.deepEqual(now.atoms.map((a) => a.id), [0, 1, 2, 3, 4]);
  assert.equal(now.atoms[0].text, "First we open the"); assert.equal(now.atoms[1].text, "big brown box.");
  assert.equal(now.atoms[0].t1, now.atoms[1].t0);
  assert.equal(now.atoms[2].text, "Then we plug it in.");
  assert.equal(now.words.length, s.words.length);
  assert.ok(now.atoms.every((a) => a.words.every((wi) => now.words[wi].atom === a.id)));
  assert.equal(s.atoms.length, 4, "the phrases as heard are not changed");
});

test("splitting never changes what the app cut by itself", () => {
  const s = say(["So today we look at the new phone.", "So today we look at the new phone.", "It is very fast."], 0.6);
  assert.ok(s.atoms[0].auto, "the earlier read is cut by the rules");
  const a1 = s.atoms[1], now = A.applySplits(s.atoms, s.words, [a1.t0 + 0.8, s.atoms[0].t0 + 0.8]);
  assert.deepEqual(now.atoms.map((a) => !!a.auto), [true, true, false, false, false]);
});

test("the two halves of a split are two parts, cut exactly at the split, with no frame lost or doubled", () => {
  const s = say(LINES), a0 = s.atoms[0], t = a0.t0 + 1.4, before = build(s);
  const now = A.applySplits(s.atoms, s.words, [t]), edit = A.buildEdit(now.atoms, now.words, { fps: 25, total: s.total, pacing: "tight", splits: [t] });
  assert.equal(edit.segments.length, before.segments.length + 1);
  assert.equal(edit.segments[0].f1, Math.round(t * 25)); assert.equal(edit.segments[1].f0, Math.round(t * 25));
  assert.equal(edit.frames, before.frames, "the edit is the same length");
  assert.equal(A.buildCaptions(now.atoms, now.words, edit, {}).map((c) => c.text).join(" "), heard(s, before));
});

test("a split in a pause inside one part makes two parts there", () => {
  const s = say(LINES, 0.2);                                   // close together: one part
  assert.equal(build(s).segments.length, 1);
  const t = (s.atoms[1].t1 + s.atoms[2].t0) / 2, edit = build(s, { splits: [t] });
  assert.deepEqual(edit.segments.map((x) => x.atoms), [[0, 1], [2, 3]]);
  assert.equal(build(s, { splits: [] }).segments.length, 1);
});

test("choices follow the phrases when a split renumbers them", () => {
  const s = say(LINES), t = s.atoms[1].t0 + 0.6, now = A.applySplits(s.atoms, s.words, [t]).atoms;       // phrase 1 becomes 1 and 2
  const re = A.renumberChoices(s.atoms, now, { lines: { 1: "cut", 3: "cut" }, order: [2, 0, 1, 3], trim: { 1: [0.2, 0.3], 0: [0.1, 0] } });
  assert.deepEqual(re.lines, { 1: "cut", 2: "cut", 4: "cut" });
  assert.deepEqual(re.order, [3, 0, 1, 2, 4]);
  assert.deepEqual(re.trim, { 0: [0.1, 0], 1: [0.2, 0], 2: [0, 0.3] });
  assert.equal(A.renumberChoices(s.atoms, now, {}).order, null);
});

test("split then cut the middle: only that stretch leaves the edit", () => {
  const s = say(LINES), a0 = s.atoms[0], t1 = a0.t0 + 0.67, t2 = a0.t0 + 1.34;        // "First we | open the | big brown box."
  const now = A.applySplits(s.atoms, s.words, [t1, t2]);
  const edit = A.buildEdit(now.atoms, now.words, { fps: 25, total: s.total, pacing: "tight", splits: [t1, t2], decisions: { 1: "cut" } });
  assert.equal(A.buildCaptions(now.atoms, now.words, edit, { decisions: { 1: "cut" } }).map((c) => c.text).join(" "), "First we big brown box Then we plug it in Now it starts to glow Last we close the lid");
  assert.equal(edit.segments[0].f1, Math.round(t1 * 25)); assert.equal(edit.segments[1].f0, Math.round(t2 * 25));
});

test("no trim, or a trim of nothing, leaves the edit exactly as it was", () => {
  const s = say(LINES);
  assert.equal(JSON.stringify(build(s, { trim: {} })), plain(s));
  assert.equal(JSON.stringify(build(s, { trim: { 1: [0, 0] }, splits: [] })), plain(s));
  assert.equal(build(s).trimmed, undefined);
});

test("trimming an edge moves only that edge", () => {
  const s = say(LINES), base = build(s), cut = build(s, { trim: { 1: [0.4, 0] } });
  assert.equal(cut.trimmed, true);
  assert.equal(cut.segments[1].f0, base.segments[1].f0 + 10); assert.equal(cut.segments[1].f1, base.segments[1].f1);
  assert.deepEqual([cut.segments[0], cut.segments[2]], [base.segments[0], base.segments[2]]);
  const end = build(s, { trim: { 1: [0, 0.4] } });
  assert.equal(end.segments[1].f1, base.segments[1].f1 - 10); assert.equal(end.segments[1].f0, base.segments[1].f0);
  assert.ok(!heard(s, cut).includes("Then"), "a word that was trimmed off has no caption");
});

test("an edge can be pulled in only as far as its own phrase, and opened up only into what is not in the edit", () => {
  const s = say(LINES), base = build(s);
  const far = build(s, { trim: { 1: [99, 0] } });
  assert.ok(far.segments[1].f1 - far.segments[1].f0 >= 2 && far.segments[1].f0 < Math.round(s.atoms[1].t1 * 25), "a moment of the phrase is always left");
  const open = build(s, { trim: { 1: [-99, -99] } });
  assert.ok(open.segments[1].f0 >= open.segments[0].f1 && open.segments[1].f0 >= Math.round(s.atoms[0].t1 * 25), "never into the phrase before it");
  assert.ok(open.segments[1].f1 <= Math.round(s.atoms[2].t0 * 25) && open.segments[2].f0 >= open.segments[1].f1, "never into the phrase after it");
  const little = build(s, { trim: { 1: [-0.3, 0] } });
  assert.equal(little.segments[1].f0, base.segments[1].f0 - Math.round(0.3 * 25) + (little.segments[1].f0 - (base.segments[1].f0 - Math.round(0.3 * 25))));
  assert.ok(little.segments[1].f0 < base.segments[1].f0, "it opens up into the pause");
  const filmed = [...open.segments].sort((x, y) => x.f0 - y.f0);
  for (let i = 1; i < filmed.length; i++) assert.ok(filmed[i].f0 >= filmed[i - 1].f1);
});

test("a trim does not open a part into another clip", () => {
  const s = say(LINES), join = s.atoms[1].t0 - 0.2;            // phrase 1 is the first thing in the second clip
  const open = build(s, { trim: { 1: [-2, 0] }, bounds: [join], decisions: { 0: "cut" } });
  assert.ok(open.segments[0].f0 >= Math.round(join * 25));
});

test("saved choices: splits, trims and b-roll are checked like everything else in decisions.json", () => {
  const d = cleanDecisions({ splits: [5, "x", 2, 2, -1], trim: { 3: [0.5, -9], x: [1, 1], 4: [0, 0], 5: "no" }, broll: [
    { id: "b1", file: "shot.mp4", at: 3.2, dur: 500, from: -2 }, { id: "b1", file: "again.mp4", at: 1, dur: 2 }, { id: "b2", file: "../x.mp4", at: 1, dur: 2 }, { id: "B3", file: "a.mp4", at: 1, dur: 2 }, { id: "b4", file: "a.mp4", at: "1", dur: 2 }] });
  assert.deepEqual(d.splits, [2, 5]);
  assert.deepEqual(d.trim, { 3: [0.5, -3] });
  assert.deepEqual(d.broll, [{ id: "b1", file: "shot.mp4", at: 3.2, dur: 120, from: 0 }]);
  const none = cleanDecisions({});
  assert.ok(!("splits" in none) && !("trim" in none) && !("broll" in none));
});

// ---- found by an independent review, 30 Nov 2026

test("a split in a pause loses no frame of the pause: both new edges sit on the split", () => {
  const s = say(LINES, 0.24), one = build(s);
  const t = s.atoms[1].t1 + 0.1, two = build(s, { splits: [t] });
  assert.equal(two.segments.length, 2);
  assert.equal(two.segments[0].f1, two.segments[1].f0);
  assert.equal(two.frames, one.frames, "the edit is the same length");
});

test("a split is not a jump cut: the punch-in does not change at it, nor on the parts after it", () => {
  const s = say(LINES), t = s.atoms[1].t0 + 0.8, now = A.applySplits(s.atoms, s.words, [t]);
  const before = build(s), after = A.buildEdit(now.atoms, now.words, { fps: 25, total: s.total, pacing: "tight", splits: [t] });
  assert.deepEqual(before.segments.map((x) => x.zoom), [1, 1.07, 1, 1.07]);
  assert.deepEqual(after.segments.map((x) => x.zoom), [1, 1.07, 1.07, 1, 1.07]);
  // once a half is moved away it is a jump cut like any other
  const moved = A.buildEdit(now.atoms, now.words, { fps: 25, total: s.total, pacing: "tight", splits: [t], order: [2, 0, 1, 3, 4] });
  assert.deepEqual(moved.segments.map((x) => x.zoom), [1, 1.07, 1, 1.07, 1]);
});

test("a word the split runs through is captioned with the half its middle is in, also when that half is moved", () => {
  const s = say(LINES), big = s.words[4];                      // "big"
  const t = big.t0 + 0.1, now = A.applySplits(s.atoms, s.words, [t]);
  assert.equal(now.atoms[1].text, "big brown box.");
  const moved = A.buildEdit(now.atoms, now.words, { fps: 25, total: s.total, pacing: "tight", splits: [t], order: [1, 0, 2, 3, 4] });
  const caps = A.buildCaptions(now.atoms, now.words, moved, {});
  assert.equal(caps.map((c) => c.text).join(" "), "big brown box First we open the Then we plug it in Now it starts to glow Last we close the lid");
});

test("where a split may go: inside a phrase, in the pause between two phrases of a part, never in the quiet round a part", () => {
  const s = say(LINES, 0.24), edit = build(s), a0 = s.atoms[0], a1 = s.atoms[1];
  assert.equal(A.snapSplit(s.atoms, edit, a0.t0 + 1), +(a0.t0 + 1).toFixed(3));
  assert.equal(A.snapSplit(s.atoms, edit, a0.t1 + 0.1), +(a0.t1 + 0.1).toFixed(3), "in the pause: there");
  assert.equal(A.snapSplit(s.atoms, edit, a1.t0 + 0.02), a1.t0, "just inside the start of a phrase: before it");
  assert.equal(A.snapSplit(s.atoms, edit, a0.t1 - 0.02), a0.t1, "just before the end of a phrase: after it");
  assert.equal(A.snapSplit(s.atoms, edit, a0.t0 - 0.03), null, "in the lead of the part");
  assert.equal(A.snapSplit(s.atoms, edit, s.total - 0.5), null, "outside every part");
});

test("an edge trimmed by hand stays an edge when the pace changes, and the app's longer last tail leaves it alone", () => {
  const s = say(LINES, 0.4);                                   // 0.4 s pauses: separate parts on Tight, one part on Natural
  assert.equal(A.buildEdit(s.atoms, s.words, { fps: 25, total: s.total, pacing: "natural" }).segments.length, 1);
  const nat = A.buildEdit(s.atoms, s.words, { fps: 25, total: s.total, pacing: "natural", trim: { 1: [0, 0.3] } });
  assert.deepEqual(nat.segments.map((x) => x.atoms), [[0, 1], [2, 3]]);
  assert.equal(nat.trimmed, true);
  const last = build(s, { trim: { 3: [0, 0.3] } }), plainLast = build(s);
  const tightTail = Math.round((s.atoms[3].t1 + 0.11 - 0.3) * 25);
  assert.equal(last.segments.at(-1).f1, tightTail, "0.3 s off the ordinary edge, not off the longer last tail");
  assert.ok(last.segments.at(-1).f1 < plainLast.segments.at(-1).f1);
});

test("a trim is remembered as what it came to, not as how far the edge was dragged", () => {
  const s = say(LINES), e = build(s, { trim: { 1: [-9, 99] } });
  const [gotIn, gotOut] = e.trimApplied[1];
  assert.ok(gotIn < 0 && gotIn > -1.1, "it could only open up into the pause");
  assert.ok(gotOut > 0 && gotOut < (s.atoms[1].t1 - s.atoms[1].t0) + 0.2);
  assert.equal(JSON.stringify(build(s, { trim: { 1: [gotIn, gotOut] } }).segments), JSON.stringify(e.segments), "the remembered trim gives the same edit");
  assert.equal(build(s).trimApplied, undefined);
});

test("a phrase with an edge trimmed off still counts as speech, not as a pause", () => {
  const s = say(LINES), e = build(s, { trim: { 1: [0.5, 0.5] } }), play = A.keptInPlayOrder(s.atoms, {}, e);
  assert.deepEqual(play.map((x) => x.a.id), [0, 1, 2, 3]);
  let gap = 0; for (let i = 1; i < play.length; i++) gap = Math.max(gap, play[i].e0 - play[i - 1].e1);
  assert.ok(gap < 0.3, `longest pause ${gap}`);
});
