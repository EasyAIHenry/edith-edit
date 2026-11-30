// One open project = one Session. It runs the edit step by step and tells the window what is happening as it happens.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import * as A from "./analysis.mjs";
import { hear } from "./listen.mjs";
import { transcribe } from "./whisper.mjs";
import { probe, outputFps, readVoice, makeProxy, makeFilmstrip, measureLoudness, renderCut, inspectExport, encoders, FFMPEG, fit, soundAudit, audioInfo, readEffect, noiseAudit } from "./media.mjs";
import * as Snd from "./sound.mjs";
import { renderCaptionFrames, findBrowser } from "./capframes.mjs";
import { findLook, lookFilter, measureFrames, lookStats, findGrade, liftFilter } from "./look.mjs";
import { listLooks, hasLook, lookPart, matchLook, makerName } from "./looks.mjs";
import { P, saveProject, readDecisions, writeDecisions, snapshotDecisions, cleanDecisions, DEFAULTS, exportShape } from "./project.mjs";
import { run, readJson, writeJson, writeText, exists, safeName } from "./util.mjs";

const STEPS = [
  ["organise", "Footage organised"],
  ["listen", "Whole take listened to"],
  ["deadair", "Dead air cut"],
  ["retakes", "Repeats and false starts cut"],
  ["captions", "Captions, word by word"],
  ["sound", "Sound: voice, music, effects"],
  ["export", "Voice levelled and exported"],
  ["checks", "Checked before you see it"],
];
const clock = (t) => { const m = Math.floor(t / 60), s = Math.round(t - m * 60); return `${m}:${String(s).padStart(2, "0")}`; };
export const AUDIO_EXT = new Set([".mp3", ".wav", ".m4a", ".aac", ".aif", ".aiff", ".flac", ".ogg"]);
/** A sound file the user added must be a real file in the project, never a shortcut pointing somewhere else. */
function assertPlainFile(file) { const st = fs.lstatSync(file); if (!st.isFile()) throw new Error(`${path.basename(file)} is not a plain file.`); }
const hash = (s) => crypto.createHash("sha1").update(s).digest("hex");

export class Session extends EventEmitter {
  constructor(project) {
    super();
    this.project = project;
    this.children = new Set();
    this.running = false;
    this.s = {
      steps: STEPS.map(([id, label]) => ({ id, label, status: "wait", detail: "" })),
      total: project.total || 0, fps: project.fps || null, sources: project.sources || [],
      peaks: null, speech: [], heard: [], atoms: [], words: [], lines: [], edit: null, captions: [], stats: null, sound: null,
      proxy: { ready: false, p: 0 }, filmstrip: null, export: { status: "none", p: 0 }, error: null, relistened: 0, model: null,
    };
    this.proxyKey = readJson(P(project.dir, "previews", "proxy.json"), {}).colour || "";      // the colour the saved preview was made with
    this.sweep();
    this.restore();
    this.watch();
    // A project that has not been exported yet picks up a camera look added to the library since. One that has been
    // exported keeps the colour it was exported with until its Colour choice is changed or it is run again.
    if (!(project.exports || []).length && this.s.edit) this.regrade();
  }

  // ---------------------------------------------------------------- state out
  snapshot() {
    const { dir, ...pub } = this.project;
    return { project: { ...pub, folder: dir }, ...this.s, decisions: readDecisions(this.project), running: this.running, looks: listLooks() };
  }
  send(type, set = {}, extra = {}) { Object.assign(this.s, set); this.emit("event", { type, set, ...extra }); }
  step(id, status, detail) {
    const st = this.s.steps.find((x) => x.id === id); if (!st) return;
    st.status = status; if (detail != null) st.detail = detail;
    this.send("step", { steps: this.s.steps }, { id, status });
  }
  fail(e) {
    const active = this.s.steps.find((x) => x.status === "active");
    if (active) { active.status = "error"; active.detail = e.message; }
    this.project.status = "error"; saveProject(this.project);
    this.send("error", { error: e.message, steps: this.s.steps });
  }
  track = (child) => { this.children.add(child); child.on("close", () => this.children.delete(child)); };
  stop() { for (const c of this.children) { try { c.kill("SIGKILL"); } catch {} } fs.unwatchFile(P(this.project.dir, "edit", "decisions.json")); }

  /** Half-made files from a run that was stopped: never leave them looking like finished work. */
  sweep() {
    for (const folder of ["exports", "previews"]) {
      let names = []; try { names = fs.readdirSync(P(this.project.dir, folder)); } catch {}
      for (const n of names) if (/\.part\.mp4$|\.graph\.txt$|\.tmp-\d+$/.test(n)) fs.rmSync(P(this.project.dir, folder, n), { force: true });
    }
    if (this.project.status === "working") { this.project.status = exists(P(this.project.dir, "transcript", "lines.json")) ? "ready" : "new"; saveProject(this.project); }
  }

  // ---------------------------------------------------------------- reopen a project that was already edited
  restore() {
    const dir = this.project.dir;
    const lines = readJson(P(dir, "transcript", "lines.json"));
    if (!lines) return;
    this.s.atoms = lines.atoms; this.s.words = lines.words; this.s.model = lines.model; this.s.relistened = lines.relistened || 0;
    this.s.lines = A.buildLines(this.s.atoms, this.s.words);
    this.s.peaks = readJson(P(dir, "previews", "peaks.json"));
    this.s.proxy = { ready: exists(P(dir, "previews", "proxy.mp4")), p: 1 };
    this.s.filmstrip = readJson(P(dir, "previews", "filmstrip.json"));
    this.rebuild(false);
    for (const st of this.s.steps) if (["organise", "listen", "deadair", "retakes", "captions", "sound"].includes(st.id)) st.status = "done";
    this.describeSteps();
    const last = (this.project.exports || []).at(-1);
    if (last && exists(P(dir, "exports", last.file))) {
      this.s.export = { status: last.editHash === this.editHash() ? "done" : "stale", p: 1, ...last };
      for (const id of ["export", "checks"]) { const st = this.s.steps.find((x) => x.id === id); st.status = "done"; }
      this.describeExport(last);
    }
  }

