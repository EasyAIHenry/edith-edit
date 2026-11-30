// Everything that touches ffmpeg / ffprobe. All calls use argument lists, never a shell string built from file names.
import fs from "node:fs";
import path from "node:path";
import { run, lineReader, which } from "./util.mjs";
import * as S from "./sound.mjs";
import { cameraOf } from "./looks.mjs";

export const FFMPEG = process.env.EDITH_FFMPEG || which("ffmpeg");
export const FFPROBE = process.env.EDITH_FFPROBE || which("ffprobe");

// ffmpeg decides what a file is by its contents, not its name. A playlist renamed ".mp4" could pull in other files,
// so inputs may only use the plain "file" protocol and must be a real video container.
const LOCAL = ["-protocol_whitelist", "file"];
// Every clip ffmpeg reads for us. "-reinit_filter 0": some clips change their colour tags partway through (a review render
// stitched from several exports does). ffmpeg then rebuilds its whole filter chain mid-file; with many parts joined that
// rebuild never finishes and the export hangs, and with one part it forgets how long it was told to read. Never rebuild.
const IN = [...LOCAL, "-reinit_filter", "0"];
const CONTAINERS = /\b(mov|mp4|matroska|webm|avi|mpegts)\b/;
let major = null;
export async function ffmpegMajor() {
  if (major == null) { const { stdout } = await run(FFMPEG, ["-version"], { allowFail: true }); const m = stdout.toString().match(/ffmpeg version n?(\d+)/); major = m ? Number(m[1]) : 7; }
  return major;
}

const STANDARD = [[24000, 1001], [24, 1], [25, 1], [30000, 1001], [30, 1], [50, 1], [60000, 1001], [60, 1]];
const ratio = (s) => { const [a, b] = String(s || "0/1").split("/").map(Number); return b ? a / b : 0; };

/** What is this file? Display size (rotation applied), frame rate, audio. */
export async function probe(file) {
  const { stdout } = await run(FFPROBE, ["-v", "error", ...LOCAL, "-print_format", "json", "-show_format", "-show_streams", file]);
  const j = JSON.parse(stdout.toString());
  if (!CONTAINERS.test(j.format?.format_name || "")) return { ok: false, reason: "This is not a video file Edith can read.", hasAudio: false };
  const v = (j.streams || []).find((s) => s.codec_type === "video" && !(s.disposition && s.disposition.attached_pic) && ratio(s.avg_frame_rate) > 0);
  const audio = (j.streams || []).filter((s) => s.codec_type === "audio");
  if (!v) return { ok: false, reason: "No video in this file.", hasAudio: audio.length > 0 };
  let rot = 0;
  for (const sd of v.side_data_list || []) if (typeof sd.rotation === "number") rot = sd.rotation;
  if (v.tags && v.tags.rotate) rot = Number(v.tags.rotate) || rot;
  const turned = Math.abs(rot) % 180 === 90;
  const srcFps = ratio(v.avg_frame_rate) || ratio(v.r_frame_rate) || 30;
  let best = STANDARD[0];
  for (const s of STANDARD) if (Math.abs(s[0] / s[1] - srcFps) < Math.abs(best[0] / best[1] - srcFps)) best = s;
  const duration = Number(v.duration) || Number(j.format?.duration) || 0;
  return {
    ok: true, duration, width: turned ? v.height : v.width, height: turned ? v.width : v.height, rotation: rot,
    srcFps, fpsStd: best, vcodec: v.codec_name, pixFmt: v.pix_fmt, transfer: v.color_transfer || null,
    colourSpace: v.color_space && v.color_space !== "unknown" ? v.color_space : null,
    camera: cameraOf({ tags: { ...(v.tags || {}), ...(j.format?.tags || {}) }, handlers: (j.streams || []).map((s) => s.tags?.handler_name).filter(Boolean), name: path.basename(file), brand: j.format?.tags?.major_brand || "", transfer: v.color_transfer || null }),
    hasAudio: audio.length > 0, audioTracks: audio.length, created: j.format?.tags?.creation_time || v.tags?.creation_time || null,
    size: Number(j.format?.size) || 0,
  };
}

