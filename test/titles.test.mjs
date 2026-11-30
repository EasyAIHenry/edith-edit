// Run with: npm test.  Text on screen (titles): invented content only.
import test from "node:test";
import assert from "node:assert/strict";
import { cleanDecisions } from "../server/project.mjs";
import "../app/captions-draw.js";
const F = globalThis.EdithCaptions;

test("titles in decisions.json are never trusted", () => {
  const d = cleanDecisions({ titles: [
    { id: "t1", text: "  How I\n edit ", at: 0.4, dur: 3, style: "big" },
    { id: "t1", text: "same id twice", at: 1 },
    { id: "../x", text: "bad id", at: 1 },
    { id: "t2", text: "", at: 1 },
    { id: "t3", text: "no moment" },
    { id: "t4", text: "odd style and length", at: 2, dur: 9999, style: "<b>" },
    { id: "t5", text: "x".repeat(300), at: -1 },
    "nonsense",
  ] });
  assert.deepEqual(d.titles, [{ id: "t1", text: "How I edit", at: 0.4, dur: 3, style: "big" }, { id: "t4", text: "odd style and length", at: 2, dur: 120, style: "big" }]);
  assert.ok(!("titles" in cleanDecisions({ titles: [] })) && !("titles" in cleanDecisions({})));
  assert.equal(cleanDecisions({ titles: Array.from({ length: 50 }, (_, i) => ({ id: "t" + i, text: "a", at: i })) }).titles.length, 30);
});

test("with no titles the export's drawing plan is exactly what it was", () => {
  const caps = [{ text: "one two", f0: 0, f1: 20, words: [{ w: "one", f: 0 }, { w: "two", f: 10 }] }], style = F.styleOf("lime-pop");
  assert.equal(JSON.stringify(F.plan(caps, 30, style, [])), JSON.stringify(F.plan(caps, 30, style)));
  assert.deepEqual(F.layerBand(style, 1920, []), F.band(style, 1920));
  assert.deepEqual(F.layerBand(style, 1920, [{ text: "x", style: "big", f0: 0, f1: 5 }]), { y: 0, h: 1920 });
});

test("a title adds its own drawings only while it shows", () => {
  const caps = [{ text: "one two", f0: 0, f1: 20, words: [{ w: "one", f: 0 }, { w: "two", f: 10 }] }], style = F.styleOf("clean");
  const plain = F.plan(caps, 30, style), withT = F.plan(caps, 30, style, [{ text: "Hello", style: "label", f0: 12, f1: 26 }]);
  assert.deepEqual(withT.keys.slice(0, 12), plain.keys.slice(0, 12));
  assert.ok(withT.keys[12].includes("|T0:0") && withT.keys[20].endsWith("|T0:3") && withT.keys[25] === "blank|T0:3");
  assert.equal(withT.keys[26], "blank");
  assert.equal(F.titleAt([{ f0: 5, f1: 9 }], 9), null);
  assert.deepEqual(F.titleAt([{ f0: 5, f1: 9 }], 5), { i: 0, age: 0 });
});
