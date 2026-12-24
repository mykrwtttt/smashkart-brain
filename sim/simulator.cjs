// Offline Smash-Karts-like arena: same perception + hunter code as the
// extension, rendered egocentrically, so training/measuring here means
// something for the shipped bot. Not the real game — a training ground.
'use strict';
const { analyzeFrame } = require('../src/perception.js');
const { hunterAction } = require('../src/hunter.js');
const { createTracker } = require('../src/tracker.js');
const { createNavigator, PARAM_KEYS: NAV_KEYS } = require('../src/navigator.js');

function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
const ARENA = { w: 110, h: 76 };
// Physics calibrated 2026-12-24 toward real Smash Karts feel (da: sim was
// not slippery, drift didn't match). Old model had NO velocity vector —
// speed was a scalar glued to heading, so zero slide. Now: momentum vector,
// lateral grip (low = slippery), steering lag, speed-dependent turn,
// drift = looser grip + sharper turn + release boost. Constants informed by
// da's driving data (steer taps ~0.3-0.4s, drift rare), gameplay videos, and
// general arcade-kart drift model (cf. MIT-licensed andreasknopke/GoKartGame
// README drift description; no code copied). Latest Smash-Karts-style clone
// found (go2devink-web/smashy-karts, 2026-12-09) has no licence — not used.
const PHYSICS = {
  topSpeed: 14, reverseSpeed: -6, driftTopSpeed: 13,
  accel: 16, brakeAccel: 22, drag: 0.35,        // engine force / rolling drag
  grip: 5.2, driftGrip: 1.7,                     // lateral velocity decay /s (low = slippery)
  turnRate: 2.35, driftTurnRate: 3.35,           // rad/s at full steer
  steerLag: 7.5, driftSteerLag: 5.5,             // steer smoothing /s
  driftBoostTime: 0.55, driftBoost: 3.2,         // release boost after held drift
  projectileSpeed: 36, wallSlideKeep: 0.72,      // tangential speed kept on wall scrape
};
const ENEMY_COLORS = [[30, 90, 235], [30, 200, 90], [240, 140, 20], [235, 80, 180], [20, 200, 210]];

