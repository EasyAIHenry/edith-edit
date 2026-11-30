// The cursor swarm: many labelled cursors with motion trails, drawn on one canvas above the whole window.
// It only draws. What each cursor does (and that it stands for a real result) is decided in app.js.
(function (root) {
  "use strict";
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const ARROW = [[2, 2], [2, 18], [6.5, 13.8], [9.6, 20.4], [12.4, 19.1], [9.4, 12.6], [15.4, 12.4]];
  const TRAIL_MS = 300;

  class EdithSwarm {
    constructor(canvas) {
      this.cv = canvas; this.ctx = canvas.getContext("2d");
      this.agents = new Map(); this.pings = []; this.raf = 0;
      this.calm = root.matchMedia ? root.matchMedia("(prefers-reduced-motion: reduce)").matches : false;
      this.tick = this.tick.bind(this);
      root.addEventListener("resize", () => this.resize()); this.resize();
    }
    resize() {
      const dpr = Math.min(2, root.devicePixelRatio || 1), w = root.innerWidth, h = root.innerHeight;
      this.cv.width = Math.round(w * dpr); this.cv.height = Math.round(h * dpr); this.dpr = dpr; this.W = w; this.H = h; this.wake();
    }
    /** A named group of cursors. Asking again for the same name gives the same cursors back. */
    team(label, color, n = 1) {
      const out = [];
      for (let i = 0; i < n; i++) {
        const key = `${label}#${i}`;
        if (!this.agents.has(key)) this.agents.set(key, { key, label: n > 1 ? `${label} ${i + 1}` : label, color, x: 0, y: 0, on: false, alpha: 0, trail: [], m: null });
        const a = this.agents.get(key); a.color = color; out.push(a);
      }
      return out;
    }
    /** Put a cursor somewhere at once (no travel). */
    place(a, x, y) { this.stop(a); a.x = x; a.y = y; a.on = true; a.trail.length = 0; this.wake(); }
    /** Keep a cursor glued to a moving point (called every frame by a tween); it still leaves a trail. */
    follow(a, x, y) { this.stop(a); if (!a.on) { a.trail.length = 0; a.on = true; } a.x = x; a.y = y; this.mark(a); this.wake(); }
    /** Fly a cursor to a point along a slight curve. Resolves on arrival. */
    move(a, x, y, ms = 160) {
      this.stop(a);
      if (!a.on) { a.on = true; a.trail.length = 0; }
      if (this.calm || ms <= 0) { a.x = x; a.y = y; this.wake(); return sleep(Math.max(0, ms)); }
      const dx = x - a.x, dy = y - a.y, d = Math.hypot(dx, dy) || 1, bend = (a.bend = -(a.bend || (a.key.charCodeAt(a.key.length - 1) % 2 ? 1 : -1))) * Math.min(90, d * 0.16);
      return new Promise((resolve) => {
        a.m = { x0: a.x, y0: a.y, x1: x, y1: y, cx: (a.x + x) / 2 - (dy / d) * bend, cy: (a.y + y) / 2 + (dx / d) * bend, t0: performance.now(), dur: ms, resolve };
        this.wake();
      });
    }
    stop(a) { if (a.m) { const r = a.m.resolve; a.m = null; r(); } }
    hide(list) { for (const a of [].concat(list)) { this.stop(a); a.on = false; } this.wake(); }
    clear() { for (const a of this.agents.values()) { this.stop(a); a.on = false; a.alpha = 0; a.trail.length = 0; } this.pings.length = 0; this.wake(); }
    /** A small ring where a cursor just did something. */
    ping(x, y, color) { if (!this.calm) { this.pings.push({ x, y, color, t: performance.now() }); this.wake(); } }
    mark(a) { const now = performance.now(), last = a.trail[a.trail.length - 1]; if (!last || now - last.t > 8) a.trail.push({ x: a.x, y: a.y, t: now }); }

    /**
     * Share a list of jobs between cursors. Each job is a list of stops { at: () => ({x, y}) or null, act: () => void }:
     * the cursor flies to the stop, the stop's real result is shown, then it flies on. Jobs are taken in order.
     * `budget` is roughly how long the whole list should take.
     */
    async run(agents, jobs, { budget = 2000, min = 70, max = 260, from = null } = {}) {
      if (!jobs.length || !agents.length) return;
      const n = this.calm ? 1 : Math.min(agents.length, jobs.length);
      const per = clamp((budget * n) / jobs.length, min, max);
      let next = 0;
      const work = async (a, k) => {
        if (k) await sleep((k * per) / n);
        if (!a.on && from) { const p = from(); if (p) this.place(a, p.x, p.y); }
        while (next < jobs.length) {
          const stops = jobs[next++], each = per / stops.length;
          for (const s of stops) {
            const p = s.at ? s.at() : null;
            if (p) { await this.move(a, p.x, p.y, each * 0.62); this.ping(p.x, p.y, a.color); }
            if (s.act) s.act();
            await sleep(each * 0.38);
          }
        }
        this.hide(a);
      };
      await Promise.all(agents.slice(0, n).map(work));
    }

    wake() { if (!this.raf) this.raf = requestAnimationFrame(this.tick); }
    tick(now) {
      this.raf = 0;
      const c = this.ctx, dpr = this.dpr; let busy = false;
      c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, this.W, this.H);
      // pings
      this.pings = this.pings.filter((p) => now - p.t < 420);
      for (const p of this.pings) { const q = (now - p.t) / 420; c.globalAlpha = (1 - q) * 0.7; c.strokeStyle = p.color; c.lineWidth = 2 - q; c.beginPath(); c.arc(p.x, p.y, 4 + q * 16, 0, 6.2832); c.stroke(); busy = true; }
      // moves and trails first (under every cursor), with a glow
      c.globalCompositeOperation = "lighter"; c.lineCap = "round";
      for (const a of this.agents.values()) {
        if (a.m) {
          const m = a.m, q = clamp((now - m.t0) / m.dur, 0, 1), e = 1 - Math.pow(1 - q, 3), u = 1 - e;
          a.x = u * u * m.x0 + 2 * u * e * m.cx + e * e * m.x1; a.y = u * u * m.y0 + 2 * u * e * m.cy + e * e * m.y1; this.mark(a);
          if (q >= 1) { a.m = null; m.resolve(); }
          busy = true;
        }
        while (a.trail.length && now - a.trail[0].t > TRAIL_MS) a.trail.shift();
        a.alpha += ((a.on ? 1 : 0) - a.alpha) * (a.on ? 0.5 : 0.22); if (a.alpha < 0.02 && !a.on) a.alpha = 0;
        if (a.alpha > 0 && a.alpha < 0.98) busy = true;
        const t = a.trail; if (t.length < 2 || !a.alpha) { if (t.length) busy = true; continue; }
        busy = true; c.strokeStyle = a.color;
        for (let i = 1; i < t.length; i++) {
          const life = 1 - (now - t[i].t) / TRAIL_MS; if (life <= 0) continue;
          c.globalAlpha = life * life * 0.75 * a.alpha; c.lineWidth = 0.8 + life * 5.5;
          c.beginPath(); c.moveTo(t[i - 1].x, t[i - 1].y); c.lineTo(t[i].x, t[i].y); c.stroke();
        }
      }
      c.globalCompositeOperation = "source-over";
      // the cursors and their name tags on top
      c.font = '700 11px "Inter", "SF Pro Text", -apple-system, "Helvetica Neue", Arial, sans-serif'; c.textBaseline = "middle";
      for (const a of this.agents.values()) {
        if (!a.alpha) continue;
        c.globalAlpha = a.alpha; c.save(); c.translate(Math.round(a.x) - 2, Math.round(a.y) - 2);
        c.shadowColor = "rgba(0,0,0,.6)"; c.shadowBlur = 4; c.shadowOffsetY = 1;
        c.beginPath(); ARROW.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y))); c.closePath();
        c.fillStyle = a.color; c.fill(); c.shadowColor = "transparent"; c.lineWidth = 1.2; c.strokeStyle = "#0b0c0e"; c.stroke();
        const w = c.measureText(a.label).width + 14, x = 16, y = 18;
        c.fillStyle = a.color; c.beginPath(); c.roundRect(x, y, w, 18, 7); c.fill();
        c.fillStyle = "#0b0c0e"; c.fillText(a.label, x + 7, y + 9.5);
        c.restore();
      }
      c.globalAlpha = 1;
      if (busy) this.raf = requestAnimationFrame(this.tick);
    }
  }
  root.EdithSwarm = EdithSwarm;
})(window);
