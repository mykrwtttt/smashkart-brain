// Real-gameplay training data: frames extracted from internet gameplay
// videos (personal training use; frames are NOT shipped in the zip).
// Extract with: ffmpeg -i video.mp4 -vf "fps=10,crop=iw*0.84:ih*0.88:iw*0.08:ih*0.10,scale=96:54" -f rawvideo -pix_fmt rgb24 raw/<name>.rgb
// (same crop the extension applies to the game canvas).
//
// Pseudo-labels per frame:
//  - tracker+hunter action from perception (loot/enemy/wall intent, fire)
//  - when the hunter has no strong target, steering the human actually did,
//    inferred from frame-to-frame scene shift (turning right shifts the
//    scene left). Only used when the shift match is confident.
// Quality filter: near-blank/menu frames and facecam-corner frames skipped.
'use strict';
const fs = require('fs');
const path = require('path');
const { analyzeFrame } = require('../src/perception.js');
const { hunterAction } = require('../src/hunter.js');
const { createTracker } = require('../src/tracker.js');
const { buildInput } = require('./simulator.cjs');

const W = 96, H = 54, FRAME_BYTES = W * H * 3;

function listRaw(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((f) => f.endsWith('.rgb'))
    .sort()
    .map((f) => {
      const full = path.join(dir, f);
      return { name: f, path: full, frames: Math.floor(fs.statSync(full).size / FRAME_BYTES) };
    });
}

function flowSteer(gray, prevGray) {
  if (!prevGray) return 0;
  let bestShift = 0, bestErr = Infinity, zeroErr = Infinity;
  for (let shift = -2; shift <= 2; shift++) {
    let err = 0, n = 0;
    for (let y = 4; y < 15; y++) {
      for (let x = 4; x < 28; x++) {
        const px = x - shift;
        if (px < 0 || px >= 32) continue;
        err += Math.abs(gray[y * 32 + x] - prevGray[y * 32 + px]);
        n++;
      }
    }
    err /= n;
    if (shift === 0) zeroErr = err;
    if (err < bestErr) { bestErr = err; bestShift = shift; }
  }
  // Scene shifted left (bestShift<0) = kart turned right.
  if (bestShift !== 0 && bestErr < zeroErr * 0.92) return bestShift < 0 ? 1 : -1;
  return 0;
}

function isFacecamOrBlank(rgba, gray) {
  let mean = 0;
  for (let i = 0; i < gray.length; i++) mean += gray[i];
  mean /= gray.length;
  let varSum = 0;
  for (let i = 0; i < gray.length; i++) varSum += (gray[i] - mean) ** 2;
  if (Math.sqrt(varSum / gray.length) < 9) return true; // menu / loading / blank
  // Skin-tone cluster filling a corner / left edge = facecam overlay.
  for (const [x0, y0, y1] of [[0, H - 16, H], [W - 22, H - 16, H], [0, 14, 42]]) {
    let skin = 0, n = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x0 + 22; x++) {
        const i = (y * W + x) * 4;
        const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
        if (r > 95 && g > 40 && b > 20 && r > g && r > b && r - b > 25 && Math.abs(r - g) > 12) skin++;
        n++;
      }
    }
    if (skin / n > 0.30) return true;
  }
  return false;
}

// Calls cb({x, y, fire}) for each usable frame in this worker's shard
// (contiguous chunk of every video, so tracker/flow continuity holds).
function forEachSample(dir, workerIndex, workers, cb) {
  const stats = {
    videos: 0, framesSeen: 0, framesUsed: 0, skipped: 0,
    lootDet: 0, enemyDet: 0, wallDet: 0, fireLabels: 0, flowLabels: 0, hunterLabels: 0,
  };
  const files = listRaw(dir);
  stats.videos = files.length;
  const rgba = new Uint8ClampedArray(W * H * 4);
  for (const file of files) {
    const data = fs.readFileSync(file.path);
    const chunk = Math.ceil(file.frames / workers);
    const start = workerIndex * chunk;
    const end = Math.min(file.frames, start + chunk);
    const tracker = createTracker();
    let prevRgba = null, prevGray = null, frameCount = 0;
    for (let f = start; f < end; f++) {
      stats.framesSeen++;
      const off = f * FRAME_BYTES;
      for (let i = 0; i < W * H; i++) {
        rgba[i * 4] = data[off + i * 3];
        rgba[i * 4 + 1] = data[off + i * 3 + 1];
        rgba[i * 4 + 2] = data[off + i * 3 + 2];
        rgba[i * 4 + 3] = 255;
      }
      const { x, gray } = buildInput(rgba, prevGray);
      const targets = tracker.update(analyzeFrame(rgba, W, H, prevRgba), 0.1);
      const flow = flowSteer(gray, prevGray);
      prevRgba = Uint8ClampedArray.from(rgba);
      prevGray = gray;
      if (isFacecamOrBlank(rgba, gray)) { stats.skipped++; continue; }
      frameCount++;
      if (targets.loot) stats.lootDet++;
      if (targets.enemy) stats.enemyDet++;
      if (targets.wallAhead > 0.65) stats.wallDet++;
      const act = hunterAction(targets, { hasWeapon: true, fleeing: false, frameCount });
      let steer, fire = false;
      if (act.reason && act.reason !== 'wander' && act.steer !== null) {
        steer = act.steer; fire = !!act.fire; stats.hunterLabels++;
      } else {
        steer = flow;
        if (flow !== 0) stats.flowLabels++;
      }
      if (fire) stats.fireLabels++;
      const y = [1, steer < 0 ? 1 : 0, 0, steer > 0 ? 1 : 0, fire ? 1 : 0, 0];
      stats.framesUsed++;
      cb({ x, y, fire });
    }
  }
  return stats;
}

module.exports = { forEachSample, listRaw, flowSteer };
