#!/usr/bin/env node
// Dev: film the app in a hidden browser and save an MP4.
//   node tools/record.mjs <out.mp4> <url> <seconds> [script.js to eval once recording has started]
import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import { spawn, spawnSync } from "node:child_process";
import { findBrowser } from "../server/capframes.mjs";
const [out, url, seconds = "20", evalFile] = process.argv.slice(2);
const size = process.env.SIZE || "1440,900", [w, h] = size.split(",").map(Number);
const work = fs.mkdtempSync(path.join(os.tmpdir(), "edith-record-")), profile = path.join(work, "profile"), frames = path.join(work, "frames");
fs.mkdirSync(frames);
const child = spawn(findBrowser(), ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--mute-audio", `--window-size=${size}`, "--autoplay-policy=no-user-gesture-required", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
const wsUrl = await new Promise((res) => { let b = ""; child.stderr.on("data", (d) => { b += d; const m = b.match(/DevTools listening on (ws:\/\/\S+)/); if (m) res(m[1]); }); });
const ws = new WebSocket(wsUrl); await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let id = 0, sessionId = null; const wait = new Map(), shots = [], logs = [];
const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; wait.set(i, (m) => (m.error ? rej(new Error(m.error.message)) : res(m.result))); ws.send(JSON.stringify({ id: i, method, params, ...(sessionId ? { sessionId } : {}) })); });
ws.addEventListener("message", (e) => {
  const m = JSON.parse(e.data);
  if (m.id && wait.has(m.id)) { wait.get(m.id)(m); wait.delete(m.id); return; }
  if (m.method === "Page.screencastFrame") {
    const f = path.join(frames, `f-${String(shots.length).padStart(6, "0")}.jpg`);
    fs.writeFileSync(f, Buffer.from(m.params.data, "base64")); shots.push({ f, t: m.params.metadata.timestamp });
    send("Page.screencastFrameAck", { sessionId: m.params.sessionId }).catch(() => {});
  } else if (m.method === "Runtime.exceptionThrown") logs.push("EXCEPTION " + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
});
const { targetId } = await send("Target.createTarget", { url: "about:blank" });
sessionId = (await send("Target.attachToTarget", { targetId, flatten: true })).sessionId;
await send("Runtime.enable"); await send("Page.enable");
await send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false });
const base = new URL(url); await send("Page.navigate", { url: base.origin + "/" }); await new Promise((r) => setTimeout(r, 900));
if (base.hash) { await send("Runtime.evaluate", { expression: `location.hash = ${JSON.stringify(base.hash)}; location.reload()` }); await new Promise((r) => setTimeout(r, 1800)); }
await send("Page.startScreencast", { format: "jpeg", quality: 88, maxWidth: w, maxHeight: h, everyNthFrame: 1 });
if (evalFile) send("Runtime.evaluate", { expression: fs.readFileSync(evalFile, "utf8"), awaitPromise: true, returnByValue: true }).then((r) => { if (r.exceptionDetails) logs.push("EVAL " + (r.exceptionDetails.exception?.description || r.exceptionDetails.text)); else if (r.result.value !== undefined) console.log("eval ->", JSON.stringify(r.result.value)); }).catch((e) => logs.push("EVAL " + e.message));
await new Promise((r) => setTimeout(r, Number(seconds) * 1000));
await send("Page.stopScreencast").catch(() => {});
const t0 = shots[0]?.t ?? 0, end = shots.at(-1)?.t ?? 0;
const list = ["ffconcat version 1.0"]; shots.forEach((s, i) => { list.push(`file '${s.f}'`, `duration ${Math.max(0.01, (shots[i + 1]?.t ?? end + 0.2) - s.t).toFixed(4)}`); }); if (shots.length) list.push(`file '${shots.at(-1).f}'`);
fs.writeFileSync(path.join(work, "list.txt"), list.join("\n"));
const r = spawnSync("ffmpeg", ["-nostdin", "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", path.join(work, "list.txt"), "-vf", "fps=30,format=yuv420p", "-c:v", "libx264", "-preset", "medium", "-crf", "20", "-movflags", "+faststart", out]);
console.log(`${shots.length} frames over ${(end - t0).toFixed(1)} s -> ${out}`, r.status === 0 ? "ok" : r.stderr.toString().slice(-300));
if (logs.length) console.log(logs.join("\n"));
ws.close(); child.kill("SIGKILL"); await new Promise((res) => child.on("exit", res)); await new Promise((res) => setTimeout(res, 300));
try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
process.exit(0);
