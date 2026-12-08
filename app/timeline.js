// The timeline, drawn on one canvas so the gaps can close smoothly and it stays quick on long takes.
// "k" is how far the cuts are closed: 0 = the raw footage with the cuts marked, 1 = the finished edit.
(function (root) {
  const C = { row: "#101215", line: "#24272c", dim: "#7b808a", txt: "#d7d9dd", lime: "#39c8ff", dead: "#a78bfa", retake: "#f472b6", audio: "#34d399", bad: "#f87171", play: "#ef4444", scan: "#22d3ee", music: "#2dd4bf", whoosh: "#fbbf24", pop: "#fb7185", broll: "#c084fc", title: "#facc15" };
  const HEAD = 96, RULER = 24, PAD = 14;
  const TRACKS = [{ id: "t", label: "T1  Text", h: 24 }, { id: "b", label: "B1  B-roll", h: 24 }, { id: "v", label: "V1  Video", h: 62 }, { id: "c", label: "C1  Captions", h: 30 }, { id: "a", label: "A1  Voice", h: 58 }, { id: "s", label: "S1  Sound", h: 24 }];
  const GAP = 8, UI = '"Inter", -apple-system, "Helvetica Neue", Arial, sans-serif', MONO = '"SF Mono", Menlo, monospace';
  const kindColor = (k) => (k === "your cut" ? C.bad : ["repeat", "false start", "retake"].includes(k) ? C.retake : C.dead);
  const clock = (t) => { const m = Math.floor(t / 60), s = Math.floor(t - m * 60); return `${m}:${String(s).padStart(2, "0")}`; };

  class Timeline {
    constructor(canvas) {
      this.cv = canvas; this.ctx = canvas.getContext("2d");
      this.d = { total: 0, fps: 25, peaks: null, strip: null, edit: null, captions: [], broll: [], titles: [] };
      this.v = { k: 0, rawIn: 0, wave: 0, marked: new Set(), caps: 0, play: null, scan: null, now: -1, music: 1, fx: Infinity };   // music: how much of the bed is laid (0 to 1); fx: how many effects are shown   // marked: Set of shown cut indexes, or null for all
      this.pps = 10; this.scroll = 0; this.fitted = true; this.dirty = true;
      this.c0 = []; this.c1 = []; this.pre = [];
      this.onSeek = null; this.onCut = null; this.onMove = null; this.onTrim = null; this.onShot = null; this.onSelect = null; this.onEdit = null; this.onTitle = null; this.onEditTitle = null; this.draft = null;      // draft: { e0, e1 } of a text that is being typed and not saved yet
      this.sel = null; this.keepSel = null;                // keepSel: the first phrase of the part being changed, so its selection survives the change               // sel: { kind: "part", i } or { kind: "broll", id }: what Split, Delete and the handles act on
      this.re = false; this.film = []; this.grab = null;   // re: the parts were moved, so the edit no longer runs in filmed order
      this.bind(); this.resize();
      const loop = () => { if (this.dirty) { this.dirty = false; this.draw(); } requestAnimationFrame(loop); };
      requestAnimationFrame(loop);
    }
    touch() { this.dirty = true; }
    shown(i) { return !this.v.marked || this.v.marked.has(i); }
    resize() {
      const r = this.cv.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
      this.W = Math.max(200, r.width); this.H = Math.max(100, r.height);
      this.cv.width = Math.round(this.W * dpr); this.cv.height = Math.round(this.H * dpr);
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (this.fitted) this.fit(); this.touch();
    }
    set(patch) {
      Object.assign(this.d, patch);
      if ("edit" in patch) {
        const cuts = this.d.edit ? this.d.edit.cuts : [];
        this.c0 = cuts.map((c) => c.t0); this.c1 = cuts.map((c) => c.t1); this.pre = []; let acc = 0;
        for (const c of cuts) { this.pre.push(acc); acc += c.t1 - c.t0; }
        this.cutTotal = acc;
        const segs = this.d.edit ? this.d.edit.segments : []; this.segE = []; let e = 0;
        for (let i = 0; i < segs.length; i++) { this.segE.push(e); e += this.len(i); }
        // parts that were moved, or that play faster or slower, no longer line up with the footage second for second
        this.re = !!(this.d.edit && (this.d.edit.reordered || segs.some((s) => s.speed && s.speed !== 1)));
        this.film = segs.map((_, i) => i).sort((a, b) => segs[a].f0 - segs[b].f0);      // the parts in the order they were filmed
        this.grab = null;
        // the parts have changed. A selection only stays when that very part was just changed, and then it follows the
        // phrase the part began with (keepSel), because parts can join or come apart and their places shift
        if (this.sel && (this.sel.kind === "part" || this.sel.kind === "voice")) {
          const at = Number.isInteger(this.keepSel) ? segs.findIndex((s) => s.atoms.includes(this.keepSel)) : -1;
          this.sel = at >= 0 ? { kind: this.sel.kind, i: at } : null;
        }
        if (this.sel && this.sel.kind === "cap") this.sel = null;
        this.keepSel = null;
      }
      if ("titles" in patch && this.sel && this.sel.kind === "title" && !(this.d.titles || []).some((t) => t.id === this.sel.id && !t.hidden)) this.sel = null;
      if ("broll" in patch && this.sel && this.sel.kind === "broll" && !(this.d.broll || []).some((b) => b.id === this.sel.id && !b.hidden)) this.sel = null;
      if (this.fitted) this.fit(); this.touch();
    }

    // ---------- time <-> position ----------
    /** How long part i is in the edit, in seconds (its footage, faster or slower when a speed was set). */
    len(i) { const s = this.d.edit.segments[i], n = s.f1 - s.f0; return (s.speed && s.speed !== 1 ? Math.max(1, Math.round(n / s.speed)) : n) / this.d.fps; }
    /** How far the cuts are closed. Moved parts cannot slide shut along one line, so that view is either open (0) or closed (1). */
    kk() { return this.re ? (this.v.k < 0.5 ? 0 : 1) : this.v.k; }
    /** Moved parts: where a raw moment sits in the edit. A cut moment sits where the next filmed part starts. */
    playPos(t) {
      const segs = this.d.edit.segments, fps = this.d.fps;
      for (const i of this.film) { const a = segs[i].f0 / fps, b = segs[i].f1 / fps; if (t < a) return this.segE[i]; if (t < b) return this.segE[i] + Math.min(this.len(i), (t - a) / (segs[i].speed || 1)); }
      const last = this.film[this.film.length - 1];
      return last == null ? t : this.segE[last] + this.len(last);
    }
    pos(t, k = this.kk()) {                                     // raw seconds -> seconds along the strip
      if (this.re) return k < 0.5 ? t : this.playPos(t);
      let lo = 0, hi = this.c0.length - 1, i = -1;
      while (lo <= hi) { const m = (lo + hi) >> 1; if (this.c0[m] <= t) { i = m; lo = m + 1; } else hi = m - 1; }
      if (i < 0) return t;
      return t - k * (this.pre[i] + Math.min(t, this.c1[i]) - this.c0[i]);
    }
    rawAt(p, k = this.kk()) {                                   // the inverse
      if (this.re) return k < 0.5 ? p : this.editToRaw(Math.max(0, p));
      let lo = 0, hi = this.c0.length - 1, i = -1;
      while (lo <= hi) { const m = (lo + hi) >> 1; if (this.c0[m] - k * this.pre[m] <= p) { i = m; lo = m + 1; } else hi = m - 1; }
      if (i < 0) return p;
      const ps = this.c0[i] - k * this.pre[i], len = (this.c1[i] - this.c0[i]) * (1 - k);
      if (p <= ps + len && k < 0.999) return this.c0[i] + (p - ps) / (1 - k);
      return this.c1[i] + (p - ps - len);
    }
    editToRaw(e) {
      const segs = this.d.edit ? this.d.edit.segments : []; if (!segs.length) return e;
      let lo = 0, hi = segs.length - 1, i = 0;
      while (lo <= hi) { const m = (lo + hi) >> 1; if (this.segE[m] <= e) { i = m; lo = m + 1; } else hi = m - 1; }
      return Math.min(segs[i].f1 / this.d.fps, segs[i].f0 / this.d.fps + (e - this.segE[i]) * (segs[i].speed || 1));
    }
    rawToEdit(t) {
      if (this.re) return this.playPos(t);
      const segs = this.d.edit ? this.d.edit.segments : [];
      for (let i = 0; i < segs.length; i++) { const a = segs[i].f0 / this.d.fps, b = segs[i].f1 / this.d.fps; if (t < a) return this.segE[i]; if (t < b) return this.segE[i] + (t - a); }
      return this.d.edit ? this.d.edit.duration : t;
    }
    totalPos(k = this.kk()) { return Math.max(0.5, this.re ? (k < 0.5 ? this.d.total : this.d.edit.duration) : this.d.total - k * (this.cutTotal || 0)); }
    x(t) { return HEAD + (this.pos(t) - this.scroll) * this.pps; }
    fitPps(k = this.kk()) { return (this.W - HEAD - PAD * 2) / this.totalPos(k); }
    fit() { this.pps = this.fitPps(); this.scroll = 0; this.fitted = true; this.touch(); }
    zoomAt(px, factor) {
      const p = this.scroll + (px - HEAD) / this.pps;
      this.pps = Math.max(this.fitPps() * 0.999, Math.min(600, this.pps * factor));
      this.scroll = p - (px - HEAD) / this.pps; this.fitted = this.pps <= this.fitPps() * 1.001; this.clamp(); this.touch();
    }
    clamp() { const vis = (this.W - HEAD - PAD) / this.pps; this.scroll = Math.max(0, Math.min(Math.max(0, this.totalPos() - vis + PAD / this.pps), this.scroll)); }
    trackY(id) { let y = RULER + 6; for (const t of TRACKS) { if (t.id === id) return { y, h: t.h }; y += t.h + GAP; } return { y: RULER, h: 20 }; }
    /** where a raw time on a track sits on the page (for the cursors) */
    point(t, track) { const r = this.cv.getBoundingClientRect(), ty = this.trackY(track); return { x: r.left + Math.max(HEAD, Math.min(this.W - PAD, this.x(t))), y: r.top + ty.y + ty.h / 2 }; }

    // ---------- input ----------
    bind() {
      const cv = this.cv; let drag = false;
      const local = (e) => { const r = cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
      cv.addEventListener("wheel", (e) => {
        e.preventDefault(); const { x } = local(e);
        if (e.ctrlKey || e.metaKey) this.zoomAt(x, Math.exp(-e.deltaY * 0.012));
        else { this.scroll += (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) / this.pps; this.fitted = false; this.clamp(); this.touch(); }
      }, { passive: false });
      cv.addEventListener("mousedown", (e) => {
        const { x, y } = local(e); if (x < HEAD) return;
        const cut = this.cutAt(x, y);
        if (cut && this.onCut) { this.onCut(cut); return; }
        const hit = this.hit(x, y);
        // an edge of a part: drag to trim it. A b-roll shot: drag its middle to move it, an edge to make it longer or shorter.
        if (hit && hit.kind === "trim") { this.select({ kind: "part", i: hit.i }); this.grab = { kind: "trim", i: hit.i, side: hit.side, x0: x, x, on: false }; return; }
        if (hit && hit.kind === "broll") { this.select({ kind: "broll", id: hit.id }); this.grab = { kind: "broll", id: hit.id, edge: hit.edge, x0: x, x, on: false }; return; }
        if (hit && hit.kind === "title") { this.select({ kind: "title", id: hit.id }); this.grab = { kind: "title", id: hit.id, edge: hit.edge, x0: x, x, on: false }; return; }
        if (hit && hit.kind === "sound") { this.select({ kind: "sound", id: hit.id }); this.grab = { kind: "sound", id: hit.id, edge: "m", x0: x, x, on: false }; return; }
        // a kept part: a click selects it and jumps there, a drag moves it
        if (hit && hit.kind === "part") { this.select({ kind: "part", i: hit.i }); this.grab = { kind: "part", i: hit.i, x0: x, x, on: false, drop: hit.i }; }
        else if (hit && (hit.kind === "cap" || hit.kind === "voice")) this.select(hit);       // a caption, or the voice of a part: selected on its own
        else if (this.sel && this.inRow(y, "t", "b", "v", "c", "a", "s")) this.select(null);
        drag = true; if (this.onSeek) this.onSeek(this.rawAt(this.scroll + (x - HEAD) / this.pps));
      });
      cv.addEventListener("dblclick", (e) => {                 // a caption: type new words for it
        const { x, y } = local(e), hit = x < HEAD || this.cutAt(x, y) ? null : this.hit(x, y);
        if (hit && hit.kind === "cap" && this.onEdit) { e.preventDefault(); this.select(hit); this.onEdit(hit.i); }
        if (hit && hit.kind === "title" && this.onEditTitle) { e.preventDefault(); this.select({ kind: "title", id: hit.id }); this.onEditTitle(hit.id); }
      });
      window.addEventListener("mousemove", (e) => {
        const { x, y } = local(e), g = this.grab;
        if (g && !g.on && Math.abs(x - g.x0) > (g.kind === "part" ? 6 : 3)) { g.on = true; drag = false; }
        if (g && g.on) {
          g.x = x; if (g.kind === "part") g.drop = this.dropAt(x);
          cv.style.cursor = g.kind === "trim" || ((g.kind === "broll" || g.kind === "title") && g.edge !== "m") ? "ew-resize" : "grabbing"; cv.title = "";
          if (!this.fitted) { const edge = 36; if (x > this.W - edge) this.scroll += 14 / this.pps; else if (x < HEAD + edge) this.scroll -= 14 / this.pps; this.clamp(); }
          this.touch(); return;
        }
        if (drag && this.onSeek) this.onSeek(Math.max(0, Math.min(this.d.total, this.rawAt(this.scroll + (Math.max(HEAD, x) - HEAD) / this.pps))));
        else if (e.target === cv) {
          const cut = this.cutAt(x, y), hit = cut ? null : this.hit(x, y), k = hit && hit.kind;
          cv.style.cursor = cut ? "pointer" : k === "trim" || ((k === "broll" || k === "title") && hit.edge !== "m") ? "ew-resize" : k ? "grab" : x > HEAD ? "text" : "default";
          cv.title = cut ? `${cut.kind} · ${(cut.t1 - cut.t0).toFixed(1)} s${cut.atoms.length ? " · click to bring it back" : ""}`
            : k === "trim" ? "Drag this edge to trim the part, or to open it up again."
            : k === "broll" ? (hit.edge === "m" ? "Drag to move this shot. Drag an edge to make it longer or shorter." : "Drag to make this shot longer or shorter.")
            : k === "title" ? (hit.edge === "m" ? "Double-click to change this text. Drag to move it. Drag an edge to make it show longer or shorter." : "Drag to make this text show longer or shorter.")
            : k === "sound" ? "Drag to move this sound. Delete removes it."
            : k === "part" ? "Click to select. Drag to move this part. Drag an edge to trim it."
            : k === "cap" ? "Double-click to change the words. Click to select; Delete removes this caption. The picture and the voice stay."
            : k === "voice" ? "Click to select the voice of this part. Delete switches it off; the picture stays." : "";
          if (k === "cap" || k === "voice") cv.style.cursor = "pointer";
        }
      });
      window.addEventListener("mouseup", () => {
        drag = false; const g = this.grab; this.grab = null;
        if (!g || !g.on) return;
        cv.style.cursor = "default"; this.touch();
        const by = (g.x - g.x0) / this.pps;                       // how far it was dragged, in seconds
        if (g.kind === "part") { if (g.drop !== g.i && g.drop !== g.i + 1 && this.onMove) this.onMove(g.i, g.drop); }
        else if (Math.abs(by) < 0.02) return;
        else if (g.kind === "trim" && this.onTrim) this.onTrim(g.i, g.side, by);
        else if (g.kind === "broll" && this.onShot) this.onShot(g.id, g.edge, by);
        else if (g.kind === "sound" && this.onSound) this.onSound(g.id, by);
        else if (g.kind === "title" && this.onTitle) this.onTitle(g.id, g.edge, by);
      });
      window.addEventListener("keydown", (e) => { if (e.key === "Escape") { if (this.grab) this.grab = null; else if (this.sel) this.select(null); this.touch(); } });
      new ResizeObserver(() => this.resize()).observe(cv);
    }
    select(sel) { this.sel = sel; this.touch(); if (this.onSelect) this.onSelect(sel); }
    /** Where a text on screen sits on the page (for the box it is typed in). */
    titleRect(id) {
      const t = id == null ? this.draft : (this.d.titles || []).find((x) => x.id === id && !x.hidden); if (!t) return null;
      const r = this.cv.getBoundingClientRect(), row = this.trackY("t"), ex = (e) => HEAD + (e - this.scroll) * this.pps;
      const x0 = Math.max(HEAD, ex(t.e0)), x1 = Math.min(this.W, ex(t.e1));
      return { left: r.left + x0, right: r.left + Math.max(x0, x1), top: r.top + row.y, bottom: r.top + row.y + row.h };
    }
    /** Where caption i sits on the page (for the box its words are typed in). */
    capRect(i) {
      const c = (this.d.captions || [])[i]; if (!c) return null;
      const r = this.cv.getBoundingClientRect(), row = this.trackY("c"), fps = this.d.fps;
      const x0 = Math.max(HEAD, this.x(this.editToRaw(c.f0 / fps + 0.0005))), x1 = Math.min(this.W, this.x(this.editToRaw(c.f1 / fps - 0.0005)));
      return { left: r.left + x0, right: r.left + Math.max(x0, x1), top: r.top + row.y, bottom: r.top + row.y + row.h };
    }
    inRow(y, ...ids) { return ids.some((id) => { const r = this.trackY(id); return y >= r.y && y <= r.y + r.h; }); }
    /** What is under the pointer in the closed view: an edge of a part ("trim"), a part, or a b-roll shot (with which bit of it). */
    hit(x, y) {
      if (!this.d.edit || this.kk() < 0.999 || x < HEAD) return null;
      const ex = (e) => HEAD + (e - this.scroll) * this.pps;
      if (this.inRow(y, "t")) {                               // a text on screen
        const list = this.d.titles || [];
        for (let k = list.length - 1; k >= 0; k--) {
          const t = list[k]; if (t.hidden) continue;
          const x0 = ex(t.e0), x1 = ex(t.e1); if (x < x0 - 3 || x > x1 + 3) continue;
          const wide = x1 - x0 > 18;
          return { kind: "title", id: t.id, edge: this.onTitle && wide && x - x0 < 6 ? "l" : this.onTitle && wide && x1 - x < 6 ? "r" : "m" };
        }
        return null;
      }
      if (this.inRow(y, "b")) {
        const shots = this.d.broll || [];
        for (let k = shots.length - 1; k >= 0; k--) {
          const b = shots[k]; if (b.hidden) continue;
          const x0 = ex(b.e0), x1 = ex(b.e1); if (x < x0 - 3 || x > x1 + 3) continue;
          const wide = x1 - x0 > 18;
          return { kind: "broll", id: b.id, edge: this.onShot && wide && x - x0 < 6 ? "l" : this.onShot && wide && x1 - x < 6 ? "r" : "m" };
        }
        return null;
      }
      if (this.inRow(y, "s")) {                               // a sound effect placed by hand (where it was drawn)
        const boxes = this.soundBoxes || [];
        for (let k = boxes.length - 1; k >= 0; k--) if (x >= boxes[k].x0 - 3 && x <= boxes[k].x1 + 3) return { kind: "sound", id: boxes[k].id, edge: "m" };
        return null;
      }
      if (this.inRow(y, "c")) {                               // a caption
        const caps = this.d.captions || [], p = this.scroll + (x - HEAD) / this.pps, f = p * this.d.fps;
        for (let k = 0; k < caps.length; k++) if (f >= caps[k].f0 && f < caps[k].f1) return { kind: "cap", i: k };
        return null;
      }
      if (this.inRow(y, "a")) {                               // the voice of the part under the pointer
        const p = this.scroll + (x - HEAD) / this.pps, segs = this.d.edit.segments;
        for (let k = 0; k < segs.length; k++) if (p >= this.segE[k] && p < this.segE[k] + this.len(k)) return { kind: "voice", i: k };
        return null;
      }
      const i = this.onMove ? this.partAt(x, y) : -1; if (i < 0) return null;
      const x0 = ex(this.segE[i]), x1 = x0 + this.len(i) * this.pps;
      if (this.onTrim && x1 - x0 > 18) { if (x - x0 < 5) return { kind: "trim", i, side: "in" }; if (x1 - x < 5) return { kind: "trim", i, side: "out" }; }
      return { kind: "part", i };
    }
    /** The kept part under the pointer, as its place in the edit (0 = first), or -1. Only in the closed view, on the video track. */
    partAt(x, y) {
      if (!this.d.edit || this.kk() < 0.999 || x < HEAD) return -1;
      const ty = this.trackY("v"); if (y < ty.y || y > ty.y + ty.h) return -1;
      const p = this.scroll + (x - HEAD) / this.pps, segs = this.d.edit.segments;
      for (let i = 0; i < segs.length; i++) if (p >= this.segE[i] && p < this.segE[i] + this.len(i)) return i;
      return -1;
    }
    /** Where a dragged part would land: 0 = before the first part, n = after the last. */
    dropAt(x) {
      const p = this.scroll + (x - HEAD) / this.pps, segs = this.d.edit.segments;
      for (let i = 0; i < segs.length; i++) if (p < this.segE[i] + this.len(i) / 2) return i;
      return segs.length;
    }
    cutAt(x, y) {
      if (!this.d.edit || this.kk() > 0.5) return null;
      const ty = this.trackY("v"); if (y < ty.y || y > ty.y + ty.h) return null;
      return this.d.edit.cuts.find((c, i) => this.shown(i) && x >= this.x(c.t0) && x <= this.x(c.t0) + (c.t1 - c.t0) * (1 - this.kk()) * this.pps) || null;
    }

    // ---------- drawing ----------
    draw() {
      const { ctx, W, H, d } = this, right = W - PAD, v = { ...this.v, k: this.kk() };
      ctx.clearRect(0, 0, W, H);
      // rows and labels
      for (const t of TRACKS) {
        const { y, h } = this.trackY(t.id);
        ctx.fillStyle = C.row; rr(ctx, HEAD, y, right - HEAD, h, 5); ctx.fill();
        ctx.fillStyle = C.dim; ctx.font = `600 11px ${UI}`; ctx.textBaseline = "middle"; ctx.textAlign = "left"; ctx.fillText(t.label, 12, y + h / 2);
      }
      if (!d.total) return;
      // ruler
      const steps = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600]; const step = steps.find((s) => s * this.pps >= 64) || 600;
      ctx.font = `500 10px ${MONO}`; ctx.fillStyle = C.dim; ctx.textBaseline = "alphabetic";
      for (let p = Math.floor(this.scroll / step) * step; p <= this.scroll + (right - HEAD) / this.pps; p += step) {
        const x = HEAD + (p - this.scroll) * this.pps; if (x < HEAD - 1) continue;
        ctx.fillRect(x, RULER - 5, 1, 5); ctx.fillText(step < 1 ? p.toFixed(1) : clock(p), x + 4, RULER - 7);
      }
      ctx.save(); ctx.beginPath(); ctx.rect(HEAD, 0, right - HEAD, H); ctx.clip();
      const V = this.trackY("v"), Cc = this.trackY("c"), Aa = this.trackY("a");
      const segs = d.edit ? d.edit.segments.map((s) => [s.f0 / d.fps, s.f1 / d.fps]) : [[0, d.total]];
      const cuts = d.edit ? d.edit.cuts : [];

      // V1: kept parts with little frames in them
      const tileH = V.h - 8, tileW = Math.round(tileH * 9 / 16);
      const clip = (a, x0, x1) => {
        if (x1 < HEAD || x0 > right || x1 - x0 < 0.5) return;
        ctx.save(); rr(ctx, x0 + 0.5, V.y + 4, Math.max(1, x1 - x0 - 1.5), tileH, 4); ctx.clip();
        ctx.fillStyle = "#2b3a52"; ctx.fillRect(x0, V.y + 4, x1 - x0, tileH);
        if (d.strip && d.strip.img && d.strip.img.complete && d.strip.img.naturalWidth) {
          for (let x = Math.max(x0, HEAD - tileW); x < Math.min(x1, right); x += tileW) {
            const t = this.rawAt(this.scroll + (x - HEAD) / this.pps), n = Math.max(0, Math.min(d.strip.tiles - 1, Math.floor(Math.max(a, t) / d.strip.every)));
            ctx.drawImage(d.strip.img, n * d.strip.tileW, 0, d.strip.tileW, d.strip.tileH, x, V.y + 4, tileW, tileH);
          }
          ctx.fillStyle = "rgba(11,12,14,.18)"; ctx.fillRect(x0, V.y + 4, x1 - x0, tileH);
        } else { ctx.fillStyle = "#34465f"; for (let x = x0 + 30; x < x1; x += 32) ctx.fillRect(x, V.y + 4, 2, tileH); }
        ctx.restore();
        ctx.strokeStyle = "#4a6286"; ctx.lineWidth = 1; rr(ctx, x0 + 0.5, V.y + 4.5, Math.max(1, x1 - x0 - 1.5), tileH - 1, 4); ctx.stroke();
      };
      const closed = this.re && v.k >= 0.5;                      // moved parts: each one is laid where it plays, as long as it is
      segs.forEach(([a, b], i) => {
        const x0 = this.x(a); let x1 = closed ? x0 + this.len(i) * this.pps : this.x(b); if (!d.edit) x1 = x0 + (x1 - x0) * v.rawIn; clip(a, x0, x1);
        // a part that plays faster or slower says so
        const sp = d.edit && d.edit.segments[i].speed;
        if (sp && v.k >= 0.999 && x1 - x0 > 30 && x1 > HEAD && x0 < right) { ctx.fillStyle = "rgba(11,12,14,.78)"; rr(ctx, x0 + 4, V.y + 7, 30, 14, 3); ctx.fill(); ctx.fillStyle = C.whoosh; ctx.font = `700 9.5px ${MONO}`; ctx.textBaseline = "middle"; ctx.textAlign = "center"; ctx.fillText(`${sp}×`, x0 + 19, V.y + 14.5); ctx.textAlign = "left"; }
      });
      // a part being dragged: it dims where it was, and a bright line shows where it will land
      const g = this.grab, sel = this.sel, exx = (e) => HEAD + (e - this.scroll) * this.pps;
      // the selected part: a white frame, with a grip on each edge (drag a grip to trim)
      if (d.edit && v.k >= 0.999 && sel && sel.kind === "part" && d.edit.segments[sel.i] && !(g && g.on && g.kind === "part")) {
        let x0 = exx(this.segE[sel.i]), x1 = x0 + this.len(sel.i) * this.pps, note = "";
        if (g && g.on && g.kind === "trim" && g.i === sel.i) {
          const dx = g.x - g.x0, by = dx / this.pps;
          if (g.side === "in") x0 = Math.min(x1 - 4, x0 + dx); else x1 = Math.max(x0 + 4, x1 + dx);
          note = `${(g.side === "in" ? -by : by) >= 0 ? "+" : "−"}${Math.abs(by).toFixed(1)} s`;
        }
        if (x1 > HEAD && x0 < right) {
          ctx.strokeStyle = "#fff"; ctx.lineWidth = 2; rr(ctx, x0 + 1, V.y + 3, Math.max(2, x1 - x0 - 2), V.h - 6, 5); ctx.stroke();
          ctx.fillStyle = "#fff"; rr(ctx, x0 + 2, V.y + V.h / 2 - 10, 3, 20, 1.5); ctx.fill(); rr(ctx, x1 - 5, V.y + V.h / 2 - 10, 3, 20, 1.5); ctx.fill();
          if (note) { const nx = Math.max(HEAD + 2, Math.min(right - 46, (g.side === "in" ? x0 : x1) - 22)); ctx.fillStyle = "#0b0c0e"; rr(ctx, nx, V.y + 6, 44, 16, 4); ctx.fill(); ctx.fillStyle = "#fff"; ctx.font = `700 10px ${MONO}`; ctx.textBaseline = "middle"; ctx.textAlign = "center"; ctx.fillText(note, nx + 22, V.y + 14.5); ctx.textAlign = "left"; }
        }
      }
      // B1: the b-roll shots, each over the stretch of the edit it covers
      const Bb = this.trackY("b");
      if (d.edit) for (const b of d.broll || []) {
        if (b.hidden) continue;
        let x0 = v.k >= 0.999 ? exx(b.e0) : this.x(b.at), x1 = x0 + (b.e1 - b.e0) * this.pps;
        if (g && g.on && g.kind === "broll" && g.id === b.id) { const dx = g.x - g.x0; if (g.edge !== "r") x0 += dx; if (g.edge !== "l") x1 += dx; if (x1 - x0 < 6) { if (g.edge === "l") x0 = x1 - 6; else x1 = x0 + 6; } }
        if (x1 < HEAD || x0 > right) continue;
        const on = sel && sel.kind === "broll" && sel.id === b.id, w = Math.max(3, x1 - x0);
        ctx.fillStyle = hexA(C.broll, on ? 0.6 : 0.36); rr(ctx, x0, Bb.y + 2, w, Bb.h - 4, 4); ctx.fill();
        ctx.strokeStyle = on ? "#fff" : C.broll; ctx.lineWidth = on ? 1.5 : 1; rr(ctx, x0 + 0.5, Bb.y + 2.5, w - 1, Bb.h - 5, 4); ctx.stroke();
        if (w > 44) { ctx.save(); ctx.beginPath(); ctx.rect(x0 + 2, Bb.y, w - 6, Bb.h); ctx.clip(); ctx.fillStyle = "#fff"; ctx.font = `700 9.5px ${UI}`; ctx.textBaseline = "middle"; ctx.textAlign = "left"; ctx.fillText(String(b.file).replace(/\.[^.]+$/, ""), x0 + 8, Bb.y + Bb.h / 2 + 0.5); ctx.restore(); }
        if (on && w > 18) { ctx.fillStyle = "#fff"; rr(ctx, x0 + 2, Bb.y + 6, 2.5, Bb.h - 12, 1); ctx.fill(); rr(ctx, x1 - 4.5, Bb.y + 6, 2.5, Bb.h - 12, 1); ctx.fill(); }
      }
      // T1: text on screen, each over the stretch of the edit it shows for
      const Tt = this.trackY("t");
      if (d.edit && v.k >= 0.999) for (const t of d.titles || []) {
        if (t.hidden) continue;
        let x0 = exx(t.e0), x1 = exx(t.e1);
        if (g && g.on && g.kind === "title" && g.id === t.id) { const dx = g.x - g.x0; if (g.edge !== "r") x0 += dx; if (g.edge !== "l") x1 += dx; if (x1 - x0 < 6) { if (g.edge === "l") x0 = x1 - 6; else x1 = x0 + 6; } }
        if (x1 < HEAD || x0 > right) continue;
        const on = sel && sel.kind === "title" && sel.id === t.id, w = Math.max(3, x1 - x0);
        ctx.fillStyle = hexA(C.title, on ? 0.95 : 0.8); rr(ctx, x0, Tt.y + 2, w, Tt.h - 4, 4); ctx.fill();
        if (on) { ctx.strokeStyle = "#fff"; ctx.lineWidth = 2; rr(ctx, x0 - 1, Tt.y + 1, w + 2, Tt.h - 2, 5); ctx.stroke(); }
        if (w > 26) { ctx.save(); ctx.beginPath(); ctx.rect(x0 + 2, Tt.y, w - 6, Tt.h); ctx.clip(); ctx.fillStyle = "#111"; ctx.font = `700 10px ${UI}`; ctx.textBaseline = "middle"; ctx.textAlign = "left"; ctx.fillText(t.text, x0 + 7, Tt.y + Tt.h / 2 + 0.5); ctx.restore(); }
        if (on && w > 18) { ctx.fillStyle = "#111"; rr(ctx, x0 + 2, Tt.y + 6, 2.5, Tt.h - 12, 1); ctx.fill(); rr(ctx, x1 - 4.5, Tt.y + 6, 2.5, Tt.h - 12, 1); ctx.fill(); }
      }
      // a text being typed that is not saved yet: a dashed outline where it will go
      if (this.draft && d.edit && v.k >= 0.999) {
        const x0 = exx(this.draft.e0), w = Math.max(6, (this.draft.e1 - this.draft.e0) * this.pps);
        ctx.save(); ctx.setLineDash([4, 3]); ctx.strokeStyle = C.title; ctx.lineWidth = 1.5; rr(ctx, x0 + 0.5, Tt.y + 2.5, w - 1, Tt.h - 5, 4); ctx.stroke(); ctx.restore();
        ctx.fillStyle = hexA(C.title, 0.25); rr(ctx, x0, Tt.y + 2, w, Tt.h - 4, 4); ctx.fill();
      }
      if (g && g.on && g.kind === "part" && d.edit && segs[g.i]) {
        const len = (i) => this.len(i), ex = (e) => HEAD + (e - this.scroll) * this.pps;
        const gx = ex(this.segE[g.i]), gw = len(g.i) * this.pps;
        ctx.fillStyle = "rgba(11,12,14,.62)"; rr(ctx, gx, V.y + 4, gw, tileH, 4); ctx.fill();
        const n = d.edit.segments.length, at = g.drop >= n ? ex(this.segE[n - 1] + len(n - 1)) : ex(this.segE[g.drop]);
        if (g.drop !== g.i && g.drop !== g.i + 1) {
          const lx = Math.max(HEAD + 2, Math.min(right - 2, at));
          ctx.fillStyle = C.lime; ctx.fillRect(lx - 1.5, V.y - 2, 3, V.h + 4);
          ctx.beginPath(); ctx.moveTo(lx - 6, V.y - 3); ctx.lineTo(lx + 6, V.y - 3); ctx.lineTo(lx, V.y + 5); ctx.closePath(); ctx.fill();
        }
        // the part itself, riding under the pointer
        const w = Math.max(24, Math.min(gw, 220)), px = Math.max(HEAD, Math.min(right - w, g.x - w / 2));
        ctx.globalAlpha = 0.92; ctx.fillStyle = "#1d3a52"; rr(ctx, px, V.y + 1, w, V.h - 2, 5); ctx.fill();
        ctx.strokeStyle = C.lime; ctx.lineWidth = 2; rr(ctx, px + 1, V.y + 2, w - 2, V.h - 4, 5); ctx.stroke(); ctx.globalAlpha = 1;
        if (w > 60) { ctx.fillStyle = "#fff"; ctx.font = `700 10.5px ${UI}`; ctx.textBaseline = "middle"; ctx.textAlign = "left"; ctx.fillText(`Part ${g.i + 1}`, px + 8, V.y + V.h / 2, w - 12); }
      }
      // until a cut is closed it is still footage: draw it as footage, then mark it once it has been found
      if (v.k < 0.999) cuts.forEach((c) => { const x0 = this.x(c.t0); clip(c.t0, x0, x0 + (c.t1 - c.t0) * (1 - v.k) * this.pps); });
      // the cuts, while they are still open
      if (v.k < 0.999) cuts.forEach((c, i) => {
        if (!this.shown(i)) return;
        const x0 = this.x(c.t0), w = (c.t1 - c.t0) * (1 - v.k) * this.pps; if (w < 0.6 || x0 > right || x0 + w < HEAD) return;
        const col = kindColor(c.kind);
        ctx.globalAlpha = 1 - v.k * 0.6;
        ctx.fillStyle = hexA(col, 0.32); rr(ctx, x0, V.y + 2, w, V.h - 4, 4); ctx.fill();
        ctx.strokeStyle = col; ctx.lineWidth = 1.5; ctx.setLineDash([5, 4]); rr(ctx, x0 + 0.75, V.y + 2.75, Math.max(1, w - 1.5), V.h - 5.5, 4); ctx.stroke(); ctx.setLineDash([]);
        if (w > 46) { ctx.fillStyle = "#fff"; ctx.font = `700 9.5px ${UI}`; ctx.textBaseline = "middle"; ctx.textAlign = "left"; ctx.fillText(c.kind, x0 + 6, V.y + V.h / 2, w - 10); }
        ctx.globalAlpha = 1;
      });

      // C1: caption blocks
      const caps = d.captions || [];
      ctx.font = `700 10px ${UI}`; ctx.textBaseline = "middle"; ctx.textAlign = "left";
      for (let i = 0; i < caps.length && i < v.caps; i++) {
        const c = caps[i], x0 = this.x(this.editToRaw(c.f0 / d.fps + 0.0005)), x1 = this.x(this.editToRaw(c.f1 / d.fps - 0.0005));
        if (x1 < HEAD || x0 > right) continue;
        const w = Math.max(2, x1 - x0 - 2), on = i === v.now;
        ctx.fillStyle = on ? C.lime : "#d9dce1"; rr(ctx, x0, Cc.y + 5, w, Cc.h - 10, 3); ctx.fill();
        if (this.sel && this.sel.kind === "cap" && this.sel.i === i) { ctx.strokeStyle = "#fff"; ctx.lineWidth = 2; rr(ctx, x0 - 1, Cc.y + 3, w + 2, Cc.h - 6, 4); ctx.stroke(); }
        if (w > 26) { ctx.save(); ctx.beginPath(); ctx.rect(x0, Cc.y, w - 2, Cc.h); ctx.clip(); ctx.fillStyle = "#111"; ctx.fillText(c.text, x0 + 4, Cc.y + Cc.h / 2 + 0.5); ctx.restore(); }
      }

      // A1: the voice
      if (d.peaks) {
        const mid = Aa.y + Aa.h / 2, maxH = Aa.h - 8, limit = v.wave * d.total;
        for (let x = HEAD; x < right; x += 3) {
          const t0 = this.rawAt(this.scroll + (x - HEAD) / this.pps), t1 = this.rawAt(this.scroll + (x + 3 - HEAD) / this.pps);
          if (t0 >= d.total || t0 > limit) break;
          let m = 0; const i0 = Math.floor(t0 * 50), i1 = Math.max(i0 + 1, Math.ceil(t1 * 50));
          for (let i = i0; i < i1 && i < d.peaks.length; i++) if (d.peaks[i] > m) m = d.peaks[i];
          const tm = (t0 + t1) / 2; let col = C.audio;
          if (v.k < 0.999) { const ci = cuts.findIndex((c, i) => this.shown(i) && tm >= c.t0 && tm < c.t1); if (ci >= 0) col = kindColor(cuts[ci].kind); }
          const h = Math.max(2, (m / 100) * maxH);
          ctx.fillStyle = col; ctx.fillRect(x, mid - h / 2, 2, h);
        }
      }
      // the voice of a part that was switched off is greyed, and the selected voice gets a frame
      if (d.edit && v.k >= 0.999) d.edit.segments.forEach((s, i) => {
        const x0 = HEAD + (this.segE[i] - this.scroll) * this.pps, w = this.len(i) * this.pps; if (x0 + w < HEAD || x0 > right) return;
        if (s.mute) { ctx.fillStyle = "rgba(11,12,14,.78)"; ctx.fillRect(x0, Aa.y, w, Aa.h); if (w > 40) { ctx.fillStyle = C.dim; ctx.font = `700 9.5px ${UI}`; ctx.textBaseline = "middle"; ctx.textAlign = "center"; ctx.fillText("voice off", x0 + w / 2, Aa.y + Aa.h / 2, w - 6); ctx.textAlign = "left"; } }
        if (this.sel && this.sel.kind === "voice" && this.sel.i === i) { ctx.strokeStyle = "#fff"; ctx.lineWidth = 2; rr(ctx, x0 + 1, Aa.y + 2, Math.max(2, w - 2), Aa.h - 4, 5); ctx.stroke(); }
      });
      // S1: the music bed as one long bar, the effects as small marks where they land
      const snd = d.sound, Ss = this.trackY("s");
      this.soundBoxes = [];
      if (snd && d.edit) {
        const fpsS = d.fps || 25, endRaw = this.editToRaw(Math.max(0, d.edit.duration - 0.001));
        if (snd.music && v.music > 0) {
          // moved parts in the open view lie in filmed order, so the bed is drawn under all of it
          const open = this.re && v.k < 0.5, mEnd = Math.min(1, v.music);
          const x0 = Math.max(HEAD, this.x(open ? 0 : this.editToRaw(0))), x1 = Math.min(right, this.x(open ? d.total * mEnd : this.editToRaw(Math.max(0, d.edit.duration * mEnd - 0.001))));
          if (x1 > x0) {
            ctx.fillStyle = hexA(C.music, 0.22); rr(ctx, x0, Ss.y + 4, x1 - x0, Ss.h - 8, 4); ctx.fill();
            ctx.fillStyle = hexA(C.music, 0.9);
            for (let x = x0 + 3; x < x1 - 2; x += 4) { const hgt = 3 + 5 * Math.abs(Math.sin(x * 0.09) * Math.cos(x * 0.031)); ctx.fillRect(x, Ss.y + Ss.h / 2 - hgt / 2, 2, hgt); }
            if (x1 - x0 > 120) { ctx.font = `700 9.5px ${UI}`; ctx.textBaseline = "middle"; ctx.textAlign = "left"; const name = String(snd.music).replace(/\.[^.]+$/, ""); const tw = Math.min(ctx.measureText(name).width + 10, x1 - x0 - 8); ctx.fillStyle = C.row; rr(ctx, x0 + 4, Ss.y + 5, tw, Ss.h - 10, 3); ctx.fill(); ctx.fillStyle = C.music; ctx.fillText(name, x0 + 9, Ss.y + Ss.h / 2 + 0.5, tw - 8); }
          }
        }
        const boxes = [];
        (snd.cues || []).forEach((c, i) => {
          if (i >= v.fx || c.t > d.edit.duration) return;
          if (c.placed) {                                       // placed by hand: a mark where it lands, and its name
            const g = this.grab && this.grab.on && this.grab.kind === "sound" && this.grab.id === c.id ? this.grab.x - this.grab.x0 : 0;
            // a bar as long as the sound, with a white tick where it lands (a riser's tick is at its end)
            const end = Math.min(d.edit.duration - 0.001, c.t + (c.len || 1));
            const xs = this.x(this.editToRaw(c.t + 0.0005)) + g, xe = Math.max(xs + 6, this.x(this.editToRaw(end)) + g), xh = this.x(this.editToRaw(c.hit + 0.0005)) + g;
            if (xe < HEAD || xs > right) return;
            ctx.font = `700 9.5px ${UI}`; ctx.textBaseline = "middle"; ctx.textAlign = "left";
            const name = String(c.name || ""), y0 = Ss.y + 3, hh = Ss.h - 6, sel = this.sel && this.sel.kind === "sound" && this.sel.id === c.id;
            const col = c.kind === "riser" ? C.pop : c.kind === "impact" ? C.dead : /whoosh|swipe/.test(c.kind) ? C.whoosh : /^(sparkle|twinkle|magic|ding|notify)$/.test(c.kind) ? C.title : C.broll;
            ctx.fillStyle = hexA(col, sel ? 0.95 : 0.75); rr(ctx, xs, y0, xe - xs, hh, 4); ctx.fill();
            ctx.fillStyle = "#fff"; ctx.fillRect(Math.min(xe - 2, Math.max(xs, xh - 1)), y0, 2, hh);
            const tw = ctx.measureText(name).width;
            if (xe - xs > tw + 10) { ctx.fillStyle = "#101216"; ctx.fillText(name, xs + 5, y0 + hh / 2 + 0.5, xe - xs - 8); }
            else { ctx.fillStyle = col; ctx.fillText(name, xe + 4, y0 + hh / 2 + 0.5); }        // too short for its name: the name sits after it
            if (sel) { ctx.strokeStyle = "#fff"; ctx.lineWidth = 2; rr(ctx, xs - 1, y0 - 1, xe - xs + 2, hh + 2, 5); ctx.stroke(); }
            boxes.push({ id: c.id, x0: xs, x1: xe });
            return;
          }
          const x = this.x(this.editToRaw(c.t + 0.0005)); if (x < HEAD || x > right) return;
          const cy = Ss.y + Ss.h / 2, r = 5.5;
          if (c.spark || c.kind === "sparkle") { ctx.fillStyle = C.title; ctx.beginPath(); for (let k = 0; k < 8; k++) { const q = k % 2 ? r * 0.38 : r * 1.5, a = (k * Math.PI) / 4 - Math.PI / 2; ctx.lineTo(x + Math.cos(a) * q, cy + Math.sin(a) * q); } ctx.closePath(); ctx.fill(); return; }   // a sparkle: a little star
          ctx.fillStyle = c.kind === "pop" ? C.pop : C.whoosh; ctx.beginPath(); ctx.moveTo(x, cy - r); ctx.lineTo(x + r, cy); ctx.lineTo(x, cy + r); ctx.lineTo(x - r, cy); ctx.closePath(); ctx.fill();
          ctx.strokeStyle = C.row; ctx.lineWidth = 1.5; ctx.stroke();
        });
        this.soundBoxes = boxes;
        void fpsS; void endRaw;
      }
      // end of the edit, reading line, playhead
      const xe = HEAD + (this.totalPos() - this.scroll) * this.pps; if (xe < right) { ctx.fillStyle = "rgba(255,255,255,.22)"; ctx.fillRect(xe, RULER, 1, H - RULER); }
      if (v.scan != null) { const x = this.x(v.scan); ctx.fillStyle = C.scan; ctx.fillRect(x, RULER, 2, H - RULER - 4); }
      if (v.play != null) { const x = this.x(v.play); ctx.fillStyle = C.play; ctx.fillRect(x - 1, 4, 2, H - 8); ctx.beginPath(); ctx.moveTo(x - 6, 4); ctx.lineTo(x + 6, 4); ctx.lineTo(x, 13); ctx.fill(); }
      ctx.restore();
    }
  }
  function rr(ctx, x, y, w, h, r) { ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(x, y, Math.max(0, w), Math.max(0, h), r); else ctx.rect(x, y, w, h); }
  function hexA(hex, a) { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`; }

  root.EdithTimeline = Timeline;
})(window);
