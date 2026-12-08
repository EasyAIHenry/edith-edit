// Run with: npm test.  The chat box's built-in helper and the sparkle: invented content only.
import test from "node:test";
import assert from "node:assert/strict";
import { plan, HYPE, EXAMPLES } from "../server/assistant.mjs";
import { cleanDecisions } from "../server/project.mjs";
import { synthSparkle, sfxStem } from "../server/sound.mjs";
import "../app/captions-draw.js";
const F = globalThis.EdithCaptions;

const WORDS = "this new tool is awesome and I love it the best part is Claude Code it is a game changer so perfect stop no".split(" ").map((w) => ({ w }));
const OPT = { pacing: "natural", captions: true, captionStyle: "lime-pop", voiceClean: true, sfx: "off", punchIn: true, retakes: "careful" };
const base = (extra = {}) => ({ words: WORDS, kept: WORDS.map((_, i) => i), sparkle: [], options: { ...OPT }, custom: null, lastLook: null, hasMusic: false, busy: false, edited: true, stage: null, exported: false, lastDid: false, ...extra });
const withMusic = (extra = {}) => base({ hasMusic: true, options: { ...OPT, music: "a.mp3", musicLevel: 0 }, ...extra });
const at = (word) => WORDS.findIndex((x) => x.w === word);
const BIG = [at("awesome"), at("love"), at("best"), at("perfect")];
const nothing = (r, why) => { assert.equal(r.patch, undefined, why); assert.equal(r.action, undefined, why); };

test("a sparkle on the big words, said several ways", () => {
  for (const say of ["Sparkle on my best words", "Add a sparkle when I say something awesome", "every time I say something really awesome add a sparkle effect", "sparkles please"]) {
    assert.deepEqual(plan(say, base()).patch, { sparkle: { add: BIG } }, say);
  }
  // asked for with no sound (8 Dec: the sparkle sound can be picked, or switched off)
  for (const say of ["Add sparkles but no chime", "sparkles without the sound please"]) assert.deepEqual(plan(say, base()).patch, { sparkle: { add: BIG }, options: { sparkleSound: "none" } }, say);
  assert.match(plan("add sparkles", base()).reply, /hear the chime/);
  assert.ok(HYPE.has("awesome"));
});

test("a sparkle on a word the user names: what follows is a word to find, never a command", () => {
  const one = (say, word) => assert.deepEqual(plan(say, base()).patch, { sparkle: { add: [at(word)] } }, say);
  one("sparkle on Claude", "Claude"); one("add a sparkle on the word claude", "Claude"); one("Sparkle when I say game changer.", "game");
  one("Can you add a sparkle on Claude?", "Claude"); one("sparkle on Claude ✨", "Claude"); one("Put a sparkle on Claude please", "Claude");
  one("Can you help me add a sparkle on Claude", "Claude"); one("Sparkle on perfect", "perfect");
  one("Add a sparkle when I say no", "no"); one("Add a sparkle on stop", "stop");
  nothing(plan("sparkle on banana", base()), "a word that was not said");
  assert.match(plan("sparkle on banana", base()).reply, /did not hear "banana"/);
  nothing(plan("Add a sparkle at the end", base()), "not a word, and not the big words either");
  nothing(plan("5 stars", base()), "stars alone is not a request");
  const cut = base({ kept: WORDS.map((_, i) => i).filter((i) => i !== at("awesome")) });
  assert.deepEqual(plan("add sparkles", cut).patch, { sparkle: { add: BIG.filter((i) => i !== at("awesome")) } }, "a word that was cut gets none");
  nothing(plan("add sparkles", base({ sparkle: BIG })), "nothing to add twice");
  const names = plan("add sparkles", base({ kept: WORDS.map((_, i) => i).filter((i) => !BIG.includes(i)) }));
  assert.deepEqual(names.suggest, ["Sparkle on Claude", "Sparkle on Code"], "with no big word it offers the names it heard");
});

