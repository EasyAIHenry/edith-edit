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
  // The font library: faces that come with every Mac, so the preview and the export always show the same letters.
  // weight = the heaviest cut that face really has (a heavier number would only be faked by the browser).
  const FALLBACK = '"Helvetica Neue", "Arial", sans-serif';
  const FONTS = [
    { key: "helvetica", label: "Helvetica Neue", family: "Helvetica Neue", weight: 800 },
    { key: "avenir", label: "Avenir Next", family: "Avenir Next", weight: 800 },
    { key: "futura", label: "Futura", family: "Futura", weight: 700 },
    { key: "sf", label: "San Francisco", family: "system-ui", weight: 800 },
    { key: "din", label: "DIN Condensed", family: "DIN Condensed", weight: 700 },
    { key: "impact", label: "Impact", family: "Impact", weight: 400 },
    { key: "arial-black", label: "Arial Black", family: "Arial Black", weight: 900 },
    { key: "arial-rounded", label: "Arial Rounded", family: "Arial Rounded MT Bold", weight: 400 },
    { key: "gill", label: "Gill Sans", family: "Gill Sans", weight: 700 },
    { key: "verdana", label: "Verdana", family: "Verdana", weight: 700 },
    { key: "georgia", label: "Georgia (serif)", family: "Georgia", weight: 700 },
    { key: "didot", label: "Didot (serif)", family: "Didot", weight: 700 },
    { key: "rockwell", label: "Rockwell (slab)", family: "Rockwell", weight: 700 },
    { key: "typewriter", label: "American Typewriter", family: "American Typewriter", weight: 700 },
    { key: "menlo", label: "Menlo (code)", family: "Menlo", weight: 700 },
    { key: "marker", label: "Marker Felt (hand)", family: "Marker Felt", weight: 700 },
    { key: "chalkboard", label: "Chalkboard (hand)", family: "Chalkboard SE", weight: 700 },
    { key: "copperplate", label: "Copperplate", family: "Copperplate", weight: 700 },
  ];
  const fontStack = (family) => (family === "system-ui" ? `system-ui, ${FALLBACK}` : `"${family}", ${FALLBACK}`);
  /** The first family named in a font stack (what a person would call the font). */
  const fontName = (stack) => String(stack || "").split(",")[0].trim().replace(/^["']|["']$/g, "");
  /** The library font someone means by a name: its family, or the name the menu shows ("San Francisco"). */
  const fontOfName = (name) => { const n = String(name || "").trim().toLowerCase(); return (n && FONTS.find((f) => f.family.toLowerCase() === n || f.label.replace(/ \(.*$/, "").toLowerCase() === n)) || null; };
  /**
   * A caption look with its font changed: family = a font name, or "" for the style's own font again. A library font
   * brings the weight it really has; a weight that an earlier font choice put there goes with that font; a weight set
   * on its own is left alone. Returns the new custom look, or null when nothing custom is left.
   */
  function withFont(custom, family) {
    const next = Object.assign({}, custom || {}), was = next.font ? fontOfName(fontName(next.font)) : null;
    if (was && next.weight === was.weight) delete next.weight;
    delete next.font;
    const lib = fontOfName(family), name = String(family || "").trim();
    if (lib) { next.font = fontStack(lib.family); next.weight = lib.weight; }
    else if (name) next.font = fontStack(name);
    return Object.keys(next).length ? next : null;
  }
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
    // still too wide (one or two very long words): two words take a line each and the letters get smaller, so nothing is cut off at the edges
    if (widest() > maxW * 1.002) {
      if (lines.length === 1 && words.length === 2) lines = [[words[0]], [words[1]]];
      if (widest() > maxW) { size *= Math.max(0.45, maxW / widest()); setFont(); }
    }
    const popStep = Math.min(style.oneWord ? s.wordAge : s.age, style.pop.length - 1);
    const scale = style.pop[popStep] ?? 1;
    const lh = size * 1.16, cy = style.y * H, top = cy - (lines.length * lh) / 2 + lh / 2;
    const sk = shadowScale(ctx);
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
          ctx.shadowColor = "rgba(0,0,0,.5)"; ctx.shadowBlur = size * 0.12 * sk; ctx.shadowOffsetY = size * 0.05 * sk;
          ctx.strokeStyle = style.stroke; ctx.lineWidth = style.strokeW * unit; ctx.strokeText(t, x, y);
          ctx.shadowColor = "transparent"; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
        }
        ctx.fillStyle = on ? style.active : style.fill; ctx.fillText(t, x, y);
        x += tw + space(); n++;
      }
    });
    ctx.restore();
  }

  // A canvas shadow ignores the scale the canvas is drawn at, so the small preview got a bigger shadow than the export.
  // This is the scale in force; shadows are multiplied by it (1 in the export).
  const shadowScale = (ctx) => { try { const m = ctx.getTransform(); return Math.hypot(m.a, m.b) || 1; } catch (e) { return 1; } };
  // ---- text on screen (titles): a line or two the user puts over the picture, each for a stretch of the edit ----
  const HELV = '"Helvetica Neue", "Arial", sans-serif';
  const TITLES = {
    "big":    { label: "Big title", note: "Tall yellow capitals near the top", font: `"DIN Condensed", "Impact", ${HELV}`, weight: 700, size: 168, fill: "#ffe14a", stroke: "#0b0c0e", strokeW: 16, upper: true, y: 0.17, lead: 0.98 },
    "label":  { label: "Label", note: "White words on a dark strip, top of the frame", font: HELV, weight: 800, size: 74, fill: "#ffffff", box: "#0b0c0e", boxA: 0.82, upper: false, y: 0.12, lead: 1.2 },
    "action": { label: "Call to action", note: "Dark capitals on a lime box", font: HELV, weight: 900, size: 72, fill: "#0b0c0e", box: "#c6f432", boxA: 1, upper: true, y: 0.6, lead: 1.2 },
    "note":   { label: "Handwritten", note: "A marker-pen line", font: `"Marker Felt", "Chalkboard SE", ${HELV}`, weight: 700, size: 92, fill: "#ffffff", stroke: "#0b0c0e", strokeW: 12, upper: false, y: 0.2, lead: 1.1 },
  };
  const TITLE_POP = [0.86, 0.96, 1.03, 1.0];
  const titleStyle = (key) => TITLES[key] || TITLES.big;
  /** Which title shows at edit frame f, and how many frames into it. -1 = none. titles: [{ text, style, f0, f1 }]. */
  function titleAt(titles, f) { if (titles) for (let i = 0; i < titles.length; i++) if (f >= titles[i].f0 && f < titles[i].f1) return { i, age: f - titles[i].f0 }; return null; }
  const titleKey = (titles, f) => { const t = titleAt(titles, f); return t ? `|T${t.i}:${Math.min(t.age, TITLE_POP.length - 1)}` : ""; };
  /** Draws the title for edit frame f (if any) into ctx: up to three lines, centred, never wider than the frame. */
  function drawTitles(ctx, W, H, titles, f) {
    const at = titleAt(titles, f); if (!at) return;
    const t = titles[at.i], st = titleStyle(t.style), unit = H / 1920, words = String(t.text || "").split(/\s+/).filter(Boolean).map((w) => (st.upper ? w.toUpperCase() : w));
    if (!words.length) return;
    let size = st.size * unit; const maxW = W * 0.86;
    const setFont = () => { ctx.font = `${st.weight} ${size}px ${st.font}`; };
    const wrap = () => { const lines = []; let cur = ""; for (const w of words) { const next = cur ? `${cur} ${w}` : w; if (cur && ctx.measureText(next).width > maxW) { lines.push(cur); cur = w; } else cur = next; } if (cur) lines.push(cur); return lines; };
    setFont(); let lines = wrap();
    const widest = () => Math.max(...lines.map((l) => ctx.measureText(l).width));
    for (let k = 0; k < 8 && (lines.length > 3 || widest() > maxW); k++) { size *= 0.88; setFont(); lines = wrap(); }
    if (widest() > maxW) { size *= maxW / widest(); setFont(); }          // one very long word (a link, a language without spaces): it shrinks until it fits
    const lh = size * (st.lead || 1.15), cy = st.y * H, top = cy - ((lines.length - 1) * lh) / 2, scale = TITLE_POP[Math.min(at.age, TITLE_POP.length - 1)];
    const k = shadowScale(ctx);
    ctx.save();
    ctx.translate(W / 2, cy); ctx.scale(scale, scale); ctx.translate(-W / 2, -cy);
    ctx.textBaseline = "middle"; ctx.textAlign = "center"; ctx.lineJoin = "round"; ctx.miterLimit = 2;
    if (st.box) {
      const wide = Math.max(...lines.map((l) => ctx.measureText(l).width)), px = size * 0.36, py = size * 0.24, r = size * 0.2;
      ctx.globalAlpha = st.boxA == null ? 1 : st.boxA; ctx.fillStyle = st.box; ctx.beginPath();
      const bx = W / 2 - wide / 2 - px, by = top - lh / 2 - py + (lh - size) / 2, bw = wide + px * 2, bh = (lines.length - 1) * lh + size + py * 2;
      if (ctx.roundRect) ctx.roundRect(bx, by, bw, bh, r); else ctx.rect(bx, by, bw, bh);
      ctx.fill(); ctx.globalAlpha = 1;
    }
    lines.forEach((l, i) => {
      const y = top + i * lh;
      if (st.stroke) {
        ctx.shadowColor = "rgba(0,0,0,.5)"; ctx.shadowBlur = size * 0.1 * k; ctx.shadowOffsetY = size * 0.04 * k;
        ctx.strokeStyle = st.stroke; ctx.lineWidth = st.strokeW * unit; ctx.strokeText(l, W / 2, y);
        ctx.shadowColor = "transparent"; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
      }
      ctx.fillStyle = st.fill; ctx.fillText(l, W / 2, y);
    });
    ctx.restore();
  }

  /** Export helper (runs in the hidden renderer page): the list of keys per frame, then PNGs for the keys asked for. */
  // ---- sparkles: a burst of little stars around the caption when a chosen word is said ----
  const SPARK_STEP = 2;                                  // the stars move every other frame (half as many drawings for the export)
  /** The sparkle on screen at edit frame f: { i, step } or null. sparks: [{ f0, f1 }] in order. */
  function sparkAt(sparks, f) { if (sparks) for (let i = sparks.length - 1; i >= 0; i--) if (f >= sparks[i].f0 && f < sparks[i].f1) return { i, step: Math.floor((f - sparks[i].f0) / SPARK_STEP) }; return null; }
  const sparkKey = (sparks, f) => { const s = sparkAt(sparks, f); return s ? `|P${s.i}:${s.step}` : ""; };
  /** Draws the stars for frame f, inside the caption strip (so the export's strip is enough to hold them). */
  function drawSparkles(ctx, W, H, sparks, f, style) {
    const at = sparkAt(sparks, f); if (!at) return;
    const sp = sparks[at.i], steps = Math.max(1, Math.ceil((sp.f1 - sp.f0) / SPARK_STEP)), p = Math.min(1, (at.step + 0.5) / steps), unit = H / 1920, b = band(style, H);
    let seed = (at.i * 2654435761 + 97) >>> 0; const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    const star = (x, y, r, rot) => { ctx.beginPath(); for (let k = 0; k < 8; k++) { const rr = k % 2 ? r * 0.26 : r, a = rot + (k * Math.PI) / 4; ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr); } ctx.closePath(); ctx.fill(); };
    ctx.save(); const k = shadowScale(ctx);
    for (let n = 0; n < 9; n++) {
      // each star has its own place, size and moment: it grows fast, twinkles, and fades, drifting outwards a little
      const side = n % 2 ? 1 : -1, x0 = W / 2 + side * (0.12 + rnd() * 0.3) * W, y0 = b.y + b.h * (0.2 + rnd() * 0.6), size = (26 + rnd() * 46) * unit, delay = rnd() * 0.35, rot = rnd() * 0.6;
      const q = (p - delay) / (1 - delay); if (q <= 0 || q >= 1) continue;
      const grow = Math.sin(Math.PI * Math.pow(q, 0.55)), x = x0 + side * q * 26 * unit, y = y0 - q * 34 * unit;
      ctx.globalAlpha = Math.min(1, grow * 1.25);
      ctx.shadowColor = "rgba(255, 225, 74, .9)"; ctx.shadowBlur = size * 0.55 * k;
      ctx.fillStyle = n % 3 === 0 ? "#fff6c9" : "#ffffff"; star(x, y, size * grow, rot + q * 0.5);
    }
    ctx.restore();
  }

  // With titles the drawings cover the whole frame (a title can sit anywhere); with captions only, just the caption strip.
  const layerBand = (style, H, titles) => (titles && titles.length ? { y: 0, h: H } : band(style, H));
  function plan(caps, totalFrames, style, titles, sparks) {
    const keys = new Array(totalFrames), seen = new Map(), any = titles && titles.length, stars = sparks && sparks.length;
    for (let f = 0; f < totalFrames; f++) {
      let k = any ? keyAt(caps, f, style) + titleKey(titles, f) : keyAt(caps, f, style);
      if (stars) { const sk = sparkKey(sparks, f); if (sk) k = (k === "blank" ? "" : k) + sk; }
      keys[f] = k; if (!seen.has(k)) seen.set(k, f);
    }
    return { keys, unique: [...seen.entries()].map(([key, frame]) => ({ key, frame })) };
  }
  function renderStates(caps, states, W, H, style, titles, sparks) {
    const b = layerBand(style, H, titles), cv = document.createElement("canvas"); cv.width = W; cv.height = b.h;
    const ctx = cv.getContext("2d"), out = {};
    for (const s of states) {
      ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, W, b.h);
      if (s.key !== "blank") { ctx.translate(0, -b.y); if (titles && titles.length) drawTitles(ctx, W, H, titles, s.frame); if (sparks && sparks.length) drawSparkles(ctx, W, H, sparks, s.frame, style); draw(ctx, W, H, caps, s.frame, style); }
      out[s.key] = cv.toDataURL("image/png");
    }
    return out;
  }

  root.EdithCaptions = { STYLES, FONTS, fontStack, fontName, fontOfName, withFont, styleOf, band, layerBand, stateAt, keyAt, draw, plan, renderStates, TITLES, titleAt, drawTitles, sparkAt, drawSparkles };
})(typeof window !== "undefined" ? window : globalThis);
