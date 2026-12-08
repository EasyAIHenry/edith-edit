// Edith edit: the window. Everything on screen comes from real results sent by the engine;
// the cursors only pace those results so a person can follow what was done.
(() => {
  "use strict";
  const $ = (s, r = document) => r.querySelector(s);
  const enc = encodeURIComponent;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const ease = (p) => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2);
  const clock = (t) => { t = Math.max(0, t || 0); const m = Math.floor(t / 60), s = Math.floor(t - m * 60); return `${m}:${String(s).padStart(2, "0")}`; };
  /** Build an element. Text always goes in as text, never as HTML, so a file name or a spoken word can't inject anything. */
  function h(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) { if (v == null || v === false) continue; if (k === "class") e.className = v; else if (k.startsWith("on")) e.addEventListener(k.slice(2), v); else if (k === "dataset") Object.assign(e.dataset, v); else e.setAttribute(k, v === true ? "" : v); }
    for (const kid of kids.flat()) if (kid != null && kid !== false) e.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return e;
  }
  // The app gives this page a pass when the page is loaded, and makes a new one each time the app starts. A page left
  // open across a restart holds the old pass: fetch the page again (that hands over the new pass) and carry on.
  let renewing = null;
  const renewPass = () => (renewing = renewing || fetch("/", { cache: "no-store" }).then((r) => r.ok, () => false).finally(() => { setTimeout(() => { renewing = null; }, 1500); }));
  /** fetch, with one more try on a new pass when the app says the old one is no good. */
  async function fetchPass(path, opts) { let r = await fetch(path, opts); if (r.status === 403 && (await renewPass())) r = await fetch(path, opts); return r; }
  async function api(path, { method = "GET", body } = {}) {
    const r = await fetchPass(path, { method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || "That didn't work.");
    return j;
  }
  let toastTimer = null;
  /** A short note at the bottom. action = { label, run }: one button in it (the note then stays longer). */
  function toast(msg, bad = false, action = null) {
    const t = $("#toast"); t.textContent = msg; t.className = "toast" + (bad ? " bad" : "") + ($("#home").classList.contains("hidden") ? "" : " low");
    if (action) t.append(h("button", { class: "ghost small", type: "button", onclick: () => { t.classList.add("hidden"); action.run(); } }, action.label));
    toastAt = Date.now(); toastBad = bad;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.add("hidden"), action ? 12000 : bad ? 7000 : 3600);
  }
  let toastAt = 0, toastBad = false;
  /** Is a note showing that should not be replaced yet (a problem, or one that only just appeared)? */
  const toastBusy = () => !$("#toast").classList.contains("hidden") && (toastBad ? Date.now() - toastAt < 7000 : Date.now() - toastAt < 4000);
  // (when the video is left mid-animation the drawing has nothing to draw on: the animation stops quietly)
  let epoch = 0;                                         // goes up each time a video is opened or left: its animations stop there
  function tween(ms, fn) { return new Promise((res) => { const t0 = performance.now(); const mine = epoch; const step = (now) => { if (mine !== epoch) return; const p = clamp((now - t0) / ms, 0, 1); try { fn(p); } catch (e) { if (S) console.error(e); return res(); } if (p < 1) requestAnimationFrame(step); else res(); }; requestAnimationFrame(step); }); }

  // =====================================================================================================
  // START SCREEN
  // =====================================================================================================
  let away = false;                                     // true when this window is on another device (private link): files can only be copied in
  const picked = [];                                   // { name, size, path? (chosen), file? (dropped) }
  const choice = { pacing: "tight", captionStyle: "lime-pop", captions: true, many: "each" };       // many: several clips are "each" its own video, or takes of "one"
  const VIDEO = /\.(mp4|mov|m4v|mkv|avi|mts|webm)$/i;
  const SAMPLE = [{ text: "the way I like", f0: 0, f1: 40, words: [{ w: "the", f: 0 }, { w: "way", f: 3 }, { w: "I", f: 6 }, { w: "like", f: 9 }] }];

  async function loadHome() {
    let home; try { home = await api("/api/home"); } catch (e) { return toast(e.message, true); }
    away = !!home.remote;
    renderDemo(home.demo);
    const join = typeof home.waitlist === "string" && home.waitlist.startsWith("https://") ? home.waitlist : "";
    for (const [link, box] of [["#waitlist", "#waitlist"], ["#waitlist-2", "#demo-join"]]) { if (join) $(link).href = join; $(box).classList.toggle("hidden", !join); }
    // feedback: a form, and a public place for ideas when there is one. Both are only links out.
    const out = (v) => (typeof v === "string" && v.startsWith("https://") ? v : "");
    const fb = out(home.feedback), com = out(home.community);
    if (fb) $("#fb-form").href = fb; if (com) $("#fb-community").href = com;
    $("#fb-form").classList.toggle("hidden", !fb); $("#fb-community").classList.toggle("hidden", !com);
    for (const b of ["#feedback-home", "#feedback-top"]) $(b).classList.toggle("hidden", !fb && !com);
    $("#drop-how").textContent = away ? "They are copied to the Mac that runs Edith edit. One clip or several. MP4 or MOV." : "One clip or several. MP4 or MOV.";
    renderRecent(home);
    $("#recent-folder").textContent = `Projects live in ${home.folder}`;
    const missing = [];
    if (!home.tools.ffmpeg) missing.push("ffmpeg (the video tool) is not installed");
    if (!home.tools.speech) missing.push("the speech-to-text model is not installed");
    if (!home.tools.captionRenderer) missing.push("no Chrome-type browser was found, so captions will come as a separate .srt file instead of being burned in");
    $("#tools").classList.toggle("hidden", !missing.length);
    $("#tools").textContent = missing.length ? `Before you start: ${missing.join("; ")}.` : "";
    $("#go").disabled = !home.tools.ffmpeg || !home.tools.speech;
  }

  function renderStyles() {
    const box = $("#styles"); box.replaceChildren();
    const pick = (key) => { choice.captions = key !== "none"; if (key !== "none") choice.captionStyle = key; renderStyles(); };
    for (const [key, st] of Object.entries(EdithCaptions.STYLES)) {
      const cv = h("canvas", { width: 300, height: 116 });
      const ctx = cv.getContext("2d"), style = EdithCaptions.styleOf(key), sc = 300 / 1080 * 1.5;
      ctx.translate(150, 58); ctx.scale(sc, sc); ctx.translate(-540, -style.y * 1920);
      EdithCaptions.draw(ctx, 1080, 1920, SAMPLE, 12, style);
      box.append(h("button", { type: "button", class: "style" + (choice.captions && choice.captionStyle === key ? " on" : ""), title: st.note, onclick: () => pick(key) }, cv, h("b", {}, st.label)));
    }
    box.append(h("button", { type: "button", class: "style" + (!choice.captions ? " on" : ""), onclick: () => pick("none") }, h("div", { class: "none" }, "off"), h("b", {}, "No captions")));
  }

  function renderRecent(home) {
    const list = $("#recent-list"), q = home.queue || { running: null, waiting: [] };
    const metaOf = (p) => { const at = q.waiting.indexOf(p.id); return q.running === p.id || p.status === "working" ? "being edited now" : at >= 0 ? (at === 0 ? "waiting, next in line" : `waiting, ${at + 1} in line`)
      : p.edit ? `${clock(p.duration)} raw → ${clock(p.edit)} · ${p.exports ? `${p.exports} export${p.exports > 1 ? "s" : ""}` : "not exported yet"}` : p.status === "error" ? "stopped with a problem" : "not edited yet"; };
    const busy = (p) => q.running === p.id || q.waiting.includes(p.id);
    const rows = [...list.children], same = rows.length === home.projects.length && home.projects.every((p, i) => rows[i].dataset.id === p.id);
    if (same) home.projects.forEach((p, i) => { const m = rows[i].querySelector(".meta"), text = metaOf(p); if (m.textContent !== text) m.textContent = text; rows[i].classList.toggle("busy", busy(p)); rows[i].querySelector(".nm").textContent = p.name; });
    else list.replaceChildren(...home.projects.map((p) => h("button", { class: "proj" + (busy(p) ? " busy" : ""), type: "button", dataset: { id: p.id }, onclick: () => openProject(p.id) }, h("span", { class: "nm" }, p.name), h("span", { class: "meta" }, metaOf(p)))));
    $("#recent").classList.toggle("hidden", !home.projects.length);
    if (q.running || q.waiting.length) watchLine();                                   // something is in the line: keep this screen up to date
  }
  async function loadRecent() { try { renderRecent(await api("/api/home")); } catch {} }
  function renderPicked() {
    const box = $("#clips"); box.replaceChildren();
    for (const p of picked) box.append(h("div", { class: "clip" }, h("span", { class: "dot" }), h("span", { class: "nm" }, p.name), h("span", { class: "dim" }, p.size ? `${big(p.size)}, copied in` : p.path ? "stays where it is" : ""), p.file ? (p.bar = h("span", { class: "bar" }, h("i"))) : null,
      h("button", { class: "clip-x", type: "button", title: `Remove ${p.name}`, "aria-label": `Remove ${p.name}`, onclick: () => { if ($("#go").disabled) return; picked.splice(picked.indexOf(p), 1); if (!picked.length) $("#pname").value = ""; renderPicked(); } }, "×")));
    $("#setup").classList.toggle("hidden", !picked.length);
    $("#tips").classList.toggle("hidden", !!picked.length);
    $("#demo").classList.toggle("hidden", !!picked.length || !demo);
    if (picked.length && !$("#pname").value) $("#pname").value = picked[0].name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").slice(0, 60);
    const many = picked.length > 1, each = many && choice.many === "each";
    $("#many-field").classList.toggle("hidden", !many);
    $("#pname-field").classList.toggle("hidden", each);                      // separate videos are named after their clips
    $("#go").textContent = each ? `Edit ${picked.length} videos` : "Edit it";
    $("#setup-note").textContent = !many ? "" : each ? `${picked.length} videos, edited one after another. Each is named after its clip.` : `${picked.length} clips, joined into one video in the order they were filmed.`;
  }
  // ---- "See it work": a recording of a real edit, with the step it is on lit up beside it
  let demo = null;
  function renderDemo(d) {
    demo = d && d.steps && d.steps.length ? d : null;
    $("#demo").classList.toggle("hidden", !demo || !!picked.length);
    if (!demo) return;
    const v = $("#demo-video");
    $("#demo-title").textContent = demo.title; $("#demo-note").textContent = demo.note;
    if (!v.dataset.set) {
      v.dataset.set = "1"; if (demo.poster) v.poster = "/demo/poster.jpg"; v.src = "/demo/demo.mp4";
      const toggle = () => { if (v.paused) { v.dataset.stopped = ""; v.play().catch(() => {}); } else { v.dataset.stopped = "1"; v.pause(); } };
      v.addEventListener("click", toggle); $("#demo-toggle").addEventListener("click", toggle);
      const mark = () => {
        $("#demo-toggle").textContent = v.paused ? "▶" : "❚❚";
        if (!demo) return;
        let on = 0; demo.steps.forEach((s, i) => { if (v.currentTime >= s.t) on = i; });
        [...$("#demo-steps").children].forEach((li, i) => li.classList.toggle("on", i === on));
        $("#demo-fill").style.width = v.duration ? `${(v.currentTime / v.duration) * 100}%` : "0";
      };
      for (const ev of ["timeupdate", "play", "pause", "seeked"]) v.addEventListener(ev, mark);
      // it plays only while it is on screen, and never by itself for someone who asked for less motion
      const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      new IntersectionObserver(([e]) => { if (e.intersectionRatio >= 0.5 && !calm && !v.dataset.stopped) v.play().catch(() => {}); else if (e.intersectionRatio < 0.2) v.pause(); }, { threshold: [0, 0.2, 0.5, 1] }).observe(v);
    }
    $("#demo-steps").replaceChildren(...demo.steps.map((s) => h("li", { tabindex: "0", onclick: () => { v.currentTime = s.t + 0.05; v.dataset.stopped = ""; v.play().catch(() => {}); } }, h("b", {}, s.name), h("span", {}, s.text))));
  }

  const KINDS = "MP4, MOV, M4V, MKV, AVI, MTS or WEBM";
  function addFiles(files) {
    const list = [...files]; let skipped = [];
    for (const f of list) { if (VIDEO.test(f.name)) picked.push({ name: f.name, size: f.size, file: f }); else skipped.push(f.name); }
    if (!list.length) toast("Nothing came through as a file. Drag the clip from Finder, or use choose files.", true);
    else if (skipped.length) toast(skipped.length === 1 ? `${skipped[0]} was skipped: Edith reads ${KINDS}.` : `${skipped.length} files were skipped: Edith reads ${KINDS}.`, true);
    renderPicked();
  }
  /** Everything in a drop, including the clips inside a dropped folder (one level of folders deep is plenty for a shoot). */
  async function filesFromDrop(dt) {
    const entries = [...(dt.items || [])].map((i) => (i.webkitGetAsEntry ? i.webkitGetAsEntry() : null)).filter(Boolean);
    if (!entries.some((e) => e.isDirectory)) return [...dt.files];
    const out = [], asFile = (e) => new Promise((res) => e.file(res, () => res(null)));
    const readAll = async (dir) => { const r = dir.createReader(), all = []; for (;;) { const part = await new Promise((res) => r.readEntries(res, () => res([]))); if (!part.length) break; all.push(...part); } return all; };
    const walk = async (e, depth) => { if (e.isFile) { const f = await asFile(e); if (f && !f.name.startsWith(".")) out.push(f); } else if (e.isDirectory && depth < 3) for (const c of await readAll(e)) await walk(c, depth + 1); };
    for (const e of entries) await walk(e, 0);
    return out.filter((f) => VIDEO.test(f.name));
  }
  const big = (bytes) => (bytes >= 1073741824 ? `${(bytes / 1073741824).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1048576))} MB`);
  /** Copy one dropped clip into the project, saying how far it is and how long is left. */
  function upload(id, item, say) {
    return new Promise((resolve, reject) => {
      const x = new XMLHttpRequest(), t0 = performance.now();
      const failed = (why) => reject(new Error(why || `Could not copy ${item.name} into the project. Nothing was lost: the clip is still where it was.`));
      x.open("PUT", `/api/projects/${enc(id)}/footage?name=${enc(item.name)}`);
      x.upload.onprogress = (e) => {
        if (!e.lengthComputable) return;
        if (item.bar) item.bar.firstChild.style.width = `${(e.loaded / e.total) * 100}%`;
        const secs = (performance.now() - t0) / 1000, left = e.loaded > 0 && secs > 2 ? ((e.total - e.loaded) / e.loaded) * secs : null;
        say(`${big(e.loaded)} of ${big(e.total)}${left == null ? "" : left < 90 ? `, about ${Math.max(1, Math.round(left))} s left` : `, about ${Math.round(left / 60)} min left`}`);
      };
      x.onload = () => { if (x.status === 200) return resolve(); let why = ""; try { why = JSON.parse(x.responseText).error || ""; } catch {} failed(why); };
      x.onerror = () => failed(); x.onabort = () => failed();
      x.send(item.file);
    });
  }

  function bindHome() {
    const drop = $("#drop");
    const over = (on) => drop.classList.toggle("over", on);
    // a file dropped anywhere in the window is always taken by the app; otherwise the browser would open the video and leave the app
    for (const ev of ["dragenter", "dragover"]) window.addEventListener(ev, (e) => { e.preventDefault(); if (!$("#home").classList.contains("hidden")) over(true); });
    window.addEventListener("dragleave", (e) => { if (!e.relatedTarget) over(false); });
    window.addEventListener("drop", async (e) => {
      e.preventDefault(); over(false);
      const files = await filesFromDrop(e.dataTransfer);                         // read before anything else: the drop's contents expire with the event
      if ($("#home").classList.contains("hidden")) goHome();                     // dropped while a project is open: start a new video with it
      addFiles(files);
    });
    const input = $("#file-input");
    input.addEventListener("change", () => { addFiles(input.files); input.value = ""; });
    const choose = async () => {
      if (away) return input.click();                                            // on another device: this browser's own file chooser, then the clip is copied over
      try { const { paths } = await api("/api/pick", { method: "POST" }); for (const p of paths) picked.push({ name: p.split("/").pop(), path: p }); renderPicked(); }
      catch (e) { input.click(); }                                               // the Mac's own chooser could not open: the browser's still can
    };
    $("#choose").addEventListener("click", (e) => { e.stopPropagation(); choose(); });
    drop.addEventListener("click", choose);
    drop.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); choose(); } });
    for (const b of $("#pacing").children) b.addEventListener("click", () => { choice.pacing = b.dataset.v; for (const o of $("#pacing").children) o.classList.toggle("on", o === b); });
    $("#reset").addEventListener("click", () => { picked.length = 0; $("#pname").value = ""; renderPicked(); });
    for (const b of $("#many").children) b.addEventListener("click", () => { choice.many = b.dataset.v; for (const o of $("#many").children) o.classList.toggle("on", o === b); renderPicked(); });
    $("#setup").addEventListener("submit", async (e) => {
      e.preventDefault(); if (!picked.length) return;
      const go = $("#go"); go.disabled = true; go.textContent = "Setting up…";
      const { many, ...look } = choice, options = { ...look, names: $("#names").value };
      const nameOf = (p) => p.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim().slice(0, 60) || "My video";
      // separate videos: one project per clip. Takes of one video (or a single clip): one project with every clip in it.
      const groups = picked.length > 1 && many === "each" ? picked.map((p) => ({ name: nameOf(p), clips: [p] })) : [{ name: $("#pname").value || "My video", clips: [...picked] }];
      // two clips with the same file name (two cards both holding C0001): the videos get different names
      { const used = new Map(); for (const g of groups) { const k = g.name.toLowerCase(), n = (used.get(k) || 0) + 1; used.set(k, n); if (n > 1) g.name = `${g.name} (${n})`; } }
      const made = [], failed = [], notes = [];
      const batch = groups.length > 1 ? [...crypto.getRandomValues(new Uint8Array(6))].map((b) => b.toString(16).padStart(2, "0")).join("") : undefined;
      try {
        for (const [g, group] of groups.entries()) {
          const of = groups.length > 1 ? ` (video ${g + 1} of ${groups.length})` : "";
          let id = null;
          try {
            const r = await api("/api/projects", { method: "POST", body: { name: group.name, options, batch, paths: group.clips.filter((p) => p.path).map((p) => p.path) } });
            id = r.id;
            const drops = group.clips.filter((x) => x.file);
            for (const [i, p] of drops.entries()) await upload(id, p, (how) => { go.textContent = `Copying ${drops.length > 1 ? `clip ${i + 1} of ${drops.length}` : "your clip"} in${of}: ${how}`; });
            notes.push(...r.problems);                                         // a take that was left out of a video that still has others
            made.push({ id, name: group.name });
          } catch (err) {
            // the start failed: the empty project it may have left is taken away again (the app refuses if anything is in it)
            if (id) await fetchPass(`/api/projects/${enc(id)}`, { method: "DELETE" }).catch(() => {});
            if (groups.length === 1) throw err; failed.push(`${group.name}: ${err.message}`);
          }
        }
        if (!made.length) throw new Error(failed[0] || "Nothing could be started.");
        go.textContent = "Starting the edit…";
        let q = null; try { q = await api("/api/queue", { method: "POST", body: { ids: made.map((m) => m.id) } }); } catch (err) { notes.push(err.message); }      // they are made either way: opening one starts it
        picked.length = 0; $("#pname").value = ""; renderPicked();
        if (made.length > 1 || (q && q.running !== made[0].id)) watchLine(made.map((m) => m.id));
        openProject(made[0].id);
        const behind = q && q.running && q.running !== made[0].id;
        // said after the video has opened (opening clears the note that was showing)
        setTimeout(() => {
          if (failed.length) toast(`${failed.length} clip${failed.length > 1 ? "s" : ""} could not be used. ${failed[0]}`, true);
          else if (notes.length) toast(notes[0], true);
          else if (behind) toast(made.length > 1 ? `${made.length} videos. Another video is being edited now; yours start when it has finished, one after another.` : "Another video is being edited now. Yours starts when it has finished.");
          else if (made.length > 1) toast(`${made.length} videos. Edith edits them one after another; this is the first. The strip above the picture shows them all: click one to open it.`);
        }, 700);
      } catch (err) { toast(err.message, true); }
      go.disabled = false; renderPicked();
    });
  }

  // ---- the videos that were started together: a strip in the editor that is always there, so nobody thinks only one was made.
  /** The videos that belong with this one: the same batch, or (for videos made before batches had a name) made within seconds of each other. */
  function siblings(home, id) {
    const all = [...home.projects].sort((a, b) => String(a.created).localeCompare(String(b.created))), me = all.find((p) => p.id === id);
    if (!me) return [];
    if (me.batch) return all.filter((p) => p.batch === me.batch);
    const i = all.indexOf(me), near = (a, b) => !a.batch && !b.batch && Math.abs(Date.parse(a.created) - Date.parse(b.created)) < 4000;
    let lo = i, hi = i; while (lo > 0 && near(all[lo - 1], all[lo])) lo--; while (hi < all.length - 1 && near(all[hi], all[hi + 1])) hi++;
    return all.slice(lo, hi + 1);
  }
  function renderBatch(home) {
    const bar = $("#batch"), off = () => { bar.classList.add("hidden"); $("#editor").classList.remove("has-batch"); };
    if (!pid || !home) return off();
    const group = siblings(home, pid), q = home.queue || { running: null, waiting: [] };
    if (group.length < 2) return off();
    const state = (p) => (q.running === p.id || p.status === "working" ? ["now", "being edited"] : q.waiting.includes(p.id) ? ["wait", "waiting"] : p.status === "error" ? ["bad", "stopped"] : p.edit ? ["ready", p.exports ? "ready" : "edited"] : ["wait", "not edited yet"]);
    const ready = group.filter((p) => state(p)[0] === "ready").length;
    bar.replaceChildren(h("span", { class: "lead" }, `${group.length} videos · ${ready} ready`), ...group.map((p, i) => { const [cls, word] = state(p);
      return h("button", { type: "button", class: `${cls}${p.id === pid ? " on" : ""}`, title: `${p.name}: ${word}. Click to open it.`, onclick: () => { if (p.id !== pid) openProject(p.id); } }, h("span", { class: "nm" }, `${i + 1}. ${p.name}`), h("span", { class: "st" }, word)); }));
    bar.classList.remove("hidden"); $("#editor").classList.add("has-batch");
    const on = bar.querySelector(".on"); if (on && on.scrollIntoView) on.scrollIntoView({ block: "nearest", inline: "nearest" });
    return group.some((p) => ["now", "wait"].includes(state(p)[0]) && (q.running === p.id || q.waiting.includes(p.id) || p.status === "working"));
  }
  let batchTimer = null;
  /** Keep the strip right while this video is open: at once, then every few seconds for as long as one of its videos is still to come. */
  async function refreshBatch() {
    clearTimeout(batchTimer); const id = pid; if (!id) return renderBatch(null);
    let home; try { home = await api("/api/home"); } catch { return; }
    if (pid !== id) return;
    const more = renderBatch(home);
    if ((home.queue.running || home.queue.waiting.length)) watchLine();
    if (more) batchTimer = setTimeout(refreshBatch, 3000);
  }

  // ---- the line of videos waiting to be edited: say when the next one starts and how it all ended.
  // It follows whatever is in the line (not only what this page started), so a reload or a second window keeps up.
  let lineWatch = null;
  function watchLine(ids = []) {
    if (lineWatch) { for (const id of ids) lineWatch.seen.add(id); return; }
    const w = { seen: new Set(ids), running: null, pending: null, timer: null }; lineWatch = w;
    const tick = async () => {
      let home; try { home = await api("/api/home"); } catch { return; }
      if (lineWatch !== w) return;
      const q = home.queue || { running: null, waiting: [] }, name = (id) => (home.projects.find((p) => p.id === id) || {}).name || "a video";
      for (const id of [q.running, ...q.waiting]) if (id) w.seen.add(id);
      if (!$("#home").classList.contains("hidden")) renderRecent(home); else renderBatch(home);
      if (q.running && q.running !== w.running) {
        const first = w.running === null; w.running = q.running;
        if (!first && pid !== q.running) { const id = q.running; w.pending = () => toast(`Next video is being edited now: ${name(id)}.${q.waiting.length ? ` ${q.waiting.length} more waiting.` : ""}`, false, { label: "Watch it", run: () => openProject(id) }); }
      }
      if (!q.running && !q.waiting.length) {
        clearInterval(w.timer); lineWatch = null;
        const mine = home.projects.filter((p) => w.seen.has(p.id)), n = mine.length; if (n < 2) return;
        const bad = mine.filter((p) => p.status === "error").length, never = mine.filter((p) => p.status !== "error" && !p.edit).length, ready = n - bad - never;
        const parts = [`${ready} of ${n} videos are ready.`, bad ? `${bad} stopped with a problem: open ${bad > 1 ? "them" : "it"} on the start screen to see why.` : "", never ? `${never} ${never > 1 ? "have" : "has"} not been edited yet: open ${never > 1 ? "one" : "it"} to start it.` : ""].filter(Boolean);
        const say = () => toast(ready === n ? `All ${n} videos are ready. They are on the start screen.` : parts.join(" "), bad > 0, pid ? { label: "Start screen", run: goHome } : null);
        if (toastBusy()) setTimeout(say, 4200); else say();
        return;
      }
      if (w.pending && !toastBusy()) { const say = w.pending; w.pending = null; say(); }
    };
    w.timer = setInterval(tick, 3000);
  }

  // =====================================================================================================
  // EDITOR
  // =====================================================================================================
  let S = null, pid = null, es = null, tl = null, chain = Promise.resolve();
  const V = { live: false, replay: false, done: new Set(), active: null, shown: null, showCuts: false, mode: "edit", checksShown: 0, folds: new Set() };
  const atomEls = new Map();
  const fpsNum = () => (S && S.fps ? S.fps[0] / S.fps[1] : 25);
  const act = (fn) => { const mine = epoch; chain = chain.then(() => (mine === epoch ? fn() : undefined)).catch((e) => console.error(e)); };
  /** Send a change to the engine. Resolves true when it was taken, false (with the reason shown) when it was not. */
  const decide = (patch) => api(`/api/projects/${enc(pid)}/decide`, { method: "POST", body: patch }).then(() => true, (e) => { toast(e.message, true); return false; });

  function openProject(id) {
    epoch++; pid = id; S = null; chain = Promise.resolve(); relistens = 0; $("#toast").classList.add("hidden"); refreshBatch();
    Object.assign(V, { live: false, replay: false, adding: false, ended: false, done: new Set(), active: null, shown: null, showCuts: false, mode: "edit", checksShown: 0, folds: new Set() });
    $("#home").classList.add("hidden"); $("#editor").classList.remove("hidden");
    if (!tl) { tl = new EdithTimeline($("#tl")); tl.onSeek = seek; tl.onCut = toggleCut; tl.onMove = movePart; tl.onTrim = trimPart; tl.onShot = moveShot; tl.onSelect = renderTools; tl.onEdit = editCaption; tl.onTitle = moveTitle; tl.onEditTitle = editTitle; tl.onSound = moveSound; }
    hideCursors();
    if (es) es.close();
    listen(id);
  }
  /** The live line to the app. When the app is restarted the line drops for good: get a new pass and open it again. */
  let relisten = null, relistens = 0;
  function listen(id) {
    clearTimeout(relisten);
    es = new EventSource(`/api/projects/${enc(id)}/events`);
    const mine = es;
    es.onmessage = (m) => { relistens = 0; onEvent(JSON.parse(m.data)); };
    es.onerror = () => {
      if (es !== mine || mine.readyState !== 2) return;          // 2 = closed (the browser gave up); otherwise it retries by itself
      if (relistens >= 5) return toast("Lost touch with Edith edit. Check the app is running, then reload this page.", true);
      relisten = setTimeout(async () => { if (es !== mine || pid !== id) return; const ok = await renewPass(); if (es === mine && pid === id && ok) listen(id); }, 2000 * 2 ** relistens++);
    };
  }
  function goHome() {
    epoch++; clearTimeout(relisten); clearTimeout(batchTimer); $("#batch").classList.add("hidden"); $("#editor").classList.remove("has-batch"); relistens = 0; if (es) es.close(); es = null; video.pause(); S = null; pid = null; $("#toast").classList.add("hidden"); shutCapEdit();
    $("#editor").classList.add("hidden"); $("#home").classList.remove("hidden"); loadHome();
  }

  function onEvent(e) {
    if (e.type === "hello") { S = e.set; hydrate(); return; }
    if (!S) return;
    Object.assign(S, e.set || {});
    // the chat says "here is your first cut" only once there is one: check after anything that could have finished it
    if (pid && !chats.has(pid) && S.edit && !S.running) setTimeout(() => { if (pid && !chats.has(pid) && S && S.edit && !S.running) renderChat(); }, 0);
    switch (e.type) {
      case "queue": renderTop(); break;
      case "start":
        V.live = true; V.done = new Set(); V.shown = new Set(); V.active = null; V.checksShown = 0; V.showCuts = false; atomEls.clear();
        tl.set({ total: 0, peaks: null, edit: null, captions: [], sound: null, strip: null }); Object.assign(tl.v, { k: 0, rawIn: 0, wave: 0, marked: new Set(), caps: 0, play: null, scan: null });
        renderAll(); break;
      case "organised": tl.set({ total: S.total, fps: fpsNum() }); tl.fit(); renderTop(); act(animOrganise); break;
      case "levels": act(animLevels); break;
      case "scan": tl.v.scan = e.t; tl.touch(); if (V.live && !S.atoms.length) { const p = tl.point(e.t, "a"); swarm.move(team("listen")[0], p.x, p.y, 300); } break;
      case "heard": S.heard.push(e.line); appendHeard(e.line); break;
      case "lines": break;
      case "edit": if (V.live && !V.replay && !V.done.has("captions")) act(animEdit); else if (!V.replay) applyEdit(); break;
      case "proxy":
        // the colour was switched: the old preview stays on screen while the new one is made, so say what is happening once
        if (S.proxy.updating && !V.proxyNote && !S.running) toast("Updating the preview…");
        V.proxyNote = !!S.proxy.updating; updateStage(); break;
      case "filmstrip": loadStrip(); break;
      case "export": renderExport(); showExport(); break;
      case "exported": act(animExported); break;
      case "external": toast("Updated from the project folder."); break;
      case "adding": V.adding = true; renderExport(); renderInfo(); break;
      case "extended":                                        // more footage was listened to: it is on the end of the timeline now
        tl.set({ total: S.total, peaks: S.peaks }); renderTranscript(); renderTop();
        toast(`${e.added.length > 1 ? `${e.added.length} clips` : e.added[0]} added: ${e.phrases} new phrase${e.phrases === 1 ? "" : "s"}, at the end. Drag a part on the timeline to move it.`); break;
      case "note": toast(e.text, !!e.bad); renderPlan(); break;
      case "broll": tl.set({ broll: S.broll || [] }); break;        // a b-roll preview was made again
      case "idle": V.adding = false; renderExport(); renderInfo(); break;
      case "assistants": if (connect) { connect.connected = e.names; renderAi(false); } break;
      case "agent": showAgent(e); break;
      case "error": toast(S.error, true); break;
    }
    if (e.set && e.set.steps) renderPlan();
  }

  function hydrate() {
    V.live = !!S.running && !S.edit;
    tl.set({ total: S.total || 0, fps: fpsNum(), peaks: S.peaks, edit: S.edit, captions: S.captions, sound: S.sound, broll: S.broll || [], titles: S.titles || [], strip: null });
    if (S.edit) { Object.assign(tl.v, { k: 1, rawIn: 1, wave: 1, marked: null, caps: Infinity, music: 1, fx: Infinity }); V.shown = null; V.done = new Set(["organise", "listen", "deadair", "retakes", "captions", "sound"]); V.checksShown = 99; }
    else { Object.assign(tl.v, { k: 0, rawIn: S.total ? 1 : 0, wave: S.peaks ? 1 : 0, marked: new Set(), caps: 0 }); V.shown = new Set(); }
    V.adding = !!S.running && !!S.edit;                  // opened while footage is being added: it shows as busy until that is done
    // the first time an edited video is opened in this browser, the tools guide comes up by itself, once
    if (S.edit && !S.running) { try { if (!localStorage.getItem("edith-guide-seen")) $("#guide").classList.remove("hidden"); } catch {} }
    tl.fit(); loadStrip(); renderAll(); updateStage();
    // not edited yet: it joins the line (it starts at once when nothing else is being edited)
    if (!S.running && !S.queued && !S.atoms.length && S.project.sources.length && !S.error) api("/api/queue", { method: "POST", body: { ids: [pid] } }).catch((e) => toast(e.message, true));
    else if (!S.running && !S.queued && !S.atoms.length && S.error) { const id = pid; setTimeout(() => { if (pid === id) toast(S.error, true, { label: "Try again", run: () => api("/api/queue", { method: "POST", body: { ids: [id] } }).catch((e) => toast(e.message, true)) }); }, 400); }
  }
  function loadStrip() {
    if (!S.filmstrip) return;
    const img = new Image(); img.onload = () => tl.touch();
    img.src = `/media/${enc(pid)}/filmstrip.jpg?v=${S.filmstrip.v || 0}`;
    tl.set({ strip: { img, ...S.filmstrip } });
  }
  function renderAll() { renderTop(); renderTranscript(); renderPlan(); renderOptions(); renderAi(); renderExport(); renderInfo(); renderTools(); renderChat(); }

  // ---------------------------------------------------------------- top bar
  function renderTop() {
    const t = $("#title"); t.replaceChildren();
    if (!S) return;
    t.append(h("b", {}, S.project.name), " · 9:16");
    if (S.queued && !S.running) t.append(" · ", h("span", { class: "lime" }, S.queued === 1 ? "waiting, next in line" : `waiting, ${S.queued} in line`));
    if (S.total) {
      t.append(` · raw ${clock(S.total)}`);
      if (S.edit) { const shown = S.total - (S.total - S.edit.duration) * tl.v.k; t.append(" → edit ", h("span", { class: "lime" }, clock(shown))); }
    }
  }
  function renderInfo() {
    const el = $("#tl-info");
    if (!S || !S.edit) { el.textContent = S && S.total ? "Raw footage" : ""; $("#tl-order").classList.add("hidden"); return; }
    el.textContent = V.adding ? "Edith is working on the footage…" : `${S.edit.segments.length} kept parts · ${S.edit.cuts.length} cuts · ${clock(S.total - S.edit.duration)} taken out${S.edit.reordered ? " · parts moved" : ""}. Click a part, a caption or the voice to select it. "Tools guide" shows everything.`;
    $("#tl-order").classList.toggle("hidden", !S.edit.reordered);
  }
  // ---------------------------------------------------------------- cutting tools: select, split, delete, trim
  const editing = () => S && S.edit && !V.adding && !V.live && tl.kk() >= 0.999;
  function renderTools() {
    const ok = !!editing();
    // the box for a caption's words stays on its caption when the edit changes under it (a colour change finishing, the user's AI): nothing typed is lost
    if (capEditing && capEditing.kind === "title" && capEditing.draft) { if (!ok) shutCapEdit(); else placeCapEdit(); }
    else if (capEditing && capEditing.kind === "title") {
      if (!ok || !(S.titles || []).some((t) => t.id === capEditing.id && !t.hidden)) shutCapEdit();
      else { if (!tl.sel || tl.sel.kind !== "title" || tl.sel.id !== capEditing.id) { tl.sel = { kind: "title", id: capEditing.id }; tl.touch(); } placeCapEdit(); }
    } else if (capEditing) {
      const at = ok ? (S.capWords || []).findIndex((w) => w.includes(capEditing.word)) : -1;
      if (at < 0) shutCapEdit();
      else { capEditing.i = at; if (!tl.sel || tl.sel.kind !== "cap" || tl.sel.i !== at) { tl.sel = { kind: "cap", i: at }; tl.touch(); } placeCapEdit(); }
    }
    const sel = tl ? tl.sel : null;
    $("#tl-split").disabled = !ok; $("#tl-del").disabled = !ok || !sel; $("#tl-text").disabled = !ok;
    $("#tl-words").disabled = !ok || !sel || (sel.kind !== "cap" && sel.kind !== "title");
    const part = ok && sel && (sel.kind === "part" || sel.kind === "voice") ? S.edit.segments[sel.i] : null;
    $("#tl-del").textContent = !sel ? "Delete" : sel.kind === "broll" ? "Remove shot" : sel.kind === "title" ? "Remove text" : sel.kind === "sound" ? "Remove sound" : sel.kind === "cap" ? "Delete caption" : sel.kind === "voice" ? (part && part.mute ? "Voice on" : "Voice off") : "Delete";
    // speed belongs to a part: the menu wakes up when one is selected and shows how fast it plays
    const sp = $("#tl-speed"), pick = ok && sel && sel.kind === "part" ? S.edit.segments[sel.i] : null;
    const now = String(pick && pick.speed ? pick.speed : 1);
    for (const o of [...sp.options]) if (o.dataset.own) o.remove();
    if (![...sp.options].some((o) => o.value === now)) { const o = h("option", { value: now }, `${now}×`); o.dataset.own = "1"; sp.append(o); }
    sp.disabled = !pick; sp.value = now;
    const cb = $("#tl-caps"), nc = S ? S.capsHidden || 0 : 0;
    cb.classList.toggle("hidden", !nc); cb.textContent = "Show deleted captions";
    // shots whose moment was cut cannot be seen on the timeline: say so, and offer to clear them
    const lost = S && S.broll ? S.broll.filter((b) => b.hidden) : [], lostT = S && S.titles ? S.titles.filter((t) => t.hidden) : [], hb = $("#tl-hidden");
    hb.classList.toggle("hidden", !lost.length && !lostT.length);
    hb.textContent = [lost.length ? `${lost.length} hidden shot${lost.length > 1 ? "s" : ""}` : "", lostT.length ? `${lostT.length} hidden text${lostT.length > 1 ? "s" : ""}` : ""].filter(Boolean).join(", ");
  }
  /** The tools act on the edit, at the red line: from the finished video's tab, go to the edit first. */
  function onTheEdit() {
    if (V.mode === "edit") return true;
    setMode("edit", false); toast("You were watching the finished video. This is the edit now: put the red line where you want it and try again.");
    return false;
  }
  /** Split the part under the playhead in two, on the frame the red line is on. */
  function splitHere() {
    if (!editing()) return toast(V.showCuts ? "Hide the cuts first, then split." : "Wait until the edit has finished.");
    if (!onTheEdit()) return;
    const fps = fpsNum(), f = Math.round(video.currentTime * fps), seg = S.edit.segments.find((s) => f > s.f0 + 2 && f < s.f1 - 2);
    if (!seg) return toast("Put the red line inside a part, away from its edges, then split.");
    video.pause(); decide({ split: { t: f / fps } }).then((ok) => ok && toast("Split. Select a half to delete it, or drag it somewhere else."));
  }
  /** Delete: the selected part leaves the edit (its lines are cut, and can be brought back), or the selected b-roll shot is removed. */
  function deleteSelected() {
    const sel = tl.sel; if (!editing() || !sel) return;
    if (sel.kind === "broll") return void decide({ broll: { remove: sel.id } }).then((ok) => ok && toast("Shot removed. Undo puts it back."));
    if (sel.kind === "title") return void decide({ titles: { remove: sel.id } }).then((ok) => ok && toast("Text removed. Undo puts it back."));
    if (sel.kind === "sound") return void decide({ sounds: { remove: sel.id } }).then((ok) => ok && toast("Sound removed. Undo puts it back."));
    // a caption alone: its words lose their caption, the picture and the voice stay
    if (sel.kind === "cap") { const words = (S.capWords || [])[sel.i]; if (!words || !words.length) return; return void decide({ noCaption: { add: words } }).then((ok) => ok && toast("Caption deleted. The picture and the voice stay. Undo puts it back.")); }
    // the voice alone: off (or back on) for that part, the picture stays
    if (sel.kind === "voice") { const p = S.edit.segments[sel.i]; if (!p) return; const on = !p.mute; tl.keepSel = p.atoms[0]; return void decide({ mute: { atoms: p.atoms, on } }).then((ok) => ok && toast(on ? "Voice off for this part. The picture stays. Press Delete again to switch it back on." : "Voice back on.")); }
    const part = S.edit.segments[sel.i]; if (!part) return;
    if (S.edit.segments.length < 2) return toast("That is the only part left. An edit needs at least one.");
    const lines = {}; for (const id of part.atoms) lines[id] = "cut";
    video.pause(); decide({ lines }).then((ok) => ok && toast("Part deleted. Undo puts it back, or click its line in the transcript."));
  }
  /** Change the words of caption i: a small box opens just above it on the timeline. Only the words on screen change. */
  let capEditing = null;
  function editCaption(i) {
    if (!editing()) return toast(V.showCuts ? "Hide the cuts first, then change the words." : "Wait until the edit has finished.");
    const cap = (S.captions || [])[i], words = (S.capWords || [])[i]; if (!cap || !words || !words.length) return;
    const box = $("#cap-edit"), inp = $("#ce-text"), heard = (S.capHeard || [])[i];
    if (capEditing && capEditing.kind !== "title" && capEditing.word === words[0]) return void inp.focus();          // already open on this caption: keep what is typed
    video.pause();
    capEditing = { i, word: words[0], was: cap.text, project: pid };
    inp.value = cap.text; inp.maxLength = 60; $("#ce-style").classList.add("hidden");
    $("#ce-heard").classList.toggle("hidden", !heard);
    $("#ce-note").textContent = heard ? `Heard: ${heard}` : "Type what this caption should say. The voice does not change.";
    box.classList.remove("hidden"); placeCapEdit();
    inp.focus(); inp.select();
  }
  // ---- text on screen (titles): its own row on the timeline (T1), typed in the same box as caption words
  let titleMemo = null;
  /** The texts that show, in edit frames (what the preview draws; the export draws the same list). What is being typed shows as it is typed. */
  function titleFrames() {
    if (!S || !S.edit) return [];
    const fps = S.edit.fps, c = capEditing && capEditing.kind === "title" ? capEditing : null;
    if (!c && (!S.titles || !S.titles.length)) return [];
    if (!c && titleMemo && titleMemo.src === S.titles) return titleMemo.out;
    let list = (S.titles || []).filter((t) => !t.hidden).map((t) => ({ text: t.text, style: t.style, e0: t.e0, e1: t.e1, id: t.id }));
    if (c) {
      const text = $("#ce-text").value.trim().replace(/\s+/g, " ") || (c.draft ? "Your text" : ""), style = $("#ce-style").value || c.style;
      if (c.draft) list.push({ text, style, e0: c.draft.e0, e1: c.draft.e1 });
      else list = list.map((t) => (t.id === c.id ? { ...t, text: text || t.text, style } : t));
    }
    const out = list.sort((a, b) => a.e0 - b.e0).map((t) => ({ text: t.text, style: t.style, f0: Math.round(t.e0 * fps), f1: Math.round(t.e1 * fps) })).filter((t) => t.f1 > t.f0);
    if (!c) titleMemo = { src: S.titles, out };
    return out;
  }
  /**
   * Add text: a box opens where the red line is and the text shows on the picture as you type. Nothing is saved until
   * Enter, so cancelling leaves no trace. It never lands on top of another text: it starts after the one under the red line.
   */
  function addText() {
    if (!editing()) return toast(V.showCuts ? "Hide the cuts first, then add text." : "Wait until the edit has finished, then add text.");
    if (!onTheEdit()) return;
    if (capEditing) cancelCapEdit();
    if (!S.edit.segments.length) return toast("There is nothing in the edit to put text on.");
    if ((S.titles || []).length >= 30) return toast("A video holds up to 30 texts. Remove one first.", true);
    video.pause();
    const shown = (S.titles || []).filter((t) => !t.hidden).sort((a, b) => a.e0 - b.e0), total = S.edit.duration;
    let e = tl.rawToEdit(video.currentTime); if (e == null || !Number.isFinite(e)) e = 0;
    e = clamp(e, 0, Math.max(0, total - Math.min(3, total)));                       // near the end: early enough to be read
    for (const t of shown) if (e >= t.e0 - 0.05 && e < t.e1) e = t.e1;               // inside another text: straight after it
    const next = shown.find((t) => t.e0 > e + 0.01), room = Math.min(3, (next ? next.e0 : total) - e);
    if (room < 0.5) return toast("There is already text there. Put the red line where the picture is free and try again.");
    const box = $("#cap-edit"), inp = $("#ce-text"), pick = $("#ce-style");
    capEditing = { kind: "title", id: null, draft: { e0: e, e1: e + room, at: tl.editToRaw(e + 0.001), dur: +room.toFixed(3) }, was: "", style: "big", project: pid };
    tl.draft = capEditing.draft; tl.sel = null; tl.touch();
    inp.value = ""; inp.placeholder = "Your text"; inp.maxLength = 80;
    pick.replaceChildren(...Object.entries(EdithCaptions.TITLES).map(([k, st]) => h("option", { value: k, selected: k === "big", title: st.note }, st.label))); pick.classList.remove("hidden");
    $("#ce-heard").classList.add("hidden"); $("#ce-note").textContent = "Type the text. It shows on the picture as you type.";
    box.classList.remove("hidden"); placeCapEdit();
    video.currentTime = tl.editToRaw(Math.min(e + 0.25, e + room - 0.05));           // a moment into it, so the text is on the picture at full size
    inp.focus(); renderTools();
  }
  function editTitle(id) {
    if (!editing()) return;
    const t = (S.titles || []).find((x) => x.id === id && !x.hidden); if (!t) return;
    const box = $("#cap-edit"), inp = $("#ce-text"), pick = $("#ce-style");
    if (capEditing && capEditing.kind === "title" && capEditing.id === id) return void inp.focus();
    if (capEditing) cancelCapEdit();
    video.pause();
    capEditing = { kind: "title", id, was: t.text, style: t.style, project: pid };
    inp.value = t.text; inp.placeholder = ""; inp.maxLength = 80;
    pick.replaceChildren(...Object.entries(EdithCaptions.TITLES).map(([k, st]) => h("option", { value: k, selected: k === t.style, title: st.note }, st.label))); pick.classList.remove("hidden");
    $("#ce-heard").classList.add("hidden"); $("#ce-note").textContent = "Text on the picture. Pick how it looks.";
    box.classList.remove("hidden"); placeCapEdit();
    const e = tl.rawToEdit(video.currentTime); if (e == null || e < t.e0 + 0.15 || e >= t.e1) video.currentTime = tl.editToRaw(Math.min(t.e0 + 0.25, t.e1 - 0.05));
    inp.focus(); inp.select();
  }
  /** A text dragged on the timeline: its middle moves it, an edge makes it show longer or shorter. */
  function moveTitle(id, edge, by) {
    if (!editing()) return;
    const t = (S.titles || []).find((x) => x.id === id && !x.hidden); if (!t) return;
    const len = t.e1 - t.e0, set = { id };
    if (edge === "m") set.at = tl.editToRaw(clamp(t.e0 + by, 0, Math.max(0, S.edit.duration - 0.3)) + 0.001);
    else if (edge === "r") { set.at = tl.editToRaw(t.e0 + 0.001); set.dur = +clamp(len + by, 0.3, 120).toFixed(3); }     // where it starts goes too: its own moment may have been cut
    else { const d = clamp(by, -t.e0, len - 0.3); set.at = tl.editToRaw(t.e0 + d + 0.001); set.dur = +(len - d).toFixed(3); }
    decide({ titles: { set } });
  }
  function placeCapEdit() {
    const box = $("#cap-edit"), r = (capEditing && (capEditing.kind === "title" ? tl.titleRect(capEditing.id) : tl.capRect(capEditing.i))) || { left: 120, top: window.innerHeight - 260 };
    box.style.left = `${clamp(r.left - 10, 10, window.innerWidth - box.offsetWidth - 10)}px`;
    box.style.top = `${Math.max(10, r.top - box.offsetHeight - 8)}px`;
  }
  /** Cancel: the box shuts. A text that was only just added and never typed over is taken away again. */
  function cancelCapEdit() { shutCapEdit(); }
  /** A click somewhere else: a new text that was typed is kept (it would be a shame to lose it); anything else is left as it was. */
  function clickAwayCapEdit() {
    const c = capEditing; if (!c) return;
    if (c.kind === "title" && c.draft && $("#ce-text").value.trim()) return void saveCaption($("#ce-text").value);
    shutCapEdit();
  }
  function shutCapEdit() { if (!capEditing) return; capEditing = null; if (tl && tl.draft) { tl.draft = null; tl.touch(); } $("#ce-text").placeholder = ""; $("#cap-edit").classList.add("hidden"); if (document.activeElement && document.activeElement.closest && document.activeElement.closest("#cap-edit")) document.activeElement.blur(); }
  async function saveCaption(text) {
    const c = capEditing; if (!c || c.busy || c.project !== pid) return;
    if (c.kind === "title") {
      const words = String(text || "").trim().replace(/\s+/g, " "), style = $("#ce-style").value, project = pid;
      if (c.draft ? !words : words === c.was && style === c.style) return shutCapEdit();
      c.busy = true;
      let r; try { r = await api(`/api/projects/${enc(project)}/decide`, { method: "POST", body: { titles: c.draft ? { add: { text: words, at: c.draft.at, dur: c.draft.dur, style } } : { set: { id: c.id, text: words, style } } } }); } catch (e) { c.busy = false; return toast(e.message, true); }
      if (capEditing === c) shutCapEdit();
      if (pid !== project) return;
      if (r.made) { for (let k = 0; k < 40 && S && pid === project && !(S.titles || []).some((t) => t.id === r.made); k++) await new Promise((res) => setTimeout(res, 50)); if (S && pid === project && (S.titles || []).some((t) => t.id === r.made && !t.hidden)) tl.select({ kind: "title", id: r.made }); }
      return void toast(words ? "Text set. Drag it on the T1 row to move it; drag its edges to change how long it shows." : "Text removed. Undo puts it back.");
    }
    if (text != null) { text = text.trim().replace(/\s+/g, " "); if (text === c.was) return shutCapEdit(); }
    c.busy = true;
    const project = pid;
    let r; try { r = await api(`/api/projects/${enc(project)}/decide`, { method: "POST", body: { captionText: { word: c.word, text } } }); } catch (e) { c.busy = false; return toast(e.message, true); }
    if (capEditing === c) shutCapEdit();
    if (pid !== project) return;
    const again = r.again;
    if (text == null) toast("This caption shows what was heard again.");
    else if (!text) toast("Caption deleted. The picture and the voice stay. Undo puts it back.");
    else if (again) toast(`Changed here. "${again.word}" is in ${again.count} more caption${again.count > 1 ? "s" : ""}.`, false, { label: `Change ${again.count > 1 ? "them all" : "it too"} to "${again.to}"`, run: () => { if (pid === project) decide({ wordFixes: { [again.key]: again.to } }).then((ok) => ok && toast(`Every "${again.word}" now reads "${again.to}".`)); } });
    else toast("Caption changed. Undo puts it back.");
  }
  /** The selected part plays at this speed from now on (1 = as filmed). */
  function setSpeed(value) {
    const sel = tl.sel; if (!editing() || !sel || sel.kind !== "part") return renderTools();
    const part = S.edit.segments[sel.i]; if (!part) return;
    tl.keepSel = part.atoms[0]; video.pause();
    decide({ speed: { atoms: part.atoms, value } }).then((ok) => ok && toast(value === 1 ? "Back to normal speed." : `This part now plays at ${value}×. The voice keeps its pitch.`));
  }
  /** An edge of a part was dragged by `by` seconds (to the right is positive). */
  function trimPart(i, side, by) {
    if (!editing()) return;
    const part = S.edit.segments[i]; if (!part) return;
    by *= part.speed || 1;                                // the drag is in seconds of the edit; the trim is in seconds of footage
    const atom = side === "in" ? part.atoms[0] : part.atoms[part.atoms.length - 1], cur = (S.decisions.trim || {})[atom] || [0, 0];
    tl.keepSel = part.atoms[0]; video.pause();
    decide({ trim: side === "in" ? { atom, in: +(cur[0] + by).toFixed(3) } : { atom, out: +(cur[1] - by).toFixed(3) } });
  }
  /** A b-roll shot was dragged: its middle ("m") moves it, its left or right edge changes where it starts or how long it shows. */
  function moveShot(id, edge, by) {
    if (!editing()) return;
    const b = (S.broll || []).find((x) => x.id === id && !x.hidden); if (!b) return;
    const len = b.e1 - b.e0, set = { id };
    if (edge === "m") set.at = tl.editToRaw(clamp(b.e0 + by, 0, Math.max(0, S.edit.duration - 0.3)) + 0.001);
    else if (edge === "r") { set.at = tl.editToRaw(b.e0 + 0.001); set.from = +b.from.toFixed(3); set.dur = +clamp(len + by, 0.3, b.length - b.from).toFixed(3); }
    else { const d = clamp(by, -Math.min(b.from, b.e0), len - 0.3); set.at = tl.editToRaw(b.e0 + d + 0.001); set.from = +(b.from + d).toFixed(3); set.dur = +(len - d).toFixed(3); }
    decide({ broll: { set } });
  }
  /** Add b-roll: pick a clip, it is copied into the project, and laid over the edit from the red line for 3 seconds. */
  async function addBroll(file) {
    if (!editing()) return toast(V.showCuts ? "Hide the cuts first, then add b-roll." : "Wait until the edit has finished, then add b-roll.");
    if (S.export.status === "working") return toast("Edith is exporting. Add b-roll when it has finished.");
    if (!onTheEdit()) return;
    const fps = fpsNum(), f = video.currentTime * fps, segs = S.edit.segments, at = (segs.find((s) => f >= s.f0 && f < s.f1 - 2) ? f : segs[0].f0) / fps + 0.002;
    let r;
    try {
      if (file) {
        if (!VIDEO.test(file.name)) return toast(`Edith reads ${KINDS}.`, true);
        toast(`Copying ${file.name} in…`);
        const res = await fetchPass(`/api/projects/${enc(pid)}/broll?name=${enc(file.name)}`, { method: "PUT", body: file });
        r = await res.json().catch(() => ({})); if (!res.ok) return toast(r.error || `Could not add ${file.name}.`, true);
      } else {
        if (away) return $("#broll-input").click();
        let paths; try { paths = (await api("/api/pick", { method: "POST" })).paths; } catch { return $("#broll-input").click(); }
        if (!paths.length) return;
        toast("Getting the clip ready…");
        r = await api(`/api/projects/${enc(pid)}/broll`, { method: "POST", body: { path: paths[0] } });
      }
    } catch (e) { return toast(e.message, true); }
    if (!(await decide({ broll: { add: { file: r.name, at, dur: Math.min(3, r.duration) } } }))) return;
    toast("B-roll added at the red line. Drag it, or drag its edges, on the B1 row.");
  }

  /** A part was dragged on the timeline: `from` and `to` are places in the edit (to = the part it should play just before; past the end = last). */
  function movePart(from, to) {
    if (!S || !S.edit || V.adding || V.live) return;
    const segs = S.edit.segments, part = segs[from]; if (!part) return;
    video.pause();
    decide({ move: { atoms: part.atoms, before: to < segs.length ? segs[to].atoms[0] : null } }).then((ok) => ok && toast(`Part ${from + 1} moved${to >= segs.length ? " to the end" : to === 0 ? " to the start" : ""}. Undo puts it back.`));
  }
  function renderExport() {
    const b = $("#export"), fill = b.firstElementChild, label = b.lastElementChild, ex = S ? S.export : { status: "none" };
    const waitingOnShow = V.live && !V.done.has("captions");
    b.className = "export"; fill.style.width = "0";
    if (!S || !S.edit || waitingOnShow) { b.disabled = true; label.textContent = "Export video"; return; }
    if (ex.status === "working") { b.disabled = true; fill.style.width = `${Math.round((ex.p || 0) * 100)}%`; label.textContent = ex.p ? `Exporting ${Math.round(ex.p * 100)}%` : "Exporting…"; }
    else if (ex.status === "done") { b.disabled = false; b.classList.add("done"); label.textContent = "Exported ✓"; }
    else if (ex.status === "stale") { b.disabled = false; b.classList.add("stale"); label.textContent = "Export again"; }
    else { b.disabled = !!S.running; label.textContent = ex.status === "error" ? "Try export again" : "Export video"; }
    $("#tabs").children[1].disabled = !(ex.status === "done" || ex.status === "stale");
    renderTools();
  }

  // ---------------------------------------------------------------- transcript
  function atomState(a) {
    const d = S.decisions.lines[a.id];
    const cut = d === "cut" || (d !== "keep" && !!a.auto);
    return { cut, kind: d === "cut" ? "your cut" : a.auto ? a.auto.kind : null, shown: !V.shown || V.shown.has(a.id), mine: d != null };
  }
  const kindClass = (k) => (k === "your cut" ? "k-yours" : k === "repeat" ? "k-repeat" : k === "false start" ? "k-false" : k === "retake" ? "k-retake" : "k-dead");
  function styleAtom(a) {
    const el = atomEls.get(a.id); if (!el) return;
    const st = atomState(a), on = st.cut && st.shown;
    el.className = "atom" + (on ? ` cut ${kindClass(st.kind)}` : "") + (a.flag && !st.cut ? " flag" : "");
    el.title = on ? `${st.kind === "your cut" ? "You cut this" : `Cut: ${st.kind}${a.auto ? ` (${a.auto.why})` : ""}`}. Click to bring it back.` : a.flag && !st.cut ? `${a.flag} Click to cut it.` : "Click to cut this.";
    const chip = el.previousElementSibling && el.previousElementSibling.classList.contains("chip") ? el.previousElementSibling : null;
    if (chip) chip.classList.toggle("hidden", !on);
  }
  function renderTranscript() {
    const body = $("#t-body"); body.replaceChildren(); atomEls.clear();
    if (!S) return;
    $("#t-hint").textContent = S.atoms.length ? "click a line to cut or keep it" : "";
    if (!S.atoms.length) {
      if (!S.heard.length) body.append(h("div", { class: "t-empty" }, S.running ? "Listening to your footage…" : "The words show up here as Edith listens."));
      for (const l of S.heard) body.append(h("div", { class: "t-line heard" }, l.text));
      return;
    }
    const rows = [], moved = V.shown === null && S.edit && S.edit.reordered;
    // parts were moved: a line whose halves now play in different places is shown as two lines, each where it is heard
    const pieces = (line) => {
      if (!moved) return [line];
      const out = [[]]; let lastE = null, lastT = 0;
      for (const id of line.atoms) {
        const a = S.atoms[id], e = a && a.text && !atomState(a).cut ? tl.rawToEdit(a.t0 + 0.001) : null;
        if (e != null && lastE != null && (e < lastE - 0.01 || e - lastE > a.t0 - lastT + 0.3)) out.push([]);
        out[out.length - 1].push(id); if (e != null) { lastE = e; lastT = a.t0; }
      }
      return out.filter((x) => x.length).map((atoms, k) => ({ id: `${line.id}.${k}`, atoms, t0: S.atoms[atoms[0]].t0 }));
    };
    for (const line of S.lines.flatMap(pieces)) {
      const row = h("div", { class: "t-line" }, h("span", { class: "t-time", onclick: () => seek(line.t0) }, clock(line.t0)));
      row.dataset.t = line.t0;
      let prevKind = null, any = false, allCut = true; const kinds = new Set();
      for (const id of line.atoms) {
        const a = S.atoms[id]; if (!a || !a.text) continue;
        const st = atomState(a); any = true; if (st.cut) kinds.add(st.kind); else allCut = false;
        if (st.cut && st.kind !== prevKind) row.append(h("span", { class: `chip ${st.kind === "your cut" ? "yours" : ["um", "breath"].includes(st.kind) ? "dead" : ""}${st.shown ? "" : " hidden"}` }, st.kind));
        prevKind = st.cut ? st.kind : null;
        const el = h("span", { onclick: () => toggleAtom(a) }, a.text + " ");
        atomEls.set(a.id, el); row.append(el); styleAtom(a);
        if (a.flag && !st.cut) row.append(h("button", { class: "chip warn", type: "button", title: `${a.flag} Click to cut it.`, onclick: () => { const lines = {}; for (const id of a.maybe && a.maybe.length ? a.maybe : [a.id]) lines[id] = "cut"; decide({ lines }); } }, "check: cut it?"));
      }
      if (any) rows.push({ row, line, allCut, kinds });
    }
    // while the cuts are still being shown one by one, everything stays open
    const fold = V.shown === null;
    // parts were moved: the lines are listed in the order they are heard. A line that is cut stays under the kept line filmed before it.
    if (moved) {
      let carry = -1;
      rows.forEach((r, i) => {
        let k = Infinity; for (const id of r.line.atoms) { const a = S.atoms[id]; if (a && a.text && !atomState(a).cut) k = Math.min(k, tl.rawToEdit(a.t0 + 0.001)); }
        if (k === Infinity) k = carry; else carry = k; r.key = k; r.i = i;
      });
      rows.sort((a, b) => a.key - b.key || a.i - b.i);
    }
    for (let i = 0; i < rows.length; i++) {
      if (!fold || !rows[i].allCut) { body.append(rows[i].row); continue; }
      let j = i; const kinds = new Set(); while (j < rows.length && rows[j].allCut) { for (const k of rows[j].kinds) kinds.add(k); j++; }
      const key = rows[i].line.id, open = V.folds.has(key), n = j - i;
      const inner = h("div", { class: "t-folded" + (open ? "" : " hidden") }, rows.slice(i, j).map((r) => r.row));
      const label = () => `${V.folds.has(key) ? "▾" : "▸"} ${n} line${n > 1 ? "s" : ""} cut · ${[...kinds].join(", ")}`;
      const btn = h("button", { class: "t-fold", type: "button", title: "See what was cut here. Click a line inside to bring it back.", onclick: () => { if (V.folds.has(key)) V.folds.delete(key); else V.folds.add(key); inner.classList.toggle("hidden"); btn.textContent = label(); } }, label());
      body.append(btn, inner); i = j - 1;
    }
  }
  function appendHeard(line) {
    if (S.atoms.length) return;
    const body = $("#t-body"); const empty = $(".t-empty", body); if (empty) empty.remove();
    const el = h("div", { class: "t-line heard" }, line.text); body.append(el); body.scrollTop = body.scrollHeight;
    tl.v.scan = line.t1; tl.touch();
    carryLine(el, line.t1);
  }
  function toggleAtom(a) {
    const st = atomState(a), lines = {};
    const set = (x, want) => { lines[x.id] = (want === "keep" && !x.auto) || (want === "cut" && x.auto) ? null : want; };
    if (!st.cut) set(a, "cut");
    else {                                              // bring back the whole struck-out run this phrase belongs to
      const line = S.lines.find((l) => l.atoms.includes(a.id)), ids = line ? line.atoms : [a.id], at = ids.indexOf(a.id);
      const same = (id) => { const s = atomState(S.atoms[id]); return s.cut && s.kind === st.kind; };
      let i0 = at, i1 = at; while (i0 > 0 && same(ids[i0 - 1])) i0--; while (i1 < ids.length - 1 && same(ids[i1 + 1])) i1++;
      for (let i = i0; i <= i1; i++) set(S.atoms[ids[i]], "keep");
    }
    decide({ lines });
  }
  function toggleCut(cut) {
    if (!cut.atoms.length) return toast("That is just silence between lines. Pick Natural pacing if you want longer pauses.");
    const lines = {};
    for (const id of cut.atoms) { const a = S.atoms[id]; lines[id] = a.auto ? "keep" : null; }
    decide({ lines });
  }
  function applyEdit() {
    tl.set({ edit: S.edit, captions: S.captions, sound: S.sound, broll: S.broll || [], titles: S.titles || [] });
    Object.assign(tl.v, { marked: null, caps: Infinity, rawIn: 1, wave: 1, music: 1, fx: Infinity }); if (!V.showCuts) tl.v.k = 1;
    V.shown = null; tl.fit(); playSeg = -1; V.ended = false;
    const top = $("#t-body").scrollTop; renderTranscript(); $("#t-body").scrollTop = top;
    renderTop(); renderPlan(); renderOptions(); renderExport(); renderInfo(); renderTools();
    if (!$("#sfx-lib").classList.contains("hidden")) renderSfx();
  }

  // ---------------------------------------------------------------- plan panel
  function shownStatus(st) {
    if (!V.live) return st.status;
    if (V.replay && ["organise", "listen"].includes(st.id)) return V.done.has(st.id) ? st.status : V.active === st.id ? "active" : "wait";
    if (["deadair", "retakes", "captions", "sound"].includes(st.id)) return V.done.has(st.id) ? st.status : V.active === st.id ? "active" : "wait";
    if (["export", "checks"].includes(st.id) && !V.done.has("captions")) return "wait";
    if (st.id === "checks" && st.status === "done" && V.checksShown < (S.export.checks || []).length) return "active";
    return st.status;
  }
  function renderPlan() {
    if (!S) return;
    const box = $("#steps"); box.replaceChildren();
    for (const st of S.steps) {
      const status = shownStatus(st);
      box.append(h("div", { class: `step ${status}` }, h("div", { class: "tick" }), h("div", {}, h("b", {}, st.label), status !== "wait" && st.detail ? h("small", {}, st.detail) : null)));
    }
    const checks = $("#checks"), list = S.export.checks || [], gate = V.live && !V.done.has("captions");
    checks.replaceChildren(); checks.classList.toggle("hidden", !list.length || gate);
    if (list.length && !gate) {
      checks.append(h("h3", {}, "CHECKS"));
      list.forEach((c, i) => checks.append(h("div", { class: `check ${c.ok ? "" : "look"} ${i < V.checksShown ? "show" : ""}` }, h("i", {}, c.ok ? "✓" : "!"), h("div", {}, h("b", {}, c.label), h("small", {}, c.detail)))));
    }
    const res = $("#result"), ex = S.export, ready = (ex.status === "done" || ex.status === "stale") && V.checksShown >= list.length && !gate;
    res.replaceChildren(); res.classList.toggle("hidden", !ready);
    if (ready) {
      res.append(h("b", {}, ex.status === "stale" ? "You changed the edit since this export." : "Your video is ready."), h("div", { class: "dim" }, `${ex.file} · ${clock(ex.duration)}`),
        h("div", { class: "row" }, h("button", { class: "ghost small", type: "button", onclick: () => setMode("final", true) }, "Play it"), h("button", { class: "ghost small", type: "button", onclick: () => api(`/api/projects/${enc(pid)}/reveal`, { method: "POST", body: { what: "export" } }) }, "Show in Finder")));
      for (const n of ex.notes || []) res.append(h("div", { class: "note" }, n));
      // the moment the edit is done is the moment to offer a different feel
      res.append(h("div", { class: "try" }, "Want a different feel? Try a style, then export again:"), styleChips({ ...S.project.options, ...(S.decisions.options || {}) }));
    }
  }
  // One-click styles: each sets a handful of choices in one go, and picking another undoes it.
  const STYLES = [
    ["Punchy", "Fast pace, bright captions, a punch-in on the cuts, soft effects", { pacing: "tight", captions: true, captionStyle: "lime-pop", punchIn: true, sfx: "soft" }],
    ["Clean", "Natural pace, plain white captions, no punch-in, no effects", { pacing: "natural", captions: true, captionStyle: "clean", punchIn: false, sfx: "off" }],
    ["One word", "One big word at a time, fast pace", { pacing: "tight", captions: true, captionStyle: "one-word", punchIn: true, sfx: "off" }],
    ["Boxed", "The spoken word on a box, fast pace", { pacing: "tight", captions: true, captionStyle: "boxed", punchIn: true, sfx: "off" }],
    ["No captions", "Only the cut, nothing on screen", { captions: false, sfx: "off" }],
  ];
  function styleChips(o) {
    const cur = { pacing: o.pacing, captions: o.captions !== false, captionStyle: o.captionStyle, punchIn: o.punchIn !== false, sfx: o.sfx === "soft" ? "soft" : "off" };
    return h("div", { class: "style-row" }, STYLES.map(([name, note, set]) =>
      h("button", { class: "chip-btn" + (Object.entries(set).every(([k, v]) => cur[k] === v) ? " on" : ""), type: "button", title: note, onclick: () => { decide({ options: set }); toast(`Style: ${name}. ${note}.`); } }, name)));
  }
  /** Is this font on the device the page is open on? (Text set in it is a different width from both stand-in faces.) */
  const fontSeen = new Map();
  function hasFont(family) {
    if (family === "system-ui" || !family) return true;
    if (fontSeen.has(family)) return fontSeen.get(family);
    const ctx = document.createElement("canvas").getContext("2d"), probe = "mmmwwwlliI10 Qgy@";
    const w = (f) => { ctx.font = `72px ${f}`; return ctx.measureText(probe).width; };
    const yes = w(`"${family}", monospace`) !== w("monospace") || w(`"${family}", serif`) !== w("serif");
    fontSeen.set(family, yes); return yes;
  }
  /** The caption font menu: the library, plus the font the user's own AI set if it is not one of ours. */
  function fontRows(sel) {
    const F = EdithCaptions, custom = S.decisions.captionStyleCustom || {}, own = custom.font ? F.fontName(custom.font) : "";
    const lib = own ? F.fontOfName(own) : null, here = /^(127\.0\.0\.1|localhost)$/.test(location.hostname);
    const opts = [["", "The style's own"], ...F.FONTS.filter((f) => !here || hasFont(f.family)).map((f) => [f.key, f.label]), ...(own && !lib ? [["*", `${own.slice(0, 26)} (added)`]] : [])];
    const set = (key) => {
      if (key === "*") return;
      const f = F.FONTS.find((x) => x.key === key);
      decide({ captionStyleCustom: F.withFont(custom, f ? f.family : "") }).then((ok) => ok && toast(f ? `Captions are in ${f.label} now.` : "Captions use the style's own font again."));
    };
    const missing = here && own && !lib && !hasFont(own);
    return [
      h("div", { class: "opt", title: "The letters the captions are set in. These fonts come with every Mac, so the export always matches what you see." }, "Caption font", sel(lib ? lib.key : own ? "*" : "", opts, set)),
      missing ? h("p", { class: "opt-note" }, `"${own}" is not installed on this Mac, so the captions fall back to Helvetica Neue. Install it in Font Book, or pick a font above.`) : null,
      h("p", { class: "opt-note" }, "Want a font that is not in the list? Connect your Claude or ChatGPT (Codex) under YOUR OWN AI and ask for it by name."),
    ].filter(Boolean);
  }
  function renderOptions() {
    const box = $("#options"); box.replaceChildren(); if (!S) return;
    const o = { ...S.project.options, ...(S.decisions.options || {}) };
    const sel = (value, opts, on) => { const s = h("select", { onchange: (e) => on(e.target.value) }, opts.map(([v, t]) => h("option", { value: v, selected: v === value }, t))); return s; };
    const sw = (on, fn) => h("button", { class: "switch" + (on ? " on" : ""), type: "button", role: "switch", "aria-checked": String(!!on), onclick: () => fn(!on) });
    box.append(h("h3", {}, "TRY A STYLE"), styleChips(o));
    box.append(h("h3", {}, "LOOK AND PACE"),
      h("div", { class: "opt" }, "Pace", sel(o.pacing, [["tight", "Tight"], ["natural", "Natural"]], (v) => decide({ options: { pacing: v } }))),
      h("div", { class: "opt" }, "Captions", sel(o.captions === false ? "none" : o.captionStyle, [...Object.entries(EdithCaptions.STYLES).map(([k, s]) => [k, s.label]), ["none", "No captions"]], (v) => decide({ options: v === "none" ? { captions: false } : { captions: true, captionStyle: v } }))),
      ...fontRows(sel),
      h("div", { class: "opt", title: "Careful only cuts a line when the same words are said again, and marks the rest for you to check. Bold also cuts what is probably an earlier take." }, "Retakes", sel(o.retakes === "bold" ? "bold" : "careful", [["careful", "Careful"], ["bold", "Bold"]], (v) => decide({ options: { retakes: v } }))),
      h("div", { class: "opt", title: "Auto: flat (log) footage is corrected. If your looks library has the camera maker's own look for that camera, it is used and the brightness is balanced; otherwise the picture is measured and corrected. Or pick a look yourself." }, "Colour",
        sel(o.colour === "off" || o.colour === "fix" ? o.colour : o.colour === "look" && (S.looks || []).some((l) => l.name === o.look) ? `look:${o.look}` : "auto",
          [["auto", "Auto"], ["fix", "Measured fix"], ...(S.looks || []).map((l) => [`look:${l.name}`, l.label.slice(0, 34)]), ["off", "Leave as filmed"], ["+", "Add a look file (.cube)…"]],
          (v) => (v === "+" ? addLook() : v.startsWith("look:") ? decide({ options: { colour: "look", look: v.slice(5) } }) : decide({ options: { colour: v } })))),
      h("div", { class: "opt" }, "Punch in on jump cuts", sw(o.punchIn !== false, (v) => decide({ options: { punchIn: v } }))));
    // ---- sound: decided here, heard in the finished video
    const files = (S.sound && S.sound.files) || { music: [], sfx: [] }, short = (n) => n.replace(/\.[^.]+$/, "").slice(0, 26);
    const music = files.music.includes(o.music) ? o.music : "";
    box.append(h("h3", {}, "SOUND"),
      h("div", { class: "opt", title: "Turns the room noise down, evens out loud and quiet words, and sets the level. Off keeps your voice as recorded, only set to the right level." }, "Voice clean-up", sw(o.voiceClean !== false, (v) => decide({ options: { voiceClean: v } }))),
      h("div", { class: "opt", title: "A music file of your own, played quietly under your voice. It steps down while you speak." }, "Music",
        sel(music, [["", "No music"], ...files.music.map((n) => [n, short(n)]), ["+", "Add a music file…"]], (v) => (v === "+" ? addSound("music") : decide({ options: { music: v } })))));
    if (music) box.append(h("div", { class: "opt" }, "Music level", sel(String(o.musicLevel || 0), [["-6", "Quieter"], ["0", "Normal"], ["3", "Louder"]], (v) => decide({ options: { musicLevel: Number(v) } }))));
    box.append(
      h("div", { class: "opt", title: "A soft whoosh or pop where the picture punches in or out, never louder than your voice. Needs Punch in on jump cuts." }, "Sound effects",
        sel(o.sfx === "soft" ? "soft" : "off", [["off", "Off"], ["soft", "Soft, on the cuts"]], (v) => decide({ options: { sfx: v } }))),
      o.sfx === "soft" ? h("div", { class: "opt" }, files.sfx.length ? `${files.sfx.length} sound${files.sfx.length > 1 ? "s" : ""} of your own` : "Built-in whoosh and pop", h("button", { class: "mini", type: "button", title: "A file with whoosh or pop in its name replaces the built-in one.", onclick: () => addSound("sfx") }, "Use my own…")) : null,
      h("div", { class: "opt-note" }, "The preview plays your sound effects and sparkle chimes. Music and the voice clean-up are heard in the finished video."),
      h("button", { class: "mini", type: "button", onclick: openSfx }, "Sound effects library…"));
    // ---- how the finished file is written
    box.append(h("h3", {}, "EXPORT"),
      h("div", { class: "opt", title: "The size of the finished 9:16 video. 1080p is right for Instagram, TikTok and Shorts." }, "Size", sel(o.exportSize || "1080", [["720", "720p (small)"], ["1080", "1080p (HD)"], ["2160", "4K"]], (v) => decide({ options: { exportSize: v } }))),
      h("div", { class: "opt", title: "Same as footage keeps the frame rate your camera filmed at (50 and 60 are halved)." }, "Frame rate", sel(o.exportFps || "auto", [["auto", "Same as footage"], ["24", "24"], ["25", "25"], ["30", "30"]], (v) => decide({ options: { exportFps: v } }))),
      h("div", { class: "opt", title: "Best makes a bigger file. Smaller file is fine for chat apps." }, "Quality", sel(o.exportQuality || "standard", [["small", "Smaller file"], ["standard", "Standard"], ["high", "Best"]], (v) => decide({ options: { exportQuality: v } }))));
  }
  /** Add a camera look (.cube) to the library, then use it on this project. */
  function addLook() {
    const input = $("#look-input"); input.value = "";
    input.onchange = async () => {
      const f = input.files[0]; if (!f) return renderOptions();
      const r = await fetchPass(`/api/looks?name=${enc(f.name)}`, { method: "PUT", body: f });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { toast(j.error || `Could not add ${f.name}.`, true); return renderOptions(); }
      toast("Look added. The preview is updating."); S.looks = [...(S.looks || []).filter((l) => l.name !== j.name), { name: j.name, label: j.name.replace(/\.cube$/i, ""), maker: null }];
      decide({ options: { colour: "look", look: j.name } });
    };
    input.click(); renderOptions();
  }
  /** Bring a music or effect file of the user's own into the project, then switch it on. */
  function addSound(kind, fromLibrary = false) {
    const input = $("#sound-input"); input.multiple = kind === "sfx"; input.value = "";
    input.onchange = async () => {
      const list = [...input.files]; if (!list.length) return renderOptions();
      let last = null;
      for (const f of list) {
        toast(`Copying ${f.name} into the project…`);
        const r = await fetchPass(`/api/projects/${enc(pid)}/sound?kind=${kind}&name=${enc(f.name)}`, { method: "PUT", body: f });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) { toast(j.error || `Could not add ${f.name}.`, true); continue; }
        last = j.name;
      }
      if (last && fromLibrary) { toast("Your sound is in the library, under Your own. Press Add to put it at the red line."); }
      else if (last) { toast(kind === "music" ? "Music added. Export to hear it." : "Your sounds are in. Export to hear them."); decide({ options: kind === "music" ? { music: last } : { sfx: "soft" } }); } else renderOptions();
    };
    input.click(); renderOptions();                                             // put the menu back on the real choice while the chooser is open
  }
  // ---- the chat box: say what to change in your own words. A built-in helper answers (no AI, nothing leaves this computer).
  const chats = new Map();                               // project id -> [{ who, text }], so each video keeps its own talk
  const CHAT_IDEAS = ["Sparkle on my best words", "Clean up my voice", "Same captions as my last video", "Tighter cuts"];       // our own wording, kept plain
  function renderChat(ideas = CHAT_IDEAS) {
    const log = $("#chat-log"), chips = $("#chat-chips"); if (!pid) return;
    // the first line is only said once there is a first cut; until then it says what it is doing
    if (!chats.has(pid) && S && S.edit && !S.running) chats.set(pid, [{ who: "it", text: "Here is your first cut. If you want something different, tell me in your own words." }]);
    const talk = chats.get(pid) || [{ who: "it", wait: true, text: S && S.queued ? "This video is waiting its turn. I will have a first cut for you soon." : "I am making your first cut. Watch it happen; then tell me what you want different." }];
    log.replaceChildren(...talk.map((m) => h("p", { class: m.who + (m.wait ? " wait" : "") }, m.text)));
    log.scrollTop = log.scrollHeight;
    chips.replaceChildren(...ideas.map((t) => h("button", { type: "button", onclick: () => askChat(t) }, t)));
  }
  let chatBusy = false;
  async function askChat(text, typed = false) {
    text = String(text || "").trim(); if (!text || chatBusy || !pid) return;
    const id = pid, talk = chats.get(id) || []; chats.set(id, talk);
    talk.push({ who: "me", text }, { who: "it", text: "…", wait: true }); if (talk.length > 60) talk.splice(1, talk.length - 60);
    chatBusy = true; $("#chat-send").disabled = true; $("#chat-text").value = ""; renderChat();
    let r; try { r = await api(`/api/projects/${enc(id)}/ask`, { method: "POST", body: { text } }); } catch (e) { r = { reply: e.message || "That did not work. Try again.", suggest: [] }; }
    talk.pop(); talk.push({ who: "it", text: r.reply });
    chatBusy = false; $("#chat-send").disabled = false;
    // after a typed request the box keeps the cursor; after a click on a ready-made one the keys stay with the editor (Space plays)
    if (pid === id) { renderChat(r.suggest && r.suggest.length ? r.suggest.slice(0, 5) : CHAT_IDEAS); if (typed) $("#chat-text").focus(); else if (document.activeElement && document.activeElement.closest && document.activeElement.closest("#chat")) document.activeElement.blur(); }
  }
  let connect = null;
  async function renderAi(refresh = true) {
    const box = $("#ai");
    if (refresh || !connect) { try { connect = await api("/api/connect"); } catch { connect = null; } }
    box.replaceChildren(h("h3", {}, "YOUR OWN AI"));
    if (!connect || !connect.on) { box.append(h("p", {}, "The AI connector is off in this copy of the app.")); return; }
    const live = connect.connected.length > 0;
    box.append(h("p", { class: live ? "ai-live" : "" }, live ? `${connect.connected.join(" and ")} connected. Ask it for changes; they show up here.` : "Connect your own Claude or ChatGPT and ask for changes in plain words. Edith never asks for your password."));
    if (live) box.append(h("button", { class: "ghost small", type: "button", onclick: () => api(`/api/projects/${enc(pid)}/undo`, { method: "POST" }).then((r) => toast(r.ok ? "Last change undone." : "Nothing to undo.")) }, "Undo last change"));
    for (const app of connect.apps) {
      const copy = h("button", { class: "ghost small", type: "button", onclick: () => navigator.clipboard.writeText(app.command).then(() => toast("Copied. Paste it into Terminal and press Return."), () => toast("Could not copy. Select the line and copy it by hand.", true)) }, "Copy the line");
      box.append(h("details", { class: "ai-app" }, h("summary", {}, `${app.name}${app.found ? "" : " (not found on this Mac)"}`),
        h("p", {}, `1. Copy the line below. 2. Paste it into Terminal once. 3. ${app.then} ${app.note}`), h("code", {}, app.command), copy));
    }
    box.append(h("p", { class: "dim" }, "Then ask, for example:"), ...connect.ask.map((q) => h("p", { class: "ai-ask" }, `"${q}"`)));
  }

  // ---------------------------------------------------------------- the cursor swarm
  // Every cursor stands for something the engine really did: a clip brought in, a line heard, a gap closed,
  // a take dropped, a caption placed, a check run. The swarm only paces those results so a person can follow them.
  const swarm = new EdithSwarm($("#swarm"));
  const TEAM = { organise: ["organise", "#60a5fa", 2], listen: ["listen", "#34d399", 3], read: ["words", "#c6f432", 3], dead: ["dead air", "#a78bfa", 4], retake: ["retakes", "#f472b6", 4],
    captions: ["captions", "#e5e7eb", 5], frame: ["9:16", "#fbbf24", 1], colour: ["colour", "#fb7185", 1], render: ["export", "#39c8ff", 4], check: ["check", "#c6f432", 3],
    voice: ["voice", "#34d399", 1], music: ["music", "#2dd4bf", 1], sfx: ["effects", "#fbbf24", 3] };
  const team = (k) => swarm.team(...TEAM[k]);
  const mid = (el, fx = 0.5, fy = 0.5) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width * fx, y: r.top + r.height * fy }; };
  /** where a step sits in the edit plan: its cursors set off from there */
  const stepSpot = (id) => () => { const i = S ? S.steps.findIndex((x) => x.id === id) : -1, row = $("#steps").children[i]; return row ? mid(row, 0.07, 0.35) : null; };
  const atomSpot = (id) => () => { const el = atomEls.get(id); if (!el) return null; el.scrollIntoView({ block: "nearest" }); const r = el.getBoundingClientRect(); return { x: r.left + 12, y: r.top + 8 }; };
  function hideCursors() { swarm.clear(); }

  /** An assistant changed the edit: say so, and send its labelled cursors to what it touched. */
  async function showAgent(e) {
    toast(`${e.client} ${e.summary}.`);
    if (!e.ids || !e.ids.length || !S.edit) return;
    const jobs = e.ids.slice(0, 40).filter((id) => S.atoms[id]).map((id) => [{ at: () => atomSpot(id)() || tl.point(S.atoms[id].t0, "v") }]);
    await swarm.run(swarm.team(String(e.client).slice(0, 24), "#fb923c", 2), jobs, { budget: 2000, from: () => mid($("#ai"), 0.1, 0.1) });
  }

  // ---------------------------------------------------------------- the show (paced playback of real results)
  async function animOrganise() {
    const [a, b] = team("organise"), from = stepSpot("organise")() || mid($("#title"));
    swarm.place(a, from.x, from.y); swarm.place(b, from.x, from.y);
    const p = tl.point(0, "v"), f = mid($("#open-folder"));
    await Promise.all([swarm.move(a, p.x + 10, p.y, 260), swarm.move(b, f.x, f.y, 240)]); swarm.ping(f.x, f.y, b.color);   // b: the project folder was made
    await tween(520, (q) => { tl.v.rawIn = ease(q); tl.touch(); const e = tl.point(S.total * ease(q), "v"); swarm.follow(a, e.x, e.y); });   // a: the clips laid on the timeline
    await sleep(160); swarm.hide([a, b]);
  }
  async function animLevels() {
    tl.set({ peaks: S.peaks }); const L = team("listen");
    await tween(1100, (q) => { tl.v.wave = q; tl.touch(); L.forEach((a, i) => { const p = tl.point(S.total * q * (1 - i * 0.3), "a"); swarm.follow(a, p.x, p.y + (i - 1) * 8); }); });
    swarm.hide(L.slice(1));                              // one stays on the voice while the words are heard
  }
  /** A line was just heard: a cursor carries it from that moment of the voice track up to the transcript. */
  let heardN = 0;
  async function carryLine(el, t) {
    const R = team("read"), a = R[heardN++ % R.length], from = tl.point(t, "a");
    await swarm.move(a, from.x, from.y, a.on ? 150 : 0); swarm.ping(from.x, from.y, a.color);
    const r = el.getBoundingClientRect(); await swarm.move(a, r.left + Math.min(220, r.width * 0.6), r.top + 8, 210);
  }
  const strike = (ids) => { for (const id of ids) { V.shown.add(id); styleAtom(S.atoms[id]); } };
  const showCut = (i) => { tl.v.marked.add(i); tl.touch(); };
  /** The picture is fitted to 9:16 (and colour-corrected when the footage was flat): one cursor goes round the frame, one sweeps it. */
  async function animFrame() {
    const fr = $("#frame"), r = fr.getBoundingClientRect(); if (r.width < 40) return;
    const [f] = team("frame"), from = stepSpot("captions")() || mid(fr);
    const organise = S.steps.find((x) => x.id === "organise"), fixed = organise && /colour/i.test(organise.detail || "") && /correct/i.test(organise.detail || "");
    const round = async () => { swarm.place(f, from.x, from.y); for (const [x, y] of [[r.left, r.top], [r.right, r.top], [r.right, r.bottom], [r.left, r.bottom], [r.left, r.top]]) { await swarm.move(f, x, y, 190); swarm.ping(x, y, f.color); } swarm.hide(f); };
    const sweep = async () => { if (!fixed) return; const [c] = team("colour"); swarm.place(c, from.x, from.y); await swarm.move(c, r.left + r.width * 0.2, r.top + 20, 200); for (let i = 1; i <= 4; i++) await swarm.move(c, r.left + r.width * (i % 2 ? 0.8 : 0.2), r.top + (r.height * i) / 4.4, 170); swarm.hide(c); };
    await Promise.all([round(), sweep()]);
  }
  async function animEdit() {
    swarm.hide([...team("read"), ...team("listen")]);
    tl.set({ edit: S.edit, captions: S.captions, sound: S.sound, broll: S.broll || [], titles: S.titles || [] }); Object.assign(tl.v, { k: 0, marked: new Set(), caps: 0, scan: null, rawIn: 1, wave: 1, music: 0, fx: 0 }); tl.fit();
    V.shown = new Set(); $("#t-body").classList.remove("quiet"); renderTranscript(); $("#t-body").scrollTop = 0; renderTop(); renderInfo();
    const dead = [], re = [];
    S.edit.cuts.forEach((c, i) => (["repeat", "false start", "retake", "your cut"].includes(c.kind) ? re : dead).push(i));
    // dead air: one stop per gap, on the timeline
    V.active = "deadair"; renderPlan();
    await swarm.run(team("dead"), dead.map((i) => { const cut = S.edit.cuts[i]; return [{ at: () => tl.point((cut.t0 + cut.t1) / 2, "v"), act: () => { showCut(i); strike(cut.atoms); } }]; }), { budget: 2200, from: stepSpot("deadair") });
    V.done.add("deadair");
    // retakes: one job per dropped phrase. The cursor strikes it in the transcript, then marks where it sat on the timeline.
    V.active = "retakes"; renderPlan();
    const jobs = [];
    for (const i of re) {
      const cut = S.edit.cuts[i];
      if (!cut.atoms.length) { jobs.push([{ at: () => tl.point((cut.t0 + cut.t1) / 2, "v"), act: () => showCut(i) }]); continue; }
      for (const id of cut.atoms) { const a = S.atoms[id]; if (a) jobs.push([{ at: atomSpot(id), act: () => strike([id]) }, { at: () => tl.point((a.t0 + a.t1) / 2, "v"), act: () => showCut(i) }]); }
    }
    await swarm.run(team("retake"), jobs, { budget: clamp(jobs.length * 150, 2400, 5200), min: 110, max: 420, from: stepSpot("retakes") });
    for (const i of re) showCut(i);
    await sleep(150);
    // the gaps close: same scale first so you see the edit get shorter, then it stretches to fill the strip
    await tween(1100, (q) => { tl.v.k = ease(q); tl.touch(); renderTop(); });
    const from = tl.pps, to = tl.fitPps(1); await tween(420, (q) => { tl.pps = from + (to - from) * ease(q); tl.touch(); }); tl.fitted = true;
    V.done.add("retakes"); V.active = "captions"; renderPlan();
    // captions: one stop per caption, five cursors laying them along the caption track
    const n = S.captions.length, fps = fpsNum();
    const caps = S.captions.map((cap, i) => [{ at: () => tl.point(tl.editToRaw(cap.f0 / fps), "c"), act: () => { tl.v.caps = Math.max(tl.v.caps, i + 1); tl.touch(); } }]);
    await Promise.all([swarm.run(team("captions"), caps, { budget: clamp(n * 45, 1300, 3000), min: 45, max: 220, from: stepSpot("captions") }), animFrame()]);
    tl.v.caps = Infinity; V.done.add("captions"); V.active = "sound"; renderPlan();
    await animSound();
    tl.v.music = 1; tl.v.fx = Infinity; tl.v.marked = null; V.shown = null; V.done.add("sound"); V.active = null; tl.touch();
    renderPlan(); renderExport(); renderTranscript(); parkOnEdit();
  }
  /** The sound plan: one cursor runs the voice (clean-up), one lays the music bed, three drop the effects where the picture punches in. */
  async function animSound() {
    const snd = S.sound; if (!snd || !S.edit) return;
    const dur = S.edit.duration, at = (t, trk) => tl.point(tl.editToRaw(clamp(t, 0, Math.max(0, dur - 0.01))), trk), from = stepSpot("sound"), jobs = [];
    const ride = async (a, trk, ms, each) => { const p0 = from() || at(0, trk); swarm.place(a, p0.x, p0.y); const p = at(0, trk); await swarm.move(a, p.x, p.y, 200); await tween(ms, (q) => { const e = at(dur * ease(q), trk); swarm.follow(a, e.x, e.y); if (each) each(ease(q)); }); swarm.hide(a); };
    if (snd.clean) jobs.push(ride(team("voice")[0], "a", 900));
    if (snd.music) jobs.push(ride(team("music")[0], "s", 1100, (q) => { tl.v.music = q; tl.touch(); }));
    if (snd.cues.length) jobs.push(swarm.run(team("sfx"), snd.cues.map((c, i) => [{ at: () => at(c.t, "s"), act: () => { tl.v.fx = Math.max(tl.v.fx, i + 1); tl.touch(); } }]), { budget: clamp(snd.cues.length * 140, 900, 2200), min: 90, max: 320, from }));
    await Promise.all(jobs);
  }
  /** While the video is written out, three cursors ride the timeline at the point the export has reached. */
  function showExport() {
    const R = team("render");
    if (!S.edit || S.export.status !== "working" || (V.live && !V.done.has("captions"))) return swarm.hide(R);
    const raw = tl.editToRaw((S.export.p || 0) * S.edit.duration);
    const withSound = S.sound && (S.sound.music || S.sound.cues.length);
    ["v", "c", "a", ...(withSound ? ["s"] : [])].forEach((trk, i) => { const pt = tl.point(raw, trk); if (R[i].on) swarm.move(R[i], pt.x, pt.y, 420); else swarm.place(R[i], pt.x, pt.y); });
  }
  async function animExported() {
    swarm.hide(team("render")); renderExport(); const list = S.export.checks || [];
    V.checksShown = 0; renderPlan();
    const row = (i) => document.querySelectorAll("#checks .check")[i];
    // the checks read the finished video back, so their cursors set off from the picture
    await swarm.run(team("check"), list.map((_, i) => [{ at: () => { const r = row(i); if (!r) return null; r.scrollIntoView({ block: "nearest" }); return mid(r, 0.05, 0.3); }, act: () => { V.checksShown = Math.max(V.checksShown, i + 1); const r = row(i); if (r) r.classList.add("show"); } }]),
      { budget: 1700, min: 150, max: 420, from: () => mid($("#frame")) });
    await sleep(200); V.live = false; renderPlan(); renderExport();
    toast("Your video is ready.");
  }
  /** Watch the edit again: the same real results, shown from the start (the listening is shortened, nothing is recomputed). */
  async function replay() {
    if (!S || !S.edit || S.running || V.live || S.export.status === "working") return toast("Wait until the edit has finished, then replay it.");
    video.pause(); Object.assign(V, { replay: true, live: true, done: new Set(), shown: new Set(), active: "organise", checksShown: 0, showCuts: false });
    $("#tl-cuts").classList.remove("on"); $("#tl-cuts").textContent = "Show cuts";
    tl.set({ total: S.total, fps: fpsNum(), peaks: null, edit: null, captions: [], sound: null }); Object.assign(tl.v, { k: 0, rawIn: 0, wave: 0, marked: new Set(), caps: 0, play: null, scan: null, music: 0, fx: 0 }); tl.fit();
    renderAll(); $("#t-body").classList.add("quiet"); $("#t-body").scrollTop = 0;
    act(animOrganise);
    act(async () => { V.done.add("organise"); V.active = "listen"; renderPlan(); await animLevels(); });
    act(async () => {
      const rows = [...$("#t-body").querySelectorAll(".t-line")];
      const jobs = rows.map((r) => [{ at: () => tl.point(Number(r.dataset.t) || 0, "a"), act: () => { tl.v.scan = Number(r.dataset.t) || 0; tl.touch(); } }, { at: () => { r.scrollIntoView({ block: "nearest" }); return mid(r, 0.25, 0.5); }, act: () => r.classList.add("said") }]);
      await swarm.run(team("read"), jobs, { budget: clamp(rows.length * 110, 1600, 4200), min: 90, max: 320, from: stepSpot("listen") });
      tl.v.scan = null; V.done.add("listen"); swarm.hide(team("listen"));
    });
    act(animEdit);
    act(async () => { if (["done", "stale"].includes(S.export.status) && (S.export.checks || []).length) await animExported(); else { V.live = false; renderPlan(); renderExport(); } V.replay = false; });
  }

  // ---------------------------------------------------------------- more footage for this video
  const canAdd = () => { if (!S || !S.edit || V.live) { toast("Wait until the edit has finished, then add footage."); return false; } if (V.adding || S.export.status === "working") { toast("Edith is still working. Add footage when it has finished."); return false; } return true; };
  async function addMore() {
    if (!canAdd()) return;
    if (away) return $("#more-input").click();                                   // on another device: this browser's chooser, then the clip is copied over
    let paths; try { paths = (await api("/api/pick", { method: "POST" })).paths; } catch { return $("#more-input").click(); }
    if (!paths.length) return;
    try {
      const r = await api(`/api/projects/${enc(pid)}/footage`, { method: "POST", body: { paths } });
      if (r.problems.length) toast(r.problems[0], true);
      if (r.added) { await api(`/api/projects/${enc(pid)}/extend`, { method: "POST" }); toast("Listening to the new footage…"); }
    } catch (e) { toast(e.message, true); }
  }
  /** Clips chosen in this browser: copied into the project one by one, then listened to. */
  async function sendMore(files) {
    if (!canAdd()) return;
    const good = files.filter((f) => VIDEO.test(f.name));
    if (!good.length) return toast(`Edith reads ${KINDS}.`, true);
    let sent = 0, problem = null;
    for (const [i, f] of good.entries()) {
      try { await upload(pid, { name: f.name, file: f }, (how) => { const t = $("#toast"); t.textContent = `Copying ${good.length > 1 ? `clip ${i + 1} of ${good.length}` : f.name} in: ${how}`; t.className = "toast"; clearTimeout(toastTimer); }); sent++; }
      catch (e) { problem = e.message; break; }
    }
    if (problem) toast(problem, true);
    if (!sent) return;
    // whatever arrived is put into the edit. If an export started meanwhile, wait for it rather than leave the clip lying there.
    for (let tries = 0; tries < 200; tries++) {
      const r = await fetchPass(`/api/projects/${enc(pid)}/extend`, { method: "POST" });
      if (r.ok) { if (!problem) toast("Listening to the new footage…"); return; }
      if (r.status !== 409) { const j = await r.json().catch(() => ({})); return toast(j.error || "The new footage could not be added.", true); }
      if (tries === 0) toast("The new footage is added as soon as Edith has finished what it is doing.");
      await sleep(3000);
    }
  }

  // ---------------------------------------------------------------- sound effects: the library, and hearing them in the preview
  // Every effect the export will have is also played here, as the edit plays, at the level the export gives it (the same
  // sums as sfxStem: the voice at -14 LUFS, effects 22 dB under it plus their lift, no peak over -12 dB).
  const FX = { list: null, ctx: null, bufs: new Map(), lastE: null, playing: null };
  async function fxLibrary() { if (!FX.list) { try { FX.list = (await api("/api/sfx")).sounds || []; } catch { FX.list = null; return []; } } return FX.list; }
  const fxEntry = (key) => (FX.list || []).find((x) => x.id === key) || null;
  const fxName = (key) => (fxEntry(key) ? fxEntry(key).name : String(key).replace(/^own:/, "").replace(/\.[^.]+$/, ""));
  function fxAudio() {
    if (!FX.ctx) { try { FX.ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch { return null; } }
    if (FX.ctx.state === "suspended") FX.ctx.resume().catch(() => {});
    return FX.ctx;
  }
  const ownUrl = (name) => `/api/projects/${enc(pid)}/sfx-file?name=${enc(name)}`;
  /** Where a sound on the timeline comes from: the user's own file where one replaces a built-in whoosh, pop or chime, else the library. */
  function fxUrl(kind) {
    const own = (S && S.sound && S.sound.own) || {};
    if (kind.startsWith("own:")) return ownUrl(kind.slice(4));
    if (own[kind] && (kind === "whoosh" || kind === "pop" || kind === "sparkle")) return ownUrl(own[kind]);
    return `/api/sfx/${enc(kind)}.wav`;
  }
  function fxBuffer(url) {
    if (!FX.bufs.has(url)) FX.bufs.set(url, (async () => {
      const ctx = fxAudio(); if (!ctx) return null;
      const r = await fetchPass(url); if (!r.ok) throw new Error("missing");
      const buf = await ctx.decodeAudioData(await r.arrayBuffer());
      let sum = 0, pk = 0, n = 0;
      for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < d.length; i++) { sum += d[i] * d[i]; const a = Math.abs(d[i]); if (a > pk) pk = a; } n += d.length; }
      return { buf, rms: 10 * Math.log10(sum / Math.max(1, n) + 1e-20), peak: 20 * Math.log10(pk + 1e-12) };
    })().catch(() => { FX.bufs.delete(url); return null; }));
    return FX.bufs.get(url);
  }
  /** Play one sound. level: its loudness in dB (-38.3 = as in the export under a -14 LUFS voice). offset: seconds into it. */
  async function fxPlay(url, { lift = 0, offset = 0, level = -38.3 } = {}) {
    const ctx = fxAudio(); if (!ctx) return null;
    const b = await fxBuffer(url); if (!b || offset >= b.buf.duration - 0.01) return null;
    let gain = level + lift - b.rms; if (b.peak + gain > -12) gain = -12 - b.peak;
    const src = ctx.createBufferSource(), g = ctx.createGain(); src.buffer = b.buf; g.gain.value = Math.pow(10, gain / 20);
    src.connect(g).connect(ctx.destination); src.start(0, Math.max(0, offset)); return src;
  }
  /** Called every frame with where the edit is (seconds), undefined while between parts, null when it is not playing. */
  function fxTick(e) {
    if (e === null || !S || !S.sound || video.paused || video.seeking || V.live || V.mode !== "edit") { FX.lastE = null; return; }
    if (e === undefined) return;                                      // jumping over a cut: the next part carries on from here
    const cues = S.sound.cues || [];
    if (FX.lastE == null || e < FX.lastE - 0.05 || e - FX.lastE > 0.6) {
      FX.lastE = e - 0.03;                                            // started, or jumped: load what this edit will play
      for (const c of cues) fxBuffer(fxUrl(c.kind));
    }
    for (const c of cues) if (c.t > FX.lastE && c.t <= e) fxPlay(fxUrl(c.kind), { lift: c.lift ?? (c.kind === "sparkle" ? 4 : 0), offset: e - c.t > 0.04 ? e - c.t : 0 });
    FX.lastE = e;
  }
  /** Listen to one sound in the library, on its own (louder than in the mix, so it can be heard clearly). */
  async function hearSound(btn, url, lift) {
    if (FX.playing) { try { FX.playing.src.stop(); } catch {} FX.playing.btn.classList.remove("on"); FX.playing.btn.textContent = "▶"; const was = FX.playing.btn; FX.playing = null; if (was === btn) return; }
    btn.classList.add("on"); btn.textContent = "■";
    const src = await fxPlay(url, { lift, level: -24 });
    if (!src) { btn.classList.remove("on"); btn.textContent = "▶"; return toast("That sound could not be played.", true); }
    FX.playing = { src, btn }; src.onended = () => { if (FX.playing && FX.playing.src === src) { btn.classList.remove("on"); btn.textContent = "▶"; FX.playing = null; } };
  }
  async function openSfx() {
    if (!editing()) return toast(V.showCuts ? "Hide the cuts first, then add sound effects." : "Wait until the edit has finished, then add sound effects.");
    fxAudio(); await fxLibrary();
    if (!FX.list) return toast("The sound library could not be loaded. Try again.", true);
    renderSfx(); $("#sfx-lib").classList.remove("hidden"); $("#tl-sfx").classList.add("on"); placeSfx();
  }
  /** The panel sits just above the timeline's buttons, on the right, and never runs off the top of the window. */
  function placeSfx() {
    const box = $("#sfx-lib"); if (box.classList.contains("hidden")) return;
    const top = $("#timeline").getBoundingClientRect().top;
    box.style.bottom = `${Math.max(8, window.innerHeight - top + 8)}px`; box.style.maxHeight = `${Math.max(220, top - 70)}px`;
  }
  function closeSfx() {
    $("#sfx-lib").classList.add("hidden"); $("#tl-sfx").classList.remove("on");
    if (FX.playing) { try { FX.playing.src.stop(); } catch {} FX.playing = null; }
  }
  function renderSfx() {
    if (!S) return closeSfx();
    const lib = FX.list || [], own = (S.sound && S.sound.files && S.sound.files.sfx) || [], short = (n) => n.replace(/\.[^.]+$/, "").slice(0, 34);
    const sel = $("#sfx-spark"), cur = (S.sound && S.sound.sparkleSound) || "sparkle";
    sel.replaceChildren(...[...lib.filter((x) => x.chime).map((x) => [x.id, x.name]), ...own.map((n) => [`own:${n}`, short(n)]), ["none", "No sound"]].map(([v, t]) => h("option", { value: v }, t)));
    sel.value = cur;
    const row = (key, name, secs, url, lift) => h("div", { class: "sfx-row" },
      h("button", { class: "sfx-play", type: "button", title: `Listen to ${name}`, "aria-label": `Listen to ${name}`, onclick: (e) => hearSound(e.currentTarget, url, lift) }, "▶"),
      h("span", { class: "sfx-name", title: name }, name), h("span", { class: "sfx-len" }, secs ? `${secs.toFixed(1)} s` : ""),
      h("button", { class: "sfx-add small", type: "button", title: `Put ${name} at the red line`, onclick: () => placeSound(key) }, "Add"));
    const groups = [];
    for (const x of lib) { let g = groups.find((y) => y.name === x.group); if (!g) groups.push((g = { name: x.group, items: [] })); g.items.push(x); }
    $("#sfx-list").replaceChildren(
      ...groups.flatMap((g) => [h("h4", {}, g.name), ...g.items.map((x) => row(x.id, x.name, x.seconds, `/api/sfx/${enc(x.id)}.wav`, x.lift))]),
      h("h4", {}, "Your own"), ...own.map((n) => row(`own:${n}`, short(n), 0, ownUrl(n), 0)),
      h("div", { class: "sfx-own" }, h("span", {}, own.length ? "" : "A sound file of yours: a riser, a laugh, a cash register."), h("button", { class: "ghost small", type: "button", onclick: () => addSound("sfx", true) }, "Add my own…")));
  }
  /** Put a sound at the red line. It is tied to that moment of the footage, so it stays with those words when the edit changes. */
  async function placeSound(key) {
    if (!editing()) return toast("Wait until the edit has finished.");
    if (!onTheEdit()) return;
    const fps = fpsNum(), f = video.currentTime * fps, segs = S.edit.segments, at = (segs.find((s) => f >= s.f0 && f < s.f1 - 1) ? f : segs[0].f0) / fps + 0.001;
    if (!(await decide({ sounds: { add: { sound: key, at } } }))) return;
    fxPlay(key.startsWith("own:") ? ownUrl(key.slice(4)) : `/api/sfx/${enc(key)}.wav`, { lift: fxEntry(key) ? fxEntry(key).lift : 0, level: -30 });
    toast(`${fxName(key)} added at the red line. Drag it on the S1 row; Delete removes it.`);
  }
  function moveSound(id, by) {
    if (!editing()) return;
    const c = ((S.sound && S.sound.cues) || []).find((x) => x.placed && x.id === id); if (!c) return;
    decide({ sounds: { set: { id, at: tl.editToRaw(clamp(c.hit + by, 0, Math.max(0, S.edit.duration - 0.05)) + 0.001) } } });
  }
  async function pickSparkleSound(v) {
    if (!(await decide({ options: { sparkleSound: v === "sparkle" ? "" : v } }))) return;
    if (v !== "none") fxPlay(v.startsWith("own:") ? ownUrl(v.slice(4)) : `/api/sfx/${enc(v)}.wav`, { lift: 4, level: -30 });
    toast(v === "none" ? "The sparkles are silent now." : (S.sparkles || []).length ? `Every sparkle plays ${fxName(v)} now.` : `Sparkles will play ${fxName(v)}. Say "sparkle on my best words" to add some.`);
  }

  // ---------------------------------------------------------------- preview player
  const video = $("#video"), cc = $("#capcanvas"), cctx = cc.getContext("2d");
  let nowAtom = -1, playSeg = -1;                       // playSeg: the part of the edit that is playing (its place in the edit), -1 = not known
  function currentSrc() {
    if (!S) return "";
    if (V.mode === "final" && S.export.file) return `/media/${enc(pid)}/export/${enc(S.export.file)}`;
    return S.proxy && S.proxy.ready ? `/media/${enc(pid)}/proxy.mp4?v=${S.proxy.v || 1}` : "";
  }
  function updateStage() {
    const src = currentSrc();
    // a preview swapped for a newer one of the same footage (the colour changed) carries on from the same moment
    const at = src.includes("/proxy.mp4") && (video.dataset.src || "").includes("/proxy.mp4") ? video.currentTime : 0;
    if (video.dataset.src !== src) { video.dataset.src = src; video.pause(); if (src) { video.src = src; video.load(); if (at) video.addEventListener("loadedmetadata", () => { video.currentTime = at; }, { once: true }); } else video.removeAttribute("src"); }
    $("#stage-msg").textContent = src ? "" : S && S.proxy && S.proxy.error ? "The preview could not be made. The export still works." : S && S.total ? `Getting the preview ready… ${Math.round(((S.proxy && S.proxy.p) || 0) * 100)}%` : "";
    $("#play").disabled = !src;
  }
  function parkOnEdit() {
    if (!S || !S.edit || V.mode !== "edit" || !video.dataset.src || !video.paused) return;
    const fps = fpsNum(), f = video.currentTime * fps;
    if (!S.edit.segments.some((x) => f >= x.f0 && f < x.f1) && S.edit.segments.length) video.currentTime = S.edit.segments[0].f0 / fps + 0.004;
  }
  video.addEventListener("loadedmetadata", parkOnEdit);
  /** The b-roll shot that covers this moment of the edit is shown over the picture, in step with it. null hides it. */
  const shotVideo = $("#broll");
  function showShot(e) {
    const b = e == null || !S || !S.broll ? null : S.broll.find((x) => !x.hidden && e >= x.e0 && e < x.e1);
    if (!b) { if (!shotVideo.classList.contains("hidden")) { shotVideo.classList.add("hidden"); shotVideo.pause(); } return; }
    const src = `/media/${enc(pid)}/broll/${enc(b.file)}?v=${b.v || 0}`;
    if (shotVideo.dataset.src !== src) { shotVideo.dataset.src = src; shotVideo.src = src; }
    const want = b.from + (e - b.e0);
    if (shotVideo.readyState >= 1 && Math.abs(shotVideo.currentTime - want) > (video.paused ? 0.04 : 0.3)) shotVideo.currentTime = want;
    if (video.paused) { if (!shotVideo.paused) shotVideo.pause(); } else if (shotVideo.paused) shotVideo.play().catch(() => {});
    shotVideo.classList.remove("hidden");
  }
  video.addEventListener("ended", () => { if (V.mode === "edit") V.ended = true; });       // the preview ran out under the last part: Play starts the edit again
  function setMode(mode, play) {
    V.mode = mode; for (const b of $("#tabs").children) b.classList.toggle("on", b.dataset.v === mode);
    updateStage(); if (play) { video.currentTime = 0; video.play().catch(() => {}); }
  }
  function seek(raw) {
    if (!S) return;
    if (V.mode === "final") { video.currentTime = tl.rawToEdit(raw); return; }
    if (video.dataset.src) video.currentTime = clamp(raw, 0, Math.max(0, S.total - 0.05));
    playSeg = -1; V.ended = false; tl.v.play = raw; tl.touch();
  }
  function togglePlay() {
    if (!video.dataset.src) return;
    fxAudio();                                                   // a click or a key: the moment a browser lets a page make sound
    if (!video.paused) return video.pause();
    if (V.mode === "edit" && S.edit && S.edit.segments.length) {
      const fps = fpsNum(), f = video.currentTime * fps, last = S.edit.segments.at(-1);
      if (V.ended || (!S.edit.reordered && f >= last.f1 - 1)) video.currentTime = S.edit.segments[0].f0 / fps;       // it had played to the end: start again
      playSeg = -1; V.ended = false;
    }
    video.play().catch(() => {});
  }
  function frameLoop() {
    requestAnimationFrame(frameLoop);
    const r = cc.getBoundingClientRect(), dpr = window.devicePixelRatio || 1, w = Math.round(r.width * dpr), hgt = Math.round(r.height * dpr);
    if (cc.width !== w || cc.height !== hgt) { cc.width = w; cc.height = hgt; }
    cctx.setTransform(1, 0, 0, 1, 0, 0); cctx.clearRect(0, 0, cc.width, cc.height);
    $("#play").textContent = video.paused ? "▶" : "❚❚";
    if (!S || !video.dataset.src) { $("#badge").textContent = ""; return; }
    const fps = fpsNum(), t = video.currentTime;
    if (V.mode === "final") {
      fxTick(null); showShot(null); if (video.playbackRate !== 1) video.playbackRate = 1; video.muted = false; $("#badge").textContent = "FINISHED VIDEO"; $("#time").textContent = `${clock(t)} / ${clock(video.duration || S.export.duration)}`;
      video.style.transform = ""; tl.v.play = tl.editToRaw(t); tl.touch(); return;
    }
    if (!S.edit) { showShot(null); if (video.playbackRate !== 1) video.playbackRate = 1; video.muted = false; $("#badge").textContent = `RAW · ${clock(S.total)}`; $("#time").textContent = `${clock(t)} / ${clock(S.total)}`; tl.v.play = t; tl.touch(); return; }
    const segs = S.edit.segments, f = t * fps;
    let si = -1, acc = 0, ef = null;
    const lenOf = (s) => (s.speed && s.speed !== 1 ? Math.max(1, Math.round((s.f1 - s.f0) / s.speed)) : s.f1 - s.f0);
    for (let i = 0; i < segs.length; i++) { const n = lenOf(segs[i]); if (f >= segs[i].f0 - 0.01 && f < segs[i].f1 - 0.02) { si = i; ef = acc + Math.min(n, (f - segs[i].f0) / (segs[i].speed || 1)); break; } acc += n; }
    if (video.paused) playSeg = -1;
    else if (!video.seeking) {
      if (playSeg >= 0 && playSeg < segs.length) {
        if (si !== playSeg) {                                              // the part that was playing has ended: on to the one that plays next
          const nx = playSeg + 1;
          if (nx >= segs.length) { video.pause(); playSeg = -1; V.ended = true; }
          else { if (si !== nx) { video.currentTime = segs[nx].f0 / fps + 0.004; si = -1; ef = null; } playSeg = nx; }
        }
      } else if (si >= 0) playSeg = si;
      else {                                                               // started inside a cut: go to the next kept part that was filmed after it
        let nx = -1; for (let i = 0; i < segs.length; i++) if (segs[i].f0 > f - 0.5 && (nx < 0 || segs[i].f0 < segs[nx].f0)) nx = i;
        if (nx >= 0) { video.currentTime = segs[nx].f0 / fps + 0.004; playSeg = nx; } else { video.pause(); V.ended = true; }
      }
    }
    video.style.transform = si >= 0 && segs[si].zoom > 1 ? `scale(${segs[si].zoom})` : "";
    const rate = si >= 0 && segs[si].speed ? segs[si].speed : 1; if (video.playbackRate !== rate) video.playbackRate = rate;
    video.muted = si >= 0 && !!segs[si].mute;
    showShot(ef != null ? ef / fps : null);
    fxTick(ef != null ? ef / fps : undefined);
    const texts = ef != null && tl.v.caps > 0 ? titleFrames() : [], sparks = ef != null && tl.v.caps > 0 ? (S.sparkles || []) : [];
    const o = { ...S.project.options, ...(S.decisions.options || {}) }, style = EdithCaptions.styleOf(o.captionStyle, S.decisions.captionStyleCustom);
    if (texts.length || sparks.length || (ef != null && S.captions.length && tl.v.caps > 0)) cctx.scale(cc.width / 1080, cc.height / 1920);
    if (texts.length) EdithCaptions.drawTitles(cctx, 1080, 1920, texts, Math.floor(ef));          // text on screen, under the captions (as in the export)
    if (sparks.length) EdithCaptions.drawSparkles(cctx, 1080, 1920, sparks, Math.floor(ef), style); // the stars, drawn by the same code as the export
    if (ef != null && S.captions.length && tl.v.caps > 0) {
      EdithCaptions.draw(cctx, 1080, 1920, S.captions, Math.floor(ef), style);
      const st = EdithCaptions.stateAt(S.captions, Math.floor(ef)); tl.v.now = st ? st.ci : -1;
    } else tl.v.now = -1;
    const cut = si < 0 ? S.edit.cuts.find((c) => t >= c.t0 && t < c.t1) : null;
    $("#badge").textContent = cut ? `CUT · ${cut.kind}` : `EDIT · ${clock(S.edit.duration)}`;
    $("#time").textContent = `${clock(ef != null ? ef / fps : tl.rawToEdit(t))} / ${clock(S.edit.duration)}`;
    tl.v.play = t; tl.touch();
    // light up the phrase being spoken
    let id = -1; { let lo = 0, hi = S.atoms.length - 1; while (lo <= hi) { const m = (lo + hi) >> 1; if (S.atoms[m].t0 <= t) { id = m; lo = m + 1; } else hi = m - 1; } if (id >= 0 && t > S.atoms[id].t1 + 0.15) id = -1; }
    if (id !== nowAtom) { const a = atomEls.get(nowAtom), b = atomEls.get(id); if (a) a.classList.remove("now"); if (b) { b.classList.add("now"); if (!video.paused) b.scrollIntoView({ block: "nearest" }); } nowAtom = id; }
  }

  // ---------------------------------------------------------------- wiring
  function bindEditor() {
    $("#back").addEventListener("click", goHome);
    $("#play").addEventListener("click", togglePlay);
    $("#open-folder").addEventListener("click", () => api(`/api/projects/${enc(pid)}/reveal`, { method: "POST", body: { what: "project" } }));
    $("#export").addEventListener("click", () => {
      if (!S) return;
      if (S.export.status === "done") return setMode("final", true);
      api(`/api/projects/${enc(pid)}/export`, { method: "POST" }).catch((e) => toast(e.message, true));
    });
    for (const b of $("#tabs").children) b.addEventListener("click", () => setMode(b.dataset.v, false));
    // "Install as an app": the browser's own install, offered with one click when it lets us, explained in words when it does not
    let offer = null; const ins = $("#install"), standalone = window.matchMedia("(display-mode: standalone)").matches;
    window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); offer = e; $("#in-go").classList.remove("hidden"); $("#in-how").classList.add("hidden"); });
    window.addEventListener("appinstalled", () => { offer = null; ins.classList.add("hidden"); $("#install-home").classList.add("hidden"); toast("Installed. Edith edit is in your Dock."); });
    if (standalone) $("#install-home").classList.add("hidden");
    $("#install-home").addEventListener("click", () => { ins.classList.remove("hidden"); $("#in-close").focus(); });
    $("#in-go").addEventListener("click", async () => { if (!offer) return; offer.prompt(); try { await offer.userChoice; } catch {} offer = null; $("#in-go").classList.add("hidden"); $("#in-how").classList.remove("hidden"); });
    $("#in-close").addEventListener("click", () => ins.classList.add("hidden"));
    ins.addEventListener("click", (e) => { if (e.target === ins) ins.classList.add("hidden"); });
    window.addEventListener("keydown", (e) => { if (e.key === "Escape") ins.classList.add("hidden"); });
    const sheet = $("#feedback"), shut = () => sheet.classList.add("hidden");
    for (const b of ["#feedback-home", "#feedback-top"]) $(b).addEventListener("click", () => { sheet.classList.remove("hidden"); $("#fb-close").focus(); });
    $("#fb-close").addEventListener("click", shut);
    sheet.addEventListener("click", (e) => { if (e.target === sheet) shut(); });
    window.addEventListener("keydown", (e) => { if (e.key === "Escape" && !sheet.classList.contains("hidden")) shut(); });
    $("#tl-replay").addEventListener("click", replay);
    $("#tl-order").addEventListener("click", () => { if (S && S.edit && S.edit.reordered) decide({ order: null }).then((ok) => ok && toast("Every part is back in the order it was filmed.")); });
    $("#tl-undo").addEventListener("click", () => { if (S && S.edit) api(`/api/projects/${enc(pid)}/undo`, { method: "POST" }).then((r) => toast(r.ok ? "Last change undone." : "Nothing to undo."), (e) => toast(e.message, true)); });
    $("#tl-add").addEventListener("click", addMore);
    $("#tl-split").addEventListener("click", splitHere);
    // the picture is fetched with the same pass as everything else: if the app was restarted under this page, get a new pass and load it again (once per file)
    video.addEventListener("error", async () => {
      const src = video.currentSrc || video.src; if (!pid || !src || video.dataset.again === src) return;
      video.dataset.again = src; const at = video.currentTime;
      if (await renewPass()) { video.load(); if (at) video.addEventListener("loadedmetadata", () => { video.currentTime = at; }, { once: true }); }
    });
    video.addEventListener("loadeddata", () => { delete video.dataset.again; });
    $("#chat-form").addEventListener("submit", (e) => { e.preventDefault(); askChat($("#chat-text").value, true); });
    $("#tl-del").addEventListener("click", deleteSelected);
    $("#tl-words").addEventListener("click", () => { if (tl.sel && tl.sel.kind === "cap") editCaption(tl.sel.i); else if (tl.sel && tl.sel.kind === "title") editTitle(tl.sel.id); });
    $("#tl-text").addEventListener("click", addText);
    $("#ce-style").addEventListener("change", () => $("#ce-text").focus());       // the preview repaints every frame, so the new look shows at once
    $("#ce-save").addEventListener("click", () => saveCaption($("#ce-text").value));
    $("#ce-cancel").addEventListener("click", cancelCapEdit);
    $("#ce-heard").addEventListener("click", () => saveCaption(null));
    $("#ce-text").addEventListener("keydown", (e) => { if (e.isComposing || e.keyCode === 229) return; if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); saveCaption($("#ce-text").value); } });
    // while the box is open the keys belong to it: Escape shuts it, and nothing typed or pressed in it reaches the timeline's shortcuts
    $("#cap-edit").addEventListener("keydown", (e) => { if (e.key === "Escape" && !e.isComposing) { e.preventDefault(); cancelCapEdit(); } e.stopPropagation(); });
    $("#cap-edit").addEventListener("mousedown", (e) => { if (!e.target.closest("input, button, select")) { e.preventDefault(); $("#ce-text").focus(); } });
    window.addEventListener("mousedown", (e) => { if (capEditing && !capEditing.busy && !e.target.closest("#cap-edit") && e.target.id !== "tl-words" && e.target.id !== "tl-text") clickAwayCapEdit(); }, true);
    window.addEventListener("resize", shutCapEdit);
    $("#tl-broll").addEventListener("click", () => addBroll(null));
    $("#tl-sfx").addEventListener("click", () => ($("#sfx-lib").classList.contains("hidden") ? openSfx() : closeSfx()));
    $("#sfx-close").addEventListener("click", closeSfx);
    window.addEventListener("resize", placeSfx);
    $("#sfx-lib").addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); closeSfx(); } e.stopPropagation(); });
    $("#sfx-spark").addEventListener("change", (e) => pickSparkleSound(e.target.value));
    $("#tl-speed").addEventListener("change", (e) => { const v = Number(e.target.value); e.target.blur(); setSpeed(v); });   // blur: Space, S, Delete and Cmd+Z work again at once
    $("#tl-caps").addEventListener("click", () => decide({ noCaption: null }).then((ok) => ok && toast("Every caption is showing again.")));
    const guide = $("#guide"), shutGuide = () => { guide.classList.add("hidden"); try { localStorage.setItem("edith-guide-seen", "1"); } catch {} };
    $("#tl-guide").addEventListener("click", () => { guide.classList.remove("hidden"); $("#gd-close").focus(); });
    $("#gd-close").addEventListener("click", shutGuide);
    guide.addEventListener("click", (e) => { if (e.target === guide) shutGuide(); });
    window.addEventListener("keydown", (e) => { if (e.key === "Escape" && !guide.classList.contains("hidden")) shutGuide(); });
    $("#tl-hidden").addEventListener("click", () => {
      const ids = (S && S.broll ? S.broll : []).filter((b) => b.hidden).map((b) => b.id), tids = (S && S.titles ? S.titles : []).filter((t) => t.hidden).map((t) => t.id), n = ids.length + tids.length;
      if (n) decide({ ...(ids.length ? { broll: { remove: ids } } : {}), ...(tids.length ? { titles: { remove: tids } } : {}) }).then((ok) => ok && toast(`${n} hidden item${n > 1 ? "s" : ""} removed. Undo puts ${n > 1 ? "them" : "it"} back.`));
    });
    $("#broll-input").addEventListener("change", () => { const f = $("#broll-input").files[0]; $("#broll-input").value = ""; if (f) addBroll(f); });
    window.addEventListener("keydown", (e) => {
      if (capEditing || $("#editor").classList.contains("hidden") || /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName) || document.querySelector(".sheet:not(.hidden)")) return;
      if ((e.key === "Delete" || e.key === "Backspace") && tl && tl.sel) { e.preventDefault(); deleteSelected(); }
      else if (e.key === "Enter" && tl && tl.sel && tl.sel.kind === "cap" && document.activeElement.tagName !== "BUTTON") { e.preventDefault(); editCaption(tl.sel.i); }
      else if (e.key === "Enter" && tl && tl.sel && tl.sel.kind === "title" && document.activeElement.tagName !== "BUTTON") { e.preventDefault(); editTitle(tl.sel.id); }
      else if ((e.key === "s" || e.key === "S") && !e.metaKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); splitHere(); }
      else if ((e.key === "z" || e.key === "Z") && (e.metaKey || e.ctrlKey) && !e.shiftKey) { e.preventDefault(); $("#tl-undo").click(); }
    });
    $("#more-input").addEventListener("change", () => { const list = [...$("#more-input").files]; $("#more-input").value = ""; if (list.length) sendMore(list); });
    $("#tl-fit").addEventListener("click", () => tl.fit());
    $("#tl-in").addEventListener("click", () => tl.zoomAt(tl.W / 2, 1.5));
    $("#tl-out").addEventListener("click", () => tl.zoomAt(tl.W / 2, 1 / 1.5));
    $("#tl-cuts").addEventListener("click", async () => {
      if (!S || !S.edit) return;
      V.showCuts = !V.showCuts; $("#tl-cuts").classList.toggle("on", V.showCuts); $("#tl-cuts").textContent = V.showCuts ? "Hide cuts" : "Show cuts";
      tl.v.marked = null; const from = tl.v.k, to = V.showCuts ? 0 : 1;
      await tween(520, (q) => { tl.v.k = from + (to - from) * ease(q); tl.fit(); renderTop(); }); renderTools();
    });
    window.addEventListener("keydown", (e) => { if (e.code === "Space" && !capEditing && !/INPUT|SELECT|TEXTAREA|BUTTON/.test(document.activeElement.tagName) && !$("#editor").classList.contains("hidden")) { e.preventDefault(); togglePlay(); } });
    requestAnimationFrame(frameLoop);
  }

  renderStyles(); bindHome(); bindEditor(); loadHome();
  const m = location.hash.match(/^#p=(.+)$/); if (m) openProject(decodeURIComponent(m[1]));
})();
