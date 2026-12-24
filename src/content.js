// SmashKart Brain v0.3 — headless engine, UI in the Chrome side panel.
//
// v0.2 failure (gen 71, spinning in place): the reward was "screen moving",
// and spinning makes the screen move — so it learned to spin. Failure
// training also taught "reverse + turn" 6x per wall, compounding it.
// v0.3 fixes the incentives, not just the symptoms:
//  - anti-spin guardrails: steering is capped, S is banned outside unstick,
//    W is basically always on, spinning earns a penalty not a reward
//  - failure lessons teach "forward + other way", gently (2 passes)
//  - real game signals: SMASH popup = big reward, health drop = penalty,
//    weapon pickup = small reward (HUD heuristics, logged so da can verify)
//  - colour + motion vision channels (brain auto-expands, keeps its past)
//  - pro path is imitation: da teaches, deep-trains, then corrects live
(function () {
  'use strict';
  if (window.__smashBrainEngine) return;
  window.__smashBrainEngine = true;

  const KEYS = [
    { name: 'W', code: 'KeyW', key: 'w', keyCode: 87, threshold: 0.40 },
    { name: 'A', code: 'KeyA', key: 'a', keyCode: 65, threshold: 0.52 },
    { name: 'S', code: 'KeyS', key: 's', keyCode: 83, threshold: 0.55 },
    { name: 'D', code: 'KeyD', key: 'd', keyCode: 68, threshold: 0.52 },
    { name: 'Space', code: 'Space', key: ' ', keyCode: 32, threshold: 0.45 },
    { name: 'Shift', code: 'ShiftLeft', key: 'Shift', keyCode: 16, threshold: 0.60 },
  ];
  const FRAME = 32 * 18, CHANNELS = 3, INPUT = FRAME * CHANNELS, HIDDEN = 80;
  const REPLAY_CAP = 5000, FAILURE_CAP = 800;

  let brain = new window.SmashBrainNN.Brain(INPUT, HIDDEN, KEYS.length);
  giveInstincts(brain);
  let mode = 'idle';
  let replay = [], failureBuffer = [];
  let lastFrame = null, prevFrame = null, lastChroma = null, lastFrameAt = 0, frameStd = 0, blankFrames = 0;
  let humanKeys = new Set(), lastHumanKeyAt = 0, overrideUntil = 0;
  let botKeys = new Set(), lastBotRepeat = 0, lastProbs = null;
  let stats = { samples: 0, corrections: 0, loss: null, acc: null, failures: 0, generations: 0, bestFitness: 0, fitnessHistory: [], smashes: 0 };
  let stuckSince = 0, unstickUntil = 0, unstickKeys = [];
  let saveTimer = null, autoLoop = false;
  let trajectory = [], episodeStartedAt = 0, lastSurvivalRewardAt = 0, fitness = 0, lastMean = null;
  let exploreMove = null, exploreUntil = 0;
  let steerDir = null, steerSince = 0, straightUntil = 0, lastSpinLogAt = 0;
  let hudPrev = null, lastSmashAt = 0, lastHealthPenaltyAt = 0, lastWeaponRewardAt = 0;
  let statusText = 'hunter on: loot → weapon → hunt';
  let hunter = true, hasWeapon = false, fleeUntil = 0, lastFireAt = 0, lastFireLogAt = 0;
  let shotsSincePickup = 0;
  const tracker = window.SmashTracker ? window.SmashTracker.createTracker() : null;
  let lastTrackAt = 0;
  let lastTargetLogAt = 0, frameCount = 0, lastTargets = null;
  let eventLog = [], lastBroadcastAt = 0;
  let adaptUntil = 0; // fast-adaptation window after adopting the default brain
  // v0.8.4 anti-rotate watchdog: final gate on ALL bot keys (see watchdog.js).
  // The old anti-spin cap only tracked brain steering; hunter steering
  // bypassed it and could hold A/D+drift forever -> rotating in place live.
  const watchdog = window.SmashWatchdog ? window.SmashWatchdog.createWatchdog() : null;
  // Pro driving navigator (v0.8.5): hunter decides what, navigator drives.
  const navigator_ = window.SmashNavigator ? window.SmashNavigator.createNavigator() : null;
  // Learn-from-me driving-data recorder (da shares the export file with
  // Brew, who trains on it offline). Features + keys + HUD flags only.
  const drivingRecorder = window.SmashDrivingData
    ? window.SmashDrivingData.createRecorder({ inputSize: INPUT, outputSize: KEYS.length })
    : null;
  let lastHud = null, drivingCapLogged = false;
  // Always-learn (v0.8.7): toggle once, every match da drives from now on
  // is recorded (menus pause). Previous games have no replay/history on
  // smashkarts.io, so forward recording is the honest version of the ask.
  const alwaysLearn = window.SmashAlwaysLearn
    ? window.SmashAlwaysLearn.createAlwaysLearn({ enabled: false }) : null;
  // Spectator learning (v0.8.8): da dead/AFK watching another player ->
  // record that screen with INFERRED pseudo-labels (flagged spectator,
  // trainer weights them ~0.3x). Only while Always-learn/Learn-from-me
  // is on, never autopilot's own driving. See src/spectator.js.
  const spectator = window.SmashSpectator
    ? window.SmashSpectator.createSpectator() : null;
  let spectatorSamples = 0, spectatorPrevHud = null;
  function watchdogFilter(wanted, now) {
    if (!watchdog) return wanted;
    const out = watchdog.filter(wanted, now);
    if (out.fired) {
      matchStats.rotations++;
      logEvent('🔄 anti-rotate: ' + out.reason + ' — straight + opposite steer');
    }
    return out.wanted;
  }

  // ---- private-lobby evolution identity (v0.8.6) ----
  // Each tab can be ONE bot of a generation: botId + genome override live
  // in memory only (never chrome.storage), so multiple tabs in one Chrome
  // profile can run different genomes. Storage IS shared per profile, so
  // in bot mode this tab stops writing storage (no clobbering siblings);
  // its brain still learns in memory and diverges from the others.
  // Set via Lobby tab import, or URL hash: smashkarts.io/#bot=3
  let botId = null, botGeneration = null, genomeOverride = null, roomCode = '';
  let matchStats = freshMatchStats();
  function freshMatchStats() {
    return { startedAt: null, kills: 0, deaths: 0, loot: 0, shots: 0,
             wallEvents: 0, rotations: 0, survivalSec: 0 };
  }
  function applyBotIdentity(id, generation, genome, room) {
    botId = id != null && id !== '' ? String(id) : null;
    botGeneration = Number.isFinite(+generation) ? +generation : null;
    genomeOverride = genome && window.SmashGenome
      ? window.SmashGenome.sanitizeGenome(genome) : null;
    if (room != null) roomCode = String(room);
    if (botId) logEvent('🏟 bot ' + botId + (botGeneration != null ? ' · gen ' + botGeneration : '')
      + (genomeOverride ? ' · genome loaded' : ' · default genome') + ' (private room only)');
    broadcast(true);
  }
  // Private-lobby autostart (Actions bots): #autopilot=1&bot=N&gen=G
  // [&genome=base64url] on a private room link (?room=CODE). The gate in
  // src/autostart.js refuses autostart without a room code, so this can
  // never auto-drive a public lobby. Applied after storage loads below.
  let autostart = null;
  try {
    autostart = window.SmashAutostart
      ? window.SmashAutostart.parseAutostart(location.hash, location.search, location.hostname)
      : null;
    if (autostart && autostart.botId) {
      applyBotIdentity(autostart.botId, autostart.generation, autostart.genome, autostart.room);
    }
    if (autostart && autostart.autopilot && !autostart.allowed) {
      logEvent('🚫 autostart refused: ' + autostart.reason);
    }
  } catch (e) { /* no hash */ }
  // Headless Actions runners have no side panel: publish the match result
  // to localStorage so the runner script can read fitness via evaluate().
  setInterval(() => {
    if (!botId) return;
    try {
      localStorage.setItem('smashBrainResult', JSON.stringify({
        ...matchResult(), mode, frameOk: performance.now() - lastFrameAt < 2000,
        status: statusText, log: eventLog.slice(0, 5),
      }));
    } catch (e) { /* storage unavailable */ }
  }, 2000);
  function matchResult() {
    const now = Date.now();
    const durationSec = matchStats.startedAt
      ? Math.round((now - matchStats.startedAt) / 1000) : 0;
    return {
      format: 'smashkart-match-result', version: 1,
      botId: botId || 'bot-1', generation: botGeneration || 0, roomCode,
      exportedAt: new Date(now).toISOString(),
      genome: genomeOverride || (window.SmashGenome ? window.SmashGenome.DEFAULT_GENOME : {}),
      metrics: { ...matchStats, durationSec,
                 survivalSec: Math.max(matchStats.survivalSec, durationSec - matchStats.deaths * 3) },
    };
  }

  function giveInstincts(b) {
    if (b.trainedSteps === 0) b.b2.set([1.4, -0.4, -1.4, -0.4, -0.6, -1.2]);
  }
  function logEvent(text) {
    eventLog.unshift({ t: Date.now(), text });
    eventLog = eventLog.slice(0, 9);
  }
  function setStatus(t) { statusText = t; broadcast(true); }

  // ---------- state / persistence ----------
  function state(includeFrame) {
    const s = {
      mode, autoLoop, hunter, hasWeapon, adapting: Date.now() < adaptUntil, stats, status: statusText, log: eventLog,
      trainedSteps: brain.trainedSteps,
      frameOk: performance.now() - lastFrameAt < 2000,
      frameBlank: blankFrames > 30,
      frameFrozen,
      drivingSkippedFrozen: drivingRecorder ? drivingRecorder.skippedFrozen : 0,
      frameStd: Math.round(frameStd),
      botKeys: [...botKeys].map((i) => KEYS[i].name),
      probs: lastProbs ? Array.from(lastProbs, (p) => Math.round(p * 100) / 100) : null,
      replaySize: replay.length, failureSize: failureBuffer.length,
      botId, botGeneration, roomCode, genomeActive: !!genomeOverride,
      genome: genomeOverride, matchStats,
      drivingCount: drivingRecorder ? drivingRecorder.count : 0,
      drivingCap: drivingRecorder ? drivingRecorder.cap : 0,
      drivingDurationSec: drivingRecorder ? drivingRecorder.durationSec() : 0,
      drivingDropped: drivingRecorder ? drivingRecorder.dropped : 0,
      alwaysLearn: alwaysLearn ? alwaysLearn.enabled : false,
      alwaysRecording: alwaysLearn ? alwaysLearn.recording : false,
      alwaysMatches: alwaysLearn ? alwaysLearn.matches : 0,
      alwaysMinutes: alwaysLearn ? alwaysLearn.recordedMinutes : 0,
      spectating: spectator ? spectator.spectating : false,
      spectatorSamples,
      spectatorMinutes: spectator ? spectator.spectatedMinutes : 0,
    };
    if (includeFrame && lastFrame) s.gray = lastFrame;
    return s;
  }
  function broadcast(force) {
    const now = performance.now();
    if (!force && now - lastBroadcastAt < 200) return;
    lastBroadcastAt = now;
    try {
      chrome.runtime.sendMessage({ type: 'sb-state', state: state(true) }, () => void chrome.runtime.lastError);
    } catch (e) { /* side panel closed */ }
  }
  function saveBrain() {
    if (botId) return; // lobby bot: storage is shared per profile, don't clobber sibling bots
    try {
      chrome.storage.local.set({
        smashBrain: brain.toJSON(),
        smashStats: stats,
        smashAutoLoop: autoLoop,
        smashAlwaysLearn: alwaysLearn ? alwaysLearn.enabled : false,
        smashHunter: hunter,
        smashReplay: window.SmashBrainNN.encodeReplay(replay.slice(-600), INPUT, KEYS.length),
        smashFailures: window.SmashBrainNN.encodeReplay(failureBuffer.slice(-300), INPUT, KEYS.length),
        smashState: state(false),
      });
    } catch (e) { /* storage full etc. */ }
  }
  function scheduleSave() { clearTimeout(saveTimer); saveTimer = setTimeout(saveBrain, 4000); }
  function expandSamples(samples) {
    // Old replay was gray-only; pad colour/motion channels with zeros.
    return (samples || []).map((s) => {
      if (s.x.length === INPUT) return s;
      const x = new Array(INPUT).fill(0);
      for (let i = 0; i < Math.min(s.x.length, FRAME); i++) x[i] = s.x[i];
      return { x, y: s.y };
    });
  }
  function loadFromStorage(done) {
    try {
      chrome.storage.local.get(
        ['smashBrain', 'smashStats', 'smashAutoLoop', 'smashHunter', 'smashReplay', 'smashFailures', 'smashAlwaysLearn'],
        (data) => {
          if (data) {
            autoLoop = !!data.smashAutoLoop;
            if (alwaysLearn) alwaysLearn.setEnabled(!!data.smashAlwaysLearn);
            hunter = data.smashHunter !== false;
            if (data.smashBrain) {
              try {
                let loaded = window.SmashBrainNN.Brain.fromJSON(data.smashBrain);
                if (loaded.inputSize === FRAME) {
                  loaded = window.SmashBrainNN.Brain.expand(loaded, CHANNELS, HIDDEN);
                  logEvent('🧠 brain upgraded: colour + motion vision');
                }
                brain = loaded;
                giveInstincts(brain);
                if (data.smashStats) stats = Object.assign(stats, data.smashStats);
                replay = expandSamples(window.SmashBrainNN.decodeReplay(data.smashReplay));
                failureBuffer = expandSamples(window.SmashBrainNN.decodeReplay(data.smashFailures));
                setStatus('brain loaded — gen ' + stats.generations + ', ' + brain.trainedSteps + ' steps');
              } catch (e) { setStatus('saved brain unreadable, starting fresh'); }
            } else {
              loadDefaultBrain(false);
            }
          }
          if (done) done();
          broadcast(true);
        }
      );
    } catch (e) { if (done) done(); }
  }
  async function loadDefaultBrain(force) {
    try {
      const res = await fetch(chrome.runtime.getURL('default-brain.json'));
      const data = await res.json();
      brain = window.SmashBrainNN.Brain.fromJSON(data.brain);
      if (data.stats) stats = Object.assign(stats, data.stats);
      hunter = data.hunter !== false;
      replay = []; failureBuffer = [];
      adaptUntil = Date.now() + 3 * 60 * 1000; // ~first 1-2 matches: learn fast
      logEvent('⭐ default pro brain loaded (sim-trained)');
      setStatus('⭐ default pro loaded — ⚡ fast-adapt on for ~2 matches, correct it!');
      saveBrain();
      broadcast(true);
    } catch (e) {
      if (force) setStatus('default brain load failed: ' + e.message);
    }
  }
  loadFromStorage(() => {
    if (autostart && autostart.allowed) {
      hunter = true;
      logEvent('🏟 autostart: private room ' + autostart.room + ' — autopilot on (host start ka wait)');
      setMode('drive');
    }
  });
  setInterval(() => { if (!botId) try { chrome.storage.local.set({ smashState: state(false) }); } catch (e) {} }, 2500);

  // ---------- input ----------
  function keyIndex(code) { return KEYS.findIndex((k) => k.code === code); }
  window.addEventListener('keydown', (e) => {
    if (!e.isTrusted) return;
    const i = keyIndex(e.code);
    if (i >= 0) {
      humanKeys.add(i);
      lastHumanKeyAt = performance.now();
      if (mode === 'drive') overrideUntil = performance.now() + 1500;
    }
    if (e.code === 'F8') { e.preventDefault(); setMode(mode === 'learn' ? 'idle' : 'learn'); }
    if (e.code === 'F9') { e.preventDefault(); setMode(mode === 'drive' ? 'idle' : 'drive'); }
    if (e.code === 'Backquote') setMode('idle');
  }, true);
  window.addEventListener('keyup', (e) => {
    if (!e.isTrusted) return;
    const i = keyIndex(e.code);
    if (i >= 0) humanKeys.delete(i);
  }, true);
  window.addEventListener('blur', () => { humanKeys.clear(); if (watchdog) watchdog.reset(); releaseBotKeys(); });

  function dispatchKey(i, type) {
    const k = KEYS[i];
    const init = { key: k.key, code: k.code, bubbles: true, cancelable: true, composed: true, shiftKey: k.code === 'ShiftLeft' };
    const ev = new KeyboardEvent(type, init);
    Object.defineProperty(ev, 'keyCode', { value: k.keyCode });
    Object.defineProperty(ev, 'which', { value: k.keyCode });
    window.dispatchEvent(ev);
    const canvas = document.querySelector('canvas');
    if (canvas) {
      const cev = new KeyboardEvent(type, init);
      Object.defineProperty(cev, 'keyCode', { value: k.keyCode });
      Object.defineProperty(cev, 'which', { value: k.keyCode });
      canvas.dispatchEvent(cev);
    }
  }
  let lastBlockedKeyLogAt = 0;
  function applyBotKeys(wantedIn) {
    // KEY GATE (da bug 2026-12-24): learn/always-learn/spectator modes
    // send ZERO synthetic key presses — observe/record only, no respawn
    // key on death. Every dispatch path (brain, hunter, exploration,
    // unstick, watchdog recovery) funnels through here, so gating here
    // covers all of them. Keyups (empty set) always pass: no stuck keys.
    let wanted = wantedIn;
    if (window.SmashKeyGate) {
      const gated = window.SmashKeyGate.filterWanted(wantedIn, mode);
      wanted = gated.allowed;
      if (gated.blocked.length && performance.now() - lastBlockedKeyLogAt > 8000) {
        lastBlockedKeyLogAt = performance.now();
        logEvent('🚫 blocked key ' + gated.blocked.map((i) => KEYS[i].name).join('+')
          + ' — ' + mode + ' mode me extension keys ni bhejta, sirf dekhta hai');
      }
    }
    for (const i of [...botKeys]) if (!wanted.has(i)) { dispatchKey(i, 'keyup'); botKeys.delete(i); }
    for (const i of wanted) if (!botKeys.has(i)) { dispatchKey(i, 'keydown'); botKeys.add(i); }
    if (mode === 'drive' && performance.now() - lastBotRepeat > 500) {
      lastBotRepeat = performance.now();
      for (const i of botKeys) dispatchKey(i, 'keydown');
    }
  }
  function releaseBotKeys() { applyBotKeys(new Set()); }

  // ---------- learning ----------
  function buildInput(gray, chroma) {
    const x = new Float32Array(INPUT);
    let mean = 0;
    for (let i = 0; i < FRAME; i++) mean += gray[i];
    mean /= FRAME;
    for (let i = 0; i < FRAME; i++) {
      x[i] = (gray[i] - mean) / 128;                                   // brightness
      x[FRAME + i] = ((chroma ? chroma[i] : 0) - 40) / 128;          // colourfulness
      x[FRAME * 2 + i] = prevFrame ? (gray[i] - prevFrame[i]) / 128 : 0; // motion
    }
    return x;
  }
  function noteResult(r) {
    stats.loss = stats.loss === null ? r.loss : stats.loss * 0.95 + r.loss * 0.05;
    stats.acc = stats.acc === null ? r.correct / r.total : stats.acc * 0.95 + (r.correct / r.total) * 0.05;
  }
  function record(x, isCorrection) {
    const y = KEYS.map((_, i) => (humanKeys.has(i) ? 1 : 0));
    // Also record into the shareable driving-data buffer (throttled to
    // 10 samples/s inside the recorder). Context flags help the offline
    // trainer weight firing/hunting moments; all are HUD heuristics.
    if (drivingRecorder) {
      const F = window.SmashDrivingData.FLAGS;
      let flags = 0;
      if (hasWeapon) flags |= F.hasWeapon;
      if (isCorrection) flags |= F.correction;
      if (lastTargets && lastTargets.enemy) flags |= F.enemySeen;
      if (lastTargets && lastTargets.loot) flags |= F.lootSeen;
      if (lastHud && lastHud.centerWhite > 0.16) flags |= F.smashHud;
      if (lastHud && lastHud.healthRed < 0.15) flags |= F.lowHealthHud;
      drivingRecorder.push(x, y, flags, Date.now());
      if (!drivingCapLogged && drivingRecorder.dropped > 0) {
        drivingCapLogged = true;
        logEvent('🎥 driving data full (' + drivingRecorder.cap + ') — purana rotate ho rha hai, export kr le');
      }
    }
    replay.push({ x: Array.from(x), y });
    if (replay.length > REPLAY_CAP) replay.shift();
    const boosting = Date.now() < adaptUntil;
    const passes = isCorrection ? (boosting ? 10 : 4) : (boosting ? 3 : 1);
    const lr = isCorrection ? (boosting ? 0.10 : 0.06) : (boosting ? 0.055 : 0.035);
    for (let p = 0; p < passes; p++) noteResult(brain.trainOne(x, y, lr));
    stats.samples++;
    if (isCorrection) stats.corrections++;
    scheduleSave();
  }
  // Spectator sample: frame features + pseudo-keys inferred from scene
  // shift / HUD changes. Buffered for offline training ONLY (weak labels
  // must not teach the live brain directly). Flagged so the trainer can
  // weight them below da's real keys.
  function recordSpectator(x, gray) {
    if (!drivingRecorder || !window.SmashSpectator) return;
    const pseudo = window.SmashSpectator.inferPseudoKeys(prevFrame, gray, {
      width: 32, height: 18, hud: lastHud, prevHud: spectatorPrevHud,
    });
    const F = window.SmashDrivingData.FLAGS;
    let flags = F.spectator;
    if (pseudo.confidence >= 0.6) flags |= F.pseudoHighConf;
    if (lastHud && lastHud.weaponVar > 6) flags |= F.hasWeapon;
    if (lastTargets && lastTargets.enemy) flags |= F.enemySeen;
    if (lastTargets && lastTargets.loot) flags |= F.lootSeen;
    if (lastHud && lastHud.centerWhite > 0.16) flags |= F.smashHud;
    if (lastHud && lastHud.healthRed < 0.15) flags |= F.lowHealthHud;
    if (drivingRecorder.push(x, pseudo.y, flags, Date.now())) {
      spectatorSamples++;
      if (!drivingCapLogged && drivingRecorder.dropped > 0) {
        drivingCapLogged = true;
        logEvent('🎥 driving data full (' + drivingRecorder.cap + ') — purana rotate ho rha hai, export kr le');
      }
    }
  }
  function escapeTarget(y) {
    // Teach "drive forward, turn the other way" — never "reverse and spin".
    const t = [1, 0, 0, 0, 0, 0];
    if (y[1]) t[3] = 1; else if (y[3]) t[1] = 1;
    return t;
  }
  function learnFromFailure(reason) {
    const recent = trajectory.slice(-10);
    if (!recent.length) return;
    const lessons = recent.map((s) => ({ x: Array.from(s.x), y: escapeTarget(s.y) }));
    failureBuffer.push(...lessons);
    if (failureBuffer.length > FAILURE_CAP) failureBuffer = failureBuffer.slice(-FAILURE_CAP);
    const epochs = Date.now() < adaptUntil ? 5 : 2;
    for (let epoch = 0; epoch < epochs; epoch++) {
      for (const lesson of lessons) brain.trainOne(Float32Array.from(lesson.x), lesson.y, Date.now() < adaptUntil ? 0.07 : 0.05);
    }
    stats.failures++;
    stats.generations++;
    trajectory = [];
    logEvent('💥 ' + reason + ' → gen ' + stats.generations);
    saveBrain();
    setStatus('💥 ' + reason + ' — lesson saved (gen ' + stats.generations + ')');
  }
  function steerRatio(steps) {
    if (!steps.length) return 0;
    return steps.filter((s) => s.y[1] || s.y[3]).length / steps.length;
  }
  function rewardSurvival() {
    const recent = trajectory.slice(-40);
    if (steerRatio(recent) > 0.7) {
      // Spinning is not surviving. Teach straight-forward instead.
      for (const s of recent.slice(-20)) brain.trainOne(s.x, [1, 0, 0, 0, s.y[4], 0], 0.04);
      logEvent('🌀 spin detected — penalised, not rewarded');
      return;
    }
    for (const s of recent) {
      replay.push({ x: Array.from(s.x), y: s.y });
      brain.trainOne(s.x, s.y, 0.025);
    }
    if (replay.length > REPLAY_CAP) replay = replay.slice(-REPLAY_CAP);
    stats.generations++;
    const mins = Math.max((performance.now() - episodeStartedAt) / 60000, 0.05);
    stats.fitnessHistory = [...(stats.fitnessHistory || []), Math.round(fitness / mins)].slice(-60);
    logEvent('✓ clean driving → gen ' + stats.generations);
    saveBrain();
    setStatus('clean driving reinforced (gen ' + stats.generations + ')');
  }
  function rewardSmash() {
    const recent = trajectory.slice(-45);
    for (const s of recent) {
      replay.push({ x: Array.from(s.x), y: s.y });
      const passes = Date.now() < adaptUntil ? 6 : 3;
      for (let p = 0; p < passes; p++) brain.trainOne(s.x, s.y, 0.05);
    }
    if (replay.length > REPLAY_CAP) replay = replay.slice(-REPLAY_CAP);
    stats.smashes = (stats.smashes || 0) + 1;
    matchStats.kills++;
    stats.generations++;
    logEvent('🎯 SMASH #' + stats.smashes + ' — that driving is gold');
    saveBrain();
    setStatus('🎯 SMASH detected — reinforced hard (gen ' + stats.generations + ')');
  }
  // Self-cleaning: periodically prune tiny brain connections, expire
  // old failure lessons (they decay instead of haunting forever), and
  // let success replay dominate. Kill+survive is the discovered goal:
  // SMASH/clean-driving reinforced above, spin/wall/not-firing unlearned.
  setInterval(() => {
    if (mode !== 'drive' || !brain.selfClean) return;
    const pruned = brain.selfClean();
    const forgot = Math.floor(failureBuffer.length / 4);
    if (forgot) failureBuffer = failureBuffer.slice(forgot);
    if (pruned || forgot) logEvent('🧹 self-clean: pruned ' + pruned + ' weak connections, forgot ' + forgot + ' old failure lessons');
  }, 60000);
  // Background study, gentler than v0.2: failures are 25%, not the main diet.
  setInterval(() => {
    if (mode === 'learn') return;
    const batch = Date.now() < adaptUntil ? 36 : 16;
    for (let n = 0; n < batch; n++) {
      const useFailure = failureBuffer.length && (Math.random() < 0.25 || !replay.length);
      const buffer = useFailure ? failureBuffer : replay;
      if (!buffer.length) return;
      const s = buffer[Math.floor(Math.random() * buffer.length)];
      brain.trainOne(Float32Array.from(s.x), s.y, useFailure ? 0.02 : 0.018);
    }
  }, 800);

  async function trainReplay(epochs) {
    const all = [...replay, ...failureBuffer];
    if (!all.length) { setStatus('no samples yet — teach it a match first'); return; }
    setMode('idle');
    for (let epoch = 0; epoch < epochs; epoch++) {
      const order = all.map((_, i) => i).sort(() => Math.random() - 0.5);
      let loss = 0, correct = 0, total = 0;
      for (let n = 0; n < order.length; n++) {
        const s = all[order[n]];
        const r = brain.trainOne(Float32Array.from(s.x), s.y, 0.03);
        loss += r.loss; correct += r.correct; total += r.total;
        if (n % 150 === 149) {
          setStatus('training… epoch ' + (epoch + 1) + '/' + epochs + ' · ' + Math.round((n / order.length) * 100) + '%');
          await new Promise((res) => setTimeout(res, 0));
        }
      }
      stats.loss = loss / order.length;
      stats.acc = correct / total;
    }
    saveBrain();
    logEvent('📚 trained ' + epochs + ' epochs on ' + all.length + ' samples');
    setStatus('trained — key acc ' + Math.round(stats.acc * 100) + '%. Autopilot time (F9)');
  }

  // ---------- driving ----------
  function explorationRate() {
    return Math.max(0.015, 0.08 * Math.exp(-brain.trainedSteps / 6000));
  }
  function decide(x, targets) {
    const p = brain.predict(x);
    lastProbs = p;
    const wanted = new Set([0]); // W is always on in normal driving
    if (p[1] > KEYS[1].threshold || p[3] > KEYS[3].threshold) {
      wanted.add(p[1] > p[3] ? 1 : 3);
    }
    if (!hunter && p[4] > KEYS[4].threshold) wanted.add(4); // hunter owns fire discipline when on
    if (p[5] > KEYS[5].threshold && wanted.size > 1) wanted.add(5); // drift only while turning
    // S is banned here. Reverse only happens in the scripted unstick move.

    const now = performance.now();
    // Anti-spin guardrail: same-direction steering max 750ms, then it must
    // go straight for 450ms. A pro turns with purpose; a top just spins.
    const steer = wanted.has(1) ? 1 : wanted.has(3) ? 3 : null;
    if (now < straightUntil) {
      wanted.delete(1); wanted.delete(3); wanted.delete(5);
    } else if (steer !== null) {
      if (steer !== steerDir) { steerDir = steer; steerSince = now; }
      else if (now - steerSince > 750) {
        straightUntil = now + 450;
        steerDir = null;
        wanted.delete(1); wanted.delete(3); wanted.delete(5);
        if (now - lastSpinLogAt > 8000) {
          lastSpinLogAt = now;
          logEvent('🌀 anti-spin: forced straight');
        }
      }
    } else steerDir = null;

    // ---- hunter layer: the smart default (shared with the simulator) ----
    if (hunter && targets && window.SmashHunter) {
      frameCount++;
      const act = window.SmashHunter.hunterAction(targets, {
        ...(genomeOverride || {}), // this bot's genome (private-lobby evolution)
        hasWeapon, weaponCharges: hasWeapon ? Math.max(1, 4 - shotsSincePickup) : 0, fleeing: now < fleeUntil, frameCount,
        nav: navigator_, fireFix: true, fireWindowMul: 1.4,
        navModes: ['loot', 'flee', 'avoid', 'wall', 'wallsoft', 'wander'],
      });
      if (act.steer !== null && now >= straightUntil) { // no combat bypass (v0.8.4 spin fix)
        wanted.delete(1); wanted.delete(3);
        if (act.steer < 0) wanted.add(1);
        if (act.steer > 0) wanted.add(3);
        if (act.drift && act.steer !== 0) wanted.add(5);
        if (act.reverse) { wanted.delete(0); wanted.add(2); }
        const labels = { flee: '🏃 escaping', wall: '🧱 wall ahead — turning early',
          fire: '🎯 enemy locked — firing', hunt: '🎯 hunting enemy',
          loot: '📦 going for loot box', avoid: '👀 enemy close, no weapon — backing off',
          wander: '🧭 exploring toward open space', wallsoft: '🧱 easing away from wall' };
        if (act.reason && now - lastTargetLogAt > 6000) {
          lastTargetLogAt = now;
          const gap = act.nav && act.nav.gap ? (act.nav.gap < 0 ? ' via left gap' : ' via right gap') : '';
          logEvent((labels[act.reason] || act.reason) + (gap ? ' 🧭' + gap : ''));
        }
      }
      if (act.fire && now - lastFireAt > 650) {
        wanted.add(4);
        matchStats.shots++;
        lastFireAt = now;
        if (now - lastFireLogAt > 2500) { lastFireLogAt = now; logEvent('🔫 fired at enemy'); }
        if (hasWeapon && ++shotsSincePickup >= 6) hasWeapon = false;
      } else if (act.fireBlock && now - lastFireLogAt > 6000) {
        lastFireLogAt = now;
        logEvent('🚫 enemy front, not firing: ' + act.fireBlock);
        // Unlearn hesitation: penalise the no-fire output on recent frames.
        for (const s of trajectory.slice(-6)) {
          brain.trainOne(s.x, [s.y[0], s.y[1], s.y[2], s.y[3], 1, s.y[5]], 0.03);
        }
      }
    }

    if (now < exploreUntil && exploreMove !== null && now >= straightUntil) {
      if (exploreMove === 1) wanted.delete(3);
      if (exploreMove === 3) wanted.delete(1);
      wanted.add(exploreMove);
    } else if (Math.random() < explorationRate() / 6) {
      exploreMove = [1, 3, 4, 4][Math.floor(Math.random() * 4)];
      exploreUntil = now + 350;
    }
    return wanted;
  }
  function frameDiff(a, b) {
    let s = 0;
    for (let i = 0; i < FRAME; i += 4) s += Math.abs(a[i] - b[i]);
    return s / (FRAME / 4);
  }

  function checkHud(hud, now) {
    if (!hud || mode !== 'drive' || now - episodeStartedAt < 4000) { hudPrev = hud; return; }
    if (hudPrev) {
      if (hud.centerWhite > 0.16 && hudPrev.centerWhite <= 0.16 && now - lastSmashAt > 4000) {
        lastSmashAt = now;
        rewardSmash();
      } else if (hudPrev.healthRed - hud.healthRed > 0.18 && now - lastHealthPenaltyAt > 5000) {
        lastHealthPenaltyAt = now;
        fleeUntil = now + 2500; // escape first, fight later
        const recent = trajectory.slice(-12);
        for (const s of recent) brain.trainOne(s.x, escapeTarget(s.y), 0.03);
        logEvent('❤️ health dropped — mild penalty');
      } else if (hud.weaponVar - hudPrev.weaponVar > 10 && now - lastWeaponRewardAt > 4000) {
        lastWeaponRewardAt = now;
        hasWeapon = true; shotsSincePickup = 0;
        matchStats.loot++;
        for (const s of trajectory.slice(-12)) brain.trainOne(s.x, s.y, 0.03);
        logEvent('🔫 weapon picked up — now hunt');
      }
    }
    hudPrev = hud;
  }

  let frameFrozen = false, lastFrozenLogAt = 0;
  function onFrame(gray, chroma, std, hud, targets, frozen) {
    frameFrozen = !!frozen;
    if (frameFrozen && performance.now() - lastFrozenLogAt > 15000
        && (mode === 'learn' || mode === 'drive' || (alwaysLearn && alwaysLearn.enabled))) {
      lastFrozenLogAt = performance.now();
      logEvent('⚠ frame frozen hai — capture atka hai, recording rukegi. Tab refresh / game dobara kholo');
    }
    lastHud = hud || null;
    lastTargets = targets || null;
    if (tracker && lastTargets) {
      const nowMs = performance.now();
      const dt = lastTrackAt ? (nowMs - lastTrackAt) / 1000 : 0.07;
      lastTrackAt = nowMs;
      lastTargets = tracker.update(lastTargets, dt);
    }
    prevFrame = lastFrame;
    lastFrame = gray; lastChroma = chroma; frameStd = std; lastFrameAt = performance.now();
    blankFrames = std < 2 ? blankFrames + 1 : 0;
    const x = buildInput(gray, chroma);
    const now = performance.now();
    let mean = 0;
    for (let i = 0; i < FRAME; i += 4) mean += gray[i];
    mean /= FRAME / 4;

    // Auto-loop must never hijack a learning session: if da is recording
    // his own games (always-learn) or spectating, frames alone must not
    // flip the extension into autopilot and press keys for him.
    if (mode === 'idle' && autoLoop && std > 5
        && !(alwaysLearn && alwaysLearn.enabled)
        && !(spectator && spectator.spectating)) setMode('drive');

    // Always-learn: record da's own driving in any live match, even in
    // idle mode, without him pressing Learn-from-me. Never in drive mode
    // (autopilot keys must not become "da's driving"; live corrections
    // during autopilot already record separately below).
    if (alwaysLearn && alwaysLearn.enabled) {
      const live = mode !== 'drive' && window.SmashAlwaysLearn.isLiveMatch({
        std, hud, humanActive: humanKeys.size > 0 || now - lastHumanKeyAt < 2000,
      });
      const st = alwaysLearn.update(live, Date.now());
      if (st.started) logEvent('🎥 always-learn: match #' + alwaysLearn.matches + ' record ho rha hai');
      if (st.ended) logEvent('🎥 always-learn: match khtm — ' + alwaysLearn.recordedMinutes + ' min total, export krke Brew ko bhej');
      if (st.recording && mode === 'idle' && (humanKeys.size > 0 || now - lastHumanKeyAt < 800)) record(x, false);
    }

    // Spectator learning: live match + HUD + da off the keys for a while
    // (dead/AFK watching someone else) while a learn toggle is on.
    // Never in drive mode — autopilot must not label its own driving as
    // "another player". Detection is heuristic; panel shows 👁 live.
    if (spectator) {
      const hudPresent = !!(hud && (hud.healthRed > 0.04 || hud.weaponVar > 6));
      const st = spectator.update({
        enabled: mode !== 'drive' && (mode === 'learn' || (alwaysLearn && alwaysLearn.enabled)),
        live: std > 5,
        hudPresent,
        humanActive: humanKeys.size > 0 || now - lastHumanKeyAt < 800,
        deadHint: !!(hud && hud.healthRed < 0.02 && hud.weaponVar > 6),
      }, Date.now());
      if (st.started) logEvent('👁 spectating-learning: dusre player se seekh rha hai (weak labels)');
      if (st.ended) logEvent('👁 spectating khtm — ' + spectatorSamples + ' spectator samples total');
      if (st.spectating) recordSpectator(x, gray);
    }
    spectatorPrevHud = hud || null;

    if (mode === 'learn') {
      if (humanKeys.size > 0 || now - lastHumanKeyAt < 800) record(x, false);
    } else if (mode === 'drive') {
      const typing = /INPUT|TEXTAREA/.test((document.activeElement || {}).tagName || '');
      if (typing) { releaseBotKeys(); setStatus('waiting — you are typing (name box?)'); }
      else if (now < overrideUntil) {
        releaseBotKeys();
        if (humanKeys.size > 0) record(x, true);
      } else if (now < unstickUntil) {
        applyBotKeys(watchdogFilter(new Set(unstickKeys), now));
      } else {
        const wanted = watchdogFilter(decide(x, lastTargets), now);
        applyBotKeys(wanted);
        trajectory.push({ x, y: KEYS.map((_, i) => (wanted.has(i) ? 1 : 0)) });
        if (trajectory.length > 300) trajectory.shift();
        const diff = prevFrame ? frameDiff(gray, prevFrame) : 0;
        // Fitness counts forward motion, discounted by how much it steers.
        fitness += Math.min(diff, 12) * (1 - steerRatio(trajectory.slice(-20)) * 0.7);
        const mins = Math.max((now - episodeStartedAt) / 60000, 0.05);
        if (fitness / mins > stats.bestFitness) stats.bestFitness = Math.round(fitness / mins);

        checkHud(hud, now);
        if (lastMean !== null && Math.abs(mean - lastMean) > 65 && now - episodeStartedAt > 5000) {
          matchStats.deaths++;
          learnFromFailure('got smashed');
          episodeStartedAt = now; fitness = 0;
        } else if (now - lastSurvivalRewardAt > 10000 && diff > 1.2) {
          lastSurvivalRewardAt = now;
          rewardSurvival();
        }
        if (prevFrame && diff < 0.6) {
          if (!stuckSince) stuckSince = now;
          else if (now - stuckSince > 1200) {
            matchStats.wallEvents++;
            learnFromFailure('stuck on a wall');
            unstickKeys = Math.random() < 0.5 ? [2, 1] : [2, 3];
            unstickUntil = now + 400;
            stuckSince = 0;
          }
        } else stuckSince = 0;
      }
    }
    lastMean = mean;
    broadcast(false);
  }

  window.addEventListener('message', (e) => {
    if (e.origin !== window.location.origin || !e.data || e.data.source !== 'smashbrain') return;
    if (e.data.type === 'frame') onFrame(e.data.gray, e.data.chroma, e.data.std, e.data.hud, e.data.targets, e.data.frozen);
    if (e.data.type === 'frame-error') setStatus('frame capture error: ' + e.data.error);
  });

  // Download the recorded Learn-from-me data as one shareable JSON file.
  // Done here in the page so an ~18MB export never crosses a runtime
  // message. Only frame features + keys + HUD flags — no personal info.
  function exportDrivingData() {
    if (!drivingRecorder || !drivingRecorder.count) {
      setStatus('driving data khali hai — pehle ● Learn from me ON karke khelo');
      return { ok: false, count: 0 };
    }
    let extVersion = null;
    try { extVersion = chrome.runtime.getManifest().version; } catch (e) { /* ignore */ }
    const obj = drivingRecorder.exportObject({ extensionVersion: extVersion,
      alwaysLearn: alwaysLearn ? alwaysLearn.enabled : false,
      alwaysMatches: alwaysLearn ? alwaysLearn.matches : 0,
      spectatorSamples });
    const blob = new Blob([JSON.stringify(obj)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    a.download = 'da-driving-' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    logEvent('🎥 driving data exported: ' + obj.count + ' samples, ' + obj.durationSec + 's');
    setStatus('🎥 ' + obj.count + ' samples export ho gye — file Brew ko chat me bhej de');
    return { ok: true, count: obj.count, durationSec: obj.durationSec, dropped: obj.dropped };
  }

  // ---------- modes + side-panel commands ----------
  function setMode(next) {
    mode = next;
    if (watchdog) watchdog.reset();
    if (navigator_) navigator_.reset();
    steerDir = null; straightUntil = 0; exploreMove = null; exploreUntil = 0;
    releaseBotKeys(); // no key ever stays stuck across a mode switch
    if (mode === 'learn') {
      // Learning = observe only. Kill auto-loop so live frames can never
      // flip this into autopilot mid-session and press keys (da bug).
      if (autoLoop) { autoLoop = false; logEvent('∞ auto-loop off — learn mode me keys ni bhejunga'); }
      setStatus('watching you drive — play like a pro, it copies you');
      logEvent('● learning from you');
    }
    else if (mode === 'drive') {
      if (!matchStats.startedAt) matchStats.startedAt = Date.now();
      episodeStartedAt = performance.now();
      lastSurvivalRewardAt = performance.now();
      fitness = 0; trajectory = []; steerDir = null;
      logEvent('▶ autopilot on (gen ' + stats.generations + ')');
      setStatus(stats.samples < 800
        ? 'autopilot on — but it barely learned from you yet (' + stats.samples + ' lessons)'
        : 'autopilot on — grab WASD to correct it, corrections teach fastest');
      const canvas = document.querySelector('canvas');
      if (canvas && canvas.focus) canvas.focus();
    } else { setStatus('stopped'); saveBrain(); }
    broadcast(true);
  }

  try {
    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (!msg || msg.type !== 'sb-command') return;
      if (msg.command === 'set-mode') setMode(msg.mode);
      else if (msg.command === 'set-auto') {
        autoLoop = !!msg.value;
        saveBrain();
        logEvent('∞ auto-loop ' + (autoLoop ? 'ON' : 'off'));
        if (autoLoop) setMode('drive'); else setStatus('auto-loop off');
      } else if (msg.command === 'set-hunter') {
        hunter = !!msg.value;
        saveBrain();
        logEvent('🎯 hunter ' + (hunter ? 'ON' : 'off'));
        setStatus(hunter ? 'hunter on: loot → weapon → hunt' : 'hunter off — pure ML brain');
      } else if (msg.command === 'set-bot') {
        applyBotIdentity(msg.botId, msg.generation, msg.genome, msg.roomCode);
        setStatus(botId ? '🏟 ' + botId + ' ready — private room me autopilot chalao' : 'bot identity cleared');
      } else if (msg.command === 'reset-match') {
        matchStats = freshMatchStats();
        logEvent('🏟 match stats reset' + (botId ? ' for ' + botId : ''));
      } else if (msg.command === 'get-result') {
        sendResponse({ ...state(false), result: matchResult() });
        broadcast(true);
        return;
      } else if (msg.command === 'export-driving') {
        sendResponse({ ...state(false), drivingExport: exportDrivingData() });
        broadcast(true);
        return;
      } else if (msg.command === 'set-always-learn') {
        if (alwaysLearn) alwaysLearn.setEnabled(!!msg.value);
        if (msg.value && autoLoop) {
          autoLoop = false;
          logEvent('∞ auto-loop off — always-learn me keys ni bhejunga, sirf record');
        }
        saveBrain();
        logEvent('🎥 always-learn ' + (msg.value ? 'ON — ab har match record hoga, menu me pause' : 'off'));
        setStatus(msg.value
          ? '🎥 always-learn ON — bas khelo, har match khud record hoga. Export karke Brew ko bhej dena'
          : 'always-learn off');
      } else if (msg.command === 'clear-driving') {
        if (drivingRecorder) drivingRecorder.clear();
        drivingCapLogged = false;
        spectatorSamples = 0;
        if (spectator) spectator.reset();
        logEvent('🎥 driving data cleared');
      } else if (msg.command === 'train') trainReplay(3);
      else if (msg.command === 'train-deep') trainReplay(10);
      else if (msg.command === 'reload') loadFromStorage(() => sendResponse(state(false)));
      else if (msg.command === 'reset-brain') {
        brain = new window.SmashBrainNN.Brain(INPUT, HIDDEN, KEYS.length);
        giveInstincts(brain);
        replay = []; failureBuffer = [];
        stats = { samples: 0, corrections: 0, loss: null, acc: null, failures: 0, generations: 0, bestFitness: 0, fitnessHistory: [], smashes: 0 };
        setMode('idle'); saveBrain();
        logEvent('↺ brain reset');
        setStatus('fresh brain — gen 0. Teach it first this time');
      }
      if (msg.command !== 'reload') sendResponse(state(false));
      broadcast(true);
    });
  } catch (e) { /* not in extension context */ }
})();