  // ---------------------------------------------------------------- the run
  async run() {
    if (this.running) return;
    this.running = true; this.s.error = null;
    for (const st of this.s.steps) { st.status = "wait"; st.detail = ""; }
    this.project.status = "working"; saveProject(this.project);
    this.send("start", { steps: this.s.steps, heard: [], atoms: [], words: [], lines: [], edit: null, captions: [], stats: null, export: { status: "none", p: 0 }, error: null });
    try {
      await this.organise();
      this.proxyDone = this.refreshProxy().catch((e) => { if (!this.s.proxy.ready) this.send("proxy", { proxy: { ready: false, p: 0, error: e.message } }); });
      await this.listen();
      this.rebuild(true);
      this.project.status = "ready"; saveProject(this.project);
      await this.export();
    } catch (e) { this.fail(e); }
    finally { this.running = false; this.send("idle", {}); }
  }

  async organise() {
    this.step("organise", "active", "Looking at your clips");
    const good = [];
    for (const src of this.project.sources) {
      if (!exists(src.path)) throw new Error(`Can't find ${src.name}. Was the drive unplugged?`);
      const info = await probe(src.path);
      if (!info.ok) { src.skipped = info.reason; continue; }
      Object.assign(src, info); good.push(src);
      // colour: a few frames are measured to tell flat (log) footage from normal footage. A clip that cannot be measured is left as filmed.
      src.look = await findLook(src.path, info.duration, { onChild: this.track }).catch(() => null);
      delete src.grade;
      this.send("source", { sources: this.project.sources }, { name: src.name });
    }
    if (!good.length) throw new Error("None of these files has video in it.");
    if (good.reduce((n, x) => n + x.duration, 0) > 3 * 3600) throw new Error("That is more than 3 hours of footage. Try it in smaller batches.");
    good.sort((a, b) => String(a.created || a.name).localeCompare(String(b.created || b.name)));     // the order they were filmed
    const fps = outputFps(good[0].fpsStd), fpsNum = fps[0] / fps[1];
    let offset = 0;
    for (const src of good) { src.frames = Math.max(1, Math.floor(src.duration * fpsNum)); src.offset = offset; offset += src.frames; }
    this.project.sources = good; this.project.fps = fps; this.project.total = offset / fpsNum; this.project.totalFrames = offset;
    saveProject(this.project);
    this.s.sources = good; this.s.fps = fps; this.s.total = this.project.total;
    await this.ensureGrades().catch(() => false);              // a camera look, when the library has one for this camera, is measured before the first preview
    this.send("organised", { sources: good, fps, total: this.project.total });
    this.step("organise", "done", this.organiseDetail());
  }
  // said again after every change, because switching Colour changes the last part of it
  organiseDetail() {
    const good = this.project.sources, kept = good.filter((s) => s.stored !== "linked").length;
    return `${good.length} clip${good.length > 1 ? "s" : ""} · ${clock(this.project.total)} · ${kept === good.length ? "in 00 Footage" : kept ? "some linked, some in 00 Footage" : "linked from where they are"}${this.colourNote()}`;
  }

