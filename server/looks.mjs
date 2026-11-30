// Looks: camera makers' colour files (".cube" 3D LUTs) that turn flat "log" footage into normal colour.
// The app ships none. Each maker licenses its own files, so the user downloads them and adds them here; they live in the
// user's own library folder, never in a project and never in the app's code. This file keeps that library, checks every
// file before it is trusted, and works out which camera a clip came from so the right look can be picked without asking.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

export const LOOKS_DIR = process.env.EDITH_LOOKS_DIR || path.join(os.homedir(), "Library/Application Support/Edith edit/looks");
export const MAX_LOOK_BYTES = 64 * 1024 * 1024;
/** A look's file name: letters, numbers, spaces and a few marks, ending in .cube. Nothing that could be a path or a filter. */
export const LOOK_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._()+-]{0,118}\.cube$/;

const MAKERS = [
  ["dji", /\bdji\b|d-?log/],
  ["insta360", /insta ?360|i-?log/],
  ["sony", /\bsony\b|s-?log|s-?gamut|s709/],
  ["apple", /\bapple\b|iphone/],
  ["gopro", /gopro|gp-?log/],
  ["canon", /\bcanon\b|c-?log/],
  ["panasonic", /panasonic|lumix|v-?log/],
  ["fujifilm", /fuji|f-?log/],
];
const NAMES = { dji: "DJI", insta360: "Insta360", sony: "Sony", apple: "iPhone", gopro: "GoPro", canon: "Canon", panasonic: "Panasonic", fujifilm: "Fujifilm" };
export const makerName = (m) => NAMES[m] || null;
const makerOfName = (name) => { const n = name.toLowerCase(); for (const [m, re] of MAKERS) if (re.test(n)) return m; return null; };

/**
 * PURE. Is this text a plain 3D LUT? Only comments, a title, the size, the two range lines and rows of three numbers
 * are allowed, and the number of rows must be exactly size x size x size. Returns { ok, size, reason }.
 */
export function checkCube(text) {
  const lines = String(text).split(/\r\n|\r|\n/);
  let size = 0, rows = 0;
  const num = "[-+]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][-+]?\\d+)?", row = new RegExp(`^${num}[ \\t]+${num}[ \\t]+${num}$`);
  for (const raw of lines) {
    const l = raw.trim();
    if (!l || l.startsWith("#")) continue;
    if (/^TITLE\b/i.test(l)) { if (l.length > 300) return { ok: false, size: 0, reason: "its title line is too long" }; continue; }
    if (/^(DOMAIN_MIN|DOMAIN_MAX|LUT_3D_INPUT_RANGE)\b/i.test(l)) { if (!new RegExp(`^[A-Z_3D]+([ \\t]+${num}){2,3}$`, "i").test(l)) return { ok: false, size: 0, reason: "a range line is not numbers" }; continue; }
    const m = l.match(/^LUT_3D_SIZE[ \t]+(\d{1,3})$/i);
    if (m) { if (size) return { ok: false, size: 0, reason: "it gives its size twice" }; size = Number(m[1]); continue; }
    if (/^LUT_1D_SIZE\b/i.test(l)) return { ok: false, size: 0, reason: "it is a 1D LUT; Edith needs a 3D one" };
    if (!row.test(l)) return { ok: false, size: 0, reason: "it has a line that is not part of a LUT" };
    rows++;
  }
  if (size < 2 || size > 129) return { ok: false, size: 0, reason: "it does not say its size (LUT_3D_SIZE), or the size is out of range" };
  if (rows !== size ** 3) return { ok: false, size, reason: `it should have ${size ** 3} rows of numbers and has ${rows}` };
  return { ok: true, size, reason: "" };
}

let cache = null, cachedAt = 0;
/** The looks in the library: [{ name, label, maker }]. Only plain files with a safe name; anything else is ignored. */
export function listLooks() {
  if (cache && Date.now() - cachedAt < 1500) return cache;
  let names = []; try { names = fs.readdirSync(LOOKS_DIR); } catch {}
  const out = [];
  for (const name of names.sort((a, b) => a.localeCompare(b))) {
    if (!LOOK_NAME.test(name)) continue;
    try { const st = fs.lstatSync(path.join(LOOKS_DIR, name)); if (!st.isFile() || st.size > MAX_LOOK_BYTES || st.size < 20) continue; } catch { continue; }
    out.push({ name, label: name.replace(/\.cube$/i, ""), maker: makerOfName(name) });
    if (out.length >= 200) break;
  }
  cache = out; cachedAt = Date.now();
  return out;
}
export const hasLook = (name) => typeof name === "string" && listLooks().some((l) => l.name === name);

