// Sticky target tracker (v0.7): perception alone flip-flops between
// whichever enemy scored highest this frame, so the bot spread its 3-hit
// damage across three karts and killed none. The tracker locks onto one
// enemy, estimates its screen-space velocity, and coasts through brief
// detection dropouts. Hunter then leads the target: fire when the
// *predicted* position at projectile-arrival crosses centre.
// Shared verbatim between extension and simulator.
(function (root) {
  'use strict';

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  function createTracker(opts) {
    const o = Object.assign({ gate: 0.30, coastTime: 0.45, velAlpha: 0.45 }, opts || {});
    let track = null; // {x,y,vx,vy,score,size,age,lockedFor}
    let time = 0;

    function reset() { track = null; }

    // targets: perception output. dt: seconds since last frame.
    // Returns a copy of targets with enemy replaced by the tracked enemy
    // ({x,y,vx,vy,score,size,coasted,lockedFor}) or null.
    function update(targets, dt) {
      if (!targets) return targets;
      dt = clamp(dt || 0.1, 0.016, 0.5);
      time += dt;
      const cands = targets.enemyCandidates && targets.enemyCandidates.length
        ? targets.enemyCandidates
        : (targets.enemy ? [targets.enemy] : []);

      let chosen = null;
      if (track && track.age < 1.0) {
        const px = track.x + track.vx * dt, py = track.y + track.vy * dt;
        let bestDist = Infinity;
        for (const c of cands) {
          const d = Math.hypot(c.x - px, (c.y - py) * 1.4);
          if (d < bestDist) { bestDist = d; chosen = c; }
        }
        if (bestDist > o.gate) chosen = null; // locked kart gone; don't teleport
      }
      if (!chosen && (!track || track.age >= 0.25)) {
        // No lock (or lock stale): take the strongest / closest candidate.
        // Prefer near (large y) targets — they are the killable ones.
        chosen = cands.slice().sort((a, b) =>
          (b.score + b.y * 0.35) - (a.score + a.y * 0.35))[0] || null;
        if (chosen && track && track.age < 1.0 &&
            Math.hypot(chosen.x - track.x, chosen.y - track.y) > o.gate) {
          track = null; // switching targets: velocity from the old one is lies
        }
      }

      if (chosen) {
        if (track && track.age < 0.35) {
          const gap = dt + track.age;
          const rawVx = clamp((chosen.x - track.x) / gap, -1.4, 1.4);
          const rawVy = clamp((chosen.y - track.y) / gap, -1.0, 1.0);
          track.vx += (rawVx - track.vx) * o.velAlpha;
          track.vy += (rawVy - track.vy) * o.velAlpha;
          track.lockedFor += gap;
        } else {
          track = { vx: 0, vy: 0, lockedFor: 0 };
        }
        track.x = chosen.x; track.y = chosen.y;
        track.score = chosen.score; track.size = chosen.size || 0;
        track.age = 0;
      } else if (track) {
        track.age += dt;
        if (track.age > o.coastTime) track = null;
        else {
          track.x = clamp(track.x + track.vx * dt, 0, 1);
          track.y = clamp(track.y + track.vy * dt, 0, 1);
          track.vx *= 0.85; track.vy *= 0.85;
        }
      }

      const enemy = track ? {
        x: track.x, y: track.y, vx: track.vx, vy: track.vy,
        score: track.score, size: track.size,
        coasted: track.age > 0, lockedFor: track.lockedFor,
      } : null;
      return Object.assign({}, targets, { enemy });
    }

    return { update, reset };
  }

  root.SmashTracker = { createTracker };
  if (typeof module !== 'undefined' && module.exports) module.exports = { createTracker };
})(typeof window !== 'undefined' ? window : globalThis);