/** Reels play at 24 to 30 frames a second. 50 and 60 are halved, the rest kept. Returns [num, den]. */
export function outputFps(std) {
  const f = std[0] / std[1];
  if (f > 40) return std[1] === 1001 ? [std[0] / 2, 1001] : [std[0] / 2, 1];
  return std;
}

/** The voice as 16 kHz mono samples (rumble below 90 Hz removed so the room hum does not count as sound). */
export async function readVoice(file, track = 0) {
  const { stdout } = await run(FFMPEG, ["-nostdin", "-v", "error", ...IN, "-i", file, "-map", `0:a:${track}`, "-vn", "-ac", "1", "-ar", "16000", "-af", "aresample=async=1:first_pts=0,highpass=f=90", "-f", "s16le", "-"]);
  const copy = new Int16Array(stdout.length >> 1);
  for (let i = 0; i < copy.length; i++) copy[i] = stdout.readInt16LE(i * 2);
  return copy;
}

// how the picture is fitted to 9:16 (fill the frame, crop the overflow, lean towards the top where faces are)
export const fit = (W, H) => `scale=${W}:${H}:force_original_aspect_ratio=increase:flags=lanczos,crop=${W}:${H}:(iw-${W})/2:(ih-${H})*0.35,setsar=1`;
// The same, plus the colour correction for a flat (log) clip when it has one (s.colour, a filter built by look.mjs).
// It runs after the picture is made small and while it is still 10-bit, so stretching the contrast does not band a plain wall.
// The preview and the export both come through here, which is why they match.
const fitted = (s, W, H) => (s.colour ? `${fit(W, H)},format=yuv420p10le,${s.colour}` : fit(W, H));

function progressReader(totalSec, onProgress) {
  return lineReader((line) => {
    const m = line.match(/^out_time_us=(\d+)/); if (m && onProgress && totalSec > 0) onProgress(Math.min(1, Number(m[1]) / 1e6 / totalSec));
  });
}

/**
 * A light copy of the whole raw sequence for the preview player (540x960, quick to seek).
 * sources: [{ path, frames, colour }] in order (colour: the correction filter for a flat clip, or ""); fps [num, den].
 */
export async function makeProxy({ sources, fps, out, onProgress, onChild }) {
  const F = `${fps[0]}/${fps[1]}`, total = sources.reduce((n, s) => n + s.frames, 0) / (fps[0] / fps[1]);
  const build = (hw) => {
    const args = ["-nostdin", "-v", "error", "-progress", "pipe:1", "-y"];
    for (const s of sources) { if (hw) args.push("-hwaccel", "videotoolbox"); args.push(...IN, "-i", s.path); }
    const parts = sources.map((s, i) => {
      const d = (s.frames / (fps[0] / fps[1])).toFixed(6);
      const a = s.hasAudio ? `[${i}:a:0]aresample=48000:async=1:first_pts=0,apad,atrim=end=${d},asetpts=PTS-STARTPTS[a${i}]` : `anullsrc=r=48000:cl=stereo,atrim=end=${d}[a${i}]`;
      return `[${i}:v:0]fps=${F},tpad=stop_mode=clone:stop=4,trim=end_frame=${s.frames},setpts=PTS-STARTPTS,${fitted(s, 540, 960)},format=yuv420p[v${i}];${a}`;
    });
    const cat = sources.map((_, i) => `[v${i}][a${i}]`).join("") + `concat=n=${sources.length}:v=1:a=1[v][a]`;
    args.push("-filter_complex", parts.join(";") + ";" + cat, "-map", "[v]", "-map", "[a]",
      "-c:v", "h264_videotoolbox", "-b:v", "3M", "-g", "12", "-c:a", "aac", "-b:a", "128k", "-ac", "2", "-movflags", "+faststart", out);
    return args;
  };
  fs.mkdirSync(path.dirname(out), { recursive: true });
  try { await run(FFMPEG, build(true), { collect: false, onStdout: progressReader(total, onProgress), onSpawn: onChild }); }
  catch { await run(FFMPEG, build(false), { collect: false, onStdout: progressReader(total, onProgress), onSpawn: onChild }); }
  return out;
}

