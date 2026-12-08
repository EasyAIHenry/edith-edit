#!/usr/bin/env node
// Edith edit: the local app server. It only ever listens on this computer (127.0.0.1) and only answers the app's own window.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { run, exists, safeName, inside, readJson } from "./util.mjs";
import { PROJECTS_DIR, DEFAULTS, VIDEO_EXT, listProjects, createProject, loadProject, saveProject, addFootage, footageWriteStream, soundAndLook, P, removeEmptyProject, readDecisions } from "./project.mjs";
import { plan as planRequest } from "./assistant.mjs";
import { Session, AUDIO_EXT } from "./pipeline.mjs";
import { saveLook, listLooks, MAX_LOOK_BYTES } from "./looks.mjs";
import { findWhisper } from "./whisper.mjs";
import { findBrowser } from "./capframes.mjs";
import { FFMPEG, FFPROBE, readEffect } from "./media.mjs";
import { libraryList, makeSound, isLibrary } from "./sfxlib.mjs";
import { stereoWav } from "./sound.mjs";
import { startAgentDoor, AGENT_DIR } from "./agent.mjs";

const APP = path.join(path.dirname(fileURLToPath(import.meta.url)), "../app");
// The "See it work" demo on the start screen. It lives OUTSIDE the code folder on purpose: the recording shows a real person's
// footage, so it is never part of the app's code or its repository. No files there, no demo section.
const DEMO_DIR = process.env.EDITH_DEMO_DIR || path.join(process.env.HOME || "", "Library/Application Support/Edith edit/demo");
const DEMO_FILES = new Set(["demo.mp4", "poster.jpg"]);
// The waitlist is a form on a service the owner runs (EDITH_WAITLIST_URL, https only). The app only shows a link to it:
// an email address never passes through this app.
const outLink = (v) => { try { const u = new URL(v || ""); return u.protocol === "https:" && !u.username && !u.password ? u.href : ""; } catch { return ""; } };
const WAITLIST = outLink(process.env.EDITH_WAITLIST_URL);
// Feedback works the same way: a form the owner runs (EDITH_FEEDBACK_URL) and, if there is one, a public place where
// people can read and vote on each other's ideas (EDITH_COMMUNITY_URL). The app only opens them; it sends nothing itself.
// Unset, they point at the project's own feedback form and public ideas board; set either to "off" to hide it.
const orOff = (v, standard) => (v === "off" ? "" : outLink(v) || standard);
const FEEDBACK = orOff(process.env.EDITH_FEEDBACK_URL, "https://docs.google.com/forms/d/e/1FAIpQLSc6_lyPbn2wdg3OAjFOLWwE6lWTj7NBO5eCTVzUlwRCR3BvLA/viewform");
const COMMUNITY = orOff(process.env.EDITH_COMMUNITY_URL, "https://github.com/EasyAIHenry/edith-lite/discussions/categories/ideas");
function demoInfo() {
  const d = readJson(path.join(DEMO_DIR, "demo.json"), null);
  if (!d || !Array.isArray(d.steps) || !exists(path.join(DEMO_DIR, "demo.mp4"))) return null;
  const text = (v, n) => String(v ?? "").slice(0, n);
  return { title: text(d.title, 90), note: text(d.note, 160), poster: exists(path.join(DEMO_DIR, "poster.jpg")),
    steps: d.steps.slice(0, 8).map((x) => ({ t: Math.max(0, Number(x.t) || 0), name: text(x.name, 40), text: text(x.text, 140) })) };
}
const PORT = Number(process.env.EDITH_PORT || 4317);
const TOKEN = crypto.randomBytes(24).toString("hex");
const COOKIE = `edith_${PORT}`;                              // one name per port, so two copies of the app never clash
const MAX_UPLOAD = 80 * 1024 ** 3;
const MAX_SOUND = 300 * 1024 ** 2;
// Private link for your OTHER devices (off unless both are set). The app itself still listens on this computer only.
// Tailscale Serve, running on this Mac, carries requests from your own signed-in devices to it over an encrypted link
// and stamps each one with the Tailscale account it came from (it removes any such stamp a sender tries to forge).
//   EDITH_LINK_HOST   the Tailscale name of this Mac, for example my-mac.tail1234.ts.net
//   EDITH_LINK_USERS  the Tailscale login(s) allowed in, separated by commas
const LINK_HOST = (process.env.EDITH_LINK_HOST || "").trim().toLowerCase();
const LINK_USERS = (process.env.EDITH_LINK_USERS || "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
const LINK_ON = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.ts\.net$/.test(LINK_HOST) && LINK_USERS.length > 0;
const LOCAL_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
const sameText = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const hasCookie = (req) => { const c = (req.headers.cookie || "").split(/;\s*/).find((v) => v.startsWith(COOKIE + "=")); return !!c && sameText(c.slice(COOKIE.length + 1), TOKEN); };
const sessions = new Map();
const TYPES = { ".webmanifest": "application/manifest+json", ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".mp4": "video/mp4", ".json": "application/json", ".srt": "text/plain; charset=utf-8" };

// keyed by the real folder name, so two spellings of one project can never start two runs on it
const session = (id) => { const project = loadProject(id); if (!sessions.has(project.id)) sessions.set(project.id, new Session(project)); return sessions.get(project.id); };
// ---- several videos at once: they are EDITED one after another (two edits at once would fight over the processor and
// both be slow). An export you start by hand, or "Add footage", may still run beside the line. The videos still waiting
// are written to a small file, so a restart does not forget them; the one that was being edited is not started again by
// itself (if it was what stopped the app, it must not do so on every start): it shows "not edited yet" and starts when opened.
const LINE_FILE = path.join(PROJECTS_DIR, ".edith-line.json");
const STUCK_MS = 20 * 60 * 1000;                      // a run that says nothing for this long has hung: its tools are stopped
const line = { waiting: [], running: null, seen: new Map() };
const lineInfo = () => ({ running: line.running, waiting: [...line.waiting] });
const saveLine = () => { try { fs.mkdirSync(PROJECTS_DIR, { recursive: true }); fs.writeFileSync(LINE_FILE, JSON.stringify({ waiting: line.waiting })); } catch {} };
const tellLine = () => line.waiting.forEach((w, i) => { const x = sessions.get(w); if (x) x.send("queue", { queued: i + 1 }); });
async function nextInLine() {
  if (line.running) return;
  while (line.waiting.length) {
    const id = line.waiting.shift(); saveLine(); let s;
    try { s = session(id); } catch { const x = sessions.get(id); if (x) x.send("queue", { queued: 0 }); continue; }   // the folder was removed while it waited
    s.send("queue", { queued: 0 });
    // already being edited, or edited since it joined the line (by another way in): it does not go twice
    if (s.running || s.exporting || (s.runs || 0) !== (line.seen.get(id) ?? 0)) { line.seen.delete(id); continue; }
    line.seen.delete(id); line.running = s.project.id; tellLine();
    let last = Date.now(); const beat = () => { last = Date.now(); }; s.on("event", beat);
    const watch = setInterval(() => { if (Date.now() - last > STUCK_MS) { last = Date.now(); console.error("A video in the line went quiet for too long; stopping its tools:", id); s.killJobs(); } }, 15000);
    try { s.project = Object.assign(s.project, loadProject(s.project.id), { dir: s.project.dir }); await s.run(); await Promise.resolve(s.proxyDone).catch(() => {}); }
    catch (e) { console.error("A video in the line stopped:", e.message); }
    finally { clearInterval(watch); s.off("event", beat); line.running = null; }
  }
}
/** Put these projects in the line (those already running or waiting are left as they are). Returns who runs and who waits. */
function joinLine(ids) {
  for (const raw of ids) {
    let s; try { s = session(String(raw)); } catch { continue; }
    const id = s.project.id;
    if (s.running || s.exporting || line.running === id || line.waiting.includes(id)) continue;
    line.waiting.push(id); line.seen.set(id, s.runs || 0); s.send("queue", { queued: line.waiting.length });        // its place in the line (1 = next); 0 once it starts
  }
  saveLine(); nextInLine();
  return lineInfo();
}
const libWav = new Map();      // library sounds as WAV bytes, made once
const json = (res, code, body) => { res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(body)); };
const readBody = (req, max = 2e6) => new Promise((resolve, reject) => {
  const chunks = []; let n = 0;
  req.on("data", (c) => { n += c.length; if (n > max) { reject(new Error("Too much data.")); req.destroy(); } else chunks.push(c); });
  req.on("end", () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}); } catch { reject(new Error("Bad request.")); } });
  req.on("error", reject);
});

