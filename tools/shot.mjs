#!/usr/bin/env node
// Dev check: drive the app in a hidden browser and save screenshots.
//   node tools/shot.mjs <outDir> <url> [script.js to eval after load] [count] [everyMs]
import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import { spawn } from "node:child_process";
import { findBrowser } from "../server/capframes.mjs";
const [outDir, url, evalFile, count = "1", every = "800"] = process.argv.slice(2);
fs.mkdirSync(outDir, { recursive: true });
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "edith-shot-"));
const size = process.env.SIZE || "1440,900";
const child = spawn(findBrowser(), ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--mute-audio", `--window-size=${size}`, "--autoplay-policy=no-user-gesture-required", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
const wsUrl = await new Promise((res) => { let b = ""; child.stderr.on("data", (d) => { b += d; const m = b.match(/DevTools listening on (ws:\/\/\S+)/); if (m) res(m[1]); }); });
const ws = new WebSocket(wsUrl); await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let id = 0; const wait = new Map(), logs = [];
ws.addEventListener("message", (e) => { const m = JSON.parse(e.data); if (m.id && wait.has(m.id)) { wait.get(m.id)(m); wait.delete(m.id); } else if (m.method === "Runtime.exceptionThrown") logs.push("EXCEPTION " + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text)); else if (m.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(m.params.type)) logs.push(m.params.type.toUpperCase() + " " + m.params.args.map((a) => a.value ?? a.description).join(" ")); else if (m.method === "Log.entryAdded" && m.params.entry.level === "error") logs.push("LOG " + m.params.entry.text + " " + (m.params.entry.url || "")); });
const send = (method, params = {}, sessionId) => new Promise((res, rej) => { const i = ++id; wait.set(i, (m) => (m.error ? rej(new Error(m.error.message)) : res(m.result))); ws.send(JSON.stringify({ id: i, method, params, ...(sessionId ? { sessionId } : {}) })); });
const { targetId } = await send("Target.createTarget", { url: "about:blank" });
const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
const S = (m, p) => send(m, p, sessionId);
await S("Runtime.enable"); await S("Log.enable"); await S("Page.enable");
const [w, h] = size.split(",").map(Number);
await S("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: Number(process.env.DPR || 1), mobile: false });
const base = new URL(url); await S("Page.navigate", { url: base.origin + "/" }); await new Promise((r) => setTimeout(r, 900));
if (base.hash) { await S("Runtime.evaluate", { expression: `location.hash = ${JSON.stringify(base.hash)}; location.reload()` }); await new Promise((r) => setTimeout(r, 1800)); }
if (evalFile && evalFile !== "-") { const r = await S("Runtime.evaluate", { expression: fs.readFileSync(evalFile, "utf8"), awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) logs.push("EVAL " + (r.exceptionDetails.exception?.description || r.exceptionDetails.text)); else if (r.result.value !== undefined) console.log("eval ->", JSON.stringify(r.result.value)); }
for (let i = 0; i < Number(count); i++) {
  const shot = await Promise.race([S("Page.captureScreenshot", { format: "jpeg", quality: 86 }), new Promise((r) => setTimeout(() => r(null), 8000))]);
  if (shot) fs.writeFileSync(path.join(outDir, `shot-${String(i).padStart(2, "0")}.jpg`), Buffer.from(shot.data, "base64")); else logs.push(`shot ${i} timed out`);
  if (i + 1 < Number(count)) await new Promise((r) => setTimeout(r, Number(every)));
}
console.log(logs.length ? logs.join("\n") : "no console errors");
ws.close(); child.kill("SIGKILL"); await new Promise((r) => child.on("exit", r)); await new Promise((r) => setTimeout(r, 300));
try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
process.exit(0);
