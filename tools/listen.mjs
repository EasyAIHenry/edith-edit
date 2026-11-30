#!/usr/bin/env node
// Debug: node tools/listen.mjs <16k-mono.wav> [tight|natural] ["names to spell right"]
// Prints what the engine hears and what it would cut. No video involved.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import * as A from "../server/analysis.mjs";
import { hear } from "../server/listen.mjs";

const [wav, pacing = "tight", names = ""] = process.argv.slice(2);
const buf = fs.readFileSync(wav);
const pcm = new Int16Array(buf.buffer, buf.byteOffset + 44, (buf.length - 44) >> 1);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "edith-listen-"));
const t0 = Date.now();
const { stats, atoms, words, total, model, relistened } = await hear({ pcm, dir: tmp, names, on: (st, d) => { if (st === "relisten") console.log(`  relistened ${d.t0.toFixed(2)}-${d.t1.toFixed(2)}: ${d.text}`); } });
console.log(`total ${total.toFixed(1)} s · floor ${stats.floor.toFixed(1)} dB · top ${stats.top.toFixed(1)} · thr ${stats.thr.toFixed(1)} · atoms ${atoms.length} · ${model} · relistened ${relistened} · ${((Date.now() - t0) / 1000).toFixed(1)} s`);
if (process.env.BOLD) A.markCuts(atoms, words, { bold: true });
const edit = A.buildEdit(atoms, words, { fps: 25, total, pacing });
const caps = A.buildCaptions(atoms, words, edit);
for (const a of atoms) {
  const tag = a.auto ? `CUT ${a.auto.kind.padEnd(11)}` : "keep           ";
  console.log(`${String(a.id).padStart(3)} ${a.t0.toFixed(2).padStart(7)}-${a.t1.toFixed(2).padStart(7)} pk${String(Math.round(a.peak)).padStart(4)}${a.flat != null ? ` fl${a.flat.toFixed(2)}` : "       "} ${tag} ${a.text || "·"}${a.auto ? `   <${a.auto.why}>` : ""}${a.flag ? `   !! ${a.flag}` : ""}`);
}
console.log("\n--- kept transcript");
console.log(atoms.filter((a) => !a.auto).map((a) => a.text).join(" "));
console.log("\n--- summary", JSON.stringify(A.summarise(atoms, edit)));
console.log(`segments ${edit.segments.length} · cuts ${edit.cuts.length} · captions ${caps.length}`);
console.log(caps.slice(0, 10).map((c) => `${String(c.f0).padStart(5)}-${String(c.f1).padStart(5)} ${c.text}  [${c.words.map((w) => w.f).join(",")}]`).join("\n"));
fs.rmSync(tmp, { recursive: true, force: true });