test("sparkles come off again, all or one, and never more than a video holds", () => {
  const s = base({ sparkle: [at("awesome"), at("Claude"), at("game")] });
  assert.deepEqual(plan("remove the sparkles", s).patch, { sparkle: null });
  assert.deepEqual(plan("no sparkle on Claude", s).patch, { sparkle: { remove: [at("Claude")] } });
  assert.deepEqual(plan("remove the sparkle on game changer", s).patch, { sparkle: { remove: [at("game")] } });
  assert.deepEqual(plan("take the sparkle off game", s).patch, { sparkle: { remove: [at("game")] } });
  nothing(plan("remove the sparkles", base()));
  const many = Array.from({ length: 70 }, () => ({ w: "awesome" })), r = plan("add sparkles", base({ words: many, kept: many.map((_, i) => i) }));
  assert.equal(r.patch.sparkle.add.length, 60); assert.match(r.reply, /10 more were left out/);
});

test("too big means smaller, too quiet means louder", () => {
  const size = (say) => plan(say, base()).patch.captionStyleCustom.size, normal = F.styleOf("lime-pop").size;
  assert.ok(size("bigger captions") > normal); assert.ok(size("The captions are too big") < normal); assert.ok(size("captions are too small") > normal);
  assert.ok(size("No, make the captions bigger") > normal); assert.ok(size("hey bigger captions") > normal); assert.ok(size("Don't export yet, make the captions bigger") > normal);
  assert.ok(size("Bigger captions before I export") > normal);
  const level = (say) => plan(say, withMusic()).patch.options.musicLevel;
  assert.equal(level("the music is too loud"), -3); assert.equal(level("The music is too quiet"), 3); assert.equal(level("Turn the music up, it's too soft"), 3);
  assert.equal(level("No, make the music louder"), 3); assert.equal(level("Don't remove the music, just lower it"), -3); assert.equal(level("quick question, can the music be quieter"), -3);
  assert.equal(level("Make the music quieter so my voice is clear"), -3);
  const pace = (say, o = {}) => plan(say, base({ options: { ...OPT, ...o } })).patch.options.pacing;
  assert.equal(pace("Tighter cuts"), "tight"); assert.equal(pace("Cut the pauses tighter"), "tight");
  for (const say of ["It feels too tight", "the cuts are too quick", "Don't cut the pauses so much", "it feels too choppy"]) assert.equal(pace(say, { pacing: "tight" }), "natural", say);
  assert.equal(pace("Go back to the natural pace", { pacing: "tight" }), "natural");
});

test("a 'no' or a 'remove' somewhere in a sentence does not switch things off", () => {
  nothing(plan("Remove the box from the captions", base()), "that is not 'no captions'");
  assert.deepEqual(plan("no captions", base()).patch, { options: { captions: false } });
  assert.deepEqual(plan("turn the captions off", base()).patch, { options: { captions: false } });
  assert.deepEqual(plan("no music", withMusic()).patch, { options: { music: "" } });
  assert.deepEqual(plan("I'm done with the music, turn it off", withMusic()).patch, { options: { music: "" } });
  assert.deepEqual(plan("Turn off the sound effects, they are not good", base({ options: { ...OPT, sfx: "soft" } })).patch, { options: { sfx: "off" } });
  nothing(plan("Don't undo", base())); nothing(plan("don't remove the captions", base()));
});