class Sim {
  constructor(seed) {
    this.rand = rng(seed);
    this.t = 0;
    this.obstacles = [];
    for (let i = 0; i < 6; i++) {
      this.obstacles.push({
        x: 12 + this.rand() * 80, y: 10 + this.rand() * 52,
        w: 6 + this.rand() * 14, h: 4 + this.rand() * 10,
      });
    }
    this.palette = Math.floor(this.rand() * 3);
    this.player = this.spawnKart(true);
    this.enemies = ENEMY_COLORS.map((color, i) => ({ ...this.spawnKart(false), color, id: i, fireCd: 2 + this.rand() * 3, target: null }));
    this.loot = Array.from({ length: 8 }, () => this.spawnLoot());
    this.projectiles = [];
    this.metrics = { kills: 0, deaths: 0, loot: 0, wallHits: 0, shots: 0, hits: 0, enemyKills: [0,0,0,0,0], survival: 0 };
    this.events = [];
  }
  freeSpot(x0, y0, w, h) {
    for (let i = 0; i < 40; i++) {
      const x = x0 + this.rand() * w, y = y0 + this.rand() * h;
      if (!this.collides(x, y)) return { x, y };
    }
    return { x: ARENA.w / 2, y: ARENA.h / 2 };
  }
  spawnKart(isPlayer) {
    const spot = this.obstacles ? this.freeSpot(10, 8, 90, 60) : { x: 55, y: 38 };
    return {
      x: spot.x, y: spot.y,
      angle: this.rand() * Math.PI * 2, speed: 0, vx: 0, vy: 0, steerSmooth: 0, driftTime: 0, health: 3,
      weapon: 0, respawn: 0, isPlayer, wallCd: 0,
    };
  }
  spawnLoot() {
    const spot = this.freeSpot(6, 6, 98, 64);
    return { x: spot.x, y: spot.y, respawn: 0 };
  }
  collides(x, y) {
    if (x < 2 || y < 2 || x > ARENA.w - 2 || y > ARENA.h - 2) return true;
    return this.obstacles.some((o) => x > o.x - 1.2 && x < o.x + o.w + 1.2 && y > o.y - 1.2 && y < o.y + o.h + 1.2);
  }
  moveKart(k, steer, reverse, drift, dt) {
    if (k.respawn > 0) { k.respawn -= dt; return; }
    const P = PHYSICS;
    if (k.vx === undefined) { k.vx = 0; k.vy = 0; k.steerSmooth = 0; k.driftTime = 0; }
    // Steering lag: wheel doesn't snap, it winds on/off (da taps ~0.3s).
    const lag = drift ? P.driftSteerLag : P.steerLag;
    k.steerSmooth += (steer - k.steerSmooth) * Math.min(1, dt * lag);
    if (Math.abs(k.steerSmooth) < 0.02 && steer === 0) k.steerSmooth = 0;
    // Forward/lateral velocity split — the slipperiness lives here.
    let fx = Math.cos(k.angle), fy = Math.sin(k.angle);
    let fwd = k.vx * fx + k.vy * fy;
    // Turn rate scales with speed (near-still kart barely rotates).
    const speedFac = Math.min(1, Math.abs(fwd) / 6) * 0.85 + 0.15;
    const turn = (drift ? P.driftTurnRate : P.turnRate) * speedFac * dt;
    k.angle -= k.steerSmooth * turn * (reverse ? -1 : 1); // +steer = right (D)
    fx = Math.cos(k.angle); fy = Math.sin(k.angle);
    fwd = k.vx * fx + k.vy * fy;
    let latX = k.vx - fx * fwd, latY = k.vy - fy * fwd;
    // Grip kills sideways slide; drift grip is much looser = slidey.
    const gripKeep = Math.exp(-(drift ? P.driftGrip : P.grip) * dt);
    latX *= gripKeep; latY *= gripKeep;
    // Engine / brake / drag along heading.
    const top = reverse ? P.reverseSpeed : drift ? P.driftTopSpeed : P.topSpeed;
    if (reverse) fwd = Math.max(top, fwd - P.brakeAccel * dt);
    else if (fwd < top) fwd = Math.min(top, fwd + P.accel * dt * (1 - Math.max(0, fwd) / (top * 1.6)));
    fwd -= fwd * P.drag * dt * (reverse ? 0.4 : 1);
    // Drift release boost.
    if (drift && steer !== 0 && Math.abs(fwd) > 5) k.driftTime += dt;
    else {
      if (k.driftTime >= P.driftBoostTime && !reverse) fwd += P.driftBoost;
      k.driftTime = 0;
    }
    k.vx = fx * fwd + latX; k.vy = fy * fwd + latY;
    k.speed = fwd; // compat: stuck detection / live view read forward speed
    const nx = k.x + k.vx * dt;
    const ny = k.y + k.vy * dt;
    if (this.collides(nx, ny)) {
      if (k.isPlayer && k.wallCd <= 0 && Math.hypot(k.vx, k.vy) > 5) {
        this.metrics.wallHits++;
        k.wallCd = 0.8;
        this.events.push('wall');
      }
      // Scrape along wall: keep tangential slide, kill into-wall part.
      if (!this.collides(nx, k.y)) { k.x = nx; k.vy *= -0.12; k.vx *= P.wallSlideKeep; }
      else if (!this.collides(k.x, ny)) { k.y = ny; k.vx *= -0.12; k.vy *= P.wallSlideKeep; }
      else { k.vx *= 0.25; k.vy *= 0.25; }
      k.speed = k.vx * fx + k.vy * fy;
    } else { k.x = nx; k.y = ny; }
    k.wallCd -= dt;
  }
  fire(k) {
    if (k.weapon <= 0 || k.respawn > 0) return;
    k.weapon--;
    this.projectiles.push({
      x: k.x + Math.cos(k.angle) * 2, y: k.y + Math.sin(k.angle) * 2,
      vx: Math.cos(k.angle) * PHYSICS.projectileSpeed + (k.vx || 0) * 0.35,
      vy: Math.sin(k.angle) * PHYSICS.projectileSpeed + (k.vy || 0) * 0.35,
      life: 1.5, fromPlayer: k.isPlayer, shooterId: k.isPlayer ? -1 : k.id,
    });
    if (k.isPlayer) this.metrics.shots++;
  }
  enemyAction(e, dt) {
    if (e.respawn > 0) return { steer: 0 };
    if (!e.target || this.t > e.retarget) {
      e.retarget = this.t + 2 + this.rand() * 2;
      if (e.weapon > 0 && e.health > 1) {
        const prey = [this.player, ...this.enemies.filter((o) => o !== e && o.respawn <= 0)]
          .sort((a, b) => Math.hypot(a.x - e.x, a.y - e.y) - Math.hypot(b.x - e.x, b.y - e.y))[0];
        e.target = { x: prey.x, y: prey.y, hunt: true, kart: prey };
      }
      else {
        const box = this.loot.filter((l) => l.respawn <= 0)
          .sort((a, b) => Math.hypot(a.x - e.x, a.y - e.y) - Math.hypot(b.x - e.x, b.y - e.y))[0];
        e.target = box ? { x: box.x, y: box.y } : { x: ARENA.w / 2, y: ARENA.h / 2 };
      }
    }
    if (e.target.hunt && e.target.kart) { e.target.x = e.target.kart.x; e.target.y = e.target.kart.y; }
    const want = Math.atan2(e.target.y - e.y, e.target.x - e.x);
    let diff = want - e.angle;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    e.fireCd -= dt;
    const prey = e.target.kart || this.player;
    const distP = Math.hypot(prey.x - e.x, prey.y - e.y);
    const wantP = Math.atan2(prey.y - e.y, prey.x - e.x);
    let diffP = wantP - e.angle;
    while (diffP > Math.PI) diffP -= Math.PI * 2;
    while (diffP < -Math.PI) diffP += Math.PI * 2;
    if (e.weapon > 0 && distP < 27 && Math.abs(diffP) < 0.16 && e.fireCd <= 0 && prey.respawn <= 0) {
      this.fire(e);
      e.fireCd = 1.6 + this.rand() * 1.8;
    }
    return { steer: Math.abs(diff) < 0.12 ? 0 : -Math.sign(diff) };
  }
  step(action, dt) {
    this.t += dt;
    if (this.player.respawn <= 0) this.metrics.survival += dt;
    this.events = [];
    const p = this.player;
    if (p.respawn > 0) { p.respawn -= dt; if (p.respawn <= 0) Object.assign(p, this.spawnKart(true)); }
    else {
      this.moveKart(p, action.steer || 0, !!action.reverse, !!action.drift, dt);
      if (action.fire) this.fire(p);
    }
    for (const e of this.enemies) {
      if (e.respawn > 0) { e.respawn -= dt; if (e.respawn <= 0) Object.assign(e, { ...this.spawnKart(false), color: e.color, id: e.id, fireCd: 3 }); continue; }
      const a = this.enemyAction(e, dt);
      this.moveKart(e, a.steer, false, false, dt);
    }
    for (const box of this.loot) {
      if (box.respawn > 0) { box.respawn -= dt; if (box.respawn <= 0) Object.assign(box, this.spawnLoot()); continue; }
      for (const k of [p, ...this.enemies]) {
        if (k.respawn <= 0 && k.weapon === 0 && Math.hypot(k.x - box.x, k.y - box.y) < 2.4) {
          k.weapon = 1 + Math.floor(this.rand() * 3);
          box.respawn = 6;
          if (k.isPlayer) { this.metrics.loot++; this.events.push('loot'); }
          break;
        }
      }
    }
    for (const pr of this.projectiles) {
      pr.x += pr.vx * dt; pr.y += pr.vy * dt; pr.life -= dt;
      const targets = pr.fromPlayer ? this.enemies : [p, ...this.enemies];
      for (const k of targets) {
        if (k.respawn <= 0 && Math.hypot(k.x - pr.x, k.y - pr.y) < 2.0) {
          pr.life = 0;
          k.health--;
          if (pr.fromPlayer) { this.metrics.hits++; this.events.push('hit'); }
          if (k.isPlayer) this.events.push('hurt');
          if (k.health <= 0) {
            k.respawn = 3;
            if (pr.shooterId >= 0) this.metrics.enemyKills[pr.shooterId]++;
            if (k.isPlayer) { this.metrics.deaths++; this.events.push('death'); }
            else if (pr.fromPlayer) { this.metrics.kills++; this.events.push('smash'); }
          }
          break;
        }
      }
      if (this.collides(pr.x, pr.y)) pr.life = 0;
    }
    this.projectiles = this.projectiles.filter((pr) => pr.life > 0);
    return this.events;
  }
  render() {
    const W = 96, H = 54, scale = 1.12;
    const px = new Uint8ClampedArray(W * H * 4);
    const p = this.player;
    // v0.8 speed: flat floor colours + hoisted obstacle bounds + no
    // per-pixel destructuring. Pixel-identical output (hash-verified).
    const FLOORS = [96,102,108, 82,88,96, 110,96,82, 96,84,70, 84,104,88, 72,92,76];
    const fb = this.palette * 6;
    const sinA = Math.sin(p.angle), cosA = Math.cos(p.angle);
    const obs = this.obstacles;
    const nObs = obs.length;
    for (let sy = 0; sy < H; sy++) {
      const fy = (43 - sy) / scale;
      const rowBaseX = p.x + fy * cosA, rowBaseY = p.y + fy * sinA;
      let i = sy * W * 4;
      for (let sx = 0; sx < W; sx++, i += 4) {
        const fx = (sx - 48) / scale;
        const wx = rowBaseX + fx * sinA;
        const wy = rowBaseY - fx * cosA;
        let r, g, b, inObs = false;
        for (let o = 0; o < nObs; o++) {
          const ob = obs[o];
          if (wx > ob.x && wx < ob.x + ob.w && wy > ob.y && wy < ob.y + ob.h) { inObs = true; break; }
        }
        if (inObs) { r = 128; g = 92; b = 172; }
        else if (wx < 0 || wy < 0 || wx > ARENA.w || wy > ARENA.h) { r = 122; g = 84; b = 168; }
        else {
          const c = fb + ((((Math.floor(wx / 6) + Math.floor(wy / 6)) & 1) + 2) % 2) * 3;
          r = FLOORS[c]; g = FLOORS[c + 1]; b = FLOORS[c + 2];
        }
        px[i] = r; px[i + 1] = g; px[i + 2] = b; px[i + 3] = 255;
      }
    }
    // entities as screen-space discs (fast projection, same picture)
    const disc = (wx, wy, radius, color) => {
      const dx = wx - p.x, dy = wy - p.y;
      const fy = dx * Math.cos(p.angle) + dy * Math.sin(p.angle);
      const fx = dx * Math.sin(p.angle) - dy * Math.cos(p.angle);
      const cx = 48 + fx * scale, cy = 43 - fy * scale, r = radius * scale;
      if (cx < -r || cx > W + r || cy < -r || cy > H + r) return;
      for (let sy = Math.max(0, Math.floor(cy - r)); sy < Math.min(H, cy + r); sy++) {
        for (let sx = Math.max(0, Math.floor(cx - r)); sx < Math.min(W, cx + r); sx++) {
          const ddx = sx - cx, ddy = sy - cy;
          if (ddx * ddx + ddy * ddy <= r * r) {
            const i = (sy * W + sx) * 4;
            px[i] = color[0]; px[i + 1] = color[1]; px[i + 2] = color[2];
          }
        }
      }
    };
    for (const box of this.loot) {
      if (box.respawn > 0) continue;
      disc(box.x, box.y, 1.7, [222, 42, 36]);
      disc(box.x, box.y, 0.8, [248, 208, 42]);
    }
    for (const e of this.enemies) {
      if (e.respawn > 0) continue;
      disc(e.x, e.y, 1.9, e.color);
      disc(e.x, e.y, 0.9, [245, 225, 190]);
    }
    for (const pr of this.projectiles) disc(pr.x, pr.y, 0.7, [255, 240, 170]);
    // own kart, bottom centre
    for (let sy = 40; sy < 48; sy++) for (let sx = 43; sx < 54; sx++) {
      const i = (sy * W + sx) * 4;
      px[i] = 205; px[i + 1] = 60; px[i + 2] = 70;
    }
    return px;
  }
}