  // ---------------------------------------------------------------- colour
  /**
   * The camera look (a file in the looks library) this clip gets, or "". Colour "look": the one the user chose, on every clip.
   * Colour "auto": only a clip that measured flat, and only when the library has a look for the camera that made it.
   */
  lookNameFor(src, o = this.options()) {
    if (o.colour === "look") return hasLook(o.look) ? o.look : "";
    if (o.colour !== "auto" || !lookFilter(src.look)) return "";      // "fix" = the measured correction only, "off" = nothing
    return matchLook(src.camera) || "";
  }
  // The correction for one clip, built from saved numbers and checked names, never from text in a project file.
  // A camera look is used once it has been measured on this clip (ensureGrades); until then, and for every other flat clip,
  // the measured auto fix. Normal footage on "Auto fix" and everything on "Leave as filmed" gets nothing.
  colourFor(src, o = this.options()) {
    const name = this.lookNameFor(src, o);
    if (name && src.grade && src.grade.look === name) {
      const part = lookPart(name, { untagged: !src.colourSpace });
      if (part) { const lift = liftFilter(src.grade.gamma); return `${part},format=yuv420p10le${lift ? "," + lift : ""}`; }
    }
    return o.colour === "auto" || o.colour === "fix" ? lookFilter(src.look) : "";
  }
  /**
   * Measure each clip through the camera look it is about to get, so the look can be balanced (never darker than filmed).
   * Returns true when something new was measured, which means the colour of the picture has changed.
   */
  async ensureGrades() {
    if (this.grading) return this.grading;
    this.grading = (async () => {
      const o = this.options(); let changed = false;
      for (const src of this.project.sources) {
        if (!exists(src.path)) continue;
        if (src.camera === undefined) { const info = await probe(src.path).catch(() => null); if (info && info.ok) { src.camera = info.camera; src.colourSpace = info.colourSpace; changed = true; } else src.camera = null; }
        const name = this.lookNameFor(src, o);
        if (!name || (src.grade && src.grade.look === name)) continue;
        const part = lookPart(name, { untagged: !src.colourSpace });
        const g = part ? await findGrade(src.path, src.duration, part, { onChild: this.track }).catch(() => null) : null;
        if (g) { src.grade = { look: name, gamma: g.gamma, before: g.before, after: g.after }; changed = true; }
      }
      if (changed) saveProject(this.project);
      return changed;
    })().finally(() => { this.grading = null; });
    return this.grading;
  }
  /** After a change of colour choice or a new look in the library: measure, then show the new colour. */
  regrade() { this.ensureGrades().then((changed) => { if (changed && this.s.edit) this.rebuild(true); }).catch(() => {}); }
  // A short mark that changes whenever the colour of the picture would. It tells a preview or an export made before the change from one made after.
  colourKey() { const o = this.options(), all = this.project.sources.map((s) => this.colourFor(s, o)); return all.some(Boolean) ? hash(all.join("|")) : ""; }
  colourNote() {
    const o = this.options(), src = this.project.sources, n = src.length;
    const looks = [...new Set(src.map((x) => (this.colourFor(x, o).startsWith("lut3d") || this.colourFor(x, o).startsWith("setparams") ? this.lookNameFor(x, o) : "")).filter(Boolean))];
    const cams = [...new Set(src.map((x) => x.camera && makerName(x.camera.maker)).filter(Boolean))];
    const cam = cams.length === 1 ? `${cams[0]} footage · ` : "";
    if (looks.length) return ` · ${cam}look: ${looks.map((l) => l.replace(/\.cube$/i, "")).join(", ")}, brightness balanced`;
    const flat = src.filter((x) => lookFilter(x.look)).length;
    if (!flat) return cam ? ` · ${cam.slice(0, -3)}` : "";
    const which = n === 1 ? "flat (log) colour found" : `flat (log) colour found in ${flat === n ? "every clip" : `${flat} of ${n} clips`}`;
    return ` · ${cam}${which}, ${o.colour === "auto" || o.colour === "fix" ? "it will be corrected" : o.colour === "look" ? "your chosen look is used" : "left as filmed (Colour is set to Leave as filmed)"}`;
  }

  /** Make the preview. Only one is made at a time; if the colour changes meanwhile, it is made again straight after. */
  refreshProxy(keep = false) {
    if (this.proxyBusy) { this.proxyAgain = true; return this.proxyBusy; }
    this.proxyBusy = (async () => {
      try { do { this.proxyAgain = false; await this.buildProxy(keep); keep = true; } while (this.proxyAgain); }
      finally { this.proxyBusy = null; }
    })();
    return this.proxyBusy;
  }
  /** The preview must show the colour the export will have. Called after every change; does nothing when they already agree. */
  syncProxy() {
    if (this.colourKey() === this.proxyKey) return;
    if (this.proxyBusy || exists(P(this.project.dir, "previews", "proxy.mp4"))) this.refreshProxy(true).catch(() => {});
  }

  /** keep: the preview that is already there stays on screen until the new one is ready (used when only the colour changed). */
  async buildProxy(keep = false) {
    const dir = this.project.dir, out = P(dir, "previews", "proxy.mp4");
    const o = this.options(), key = this.colourKey(), was = this.proxyKey, shown = keep && this.s.proxy.ready, v = this.s.proxy.v;
    this.proxyKey = key;
    let last = 0;
    try {
      await makeProxy({ sources: this.project.sources.map((s) => ({ ...s, colour: this.colourFor(s, o) })), fps: this.project.fps, out: out + ".part.mp4", onChild: this.track,
        onProgress: (p) => { if (p - last > 0.03) { last = p; this.send("proxy", { proxy: shown ? { ready: true, p, v, updating: true } : { ready: false, p } }); } } });
    } catch (e) {
      this.proxyKey = was;                                      // the old preview (if any) is still the old colour
      this.send("proxy", { proxy: shown ? { ready: true, p: 1, v } : { ready: false, p: 0, error: e.message } });
      throw e;
    }
    fs.renameSync(out + ".part.mp4", out);
    writeJson(P(dir, "previews", "proxy.json"), { colour: key });
    this.send("proxy", { proxy: { ready: true, p: 1, v: Date.now() } });
    const strip = await makeFilmstrip({ proxy: out, duration: this.project.total, out: P(dir, "previews", "filmstrip.jpg") });
    const meta = { tiles: strip.tiles, every: strip.every, tileW: strip.tileW, tileH: strip.tileH, v: Date.now() };
    writeJson(P(dir, "previews", "filmstrip.json"), meta);
    this.send("filmstrip", { filmstrip: meta });
  }

