// The timeline, drawn on one canvas so the gaps can close smoothly and it stays quick on long takes.
// "k" is how far the cuts are closed: 0 = the raw footage with the cuts marked, 1 = the finished edit.
(function (root) {
  const C = { row: "#101215", line: "#24272c", dim: "#7b808a", txt: "#d7d9dd", lime: "#39c8ff", dead: "#a78bfa", retake: "#f472b6", audio: "#34d399", bad: "#f87171", play: "#ef4444", scan: "#22d3ee", music: "#2dd4bf", whoosh: "#fbbf24", pop: "#fb7185" };
  const HEAD = 96, RULER = 24, PAD = 14;
  const TRACKS = [{ id: "v", label: "V1  Video", h: 62 }, { id: "c", label: "C1  Captions", h: 30 }, { id: "a", label: "A1  Voice", h: 58 }, { id: "s", label: "S1  Sound", h: 24 }];
  const GAP = 8, UI = '"Inter", -apple-system, "Helvetica Neue", Arial, sans-serif', MONO = '"SF Mono", Menlo, monospace';
  const kindColor = (k) => (k === "your cut" ? C.bad : ["repeat", "false start", "retake"].includes(k) ? C.retake : C.dead);
  const clock = (t) => { const m = Math.floor(t / 60), s = Math.floor(t - m * 60); return `${m}:${String(s).padStart(2, "0")}`; };

  class Timeline {
    constructor(canvas) {
      this.cv = canvas; this.ctx = canvas.getContext("2d");
      this.d = { total: 0, fps: 25, peaks: null, strip: null, edit: null, captions: [] };
      this.v = { k: 0, rawIn: 0, wave: 0, marked: new Set(), caps: 0, play: null, scan: null, now: -1, music: 1, fx: Infinity };   // music: how much of the bed is laid (0 to 1); fx: how many effects are shown   // marked: Set of shown cut indexes, or null for all
      this.pps = 10; this.scroll = 0; this.fitted = true; this.dirty = true;
      this.c0 = []; this.c1 = []; this.pre = [];
      this.onSeek = null; this.onCut = null; this.onMove = null;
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
        for (const s of segs) { this.segE.push(e); e += (s.f1 - s.f0) / this.d.fps; }
        this.re = !!(this.d.edit && this.d.edit.reordered);
        this.film = segs.map((_, i) => i).sort((a, b) => segs[a].f0 - segs[b].f0);      // the parts in the order they were filmed
        this.grab = null;
      }
      if (this.fitted) this.fit(); this.touch();
    }

    // ---------- time <-> position ----------
    /** How far the cuts are closed. Moved parts cannot slide shut along one line, so that view is either open (0) or closed (1). */
    kk() { return this.re ? (this.v.k < 0.5 ? 0 : 1) : this.v.k; }
    /** Moved parts: where a raw moment sits in the edit. A cut moment sits where the next filmed part starts. */
    playPos(t) {
      const segs = this.d.edit.segments, fps = this.d.fps;
      for (const i of this.film) { const a = segs[i].f0 / fps, b = segs[i].f1 / fps; if (t < a) return this.segE[i]; if (t < b) return this.segE[i] + (t - a); }
      const last = this.film[this.film.length - 1];
      return last == null ? t : this.segE[last] + (segs[last].f1 - segs[last].f0) / fps;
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
      return Math.min(segs[i].f1 / this.d.fps, segs[i].f0 / this.d.fps + (e - this.segE[i]));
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
        const part = this.onMove ? this.partAt(x, y) : -1;       // pressing a kept part: a click jumps there, a drag moves the part
        if (part >= 0) this.grab = { i: part, x0: x, x, on: false, drop: part };
        drag = true; if (this.onSeek) this.onSeek(this.rawAt(this.scroll + (x - HEAD) / this.pps));
      });
      window.addEventListener("mousemove", (e) => {
        const { x, y } = local(e), g = this.grab;
        if (g && !g.on && Math.abs(x - g.x0) > 6) { g.on = true; drag = false; }
        if (g && g.on) {
          g.x = x; g.drop = this.dropAt(x); cv.style.cursor = "grabbing"; cv.title = "";
          if (!this.fitted) { const edge = 36; if (x > this.W - edge) this.scroll += 14 / this.pps; else if (x < HEAD + edge) this.scroll -= 14 / this.pps; this.clamp(); }
          this.touch(); return;
        }
        if (drag && this.onSeek) this.onSeek(Math.max(0, Math.min(this.d.total, this.rawAt(this.scroll + (Math.max(HEAD, x) - HEAD) / this.pps))));
        else if (e.target === cv) {
          const cut = this.cutAt(x, y), part = !cut && this.onMove ? this.partAt(x, y) : -1;
          cv.style.cursor = cut ? "pointer" : part >= 0 ? "grab" : x > HEAD ? "text" : "default";
          cv.title = cut ? `${cut.kind} · ${(cut.t1 - cut.t0).toFixed(1)} s${cut.atoms.length ? " · click to bring it back" : ""}` : part >= 0 ? "Drag to move this part. Click to jump to it." : "";
        }
      });
      window.addEventListener("mouseup", () => {
        drag = false; const g = this.grab; this.grab = null;
        if (g && g.on) { cv.style.cursor = "grab"; this.touch(); if (g.drop !== g.i && g.drop !== g.i + 1 && this.onMove) this.onMove(g.i, g.drop); }
      });
      window.addEventListener("keydown", (e) => { if (e.key === "Escape" && this.grab) { this.grab = null; this.touch(); } });
      new ResizeObserver(() => this.resize()).observe(cv);
    }
    /** The kept part under the pointer, as its place in the edit (0 = first), or -1. Only in the closed view, on the video track. */
    partAt(x, y) {
      if (!this.d.edit || this.kk() < 0.999 || x < HEAD) return -1;
      const ty = this.trackY("v"); if (y < ty.y || y > ty.y + ty.h) return -1;
      const p = this.scroll + (x - HEAD) / this.pps, segs = this.d.edit.segments;
      for (let i = 0; i < segs.length; i++) if (p >= this.segE[i] && p < this.segE[i] + (segs[i].f1 - segs[i].f0) / this.d.fps) return i;
      return -1;
    }
    /** Where a dragged part would land: 0 = before the first part, n = after the last. */
    dropAt(x) {
      const p = this.scroll + (x - HEAD) / this.pps, segs = this.d.edit.segments;
      for (let i = 0; i < segs.length; i++) if (p < this.segE[i] + (segs[i].f1 - segs[i].f0) / this.d.fps / 2) return i;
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
      segs.forEach(([a, b]) => { const x0 = this.x(a); let x1 = closed ? x0 + (b - a) * this.pps : this.x(b); if (!d.edit) x1 = x0 + (x1 - x0) * v.rawIn; clip(a, x0, x1); });
      // a part being dragged: it dims where it was, and a bright line shows where it will land
      const g = this.grab;
      if (g && g.on && d.edit && segs[g.i]) {
        const len = (i) => (d.edit.segments[i].f1 - d.edit.segments[i].f0) / d.fps, ex = (e) => HEAD + (e - this.scroll) * this.pps;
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
      // S1: the music bed as one long bar, the effects as small marks where they land
      const snd = d.sound, Ss = this.trackY("s");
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
        (snd.cues || []).forEach((c, i) => {
          if (i >= v.fx || c.t > d.edit.duration) return;
          const x = this.x(this.editToRaw(c.t + 0.0005)); if (x < HEAD || x > right) return;
          const cy = Ss.y + Ss.h / 2, r = 5.5;
          ctx.fillStyle = c.kind === "pop" ? C.pop : C.whoosh; ctx.beginPath(); ctx.moveTo(x, cy - r); ctx.lineTo(x + r, cy); ctx.lineTo(x, cy + r); ctx.lineTo(x - r, cy); ctx.closePath(); ctx.fill();
          ctx.strokeStyle = C.row; ctx.lineWidth = 1.5; ctx.stroke();
        });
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