function buildInput(px, prevGray) {
  const FRAME = 32 * 18;
  const gray = new Float32Array(FRAME), chroma = new Float32Array(FRAME);
  for (let by = 0; by < 18; by++) for (let bx = 0; bx < 32; bx++) {
    let g = 0, c = 0;
    for (let dy = 0; dy < 3; dy++) for (let dx = 0; dx < 3; dx++) {
      const i = ((by * 3 + dy) * 96 + bx * 3 + dx) * 4;
      g += px[i] * 0.299 + px[i + 1] * 0.587 + px[i + 2] * 0.114;
      c += Math.max(px[i], px[i + 1], px[i + 2]) - Math.min(px[i], px[i + 1], px[i + 2]);
    }
    gray[by * 32 + bx] = g / 9;
    chroma[by * 32 + bx] = c / 9;
  }
  const x = new Float32Array(FRAME * 3);
  let mean = 0;
  for (let i = 0; i < FRAME; i++) mean += gray[i];
  mean /= FRAME;
  for (let i = 0; i < FRAME; i++) {
    x[i] = (gray[i] - mean) / 128;
    x[FRAME + i] = (chroma[i] - 40) / 128;
    x[FRAME * 2 + i] = prevGray ? (gray[i] - prevGray[i]) / 128 : 0;
  }
  return { x, gray };
}