  async listen() {
    this.step("listen", "active", "Pulling out the voice");
    const { sources, fps } = this.project, fpsNum = fps[0] / fps[1], sr = 16000;
    const totalSamples = Math.round((this.project.totalFrames / fpsNum) * sr);
    const pcm = new Int16Array(totalSamples);
    let any = false;
    for (const src of sources) {
      if (!src.hasAudio) continue;
      const v = await readVoice(src.path);
      const at = Math.round((src.offset / fpsNum) * sr), room = Math.round((src.frames / fpsNum) * sr);
      pcm.set(v.subarray(0, Math.min(v.length, room, totalSamples - at)), at);
      any = true;
    }
    if (!any) throw new Error("These clips have no sound, so there is no voice to cut by.");
    this.step("listen", "active", "Listening to every word");
    const names = [this.project.options.names, this.project.options.goal].filter(Boolean).join(", ");
    const res = await hear({ pcm, sr, dir: P(this.project.dir, "audio"), names, onChild: this.track,
      on: (stage, d) => {
        if (stage === "levels") {
          const pk = A.peaks(d.db, d.stats, 50);
          writeJson(P(this.project.dir, "previews", "peaks.json"), pk);
          this.send("levels", { peaks: pk, speech: d.atoms });
        } else if (stage === "progress") { this.step("listen", "active", `Listening to every word · ${Math.round(d.p * 100)}%`); this.send("scan", {}, { t: d.t }); }
        else if (stage === "heard") { this.s.heard.push(d); this.send("heard", {}, { line: d }); }
        else if (stage === "relisten") this.send("relisten", {}, { line: d });
      } });
    if (res.words.length < 3) throw new Error("I couldn't hear anyone talking in this footage. Edith cuts by the voice, so it needs speech.");
    this.s.atoms = res.atoms; this.s.words = res.words; this.s.model = res.model; this.s.relistened = res.relistened;
    this.s.lines = A.buildLines(res.atoms, res.words);
    writeJson(P(this.project.dir, "transcript", "lines.json"), { model: res.model, relistened: res.relistened, levels: res.stats, atoms: res.atoms, words: res.words });
    this.send("lines", { atoms: res.atoms, words: res.words, lines: this.s.lines, model: res.model, relistened: res.relistened });
    this.step("listen", "done", `${res.words.length} words · ${res.atoms.length} phrases${res.relistened ? ` · ${res.relistened} listened to twice` : ""}`);
  }

  // ---------------------------------------------------------------- the edit (instant, redone on every change)
  options() { return { ...DEFAULTS, ...this.project.options, ...readDecisions(this.project).options }; }
  editHash() {
    if (!this.s.edit) return "";
    const ck = this.colourKey(), o = this.options(), p = this.soundPlan(this.s.edit, o);
    // a project exported before sound existed keeps its hash: the sound only counts once something other than the old default is in play
    const snd = p.music || p.cues.length ? [p.clean, p.music, p.musicLevel, p.cues.length, p.own.whoosh, p.own.pop] : p.clean ? [] : ["voice as recorded"];
    // the export choices count only when one of them is not the usual one, so older exports are not marked out of date
  const exp = o.exportSize !== "1080" || o.exportFps !== "auto" || o.exportQuality !== "standard" ? [o.exportSize, o.exportFps, o.exportQuality] : [];
    return hash(JSON.stringify([this.s.edit.segments, this.s.captions, o.captionStyle, readDecisions(this.project).captionStyleCustom, ...(ck ? [ck] : []), ...snd, ...exp]));
  }

  // ---------------------------------------------------------------- sound
  /** Sound files the user put in the project: { music: [names], sfx: [names] }. Only real sound files, never hidden ones. */
  soundFiles() {
    const list = (folder) => { try { return fs.readdirSync(P(this.project.dir, folder)).filter((n) => !n.startsWith(".") && AUDIO_EXT.has(path.extname(n).toLowerCase())).sort().slice(0, 60); } catch { return []; } };
    return { music: list("music"), sfx: list("sfx") };
  }
  /** What the sound of this edit will be: decided here, heard in the export. Sent to the window so it can show it. */
  soundPlan(edit = this.s.edit, o = this.options()) {
    const files = this.soundFiles(), music = o.music && files.music.includes(o.music) ? o.music : null;
    const cues = o.sfx === "soft" && edit ? Snd.sfxCues(edit.segments, this.project.fps) : [];
    const pick = (re) => files.sfx.find((n) => re.test(n)) || null;
    return { clean: o.voiceClean !== false, music, musicLevel: o.musicLevel || 0, cues,
      own: { whoosh: pick(/whoosh|swoosh|swish|swipe|sweep/i), pop: pick(/pop|click|tick|flick|blip/i) }, files };
  }
  soundDetail(p = this.s.sound) {
    if (!p) return "";
    const fx = p.cues.length ? `${p.cues.length} soft effect${p.cues.length > 1 ? "s" : ""} on the cuts${p.own.whoosh || p.own.pop ? " (your own sounds)" : ""}` : this.options().sfx === "soft" ? "no cut needs an effect" : "effects off";
    return `voice clean-up ${p.clean ? "on" : "off"} · ${p.music ? `music: ${p.music.replace(/\.[^.]+$/, "")}` : "no music"} · ${fx}`;
  }

