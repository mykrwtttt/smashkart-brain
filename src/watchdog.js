// Anti-rotate watchdog — FINAL gate on every key set the bot applies in
// the real game, no matter who asked for it (ML brain, hunter, exploration,
// unstick). v0.8.3 live bug: the anti-spin cap in content.js only tracked
// the brain's steering and the hunter layer then overrode it (combat reasons
// bypassed straightUntil), so a persistent hunter steer — wall / wander /
// false-positive target — held A or D (often with drift) forever and the
// kart rotated in place, exactly like gen 71 in v0.2.
//
// Rules (key indices: 0=W 1=A 2=S 3=D 4=Space 5=Shift):
//  - same-direction steering held continuously > 700ms  -> recovery
//  - same-direction steering > 1500ms cumulative in any 2400ms window
//    (pulsed steering that still nets a spin)          -> recovery
//  - recovery: 450ms W-only (A/D/Shift/S released), then 200ms W +
//    opposite steer, then the original direction is banned for 800ms
//  - W is re-asserted whenever S is not deliberately wanted
//  - reset() on mode switch / blur so no state (or key) sticks
(function (root) {
  'use strict';
  const W = 0, A = 1, S = 2, D = 3, SHIFT = 5;
  const CAP_MS = 700;        // max continuous same-direction steer
  const DUTY_WINDOW_MS = 2400;
  const DUTY_MAX_MS = 1500;  // max cumulative same-dir steer in window
  const STRAIGHT_MS = 450;   // recovery phase 1: W only
  const OPPOSITE_MS = 200;   // recovery phase 2: W + opposite steer
  const BAN_MS = 800;        // original direction banned after recovery

  function createWatchdog() {
    let dir = null, dirSince = 0, lastAt = null;
    let history = []; // {t, dir, dt}
    let recoveryUntil = 0, oppositeUntil = 0, bannedDir = null, banUntil = 0;
    let fires = 0;

    function reset() {
      dir = null; dirSince = 0; lastAt = null; history = [];
      recoveryUntil = 0; oppositeUntil = 0; bannedDir = null; banUntil = 0;
    }

    // wanted: Set of key indices. now: ms timestamp.
    // Returns { wanted: Set, fired: bool, reason: string|null }
    function filter(wantedIn, now) {
      const wanted = new Set(wantedIn);
      const dt = lastAt === null ? 0 : Math.min(Math.max(now - lastAt, 0), 250);
      lastAt = now;
      let fired = false, reason = null;

      // Never steer both ways at once.
      if (wanted.has(A) && wanted.has(D)) { wanted.delete(A); wanted.delete(D); }

      // --- recovery phases override everything upstream ---
      if (now < recoveryUntil) {
        wanted.delete(A); wanted.delete(D); wanted.delete(SHIFT); wanted.delete(S);
        wanted.add(W);
        return { wanted, fired, reason };
      }
      if (now < oppositeUntil) {
        wanted.delete(A); wanted.delete(D); wanted.delete(SHIFT); wanted.delete(S);
        wanted.add(W);
        if (bannedDir !== null) wanted.add(bannedDir === A ? D : A);
        return { wanted, fired, reason };
      }

      // --- banned direction (cooldown after a recovery) ---
      if (bannedDir !== null && now < banUntil) wanted.delete(bannedDir);
      else if (bannedDir !== null) bannedDir = null;

      const steer = wanted.has(A) ? A : wanted.has(D) ? D : null;

      // Duty-cycle accounting (pulsed steering can still spin the kart).
      history.push({ t: now, dir: steer, dt });
      history = history.filter((h) => now - h.t <= DUTY_WINDOW_MS);

      if (steer === null) {
        dir = null;
      } else if (steer !== dir) {
        dir = steer; dirSince = now;
      }

      let trigger = null;
      if (steer !== null && now - dirSince > CAP_MS) trigger = 'held ' + (steer === A ? 'A' : 'D') + ' >' + CAP_MS + 'ms';
      else if (steer !== null) {
        let cum = 0;
        for (const h of history) if (h.dir === steer) cum += h.dt;
        if (cum > DUTY_MAX_MS) trigger = 'steering ' + (steer === A ? 'A' : 'D') + ' ' + Math.round(cum) + 'ms/' + DUTY_WINDOW_MS + 'ms';
      }

      if (trigger) {
        fired = true; reason = trigger; fires++;
        bannedDir = steer;
        recoveryUntil = now + STRAIGHT_MS;
        oppositeUntil = recoveryUntil + OPPOSITE_MS;
        banUntil = oppositeUntil + BAN_MS;
        dir = null; history = [];
        wanted.delete(A); wanted.delete(D); wanted.delete(SHIFT); wanted.delete(S);
        wanted.add(W);
        return { wanted, fired, reason };
      }

      // W re-asserted unless reverse is deliberate (unstick / wall reverse).
      if (!wanted.has(S)) wanted.add(W);
      // Drift only while actually steering.
      if (!wanted.has(A) && !wanted.has(D)) wanted.delete(SHIFT);
      return { wanted, fired, reason };
    }

    return { filter, reset, get fires() { return fires; } };
  }

  root.SmashWatchdog = { createWatchdog, CAP_MS, DUTY_WINDOW_MS, DUTY_MAX_MS };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { createWatchdog, CAP_MS, DUTY_WINDOW_MS, DUTY_MAX_MS };
  }
})(typeof window !== 'undefined' ? window : globalThis);