// Policy wrapper with the same guardrails as the extension decide().
function makePolicy(kind, brain, opts = {}, seed = 1) {
  const rand = rng(seed * 7919 + 13);
  let prevPx = null, prevGray = null, frame = 0;
  const tracker = createTracker();
  // Pro driving navigator: enabled when opts.nav or any nav* param is
  // passed; absent = v0.8.4 raw steering baseline for A/B measurement.
  const navParams = {};
  for (const k of NAV_KEYS) if (opts[k] !== undefined) navParams[k] = opts[k];
  const nav = (opts.nav || Object.keys(navParams).length) ? createNavigator(navParams) : null;
  let steerDir = 0, steerSince = 0, straightUntil = 0, fleeUntil = 0, lastFire = -9;
  let unstickUntil = 0, unstickSteer = 1, stuckTime = 0, spinEvents = 0, decisions = {};
  // Fire discipline metrics (v0.8.5): armed + enemy centred in front.
  let frontTicks = 0, frontFires = 0, missedOpp = 0, steerReversals = 0, prevSteer = 0;
  let frontSince = null, firstShotDelay = null;
  return {
    act(sim, events) {
      frame++;
      const px = sim.render();
      const { x, gray } = buildInput(px, prevGray);
      const targets = tracker.update(analyzeFrame(px, 96, 54, prevPx), 0.1);
      prevPx = px; prevGray = gray;
      if (events.includes('hurt')) fleeUntil = sim.t + 2.5;
      const hasWeapon = sim.player.weapon > 0;

      let steer = 0, fire = false, drift = false, reverse = false, hunterReason = null;
      if (kind === 'random') {
        steer = [ -1, 0, 0, 1 ][Math.floor(rand() * 4)];
        fire = rand() < 0.05;
      } else {
        if (brain) {
          const p = brain.predict(x);
          if (p[1] > 0.52 || p[3] > 0.52) steer = p[1] > p[3] ? -1 : 1;
          // Round 11 ablation: opts.brainFireOff / brainFireThreshold test
          // whether unsuppressed brain fire fights the hunter's fire gate.
          fire = !opts.brainFireOff && p[4] > (opts.brainFireThreshold ?? 0.45);
          drift = p[5] > 0.60 && steer !== 0;
        }
        if (kind === 'hunter' || kind === 'hybrid') {
          const act = hunterAction(targets, { hasWeapon, weaponCharges: sim.player.weapon, fleeing: sim.t < fleeUntil, health: sim.player.health, frameCount: frame, ...opts, nav });
          hunterReason = act.reason; if (act.decision) decisions[act.decision.choice] = (decisions[act.decision.choice]||0)+1;
          if (act.steer !== null) { steer = act.steer; drift = act.drift && steer !== 0; }
          if (act.reverse) reverse = true;
          if (act.fire && sim.t - lastFire > 0.65) { fire = true; lastFire = sim.t; }
        }
      }
      // anti-spin + unstick, same as extension
      if (sim.t < straightUntil) steer = 0;
      else if (steer !== 0) {
        if (steer !== steerDir) { steerDir = steer; steerSince = sim.t; }
        else if (sim.t - steerSince > (['wall','wallsoft','flee','hunt','fire','avoid'].includes(hunterReason) ? 1.4 : 0.75)) { straightUntil = sim.t + 0.45; steerDir = 0; steer = 0; spinEvents++; }
      } else steerDir = 0;
      if (sim.player.speed < 2.5 && sim.player.respawn <= 0) stuckTime += 0.1; else stuckTime = 0;
      if (stuckTime > 1.2 && sim.t >= unstickUntil) {
        unstickUntil = sim.t + 0.4;
        unstickSteer = rand() < 0.5 ? -1 : 1;
        stuckTime = 0;
      }
      if (sim.t < unstickUntil) { reverse = true; steer = unstickSteer; fire = false; }
      const en = targets.enemy;
      const enemyFront = hasWeapon && en && !en.coasted
        && Math.abs(en.x - 0.5) < 0.085 && en.y > 0.16 && en.y < 0.82;
      if (enemyFront) {
        frontTicks++;
        if (frontSince === null) frontSince = sim.t;
        if (fire) { frontFires++; if (firstShotDelay === null) firstShotDelay = sim.t - frontSince; }
        else if (sim.t - lastFire > 0.65) missedOpp++;
      } else frontSince = null;
      if (steer !== 0 && prevSteer !== 0 && steer !== prevSteer) steerReversals++;
      if (steer !== 0) prevSteer = steer;
      const y = [reverse ? 0 : 1, steer < 0 ? 1 : 0, reverse ? 1 : 0, steer > 0 ? 1 : 0, fire ? 1 : 0, drift ? 1 : 0];
      return { action: { steer, fire, drift, reverse }, reason: hunterReason, x, y, targets, spinEvents, decisions,
               fireMetrics: { frontTicks, frontFires, missedOpp, steerReversals, firstShotDelay } };
    },
  };
}

