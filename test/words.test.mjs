// Run with: npm test.  Changing the words of a caption: invented content only.
import test from "node:test";
import assert from "node:assert/strict";
import * as A from "../server/analysis.mjs";
import { cleanDecisions, tidyCaption } from "../server/project.mjs";

function say(phrases, gap = 1) {
  const atoms = [], words = []; let t = 1;
  phrases.forEach((p, i) => {
    const ws = p.split(" "), dur = ws.length / 3;
    atoms.push({ id: i, t0: +t.toFixed(3), t1: +(t + dur).toFixed(3), peak: -15 });
    ws.forEach((w, k) => words.push({ w, t0: t + (k / ws.length) * dur, t1: t + ((k + 1) / ws.length) * dur, p: 1, atom: i }));
    t += dur + gap;
  });
  A.attach(words, atoms); A.markCuts(atoms, words);
  return { atoms, words, total: t + 1 };
}
const LINES = ["I use clock code.", "It runs daily."];
const build = (s) => A.buildEdit(s.atoms, s.words, { fps: 25, total: s.total, pacing: "tight" });
const caps = (s, extra = {}) => A.buildCaptions(s.atoms, s.words, build(s), extra);
const lay = (heard, typed) => A.spreadWords(heard.split(" "), typed.split(" ").filter(Boolean)).map((x) => x.join(" "));

test("typed words land on the heard words they belong to", () => {
  assert.deepEqual(lay("I use clock code daily", "I use Claude Code daily"), ["I", "use", "Claude", "Code", "daily"]);
  assert.deepEqual(lay("I use clock code daily", "I use Claude Code every single day"), ["I", "use", "Claude", "Code", "every single day"]);
  assert.deepEqual(lay("I really like it", "I like it"), ["I", "", "like", "it"], "a word taken out leaves its place empty");
  assert.deepEqual(lay("like it", "I really like it"), ["I really like", "it"], "words added in front go in front");
  assert.deepEqual(lay("like it", "like it a lot"), ["like", "it a lot"], "words added at the end go at the end");
  assert.deepEqual(lay("one two three four", "alpha beta"), ["alpha", "", "beta", ""], "fewer words are spread over the time");
  assert.deepEqual(lay("one two", "a b c d"), ["a b", "c d"]);
  assert.deepEqual(lay("one", "a whole new line"), ["a whole new line"]);
  assert.deepEqual(lay("wait what", "Wait, what?"), ["Wait,", "what?"], "punctuation and capitals do not move a word");
  for (const [h, t] of [["a b c", "c b a"], ["x y z w", "q"], ["the the the", "the cat the"], ["one two three", "three one"]]) assert.equal(lay(h, t).join(" ").replace(/\s+/g, " ").trim(), t, "every typed word is there once, in the order typed");
});

test("with nothing typed the captions are exactly what they were", () => {
  const s = say(LINES), plain = JSON.stringify(caps(s));
  assert.equal(JSON.stringify(caps(s, { text: {} })), plain);
  assert.equal(JSON.stringify(caps(s, { text: null })), plain);
});

test("a typed word replaces the heard one in that caption only, and nothing else moves", () => {
  const s = say(LINES), plain = caps(s), wi = plain[0].wi[2];
  const now = caps(s, { text: { [wi]: "Claude" } });
  assert.equal(plain.map((c) => c.text).join(" | "), "I use clock code | It runs daily");
  assert.equal(now.map((c) => c.text).join(" | "), "I use Claude code | It runs daily");
  assert.deepEqual(now.map((c) => [c.f0, c.f1]), plain.map((c) => [c.f0, c.f1]), "every caption shows when it did");
  assert.deepEqual(now[0].words.map((w) => w.f), plain[0].words.map((w) => w.f));
  assert.deepEqual(now[0].slots.map((x) => x.base), ["I", "use", "clock", "code"], "what was heard is still known");
});

test("several typed words share the time of the heard word, and a caption keeps its place", () => {
  const s = say(LINES), plain = caps(s), wi = plain[1].wi[2];
  const now = caps(s, { text: { [wi]: "every single day" } });
  assert.equal(now[1].text, "It runs every single day");
  const f = now[1].words.map((w) => w.f);
  assert.equal(f.length, 5); assert.ok(f[2] < f[3] && f[3] < f[4], "each typed word lights up in turn");
  assert.ok(f[4] < now[1].f1); assert.equal(now[1].f0, plain[1].f0); assert.equal(f[2], plain[1].words[2].f);
  assert.equal(now[1].wi.length, 3, "it is still three heard words");
  assert.equal(now.length, plain.length);
});

test("a word typed away shows nothing; a caption with no words left is not shown", () => {
  const s = say(LINES), plain = caps(s);
  const one = caps(s, { text: { [plain[0].wi[1]]: "" } });
  assert.equal(one[0].text, "I clock code"); assert.equal(one[0].slots.length, 4, "the emptied word can still be typed into");
  const none = caps(s, { text: Object.fromEntries(plain[1].wi.map((w) => [w, ""])) });
  assert.equal(none.map((c) => c.text).join(" | "), "I use clock code");
});