  rebuild(announce = true) {
    const { atoms, words } = this.s; if (!atoms.length) return;
    const d = readDecisions(this.project), o = this.options(), fps = this.project.fps, fpsNum = fps[0] / fps[1];
    A.markCuts(atoms, words, { bold: o.retakes === "bold" });                    // cheap, and it means an old project gets today's rules
    const bounds = this.project.sources.slice(1).map((s) => s.offset / fpsNum);
    const edit = A.buildEdit(atoms, words, { fps: fpsNum, total: this.project.total, pacing: o.pacing, punchIn: o.punchIn, decisions: d.lines, bounds });
    const captions = o.captions === false ? [] : A.buildCaptions(atoms, words, edit, { decisions: d.lines, wordFixes: d.wordFixes, script: o.script });
    const stats = A.summarise(atoms, edit, d.lines);
    const byKind = {};
    for (const c of edit.cuts) byKind[c.kind] = (byKind[c.kind] || 0) + (c.t1 - c.t0);
    stats.time = byKind;
    this.s.edit = edit; this.s.captions = captions; this.s.stats = stats; this.s.sound = this.soundPlan(edit, o);
    const dir = this.project.dir;
    writeJson(P(dir, "edit", "edit.json"), { note: "Written by Edith edit. Change 03 Edit/decisions.json instead.", fps, options: o, ...edit, captions, stats });
    const keptText = this.s.lines.map((l) => l.atoms.filter((id) => A.isKept(atoms[id], d.lines)).map((id) => atoms[id].text).join(" ")).filter(Boolean).join("\n");
    writeText(P(dir, "transcript", "transcript.txt"), keptText + "\n");
    writeText(P(dir, "edit", "captions.srt"), A.toSrt(captions, fpsNum));
    this.project.editDuration = edit.duration; saveProject(this.project);
    if (this.s.export.status === "done" && this.s.export.editHash !== this.editHash()) this.s.export.status = "stale";
    this.syncProxy();
    if (announce) {
      this.send("edit", { edit, captions, stats, sound: this.s.sound, decisions: d, export: this.s.export });
      this.describeSteps(true);
    }
  }
  describeSteps(announce = false) {
    const st = this.s.stats, t = st.time || {};
    const dead = (t["dead air"] || 0) + (t["lead-in"] || 0) + (t["tail"] || 0) + (t["breath"] || 0) + (t["um"] || 0);
    const re = (t["repeat"] || 0) + (t["false start"] || 0) + (t["retake"] || 0);
    const set = (id, detail) => { const x = this.s.steps.find((y) => y.id === id); x.status = "done"; x.detail = detail; };
    set("organise", this.organiseDetail());
    set("deadair", `${st.deadAir + st.ums} gaps closed · ${clock(dead)} gone`);
    set("retakes", `${st.repeats + st.falseStarts + st.retakes} earlier reads dropped · ${clock(re)} gone${st.flags ? ` · ${st.flags} to check` : ""}`);
    set("captions", this.s.captions.length ? `${this.s.captions.length} captions on the voice` : "Captions are off");
    set("sound", this.soundDetail());
    if (announce) this.send("step", { steps: this.s.steps });
  }
  describeExport(rec) {
    const ex = this.s.steps.find((x) => x.id === "export"), ch = this.s.steps.find((x) => x.id === "checks");
    ex.detail = `${rec.file} · ${clock(rec.duration)} · ${rec.width}x${rec.height}`;
    ch.detail = (rec.checks || []).every((c) => c.ok) ? `${rec.checks.length} of ${rec.checks.length} checks passed` : `${rec.checks.filter((c) => !c.ok).length} check${rec.checks.filter((c) => !c.ok).length > 1 ? "s" : ""} need a look`;
  }

  /** A change from the window (or from an AI assistant that edited decisions.json). */
  decide(patch) {
    const d = readDecisions(this.project);
    snapshotDecisions(this.project);
    for (const [k, v] of Object.entries(patch.lines || {})) { if (v === "cut" || v === "keep") d.lines[k] = v; else delete d.lines[k]; }
    if (patch.options) Object.assign(d.options, patch.options);
    if (patch.wordFixes) for (const [k, v] of Object.entries(patch.wordFixes)) { if (v) d.wordFixes[A.norm(k)] = String(v).slice(0, 60); else delete d.wordFixes[A.norm(k)]; }
    if ("captionStyleCustom" in patch) d.captionStyleCustom = patch.captionStyleCustom;
    const clean = cleanDecisions(d);
    this.lastWrite = hash(JSON.stringify(clean, null, 1));
    writeDecisions(this.project, clean);
    this.rebuild(true);
    if (patch.options && ("colour" in patch.options || "look" in patch.options)) this.regrade();
  }
  /** Step back one change: the choices as they were just before the last decide(). False when there is nothing to go back to. */
  undo() {
    const dir = P(this.project.dir, "edit", "history");
    let names = []; try { names = fs.readdirSync(dir).filter((n) => /^decisions .*\.json$/.test(n)).sort(); } catch {}
    if (!names.length) return false;
    const last = path.join(dir, names[names.length - 1]), before = cleanDecisions(readJson(last, {}));
    this.lastWrite = hash(JSON.stringify(before, null, 1));
    writeDecisions(this.project, before);
    fs.rmSync(last, { force: true });
    this.rebuild(true);
    return true;
  }
  watch() {
    const file = P(this.project.dir, "edit", "decisions.json");
    fs.watchFile(file, { interval: 700 }, () => {
      let text; try { text = fs.readFileSync(file, "utf8"); JSON.parse(text); } catch { return; }      // half-saved or broken: wait for the next save
      const h = hash(JSON.stringify(JSON.parse(text), null, 1));
      if (h === this.lastWrite) return;
      this.lastWrite = h;
      try { this.rebuild(true); this.send("external", {}, { note: "decisions.json was changed outside the app" }); }
      catch (e) { this.send("error", { error: "decisions.json could not be used: " + e.message }); }      // a bad hand edit must never stop the app
    });
  }

  // ---------------------------------------------------------------- export
  renderSegments() {
    const { sources } = this.project, out = [], o = this.options();
    const colour = new Map(sources.map((src) => [src, this.colourFor(src, o)]));
    for (const seg of this.s.edit.segments) {
      for (const src of sources) {
        const a = Math.max(seg.f0, src.offset), b = Math.min(seg.f1, src.offset + src.frames);
        if (b - a >= 1) out.push({ path: src.path, hasAudio: src.hasAudio, local0: a - src.offset, local1: b - src.offset, zoom: seg.zoom, colour: colour.get(src) });
      }
    }
    return out;
  }