// ---- the three locks on the door -----------------------------------------------------------------------------
// 1. Host must be this computer (stops a web page that re-points its own domain at 127.0.0.1).
// 2. Anything that changes something must come from the app's own page (Origin).
// 3. Every request to /api and /media needs the session cookie that only the app page is given.
function allowed(req, url) {
  const host = (req.headers.host || "").toLowerCase(), peer = (req.socket.remoteAddress || "").replace(/^::ffff:/, "");
  if (peer !== "127.0.0.1" && peer !== "::1") return false;                    // the app only ever answers this computer (Tailscale Serve runs on it)
  const stamp = String(req.headers["tailscale-user-login"] || "").toLowerCase();
  const local = LOCAL_HOSTS.has(host) && !stamp, link = LINK_ON && host === LINK_HOST && LINK_USERS.includes(stamp);
  if (!local && !link) return false;
  req.edithRemote = link;
  const origin = req.headers.origin;
  if (origin && origin !== (link ? `https://${host}` : `http://${host}`)) return false;
  if (req.method !== "GET" && req.headers["sec-fetch-site"] && req.headers["sec-fetch-site"] !== "same-origin") return false;
  const needsCookie = url.pathname.startsWith("/api/") || url.pathname.startsWith("/media/");
  if (needsCookie && !hasCookie(req)) return false;
  return true;
}