test("typed words are shown as typed; spelling fixes still apply to the rest", () => {
  const s = say(LINES), plain = caps(s);
  const now = caps(s, { wordFixes: { clock: "Claude" }, text: { [plain[0].wi[3]]: "Code," } });
  assert.equal(now[0].text, "I use Claude Code,");
});

test("captionText in decisions.json is never trusted", () => {
  const d = cleanDecisions({ captionText: { 3: "  Claude\n Code ", x: "no", 4: 7, "-1": "no", 5: "", 6: "a\u0000b c" } });
  assert.deepEqual(d.captionText, { 3: "Claude Code", 5: "", 6: "a b c" });
  assert.ok(!("captionText" in cleanDecisions({ captionText: [] })) && !("captionText" in cleanDecisions({})));
  assert.equal(tidyCaption(" a \t b "), "a b");
  assert.equal(cleanDecisions({ captionText: { 1: "x".repeat(300) } }).captionText[1].length, 80);
});

test("typed words each get a moment on screen, in order, inside their caption", () => {
  // "I" is a very short word: five typed words on it used to land on one frame
  const atoms = [{ id: 0, t0: 1, t1: 2.2, peak: -15 }], words = [];
  [["So", 1, 1.3], ["I", 1.3, 1.38], ["use", 1.38, 1.8], ["it.", 1.8, 2.2]].forEach(([w, t0, t1]) => words.push({ w, t0, t1, p: 1, atom: 0 }));
  A.attach(words, atoms); A.markCuts(atoms, words);
  const edit = A.buildEdit(atoms, words, { fps: 25, total: 4, pacing: "tight" });
  const plain = A.buildCaptions(atoms, words, edit, {}), now = A.buildCaptions(atoms, words, edit, { text: { 1: "honestly these days I" } });
  const c = now[0], f = c.words.map((w) => w.f);
  assert.equal(c.text, "So honestly these days I use it");
  for (let k = 1; k < f.length; k++) assert.ok(f[k] - f[k - 1] >= 2, `word ${k} has its own frames (${f.join(",")})`);
  assert.ok(f.at(-1) < c.f1 && f[0] === c.f0);
  assert.deepEqual([c.f0, c.f1], [plain[0].f0, plain[0].f1]);
});

test("typing away the first or last word of a caption does not move the captions next to it", () => {
  const s = say(LINES), plain = caps(s);
  for (const wi of [plain[1].wi[0], plain[1].wi.at(-1), plain[0].wi[0], plain[0].wi.at(-1)]) {
    const now = caps(s, { text: { [wi]: "" } });
    assert.deepEqual(now.map((c) => [c.f0, c.f1]), plain.map((c) => [c.f0, c.f1]));
  }
});

test("words in any script stay on the word they were heard on", () => {
  assert.deepEqual(lay("日本 語 です", "日本 です"), ["日本", "", "です"]);
  assert.deepEqual(lay("café olé now", "café now"), ["café", "", "now"]);
});

test("a font list is always one a canvas can read", async () => {
  const { fontList } = await import("../server/project.mjs");
  assert.equal(fontList("Baloo 2"), '"Baloo 2"');
  assert.equal(fontList("Futura,,Arial"), '"Futura", "Arial"');
  assert.equal(fontList('"Futura", "Helvetica Neue", "Arial", sans-serif'), '"Futura", "Helvetica Neue", "Arial", sans-serif');
  assert.equal(fontList('system-ui, "Helvetica Neue", "Arial", sans-serif'), 'system-ui, "Helvetica Neue", "Arial", sans-serif');
  assert.equal(fontList(" , '' ,"), "");
  assert.equal(cleanDecisions({ captionStyleCustom: { font: "Baloo 2, Sans-Serif" } }).captionStyleCustom.font, '"Baloo 2", sans-serif');
  assert.equal(cleanDecisions({ captionStyleCustom: { font: ",," } }).captionStyleCustom, null);
});

test("choosing a font: a library font brings its weight, and takes it away again when it goes", async () => {
  await import("../app/captions-draw.js"); const F = globalThis.EdithCaptions;
  const impact = F.withFont(null, "Impact");
  assert.deepEqual(impact, { font: '"Impact", "Helvetica Neue", "Arial", sans-serif', weight: 400 });
  assert.deepEqual(F.withFont(impact, "avenir next"), { font: '"Avenir Next", "Helvetica Neue", "Arial", sans-serif', weight: 800 }, "found whatever the capitals");
  assert.deepEqual(F.withFont(impact, "Bebas Neue"), { font: '"Bebas Neue", "Helvetica Neue", "Arial", sans-serif' }, "a font from outside the library uses the style's weight");
  assert.equal(F.withFont(impact, ""), null);
  assert.deepEqual(F.withFont({ weight: 600, size: 90 }, ""), { weight: 600, size: 90 }, "a weight set on its own is left alone");
  assert.deepEqual(F.withFont({ font: F.fontStack("Impact"), weight: 400, active: "#ff0000" }, ""), { active: "#ff0000" });
  assert.deepEqual(F.withFont(null, "San Francisco"), { font: 'system-ui, "Helvetica Neue", "Arial", sans-serif', weight: 800 }, "found by the name the menu shows");
  assert.equal(F.fontOfName(F.fontName(F.withFont(null, "San Francisco").font)).key, "sf");
});