  async export() {
    if (this.exporting || !this.s.edit?.segments.length) return;
    this.exporting = true;
    const dir = this.project.dir, fps = this.project.fps, fpsNum = fps[0] / fps[1], o = this.options(), d = readDecisions(this.project);
    let cap = null, part = null;
    try {
      this.step("export", "active", "Setting the voice level");
      for (const id of ["checks"]) { const st = this.s.steps.find((x) => x.id === id); st.status = "wait"; st.detail = ""; }
      this.send("export", { export: { status: "working", p: 0 } });
      // ONE picture of the edit is taken here and used for everything below, so a change made while the video renders
      // can never give captions from one edit laid over the cut of another.
      const snap = { edit: this.s.edit, captions: this.s.captions, lines: { ...d.lines } };
      if (await this.ensureGrades().catch(() => false)) this.rebuild(true);
      const segments = this.renderSegments(), editHash = this.editHash();
      if (segments.length > 1500) throw new Error("This edit has more cuts than one export can handle. Choose Natural pacing or export it in two parts.");
      const notes = [], shape = exportShape(o);
      const { sound, plan } = await this.buildSound(snap.edit, o, notes);
      const loud = await measureLoudness({ segments, fps, sound }).catch(() => null);
      let audit = null;
      if (sound.music || sound.sfxFile) {
        this.step("export", "active", "Mixing the sound");
        // the sound alone first (seconds, no picture): music adds a little loudness, so the real render is trimmed by what this measures
        audit = await soundAudit({ segments, fps, sound, loud, dir: P(dir, "previews") }).catch((e) => { notes.push(`The sound could not be measured first (${e.message}).`); return null; });
        if (audit && audit.lufs != null && Math.abs(audit.lufs + 14) > 0.3) sound.trimDb = Math.max(-6, Math.min(6, -14 - audit.lufs));
      }
      if (snap.captions.length) {
        this.step("export", "active", "Drawing the captions");
        try { cap = await renderCaptionFrames({ captions: snap.captions, style: o.captionStyle, custom: d.captionStyleCustom, totalFrames: snap.edit.frames, width: shape.width, height: shape.height, onChild: this.track }); }
        catch (e) { notes.push(`Captions could not be burned in (${e.message}). The .srt file is next to the video.`); }
        if (!cap && !notes.length) notes.push("No browser was found to draw the captions, so they are in the .srt file next to the video instead.");
      }
      let n = (this.project.exports || []).length + 1;
      while (exists(P(dir, "exports", `${safeName(this.project.name)} v${n}.mp4`))) n++;
      const file = `${safeName(this.project.name)} v${n}.mp4`, out = P(dir, "exports", file);
      part = out.replace(/\.mp4$/, ".part.mp4");                     // only a finished, checked video ever carries the real name
      const enc = await encoders();
      this.step("export", "active", "Rendering the video");
      let last = 0;
      await renderCut({ segments, fps, out: part, captions: cap, loud, sound, encoder: enc.x264 ? "libx264" : "h264_videotoolbox", onChild: this.track,
        width: shape.width, height: shape.height, outFps: shape.fps, crf: shape.crf, megabits: shape.megabits,
        onProgress: (p) => { if (p - last > 0.02) { last = p; this.send("export", { export: { status: "working", p } }); } } });
      this.step("export", "done");
      this.step("checks", "active", "Reading the finished video back");
      const checks = await this.verify(part, loud, cap, notes, snap, { sound, plan, audit }, shape);
      fs.renameSync(part, out); part = null;
      writeText(out.replace(/\.mp4$/, ".srt"), A.toSrt(snap.captions, fpsNum));
      const info = checks.info;
      const rec = { file, at: new Date().toISOString(), duration: info.duration, width: info.width, height: info.height, lufs: info.lufs, checks: checks.list, notes, editHash, captionsBurned: !!cap };
      this.project.exports = [...(this.project.exports || []), rec]; saveProject(this.project);
      this.describeExport(rec);
      this.step("checks", "done");
      const moved = this.editHash() !== editHash;                   // the edit was changed while this was rendering
      this.send("exported", { export: { status: moved ? "stale" : "done", p: 1, ...rec }, steps: this.s.steps });
    } catch (e) {
      this.send("export", { export: { status: "error", p: 0, error: e.message } });
      throw e;
    } finally { fs.rmSync(P(dir, "previews", "effects.part.wav"), { force: true }); if (cap) cap.cleanup(); if (part) { fs.rmSync(part, { force: true }); fs.rmSync(part + ".graph.txt", { force: true }); } this.exporting = false; }
  }

