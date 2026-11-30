// Edith edit: the listening and cutting brain. Pure functions, no I/O, so they can be unit-tested.
//
// Vocabulary used across the app:
//   frame    10 ms slice of the voice level curve
//   atom     one stretch of speech with silence on both sides (a phrase). Cuts only ever land between atoms,
//            so a cut never goes through a word.
//   line     a few atoms that make one sentence (what the transcript panel shows)
//   segment  a kept range of the raw footage, in output frames
//   raw time seconds in the raw sequence (all dropped clips laid end to end)
//   edit time seconds in the finished cut

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// ---------------------------------------------------------------- voice level curve

/** pcm: Int16Array mono. Returns level in dB every 10 ms (20 ms window). */
export function envelope(pcm, sr = 16000) {
  const hop = Math.round(sr * 0.01), win = hop * 2;
  const n = Math.max(0, Math.floor((pcm.length - win) / hop) + 1);
  const db = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0; const o = i * hop;
    for (let k = 0; k < win; k++) { const v = pcm[o + k] / 32768; s += v * v; }
    db[i] = 10 * Math.log10(s / win + 1e-12);
  }
  return { db, hop: 0.01, win: 0.02 };
}

export function levelStats(db) {
  const s = Float32Array.from(db).sort();
  const q = (p) => s[Math.min(s.length - 1, Math.max(0, Math.floor(s.length * p)))];
  const floor = Math.max(q(0.10), -78);
  const top = q(0.95);
  const range = Math.max(6, top - floor);
  return {
    floor, top, range,
    thr: floor + clamp(range * 0.36, 9, 20),      // "this is voice"
    thrLow: floor + clamp(range * 0.17, 4, 9),    // "this is still the tail or the first breath of a word"
  };
}

/**
 * Find atoms: stretches where the voice is above the threshold, edges widened to the quiet threshold
 * (soft consonants sit below the main one), tiny gaps closed (stops inside a word).
 */
export function findAtoms(db, stats, opts = {}) {
  const hop = 0.01;
  const minRun = opts.minRun ?? 0.05, minGap = opts.minGap ?? 0.12, maxExtend = opts.maxExtend ?? 0.22;
  const n = db.length, runs = [];
  let i = 0;
  while (i < n) {
    if (db[i] > stats.thr) {
      let j = i, peak = -200;
      while (j < n && db[j] > stats.thr) { if (db[j] > peak) peak = db[j]; j++; }
      if ((j - i) * hop >= minRun || peak > stats.thr + 12) runs.push([i, j, peak]);
      i = j;
    } else i++;
  }
  // widen each run while the level stays above the quiet threshold
  const ext = Math.round(maxExtend / hop);
  for (const r of runs) {
    let a = r[0], b = r[1], k = 0;
    while (a > 0 && k < ext && db[a - 1] > stats.thrLow) { a--; k++; }
    k = 0;
    while (b < n && k < ext && db[b] > stats.thrLow) { b++; k++; }
    r[0] = a; r[1] = b;
  }
  // merge runs that touch or sit closer than minGap
  const merged = [];
  for (const r of runs) {
    const last = merged[merged.length - 1];
    if (last && (r[0] - last[1]) * hop < minGap) { last[1] = Math.max(last[1], r[1]); last[2] = Math.max(last[2], r[2]); }
    else merged.push([...r]);
  }
  return merged.map(([a, b, peak], id) => ({ id, t0: +(a * hop).toFixed(3), t1: +(b * hop + 0.01).toFixed(3), peak: +peak.toFixed(1) }));
}

/** Waveform for the timeline: `perSec` peaks per second, 0..1. */
export function peaks(db, stats, perSec = 50) {
  const step = Math.round(100 / perSec), out = new Array(Math.ceil(db.length / step));
  const lo = stats.floor, hi = Math.max(stats.top + 6, lo + 12);
  for (let i = 0, k = 0; i < db.length; i += step, k++) {
    let m = -200;
    for (let j = i; j < Math.min(db.length, i + step); j++) if (db[j] > m) m = db[j];
    out[k] = Math.round(clamp((m - lo) / (hi - lo), 0, 1) * 100);
  }
  return out;
}

// ---------------------------------------------------------------- compact audio for transcription
// Speech-to-text guesses badly across long silences (it puts the first word of a line seconds early).
// So we hand it the speech only, with a short fixed gap between groups, and map its times back.

/** Groups of atoms separated by less than `joinGap`; each padded by `pad`. */
export function speechGroups(atoms, total, joinGap = 0.6, pad = 0.2) {
  const g = [];
  for (const a of atoms) {
    const last = g[g.length - 1];
    if (last && a.t0 - last.t1 < joinGap + 2 * pad) last.t1 = a.t1; else g.push({ t0: a.t0, t1: a.t1 });
  }
  return g.map((x) => ({ t0: Math.max(0, x.t0 - pad), t1: Math.min(total, x.t1 + pad) }));
}

/** Builds the compact PCM and the map from compact time back to raw time. */
export function compactAudio(pcm, sr, groups, gap = 0.35) {
  const gapN = Math.round(gap * sr);
  let len = 0; for (const g of groups) len += Math.round((g.t1 - g.t0) * sr) + gapN;
  const out = new Int16Array(len), map = [];
  let o = 0;
  for (const g of groups) {
    const a = Math.round(g.t0 * sr), n = Math.min(pcm.length - a, Math.round((g.t1 - g.t0) * sr));
    out.set(pcm.subarray(a, a + n), o);
    // a 4 ms fade at both ends so the join does not click
    const f = Math.min(64, n >> 1);
    for (let k = 0; k < f; k++) { out[o + k] = (out[o + k] * k) / f; out[o + n - 1 - k] = (out[o + n - 1 - k] * k) / f; }
    map.push({ c0: o / sr, c1: (o + n) / sr, r0: g.t0 });
    o += n + gapN;
  }
  return { pcm: out, map };
}

export function compactToRaw(map, c) {
  let lo = 0, hi = map.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (map[m].c0 <= c) lo = m; else hi = m - 1; }
  const m = map[lo];
  return m.r0 + clamp(c, m.c0, m.c1) - m.c0;
}

// ---------------------------------------------------------------- words

