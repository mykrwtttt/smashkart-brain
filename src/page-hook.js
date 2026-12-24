// Runs in the page's MAIN world. Captures the game canvas inside
// requestAnimationFrame, right after the game draws but before the browser
// composites (and clears) the WebGL buffer — that timing is what makes
// drawImage() of a WebGL canvas return real pixels instead of black.
//
// Sends: gray + colourfulness (chroma) frames for the brain, plus HUD
// signals for reward: health-bar redness (top centre), weapon icon
// presence (bottom right), and centre-popup whiteness ("You SMASHED").
(function () {
  'use strict';
  if (window.__smashBrainHook) return;
  window.__smashBrainHook = true;

  const W = 32, H = 18, INTERVAL_MS = 70;
  const off = document.createElement('canvas');
  off.width = W; off.height = H;
  const ctx = off.getContext('2d', { willReadFrequently: true });
  const hudCanvas = document.createElement('canvas');
  hudCanvas.width = 64; hudCanvas.height = 36;
  const hudCtx = hudCanvas.getContext('2d', { willReadFrequently: true });
  const huntCanvas = document.createElement('canvas');
  huntCanvas.width = 96; huntCanvas.height = 54;
  const huntCtx = huntCanvas.getContext('2d', { willReadFrequently: true });
  let prevHuntPx = null;
  let lastSent = 0;

  // Canvas picker by PIXEL CHANGE, not just size (da's first driving
  // export, 2026-12-24: 4241 samples, 2 unique frames — the largest
  // canvas was a static surface while the real game rendered elsewhere).
  // Every ~1.5s probe the top canvases at 32x18; the game canvas is the
  // one whose pixels actually move. A frozen current pick loses to any
  // changing canvas, however much smaller.
  let chosenCanvas = null, lastProbeAt = 0;
  const probeState = new WeakMap(); // canvas -> {gray, diff}
  const probeCanvas = document.createElement('canvas');
  probeCanvas.width = W; probeCanvas.height = H;
  const probeCtx = probeCanvas.getContext('2d', { willReadFrequently: true });

  function canvasCandidates() {
    return [...document.querySelectorAll('canvas')]
      .filter((c) => c.width * c.height > 10000)
      .sort((a, b) => b.width * b.height - a.width * a.height)
      .slice(0, 4);
  }
  function probeGray(canvas) {
    const sx = canvas.width * 0.08, sy = canvas.height * 0.10;
    probeCtx.drawImage(canvas, sx, sy, canvas.width * 0.84, canvas.height * 0.88, 0, 0, W, H);
    const px = probeCtx.getImageData(0, 0, W, H).data;
    const gray = new Float32Array(W * H);
    for (let i = 0; i < W * H; i++) {
      gray[i] = px[i * 4] * 0.299 + px[i * 4 + 1] * 0.587 + px[i * 4 + 2] * 0.114;
    }
    return gray;
  }
  function gameCanvas(now) {
    const cands = canvasCandidates();
    if (!cands.length) { chosenCanvas = null; return null; }
    if (!chosenCanvas || !cands.includes(chosenCanvas)) chosenCanvas = cands[0];
    if (now - lastProbeAt > 1500) {
      lastProbeAt = now;
      let best = chosenCanvas, bestScore = -1;
      for (const c of cands) {
        try {
          const gray = probeGray(c);
          const prev = probeState.get(c);
          let diff = 0;
          if (prev) {
            for (let i = 0; i < gray.length; i++) diff += Math.abs(gray[i] - prev.gray[i]);
            diff /= gray.length;
          }
          probeState.set(c, { gray, diff });
          // Changing pixels dominate; area only breaks ties.
          const score = (diff > 0.5 ? 1e12 : 0) + diff * 1e6 + c.width * c.height;
          if (score > bestScore) { bestScore = score; best = c; }
        } catch (e) { /* tainted/unreadable canvas: skip */ }
      }
      chosenCanvas = best;
    }
    return chosenCanvas;
  }

  function hudSignals(canvas) {
    hudCtx.drawImage(canvas, 0, 0, 64, 36);
    const px = hudCtx.getImageData(0, 0, 64, 36).data;
    const at = (x, y) => (y * 64 + x) * 4;
    // Health: red fraction in the top-centre strip.
    let red = 0, n = 0;
    for (let y = 0; y < 4; y++) for (let x = 27; x < 38; x++) {
      const i = at(x, y);
      if (px[i] > 150 && px[i] > px[i + 1] * 1.6 && px[i] > px[i + 2] * 1.6) red++;
      n++;
    }
    // Weapon icon: colour variance in the bottom-right corner.
    let mean = 0; n = 0;
    for (let y = 28; y < 35; y++) for (let x = 55; x < 63; x++) {
      const i = at(x, y);
      mean += (px[i] + px[i + 1] + px[i + 2]) / 3; n++;
    }
    mean /= n;
    let varSum = 0;
    for (let y = 28; y < 35; y++) for (let x = 55; x < 63; x++) {
      const i = at(x, y);
      const g = (px[i] + px[i + 1] + px[i + 2]) / 3;
      varSum += (g - mean) * (g - mean);
    }
    // Centre popup: near-white fraction where "You SMASHED" appears.
    let white = 0; n = 0;
    for (let y = 10; y < 16; y++) for (let x = 22; x < 42; x++) {
      const i = at(x, y);
      if (px[i] > 225 && px[i + 1] > 225 && px[i + 2] > 225) white++;
      n++;
    }
    return {
      healthRed: red / 44,
      weaponVar: Math.sqrt(varSum / 56),
      centerWhite: white / n,
    };
  }

  let prevSentGray = null, frozenRun = 0;
  function frame(now) {
    requestAnimationFrame(frame);
    if (now - lastSent < INTERVAL_MS) return;
    const canvas = gameCanvas(now);
    if (!canvas) return;
    lastSent = now;
    try {
      const sx = canvas.width * 0.08, sy = canvas.height * 0.10;
      const sw = canvas.width * 0.84, sh = canvas.height * 0.88;
      ctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, W, H);
      const px = ctx.getImageData(0, 0, W, H).data;
      const gray = new Array(W * H);
      const chroma = new Array(W * H);
      let sum = 0;
      for (let i = 0; i < W * H; i++) {
        const r = px[i * 4], g = px[i * 4 + 1], b = px[i * 4 + 2];
        const lum = (r * 0.299 + g * 0.587 + b * 0.114) | 0;
        gray[i] = lum; sum += lum;
        chroma[i] = Math.max(r, g, b) - Math.min(r, g, b);
      }
      const mean = sum / gray.length;
      let varSum = 0;
      for (const g of gray) varSum += (g - mean) * (g - mean);
      const std = Math.sqrt(varSum / gray.length);
      huntCtx.drawImage(canvas, sx, sy, sw, sh, 0, 0, 96, 54);
      const huntPx = huntCtx.getImageData(0, 0, 96, 54).data;
      const targets = window.SmashPerception
        ? window.SmashPerception.analyzeFrame(huntPx, 96, 54, prevHuntPx)
        : null;
      prevHuntPx = huntPx;
      // Frozen-frame signal for the panel/recorder: identical gray frame
      // after identical gray frame while playing = capture is stuck.
      let frameDiff = null;
      if (prevSentGray) {
        frameDiff = 0;
        for (let i = 0; i < gray.length; i++) frameDiff += Math.abs(gray[i] - prevSentGray[i]);
        frameDiff /= gray.length;
      }
      frozenRun = frameDiff !== null && frameDiff < 0.05 ? frozenRun + 1 : 0;
      prevSentGray = gray;
      window.postMessage(
        { source: 'smashbrain', type: 'frame', gray, chroma, std, hud: hudSignals(canvas), targets, t: now,
          frameDiff, frozen: frozenRun > 30, canvasCount: canvasCandidates().length },
        window.location.origin
      );
    } catch (e) {
      window.postMessage(
        { source: 'smashbrain', type: 'frame-error', error: String(e && e.message || e) },
        window.location.origin
      );
    }
  }
  requestAnimationFrame(frame);
})();
