// Caption looks. ONE drawing routine, used twice: live in the preview, and frame by frame for the export.
// So what you see while editing is exactly what gets burned into the video.
// Plain script (no imports) so the export renderer can load it straight from disk.
(function (root) {
  const STYLES = {
    "lime-pop": { label: "Lime pop", note: "White words, the spoken word turns lime", font: '"Helvetica Neue", "Inter", "Arial", sans-serif', weight: 800, size: 80, fill: "#ffffff", active: "#c6f432", stroke: "#0b0c0e", strokeW: 12, upper: false, y: 0.735, pop: [0.84, 0.95, 1.04, 1.0] },
    "clean":    { label: "Clean white", note: "White words, no colour change", font: '"Helvetica Neue", "Inter", "Arial", sans-serif', weight: 700, size: 72, fill: "#ffffff", active: "#ffffff", stroke: "#0b0c0e", strokeW: 10, upper: false, y: 0.735, pop: [0.92, 1.0] },
    "one-word": { label: "One word", note: "One big word at a time", font: '"Helvetica Neue", "Inter", "Arial", sans-serif', weight: 900, size: 118, fill: "#ffffff", active: "#ffe14a", stroke: "#0b0c0e", strokeW: 16, upper: true, y: 0.72, pop: [0.8, 0.96, 1.06, 1.0], oneWord: true },
    "boxed":    { label: "Boxed", note: "The spoken word sits on a lime box", font: '"Helvetica Neue", "Inter", "Arial", sans-serif', weight: 800, size: 76, fill: "#ffffff", active: "#0b0c0e", stroke: "#0b0c0e", strokeW: 10, upper: false, y: 0.735, pop: [0.9, 1.0], box: "#c6f432" },
  };
  const BAND = 0.26;                                   // the strip of the frame captions may use, as a share of its height

  const styleOf = (key, custom) => Object.assign({}, STYLES[key] || STYLES["lime-pop"], custom || {});
  const band = (style, H) => { const h = Math.round(H * BAND); return { y: Math.max(0, Math.min(H - h, Math.round(style.y * H - h / 2))), h }; };

  /** Which caption, which word and how many frames into it, at edit frame f. null = nothing on screen. */
  function stateAt(caps, f) {
    let lo = 0, hi = caps.length - 1, ci = -1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (caps[m].f0 <= f) { ci = m; lo = m + 1; } else hi = m - 1; }
    if (ci < 0 || f >= caps[ci].f1) return null;
    const c = caps[ci]; let wi = 0;
    for (let k = 0; k < c.words.length; k++) if (c.words[k].f <= f) wi = k;
    return { ci, wi, age: f - c.f0, wordAge: f - c.words[wi].f };
  }
  /** Frames with the same key look identical, so the export only draws each key once. */
  function keyAt(caps, f, style) {
    const s = stateAt(caps, f); if (!s) return "blank";
    const pop = Math.min(style.oneWord ? s.wordAge : s.age, style.pop.length - 1);
    return `${s.ci}:${s.wi}:${pop}`;
  }

  /** Draws the caption for edit frame f into ctx, whose origin is the top-left of a W x H video frame. */
  function draw(ctx, W, H, caps, f, style) {
    const s = stateAt(caps, f); if (!s) return;
    const c = caps[s.ci], unit = H / 1920;
    let words = style.oneWord ? [c.words[s.wi]] : c.words;
    const activeIdx = style.oneWord ? 0 : s.wi;
    const txt = (w) => (style.upper ? w.w.toUpperCase() : w.w);
    let size = style.size * unit;
    const setFont = () => { ctx.font = `${style.weight} ${size}px ${style.font}`; };
    setFont();
    const maxW = W * 0.86, space = () => size * 0.27;
    const lineW = (ws) => ws.reduce((n, w) => n + ctx.measureText(txt(w)).width, 0) + space() * (ws.length - 1);
    let lines = [words];
    if (lineW(words) > maxW && words.length > 2) {                 // too wide: two lines, split near the middle
      let best = 1, bestDiff = Infinity;
      for (let k = 1; k < words.length; k++) { const d = Math.abs(lineW(words.slice(0, k)) - lineW(words.slice(k))); if (d < bestDiff) { bestDiff = d; best = k; } }
      lines = [words.slice(0, best), words.slice(best)];
    }
    const widest = () => Math.max(...lines.map(lineW));
    if (widest() > maxW) { size *= Math.max(0.55, maxW / widest()); setFont(); }
    const popStep = Math.min(style.oneWord ? s.wordAge : s.age, style.pop.length - 1);
    const scale = style.pop[popStep] ?? 1;
    const lh = size * 1.16, cy = style.y * H, top = cy - (lines.length * lh) / 2 + lh / 2;
    ctx.save();
    ctx.translate(W / 2, cy); ctx.scale(scale, scale); ctx.translate(-W / 2, -cy);
    ctx.textBaseline = "middle"; ctx.textAlign = "left"; ctx.lineJoin = "round"; ctx.miterLimit = 2;
    let n = 0;
    lines.forEach((ws, li) => {
      let x = (W - lineW(ws)) / 2; const y = top + li * lh;
      for (const w of ws) {
        const t = txt(w), tw = ctx.measureText(t).width, on = n === activeIdx;
        if (on && style.box) {
          const px = size * 0.16, py = size * 0.1, r = size * 0.16;
          ctx.fillStyle = style.box; ctx.beginPath();
          if (ctx.roundRect) ctx.roundRect(x - px, y - size * 0.56 - py, tw + px * 2, size * 1.12 + py * 2, r); else ctx.rect(x - px, y - size * 0.56 - py, tw + px * 2, size * 1.12 + py * 2);
          ctx.fill();
        }
        if (!(on && style.box)) {
          ctx.shadowColor = "rgba(0,0,0,.5)"; ctx.shadowBlur = size * 0.12; ctx.shadowOffsetY = size * 0.05;
          ctx.strokeStyle = style.stroke; ctx.lineWidth = style.strokeW * unit; ctx.strokeText(t, x, y);
          ctx.shadowColor = "transparent"; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
        }
        ctx.fillStyle = on ? style.active : style.fill; ctx.fillText(t, x, y);
        x += tw + space(); n++;
      }
    });
    ctx.restore();
  }

  /** Export helper (runs in the hidden renderer page): the list of keys per frame, then PNGs for the keys asked for. */
  function plan(caps, totalFrames, style) {
    const keys = new Array(totalFrames), seen = new Map();
    for (let f = 0; f < totalFrames; f++) { const k = keyAt(caps, f, style); keys[f] = k; if (!seen.has(k)) seen.set(k, f); }
    return { keys, unique: [...seen.entries()].map(([key, frame]) => ({ key, frame })) };
  }
  function renderStates(caps, states, W, H, style) {
    const b = band(style, H), cv = document.createElement("canvas"); cv.width = W; cv.height = b.h;
    const ctx = cv.getContext("2d"), out = {};
    for (const s of states) {
      ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, W, b.h);
      if (s.key !== "blank") { ctx.translate(0, -b.y); draw(ctx, W, H, caps, s.frame, style); }
      out[s.key] = cv.toDataURL("image/png");
    }
    return out;
  }

  root.EdithCaptions = { STYLES, styleOf, band, stateAt, keyAt, draw, plan, renderStates };
})(typeof window !== "undefined" ? window : globalThis);