function sendFile(req, res, file, { cache = "no-store" } = {}) {
  let stat; try { stat = fs.statSync(file); } catch { res.writeHead(404); return res.end("Not found"); }
  const type = TYPES[path.extname(file).toLowerCase()] || "application/octet-stream";
  const range = req.headers.range && req.headers.range.match(/bytes=(\d*)-(\d*)/);
  const pipe = (stream) => { stream.on("error", () => res.destroy()); stream.pipe(res); };
  if (range) {
    let start = range[1] ? Number(range[1]) : 0, end = range[2] ? Math.min(Number(range[2]), stat.size - 1) : stat.size - 1;
    if (!range[1] && range[2]) { start = Math.max(0, stat.size - Number(range[2])); end = stat.size - 1; }      // "bytes=-500" = the last 500
    if (start >= stat.size || start > end) { res.writeHead(416, { "Content-Range": `bytes */${stat.size}` }); return res.end(); }
    res.writeHead(206, { "Content-Type": type, "Content-Range": `bytes ${start}-${end}/${stat.size}`, "Accept-Ranges": "bytes", "Content-Length": end - start + 1, "Cache-Control": cache });
    return pipe(fs.createReadStream(file, { start, end }));
  }
  res.writeHead(200, { "Content-Type": type, "Content-Length": stat.size, "Accept-Ranges": "bytes", "Cache-Control": cache });
  pipe(fs.createReadStream(file));
}

async function pickFiles() {
  const script = [
    'tell me to activate',
    'set picked to choose file with prompt "Choose your footage" of type {"public.movie"} with multiple selections allowed',
    'set out to ""', 'repeat with f in picked', 'set out to out & POSIX path of f & linefeed', 'end repeat', 'return out',
  ];
  const r = await run("/usr/bin/osascript", script.flatMap((l) => ["-e", l]), { allowFail: true });
  return r.code === 0 ? r.stdout.toString().split("\n").map((s) => s.trim()).filter(Boolean) : [];
}

