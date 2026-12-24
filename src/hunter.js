// Hunter behaviour: smart predator loop — survive/recover, loot, hunt,
// finish, repeat. Shared verbatim between extension and simulator.
//
// v0.8 decision layer (da: "bot ko samajhdar bana, na ki just jo action
// follow kare"): every tick it scores competing intentions by utility —
// hunt/finish, loot, flee/recover, avoid, reposition — from own HP/weapon,
// enemy distance/motion/alignment, loot distance, recent damage (fleeing)
// and wall/open space, then executes the winner. The utility weights
// (wHunt, wLoot, wFlee, wAvoid, wDanger, finishBias) and combat params are
// evolved in the simulator (sim/evolve.cjs), so the judgement is learned,
// not hand-fixed. Enemy HP is not visible from pixels, so "finishable" is
// proxied by close + aligned + tracked-long (we have been shooting it).
(function (root) {
  'use strict';
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  function steerToward(tx, frameCount, deadband) {
    const err = tx - 0.5;
    const a = Math.abs(err);
    if (a < (deadband ?? 0.028)) return 0;
    if (a < 0.07) return frameCount % 2 === 0 ? Math.sign(err) : 0;
    if (a < 0.15) return frameCount % 3 === 2 ? 0 : Math.sign(err);
    return Math.sign(err);
  }

  function hunterAction(targets, ctx) {
    const none = { steer: null, fire: false, drift: false, reason: null };
    if (!targets) return none;
    const frameCount = ctx.frameCount || 0;
    if (ctx.steerDeadband === undefined) ctx = { ...ctx, steerDeadband: 0.0216 }; // v0.8.3 evolved
    const enemy = targets.enemy;
    const vx = enemy && enemy.vx ? enemy.vx : 0;
    const health = ctx.health ?? 3;
    const charges = ctx.weaponCharges ?? (ctx.hasWeapon ? 2 : 0);


    // Pro driving (v0.8.5): route through the navigator when present —
    // decision layer picks WHAT, navigator picks HOW (shortest clean
    // route, gap choice, smooth proportional steering). Falls back to
    // raw steerToward when no navigator is supplied (v0.8.4 baseline,
    // used for A/B measurement in the simulator).
    const drive = (tx, reason, urgency = 0.5, allowDrift = true) => {
      if (ctx.nav && (!ctx.navModes || ctx.navModes.includes(reason))) {
        return ctx.nav.steer(tx, targets, { frameCount, urgency, allowDrift });
      }
      return { steer: steerToward(tx, frameCount, ctx.steerDeadband), drift: false, brake: false, nav: null };
    };

    const fleeAction = () => {
      // Strafe-dodge while fleeing: weave so incoming shots miss.
      const away = enemy && enemy.x > 0.5 ? 0.15 : 0.85;
      let tx = targets.openLeft > targets.openRight
        ? Math.min(away, 0.2) : Math.max(away, 0.8);
      if (ctx.strafeFlee ?? false) tx = clamp(tx + (frameCount % 8 < 4 ? 0.18 : -0.18), 0.05, 0.95);
      const d = drive(tx, 'flee', 1, true);
      return { steer: d.steer, fire: false, drift: true, nav: d.nav, reason: 'flee' };
    };

    if (targets.wallAhead > (ctx.wallThreshold ?? 0.8153)) {
      const tx = targets.openLeft > targets.openRight ? 0.1 : 0.9;
      const d = drive(tx, 'wall', 1, true);
      return { steer: d.steer, fire: false, drift: true, nav: d.nav,
               reverse: targets.wallAhead > (ctx.wallReverse ?? 1) || d.brake, reason: 'wall' };
    }
    // Soft wall: start easing toward open space before it is an emergency
    // (evolved wallSoft; v0.8.3 default 0.7885). Still
    // allows a firing solution on an aligned enemy while turning away.
    if (targets.wallAhead > (ctx.wallSoft ?? 0.7885)) {
      const tx = targets.openLeft > targets.openRight ? 0.22 : 0.78;
      let fire = false;
      if (enemy && ctx.hasWeapon && !enemy.coasted) {
        const flight = (ctx.leadK ?? 0.05) * clamp(0.82 - enemy.y, 0.04, 0.65);
        const impactX = enemy.x + vx * flight;
        const window_ = (ctx.fireWindow ?? 0.0344) +
          (ctx.fireWindowClose ?? 0.0233) * clamp((enemy.y - 0.25) / 0.5, 0, 1);
        fire = enemy.y > (ctx.fireYMin ?? 0.2377) && enemy.y < (ctx.fireYMax ?? 0.6943)
          && Math.abs(impactX - 0.5) < window_
          && Math.abs(vx) < (ctx.maxFireVx ?? 2.1393);
      }
      const d = drive(tx, 'wallsoft', 0.8, false);
      return { steer: d.steer, fire, nav: d.nav,
               drift: false, reason: 'wallsoft' };
    }


    // Opportunistic fire (v0.8.5, da live: enemy in face, no attack):
    // if an enemy is centred in front at any reasonable range, FIRE —
    // regardless of weapon-state belief (HUD detection can miss a pickup;
    // Space with no weapon is harmless). Cooldown discipline lives in the
    // caller (content 650ms / sim 0.65s), so this cannot spam-waste.
    let fireBlock = null;
    if (enemy && !enemy.coasted) {
      const flight0 = (ctx.leadK ?? 0.05) * clamp(0.82 - enemy.y, 0.04, 0.65);
      const impact0 = enemy.x + vx * flight0;
      const centred = Math.abs(impact0 - 0.5) < (ctx.oppWindow ?? 0.085);
      const inFrontRange = enemy.y > 0.16 && enemy.y < 0.82;
      if (centred && inFrontRange) {
        if (ctx.fireFix) {
          const aim0 = clamp(enemy.x + vx * (ctx.steerLead ?? 0.022), 0, 1);
          const d = drive(aim0, 'hunt', 0.85, true);
          return { steer: d.steer, fire: true, drift: d.drift, nav: d.nav,
                   reason: 'fire', decision: { choice: 'hunt', utilities: {} } };
        }
        fireBlock = ctx.hasWeapon ? 'gates' : 'weapon-belief';
      } else if (Math.abs(enemy.x - 0.5) < 0.14 && inFrontRange) {
        fireBlock = centred ? 'range' : 'off-centre';
      }
    } else if (enemy && enemy.coasted && Math.abs(enemy.x - 0.5) < 0.14) {
      fireBlock = 'tracker-coast';
    }

    // ---- situational features ----
    const enemyClose = enemy ? clamp((enemy.y - 0.22) / 0.55, 0, 1) : 0;
    const lootClose = targets.loot ? clamp((targets.loot.y - 0.22) / 0.55, 0, 1) : 0;
    const aimX = enemy ? clamp(enemy.x + vx * (ctx.steerLead ?? 0.022), 0, 1) : 0.5;
    const alignedness = enemy ? clamp(1 - Math.abs(aimX - 0.5) / 0.3, 0, 1) : 0;
    const nEnemies = (targets.enemyCandidates || []).length;
    const danger = enemyClose * (health <= 1 ? 1 : health === 2 ? 0.55 : 0.25)
      * (1 + 0.25 * Math.max(0, nEnemies - 1));
    const finishable = enemyClose * alignedness
      * clamp((enemy && enemy.lockedFor ? enemy.lockedFor : 0) / 2, 0.3, 1);

    // ---- utility of each intention (weights evolved in sim) ----
    const U = {};
    U.hunt = (enemy && ctx.hasWeapon)
      ? (ctx.wHunt ?? 4.502) + 1.6 * enemyClose + (ctx.finishBias ?? 0.2287) * finishable
        - (ctx.huntFarPenalty ?? 0.5649) * clamp((0.35 - enemy.y) / 0.35, 0, 1)
        - (ctx.wDanger ?? 0.1712) * danger + (charges >= 2 ? 0.3 : 0)
      : -Infinity;
    const lootCamped = enemy && targets.loot && enemy.y > 0.42
      && Math.abs(enemy.x - targets.loot.x) < 0.16;
    U.loot = targets.loot
      ? (ctx.wLoot ?? 1.6057) + (ctx.hasWeapon ? 0 : 1.3) + 1.0 * lootClose
        - (lootCamped ? 0.9 : 0) - (health <= 1 ? 0.4 : 0)
      : -Infinity;
    U.flee = (enemy || ctx.fleeing)
      ? (ctx.wFlee ?? -0.2016) + (ctx.fleeing ? 2.2 : 0)
        + (health <= (ctx.fleeHp ?? 0) ? 2.4 : health === 2 ? 0.7 : 0)
        + 1.3 * danger
        - (ctx.finishBias ?? 0.2287) * finishable * 0.7 // don't abandon a finish
      : -Infinity;
    U.avoid = (enemy && !ctx.hasWeapon)
      ? (ctx.wAvoid ?? 0.7832) + 1.5 * enemyClose : -Infinity;
    U.reposition = 0.35 + (targets.openLeft !== undefined ? 0.1 : 0);

    let best = 'reposition', bestU = -Infinity;
    for (const k in U) if (U[k] > bestU) { bestU = U[k]; best = k; }
    const decision = { choice: best, utilities: U };

    if (best === 'flee') return { ...fleeAction(), decision };

    if (best === 'hunt' && enemy) {
      const flight = (ctx.leadK ?? 0.05) * clamp(0.82 - enemy.y, 0.04, 0.65);
      const impactX = enemy.x + vx * flight;
      const window_ = ((ctx.fireWindow ?? 0.0344) +
        (ctx.fireWindowClose ?? 0.0233) * clamp((enemy.y - 0.25) / 0.5, 0, 1))
        * (ctx.fireWindowMul ?? (ctx.fireFix ? 1.9 : 1));
      let yMin = (ctx.lastChargeClose && charges === 1)
        ? Math.max(ctx.fireYMin ?? 0.2377, 0.45) : (ctx.fireYMin ?? 0.2377);
      if (ctx.fireFix && charges !== 1) yMin = Math.min(yMin, 0.18);
      const yMax = ctx.fireFix ? Math.max(ctx.fireYMax ?? 0.6943, 0.78) : (ctx.fireYMax ?? 0.6943);
      const inRange = enemy.y > yMin && enemy.y < yMax;
      const aligned = Math.abs(impactX - 0.5) < window_;
      const d = drive(aimX, 'hunt', 0.75, true);
      const steer = d.steer;
      const settled = !(ctx.fireSettled ?? true) || steer === 0
        || (ctx.fireFix && Math.abs(impactX - 0.5) < window_ * 0.7);
      const fire = inRange && aligned && settled && !enemy.coasted && Math.abs(vx) < (ctx.maxFireVx ?? 2.1393);
      const closing = enemy.y <= (ctx.fireYMin ?? 0.2377);
      return {
        steer, fire, decision, nav: d.nav, fireBlock: fire ? null : (fireBlock || (!inRange ? 'range' : !aligned ? 'off-centre' : 'settling')),
        drift: d.drift || (closing && Math.abs(aimX - 0.5) < 0.18) ||
          ((ctx.driftHunt ?? true) && Math.abs(aimX - 0.5) > 0.12),
        reverse: !!((ctx.brakeClose ?? false) && enemy.y > 0.74 && !fire),
        reason: fire ? 'fire' : 'hunt',
      };
    }

    if (best === 'loot' && targets.loot) {
      let tx = targets.loot.x;
      if (lootCamped) tx = clamp(tx + (tx < enemy.x ? -0.22 : 0.22), 0.05, 0.95);
      const d = drive(tx, 'loot', 0.65, true);
      return { steer: d.steer, fire: false, drift: d.drift, nav: d.nav, reason: 'loot', decision, fireBlock };
    }

    if (best === 'avoid' && enemy) {
      if (enemy.y > (ctx.avoidDist ?? 0.6308) && Math.abs(enemy.x - 0.5) < 0.38) {
        const tx = enemy.x > 0.5 ? 0.12 : 0.88;
        const d = drive(tx, 'avoid', 0.9, true);
        return { steer: d.steer, fire: false, drift: true, nav: d.nav, reason: 'avoid', decision, fireBlock };
      }
      const tx = targets.openLeft > targets.openRight ? 0.25 : 0.75;
      const d = drive(tx, 'avoid', 0.7, true);
      return { steer: d.steer, fire: false, drift: d.drift, nav: d.nav, reason: 'avoid', decision, fireBlock };
    }

    // Reposition: head for open space / next likely loot, no idle driving.
    if (targets.openLeft !== undefined) {
      const tx = targets.openLeft > targets.openRight ? 0.32 : 0.68;
      const d = drive(tx, 'wander', 0.4, false);
      if (d.steer !== 0) return { steer: d.steer, fire: false, drift: d.drift, nav: d.nav, reason: 'wander', decision, fireBlock };
    }
    return { ...none, decision };
  }

  root.SmashHunter = { hunterAction, steerToward };
  if (typeof module !== 'undefined' && module.exports) module.exports = { hunterAction, steerToward };
})(typeof window !== 'undefined' ? window : globalThis);
