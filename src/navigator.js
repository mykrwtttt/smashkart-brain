// Navigator: professional driving layer (da, 2026-12-24: "stair/steer
// karne ke liye usko khud chalna sikhana, professionally shortest best
// way dhunde move karne ke liye"). The hunter decision layer chooses
// WHAT to do (hunt/loot/flee/avoid); the navigator decides HOW to drive
// there: it scores candidate routes (steering amounts) by target bearing
// vs wall sectors (left/centre/right, near + far lookahead), picks the
// gap when the centre is blocked, commits to that gap instead of
// flip-flopping, and outputs smooth proportional steering (sigma-delta
// duty cycle) instead of bang-bang jitter. Drift only on sharp turns,
// brake only when a wall is close AND the turn is sharp. Shared verbatim
// between extension and simulator; parameters evolved in sim/navtrain.cjs
// on target-reaching episodes (path efficiency / time / wall hits).
(function (root) {
  'use strict';
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  // Evolved defaults baked from sim/navtrain.cjs (16 pop x 12 gens x 32 eps = 6144 episodes, fresh400 eff 0.712 vs baseline 0.680); the
  // simulator passes explicit nav* params to A/B against v0.8.4 steering.
  const DEFAULT_PARAMS = {
    navGain: 1.8306,      // weight on tracking the target bearing
    navWall: 1.1521,      // weight on avoiding wall sectors
    navNear: 0.7738,     // near-row (immediate) wall weight
    navFar: 0.4501,      // far-row (lookahead) wall weight
    navGap: 1.0947,       // bonus for the open gap when centre is blocked
    navHyst: 0.3433,      // commit-to-gap hysteresis bonus
    navJitter: 0.3223,   // penalty on changing steering (smoothness)
    navResp: 0.4186,     // steering filter response per tick (0..1)
    navDead: 0.0773,    // deadband: below this, drive straight
    navDriftErr: 0.4182, // drift only when desired turn sharper than this
    navDriftWall: 1.0000,// ...and wallAhead below this (don't drift into wall)
    navBrakeWall: 1.0100,// brake (reverse tap) only if wall this close...
    navBrakeErr: 0.4512, // ...and turn this sharp
  };
  const PARAM_KEYS = Object.keys(DEFAULT_PARAMS);

  function createNavigator(params) {
    const P = { ...DEFAULT_PARAMS };
    if (params) for (const k of PARAM_KEYS) if (params[k] !== undefined) P[k] = params[k];
    let filtered = 0;      // smoothed desired steering in [-1, 1]
    let acc = 0;           // sigma-delta accumulator for proportional steer
    let gapSide = 0;       // committed gap side while centre blocked
    let gapUntil = 0;      // frame count until commitment expires

    // Wall cost of heading s (-1 left .. +1 right), interpolating sectors.
    function sectorAt(s, L, C, R) {
      return s < 0 ? C + (L - C) * Math.min(1, -s * 1.4)
                   : C + (R - C) * Math.min(1, s * 1.4);
    }

    // tx: target screen-x (0 left, 0.5 centre, 1 right). targets:
    // perception result. opts: {frameCount, urgency 0..1, allowDrift}
    function steer(tx, targets, opts = {}) {
      const frame = opts.frameCount || 0;
      const urgency = opts.urgency ?? 0.5;
      const sec = (targets && targets.wallSectors) || {
        farL: 1 - (targets?.openLeft ?? 0.5), farC: targets?.wallAhead ?? 0,
        farR: 1 - (targets?.openRight ?? 0.5),
        nearL: 1 - (targets?.openLeft ?? 0.5), nearC: targets?.wallAhead ?? 0,
        nearR: 1 - (targets?.openRight ?? 0.5),
      };
      const wallAhead = targets?.wallAhead ?? sec.nearC;
      // Ideal steering from bearing: screen error -> turn amount. A target
      // at the screen edge needs a near-full turn; near centre, a nudge.
      const ideal = clamp((tx - 0.5) * 2.4, -1, 1);
      const centreBlocked = Math.max(sec.farC, sec.nearC * 0.85);
      const openL = 1 - Math.max(sec.farL, sec.nearL * 0.8);
      const openR = 1 - Math.max(sec.farR, sec.nearR * 0.8);
      if (centreBlocked > 0.38) {
        if (frame > gapUntil || gapSide === 0) {
          // Choose the gap: more open side, tie-broken toward the target.
          const scoreL = openL + (ideal < 0 ? 0.18 : 0);
          const scoreR = openR + (ideal > 0 ? 0.18 : 0);
          gapSide = scoreL >= scoreR ? -1 : 1;
        }
        gapUntil = frame + 14; // commit ~1.4s at 10fps, refresh while blocked
      } else if (centreBlocked < 0.18) gapSide = 0;

      let best = 0, bestScore = -Infinity;
      for (const s of [-1, -0.75, -0.5, -0.25, -0.12, 0, 0.12, 0.25, 0.5, 0.75, 1]) {
        const wall = P.navNear * sectorAt(s, sec.nearL, sec.nearC, sec.nearR)
                   + P.navFar * sectorAt(s, sec.farL, sec.farC, sec.farR);
        let score = -P.navGain * (0.7 + urgency * 0.6) * Math.abs(s - ideal)
                    - P.navWall * wall
                    - P.navJitter * Math.abs(s - filtered);
        if (centreBlocked > 0.38 && s !== 0) {
          // Route through the gap, not into the blocked centre.
          score += P.navGap * centreBlocked * Math.abs(s) * (s < 0 ? openL : openR);
          if (Math.sign(s) === gapSide) score += P.navHyst;
          else score -= P.navHyst * 0.6;
        }
        if (score > bestScore) { bestScore = score; best = s; }
      }
      // Smooth: filter toward the chosen route, faster when urgent.
      const resp = clamp(P.navResp * (0.7 + urgency * 0.7), 0.05, 1);
      filtered += (best - filtered) * resp;
      if (Math.abs(filtered) < P.navDead) { filtered *= 0.5; acc *= 0.5; }
      // Proportional steering: sigma-delta converts continuous desired
      // steer into -1/0/+1 key presses with the right duty cycle, so a
      // gentle correction is a tap and a hairpin is a hold — no jitter.
      acc += filtered;
      let out = 0;
      if (acc > 0.5) { out = 1; acc -= 1; }
      else if (acc < -0.5) { out = -1; acc += 1; }
      acc = clamp(acc, -0.9, 0.9);
      const drift = (opts.allowDrift ?? true) && out !== 0
        && Math.abs(filtered) > P.navDriftErr && wallAhead < P.navDriftWall;
      const brake = wallAhead > P.navBrakeWall && Math.abs(ideal) > P.navBrakeErr;
      return {
        steer: out, drift, brake,
        nav: { desired: +filtered.toFixed(3), ideal: +ideal.toFixed(3),
               gap: gapSide, centreBlocked: +centreBlocked.toFixed(3) },
      };
    }
    function reset() { filtered = 0; acc = 0; gapSide = 0; gapUntil = 0; }
    return { steer, reset, params: P };
  }

  root.SmashNavigator = { createNavigator, DEFAULT_PARAMS, PARAM_KEYS };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { createNavigator, DEFAULT_PARAMS, PARAM_KEYS };
  }
})(typeof window !== 'undefined' ? window : globalThis);