  /** Everything the export needs to know about the sound, measured: the room, the music file, the effects laid on the cuts. */
  async buildSound(edit, o, notes) {
    const dir = this.project.dir, plan = this.soundPlan(edit, o), levels = readJson(P(dir, "transcript", "lines.json"), {}).levels || {};
    const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
    const sound = { clean: plan.clean, floorDb: num(levels.floor), speechDb: num(levels.top), music: null, sfxFile: null, trimDb: 0 };
    if (plan.music) {
      try { const file = P(dir, "music", plan.music); assertPlainFile(file); sound.music = { path: file, levelDb: plan.musicLevel, ...(await audioInfo(file)) }; }
      catch (e) { notes.push(`The music was left out: ${e.message}`); }
    }
    plan.placed = [];
    if (plan.cues.length) {
      const sounds = {};
      for (const kind of ["whoosh", "pop"]) if (plan.own[kind]) {
        try { const file = P(dir, "sfx", plan.own[kind]); assertPlainFile(file); sounds[kind] = await readEffect(file); }
        catch (e) { notes.push(`${plan.own[kind]} could not be used, so the built-in ${kind} was used instead.`); }
      }
      const stem = Snd.sfxStem({ cues: plan.cues, seconds: edit.duration, sounds });
      plan.placed = stem.placed;
      if (stem.placed.length) sound.sfxFile = Snd.writeStereoWav(P(dir, "previews", "effects.part.wav"), stem);
    }
    return { sound, plan };
  }
  /** The longest pauses and phrases of the footage, as windows inside one clip, for measuring the clean-up. */
  noiseWindows() {
    const fpsNum = this.project.fps[0] / this.project.fps[1], atoms = this.s.atoms, src = this.project.sources;
    const inOne = (w) => { const x = src.find((y) => w.t0 >= y.offset / fpsNum && w.t1 <= (y.offset + y.frames) / fpsNum); return x && x.hasAudio ? { file: x.path, t0: w.t0 - x.offset / fpsNum, t1: w.t1 - x.offset / fpsNum } : null; };
    const top = (list, min) => list.filter((w) => w.t1 - w.t0 >= min).sort((a, b) => (b.t1 - b.t0) - (a.t1 - a.t0)).slice(0, 3).map(inOne).filter(Boolean);
    const gaps = top(atoms.slice(1).map((a, i) => ({ t0: atoms[i].t1 + 0.3, t1: Math.min(a.t0 - 0.3, atoms[i].t1 + 4.3) })), 0.6);
    const talks = top(atoms.map((a) => ({ t0: a.t0 + 0.1, t1: Math.min(a.t1 - 0.1, a.t0 + 6) })), 1);
    const file = gaps[0]?.file;
    return { file, gaps: gaps.filter((w) => w.file === file), talks: talks.filter((w) => w.file === file) };
  }
  async soundChecks({ sound, plan, audit }) {
    const list = [];
    if (sound.clean) {
      const w = this.noiseWindows();
      const n = w.file ? await noiseAudit({ ...w, sound }).catch(() => null) : null;
      // a room that is already quiet has nothing to take out: that is a pass, said plainly
      if (n) list.push({ id: "clean", label: "Voice cleaned up", ok: n.removedDb > -1, detail: n.removedDb >= 1.5 ? `room noise turned down ${n.removedDb.toFixed(0)} dB · voice now ${n.speechAboveNoise[1].toFixed(0)} dB above it (was ${n.speechAboveNoise[0].toFixed(0)})` : "the room was already quiet, so almost nothing was taken out" });
    }
    if (plan.music) {
      const under = audit && audit.voiceRms != null && audit.musicRms != null && Number.isFinite(audit.musicRms) ? audit.voiceRms - audit.musicRms : null;
      list.push({ id: "music", label: "Music sits under the voice", ok: !!sound.music && under != null && under >= 8 && under <= 34,
        detail: !sound.music ? "the music file could not be used" : under == null ? "could not be measured" : `${plan.music.replace(/\.[^.]+$/, "")} · ${under.toFixed(0)} dB under your voice${sound.music.seconds < this.s.edit.duration ? " · looped to fit" : ""}` });
    }
    if (plan.cues.length) {
      const peak = plan.placed.length ? Math.max(...plan.placed.map((x) => x.peak)) : null;
      list.push({ id: "sfx", label: "Sound effects placed", ok: plan.placed.length === plan.cues.length && peak != null && peak <= Snd.RULES.sfxPeak,
        detail: plan.placed.length ? `${plan.placed.length} soft effect${plan.placed.length > 1 ? "s" : ""} on the cuts · loudest peak ${peak.toFixed(0)} dB` : "none could be placed" });
    }
    return list;
  }