async function api(req, res, url) {
  const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);    // ["api", "projects", id, action]
  if (req.method === "GET" && url.pathname === "/api/home") {
    const w = findWhisper();
    // "working" on disk is only true while a run is alive here: after a crash or a restart it would say "being edited" for ever
    const live = (p) => { const x = sessions.get(p.id); return !!x && (x.running || x.exporting); };
    return json(res, 200, { projects: listProjects().map((p) => (p.status === "working" && !live(p) ? { ...p, status: p.edit ? "ready" : "new" } : p)), folder: PROJECTS_DIR, defaults: DEFAULTS, remote: !!req.edithRemote, demo: demoInfo(), waitlist: WAITLIST, feedback: FEEDBACK, community: COMMUNITY, queue: lineInfo(),
      tools: { ffmpeg: !!FFMPEG && !!FFPROBE, speech: w.ok, speechModel: w.model ? path.basename(w.model) : null, captionRenderer: !!findBrowser() } });
  }
  const onThisMac = () => json(res, 400, { error: "That opens a window on the Mac the app runs on. From here, drag your clips into the page instead." });
  if (req.method === "GET" && url.pathname === "/api/connect") return json(res, 200, connectInfo());
  if (req.method === "POST" && url.pathname === "/api/pick") return req.edithRemote ? onThisMac() : json(res, 200, { paths: await pickFiles() });
  if (req.method === "GET" && url.pathname === "/api/queue") return json(res, 200, lineInfo());
  if (req.method === "POST" && url.pathname === "/api/queue") {                      // start these videos, one after another
    const body = await readBody(req), ids = Array.isArray(body.ids) ? body.ids.filter((x) => typeof x === "string").slice(0, 50) : [];
    if (!ids.length) return json(res, 400, { error: "No video to start." });
    return json(res, 200, { ok: true, ...joinLine(ids) });
  }
  if (req.method === "POST" && url.pathname === "/api/projects") {
    const body = await readBody(req);
    const project = createProject({ name: body.name, options: cleanOptions(body.options) });
    if (typeof body.batch === "string" && /^[a-z0-9]{6,20}$/.test(body.batch)) project.batch = body.batch;      // videos started together know each other
    const problems = [];
    // a file can be named by its path only from this computer; over the private link clips are dragged in (copied), never pulled by path
    for (const p of req.edithRemote ? [] : body.paths || []) { try { await addFootage(project, String(p), body.copy ? "copy" : "auto"); } catch (e) { problems.push(e.message); } }
    saveProject(project);
    if ((body.paths || []).length && !req.edithRemote && !project.sources.length) { removeEmptyProject(project.id); return json(res, 400, { error: problems[0] || "That clip could not be used." }); }
    return json(res, 200, { id: project.id, problems });
  }
  if (req.method === "GET" && url.pathname === "/api/looks") return json(res, 200, { looks: listLooks() });
  if (req.method === "PUT" && url.pathname === "/api/looks") {                       // a camera look file (.cube) of the user's own, into the library
    if (Number(req.headers["content-length"] || 0) > MAX_LOOK_BYTES) return json(res, 413, { error: "That look file is too big (the limit is 64 MB)." });
    const chunks = []; let n = 0, over = false;
    await new Promise((resolve, reject) => { req.on("data", (c) => { n += c.length; if (n > MAX_LOOK_BYTES) { over = true; req.destroy(); resolve(); } else chunks.push(c); }); req.on("end", resolve); req.on("error", reject); });
    if (over) return json(res, 413, { error: "That look file is too big (the limit is 64 MB)." });
    try { return json(res, 200, saveLook(url.searchParams.get("name") || "", Buffer.concat(chunks))); }
    catch (e) { return json(res, 400, { error: e.message }); }
  }
  // the sound effects library: the list, and each sound as a WAV to listen to (made here, the same every time)
  if (req.method === "GET" && url.pathname === "/api/sfx") return json(res, 200, { sounds: libraryList() });
  if (req.method === "GET" && parts[1] === "sfx" && parts[2] && !parts[3]) {
    const sid = parts[2].replace(/\.wav$/, "");
    if (!isLibrary(sid)) return json(res, 404, { error: "Not found." });
    const body = libWav.get(sid) || libWav.set(sid, stereoWav(makeSound(sid))).get(sid);
    res.writeHead(200, { "Content-Type": "audio/wav", "Content-Length": body.length, "Cache-Control": "private, max-age=86400" }); return res.end(body);
  }
  if (parts[1] !== "projects" || !parts[2]) return json(res, 404, { error: "Not found." });
  const id = parts[2], action = parts[3] || "";

  // a start that failed before any clip got in: the empty project it left is taken away again (never one with footage or an edit)
  if (req.method === "DELETE" && !action) {
    const x = sessions.get(id);
    if (x && (x.running || x.exporting || line.running === id || line.waiting.includes(id))) return json(res, 409, { error: "That video is in use." });
    let gone = false; try { gone = removeEmptyProject(id); } catch { return json(res, 404, { error: "Not found." }); }
    if (gone && x) { x.stop(); sessions.delete(id); }
    return gone ? json(res, 200, { ok: true }) : json(res, 400, { error: "That video has footage in it, so it is kept." });
  }

  if (req.method === "PUT" && action === "footage") {                                // a clip dragged into the window
    const open = () => (sessions.has(id) ? sessions.get(id) : null);
    if (open() && (open().running || open().exporting)) return json(res, 409, { error: "Still working on the last one. Add the clip when it has finished." });
    const project = loadProject(id);
    if (Number(req.headers["content-length"] || 0) > MAX_UPLOAD) return json(res, 413, { error: "That clip is too big to copy in. Use Choose files instead, which leaves it where it is." });
    const { name, dest, stream } = footageWriteStream(project, url.searchParams.get("name") || "clip.mp4");
    await new Promise((resolve, reject) => {
      let got = 0, quiet = null;
      // a big clip may take many minutes; what ends a copy is silence (nothing arriving for 90 s), never the clock
      const alive = () => { clearTimeout(quiet); quiet = setTimeout(() => reject(new Error("The copy stalled: nothing arrived for 90 seconds.")), 90000); };
      alive();
      req.on("data", (c) => { got += c.length; alive(); if (got > MAX_UPLOAD) reject(new Error("That clip is too big to copy in.")); });
      req.pipe(stream); stream.on("finish", () => { clearTimeout(quiet); resolve(); }); stream.on("error", reject); req.on("aborted", () => reject(new Error("Upload stopped.")));
    }).catch((e) => {
      stream.destroy(); req.destroy(); fs.rmSync(dest, { force: true });
      if (/ENOSPC/.test(e.code || e.message)) throw new Error("The drive with your projects is full. Free some space and try again.");
      throw e;
    });
    // the copy may have taken minutes: the clip is added to the project as it is NOW, never to the copy read before the upload
    const entry = { name, path: dest, original: null, stored: "copied" }, live = open() ? open().project : loadProject(id);
    live.sources.push(entry); saveProject(live);
    return json(res, 200, { name });
  }
  if (req.method === "GET" && action === "sfx-file") {                               // one of the user's own effects, as WAV, for the preview
    const project = loadProject(id), name = url.searchParams.get("name") || "", file = P(project.dir, "sfx", safeName(name, "x"));
    if (safeName(name, "x") !== name || !AUDIO_EXT.has(path.extname(file).toLowerCase()) || !inside(project.dir, file) || !exists(file)) return json(res, 404, { error: "Not found." });
    try { const body = stereoWav(await readEffect(file)); res.writeHead(200, { "Content-Type": "audio/wav", "Content-Length": body.length, "Cache-Control": "no-store" }); return res.end(body); }
    catch { return json(res, 400, { error: `${name} could not be read.` }); }
  }
  if (req.method === "PUT" && action === "sound") {                                  // a music or sound-effect file of the user's own
    const project = loadProject(id), kind = url.searchParams.get("kind") === "sfx" ? "sfx" : "music";
    const clean = safeName(url.searchParams.get("name") || "", "sound.mp3");
    if (!AUDIO_EXT.has(path.extname(clean).toLowerCase())) return json(res, 400, { error: `${clean} is not a sound file Edith reads (MP3, WAV, M4A, AAC, AIFF, FLAC or OGG).` });
    if (Number(req.headers["content-length"] || 0) > MAX_SOUND) return json(res, 413, { error: "That sound file is too big (the limit is 300 MB)." });
    const folder = P(project.dir, kind); fs.mkdirSync(folder, { recursive: true });
    if (fs.readdirSync(folder).length >= 60) return json(res, 400, { error: "That folder already holds 60 files. Remove some first." });
    let name = clean, n = 2; while (exists(path.join(folder, name))) name = `${path.basename(clean, path.extname(clean))} ${n++}${path.extname(clean)}`;
    const dest = path.join(folder, name), stream = fs.createWriteStream(dest, { flags: "wx" });
    await new Promise((resolve, reject) => {
      let got = 0, quiet = null;
      const alive = () => { clearTimeout(quiet); quiet = setTimeout(() => reject(new Error("The copy stalled: nothing arrived for 90 seconds.")), 90000); };
      alive();
      req.on("data", (c) => { got += c.length; alive(); if (got > MAX_SOUND) reject(new Error("That sound file is too big (the limit is 300 MB).")); });
      req.pipe(stream); stream.on("finish", () => { clearTimeout(quiet); resolve(); }); stream.on("error", reject); req.on("aborted", () => reject(new Error("Upload stopped.")));
    }).catch((e) => { stream.destroy(); req.destroy(); fs.rmSync(dest, { force: true }); throw e; });
    if (sessions.has(project.id)) sessions.get(project.id).rebuild();              // the window learns about the new file at once
    return json(res, 200, { name, kind });
  }
  const s = session(id);
  const busy = () => json(res, 409, { error: "Still working on the last one." });
  if (req.method === "POST" && action === "footage") {                               // more clips for this video, named by where they are on this Mac
    if (req.edithRemote) return onThisMac();
    if (s.running || s.exporting) return busy();
    const body = await readBody(req), problems = [];
    for (const p of (Array.isArray(body.paths) ? body.paths : []).slice(0, 50)) { try { await addFootage(s.project, String(p), body.copy ? "copy" : "auto"); } catch (e) { problems.push(e.message); } }
    saveProject(s.project);
    return json(res, 200, { problems, added: s.project.sources.filter((x) => x.offset == null).length });
  }
  if (req.method === "POST" && action === "extend") {                                // listen to the clips that were just added and put them in the edit
    if (s.running || s.exporting) return busy();
    if (!s.project.sources.some((x) => x.offset == null)) return json(res, 400, { error: "There is no new clip to add." });
    if (!s.s.atoms.length) return json(res, 200, { ok: true, ...joinLine([s.project.id]) });        // nothing edited yet: this is a first edit, so it takes its place in the line
    s.extend().catch((e) => s.send("note", {}, { text: e.message, bad: true }));
    return json(res, 200, { ok: true });
  }
  // ---- b-roll: a clip to lay over the voice. It is copied into "09 B-roll", measured, and given a small preview.
  if (action === "broll" && (req.method === "PUT" || req.method === "POST")) {
    if (s.running || s.exporting) return busy();
    const folder = P(s.project.dir, "broll"); fs.mkdirSync(folder, { recursive: true });
    if (fs.readdirSync(folder).length >= 60) return json(res, 400, { error: "That folder already holds 60 files. Remove some first." });
    const free = (clean) => { let name = clean, n = 2; while (exists(path.join(folder, name))) name = `${path.basename(clean, path.extname(clean))} ${n++}${path.extname(clean)}`; return name; };
    const notVideo = (clean) => json(res, 400, { error: `${clean} is not a video file Edith reads (MP4, MOV, M4V, MKV, AVI, MTS or WEBM).` });
    let name;
    if (req.method === "PUT") {                                                      // dragged or chosen in the browser: the bytes arrive here
      const clean = safeName(url.searchParams.get("name") || "", "b-roll.mp4");
      if (!VIDEO_EXT.has(path.extname(clean).toLowerCase())) return notVideo(clean);
      if (Number(req.headers["content-length"] || 0) > MAX_UPLOAD) return json(res, 413, { error: "That clip is too big to copy in." });
      name = free(clean); const dest = path.join(folder, name), stream = fs.createWriteStream(dest, { flags: "wx" });
      let mine = false; stream.on("open", () => { mine = true; });
      await new Promise((resolve, reject) => {
        let got = 0, quiet = null;
        const alive = () => { clearTimeout(quiet); quiet = setTimeout(() => reject(new Error("The copy stalled: nothing arrived for 90 seconds.")), 90000); };
        alive();
        req.on("data", (c) => { got += c.length; alive(); if (got > MAX_UPLOAD) reject(new Error("That clip is too big to copy in.")); });
        req.pipe(stream); stream.on("finish", () => { clearTimeout(quiet); resolve(); }); stream.on("error", reject); req.on("aborted", () => reject(new Error("Upload stopped.")));
      }).catch((e) => { stream.destroy(); req.destroy(); if (mine) fs.rmSync(dest, { force: true }); throw e; });
      // the same clip again (same name, same size, already measured): use the one that is there
      if (name !== clean && s.brollMeta(clean) && exists(path.join(folder, clean)) && fs.statSync(path.join(folder, clean)).size === fs.statSync(dest).size) { fs.rmSync(dest, { force: true }); return json(res, 200, { name: clean, duration: s.brollMeta(clean).duration }); }
    } else {                                                                         // named by where it is on this Mac: copied in (an instant clone on the same drive)
      if (req.edithRemote) return onThisMac();
      const body = await readBody(req), src = path.resolve(String(body.path || ""));
      if (!exists(src) || !fs.statSync(src).isFile()) return json(res, 400, { error: `Can't find ${path.basename(src)}.` });
      const clean = safeName(path.basename(src), "b-roll.mp4");
      if (!VIDEO_EXT.has(path.extname(clean).toLowerCase())) return notVideo(clean);
      if (s.brollMeta(clean) && exists(path.join(folder, clean)) && fs.statSync(path.join(folder, clean)).size === fs.statSync(src).size) return json(res, 200, { name: clean, duration: s.brollMeta(clean).duration });   // already in the project
      name = free(clean);
      await fs.promises.copyFile(src, path.join(folder, name), fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
    }
    try { return json(res, 200, await s.addBroll(name)); }
    catch (e) { return json(res, 400, { error: e.message }); }
  }
  if (req.method === "GET" && action === "state") return json(res, 200, s.snapshot());
  if (req.method === "GET" && action === "events") {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
    res.write(`data: ${JSON.stringify({ type: "hello", set: s.snapshot() })}\n\n`);
    const on = (e) => res.write(`data: ${JSON.stringify(e)}\n\n`);
    const beat = setInterval(() => res.write(": keep-alive\n\n"), 20000);
    s.on("event", on);
    req.on("close", () => { clearInterval(beat); s.off("event", on); });
    return;
  }
  if (req.method === "POST" && action === "run") { if (s.running || s.exporting) return json(res, 409, { error: "Still working on the last one." }); return json(res, 200, { ok: true, ...joinLine([s.project.id]) }); }
  if (req.method === "POST" && action === "decide") {
    const body = await readBody(req);
    if (body.options) body.options = cleanOptions(body.options);
    const r = s.decide(body);
    return r && r.ok === false ? json(res, 400, { error: r.error || "That change could not be made." }) : json(res, 200, { ok: true, ...(r && r.again ? { again: r.again } : {}), ...(r && r.made ? { made: r.made } : {}) });
  }
  if (req.method === "POST" && action === "undo") return json(res, 200, { ok: s.undo() });
  // ---- the chat box: a request in plain words. The built-in helper decides what it means; the change is made the usual way.
  if (req.method === "POST" && action === "ask") {
    const body = await readBody(req), d = readDecisions(s.project), o = s.options();
    // "my last video": the other video that was finished most recently (by the time of its export, not of its making), and
    // never one made together with this one (in a batch each would copy the next, which copies nothing)
    const lastLook = () => {
      let best = null;
      for (const p of listProjects()) {
        if (p.id === s.project.id || !p.exports || (s.project.batch && p.batch === s.project.batch)) continue;
        try {
          const x = loadProject(p.id), when = Date.parse(((x.exports || []).at(-1) || {}).at || x.created || 0) || 0;
          if (x.id === s.project.id || (best && when <= best.when)) continue;
          const xd = readDecisions(x), xo = { ...DEFAULTS, ...x.options, ...xd.options };
          best = { when, name: x.name || p.id, captionStyle: xo.captionStyle, captions: xo.captions, custom: xd.captionStyleCustom || null };
        } catch {}
      }
      return best;
    };
    const queued = line.waiting.includes(s.project.id), upToDate = s.s.export && s.s.export.status === "done";
    const r = planRequest(typeof body.text === "string" ? body.text : "", { words: s.s.words, kept: s.keptWords(d), sparkle: (d.sparkle || []).filter((wi) => s.s.words[wi]), options: o, custom: d.captionStyleCustom || null,
      lastLook: lastLook(), hasMusic: !!(s.s.sound && s.s.sound.music), busy: s.running || s.exporting, edited: !!s.s.edit,
      stage: queued ? "waiting" : s.running ? "working" : null, exported: upToDate, lastDid: !!s.chatDid });
    let reply = r.reply, did = false;
    if (r.patch) {
      if (r.patch.options) r.patch.options = cleanOptions(r.patch.options);
      const done = s.decide(r.patch);
      if (done && done.ok === false) reply = done.error || "That could not be done."; else if (done && done.same) reply = "It is already like that."; else did = true;
    } else if (r.action === "undo") { did = s.undo(); if (!did) reply = "There is nothing to undo."; }
    else if (r.action === "export") { if (s.running || s.exporting) reply = "I am already working on it."; else { s.export().catch((e) => s.fail(e)); did = true; } }
    s.chatDid = did && r.action !== "undo";                 // "I don't like it" takes back only what the chat itself just changed
    return json(res, 200, { reply, did, suggest: r.suggest || [] });
  }
  if (req.method === "POST" && action === "export") { if (s.running || s.exporting) return json(res, 409, { error: "Still working on the last one." }); s.export().catch((e) => s.fail(e)); return json(res, 200, { ok: true }); }
  if (req.method === "POST" && action === "reveal") {
    if (req.edithRemote) return json(res, 400, { error: `It is in the project folder on the Mac the app runs on: ${s.project.dir}` });
    const body = await readBody(req);
    const last = (s.project.exports || []).at(-1);
    const target = body.what === "export" && last ? P(s.project.dir, "exports", last.file) : s.project.dir;
    await run("/usr/bin/open", body.what === "export" && last ? ["-R", target] : [target], { allowFail: true });
    return json(res, 200, { ok: true });
  }
  return json(res, 404, { error: "Not found." });
}

