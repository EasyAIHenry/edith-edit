// Burned-in captions without any text library: a hidden browser draws them with the same code the preview uses,
// and ffmpeg lays the frames over the video. The browser is started with its own throwaway profile and is closed after.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { exists } from "./util.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BROWSERS = [
  process.env.EDITH_BROWSER,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
  "/Applications/Arc.app/Contents/MacOS/Arc",
].filter(Boolean);

export const findBrowser = () => BROWSERS.find(exists) || null;

class Cdp {
  constructor(ws) { this.ws = ws; this.id = 0; this.waiting = new Map(); ws.addEventListener("message", (e) => this.onMessage(e)); }
  onMessage(e) {
    const m = JSON.parse(typeof e.data === "string" ? e.data : Buffer.from(e.data).toString());
    const w = m.id && this.waiting.get(m.id); if (!w) return;
    this.waiting.delete(m.id);
    if (m.error) w.reject(new Error(m.error.message)); else w.resolve(m.result);
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.waiting.delete(id); reject(new Error("the caption renderer stopped answering")); }, 60000);
      this.waiting.set(id, { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } });
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }
}

/**
 * Draws the caption frames for an edit and writes one PNG per frame (links to the few distinct pictures).
 * Returns { pattern, y, frames, dir, cleanup } for ffmpeg, or null when there is no browser to draw with.
 */
export async function renderCaptionFrames({ captions, titles = [], sparks = [], style, custom, totalFrames, width = 1080, height = 1920, onProgress, onChild }) {
  const bin = findBrowser();
  if (!bin || (!captions.length && !titles.length && !sparks.length)) return null;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "edith-captions-"));
  const profile = path.join(dir, "profile");
  const child = spawn(bin, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check",
    "--disable-extensions", "--disable-background-networking", "--mute-audio", "--hide-scrollbars", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  if (onChild) onChild(child);
  const cleanup = () => { try { child.kill("SIGKILL"); } catch {} try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} };
  try {
    const wsUrl = await new Promise((resolve, reject) => {
      let buf = ""; const timer = setTimeout(() => reject(new Error("The caption renderer did not start in time.")), 90000);
      child.stderr.on("data", (d) => { buf += d.toString(); const m = buf.match(/DevTools listening on (ws:\/\/[^\s]+)/); if (m) { clearTimeout(timer); resolve(m[1]); } });
      child.on("exit", () => { clearTimeout(timer); reject(new Error("The caption renderer closed before it started.")); });
    });
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => { ws.addEventListener("open", resolve, { once: true }); ws.addEventListener("error", () => reject(new Error("Could not talk to the caption renderer.")), { once: true }); });
    const cdp = new Cdp(ws);
    const { targetId } = await cdp.send("Target.createTarget", { url: pathToFileURL(path.join(HERE, "../app/render.html")).href });
    const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
    const evaluate = async (expression) => {
      const r = await cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId);
      if (r.exceptionDetails) throw new Error("Caption renderer: " + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
      return r.result.value;
    };
    for (let i = 0; i < 100; i++) { if (await evaluate("window.__ready === true")) break; await new Promise((r) => setTimeout(r, 50)); }
    const band = await evaluate(`__edith.setup(${JSON.stringify(captions)}, ${JSON.stringify(style)}, ${JSON.stringify(custom || null)}, ${width}, ${height}, ${JSON.stringify(titles)}, ${JSON.stringify(sparks)})`);
    const { keys, unique } = await evaluate(`__edith.plan(${totalFrames})`);
    const fileOf = new Map();
    for (let i = 0; i < unique.length; i += 24) {
      const batch = unique.slice(i, i + 24);
      const pics = await evaluate(`__edith.render(${JSON.stringify(batch)})`);
      for (const s of batch) {
        const f = path.join(dir, `state-${fileOf.size}.png`);
        fs.writeFileSync(f, Buffer.from(pics[s.key].split(",")[1], "base64"));
        fileOf.set(s.key, f);
      }
      if (onProgress) onProgress(Math.min(1, (i + batch.length) / unique.length));
    }
    for (let f = 0; f < keys.length; f++) fs.symlinkSync(fileOf.get(keys[f]), path.join(dir, `f-${String(f).padStart(6, "0")}.png`));
    ws.close(); child.kill("SIGKILL");
    return { pattern: path.join(dir, "f-%06d.png"), y: band.y, bandHeight: band.h, frames: keys.length, pictures: unique.length, dir, cleanup: () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} } };
  } catch (e) { cleanup(); throw e; }
}