export const norm = (w) => w.toLowerCase().replace(/[^a-z0-9']/g, "");
/** Looser form used only to compare two reads of a line: "Apple's" and "apples" count as the same word. */
export const key = (w) => { const k = w.toLowerCase().replace(/[^a-z0-9]/g, ""); return k.length > 3 && k.endsWith("s") ? k.slice(0, -1) : k; };
const STOP = new Set("a an the and or but so of to in on at for with from by as is are was were be been it its it's this that these those i you he she we they me my your our their him her them do does did can could will would should have has had not no yes just like very really also even then than too now here there what which who when where how all any some if up out about into over again more most much many own same such only both each few other".split(" ").map((w) => w.replace(/'/g, "")));
const content = (toks) => toks.filter((t) => t.length > 1 && !STOP.has(t));
const FILLERS = new Set(["um", "uh", "er", "erm", "ah", "hmm", "mm", "uhh", "umm", "eh", "uhm", "mhm", "hm"]);
const EMPHASIS = new Set(["very", "really", "no", "yes", "yeah", "so", "ha", "bye", "now", "go", "wow", "ok", "okay", "many", "much", "long", "big"]);
// A phrase that is ONLY one of these, standing by itself between pauses, is talk to oneself, not content.
const ASIDE = /^(ugh|ok(ay)?|alright|no no( no)?)$/;
// Take talk: said about the recording, not to the viewer. Only trusted in a short phrase.
const TAKE_TALK = /\b((one|1) (more|last) time|(one|1) more|from the top|start(ing)? (again|over)|let me (re)?(do|try|say|think|rethink)|take (two|three|2|3)|(that|this)( line| take| one)? was (a |so |quite |pretty |really )*bad|bad take|do not use that|dont use that|scrap that|ill (repeat|redo|read)|read (it |that )?again|say (it |that )?again)\b/;
// A phrase that is nothing but this is take talk wherever it falls.
const PURE_TAKE_TALK = /^((ok(ay)?|so|sorry|alright) )*((one|1) (more|last) time|(one|1) more|from the top|start (again|over)|sorry|oops|hold on|hang on|take (two|three|2|3))( (ok(ay)?|sorry|please))*$/;

/**
 * Turns speech-to-text tokens into words with raw times.
 * tokens: [{ text, t }] where t is the token's start in raw seconds (already mapped back), in order.
 */
export function tokensToWords(tokens) {
  const words = [];
  for (const tk of tokens) {
    const txt = tk.text;
    if (!txt || /^\[.*\]$/.test(txt.trim())) continue;
    if (/^\s*[\(\[♪]/.test(txt) || /[\)\]♪]\s*$/.test(txt)) continue;           // (soft music), [BLANK_AUDIO]
    const bare = txt.trim();
    if (!bare) continue;
    const isPunct = /^[^\p{L}\p{N}]+$/u.test(bare);
    if (txt.startsWith(" ") || !words.length) {
      if (isPunct) { if (words.length) words[words.length - 1].w += bare; continue; }
      words.push({ w: bare, t0: tk.t, t1: tk.t, p: tk.p ?? 1 });
    } else {
      words[words.length - 1].w += bare;
      if (!isPunct) words[words.length - 1].p = Math.min(words[words.length - 1].p, tk.p ?? 1);
    }
  }
  for (let i = 0; i < words.length; i++) words[i].t1 = i + 1 < words.length ? Math.max(words[i].t0 + 0.04, words[i + 1].t0) : words[i].t0 + 0.4;
  return words;
}

/**
 * Puts each word in the atom it was spoken in (sets word.atom), keeping order.
 * The level curve is the truth for timing, the transcript is the truth for text.
 */
export function placeWords(words, atoms) {
  for (let i = words.length - 2; i >= 0; i--) if (words[i].t0 > words[i + 1].t0) words[i].t0 = words[i + 1].t0;   // a word can't start after the next one
  let a = 0;
  for (const w of words) {
    // the atom whose span holds the word's start; if it falls in a gap, the nearer atom (never going backwards)
    while (a + 1 < atoms.length && w.t0 >= atoms[a].t1) {
      const gapMid = (atoms[a].t1 + atoms[a + 1].t0) / 2;
      if (w.t0 >= gapMid - 0.02) a++; else break;
    }
    w.atom = a;
  }
  // "…one more | time. It works…": a word that ends a sentence but opens an atom belongs to the atom before
  for (let i = 1; i < words.length - 1; i++) {
    const w = words[i], prev = words[i - 1], next = words[i + 1];
    if (w.atom !== prev.atom && next.atom === w.atom && /[.?!]["')]?$/.test(w.w) && !/[.?!]["')]?$/.test(prev.w)
      && w.atom === prev.atom + 1 && atoms[w.atom].t0 - atoms[prev.atom].t1 < 1.0 && w.t0 - atoms[w.atom].t0 < 0.25) { w.atom = prev.atom; w.t0 = atoms[prev.atom].t1 - 0.12; }
  }
  return attach(words, atoms);
}

/** Rebuilds each atom's word list and text from word.atom, and tidies word times so they sit inside their atom. */
export function attach(words, atoms) {
  words.sort((x, y) => x.atom - y.atom || x.t0 - y.t0);
  for (const at of atoms) at.words = [];
  words.forEach((w, i) => atoms[w.atom]?.words.push(i));
  for (const at of atoms) {
    const idx = at.words; if (!idx.length) { at.text = ""; continue; }
    const dur = at.t1 - at.t0;
    let prev = at.t0;
    idx.forEach((wi, k) => {
      const w = words[wi];
      w.t0 = clamp(w.t0, at.t0, at.t1 - 0.05);
      if (k === 0 && (w.t0 - at.t0 < 0.25 || idx.length === 1)) w.t0 = at.t0;   // first word: the voice onset
      if (w.t0 < prev) w.t0 = Math.min(at.t1 - 0.05, prev + 0.03);
      prev = w.t0;
    });
    // if speech-to-text piled the words onto one instant, spread them by length
    const span = words[idx[idx.length - 1]].t0 - words[idx[0]].t0;
    if (idx.length > 2 && span < dur * 0.35) {
      const chars = idx.map((wi) => words[wi].w.length + 1), sum = chars.reduce((x, y) => x + y, 0);
      let acc = 0;
      idx.forEach((wi, k) => { words[wi].t0 = at.t0 + (acc / sum) * dur; acc += chars[k]; });
    }
    idx.forEach((wi, k) => { words[wi].t1 = k + 1 < idx.length ? words[idx[k + 1]].t0 : at.t1; });
    at.text = idx.map((wi) => words[wi].w).join(" ");
  }
  return words;
}

// tiny FFT, used only to tell a breath (hiss, flat spectrum) from a voiced sound (clear pitch)
function fftPower(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit;
    if (i < j) { const t = re[i]; re[i] = re[j]; re[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k], ui = im[i + k], vr = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci, vi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
        re[i + k] = ur + vr; im[i + k] = ui + vi; re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}
/** 0 = pure tone, 1 = white noise. Median over the span. A breath is about 0.4 and up, a voiced word under 0.25. */
export function flatness(pcm, sr, t0, t1) {
  const N = 512, hop = 160, vals = [], re = new Float64Array(N), im = new Float64Array(N);
  const lo = Math.round((200 / sr) * N), hi = Math.round((6000 / sr) * N);
  for (let o = Math.max(0, Math.round(t0 * sr)); o + 320 <= Math.min(pcm.length, Math.round(t1 * sr)); o += hop) {
    re.fill(0); im.fill(0);
    for (let k = 0; k < 320; k++) re[k] = (pcm[o + k] / 32768) * (0.5 - 0.5 * Math.cos((2 * Math.PI * k) / 319));
    fftPower(re, im);
    let logSum = 0, sum = 0;
    for (let k = lo; k < hi; k++) { const pw = re[k] * re[k] + im[k] * im[k] + 1e-12; logSum += Math.log(pw); sum += pw; }
    vals.push(Math.exp(logSum / (hi - lo)) / (sum / (hi - lo)));
  }
  if (!vals.length) return 1;
  vals.sort((x, y) => x - y);
  return +vals[vals.length >> 1].toFixed(3);
}

/**
 * After the first pass: a short voiced sound with no words right next to speech is nearly always the first or last
 * word of that speech which speech-to-text timed a moment off ("It | works through…"). Join it to its neighbour so it
 * can never be cut away from the line. Returns the new atom list (ids renumbered) with words re-attached.
 */
export function mergeFragments(atoms, words, pcm, sr) {
  for (let pass = 0; pass < 4; pass++) {
    for (const a of atoms) if (!a.words.length && a.flat == null) a.flat = flatness(pcm, sr, a.t0, a.t1);
    const into = new Map();
    atoms.forEach((a, i) => {
      if (a.words.length || a.t1 - a.t0 >= 0.45 || a.flat >= 0.33) return;
      const next = atoms[i + 1], prev = atoms[i - 1];
      if (next && next.words.length && next.t0 - a.t1 < 0.28) into.set(i, i + 1);
      else if (prev && prev.words.length && a.t0 - prev.t1 < 0.2) into.set(i, i - 1);
    });
    if (!into.size) break;
    for (const [from, to] of into) { atoms[to].t0 = Math.min(atoms[to].t0, atoms[from].t0); atoms[to].t1 = Math.max(atoms[to].t1, atoms[from].t1); atoms[to].peak = Math.max(atoms[to].peak, atoms[from].peak); }
    const kept = atoms.filter((_, i) => !into.has(i)), remap = new Map();
    kept.forEach((a, i) => { remap.set(a.id, i); });
    for (const w of words) w.atom = remap.get(w.atom) ?? 0;
    kept.forEach((a, i) => { a.id = i; });
    atoms = kept;
    attach(words, atoms);
  }
  return atoms;
}

/** Atoms that speech-to-text probably got wrong: lots of sound, far fewer words than this speaker's normal pace (it tends to fold a repeated line into one). */
export function suspects(atoms) {
  const rates = atoms.filter((a) => a.words.length >= 3).map((a) => a.words.length / (a.t1 - a.t0)).sort((x, y) => x - y);
  const usual = rates.length ? rates[rates.length >> 1] : 2.8;
  return atoms.filter((a) => {
    const dur = a.t1 - a.t0;
    if (!a.words.length) return dur >= 0.4 && (a.flat ?? 0) < 0.33;
    return dur >= 0.9 && a.words.length / dur < Math.max(1.0, usual * 0.55);
  });
}
/** More words than a mouth can say in that time: an invention, or words that belong elsewhere. */
export const tooFast = (a) => a.words.length >= 4 && a.words.length / Math.max(0.15, a.t1 - a.t0) > 6.5;
/** Three or more words in a row that are simply the hint we handed to speech-to-text, read back. */
export function isEcho(text, hint) {
  const t = String(text).toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(Boolean), h = " " + String(hint).toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(Boolean).join(" ") + " ";
  return t.length >= 3 && h.includes(" " + t.join(" ") + " ");
}

/** Replace one atom's words with a fresh hearing of just that atom. */
export function setAtomWords(atoms, words, atomId, texts) {
  const a = atoms[atomId], keep = words.filter((w) => w.atom !== atomId);
  const dur = a.t1 - a.t0, chars = texts.map((t) => t.length + 1), sum = chars.reduce((x, y) => x + y, 0) || 1;
  let acc = 0;
  texts.forEach((t, k) => { keep.push({ w: t, t0: a.t0 + (acc / sum) * dur, t1: a.t0 + ((acc + chars[k]) / sum) * dur, p: 1, atom: atomId, relistened: true }); acc += chars[k]; });
  return attach(keep, atoms);
}

// ---------------------------------------------------------------- what to cut

function lev(a, b) {
  const m = a.length, n = b.length; if (!m) return n; if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j), cur = new Array(n + 1);
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    [prev, cur] = [cur, prev];
  }
  return prev[n];
}
/** The same word, allowing for speech-to-text spelling it a little differently on the second read ("Mirro" / "Mirroir"). */
export function sameWord(a, b) {
  if (a === b) return true;
  if (/\d/.test(a) || /\d/.test(b) || STOP.has(a) || STOP.has(b)) return false;      // numbers and little words must match exactly
  const lo = Math.min(a.length, b.length), hi = Math.max(a.length, b.length);
  if (lo < 5 || a[0] !== b[0]) return false;                                         // "where" is not "there"
  if (a.startsWith(b) || b.startsWith(a)) return true;
  return lev(a, b) <= (hi >= 8 ? 2 : 1);
}
/** How alike two runs of words are as plain letters, 0..1. Catches "MirroMCP" against "Mirroir MCP". */
function letterSim(X, Y) {
  const a = X.join(""); let best = 0;
  const all = Y.join("");
  for (const len of [a.length - 2, a.length, a.length + 2, a.length + 4]) {
    if (len < 2) continue;
    const b = all.slice(0, len); if (!b) continue;
    best = Math.max(best, 1 - lev(a, b) / Math.max(a.length, b.length));
  }
  return best;
}
function lcs(a, b) {
  const m = a.length, n = b.length; if (!m || !n) return 0;
  let prev = new Uint16Array(n + 1), cur = new Uint16Array(n + 1);
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) cur[j] = sameWord(a[i - 1], b[j - 1]) ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    [prev, cur] = [cur, prev];
  }
  return prev[n];
}

/**
 * Lines up an earlier read X against the start of a later read Y, word by word.
 * Returns how many words agree, which words were SWAPPED for different ones, and which were dropped.
 * Extra words at the end of Y cost nothing (the later read usually carries on).
 */
function lineUp(X, Y) {
  const m = X.length, n = Y.length, INF = 1e9;
  const dp = Array.from({ length: m + 1 }, () => new Float64Array(n + 1));
  // a retake often ADDS words ("to install it, GIVE IT one command"), so an added word costs little and a swapped one a lot
  const SUB = 1.3, DEL = 1, INS = 0.6;
  for (let i = 0; i <= m; i++) dp[i][0] = i * DEL;
  for (let j = 0; j <= n; j++) dp[0][j] = j * INS;
  for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++)
    dp[i][j] = Math.min(dp[i - 1][j - 1] + (sameWord(X[i - 1], Y[j - 1]) ? 0 : SUB), dp[i - 1][j] + DEL, dp[i][j - 1] + INS);
  let end = 0, best = INF; for (let j = 0; j <= n; j++) if (dp[m][j] < best) { best = dp[m][j]; end = j; }
  const out = { same: 0, swaps: [], dropped: [], added: [], used: end };
  let i = m, j = end;
  while (i > 0 || j > 0) {
    const eq = (x, y) => Math.abs(x - y) < 1e-9;
    if (i > 0 && j > 0 && eq(dp[i][j], dp[i - 1][j - 1] + (sameWord(X[i - 1], Y[j - 1]) ? 0 : SUB))) { if (sameWord(X[i - 1], Y[j - 1])) out.same++; else out.swaps.push([X[i - 1], Y[j - 1], i - 1]); i--; j--; }
    else if (i > 0 && eq(dp[i][j], dp[i - 1][j] + DEL)) { out.dropped.push(X[i - 1]); i--; }
    else { out.added.push(Y[j - 1]); j--; }
  }
  return out;
}
const isNumber = (t) => /\d/.test(t) || NUMBER_WORDS.has(t);
const NUMBER_WORDS = new Set("zero one two three four five six seven eight nine ten eleven twelve twenty thirty forty fifty hundred thousand first second third".split(" "));
const weighty = (t) => isNumber(t) || (t.length > 1 && !STOP.has(t));

/**
 * Is the later read Y the SAME LINE as the earlier read X, said again?
 * The test that matters: a retake repeats the words. Two different lines built the same way swap a word that
 * carries meaning ("edit your podcast" / "edit your reels", "10 dollars" / "12 dollars"). One swapped weighty word means
 * a different line, however alike the rest is.
 *   broken: X was dropped mid-sentence (a false start), so its last word may be half a word.
 */
export function sameLine(X, Y, { broken = false } = {}) {
  if (!X.length || !Y.length) return false;
  for (let skip = 0; skip <= Math.min(2, Y.length - 1); skip++) {                   // a stray "uh" can sit before the retake
    const Z = Y.slice(skip, skip + X.length + 3), a = lineUp(X, Z);
    let swaps = a.swaps.filter(([x, y]) => weighty(x) && weighty(y));
    if (broken) swaps = swaps.filter(([, , at]) => at !== X.length - 1);              // the cut-off last word may be misheard
    const lost = a.dropped.filter(weighty), heavy = X.filter(weighty).length;
    const numbersAgree = X.filter(isNumber).every((t) => Z.includes(t));
    const share = a.same / X.length;
    const ok = X.length <= 3 ? a.same === X.length || (broken && X.length === 3 && a.same === 2 && sameWord(X[0], Z[0]) && sameWord(X[1], Z[1]))
      : share >= 0.7 && lost.length <= Math.floor(heavy * 0.25);
    if (ok && !swaps.length && numbersAgree && (sameWord(X[0], Z[0]) || a.same >= 4)) return true;
    // speech-to-text sometimes splits or joins a name ("MirroMCP" / "Mirroir MCP"): compare as plain letters
    if (!X.some(isNumber) && !Z.slice(0, X.length).some(isNumber) && X.join("").length >= 8 && X[0][0] === Z[0][0] && letterSim(X, Z) >= 0.86) return true;
  }
  return false;
}

/**
 * Marks the automatic cuts on atoms (sets atom.auto = { kind, why } or null). The rule everywhere:
 * when a line is said again, keep the LAST full read and drop what came before it.
 *   um            a filler or an aside on its own ("um", "okay")
 *   breath        sound with no words in it
 *   retake        talk about the take ("sorry, one more time"), and the lines the retake then says again
 *   repeat        a line, or a run of lines, that is said again later
 *   false start   the start of a line that is abandoned and started again
 * Wrongly cutting a real line is worse than leaving a retake in. So a cut needs the words to be SAID AGAIN;
 * anything less sure is left in and flagged (atom.flag) for a person, or a connected AI, to judge.
 */
export function markCuts(atoms, words, { bold = false } = {}) {
  const N = atoms.length;
  const toks = atoms.map((a) => a.words.map((wi) => key(words[wi].w)).filter(Boolean));
  const endsSentence = (i) => { const ws = atoms[i].words; return ws.length ? /[.?!]["')]?$/.test(words[ws[ws.length - 1]].w) : false; };
  for (const a of atoms) { a.auto = null; a.flag = null; a.maybe = null; }
  const mark = (i, kind, why) => { if (!atoms[i].auto) atoms[i].auto = { kind, why }; };
  const live = (i) => !atoms[i].auto;
  // Not sure enough to cut. Careful: keep it, flag it, remember which phrases the doubt covers. Bold: cut it, and say it was a guess.
  const doubt = (ids, flag, why) => { if (bold) { for (const q of ids) mark(q, "repeat", `${why} (a Bold guess)`); } else { atoms[ids[0]].flag = flag; atoms[ids[0]].maybe = ids; } };
  const gapBefore = (i) => { let p = i - 1; while (p >= 0 && !atoms[p].words.length) p--; return p < 0 ? 9 : atoms[i].t0 - atoms[p].t1; };
  const gapAfter = (i) => { let p = i + 1; while (p < N && !atoms[p].words.length) p++; return p >= N ? 9 : atoms[p].t0 - atoms[i].t1; };
  const markers = new Set();

  // 1. sounds with no words, fillers, asides, take talk
  atoms.forEach((a, i) => {
    const t = toks[i], dur = a.t1 - a.t0;
    if (!t.length) {
      if ((a.flat ?? 1) >= 0.33 && dur < 1.5) mark(i, "breath", "a breath or room noise");
      else if (dur < 1.0) mark(i, "um", "a sound with no words in it");
      else a.flag = "Sound with no clear words. Kept, check it.";
      return;
    }
    if (t.every((x) => FILLERS.has(x))) return mark(i, "um", "filler");
    const flat = a.words.map((wi) => norm(words[wi].w).replace(/'/g, "")).filter(Boolean).join(" ");
    // only when it stands alone: after a finished sentence or a real pause, and not running straight into the next words
    let prev = i - 1; while (prev >= 0 && !atoms[prev].words.length) prev--;
    const alone = (prev < 0 || endsSentence(prev) || gapBefore(i) >= 0.6) && (gapAfter(i) >= 0.35 || endsSentence(i));
    if (PURE_TAKE_TALK.test(flat) || (TAKE_TALK.test(flat) && t.length <= 9 && alone)) { markers.add(i); return mark(i, "retake", `talk about the take: "${a.text}"`); }
    if (ASIDE.test(flat) && alone && gapBefore(i) >= 0.6) return mark(i, "um", `an aside: "${a.text}"`);
  });
  // "One" | "more time.": a marker split over two short phrases
  for (let i = 0; i + 1 < N; i++) {
    if (!live(i) || !live(i + 1) || toks[i].length + toks[i + 1].length > 8 || atoms[i + 1].t0 - atoms[i].t1 > 0.6) continue;
    const flat = [i, i + 1].flatMap((q) => atoms[q].words.map((wi) => norm(words[wi].w).replace(/'/g, ""))).filter(Boolean).join(" ");
    if (TAKE_TALK.test(flat) && !TAKE_TALK.test(toks[i].join(" ")) && (gapBefore(i) >= 0.6 || i === 0)) { markers.add(i + 1); mark(i, "retake", "talk about the take"); mark(i + 1, "retake", "talk about the take"); }
  }

  // 2. a phrase that is started, dropped, and started again straight away
  const skippable = (i) => atoms[i].auto && ["um", "breath"].includes(atoms[i].auto.kind);
  for (let i = 0; i < N;) {
    if (!live(i)) { i++; continue; }
    const ends = [];
    { let cnt = 0, len = 0; for (let e = i; e < N && cnt < 8; e++) { if (skippable(e)) continue; if (!live(e)) break; len += toks[e].length; if (len > 32) break; ends.push(e); cnt++; if (endsSentence(e)) break; } }
    let jumped = false;
    for (let k = ends.length - 1; k >= 0 && !jumped; k--) {
      const e = ends[k];
      const X = []; for (let q = i; q <= e; q++) if (live(q)) X.push(...toks[q]);
      let j = e + 1; while (j < N && skippable(j)) j++;
      if (j >= N || !live(j) || !X.length) continue;
      const Yatoms = []; const Y = [];
      for (let q = j; q < N && Y.length < X.length + 5; q++) { if (skippable(q)) continue; if (!live(q)) break; Y.push(...toks[q]); Yatoms.push(q); if (endsSentence(q)) break; }
      const whole = endsSentence(e);
      let hit;
      if (X.length === 1) hit = X[0] === Y[0] && Y.length >= 3 && !EMPHASIS.has(X[0]) && atoms[j].t0 - atoms[e].t1 >= 0.15 && atoms[e].t1 - atoms[i].t0 < 1.2;
      else hit = sameLine(X, Y, { broken: !whole });
      // a full line, then the same opening again that trails off: the full line stays, the stub goes
      if (!hit && whole && k === ends.length - 1) {
        const T = toks[j];
        if (T.length >= 3 && T.length < X.length * 0.8 && !endsSentence(j) && gapAfter(j) >= 0.6 && T.every((t, q) => X[q] != null && sameWord(t, X[q]))) {
          mark(j, "false start", `an unfinished repeat of the line at ${fmt(atoms[i].t0)}`); i = j + 1; jumped = true; continue;
        }
      }
      if (!hit) continue;
      // a full line followed by an unfinished repeat of it: the full line stays, the stub goes
      const stub = whole && Y.length < X.length * 0.8 && !endsSentence(Yatoms[Yatoms.length - 1]);
      if (stub) { for (const q of Yatoms) mark(q, "false start", `an unfinished repeat of the line at ${fmt(atoms[i].t0)}`); i = Yatoms[Yatoms.length - 1] + 1; }
      else { for (let q = i; q <= e; q++) if (live(q)) mark(q, whole && X.length >= 3 ? "repeat" : "false start", `said again at ${fmt(atoms[j].t0)}`); i = j; }
      jumped = true;
    }
    if (!jumped) i++;
  }

  // 3. lines (sentences), then: a line, or a run of lines, that is read again later
  const lines = []; { let cur = null, prev = -1;
    for (let i = 0; i < N; i++) {
      if (!live(i)) { if (markers.has(i) && cur) cur = null; continue; }
      if (!toks[i].length) continue;
      const brokenByCut = prev >= 0 && atoms.slice(prev + 1, i).some((x) => x.auto && !["um", "breath"].includes(x.auto.kind));
      if (!cur || brokenByCut || endsSentence(prev) || atoms[i].t0 - atoms[prev].t1 >= 0.9) { cur = { atoms: [], toks: [], first: i }; lines.push(cur); }
      cur.atoms.push(i); cur.toks.push(...toks[i]); cur.last = i; prev = i;
    } }
  const L = lines.length;
  for (const l of lines) { l.heavy = [...new Set(l.toks.filter(weighty))]; l.cut = false; }
  const covered = (k, r) => {                       // does later line r (and the one after it) say what line k said?
    const Y = [...lines[r].toks, ...(lines[r + 1] ? lines[r + 1].toks : [])];
    const hits = lines[k].heavy.filter((t) => Y.some((y) => sameWord(t, y))).length;
    return lines[k].heavy.length >= 2 && hits >= 2 && hits / lines[k].heavy.length >= 0.5;
  };
  const twin = (k, r) => sameLine(lines[k].toks, lines[r].toks) && lines[k].toks.length >= 2;
  /** Is everything from line i up to line j a previous read of what starts again at j? Every line in it has to turn up again, in order. */
  const earlierRead = (i, j) => {
    if (!twin(i, j)) return false;
    let q = j + 1, missed = 0, counted = 1;
    for (let k = i + 1; k < j; k++) {
      if (lines[k].cut) continue;
      if (lines[k].heavy.length < 2) continue;                         // "That's crazy." carries too little to judge; it goes with its neighbours
      counted++;
      let found = -1; for (let r = Math.max(j, q - 1); r < Math.min(L, q + 4); r++) if (twin(k, r) || covered(k, r)) { found = r; break; }
      if (found >= 0) q = found + 1; else missed++;
    }
    return counted <= 7 ? missed === 0 : missed / counted <= 0.15;
  };
  const cutLines = (i, j, kind, why) => { for (let k = i; k < j; k++) { lines[k].cut = true; for (const q of lines[k].atoms) mark(q, kind, why); } };
  for (let j = 1; j < L; j++) {
    const afterMarker = atoms.slice(lines[j - 1].last + 1, lines[j].first).some((x, d) => markers.has(lines[j - 1].last + 1 + d));
    const stopped = afterMarker || atoms[lines[j].first].t0 - atoms[lines[j - 1].last].t1 >= 0.8;
    let done = false;
    for (let i = j - 1; i >= 0 && !done; i--) {
      if (lines[i].cut) continue;
      if (!twin(i, j)) continue;
      const mid = lines.slice(i + 1, j).filter((l) => !l.cut), between = mid.length > 0;
      const when = fmt(atoms[lines[j].first].t0);
      // a short earlier go: the same opening line, a stop, and what followed it turns up again in part
      const span = atoms[lines[j].first].t0 - atoms[lines[i].first].t0;
      const pool = [...new Set(mid.flatMap((l) => l.heavy))], after = lines.slice(j + 1, j + 1 + mid.length + 2).flatMap((l) => l.toks);
      const echoed = pool.length ? pool.filter((t) => after.some((y) => sameWord(t, y))).length / pool.length : 0;
      const shortGo = between && stopped && span <= 30 && mid.filter((l) => l.heavy.length >= 2).length <= 4 && echoed >= 0.3;
      if ((!between || stopped) && earlierRead(i, j)) { cutLines(i, j, afterMarker ? "retake" : "repeat", `said again at ${when}`); done = true; }
      else if (shortGo) { cutLines(i, j, "repeat", `an earlier go at the line at ${when}`); done = true; }
      else { const ids = stopped && span <= 45 ? lines.slice(i, j).filter((l) => !l.cut).flatMap((l) => l.atoms) : lines[i].atoms;
        const paused = stopped || lines.slice(i + 1, j + 1).some((l, d) => atoms[l.first].t0 - atoms[lines[i + d].last].t1 >= 1.5);
        if (bold && paused && span <= 45) cutLines(i, j, "repeat", `probably an earlier go at the line at ${when} (a Bold guess)`);
        else { atoms[lines[i].first].flag = `This line is said again at ${when}, with other lines in between. Kept both. Cut one if it was a retake.`; atoms[lines[i].first].maybe = ids; }
        done = true; }
    }
    // straight after "one more time": the line before it opens the same way as the line after it
    if (afterMarker && !done && !lines[j - 1].cut) {
      const X = lines[j - 1].toks, Y = lines[j].toks;
      if (X.length >= 3 && Y.length >= 3 && lcs(X.slice(0, 4), Y.slice(0, 5)) >= 3 && sameWord(X[0], Y[0])) { cutLines(j - 1, j, "retake", `redone at ${fmt(atoms[lines[j].first].t0)}`); done = true; }
    }
    // "one more time" with nothing matching before it: the line just before was probably the dud, but it was not said again
    if (afterMarker && !lines[j - 1].cut && !done) {
      let k = j - 1; while (k > 0 && !lines[k - 1].cut && atoms[lines[k].first].t0 - atoms[lines[k - 1].last].t1 < 1.5 && atoms[lines[j - 1].last].t1 - atoms[lines[k - 1].first].t0 <= 25) k--;
      const ids = lines.slice(k, j).flatMap((l) => l.atoms);
      if (bold) for (let q = k; q < j; q++) lines[q].cut = true;
      doubt(ids, "Said just before \"one more time\", but the next line does not say it again. Check this line.", "said just before \"one more time\"");
    }
  }
  // a marker at the very end, or with nothing after it
  for (const m of markers) { let nx = m + 1; while (nx < N && !live(nx)) nx++; if (nx >= N) { let p = m - 1; while (p >= 0 && !live(p)) p--; if (p >= 0) atoms[p].flag = "Said just before \"one more time\", and nothing follows. Check this line."; } }

  // 4. not sure enough to cut: a "go" is the stretch between two real stops. When the next go says most of the same
  //    things in other words, this one was probably an earlier go at it.
  const goes = []; { let cur = null;
    for (const l of lines) {
      if (!cur || atoms[l.first].t0 - atoms[cur.last].t1 >= 1.5) { cur = { lines: [], toks: [], first: l.first }; goes.push(cur); }
      cur.lines.push(l); cur.toks.push(...l.toks); cur.last = l.last;
    } }
  for (let g = 0; g + 1 < goes.length; g++) {
    const a = goes[g], b = goes[g + 1], liveIds = a.lines.filter((l) => !l.cut).flatMap((l) => l.atoms).filter(live);
    const heavy = [...new Set(a.lines.filter((l) => !l.cut).flatMap((l) => l.heavy))];
    if (!liveIds.length || heavy.length < 3 || atoms[liveIds[0]].flag || atoms[a.last].t1 - atoms[a.first].t0 > 30) continue;
    const hits = heavy.filter((t) => b.toks.some((y) => sameWord(t, y))).length;
    if (hits / heavy.length >= 0.5) { if (bold) for (const l of a.lines) l.cut = true; doubt(liveIds, `After a pause, the next stretch (${fmt(atoms[b.first].t0)}) says much of this again in other words. It may be an earlier take.`, `probably an earlier take of what is said at ${fmt(atoms[b.first].t0)}`); }
  }
  return atoms;
}

/** How many kept lines are still in the cut twice (the same words, read again). Used by the checks. */
export function repeatsLeft(atoms, words, decisions = {}) {
  const kept = atoms.filter((a) => isKept(a, decisions) && a.words.length), lines = []; let cur = null, prev = null;
  for (const a of kept) {
    const t = a.words.map((wi) => key(words[wi].w)).filter(Boolean), end = /[.?!]["')]?$/.test(words[a.words[a.words.length - 1]].w);
    if (!cur || prev.end || a.t0 - prev.t1 >= 0.9 || a.id !== prev.id + 1) { cur = { toks: [], t0: a.t0 }; lines.push(cur); }
    cur.toks.push(...t); prev = { end, t1: a.t1, id: a.id };
  }
  const out = [];
  for (let i = 0; i < lines.length; i++) for (let j = i + 1; j < lines.length; j++)
    if (lines[i].toks.length >= 4 && sameLine(lines[i].toks, lines[j].toks) && Math.abs(lines[i].toks.length - lines[j].toks.length) <= 3) { out.push({ t0: lines[i].t0, again: lines[j].t0 }); break; }
  return out;
}

export const fmt = (t) => { const m = Math.floor(t / 60), s = t - m * 60; return `${m}:${s.toFixed(1).padStart(4, "0")}`; };

/** keep = the person's choice if there is one, else the automatic one. */
export const isKept = (a, decisions = {}) => {
  const d = decisions[a.id];
  if (d === "keep") return true;
  if (d === "cut") return false;
  return !a.auto;
};

// ---------------------------------------------------------------- lines (for the transcript panel)

/** bounds: where one clip ends and the next begins (raw seconds). A line never runs from one clip into the next. */
export function buildLines(atoms, words, bounds = []) {
  const lines = []; let cur = null;
  for (const a of atoms) {
    const lastWord = a.words.length ? words[a.words[a.words.length - 1]].w : "";
    const prevEnd = cur ? atoms[cur.atoms[cur.atoms.length - 1]].t1 : 0, gap = cur ? a.t0 - prevEnd : 0;
    if (!cur || cur.closed || gap > 0.9 || bounds.some((b) => b > prevEnd - 0.05 && b <= a.t0 + 0.05)) { cur = { id: lines.length, atoms: [], closed: false }; lines.push(cur); }
    cur.atoms.push(a.id);
    if (/[.?!]["')]?$/.test(lastWord)) cur.closed = true;
  }
  return lines.map((l) => ({ id: l.id, atoms: l.atoms, t0: atoms[l.atoms[0]].t0, t1: atoms[l.atoms[l.atoms.length - 1]].t1 }));
}

// ---------------------------------------------------------------- splits made by hand (the razor)

/** PURE. The user's split points (raw seconds) as a clean list: numbers, in order, none closer than 80 ms to another. */
export function cleanSplits(splits, total = Infinity) {
  if (!Array.isArray(splits)) return [];
  const out = [];
  for (const t of splits.filter((v) => typeof v === "number" && Number.isFinite(v) && v > 0 && v < total).sort((a, b) => a - b).slice(0, 2000)) if (!out.length || t - out[out.length - 1] >= 0.08) out.push(+t.toFixed(3));
  return out;
}

/**
 * PURE. The phrases as the edit uses them: every phrase a split point falls inside becomes two (or more) phrases, numbered
 * again in filmed order. The automatic marks (cut, check) were worked out on the phrases as heard and are carried over, so
 * splitting never changes what the app cut by itself. With no split inside any phrase, the very same lists are returned.
 * Each word goes to the piece its middle falls in.
 */
export function applySplits(atoms, words, splits) {
  const cuts = cleanSplits(splits), inside = (a) => cuts.filter((t) => t > a.t0 + 0.05 && t < a.t1 - 0.05);
  if (!cuts.length || !atoms.some((a) => inside(a).length)) return { atoms, words, split: false };
  const out = [], first = [], count = [];
  for (const a of atoms) {
    const edges = [a.t0, ...inside(a), a.t1];
    first[a.id] = out.length; count[a.id] = edges.length - 1;
    for (let k = 0; k < edges.length - 1; k++) out.push({ ...a, id: out.length, t0: edges[k], t1: edges[k + 1], base: a.id, piece: k, words: [], text: "", flag: k === 0 ? a.flag ?? null : null, maybe: null });
  }
  const W = words.map((w) => ({ ...w }));
  W.forEach((w, wi) => {
    const b = w.atom; if (first[b] == null) return;
    const mid = (w.t0 + w.t1) / 2; let k = first[b];
    while (k < first[b] + count[b] - 1 && mid >= out[k].t1) k++;
    w.atom = k; out[k].words.push(wi);
  });
  for (const p of out) p.text = p.words.map((wi) => W[wi].w).join(" ");
  for (const a of atoms) if (a.maybe && a.maybe.length) out[first[a.id]].maybe = a.maybe.flatMap((id) => (first[id] == null ? [] : Array.from({ length: count[id] }, (_, k) => first[id] + k)));
  return { atoms: out, words: W, split: true };
}

/**
 * PURE. Where a split asked for at raw moment `t` really goes, or null when there is nothing to split there.
 * Inside a phrase (more than 50 ms from its edges): exactly there. In the pause between two phrases of one part, or within
 * 50 ms of a phrase edge: in that pause. In the quiet before the first or after the last phrase of a part: nowhere (trim instead).
 */
export function snapSplit(atoms, edit, t) {
  const fps = edit.fps, seg = edit.segments.find((s) => t > s.f0 / fps + 0.02 && t < s.f1 / fps - 0.02);
  if (!seg) return null;
  for (let k = 0; k < seg.atoms.length; k++) {
    const a = atoms[seg.atoms[k]], next = k + 1 < seg.atoms.length ? atoms[seg.atoms[k + 1]] : null;
    if (t > a.t0 + 0.05 && t < a.t1 - 0.05) return +t.toFixed(3);
    if (next && t >= a.t1 - 0.05 && t <= next.t0 + 0.05) return +Math.min(next.t0, Math.max(a.t1, t)).toFixed(3);
  }
  return null;
}

/**
 * PURE. A split renumbers the phrases, so every choice that names a phrase by its number is carried over to the new
 * numbers by where the phrase sits in the footage: a choice on a phrase that was split goes to both halves.
 * choices: { lines, order, trim }. Returns the same three, renumbered.
 */
export function renumberChoices(oldAtoms, newAtoms, { lines = {}, order = null, trim = {}, speed = {}, mute = {} } = {}) {
  const map = []; let j = 0;
  for (const o of oldAtoms) {
    const ids = []; while (j < newAtoms.length && (newAtoms[j].t0 + newAtoms[j].t1) / 2 <= o.t1 + 1e-6) { if ((newAtoms[j].t0 + newAtoms[j].t1) / 2 >= o.t0 - 1e-6) ids.push(j); j++; }
    map[o.id] = ids;
  }
  const out = { lines: {}, order: null, trim: {}, speed: {}, mute: {} };
  for (const [k, v] of Object.entries(lines)) for (const id of map[k] || []) out.lines[id] = v;
  for (const [k, v] of Object.entries(speed)) for (const id of map[k] || []) out.speed[id] = v;
  for (const [k, v] of Object.entries(mute)) for (const id of map[k] || []) out.mute[id] = v;
  const full = playOrder(order, oldAtoms.length);
  if (full) out.order = full.flatMap((id) => map[id] || []);
  for (const [k, v] of Object.entries(trim)) {
    const ids = map[k] || []; if (!ids.length || !Array.isArray(v)) continue;
    const a = ids[0], b = ids[ids.length - 1];
    if (v[0]) out.trim[a] = [v[0], (out.trim[a] || [0, 0])[1]];
    if (v[1]) out.trim[b] = [(out.trim[b] || [0, 0])[0], v[1]];
  }
  return out;
}

// ---------------------------------------------------------------- the order the phrases play in

/**
 * PURE. The order the user gave the phrases (a list of phrase ids, first to last), made to fit `n` phrases, or null when
 * there is none, it is the order they were filmed in, or it cannot be used. A list made before more footage was added is
 * shorter than n: the newer phrases follow it, in the order they were filmed.
 */
export function playOrder(order, n) {
  if (!Array.isArray(order) || !order.length || order.length > n) return null;
  const m = order.length, seen = new Uint8Array(m); let moved = false;
  for (let i = 0; i < m; i++) { const v = order[i]; if (!Number.isInteger(v) || v < 0 || v >= m || seen[v]) return null; seen[v] = 1; if (v !== i) moved = true; }
  if (!moved) return null;
  if (m === n) return order;
  const full = order.slice(); for (let i = m; i < n; i++) full.push(i);
  return full;
}

/**
 * PURE. Move some phrases (ids) so they play just before phrase `before` (null = at the very end). The moved phrases keep
 * the order they had among themselves. Returns the whole new order, a list of all n ids.
 */
export function moveInOrder(order, n, ids, before = null) {
  const cur = playOrder(order, n) || Array.from({ length: n }, (_, i) => i), pick = new Set(ids);
  const rest = cur.filter((i) => !pick.has(i)), moved = cur.filter((i) => pick.has(i));
  const at = before == null ? rest.length : rest.indexOf(before);
  if (at < 0 || !moved.length) return cur;                 // "before" is one of the moved phrases, or nothing to move: leave it
  rest.splice(at, 0, ...moved);
  return rest;
}

// ---------------------------------------------------------------- the edit (kept segments)

export const PACING = {
  tight:   { keepPause: 0.30, lead: 0.07, tail: 0.11, endTail: 0.22 },   // a fast reel pace
  natural: { keepPause: 0.55, lead: 0.12, tail: 0.18, endTail: 0.35 },
};

/**
 * From atoms + decisions to the kept segments (in output frames of the raw sequence) and the list of cuts.
 * Every cut point sits in silence: at most `lead` before a voice onset and `tail` after a voice offset,
 * and never past the middle of the gap to the neighbouring sound.
 */
export function buildEdit(atoms, words, opts) {
  const fps = opts.fps, total = opts.total, P = PACING[opts.pacing] ?? PACING.tight, decisions = opts.decisions ?? {};
  const bounds = opts.bounds ?? [];                       // clip boundaries in raw seconds: a segment never spans two clips
  const order = playOrder(opts.order, atoms.length);      // null = the order they were filmed in
  const splits = cleanSplits(opts.splits), trim = opts.trim && typeof opts.trim === "object" ? opts.trim : {};
  const edge = (v, side) => Array.isArray(v) && typeof v[side] === "number" && Number.isFinite(v[side]) && v[side] !== 0;
  // set by hand on phrases: a speed (0.5 to 2, 1 = as filmed) and "voice off". Phrases that differ in either are never one part.
  const speedOf = opts.speed && typeof opts.speed === "object" ? opts.speed : {}, muteOf = opts.mute && typeof opts.mute === "object" ? opts.mute : {};
  const sp = (a) => cleanSpeed(speedOf[a.id]), mu = (a) => muteOf[a.id] === true;
  const kept = (order ? order.map((i) => atoms[i]) : atoms).filter((a) => isKept(a, decisions));
  const F = (t) => Math.round(t * fps);
  const spans = [];
  for (const a of kept) {
    const prev = atoms[a.id - 1], next = atoms[a.id + 1];
    const roomBefore = prev ? (a.t0 - prev.t1) / 2 : a.t0;
    const roomAfter = next ? (next.t0 - a.t1) / 2 : total - a.t1;
    const s = { t0: a.t0 - Math.min(P.lead, Math.max(0, roomBefore)), t1: a.t1 + Math.min(P.tail, Math.max(0, roomAfter)), atoms: [a.id] };
    const last = spans[spans.length - 1];
    const lastAtom = last ? atoms[last.atoms[last.atoms.length - 1]] : null;
    const adjacent = lastAtom && lastAtom.id === a.id - 1;                       // nothing cut between them
    const crossesClip = last && bounds.some((b) => b > lastAtom.t1 && b <= a.t0);
    const joins = last && adjacent && !crossesClip && a.t0 - lastAtom.t1 <= P.keepPause;                            // one part, unless an edge was made here by hand
    const splitAt = joins && splits.length ? splits.find((t) => t > lastAtom.t0 + 1e-6 && t <= a.t0 + 1e-6) : undefined;   // the user split here
    const handEdge = joins && (edge(trim[a.id], 0) || edge(trim[lastAtom.id], 1));                               // or trimmed an edge here
    const differs = joins && (sp(a) !== sp(lastAtom) || mu(a) !== mu(lastAtom));                                 // or gave the two a different speed or voice
    if (joins && splitAt === undefined && !handEdge && !differs) { last.t1 = s.t1; last.atoms.push(a.id); }
    else {
      // a split in the pause between two phrases: both new edges sit exactly on it, so no frame of the pause is lost.
      // The same where only the speed or the voice changes: the two parts meet in the middle of the pause.
      if (splitAt !== undefined) { const t = Math.min(a.t0, Math.max(lastAtom.t1, splitAt)); last.t1 = t; s.t0 = t; s.soft = true; }
      else if (differs) { const t = (lastAtom.t1 + a.t0) / 2; last.t1 = t; s.t0 = t; s.soft = true; }
      spans.push(s);
    }
  }
  if (spans.length) {
    const end = spans[spans.length - 1], a = atoms[end.atoms.at(-1)], after = atoms[a.id + 1];
    // the last part breathes out a little longer. When parts were moved, something else was filmed straight after it
    // (a phrase that plays elsewhere, or a sound that was cut): the tail stops half way to it.
    if (!edge(trim[a.id], 1)) end.t1 = Math.max(end.t1, Math.min(total, a.t1 + P.endTail, order && after ? (a.t1 + after.t0) / 2 : total));
  }
  // edges moved by hand: a positive number takes that much off the start or the end of a part, a negative one opens it up.
  // A part can lose all but a moment of its first or last phrase, and can open up by 3 seconds at most, never into another
  // kept phrase and never into another clip.
  let trimmed = false; const trimApplied = {};
  for (const s of spans) {
    const A0 = atoms[s.atoms[0]], A1 = atoms[s.atoms[s.atoms.length - 1]];
    const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
    const ti = num((trim[A0.id] || [])[0]), to = num((trim[A1.id] || [])[1]);
    if (!ti && !to) continue;
    let lo = Math.max(0, s.t0 - 3), hi = Math.min(total, s.t1 + 3);
    for (let p = A0.id - 1; p >= 0 && atoms[p].t1 > lo; p--) if (isKept(atoms[p], decisions)) { lo = Math.max(lo, atoms[p].t1); break; }
    for (let p = A1.id + 1; p < atoms.length && atoms[p].t0 < hi; p++) if (isKept(atoms[p], decisions)) { hi = Math.min(hi, atoms[p].t0); break; }
    for (const b of bounds) { if (b <= A0.t0 + 1e-6) lo = Math.max(lo, b); if (b >= A1.t1 - 1e-6) hi = Math.min(hi, b); }
    const was0 = s.t0, was1 = s.t1;
    if (ti) s.t0 = Math.max(Math.min(lo, s.t0), Math.min(s.t0 + ti, A0.t1 - 0.1));
    if (to) s.t1 = Math.min(Math.max(hi, s.t1), Math.max(s.t1 - to, A1.t0 + 0.1));
    if (s.t1 - s.t0 < 0.12) s.t1 = Math.min(s.t0 + 0.12, Math.max(hi, was1));
    // what the trim really came to (a drag past the limit is not remembered as more than it did)
    trimApplied[A0.id] = [+(s.t0 - was0).toFixed(3), (trimApplied[A0.id] || [0, 0])[1]];
    trimApplied[A1.id] = [(trimApplied[A1.id] || [0, 0])[0], +(was1 - s.t1).toFixed(3)];
    trimmed = true;
  }
  // frames. Two kept parts never share a frame of footage: that is settled in the order they were filmed, whatever order they play in.
  const cand = spans.map((s) => { const f0 = Math.max(0, F(s.t0)); return { f0, f1: Math.min(F(total), Math.max(F(s.t1), f0 + 2)), atoms: s.atoms, soft: !!s.soft }; });
  const filmed = order || trimmed ? [...cand].sort((x, y) => x.f0 - y.f0) : cand;
  let lastF1 = null;
  for (const c of filmed) {
    if (lastF1 != null && c.f0 < lastF1) c.f0 = lastF1;
    if (c.f1 - c.f0 < 2) { c.drop = true; continue; }
    lastF1 = c.f1;
  }
  const live = cand.filter((c) => !c.drop), segments = live.map((c) => ({ f0: c.f0, f1: c.f1, atoms: c.atoms }));
  // speed and voice are written on a part only when they were set, so an edit without them is unchanged
  const marks = segments.map((s) => { const a = atoms[s.atoms[0]]; return [sp(a), mu(a)]; });
  // an edge made by a split, or by a change of speed or voice, is no jump cut while the two parts still play one after the
  // other and still touch in the footage: it is one unbroken picture
  const unbroken = (i) => i > 0 && live[i].soft && segments[i - 1].f1 === segments[i].f0 && segments[i - 1].atoms[segments[i - 1].atoms.length - 1] === segments[i].atoms[0] - 1;
  const inFilmOrder = order ? [...segments].sort((x, y) => x.f0 - y.f0) : segments;
  // jump cuts get an alternating punch-in so the picture does not twitch
  // (two halves of a split that still play one after the other are one unbroken picture: the punch-in does not change between them)
  let jump = 0;
  segments.forEach((s, i) => { if (i > 0 && !unbroken(i)) jump++; s.zoom = opts.punchIn !== false && jump % 2 === 1 ? 1.07 : 1; });
  segments.forEach((s, i) => { if (marks[i][0] !== 1) s.speed = marks[i][0]; if (marks[i][1]) s.mute = true; });

  // cuts = everything between kept segments, named by what was in there
  const cuts = []; let cursor = 0;
  const describe = (t0, t1, pos) => {
    const inside = atoms.filter((a) => a.t0 < t1 - 0.01 && a.t1 > t0 + 0.01 && !isKept(a, decisions));
    const kinds = [...new Set(inside.map((a) => (decisions[a.id] === "cut" ? "your cut" : a.auto?.kind)).filter(Boolean))];
    const order = ["repeat", "false start", "retake", "your cut", "um", "breath"];
    const kind = order.find((k) => kinds.includes(k)) ?? (pos === "start" ? "lead-in" : pos === "end" ? "tail" : "dead air");
    return { t0: +t0.toFixed(3), t1: +t1.toFixed(3), kind, atoms: inside.map((a) => a.id) };
  };
  inFilmOrder.forEach((s, i) => {
    const a = cursor / fps, b = s.f0 / fps;
    if (b - a > 0.001) cuts.push(describe(a, b, i === 0 ? "start" : "mid"));
    cursor = s.f1;
  });
  if (total - cursor / fps > 0.02) cuts.push(describe(cursor / fps, total, "end"));

  const frames = segments.reduce((n, s) => n + segFrames(s), 0);
  return { fps, segments, cuts, frames, duration: frames / fps, rawDuration: total, ...(order ? { reordered: true } : {}), ...(trimmed ? { trimmed: true, trimApplied } : {}), ...(splits.length ? { split: true } : {}) };
}

/** Where a raw moment sits in the edit: { e, start, end } (edit seconds; start and end of the part it is in), or null if it was cut. */
export function placeInEdit(segments, fps, t) {
  let acc = 0;
  for (const s of segments) { const a = s.f0 / fps, b = s.f1 / fps, v = s.speed || 1, len = v === 1 ? b - a : segFrames(s) / fps; if (t >= a && t < b) return { e: acc + Math.min(len, (t - a) / v), start: acc, end: acc + len, speed: v }; acc += len; }
  return null;
}
/** A speed set by hand, made safe: 0.5 to 2, in steps of a hundredth; anything else is 1 (as filmed). */
export const cleanSpeed = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0.5 && v <= 2 ? Math.round(v * 100) / 100 : 1);
/** How many frames of the edit a part takes (its footage, faster or slower when a speed was set). */
export const segFrames = (s) => (s.speed && s.speed !== 1 ? Math.max(1, Math.round((s.f1 - s.f0) / s.speed)) : s.f1 - s.f0);
/** A word cut through by hand (a split or a trimmed edge) is in the edit when its middle is. */
export const wordInEdit = (edit, w) => placeInEdit(edit.segments, edit.fps, (w.t0 + w.t1) / 2) != null;

/** raw seconds -> edit seconds (null if that moment was cut). */
export function rawToEdit(segments, fps, t) {
  let acc = 0;
  for (const s of segments) {
    const a = s.f0 / fps, b = s.f1 / fps;
    if (t >= a && t < b) return s.speed && s.speed !== 1 ? acc + Math.min(segFrames(s) / fps, (t - a) / s.speed) : acc + (t - a);
    acc += s.speed && s.speed !== 1 ? segFrames(s) / fps : b - a;
  }
  return null;
}

// ---------------------------------------------------------------- captions

/** Aligns a pasted script to the heard words so captions use the script's spelling. Returns per-word display text. */
export function applyScript(words, script) {
  const sw = (script || "").split(/\s+/).filter(Boolean);
  if (sw.length < 3) return words.map((w) => w.w);
  const a = sw.map(norm), b = words.map((w) => norm(w.w));
  const m = a.length, n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i--) for (let j = n - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out = words.map((w) => w.w);
  let i = 0, j = 0, pi = -1, pj = -1;
  const fill = (i0, i1, j0, j1) => { if (i1 - i0 === j1 - j0) for (let k = 0; k < i1 - i0; k++) out[j0 + k] = sw[i0 + k]; };  // same count between anchors: trust the script
  while (i < m && j < n) {
    if (a[i] === b[j]) { fill(pi + 1, i, pj + 1, j); out[j] = sw[i]; pi = i; pj = j; i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) i++; else j++;
  }
  return out;
}

/**
 * TikTok chunks of 2 to 4 words, split at punctuation, timed in output frames of the EDIT.
 * A chunk starts on its first word's voice onset and holds until the next chunk (or a beat after its last word).
 */
export function buildCaptions(atoms, words, edit, opts = {}) {
  const fps = edit.fps, fixes = opts.wordFixes ?? {}, decisions = opts.decisions ?? {};
  const display = opts.script ? applyScript(words, opts.script) : words.map((w) => w.w);
  const fix = (s) => { const k = norm(s); const f = fixes[k]; return f ? s.replace(/[\p{L}\p{N}']+/u, f) : s; };
  const hide = new Set(Array.isArray(opts.hide) ? opts.hide : []);   // words whose caption the user deleted
  // words the user typed over what was heard: heard word number -> the text to show there ("" = nothing)
  const typed = opts.text && typeof opts.text === "object" ? opts.text : {}, anyTyped = Object.keys(typed).length > 0;
  const over = (wi) => (anyTyped && typeof typed[wi] === "string" ? typed[wi].split(/\s+/).filter(Boolean) : undefined);
  const live = [];
  for (const a of atoms) {
    if (!isKept(a, decisions)) continue;
    for (const wi of a.words) {
      let e0, e1;
      if (edit.trimmed || edit.split) {
        // edges were made by hand and may run through a word: it is shown when its middle is in the edit, and timed inside the part its middle is in
        const mid = (words[wi].t0 + words[wi].t1) / 2, p = placeInEdit(edit.segments, fps, mid);
        if (!p) continue;
        e0 = Math.max(p.start, p.e - (mid - words[wi].t0) / p.speed); e1 = Math.min(p.end, p.e + (words[wi].t1 - mid) / p.speed);
      } else {
        e0 = rawToEdit(edit.segments, fps, words[wi].t0 + 0.001); e1 = rawToEdit(edit.segments, fps, Math.max(words[wi].t0 + 0.002, words[wi].t1 - 0.001));
      }
      if (e0 == null) continue;
      const seg = edit.segments.findIndex((sg) => sg.atoms.includes(a.id));
      const ov = over(wi);
      live.push({ text: fix(display[wi]), raw: display[wi], e0, e1: e1 ?? e0 + 0.3, atom: a.id, seg, wi, ...(hide.has(wi) ? { gone: true } : {}), ...(ov ? { over: ov } : {}) });
    }
  }
  if (edit.reordered) live.sort((x, y) => x.e0 - y.e0);              // parts were moved: the words go in the order they are heard
  // phrases end at punctuation or when the speaker stops (a new segment)
  const phrases = []; let cur = [];
  live.forEach((w, i) => {
    cur.push(w);
    const next = live[i + 1];
    const gap = next ? next.e0 - w.e1 : 9;
    if (/[,.!?;:]["')]?$/.test(w.text) || gap > 0.25 || !next || next.seg !== w.seg) { phrases.push(cur); cur = []; }
  });
  const max = opts.maxWords ?? 4;
  const chunks = [];
  for (const ph of phrases) {
    const n = ph.length;
    if (n <= max) { chunks.push(ph); continue; }
    const parts = Math.ceil(n / max), size = Math.ceil(n / parts), out = [];
    for (let i = 0; i < n; i += size) out.push(ph.slice(i, i + size));
    if (out.length > 1 && out[out.length - 1].length === 1) out[out.length - 2].push(...out.pop());
    chunks.push(...out);
  }
  const clean = (s) => s.replace(/[,.;:!?]+(["')]?)$/, "$1");
  const caps = chunks.map((all) => {
    // a caption whose words were all deleted stays here as an empty one until the timing is done (it is dropped at the end)
    // (the captions are still cut up by the words that were heard, so typing over one never moves its neighbours)
    const kept = hide.size || anyTyped ? all.filter((w) => !w.gone) : all;
    const c = anyTyped ? kept.filter((w) => !(w.over && !w.over.length)) : kept;
    // where the user can type: every word of this caption that was not deleted, with the text it would show untouched
    const slots = all.filter((w) => !w.gone).map((w) => ({ wi: w.wi, base: clean(w.text), key: norm(w.raw), ...(w.over ? { typed: true } : {}) }));
    if (!c.length) { const none = { text: "", f0: Math.round(all[0].e0 * fps), f1: Math.round(all[all.length - 1].e1 * fps), words: [{ w: "", f: Math.round(all[0].e0 * fps) }] }; Object.defineProperty(none, "slots", { value: slots, enumerable: false }); return none; }
    // typed words share the time of the heard word they replace, in equal steps
    const shown = c.flatMap((w) => (w.over ? w.over.map((t, k) => ({ w: t, f: Math.round((w.e0 + ((w.e1 - w.e0) * k) / w.over.length) * fps) })) : [{ w: clean(w.text), f: Math.round(w.e0 * fps) }]));
    // a caption with typed words keeps the place of its heard words (also the ones typed away), so its neighbours never move
    const span = c.some((w) => w.over) || c.length < kept.length ? kept : c;
    const cap = { text: shown.map((w) => w.w).join(" "), f0: Math.round(span[0].e0 * fps), f1: Math.round(span[span.length - 1].e1 * fps), words: shown };
    if (span === kept && anyTyped && (c.some((w) => w.over) || c.length < kept.length)) Object.defineProperty(cap, "typed", { value: true, enumerable: false });
    // which heard words it holds (not part of the caption itself: it is not written to files and does not count in the export's fingerprint)
    Object.defineProperty(cap, "wi", { value: c.map((w) => w.wi), enumerable: false });
    Object.defineProperty(cap, "slots", { value: slots, enumerable: false });
    return cap;
  });
  const hold = Math.round(fps * 0.35);
  caps.forEach((c, i) => {
    const next = caps[i + 1];
    c.words[0].f = c.f0;
    c.f1 = next ? (next.f0 - c.f1 <= Math.round(fps * 0.6) ? next.f0 : c.f1 + hold) : Math.min(edit.frames, c.f1 + hold);
    if (c.f1 <= c.f0 + 2) c.f1 = next ? next.f0 : c.f0 + hold;
    // typed words: each one gets its moment on screen (a few frames at least), in order, inside its caption
    if (c.typed && c.words.length > 1) {
      const n = c.words.length, step = Math.max(1, Math.min(Math.round(fps * 0.16), Math.floor((c.f1 - c.f0) / n)));
      for (let k = 1; k < n; k++) c.words[k].f = Math.max(c.words[k].f, c.words[k - 1].f + step);
      for (let k = n - 1; k > 0; k--) c.words[k].f = Math.min(c.words[k].f, c.f1 - step * (n - k));
      for (let k = 1; k < n; k++) c.words[k].f = Math.max(c.words[k].f, c.words[k - 1].f);       // more words than frames: never before the caption, never backwards
    }
  });
  return caps.filter((c) => c.text.trim() && c.f1 > c.f0);
}

/**
 * The words someone typed for a caption, laid over the words that were heard there: one list of typed words per heard
 * word. Words that did not change stay on the word they were heard on; what was typed between them shares the heard
 * words in between (so each typed word still shows while its part of the sentence is being said).
 */
export function spreadWords(heard, typed) {
  const m = heard.length, n = typed.length, out = heard.map(() => []);
  if (!m) return out;
  const same = (w) => w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, "");      // any script, not only a to z
  const a = heard.map(same), b = typed.map(same);
  const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i--) for (let j = n - 1; j >= 0; j--) dp[i][j] = a[i] && a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const between = (i0, i1, j0, j1) => {                    // heard words i0..i1 and typed words j0..j1 that have no match
    const hs = i1 - i0, ts = j1 - j0;
    if (!ts) return;
    if (hs) { for (let k = 0; k < ts; k++) out[i0 + Math.floor((k * hs) / ts)].push(typed[j0 + k]); return; }
    // nothing was heard there: they go after the word before, or in front of the very first one
    if (i0 > 0) out[i0 - 1].push(...typed.slice(j0, j1)); else out[0].unshift(...typed.slice(j0, j1));
  };
  let i = 0, j = 0, pi = 0, pj = 0;
  while (i < m && j < n) {
    if (a[i] && a[i] === b[j]) { between(pi, i, pj, j); out[i].push(typed[j]); i++; j++; pi = i; pj = j; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) i++; else j++;
  }
  between(pi, m, pj, n);
  return out;
}

/** The kept phrases in the order they are heard in the edit, each with its place in it: [{ a, e0, e1 }] (edit seconds). */
export function keptInPlayOrder(atoms, decisions, edit) {
  const out = [];
  for (const a of atoms) {
    if (!isKept(a, decisions)) continue;
    let e0 = rawToEdit(edit.segments, edit.fps, a.t0 + 0.001), e1 = rawToEdit(edit.segments, edit.fps, a.t1 - 0.001);
    // moved or hand-cut parts: a phrase with an edge trimmed off still has its place, the stretch of it that is in the edit
    if ((edit.reordered || edit.trimmed || edit.split) && (e0 == null || e1 == null)) {
      let p = null; for (const t of [(a.t0 + a.t1) / 2, a.t0 + 0.05, a.t1 - 0.05]) { p = placeInEdit(edit.segments, edit.fps, t); if (p) { e0 ??= Math.max(p.start, p.e - (t - a.t0) / p.speed); e1 ??= Math.min(p.end, p.e + (a.t1 - t) / p.speed); break; } }
    }
    if (e0 != null && e1 != null) out.push({ a, e0, e1 });
  }
  return edit.reordered ? out.sort((x, y) => x.e0 - y.e0) : out;
}

export function toSrt(caps, fps) {
  const ts = (f) => { const t = f / fps, h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = Math.floor(t % 60), ms = Math.round((t - Math.floor(t)) * 1000); return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(ms).padStart(3, "0")}`; };
  return caps.map((c, i) => `${i + 1}\n${ts(c.f0)} --> ${ts(c.f1)}\n${c.text}\n`).join("\n");
}

/** Summary numbers for the top bar and the plan panel. */
export function summarise(atoms, edit, decisions = {}) {
  const count = (k) => edit.cuts.filter((c) => c.kind === k).length;
  return {
    raw: edit.rawDuration, edit: edit.duration, saved: edit.rawDuration - edit.duration,
    deadAir: count("dead air") + count("lead-in") + count("tail"),
    repeats: count("repeat"), falseStarts: count("false start"), retakes: count("retake"), ums: count("um") + count("breath"),
    yours: Object.keys(decisions).length, flags: atoms.filter((a) => a.flag && isKept(a, decisions)).length,
  };
}
