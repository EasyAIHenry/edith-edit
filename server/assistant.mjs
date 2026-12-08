// The built-in helper behind the chat box. No AI: a short list of requests it understands, matched on plain words.
// plan() only decides; it changes nothing itself. It returns { reply, patch?, action?, suggest? } and the caller applies
// the patch (the same kind the window sends) or the action ("undo", "export"). So it can be tested without a project.
//
// The rule it is built on: a wrong change is worse than no change. It acts only when the request is clear:
//   - the message is read clause by clause ("No, make the captions bigger" is two clauses; the second is the request);
//   - a clause that says "don't ..." changes nothing;
//   - a thing is only switched off when the off-word sits right next to it ("no captions", "music off"), never because
//     a "no" or "stop" turns up somewhere else in the sentence;
//   - "too big" means smaller, "too quiet" means louder;
//   - the words after "sparkle on" or "when I say" are the words to find in the video, never a command.
import "../app/captions-draw.js";                       // the caption looks and the font library
const Captions = globalThis.EdithCaptions;

const norm = (w) => String(w).toLowerCase().replace(/[^\p{L}\p{N}']/gu, "");
/** Words that usually mark the moment someone is excited about. */
export const HYPE = new Set(["awesome", "amazing", "incredible", "insane", "crazy", "wow", "unbelievable", "unreal", "huge", "massive", "wild", "perfect", "brilliant",
  "fantastic", "epic", "mindblowing", "gamechanger", "love", "best", "favourite", "favorite", "magic", "magical", "beautiful", "genius", "powerful", "ridiculous", "stunning", "boom", "finally"]);
export const EXAMPLES = ["Sparkle on my best words", "Clean up my voice", "Same captions as my last video", "Tighter cuts", "Bigger captions"];
export const MAX_SPARKLES = 60;
const list = (xs, max = 4) => { const u = [...new Set(xs)]; return u.length <= max ? u.join(", ") : `${u.slice(0, max).join(", ")} and ${u.length - max} more`; };
const plural = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;

// ---- reading a message
const tidy = (s) => String(s || "").replace(/[\p{Extended_Pictographic}️‍]/gu, " ").replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim().slice(0, 300);
/** Polite and filler words at the two ends of a clause say nothing about what is wanted. */
const FRONT = /^(?:please|pls|hey|hi|hello|ok|okay|so|now|and|also|just|then|well|yes|yeah|great|nice|cool|perfect|thanks|thank you|can you|could you|would you|will you|i want you to|i want to|i'd like you to|i would like you to|i'd like to|let's|lets|go ahead and)\b[\s,]*/;
const BACK = /[\s,]*\b(?:please|pls|thanks|thank you|for me|if you can|now)$/;
const bare = (c) => { let x = String(c).trim(), was; do { was = x; x = x.replace(FRONT, "").replace(BACK, "").trim(); } while (x !== was); return x; };
const clausesOf = (t) => t.split(/\s*(?:[,.;!?]+|\bbut\b|\bthen\b|\binstead\b)\s*/).map((x) => x.trim()).filter(Boolean);
const NEGATED = /\b(don'?t|do not|never|not yet|no need to)\b/;
// the things it can change, by the words that name them (whole words only)
const SUBJECT = {
  sparkle: /\bsparkl\w*|\btwinkl\w*/,
  captions: /\bcaptions?\b|\bsubtitles?\b|\bfont\b/,
  music: /\bmusic\b|\bsoundtrack\b/,
  sfx: /\bsound effects?\b|\bsfx\b|\bwhoosh\w*/,
  voice: /\b(voice|audio|mic|microphone)\b|\bmake me sound\b|\bsounds? (better|clean\w*|clear\w*|good|great|nicer?|crisp\w*)\b|\b(background )?(noise|hiss|hum)\b/,
  zoom: /\bzoom\w*|\bpunch.?in\b/,
  retakes: /\b(retakes?|repeats?|mistakes?|fluffs?|bad takes?)\b/,
  pace: /\b(pauses?|pace|pacing|cuts?|dead air|silences?|gaps?|tight\w*|choppy|rushed|snapp\w+)\b/,
};
/** Which thing a clause is about: the one named first. "sound effects" is never the voice. */
function subjectOf(c) {
  const voiceText = c.replace(/\bsound effects?\b/g, (m) => " ".repeat(m.length));
  let best = null, at = Infinity;
  for (const [k, re] of Object.entries(SUBJECT)) { const m = (k === "voice" ? voiceText : c).match(re); if (m && m.index < at) { best = k; at = m.index; } }
  return best;
}
/** Is the thing switched off in this clause? Only when the off-word is right next to it. */
const OFF = "(?:no|remove|delete|hide|without|drop|lose|kill|turn off|switch off|get rid of|take off|take out|take away|stop)";
const isOff = (c, thing) => new RegExp(`\\b${OFF}\\s+(?:the |my |all |all the |any |those |these )?(?:${thing})`).test(c) || new RegExp(`(?:${thing})\\s+(?:off|away|out)\\b`).test(c) || new RegExp(`\\bno more (?:${thing})`).test(c);
const isOn = (c) => /\b(add|show|turn on|switch on|put|bring back|want|give me|use|enable|keep)\b/.test(c) || /\bon$/.test(c);
/** "too big" asks for smaller. Returns "up", "down" or null for the pair of word lists given. */
function direction(c, upWords, downWords) {
  const too = c.match(/\btoo\s+(\w+)/) || c.match(/\bso\s+(\w+)$/), has = (ws) => new RegExp(`\\b(?:${ws})\\b`).test(c);
  if (too) { if (new RegExp(`^(?:${upWords})$`).test(too[1])) return "down"; if (new RegExp(`^(?:${downWords})$`).test(too[1])) return "up"; }
  if (/\bcan'?t (hear|see|read)\b/.test(c)) return "up";
  const up = has(upWords), down = has(downWords);
  return up && !down ? "up" : down && !up ? "down" : null;
}

/**
 * state: { words: [{ w }], kept: [word numbers that are in the edit], sparkle: [word numbers], options, custom (caption look
 * overrides or null), lastLook: { name, captionStyle, custom, captions } | null, hasMusic, busy, edited, stage ("waiting",
 * "working" or null), exported (the finished video is up to date), lastDid (the previous request here changed something) }
 */
export function plan(text, state) {
  const said = tidy(text), t = said.toLowerCase(), whole = bare(t.replace(/[.!?,;]+$/g, "").trim());
  const o = state.options || {};
  if (!said) return { reply: "Tell me what to change. For example: " + EXAMPLES.slice(0, 3).map((x) => `"${x}"`).join(", ") + "." };
  // things said to be friendly are only that when they are the whole message
  if (/^(hi|hello|hey|yo|good (morning|evening|afternoon))( there| edith)?$/.test(t.replace(/[.!?,]+$/g, ""))) return { reply: "Hey. Tell me what you want different and I will change it. Try one of these.", suggest: EXAMPLES };
  if (/^(help|help me|what can you do|what do you do|how does this work|what are my options|options)$/.test(whole) || /^(help|\?)$/.test(t)) return { reply: "I can add sparkles, clean up your voice, tighten or relax the pauses, change the captions (look, size, font, on or off), match the captions of your last video, turn the music up or down, undo, and export. Just say it in your own words.", suggest: EXAMPLES };
  if (/^(thanks|thank you|cheers|nice one|perfect|love it|great|nice|cool|awesome|looks good|that's it|that is it)( so much| a lot)?$/.test(t.replace(/[.!?,]+$/g, ""))) return { reply: "Glad you like it. Anything else?" };
  if (!state.edited) return { reply: state.stage === "waiting" ? "This video is waiting its turn. I will have a first cut for you when the one before it is done; ask me then." : state.stage === "working" ? "I am still making the first cut of this one. Ask me again when it is done." : "There is nothing to change yet. Drop a clip in first, then tell me what you want different." };

  // undo and export are only that when they are the whole request
  if (/^(undo|undo (that|it|this|the last (change|one|thing))|go back|put (it|that) back|revert( (that|it))?|change it back)$/.test(whole)) return { reply: "Done. The last change is undone.", action: "undo" };
  if (/^i (don'?t|do not) like (that|it|this)$/.test(whole)) return state.lastDid ? { reply: "Done. I put it back the way it was.", action: "undo" } : { reply: "What should I change? Tell me the part you do not like: the captions, the pace, the sound." };
  if (state.busy) return { reply: "I am still working on this video. Ask me again in a moment." };
  if (/^(export|render|save)( (it|this|that|the video|my video|the file))?( (now|again))?$/.test(whole)) return state.exported ? { reply: "It is already exported, and nothing has changed since. \"Play it\" and \"Show in Finder\" are in the panel below." } : { reply: "On it. I check the finished video before I call it ready.", action: "export" };

  // the request itself: the first clause that asks for something clear
  const NOUN = { sparkle: "sparkles", captions: "captions", music: "music", sfx: "sound effects", voice: "voice", zoom: "zoom", pace: "pace", retakes: "retakes" };
  let about = null, refused = false, helpOnly = null;
  for (const raw of clausesOf(t)) {
    let c = bare(raw); if (!c || c === "no" || c === "nope") continue;
    const named = subjectOf(c);
    // "turn it off", "just lower it", "use Futura": about the thing named in the clause before
    const carries = !named && about && /^(make|turn|switch|set|keep|use|try|lower|raise|remove|delete|louder|quieter|bigger|smaller|more|less)\b|\b(it|them|that|those)\b/.test(c);
    if (carries) c = /\b(it|them|that|those)\b/.test(c) ? c.replace(/\b(it|them|that|those)\b/, NOUN[about]) : `${c} ${NOUN[about]}`;
    const subject = named || (carries ? about : null);
    if (named) about = named;
    if (NEGATED.test(c)) {
      // "don't cut the pauses so much" is a request in its own right; any other "don't ..." changes nothing
      if (subject === "pace" && /\b(cut|trim|remove|tight\w*)\b.*\b(so|as|too) much\b/.test(c)) return CLAUSE.pace("too tight", state, o);
      refused = true; continue;
    }
    const r = subject ? CLAUSE[subject](c, state, o) : other(c);
    if (r && r.weak) { helpOnly = helpOnly || { reply: r.reply }; continue; }       // it named the thing but asked nothing clear: keep looking
    if (r) return quietStars(r, t);
  }
  if (helpOnly) return helpOnly;
  if (refused) return { reply: "OK. I left it as it is." };
  return { reply: "I did not get that one yet. Here is what I can do. For anything else, connect your own Claude or ChatGPT under YOUR OWN AI on the right and ask it there.", suggest: EXAMPLES };
}

/** "Add sparkles, but no chime" (two clauses): the sparkles go on, and they make no sound. */
function quietStars(r, t) {
  if (!r.patch || !r.patch.sparkle || !r.patch.sparkle.add || r.patch.options) return r;
  if (!/\b(no|without|with no)( the| any| a)? (sounds?|chimes?|noise)\b|\b(silent|muted)\b/.test(t)) return r;
  return { ...r, reply: r.reply.replace(/ Play it to see the stars and hear the chime\./, " Play it to see the stars.") + " They make no sound.", patch: { ...r.patch, options: { sparkleSound: "none" } } };
}
/** A clause that names none of the things: a few pointers to where the tool is. Never a change. */
function other(c) {
  if (/\b(add|put|write)\b.*\b(text|title|words on screen)\b/.test(c)) return { reply: "For text on the picture, use \"Add text\" above the timeline: it starts at the red line and you type it there." };
  if (/\bb.?roll\b/.test(c)) return { reply: "For b-roll, use \"Add b-roll\" above the timeline: the clip is laid over your voice from the red line." };
  if (/\b(faster|slower|speed)\b/.test(c)) return { reply: "To make one part play faster or slower, click it on the timeline and pick a speed next to Delete. To tighten the whole video, say \"tighter cuts\"." };
  return null;
}

/** The sounds a sparkle can make (ids from the sound effects library), and the words that name them. */
const SPARK_SOUNDS = [["twinkle", /\btwinkl\w*/, "Twinkle"], ["magic", /\b(magic\w*|shimmer\w*)\b/, "Magic shimmer"], ["ding", /\b(ding|bell)\b/, "Ding"],
  ["notify", /\b(ping|message|notification)\b/, "Message ping"], ["sparkle", /\b(usual|normal|default|original|first|old)\b|\bback\b/, "the usual chime"]];
const CLAUSE = {
  // ---- sparkles
  sparkle(c, state, o = {}) {
    // the sound the sparkles make: "twinkle sound for the sparkles", "make the sparkles silent". Not "sparkle on ..." or
    // "every time I say ...": what follows those is a word in the video.
    if (/\b(sounds?|chimes?|noise|silent|quiet|mute\w*|ding|ping|bell|shimmer)\b/.test(c) && !/\bsparkl\w* on\b|\bsay\b|\bsays\b|\bsaid\b/.test(c)) {
      const now = o.sparkleSound || "sparkle";
      if (/\b(no|without|silent|mute\w*|off|quiet)\b/.test(c)) {
        // "add sparkles but no chime": the sparkles go on, and they make no sound
        const rest = c.replace(/\b(but |and )?(with no|no|without|with)( the| any| a)? (sounds?|chimes?|noise)\b|\b(but |and )?(make them |keep them )?(silent|quiet|muted)\b/g, " ").replace(/\s+/g, " ").trim();
        if (rest !== c && /\bsparkl/.test(rest) && !/\b(sounds?|chimes?|noise|silent|quiet|mute\w*)\b/.test(rest)) {
          const r = CLAUSE.sparkle(rest, state, o);
          if (r && r.patch && r.patch.sparkle && r.patch.sparkle.add) return { ...r, reply: r.reply.replace(/ Play it to see the stars and hear the chime\./, " Play it to see the stars.") + " They make no sound.", patch: { ...r.patch, options: { sparkleSound: "none" } } };
        }
        return now === "none" ? { reply: "The sparkles are already silent." } : { reply: "Done. The sparkles are silent now. The stars stay.", patch: { options: { sparkleSound: "none" } } };
      }
      const hit = SPARK_SOUNDS.find(([, re]) => re.test(c));
      if (hit) {
        const [id, , name] = hit;
        if (now === id) return { reply: `The sparkles already play ${name}.` };
        return { reply: `Done. Every sparkle plays ${name} now. Press play to hear it.`, patch: { options: { sparkleSound: id === "sparkle" ? "" : id } } };
      }
      return { reply: "Which sound? The sparkles can play Twinkle, Magic shimmer, Ding, Message ping or the usual chime, or one of your own (Sound effects, above the timeline).", suggest: ["Twinkle sound on the sparkles", "Ding sound on the sparkles"] };
    }
    const cur = new Set(state.sparkle || []), kept = state.kept || [], word = (wi) => String(state.words[wi].w).replace(/[,.;:!?]+$/, "");
    /** The word numbers where a phrase is said (its first word), among the words still in the video. */
    const find = (phrase) => { const want = phrase.split(/\s+/).map(norm).filter(Boolean); return want.length ? kept.filter((wi, k) => want.every((w, j) => kept[k + j] != null && norm(state.words[kept[k + j]].w) === w)) : []; };
    const clean = (s) => String(s || "").replace(/[\s,]*\b(please|pls|thanks|thank you)$/, "").replace(/^["']+|["']+$/g, "").trim().replace(/^(the )?(words?|phrase)\s+/, "").replace(/^["']+|["']+$/g, "").trim();
    const removing = isOff(c, "sparkl\\w*|twinkl\\w*") || /\b(take|get)\b.*\bsparkl\w*\s+off\b/.test(c);
    if (removing) {
      const m = c.match(/\b(?:off|on|from|at)\s+(?!$)(.+)$/), target = m ? clean(m[1]) : "";
      if (target && !/^(it|them|everything|all|there|the video|this video)$/.test(target)) {
        const want = new Set(target.split(/\s+/).map(norm)), gone = [...cur].filter((wi) => want.has(norm(state.words[wi].w)));
        return gone.length ? { reply: `Done. No more sparkle on "${word(gone[0])}".`, patch: { sparkle: { remove: gone } } } : { reply: `There is no sparkle on "${target}".` };
      }
      return cur.size ? { reply: `Done. ${plural(cur.size, "sparkle")} removed.`, patch: { sparkle: null } } : { reply: "There are no sparkles on this video." };
    }
    const room = MAX_SPARKLES - cur.size;
    const done = (hits, what) => {
      const add = hits.filter((wi) => !cur.has(wi));
      if (!add.length) return { reply: what === "named" ? `"${word(hits[0])}" already has its sparkle.` : `Your big words already sparkle: ${list(hits.map(word))}.` };
      if (room <= 0) return { reply: `This video already has ${MAX_SPARKLES} sparkles, which is the most it holds. Say "remove the sparkles" to start again.` };
      const put = add.slice(0, room), cut = add.length - put.length;
      const names = [...new Set(put.map(word))];
      const where = what === "named" ? `on "${word(hits[0])}"${hits.length > 1 ? ` (${hits.length} times)` : ""}`
        : names.length === 1 ? `on "${names[0]}"${put.length > 1 ? ` (${put.length} times)` : ""}`
        : names.length < put.length ? `in ${put.length} places: ${list(names)}` : `on ${plural(put.length, "word")}: ${list(names)}`;
      return { reply: `Done. A sparkle ${where}.${cut ? ` That fills the ${MAX_SPARKLES} a video holds, so ${cut} more were left out.` : ""} Play it to see the stars and hear the chime.`, patch: { sparkle: { add: put } } };
    };
    const hype = () => {
      const hits = kept.filter((wi) => HYPE.has(norm(state.words[wi].w)));
      if (hits.length) return done(hits, "hype");
      // no big word in this one: offer the names in it (a capital letter in the middle of a sentence), most said first
      const count = new Map(); kept.forEach((wi, k) => { const w = word(wi), prev = k ? String(state.words[kept[k - 1]].w) : "."; if (/^\p{Lu}[\p{L}\p{N}']{2,}$/u.test(w) && !/[.!?]$/.test(prev)) count.set(w, (count.get(w) || 0) + 1); });
      const names = [...count.entries()].sort((x, y) => y[1] - x[1]).slice(0, 3).map(([w]) => w);
      return { reply: `I looked for the big words (awesome, amazing, insane, love, best and so on) and did not hear one in this video. Tell me the word and I will put it there${names.length ? `, for example ${list(names.map((n) => `"${n}"`))}` : ""}.`, suggest: names.map((n) => `Sparkle on ${n}`) };
    };
    // "sparkle on Claude", "a sparkle when I say game changer": what follows is a word to find, never a command
    const m = c.match(/(?:when(?:ever)? i say|every ?time i say|each time i say|on the words?|for the words?|\bon\b|\bat\b)\s+(.+)$/);
    if (!m) return hype();
    const phrase = clean(m[1]); if (!phrase) return hype();
    // "every time I say something cool", "something that is cool": a way of saying "the good bits", even when the
    // video happens to contain the word "something" (Henry's own take did, 8 Dec, and the stars landed on it)
    const goodBits = /^(something|anything|everything|stuff|highlights?)\b/.test(phrase) || /\b(best|big|good|great|awesome|cool|exciting|important|strong|key|main|hype\w*)\b.*\b(words?|moments?|parts?|bits?|lines?|things?|stuff)\b/.test(phrase);
    if (goodBits) return hype();
    const hits = find(phrase);
    if (hits.length) return done(hits, "named");
    if (/\b(something|anything|everything|highlights?)\b/.test(phrase)) return hype();
    return { reply: `I did not hear "${phrase}" in what is left of this video. A sparkle goes on a word you say: check the spelling in the transcript, or pick another word.` };
  },

  // ---- the voice
  voice(c, state, o) {
    if (/\b(raw|original|untouched|as recorded|as it was)\b/.test(c) || isOff(c, "(?:voice )?clean.?up|cleaning|the clean")) return o.voiceClean === false ? { reply: "Your voice is already left as recorded." } : { reply: "Done. Your voice is left as recorded.", patch: { options: { voiceClean: false } } };
    if (!/\b(better|clean\w*|clear\w*|nicer?|good|great|crisp\w*|improve|fix|less|remove|reduce|cut|noise|hiss|hum)\b/.test(c)) return null;
    if (o.voiceClean !== false) return { reply: "Your voice is already being cleaned up: the room noise is turned down, loud and quiet words are evened out, and the level is set for social video. You hear it in the finished video; the preview plays the voice as recorded." };
    return { reply: "Done. Voice clean-up is on: room noise down, loud and quiet words evened out, level set for social video. Export to hear it.", patch: { options: { voiceClean: true } } };
  },

  // ---- captions
  captions(c, state, o) {
    const custom = state.custom || null;
    if (isOff(c, "captions?|subtitles?")) return o.captions === false ? { reply: "Captions are already off." } : { reply: "Done. No captions.", patch: { options: { captions: false } } };
    // like my other videos
    if (/\b(match|same|like|copy)\b.*\b(old|last|previous|other|before|earlier)\b|\bsame (captions?|subtitles?)\b/.test(c)) {
      const L = state.lastLook;
      if (!L) return { reply: "I have no earlier finished video of yours to copy from yet. Pick a look under Captions on the right; I will copy it onto your next videos when you ask." };
      const same = L.captions !== false && o.captions !== false && L.captionStyle === o.captionStyle && JSON.stringify(L.custom || null) === JSON.stringify(custom);
      if (same) return { reply: `Your captions already match "${L.name}".` };
      if (L.captions === false) return { reply: `Your last video "${L.name}" had no captions. Say "no captions" if you want that here too.` };
      return { reply: `Done. Your captions now look like the ones in "${L.name}": the same look, font and size.`, patch: { options: { captions: true, captionStyle: L.captionStyle }, captionStyleCustom: L.custom || null } };
    }
    // anything that takes something away, other than the captions themselves, is not something it can do
    if (new RegExp(`\\b${OFF}\\b`).test(c)) return { reply: "I can switch all captions off (say \"no captions\"). To remove one caption, click it on the timeline and press Delete." };
    if (/\bcolou?rs?\b|\b(red|blue|green|yellow|pink|purple|orange|black)\b/.test(c)) return { reply: "I cannot change caption colours yet. I can change the look (lime pop, clean, one word, boxed), the size and the font." };
    if (/\b(move|position|place|higher|lower|top|bottom|middle|centre|center)\b/.test(c) || /\b(up|down)\b/.test(c)) return { reply: "I cannot move the captions yet. I can change their look, size and font, or switch them off." };
    const size = direction(c, "big|bigger|large|larger|huge", "small|smaller|tiny|tinier|little");
    if (size) {
      const base = (custom && custom.size) || Captions.styleOf(o.captionStyle).size, next = size === "up" ? Math.min(200, Math.round(base * 1.18)) : Math.max(30, Math.round(base / 1.18));
      if (next === base) return { reply: size === "up" ? "They are as big as they go." : "They are as small as they go." };
      return { reply: size === "up" ? "Done. Bigger captions." : "Done. Smaller captions.", patch: { options: { captions: true }, captionStyleCustom: { ...(custom || {}), size: next } } };
    }
    // a font, only when it is asked for as a font ("font" in the clause, or "in Futura")
    const font = Captions.FONTS.find((f) => { const n = f.label.replace(/ \(.*$/, "").toLowerCase(), fam = f.family.toLowerCase(); return [n, fam].some((x) => x !== "system-ui" && (new RegExp(`\\bin ${x}\\b`).test(c) || new RegExp(`^(use|try|set (it|them) to|change (it |them )?to) ${x}\\b`).test(c) || (/\bfont\b/.test(c) && new RegExp(`\\b${x}\\b`).test(c)))); });
    if (font) return { reply: `Done. Captions are in ${font.label.replace(/ \(.*$/, "")} now.`, patch: { options: { captions: true }, captionStyleCustom: Captions.withFont(custom, font.family) } };
    if (/\bfont\b/.test(c)) return { reply: `Name the font and I will set it. The ones built in: ${list(Captions.FONTS.map((f) => f.label.replace(/ \(.*$/, "")), 6)}.` };
    // a look, only when it is named as a look
    const looks = [["one-word", /\bone[- ]word (look|style|captions?|at a time)\b|\b(look|style)\b.*\bone[- ]word\b|^(use |make (it|them) )?(the )?one[- ]word( captions?| look| style)?$|\ba word at a time\b/], ["boxed", /\bbox(ed)?\b/], ["clean", /\b(clean|plain|simple) (look|style|captions?|white)\b|\b(look|style)\b.*\b(clean|plain)\b|^(use |make (it|them) )?(the )?(clean|plain)( white)?( captions?| look| style)?$/], ["lime-pop", /\blime\b/]];
    const look = looks.find(([, re]) => re.test(c));
    if (look) return o.captions !== false && o.captionStyle === look[0] ? { reply: `Your captions already use the ${Captions.STYLES[look[0]].label} look.` } : { reply: `Done. Captions use the ${Captions.STYLES[look[0]].label} look.`, patch: { options: { captions: true, captionStyle: look[0] } } };
    if (/\b(change|edit|fix|correct|replace|spell\w*)\b.*\bwords?\b|\bwords?\b.*\b(wrong|misspell\w*|spell\w*)\b/.test(c)) return { reply: "To change the words of a caption, double-click it on the timeline and type. If the same word is wrong elsewhere, one click fixes them all." };
    if (/^(add|show|turn on|switch on|put|bring back|want|give me|enable)?\s*(the |my |some )?(captions?|subtitles?)( back| on)*$/.test(c)) return o.captions !== false ? { reply: "Captions are already on. Say \"bigger captions\", name a look (lime pop, clean, one word, boxed) or a font." } : { reply: "Done. Captions are back on.", patch: { options: { captions: true } } };
    return { weak: true, reply: "I can switch captions on or off, make them bigger or smaller, change the look (lime pop, clean, one word, boxed) or the font, or match your last video. To change the words of one caption, double-click it on the timeline." };
  },

  // ---- pace
  pace(c, state, o) {
    const tight = () => (o.pacing === "tight" ? { reply: "The pauses are already cut tight. To make one part play faster, click it on the timeline and pick a speed." } : { reply: "Done. The pauses are cut tight now.", patch: { options: { pacing: "tight" } } });
    const natural = () => (o.pacing === "natural" ? { reply: "It already has the natural pace." } : { reply: "Done. A more natural pace, with a little air between sentences.", patch: { options: { pacing: "natural" } } });
    if (/\btoo (tight|fast|quick|choppy|rushed|snappy|much)\b|\bso (tight|fast|choppy|rushed|much)\b|\bless (tight|rushed|choppy|fast)\b|\b(natural|relax\w*|breath\w*|slower|looser)\b|\bmore (pauses?|space|air|room)\b/.test(c)) return natural();
    if (/\btoo (slow|long|loose|many pauses|much (dead air|silence))\b|\b(tight\w*|snapp\w+|punch(y|ier)|faster|quicker|shorter)\b|\bless (pauses?|silence|dead air|gaps?)\b|\b(cut|remove|trim|shorten)\b.*\b(pauses?|silences?|dead air|gaps?)\b/.test(c)) return tight();
    return null;
  },
  retakes(c, state, o) {
    if (!/\b(cut|remove|drop|delete|lose)\b/.test(c)) return null;
    return o.retakes === "bold" ? { reply: "I am already cutting everything that looks like an earlier take. Anything left is marked \"check\" in the transcript: click a line to cut it." } : { reply: "Done. I am now also cutting what is probably an earlier take, not only exact repeats. Check the transcript: click a line to bring it back.", patch: { options: { retakes: "bold" } } };
  },

  // ---- music and effects
  music(c, state, o) {
    if (isOff(c, "music|soundtrack")) return o.music ? { reply: "Done. No music.", patch: { options: { music: "" } } } : { reply: "There is no music on this video." };
    if (!state.hasMusic) return { reply: "There is no music on this video yet. Add your own track under SOUND on the right (Music, \"Add a music file\"), then I can set how loud it is." };
    const lv = Number(o.musicLevel) || 0, dir = direction(c, "loud|louder|high|higher|up|more|stronger", "quiet|quieter|low|lower|soft|softer|down|less");
    if (dir === "down") return lv <= -12 ? { reply: "The music is as quiet as it goes." } : { reply: "Done. Music a little quieter.", patch: { options: { musicLevel: Math.max(-12, lv - 3) } } };
    if (dir === "up") return lv >= 6 ? { reply: "The music is as loud as it goes without covering your voice." } : { reply: "Done. Music a little louder.", patch: { options: { musicLevel: Math.min(6, lv + 3) } } };
    return { weak: true, reply: "Say \"music louder\", \"music quieter\" or \"no music\"." };
  },
  sfx(c, state, o) {
    if (isOff(c, "sound effects?|sfx|whoosh\\w*")) return o.sfx === "soft" ? { reply: "Done. No sound effects on the cuts.", patch: { options: { sfx: "off" } } } : { reply: "Sound effects on the cuts are already off." };
    if (!isOn(c)) return { weak: true, reply: "Say \"add sound effects\" or \"no sound effects\". They are a soft whoosh or pop on the cuts." };
    if (o.sfx === "soft") return { reply: "Soft sound effects on the cuts are already on." };
    return o.punchIn === false ? { reply: "Done, but you will not hear any yet: the effects go where the picture punches in, and the punch-in is off. Say \"add the punch-in\" to get both.", patch: { options: { sfx: "soft" } } }
      : { reply: "Done. A soft whoosh or pop on the cuts where the picture punches in. You hear them in the finished video.", patch: { options: { sfx: "soft" } } };
  },
  zoom(c, state, o) {
    if (isOff(c, "zoom\\w*|punch.?in") || /\bless (zoom\w*|punch.?in)\b/.test(c)) return o.punchIn === false ? { reply: "The punch-in is already off." } : { reply: "Done. No punch-in on the cuts.", patch: { options: { punchIn: false } } };
    if (!isOn(c)) return null;
    return o.punchIn !== false ? { reply: "The small punch-in on the cuts is already on." } : { reply: "Done. A small punch-in on every other cut.", patch: { options: { punchIn: true } } };
  },
};
