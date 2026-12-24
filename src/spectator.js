// Spectator learning (da's idea, 2026-12-24): when da dies he is AFK
// watching another player's perspective. That screen is already in front
// of him, so the extension can learn routes/positioning/fire timing from
// it — with INFERRED labels, which are weaker than da's real keys.
//
// Honest limits: there is no key feed for the spectated player. Steering
// is guessed from how the scene shifts between frames (optical-flow-ish
// column correlation), fire from HUD changes (SMASH popup / weapon icon
// change). Samples are flagged spectator=1 (+ pseudoHighConf when the
// flow signal is clear) and the offline trainer weights them ~0.3x da's
// own samples. Detection is heuristic: live match frames + HUD present
// + da off the keys for a sustained stretch. It can misfire if da just
// stops driving mid-match — that still records the screen he is seeing,
// labelled weak, never as his own driving. Autopilot driving is never
// recorded as spectator data (caller gates on mode + learn toggles).
//
// Privacy/ethics: this only uses what da already sees on his own screen
// while spectating his own match. No other player's private data, no
// account info. Autopilot stays private-room only, as everywhere else.
//
// Pure + shared between extension and Node tests.
(function (root) {
  'use strict';

  const DEFAULT_IDLE_MS = 4000;     // off keys this long + live HUD = spectating
  const DEFAULT_DEAD_HINT_MS = 1200; // faster when death/respawn hint present
  const DEFAULT_END_MS = 1500;      // not-live this long = spectating over

  function createSpectator(opts) {
    const o = opts || {};
    const idleMs = o.idleMs == null ? DEFAULT_IDLE_MS : o.idleMs;
    const deadHintMs = o.deadHintMs == null ? DEFAULT_DEAD_HINT_MS : o.deadHintMs;
    const endMs = o.endMs == null ? DEFAULT_END_MS : o.endMs;
    let spectating = false;
    let candidateSince = null, deadSince = null;
    let sessions = 0, spectatedMs = 0, lastTickAt = null;

    // sig: {enabled, live, hudPresent, humanActive, deadHint}
    //   enabled     Always-learn or Learn-from-me ON, and NOT autopilot
    //   live        frames flowing (frame std above blank)
    //   hudPresent  health strip / weapon icon visible (in a match)
    //   humanActive da on the keys right now / very recently
    //   deadHint    HUD suggests death/respawn (health strip gone etc.)
    // Returns {spectating, started, ended} (started/ended on transition).
    function update(sig, nowMs) {
      const now = nowMs == null ? Date.now() : nowMs;
      let started = false, ended = false;
      if (spectating && lastTickAt !== null) spectatedMs += Math.max(0, now - lastTickAt);
      lastTickAt = now;
      const s = sig || {};
      const watching = !!s.enabled && !!s.live && !!s.hudPresent && !s.humanActive;
      if (!watching) {
        candidateSince = null;
        if (spectating) {
          // Keys pressed = da is back driving: end immediately.
          // Otherwise debounce brief HUD/frame flicker.
          if (s.humanActive || !s.enabled) {
            spectating = false; ended = true; deadSince = null;
          } else {
            if (deadSince === null) deadSince = now;
            if (now - deadSince >= endMs) {
              spectating = false; ended = true; deadSince = null;
            }
          }
        }
        return { spectating, started, ended };
      }
      deadSince = null;
      if (!spectating) {
        if (candidateSince === null) candidateSince = now;
        const need = s.deadHint ? deadHintMs : idleMs;
        if (now - candidateSince >= need) {
          spectating = true; started = true; sessions++; candidateSince = null;
        }
      }
      return { spectating, started, ended };
    }

    return {
      update,
      get spectating() { return spectating; },
      get sessions() { return sessions; },
      get spectatedMinutes() { return Math.round(spectatedMs / 6000) / 10; },
      reset() {
        spectating = false; candidateSince = null; deadSince = null;
        sessions = 0; spectatedMs = 0; lastTickAt = null;
      },
    };
  }

  // Column brightness profile over the middle rows (skip HUD top/bottom).
  function columnProfile(gray, w, h) {
    const cols = new Float64Array(w);
    const y0 = Math.floor(h * 0.2), y1 = Math.ceil(h * 0.8);
    for (let y = y0; y < y1; y++) {
      for (let x = 0; x < w; x++) cols[x] += gray[y * w + x] || 0;
    }
    for (let x = 0; x < w; x++) cols[x] /= Math.max(1, y1 - y0);
    return cols;
  }

  // Infer pseudo-keys for the spectated kart from two consecutive gray
  // frames (32x18 by default) + HUD signals.
  //
  // Steering sign: if scene features move RIGHT between frames, the
  // camera/kart turned LEFT (A). Features move LEFT -> turned RIGHT (D).
  // We find the horizontal shift s minimising |prev[x] - cur[x+s]| over
  // column profiles; s > 0 means features moved right.
  //
  // Returns {y:[W,A,S,D,Space,Shift], confidence:0..1, shift, motion,
  //          fire}. Confidence is high only when one shift clearly beats
  // the others and motion is real; flat/ambiguous frames stay low.
  function inferPseudoKeys(prevGray, gray, opts) {
    const o = opts || {};
    const w = o.width || 32, h = o.height || 18;
    const y = [0, 0, 0, 0, 0, 0];
    if (!prevGray || !gray || prevGray.length < w * h || gray.length < w * h) {
      return { y, confidence: 0, shift: 0, motion: 0, fire: false };
    }
    let motion = 0;
    for (let i = 0; i < w * h; i += 2) motion += Math.abs((gray[i] || 0) - (prevGray[i] || 0));
    motion /= (w * h) / 2;

    const prevCols = columnProfile(prevGray, w, h);
    const curCols = columnProfile(gray, w, h);
    let bestShift = 0, bestErr = Infinity, secondErr = Infinity, zeroErr = Infinity;
    for (let s = -4; s <= 4; s++) {
      let err = 0, n = 0;
      for (let x = 0; x < w; x++) {
        const cx = x + s;
        if (cx < 0 || cx >= w) continue;
        err += Math.abs(prevCols[x] - curCols[cx]);
        n++;
      }
      err /= Math.max(1, n);
      if (s === 0) zeroErr = err;
      if (err < bestErr) { secondErr = bestErr; bestErr = err; bestShift = s; }
      else if (err < secondErr) secondErr = err;
    }
    // How clearly the best shift wins, and whether it beats standing still.
    const clarity = secondErr > 0 ? Math.max(0, 1 - bestErr / secondErr) : 0;
    const improvement = zeroErr > 0 ? Math.max(0, 1 - bestErr / zeroErr) : 0;

    if (motion > 1.2) y[0] = 1; // scene moving = spectated kart driving (W)
    if (bestShift >= 1 && improvement > 0.08) y[1] = 1;       // features right -> A
    else if (bestShift <= -1 && improvement > 0.08) y[3] = 1; // features left  -> D
    if (Math.abs(bestShift) >= 3 && improvement > 0.15) y[5] = 1; // hard turn ~ drift

    // Fire: SMASH popup rising, or weapon icon changing sharply (shot /
    // pickup / weapon spent). Weak signal, marked via confidence below.
    const hud = o.hud || {}, prevHud = o.prevHud || {};
    const smashRose = hud.centerWhite > 0.16 && !(prevHud.centerWhite > 0.16);
    const weaponJump = Math.abs((hud.weaponVar || 0) - (prevHud.weaponVar || 0)) > 12;
    const fire = !!(smashRose || weaponJump);
    if (fire) y[4] = 1;

    let confidence = 0.25 + 0.45 * clarity + 0.3 * improvement;
    if (motion <= 1.2) confidence *= 0.5;      // parked/menu-ish frame
    if (bestShift === 0 && !fire) confidence = Math.min(confidence, 0.45);
    confidence = Math.max(0, Math.min(1, confidence));
    return { y, confidence, shift: bestShift, motion, fire };
  }

  const api = {
    createSpectator, inferPseudoKeys,
    DEFAULT_IDLE_MS, DEFAULT_DEAD_HINT_MS, DEFAULT_END_MS,
  };
  root.SmashSpectator = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