function cleanOptions(o = {}) {
  const out = {};
  if (["tight", "natural"].includes(o.pacing)) out.pacing = o.pacing;
  if (["lime-pop", "clean", "one-word", "boxed"].includes(o.captionStyle)) out.captionStyle = o.captionStyle;
  for (const k of ["punchIn", "captions", "voiceClean"]) if (typeof o[k] === "boolean") out[k] = o[k];
  for (const k of ["names", "script", "goal"]) if (typeof o[k] === "string") out[k] = o[k].slice(0, k === "script" ? 20000 : 400);
  return Object.assign(out, soundAndLook(o));
}

function media(req, res, url) {
  const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);    // ["media", id, kind, file?]
  const project = loadProject(parts[1]);
  let file = null;
  if (parts[2] === "proxy.mp4") file = P(project.dir, "previews", "proxy.mp4");
  else if (parts[2] === "filmstrip.jpg") file = P(project.dir, "previews", "filmstrip.jpg");
  else if (parts[2] === "broll" && parts[3]) {                                          // the small preview of a b-roll clip, by the clip's name
    const meta = project.broll && Object.prototype.hasOwnProperty.call(project.broll, parts[3]) ? project.broll[parts[3]] : null;
    if (meta && typeof meta.preview === "string" && /^broll-[0-9a-f]{16}\.mp4$/.test(meta.preview)) file = P(project.dir, "previews", meta.preview);
  }
  else if (parts[2] === "export" && parts[3]) { file = P(project.dir, "exports", safeName(parts[3])); if (![".mp4", ".srt"].includes(path.extname(file).toLowerCase())) file = null; }
  if (!file || !inside(project.dir, file)) { res.writeHead(404); return res.end("Not found"); }
  sendFile(req, res, file);
}