function runMatch(seed, kind, brain, seconds = 90, onStep = null, opts = {}) {
  const sim = new Sim(seed);
  const policy = makePolicy(kind, brain, opts, seed);
  let events = [], lastSpin = 0, lastDecisions = {}, lastFireMetrics = {};
  const steps = Math.floor(seconds / 0.1);
  for (let i = 0; i < steps; i++) {
    const { action, reason, x, y, targets, spinEvents, decisions, fireMetrics } = policy.act(sim, events);
    lastSpin = spinEvents; lastDecisions = decisions; lastFireMetrics = fireMetrics;
    events = sim.step(action, 0.1);
    if (onStep) onStep({ sim, x, y, events, targets, action, reason });
  }
  const m = sim.metrics;
  m.spinEvents = lastSpin; m.decisions = lastDecisions;
  Object.assign(m, lastFireMetrics);
  m.frontFireRate = m.frontTicks ? +(m.frontFires / Math.max(1, m.frontFires + m.missedOpp)).toFixed(3) : 0;
  m.survival = +m.survival.toFixed(1);
  m.enemyBestKills = Math.max(...m.enemyKills);
  m.rank = 1 + m.enemyKills.filter((k) => k > m.kills).length;
  m.win = m.kills > m.enemyBestKills ? 1 : 0;
  m.top2 = m.rank <= 2 ? 1 : 0;
  return m;
}

module.exports = { Sim, runMatch, buildInput, rng, PHYSICS };