test("ordinary sentences never start an export or an undo", () => {
  for (const say of ["Make the video sound better", "Add a sparkle when I say render", "how do I download the captions file?", "make the video pop", "I'm done with the music", "great job on the export"]) assert.notEqual(plan(say, base()).action, "export", say);
  for (const say of ["export", "Export it", "ok export it", "great, now export it", "render the video", "save it now"]) assert.equal(plan(say, base()).action, "export", say);
  nothing(plan("export it", base({ exported: true })), "already exported: it says so");
  for (const say of ["I don't like it when the captions are small", "I don't like that font, use Futura", "Don't undo", "Go back to the natural pace"]) assert.notEqual(plan(say, base()).action, "undo", say);
  for (const say of ["undo", "Undo that", "go back", "put it back"]) assert.equal(plan(say, base()).action, "undo", say);
  assert.equal(plan("I don't like it", base({ lastDid: true })).action, "undo");
  nothing(plan("I don't like it", base()), "nothing of its own to take back: it asks instead");
  assert.deepEqual(plan("I don't like that font, use Futura", base()).patch.captionStyleCustom, F.withFont(null, "Futura"));
});

test("words that only happen to be there change nothing", () => {
  for (const say of ["Move the captions up a little", "Change one word in the captions", "make the captions more impactful", "Change the caption colour to red", "Make it pop", "the sound has a problem", "make it go viral", "what's the weather", "5 stars", ""])
    nothing(plan(say, base()), say);
  nothing(plan("Add text saying Subscribe at the end", base({ options: { ...OPT, captions: false } })), "text on screen is not captions");
  assert.match(plan("Add text saying Subscribe at the end", base()).reply, /Add text/);
  nothing(plan("make the music match my last video", withMusic({ lastLook: { name: "x", captionStyle: "boxed", captions: true, custom: null } })), "that is about the music, not the captions");
  nothing(plan("x".repeat(5000), base()));
  assert.ok(plan("make it go viral", base()).suggest.length >= 3);
});

test("friendly words are only that when they are the whole message", () => {
  nothing(plan("hello", base())); nothing(plan("thanks", base())); nothing(plan("help", base()));
  assert.match(plan("help", base()).reply, /I can add sparkles/);
  assert.match(plan("help me sound better", base()).reply, /already being cleaned up/);
  assert.match(plan("make it sound great", base()).reply, /already being cleaned up/);
  assert.deepEqual(plan("can you clean up my voice", base({ options: { ...OPT, voiceClean: false } })).patch, { options: { voiceClean: true } });
});

test("captions: like my last video, a look, a font", () => {
  assert.match(plan("Same captions as my last video", base()).reply, /no earlier finished video/);
  const last = { name: "Monday reel", captionStyle: "boxed", captions: true, custom: { size: 90 } };
  assert.deepEqual(plan("make sure my captions match my old videos", base({ lastLook: last })).patch, { options: { captions: true, captionStyle: "boxed" }, captionStyleCustom: { size: 90 } });
  assert.match(plan("same captions as last time", base({ lastLook: last, options: { ...OPT, captionStyle: "boxed" }, custom: { size: 90 } })).reply, /already match/);
  assert.deepEqual(plan("use the one word captions", base()).patch, { options: { captions: true, captionStyle: "one-word" } });
  assert.deepEqual(plan("captions in futura please", base()).patch.captionStyleCustom, F.withFont(null, "Futura"));
  assert.deepEqual(plan("change the font to impact", base()).patch.captionStyleCustom, F.withFont(null, "Impact"));
});

test("every ready-made request is understood, and it says the truth about what it cannot do yet", () => {
  assert.deepEqual(plan(EXAMPLES[0], base()).patch, { sparkle: { add: BIG } });
  assert.deepEqual(plan(EXAMPLES[1], base({ options: { ...OPT, voiceClean: false } })).patch, { options: { voiceClean: true } });
  assert.match(plan(EXAMPLES[2], base()).reply, /no earlier finished video/);
  assert.deepEqual(plan(EXAMPLES[3], base()).patch, { options: { pacing: "tight" } });
  assert.ok(plan(EXAMPLES[4], base()).patch.captionStyleCustom.size > 0);
  assert.match(plan("add sound effects", base({ options: { ...OPT, punchIn: false } })).reply, /punch-in is off/);
  for (const s of [base({ busy: true }), base({ edited: false }), base({ edited: false, stage: "waiting" }), base({ edited: false, stage: "working" })]) nothing(plan("add sparkles", s));
  assert.match(plan("add sparkles", base({ edited: false, stage: "waiting" })).reply, /waiting its turn/);
  assert.match(plan("add sparkles", base({ edited: false, stage: "working" })).reply, /still making the first cut/);
});