const handler = async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.setHeader("Content-Security-Policy", "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  if (!allowed(req, url)) { res.writeHead(403); return res.end("Forbidden"); }
  try {
    if (url.pathname.startsWith("/api/")) return await api(req, res, url);
    if (url.pathname.startsWith("/media/")) return media(req, res, url);
    if (req.method !== "GET") { res.writeHead(405); return res.end(); }
    if (url.pathname === "/favicon.ico") { res.writeHead(204); return res.end(); }
    if (url.pathname.startsWith("/demo/")) {
      const name = url.pathname.slice(6);
      if (!DEMO_FILES.has(name)) { res.writeHead(404); return res.end("Not found"); }
      return sendFile(req, res, path.join(DEMO_DIR, name), { cache: "max-age=300" });
    }
    const rel = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
    const file = path.join(APP, rel);
    if (!inside(APP, file) || !exists(file) || rel === "render.html") { res.writeHead(404); return res.end("Not found"); }
    if (rel === "index.html") {
      res.setHeader("Set-Cookie", `${COOKIE}=${TOKEN}; HttpOnly; SameSite=Strict; Path=/${req.edithRemote ? "; Secure" : ""}`);
    }
    sendFile(req, res, file);
  } catch (e) {
    if (!res.headersSent) json(res, 500, { error: e.message || "Something went wrong." }); else res.end();
  }
};
// ---- the door for the user's own AI app ----------------------------------------------------------------------
// The AI app (Claude, ChatGPT) starts a small bridge program; the bridge talks to this app through a private socket file.
const BRIDGE = path.join(AGENT_DIR, "mcp", "server.mjs");
const NODE = exists("/opt/homebrew/bin/node") ? "/opt/homebrew/bin/node" : exists("/usr/local/bin/node") ? "/usr/local/bin/node" : process.execPath;
let door = null, assistants = [];
function connectInfo() {
  return { on: !!door, connected: assistants, apps: [
    { key: "claude", name: "Claude Code", note: "Also covers the Code tab in the Claude app.", found: [path.join(process.env.HOME || "", ".local/bin/claude"), "/opt/homebrew/bin/claude", "/usr/local/bin/claude"].some(exists),
      command: `claude mcp add --scope user --env EDITH_MCP_CLIENT=claude_code --transport stdio edith-edit -- ${NODE} ${BRIDGE}`, remove: "claude mcp remove edith-edit", then: "Start a new Claude session." },
    { key: "codex", name: "Codex and ChatGPT", note: "Codex and the ChatGPT app share this setting.", found: ["/opt/homebrew/bin/codex", "/usr/local/bin/codex", "/Applications/ChatGPT.app"].some(exists),
      command: `codex mcp add edith-edit --env EDITH_MCP_CLIENT=codex -- ${NODE} ${BRIDGE}`, remove: "codex mcp remove edith-edit", then: "Quit ChatGPT or Codex and open it again." },
  ], ask: ["Open my Edith edit project and tell me what you see.", "Find the earlier takes that are still in and cut them.", "Make the captions spell Claude Code right."] };
}
if (process.env.EDITH_NO_AGENT !== "1") {
  try {
    fs.mkdirSync(path.dirname(BRIDGE), { recursive: true, mode: 0o700 });
    fs.copyFileSync(path.join(APP, "../mcp/server.mjs"), BRIDGE);           // one stable place for the bridge, whatever folder the app runs from
    door = startAgentDoor({ version: "0.1.0", listProjects, getSession: (id) => session(id),
      onActivity: (a) => { const s = sessions.get(a.project); if (s) s.send("agent", {}, a); },
      onPresence: (names) => { assistants = names; for (const s of sessions.values()) s.send("assistants", {}, { names }); } });
  } catch (e) { console.error("The AI connector is off:", e.message); }
}