/** A small copy of a b-roll clip for the preview window: picture only, fitted to 9:16 and coloured the way the export will. */
export async function makeBrollPreview({ file, out, fps, colour = "", onChild }) {
  const F = `${fps[0]}/${fps[1]}`;
  const build = (enc) => ["-nostdin", "-v", "error", "-y", "-t", "120", ...IN, "-i", file, "-an", "-map", "0:v:0", "-vf", `fps=${F},${fitted({ colour }, 540, 960)},format=yuv420p`,
    ...(enc === "hw" ? ["-c:v", "h264_videotoolbox", "-b:v", "3M"] : ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23"]), "-g", "12", "-movflags", "+faststart", out];
  fs.mkdirSync(path.dirname(out), { recursive: true });
  try { await run(FFMPEG, build("hw"), { collect: false, onSpawn: onChild }); }
  catch { await run(FFMPEG, build("sw"), { collect: false, onSpawn: onChild }); }
  return out;
}

/**
 * How alike two moments are: frame at `ta` of file `a` against frame at `tb` of file `b` (b is first fitted to a's shape).
 * Only the top 60% is compared, so captions at the bottom do not count. Returns 0 to 1 (1 = the same picture), or null.
 */
export async function frameMatch({ a, ta, b, tb, width, height, pre = "" }) {
  const small = "scale=180:320:flags=bilinear,crop=180:192:0:0,format=gray";
  const graph = `[0:v:0]${small}[x];[1:v:0]${pre ? pre + "," : ""}${fit(width, height)},${small}[y];[x][y]ssim`;
  const { stderr } = await run(FFMPEG, ["-nostdin", "-hide_banner", "-nostats", "-ss", Math.max(0, ta).toFixed(3), ...IN, "-i", a, "-ss", Math.max(0, tb).toFixed(3), ...IN, "-i", b, "-filter_complex", graph, "-frames:v", "1", "-f", "null", "-"], { collectErr: true, allowFail: true });
  const m = String(stderr).match(/All:([\d.]+)/);
  return m ? Number(m[1]) : null;
}

/**
 * frameMatch, forgiving by a frame or two: a b-roll shot that starts between two frames, or was filmed at another frame
 * rate than the edit, can be one frame out from where the sums say. The best match of the frames around tb is returned
 * (it stops as soon as one reaches `want`).
 */
export async function frameMatchNear({ a, ta, b, tb, width, height, pre = "", step = 1 / 25, want = 0.6 }) {
  let best = null;
  for (const k of [0, 1, -1, 2, -2]) {
    if (tb + k * step < 0) continue;
    const m = await frameMatch({ a, ta, b, tb: tb + k * step, width, height, pre }).catch(() => null);
    if (m != null && (best == null || m > best)) best = m;
    if (best != null && best >= want) break;
  }
  return best;
}

/** One strip of little frames for the picture track. Returns { file, tiles, every } */
export async function makeFilmstrip({ proxy, duration, out }) {
  const tiles = Math.max(8, Math.min(160, Math.round(duration / 2)));
  const every = duration / tiles;
  await run(FFMPEG, ["-nostdin", "-v", "error", "-y", "-i", proxy, "-vf", `fps=1/${every.toFixed(4)},scale=36:64,tile=${tiles}x1`, "-frames:v", "1", "-q:v", "5", out]);
  return { file: out, tiles, every, tileW: 36, tileH: 64 };
}

// one kept segment = one seek into its source file, so only the kept parts are ever decoded
function segmentInputs(segments, fpsNum) {
  const args = [];
  for (const s of segments) {
    const a = s.local0 / fpsNum, d = (s.local1 - s.local0) / fpsNum;
    args.push("-ss", a.toFixed(6), "-t", (d + 0.25).toFixed(6), ...IN, "-i", s.path);
  }
  return args;
}
/** Frames and seconds a piece takes in the finished cut (its footage, faster or slower when a speed was set). */
const outFrames = (s) => { const n = s.local1 - s.local0; return Number.isInteger(s.out) && s.out > 0 ? s.out : s.speed && s.speed !== 1 ? Math.max(1, Math.round(n / s.speed)) : n; };
function audioChain(segments, fpsNum) {
  return segments.map((s, i) => {
    const raw = (s.local1 - s.local0) / fpsNum, d = outFrames(s) / fpsNum, fade = Math.min(0.008, d / 4), fast = s.speed && s.speed !== 1;
    const src = s.hasAudio && !s.mute ? `[${i}:a:0]aresample=48000,aformat=channel_layouts=stereo` : `anullsrc=r=48000:cl=stereo`;
    // a speed change keeps the pitch of the voice (atempo), then the piece is cut to the exact length the picture has
    const tempo = fast ? `,atempo=${s.speed},apad,atrim=end=${d.toFixed(6)},asetpts=PTS-STARTPTS` : "";
    return `${src},apad,atrim=end=${raw.toFixed(6)},asetpts=PTS-STARTPTS${tempo},afade=t=in:d=${fade.toFixed(4)},afade=t=out:st=${(d - fade).toFixed(4)}:d=${fade.toFixed(4)}[a${i}]`;
  });
}

const audioOnly = (segments, fpsNum) => segmentInputs(segments, fpsNum).flatMap((x) => (x === "-i" ? ["-vn", "-i"] : [x]));
const joinedVoice = (segments, fpsNum) => audioChain(segments, fpsNum).join(";") + ";" + segments.map((_, i) => `[a${i}]`).join("") + `concat=n=${segments.length}:v=0:a=1[ac]`;
/** What the voice chain needs to know. sound: { clean, floorDb, speechDb } (see server/sound.mjs). */
const voiceOpts = (sound = {}) => ({ clean: sound.clean !== false, floorDb: sound.floorDb ?? null, speechDb: sound.speechDb ?? null });

/** First pass of loudness: the cut's voice, after its own chain (clean-up or not), measured so the second pass can set it exactly. */
export async function measureLoudness({ segments, fps, target = -14, sound = {} }) {
  const fpsNum = fps[0] / fps[1];
  const graph = joinedVoice(segments, fpsNum) + ";" + S.measureGraph({ ...voiceOpts(sound), target, labels: { voice: "ac", out: "o" } });
  const args = ["-nostdin", "-hide_banner", "-nostats", "-v", "info", ...audioOnly(segments, fpsNum), "-filter_complex", graph, "-map", "[o]", "-f", "null", "-"];
  const { stderr } = await ffmpegMany(args, { collectErr: true });
  return S.readLoudnorm(stderr);
}

/** Extra inputs (music file, effects stem) and the graph text that names them [music] and [sfx]. `first` = index of the first extra input. */
function soundInputs(sound = {}, first) {
  const args = [], pre = []; let n = first;
  if (sound.music) { args.push(...IN, "-i", sound.music.path); pre.push(`[${n++}:a:0]anull[music]`); }
  if (sound.sfxFile) { args.push(...IN, "-i", sound.sfxFile); pre.push(`[${n++}:a:0]anull[sfx]`); }
  return { args, pre };
}
const mixOpts = (sound = {}, loud, target, editSeconds) => ({ ...voiceOpts(sound), loud, target, hasMusic: !!sound.music, hasSfx: !!sound.sfxFile, editSeconds,
  musicLevelDb: sound.music?.levelDb ?? 0, musicLufs: sound.music?.lufs ?? null, musicSeconds: sound.music?.seconds ?? null, trimDb: sound.trimDb ?? 0 });

/**
 * The whole sound of the export rendered WITHOUT the picture (quick), each part kept on its own so it can be measured:
 * how loud the mix came out (music adds a little to the voice, so the real render is trimmed by the difference) and how far
 * the music sits under the voice. Returns { lufs, truePeak, voiceRms, musicRms } (music fields null without music).
 */
export async function soundAudit({ segments, fps, sound = {}, loud, target = -14, dir }) {
  const fpsNum = fps[0] / fps[1], total = segments.reduce((n, x) => n + outFrames(x), 0) / fpsNum;
  const extra = soundInputs(sound, segments.length);
  const graph = [joinedVoice(segments, fpsNum), ...extra.pre, S.mixGraph({ ...mixOpts(sound, loud, target, total), stems: true, labels: { voice: "ac" } })].join(";");
  const f = (name) => path.join(dir, `audit-${name}.part.wav`), parts = ["voice", ...(sound.music ? ["music"] : []), ...(sound.sfxFile ? ["sfx"] : [])];
  const graphFile = f("graph").replace(/\.wav$/, ".txt");
  fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(graphFile, graph);
  const args = ["-nostdin", "-hide_banner", "-nostats", "-v", "error", "-y", ...audioOnly(segments, fpsNum), ...extra.args,
    (await ffmpegMajor()) >= 7 ? "-/filter_complex" : "-filter_complex_script", graphFile, "-map", "[mix]", "-c:a", "pcm_s24le", f("mix")];
  for (const name of parts) args.push("-map", `[${name}_stem]`, "-c:a", "pcm_s24le", f(name));
  try {
    await ffmpegMany(args, { collect: false });
    const loudness = async (file) => S.readEbur128((await run(FFMPEG, ["-nostdin", "-hide_banner", "-nostats", ...IN, "-i", file, "-af", "ebur128=peak=true", "-f", "null", "-"], { collectErr: true })).stderr);
    const rms = async (file) => S.readAstats((await run(FFMPEG, ["-nostdin", "-hide_banner", "-nostats", ...IN, "-i", file, "-af", "astats=measure_overall=RMS_level+Peak_level:measure_perchannel=none", "-f", "null", "-"], { collectErr: true })).stderr).rms;
    const mix = await loudness(f("mix"));
    return { lufs: mix.lufs, truePeak: mix.truePeak, voiceRms: await rms(f("voice")), musicRms: sound.music ? await rms(f("music")) : null };
  } finally { for (const name of ["mix", ...parts]) fs.rmSync(f(name), { force: true }); fs.rmSync(graphFile, { force: true }); }
}

/** Length and loudness of a sound file (the user's music). */
export async function audioInfo(file) {
  const d = await run(FFPROBE, ["-v", "error", ...LOCAL, "-show_entries", "format=duration", "-of", "csv=p=0", file]);
  const { stderr } = await run(FFMPEG, ["-nostdin", "-hide_banner", "-nostats", ...IN, "-i", file, "-map", "0:a:0", "-af", "ebur128=peak=true", "-f", "null", "-"], { collectErr: true });
  const seconds = Number(d.stdout.toString().trim()) || 0, m = S.readEbur128(stderr);
  if (!(seconds > 0.2) || m.lufs == null) throw new Error(`${path.basename(file)} has no sound that can be used.`);
  return { seconds, lufs: m.lufs };
}

/** The first two seconds of a sound file as samples, for the user's own effects. */
export async function readEffect(file) {
  const { stdout } = await run(FFMPEG, ["-nostdin", "-v", "error", ...LOCAL, "-t", "2", "-i", file, "-map", "0:a:0", "-ac", "2", "-ar", String(S.SR), "-f", "s16le", "-"]);
  return S.soundFromPcm(stdout, { channels: 2, format: "s16le" });
}

/**
 * How much room noise the clean-up takes out, measured on the footage itself: the longest pauses and the longest phrases
 * are run through the voice chain, and the pauses are compared at the same gain the speech got. Returns dB removed, or null.
 */
export async function noiseAudit({ file, gaps, talks, sound = {} }) {
  if (!gaps.length || !talks.length) return null;
  const chain = S.voiceChain(voiceOpts(sound));
  const level = async (w, filter) => {
    const pre = Math.min(1, w.t0), d = w.t1 - w.t0;
    const af = `${filter ? filter + "," : ""}atrim=start=${pre.toFixed(3)},astats=measure_overall=RMS_level+Peak_level:measure_perchannel=none`;
    const { stderr } = await run(FFMPEG, ["-nostdin", "-hide_banner", "-nostats", "-ss", (w.t0 - pre).toFixed(3), "-t", (d + pre).toFixed(3), ...IN, "-i", file, "-vn", "-map", "0:a:0", "-af", `aresample=${S.SR},${af}`, "-f", "null", "-"], { collectErr: true });
    return S.readAstats(stderr).rms;
  };
  const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length, ok = (v) => typeof v === "number" && Number.isFinite(v);
  const tr = [], tc = [], gr = [], gc = [];
  for (const w of talks) { const a = await level(w, ""), b = await level(w, chain); if (ok(a) && ok(b)) { tr.push(a); tc.push(b); } }
  for (const w of gaps) { const a = await level(w, ""), b = await level(w, chain); if (ok(a) && ok(b)) { gr.push(a); gc.push(b); } }
  if (!tr.length || !gr.length) return null;
  const gain = mean(tc) - mean(tr);
  return { removedDb: mean(gr) + gain - mean(gc), speechAboveNoise: [mean(tr) - mean(gr), mean(tc) - mean(gc)] };
}

// Many inputs of one file need more open-file slots than macOS gives by default. The script text is fixed;
// every value still travels as its own argument.
function ffmpegMany(args, opts) {
  return run("/bin/sh", ["-c", 'ulimit -n 4096 2>/dev/null; exec "$0" "$@"', FFMPEG, ...args], opts);
}

/**
 * The real render: kept segments joined, fitted to 9:16, jump cuts punched in, captions laid over, voice levelled.
 * segments: [{ path, hasAudio, local0, local1, zoom }] with local frames in OUTPUT fps.
 * captions: { pattern, y, frames } or null.
 * broll: [{ path, t0, dur, from, colour }]: shots laid over the joined picture from t0 (seconds of the edit) for dur seconds,
 * starting `from` seconds into their own file. Picture only; the voice carries on underneath. Captions go on top of them.
 */
export async function renderCut({ segments, fps, out, width = 1080, height = 1920, captions, loud, target = -14, onProgress, onChild, encoder = "libx264", sound = {}, outFps = null, crf = 18, megabits = 12, broll = [] }) {
  const fpsNum = fps[0] / fps[1], F = `${fps[0]}/${fps[1]}`;
  const total = segments.reduce((n, s) => n + outFrames(s), 0) / fpsNum;
  const args = ["-nostdin", "-v", "error", "-progress", "pipe:1", "-y", ...segmentInputs(segments, fpsNum)];
  const capIndex = segments.length;
  if (captions) args.push("-framerate", F, "-i", captions.pattern);
  const extra = soundInputs(sound, segments.length + (captions ? 1 : 0));
  args.push(...extra.args);
  const brollFirst = segments.length + (captions ? 1 : 0) + extra.pre.length;
  for (const b of broll) args.push("-ss", Math.max(0, b.from).toFixed(3), "-t", (b.dur + 0.5).toFixed(3), ...IN, "-i", b.path);
  const video = segments.map((s, i) => {
    const n = s.local1 - s.local0, z = s.zoom || 1;
    const punch = z > 1.001 ? `,crop=iw/${z}:ih/${z}:(iw-iw/${z})/2:(ih-ih/${z})*0.38` : "";
    // a speed change: the frames are spread over the new length, then counted out again at the edit's frame rate
    // Faster: the frames to keep are picked by count (new frame k shows footage frame floor(k x speed)), so the part starts on
    // its first frame and ends on its last. Slower: the frames are spread over the new length and counted out again.
    const pick = s.speed > 1 ? `select='lt(ceil(n/${s.speed})*${s.speed},n+1)',setpts=N/(${fps[0]}/${fps[1]})/TB` : `setpts=PTS/${s.speed},fps=${F}`;
    const pace = s.speed && s.speed !== 1 ? `,${pick},tpad=stop_mode=clone:stop=4,trim=end_frame=${outFrames(s)},setpts=PTS-STARTPTS` : "";
    return `[${i}:v:0]fps=${F},tpad=stop_mode=clone:stop=4,trim=end_frame=${n},setpts=PTS-STARTPTS${pace}${punch},${fitted(s, width, height)},format=yuv420p[v${i}]`;
  });
  const cat = segments.map((_, i) => `[v${i}][a${i}]`).join("") + `concat=n=${segments.length}:v=1:a=1[vc][ac]`;
  // the sound: voice through its chain and set to the target, music stepped down under it, effects on top, one limiter at the end
  const tail = [...extra.pre, S.mixGraph({ ...mixOpts(sound, loud, target, total), labels: { voice: "ac", mix: "ao" } })];
  // b-roll: each shot is moved to its moment and laid over the picture only while it is meant to show
  let pic = "vc";
  broll.forEach((b, k) => {
    const n = Math.max(1, Math.round(b.dur * fpsNum)), a = b.t0.toFixed(4), z = (b.t0 + b.dur).toFixed(4);
    tail.push(`[${brollFirst + k}:v:0]fps=${F},tpad=stop_mode=clone:stop=${n},trim=end_frame=${n},setpts=PTS-STARTPTS+${a}/TB,${fitted(b, width, height)},format=yuv420p[bk${k}]`,
      `[${pic}][bk${k}]overlay=0:0:enable='between(t,${a},${z})':eof_action=pass[vb${k}]`);
    pic = `vb${k}`;
  });
  if (captions) tail.push(`[${capIndex}:v]format=rgba[cap]`, `[${pic}][cap]overlay=0:${captions.y}:format=auto:eof_action=pass[vo]`);
  // the cut is always made at the edit's own frame rate, so every cut lands on the frame it was planned on; a different
  // frame rate for the finished file is a last step on the joined picture
  const OUT = Array.isArray(outFps) && outFps[0] > 0 && outFps[1] > 0 ? `${outFps[0]}/${outFps[1]}` : F;
  tail.push(`[${captions ? "vo" : pic}]${OUT !== F ? `fps=${OUT},` : ""}format=yuv420p[vout]`);
  const graph = [...video, ...audioChain(segments, fpsNum), cat, ...tail].join(";");
  const graphFile = out + ".graph.txt";
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(graphFile, graph);
  args.push((await ffmpegMajor()) >= 7 ? "-/filter_complex" : "-filter_complex_script", graphFile, "-map", "[vout]", "-map", "[ao]");
  const q = Math.max(12, Math.min(28, Math.round(Number(crf) || 18))), mb = Math.max(2, Math.min(80, Math.round(Number(megabits) || 12)));
  if (encoder === "libx264") args.push("-c:v", "libx264", "-preset", "medium", "-crf", String(q), "-profile:v", "high");
  else args.push("-c:v", "h264_videotoolbox", "-b:v", `${mb}M`, "-profile:v", "high");
  args.push("-pix_fmt", "yuv420p", "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", "-r", OUT,
    "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2", "-movflags", "+faststart", out);
  try { await ffmpegMany(args, { collect: false, onStdout: progressReader(total, onProgress), onSpawn: onChild }); }
  finally { fs.rmSync(graphFile, { force: true }); }
  return { out, duration: total };
}

/** Read the finished file back: size, frame rate, length, loudness. */
export async function inspectExport(file) {
  const p = await probe(file);
  const { stderr } = await run(FFMPEG, ["-nostdin", "-hide_banner", "-nostats", "-i", file, "-vn", "-af", "ebur128=peak=true", "-f", "null", "-"], { collectErr: true, allowFail: true });
  const tail = stderr.slice(stderr.lastIndexOf("Summary:"));
  const I = tail.match(/I:\s+(-?[\d.]+) LUFS/), TP = tail.match(/Peak:\s+(-?[\d.]+) dBFS/);
  return { ...p, lufs: I ? Number(I[1]) : null, truePeak: TP ? Number(TP[1]) : null };
}

export async function encoders() {
  const { stdout } = await run(FFMPEG, ["-hide_banner", "-encoders"], { allowFail: true });
  const s = stdout.toString();
  return { x264: /\blibx264\b/.test(s), videotoolbox: /\bh264_videotoolbox\b/.test(s) };
}