test("sparkles in decisions.json are never trusted; with none the drawing plan is what it was", () => {
  assert.deepEqual(cleanDecisions({ sparkle: [5, 5, 2, -1, "3", 2.5, 9] }).sparkle, [2, 5, 9]);
  assert.ok(!("sparkle" in cleanDecisions({ sparkle: [] })) && !("sparkle" in cleanDecisions({})));
  assert.equal(cleanDecisions({ sparkle: Array.from({ length: 500 }, (_, i) => i) }).sparkle.length, 60);
  const caps = [{ text: "one two", f0: 0, f1: 20, words: [{ w: "one", f: 0 }, { w: "two", f: 10 }] }], style = F.styleOf("lime-pop");
  assert.equal(JSON.stringify(F.plan(caps, 40, style, [], [])), JSON.stringify(F.plan(caps, 40, style)));
  const withS = F.plan(caps, 40, style, [], [{ f0: 10, f1: 26 }]);
  assert.deepEqual(withS.keys.slice(0, 10), F.plan(caps, 40, style).keys.slice(0, 10));
  assert.ok(withS.keys[10].endsWith("|P0:0") && withS.keys[12].endsWith("|P0:1") && withS.keys[22] === "|P0:6" && withS.keys[26] === "blank");
});

test("the chime: a short quiet sound, placed where the sparkle is; sounds on top of each other stay under the rule", () => {
  const s = synthSparkle(); assert.equal(s.l.length, s.r.length); assert.ok(s.l.length / 48000 < 1.2);
  assert.ok(Math.abs(s.l[0]) < 0.01 && Math.abs(s.l.at(-1)) < 0.01, "it starts and ends on silence");
  const stem = sfxStem({ cues: [{ t: 1.5, kind: "sparkle" }, { t: 3, kind: "whoosh" }], seconds: 5 });
  assert.deepEqual(stem.placed.map((x) => [x.t, x.kind]), [[1.5, "sparkle"], [3, "whoosh"]]);
  assert.ok(stem.placed.every((x) => x.peak <= -11), "never louder than the rule for effects");
  // two loud files of the user's own landing on the same moment
  const spike = () => { const x = new Float32Array(4800); for (let i = 0; i < 4800; i += 400) x[i] = i % 800 ? -1 : 1; return x; };      // quiet on average, sharp at the top
  const loud = { l: spike(), r: spike() };
  const pile = sfxStem({ cues: [{ t: 1, kind: "sparkle" }, { t: 1, kind: "whoosh" }, { t: 1, kind: "pop" }], seconds: 3, sounds: { sparkle: loud, whoosh: loud, pop: loud } });
  let peak = 0; for (let i = 0; i < pile.l.length; i++) peak = Math.max(peak, Math.abs(pile.l[i]), Math.abs(pile.r[i]));
  assert.ok(20 * Math.log10(peak) <= -11 + 0.01, `the summed stem peaks at ${(20 * Math.log10(peak)).toFixed(1)} dB`);
  assert.ok(pile.peak <= -11 + 0.01);
});

test("'something cool' means the good bits, even when the word 'something' was said", () => {
  const W2 = "the best part is it is something special".split(" ").map((w) => ({ w }));
  const st = base({ words: W2, kept: W2.map((_, i) => i) });
  for (const say of ["Add a sparkle every time I say something that is cool", "add a sparkle every time I say something cool", "sparkle on anything exciting"])
    assert.deepEqual(plan(say, st).patch, { sparkle: { add: [1] } }, say);
  assert.deepEqual(plan("sparkle on special", st).patch, { sparkle: { add: [7] } }, "a real word still works");
});