const server = http.createServer(handler);
// Node ends any request that takes over 5 minutes, which cut off big clips mid-copy. A copy is watched for silence instead (see the footage route);
// slow or never-finished request headers are still dropped after 60 s.
server.requestTimeout = 0; server.headersTimeout = 60000;

server.listen(PORT, "127.0.0.1", () => {
  // videos that were still waiting when the app last stopped take their place in the line again
  try { const was = JSON.parse(fs.readFileSync(LINE_FILE, "utf8")).waiting; if (Array.isArray(was) && was.length) { const q = joinLine(was.filter((x) => typeof x === "string").slice(0, 50)); if (q.running || q.waiting.length) console.log(`Carrying on with ${q.waiting.length + (q.running ? 1 : 0)} video(s) that were waiting.`); } } catch {}
  const url = `http://127.0.0.1:${PORT}/`;
  console.log(`Edith edit is running. Open ${url}`);
  console.log(`Projects are kept in ${PROJECTS_DIR}`);
  if (process.env.EDITH_OPEN === "1") run("/usr/bin/open", [url], { allowFail: true });
});
if (LINK_ON) console.log(`Private link for ${LINK_USERS.join(", ")}: https://${LINK_HOST}/ (needs "tailscale serve" pointing at this port)`);
// one bad file or one odd request must never take the whole app down
process.on("uncaughtException", (e) => console.error("Problem (app kept running):", e.message));
process.on("unhandledRejection", (e) => console.error("Problem (app kept running):", e && e.message ? e.message : e));
// Quit always quits: whatever goes wrong while tidying up, the app must not linger half-closed with a page still attached to it.
const quit = () => { try { for (const s of sessions.values()) s.stop(); if (door) door.close(); server.close(); } catch (e) { console.error("While closing:", e.message); } finally { process.exit(0); } };
process.on("SIGINT", quit); process.on("SIGTERM", quit);