/** Add a look to the library. The bytes are checked first; what is saved is the checked text with plain line ends. */
export function saveLook(fileName, buffer) {
  const clean = String(fileName || "").normalize("NFC").replace(/[^A-Za-z0-9 ._()+-]/g, " ").replace(/\s+/g, " ").trim().replace(/^[^A-Za-z0-9]+/, "").slice(0, 119);
  const name = /\.cube$/i.test(clean) ? clean.replace(/\.cube$/i, ".cube") : "";
  if (!name || !LOOK_NAME.test(name)) throw new Error("A look file must be a .cube file with a plain name.");
  if (buffer.length > MAX_LOOK_BYTES) throw new Error("That look file is too big (the limit is 64 MB).");
  if (buffer.includes(0)) throw new Error(`${name} is not a text LUT file.`);
  const text = buffer.toString("utf8"), check = checkCube(text);
  if (!check.ok) throw new Error(`${name} cannot be used: ${check.reason}.`);
  fs.mkdirSync(LOOKS_DIR, { recursive: true });
  if (listLooks().length >= 200 && !hasLook(name)) throw new Error("The looks library already holds 200 files. Remove some first.");
  const dest = path.join(LOOKS_DIR, name), tmp = `${dest}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, text.split(/\r\n|\r|\n/).join("\n"));
  fs.renameSync(tmp, dest);
  cache = null;
  return { name, size: check.size };
}

/**
 * The ffmpeg filter that applies one look. The path goes inside quotes, so the only thing that could break out is a
 * quote or a backslash; a library folder with one of those in its path (rare) is served from a plain temporary copy.
 * `untagged`: the clip does not say which colour matrix it uses, so HD's standard one is stated before the look reads it.
 */
export function lookPart(name, { untagged = false } = {}) {
  if (!hasLook(name)) return "";
  let file = path.join(LOOKS_DIR, name);
  if (!/^[A-Za-z0-9 _.()+\/-]+$/.test(file)) {
    const copy = path.join(os.tmpdir(), `edith-look-${crypto.createHash("sha1").update(file).digest("hex").slice(0, 16)}.cube`);
    try { if (!fs.existsSync(copy) || fs.statSync(copy).mtimeMs < fs.statSync(file).mtimeMs) fs.copyFileSync(file, copy); } catch { return ""; }
    file = copy;
    if (!/^[A-Za-z0-9 _.()+\/-]+$/.test(file)) return "";
  }
  return `${untagged ? "setparams=colorspace=bt709," : ""}lut3d=file='${file}':interp=tetrahedral`;
}

/**
 * PURE. Which camera made this clip, from what the file says about itself. hints: { tags, handlers, name, brand, transfer, primaries }.
 * Returns { maker, model, hdr }. maker is null when nothing in the file gives it away.
 * Checked on real DJI Osmo Pocket 3 files. The Sony, iPhone and Insta360 rules follow those makers' usual file marks
 * and have not been checked on real footage yet.
 */
export function cameraOf({ tags = {}, handlers = [], name = "", brand = "", transfer = null } = {}) {
  const t = Object.fromEntries(Object.entries(tags || {}).map(([k, v]) => [String(k).toLowerCase(), String(v).slice(0, 200)]));
  const said = [t.make, t["com.apple.quicktime.make"], t.model, t["com.apple.quicktime.model"], t.encoder, t.comment, t["com.android.manufacturer"], t.artist, brand].filter(Boolean).join(" | ").toLowerCase();
  const hs = (handlers || []).map((h) => String(h).toLowerCase()), file = String(name).toLowerCase();
  let maker = null;
  if (/\bdji\b/.test(said) || hs.some((h) => /^cam (meta|dbgi|audi)/.test(h) || /\bdji\b/.test(h)) || /^dji[_-]/.test(file)) maker = "dji";
  else if (/insta ?360/.test(said) || hs.some((h) => /insta ?360/.test(h)) || /\.insv$/.test(file)) maker = "insta360";
  else if (/\bsony\b|xavc|\bilce-|\bilme-|\bzv-e/.test(said) || hs.some((h) => /\bsony\b|rtmd/.test(h))) maker = "sony";
  else if (/\bapple\b|iphone/.test(said)) maker = "apple";
  else if (/gopro/.test(said) || hs.some((h) => /gopro/.test(h))) maker = "gopro";
  const model = (t.model || t["com.apple.quicktime.model"] || "").slice(0, 60) || null;
  return { maker, model, hdr: transfer === "arib-std-b67" || transfer === "smpte2084" };
}

/** PURE. The look in the library that fits this camera, or null. A look whose name carries the camera's model wins. */
export function matchLook(camera, looks = listLooks()) {
  if (!camera || !camera.maker) return null;
  const fits = looks.filter((l) => l.maker === camera.maker);
  if (!fits.length) return null;
  const words = String(camera.model || "").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 2);
  const score = (l) => words.filter((w) => l.name.toLowerCase().includes(w)).length;
  return fits.sort((a, b) => score(b) - score(a) || a.name.localeCompare(b.name))[0].name;
}
