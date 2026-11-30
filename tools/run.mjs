#!/usr/bin/env node
// End-to-end without the window: node tools/run.mjs "Project name" <clip> [clip...]   (options via env: PACING, STYLE, NAMES)
import { createProject, addFootage, saveProject } from "../server/project.mjs";
import { Session } from "../server/pipeline.mjs";

const [name, ...clips] = process.argv.slice(2);
const project = createProject({ name, options: { pacing: process.env.PACING || "tight", captionStyle: process.env.STYLE || "lime-pop", names: process.env.NAMES || "", retakes: process.env.RETAKES === "bold" ? "bold" : "careful" } });
for (const c of clips) { const e = await addFootage(project, c); console.log(`footage: ${e.name} (${e.stored})`); }
saveProject(project);
const s = new Session(project);
const t0 = Date.now(); let lastP = -1;
s.on("event", (e) => {
  const at = ((Date.now() - t0) / 1000).toFixed(1).padStart(6);
  if (e.type === "step") { const st = s.s.steps.find((x) => x.id === e.id); if (st) console.log(`${at}  [${st.status.padEnd(6)}] ${st.label}${st.detail ? " · " + st.detail : ""}`); }
  else if (e.type === "heard") console.log(`${at}    heard ${e.line.t0.toFixed(1)}: ${e.line.text.slice(0, 80)}`);
  else if (e.type === "relisten") console.log(`${at}    listened again ${e.line.t0.toFixed(1)}: ${e.line.text}`);
  else if (e.type === "export" || e.type === "proxy") { const p = Math.floor(((e.set.export || e.set.proxy).p || 0) * 10); if (e.type === "export" && p !== lastP) { lastP = p; console.log(`${at}    render ${p * 10}%`); } }
  else if (e.type === "exported") { console.log(`${at}  EXPORTED ${e.set.export.file}`); for (const c of e.set.export.checks) console.log(`          ${c.ok ? "PASS" : "LOOK"}  ${c.label} · ${c.detail}`); for (const n of e.set.export.notes) console.log("          note: " + n); }
  else if (e.type === "error") console.log(`${at}  ERROR ${e.set.error}`);
});
await s.run();
if (s.proxyDone) await s.proxyDone;
console.log(`done in ${((Date.now() - t0) / 1000).toFixed(1)} s · project folder: ${project.dir}`);
s.stop();
process.exit(0);