  /** The checks a careful editor would do before showing anyone: read the cut back, measure it, look for long gaps. */
  async verify(out, loud, cap, notes, snap = { edit: this.s.edit, captions: this.s.captions, lines: readDecisions(this.project).lines }, snd = null, shape = exportShape(this.options())) {
    const info = await inspectExport(out), list = [];
    const fpsNum = this.project.fps[0] / this.project.fps[1], d = { lines: snap.lines }, edit = snap.edit;
    const want = edit.duration;
    list.push({ id: "format", label: "9:16, right length", ok: info.width === shape.width && info.height === shape.height && Math.abs(info.duration - want) < 0.25, detail: `${info.width}x${info.height} · ${info.duration.toFixed(1)} s (planned ${want.toFixed(1)} s)` });
    list.push({ id: "loud", label: "Voice at -14 LUFS, no clipping", ok: info.lufs != null && Math.abs(info.lufs + 14) <= 1.0 && (info.truePeak ?? 0) <= -0.5, detail: info.lufs != null ? `${info.lufs.toFixed(1)} LUFS · peak ${info.truePeak?.toFixed(1)} dB` : "could not measure" });
    // longest silence left inside the cut
    const kept = this.s.atoms.filter((a) => A.isKept(a, d.lines)).map((a) => [A.rawToEdit(edit.segments, fpsNum, a.t0 + 0.001), A.rawToEdit(edit.segments, fpsNum, a.t1 - 0.001)]).filter((x) => x[0] != null && x[1] != null);
    let gap = 0; for (let i = 1; i < kept.length; i++) gap = Math.max(gap, kept[i][0] - kept[i - 1][1]);
    const limit = (A.PACING[this.options().pacing] ?? A.PACING.tight).keepPause + 0.1;
    list.push({ id: "pauses", label: "No dead air left", ok: gap <= limit, detail: `longest pause ${gap.toFixed(2)} s` });
    // the same line still in the cut twice is the fault people notice first: count them, never call that "passed"
    const twice = A.repeatsLeft(this.s.atoms, this.s.words, d.lines);
    list.push({ id: "repeats", label: "No line left in twice", ok: twice.length === 0, detail: twice.length ? `${twice.length} line${twice.length > 1 ? "s are" : " is"} still said twice (first at ${A.fmt(twice[0].t0)}). Look for "check" in the transcript.` : "every kept line is said once" });
    // read the finished cut back and compare it with the plan, word for word
    try {
      const wav = P(this.project.dir, "audio", "readback.wav");
      await run(FFMPEG, ["-nostdin", "-v", "error", "-y", "-i", out, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", wav]);
      const names = [this.project.options.names, this.project.options.goal].filter(Boolean).join(", ");
      const r = await transcribe({ wav, outBase: P(this.project.dir, "audio", "readback"), names, fine: false, onChild: this.track });
      const heard = A.tokensToWords(r.tokens).map((w) => A.key(w.w)).filter(Boolean);
      const plan = this.s.atoms.filter((a) => A.isKept(a, d.lines)).flatMap((a) => a.words.map((wi) => A.key(this.s.words[wi].w))).filter(Boolean);
      const same = lcsLen(plan, heard), share = plan.length ? same / plan.length : 0;
      list.push({ id: "readback", label: "Every word is whole", ok: share >= 0.92, detail: `${Math.round(share * 100)}% of ${plan.length} words heard back in the finished cut` });
      for (const f of [wav, P(this.project.dir, "audio", "readback.json")]) fs.rmSync(f, { force: true });
    } catch (e) { list.push({ id: "readback", label: "Every word is whole", ok: false, detail: "could not read the cut back: " + e.message }); }
    if (snap.captions.length) list.push({ id: "captions", label: "Captions burned in", ok: !!cap, detail: cap ? `${snap.captions.length} captions, ${cap.pictures} drawings` : (notes[0] || "not burned in") });
    if (snd) list.push(...(await this.soundChecks(snd).catch((e) => [{ id: "sound", label: "Sound checked", ok: false, detail: "could not be measured: " + e.message }])));
    const colour = await this.colourCheck(out, info).catch((e) => ({ id: "colour", label: "Colour corrected", ok: false, detail: "could not read the picture back: " + e.message }));
    if (colour) list.push(colour);
    return { info, list };
  }

  /**
   * Only when a flat clip was corrected: six moments of the finished video are measured and set against the very same
   * moments of the footage as filmed. The cut must have more contrast and more colour, and must not be darker.
   */
  async colourCheck(out, info) {
    const o = this.options(), fpsNum = this.project.fps[0] / this.project.fps[1];
    const at = new Map();                                        // corrected clip -> the moments to compare
    for (let i = 0; i < 6; i++) {
      const t = (info.duration * (i + 0.5)) / 6;
      let left = t * fpsNum, raw = null;
      for (const sg of this.s.edit.segments) { if (left < sg.f1 - sg.f0) { raw = sg.f0 + left; break; } left -= sg.f1 - sg.f0; }
      const src = raw == null ? null : this.project.sources.find((s) => raw >= s.offset && raw < s.offset + s.frames);
      if (src && this.colourFor(src, o)) at.set(src, [...(at.get(src) || []), { cut: t, film: (raw - src.offset) / fpsNum }]);
    }
    if (!at.size) return null;
    const cut = [], film = [];
    for (const [src, list] of at) {
      cut.push(...await measureFrames(out, list.map((x) => x.cut), { exact: true, onChild: this.track }));
      film.push(...await measureFrames(src.path, list.map((x) => x.film), { exact: true, pre: fit(info.width, info.height), onChild: this.track }));
    }
    const a = lookStats(cut, 2), b = lookStats(film, 2);
    if (!a || !b) return { id: "colour", label: "Colour corrected", ok: false, detail: "could not read the picture back" };
    // 3 levels of slack on brightness: the finished frame also carries captions and, on some cuts, a slight punch-in
    const ok = a.yHigh - a.yLow > b.yHigh - b.yLow && a.sat > b.sat && a.yAvg >= b.yAvg - 3;
    const used = [...new Set([...at.keys()].map((x) => (x.grade && this.colourFor(x, o).includes("lut3d") ? x.grade.look.replace(/\.cube$/i, "") : "")).filter(Boolean))];
    const numbers = `contrast ${Math.round(b.yHigh - b.yLow)} → ${Math.round(a.yHigh - a.yLow)} · brightness ${Math.round(b.yAvg)} → ${Math.round(a.yAvg)} · colour ${b.sat.toFixed(1)} → ${a.sat.toFixed(1)}`;
    // a look the user chose by hand may be a creative one (less colour, less contrast): it only has to be there and not darken the picture
    if (used.length && o.colour === "look") return { id: "colour", label: "Look applied", ok: a.yAvg >= b.yAvg - 3 && (Math.abs(a.sat - b.sat) > 0.3 || Math.abs((a.yHigh - a.yLow) - (b.yHigh - b.yLow)) > 2), detail: `${used.join(", ")} · ${numbers}` };
    return { id: "colour", label: "Colour corrected", ok, detail: `${used.length ? `${used.join(", ")}, balanced` : "flat (log) footage"} · ${numbers}` };
  }
}

function lcsLen(a, b) {
  const n = b.length; let prev = new Uint16Array(n + 1), cur = new Uint16Array(n + 1);
  for (let i = 1; i <= a.length; i++) { for (let j = 1; j <= n; j++) cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]); [prev, cur] = [cur, prev]; }
  return prev[n];
}

export const toolsStatus = () => ({ browser: !!findBrowser() });
