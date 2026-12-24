// Learn-from-me driving-data export (da's idea, 2026-12-24): da plays,
// the extension records (frame features -> his keys), he exports ONE json
// file and sends it to Brew, who trains on it with sim/train-from-da.cjs.
//
// Privacy: a sample is only the brain's 1728 numeric frame features
// (32x18 brightness/colour/motion, no image, no name, no account, no chat)
// plus which of W/A/S/D/Space/Shift he held and a few HUD flags. The file
// stays on da's PC until he chooses to share it.
//
// Format "smashkart-da-driving" v1, encoding "int8-base64-v1":
//   per sample, stride = inputSize + 4 bytes, base64 of the whole blob:
//     [0..inputSize)  int8 quantized features, q = clamp(round(x*64))
//                     stored as unsigned byte q&0xff (same codec as the
//                     replay buffer in nn.js, so values round-trip)
//     [inputSize]     key bits: bit k = KEYS[k] held (W,A,S,D,Space,Shift)
//     [inputSize+1]   context flags (FLAGS below)
//     [inputSize+2..] dtMs since previous sample, uint16 little-endian
// At the default 100ms record interval that is ~10 samples/s,
// ~1.4 MB of JSON per minute of driving. The recorder caps at 8000
// samples (~13 min, ~18 MB file) and rotates oldest out past that,
// counting what it dropped so the export is honest about it.
//
// Shared verbatim between extension (content script) and Node
// (sim/train-from-da.cjs, tests).
(function (root) {
  'use strict';

  const FORMAT = 'smashkart-da-driving';
  const VERSION = 1;
  const ENCODING = 'int8-base64-v1';
  const KEYS = ['W', 'A', 'S', 'D', 'Space', 'Shift'];
  const FLAGS = {
    hasWeapon: 1,     // hunter/HUD believed a weapon was held
    correction: 2,    // recorded while da grabbed WASD during autopilot
    enemySeen: 4,     // perception saw an enemy kart this frame
    lootSeen: 8,      // perception saw a loot box this frame
    smashHud: 16,     // centre "You SMASHED"-style popup likely on screen
    lowHealthHud: 32, // health strip mostly gone (heuristic)
    spectator: 64,    // spectated another player; keys are INFERRED pseudo-labels
    pseudoHighConf: 128, // spectator pseudo-label confidence was high (flow clear)
  };
  const DEFAULT_CAP = 8000;
  const DEFAULT_INTERVAL_MS = 100;

  function bytesToBase64(bytes) {
    if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
    let s = '';
    for (let i = 0; i < bytes.length; i += 8192) {
      s += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
    }
    return btoa(s);
  }
  function base64ToBytes(b64) {
    if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(b64, 'base64'));
    const s = atob(b64);
    const bytes = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
    return bytes;
  }

  // In-memory recorder. push() throttles to one sample per intervalMs and
  // rotates oldest samples out past cap (dropped counter keeps it honest).
  function createRecorder(opts) {
    const o = opts || {};
    const inputSize = o.inputSize || 1728;
    const outputSize = o.outputSize || KEYS.length;
    const cap = o.cap || DEFAULT_CAP;
    const intervalMs = o.intervalMs == null ? DEFAULT_INTERVAL_MS : o.intervalMs;
    let samples = []; // {q:Uint8Array(inputSize), bits, flags, dtMs}
    let lastAt = null, firstAt = null, dropped = 0;
    // Frozen-frame guard (da's first export, 2026-12-24: 4241 samples but
    // only 2 unique frames — capture was stuck on a static canvas while
    // his keys varied; training on that teaches only key priors). After
    // 3 identical consecutive feature frames, skip further identical
    // pushes and count them, so a frozen capture can never again fill
    // the buffer with poison. Resets the moment the frame changes.
    let lastQ = null, identicalRun = 0, skippedFrozen = 0;

    function push(x, y, flags, nowMs) {
      const now = nowMs == null ? Date.now() : nowMs;
      if (lastAt !== null && now - lastAt < intervalMs) return false;
      const dtMs = lastAt === null ? 0 : Math.min(65535, Math.max(0, Math.round(now - lastAt)));
      const q = new Uint8Array(inputSize);
      for (let i = 0; i < inputSize; i++) {
        const v = Math.max(-128, Math.min(127, Math.round((x[i] || 0) * 64)));
        q[i] = v & 0xff;
      }
      let identical = lastQ !== null;
      if (identical) {
        for (let i = 0; i < inputSize; i++) if (q[i] !== lastQ[i]) { identical = false; break; }
      }
      if (identical) {
        identicalRun++;
        if (identicalRun > 3) { skippedFrozen++; lastAt = now; return false; }
      } else identicalRun = 0;
      lastQ = q;
      let bits = 0;
      for (let k = 0; k < outputSize; k++) if (y[k]) bits |= (1 << k);
      samples.push({ q, bits, flags: flags | 0, dtMs });
      if (firstAt === null) firstAt = now;
      lastAt = now;
      if (samples.length > cap) {
        const excess = samples.length - cap;
        samples.splice(0, excess);
        dropped += excess;
      }
      return true;
    }

    function durationSec() {
      if (firstAt === null || lastAt === null) return 0;
      return Math.round((lastAt - firstAt) / 100) / 10;
    }

    function exportObject(meta) {
      const stride = inputSize + 4;
      const bytes = new Uint8Array(samples.length * stride);
      samples.forEach((s, n) => {
        const base = n * stride;
        bytes.set(s.q, base);
        bytes[base + inputSize] = s.bits;
        bytes[base + inputSize + 1] = s.flags & 0xff;
        bytes[base + inputSize + 2] = s.dtMs & 0xff;
        bytes[base + inputSize + 3] = (s.dtMs >> 8) & 0xff;
      });
      return {
        format: FORMAT,
        version: VERSION,
        encoding: ENCODING,
        exportedAt: new Date().toISOString(),
        extensionVersion: (meta && meta.extensionVersion) || null,
        inputSize,
        outputSize,
        keys: KEYS.slice(0, outputSize),
        flagBits: FLAGS,
        recordIntervalMs: intervalMs,
        count: samples.length,
        durationSec: durationSec(),
        cap,
        dropped,
        skippedFrozen,
        alwaysLearn: !!(meta && meta.alwaysLearn),
        alwaysMatches: (meta && meta.alwaysMatches) || 0,
        spectatorSamples: (meta && meta.spectatorSamples) || 0,
        // Only game frame features + keys + HUD flags. No personal info.
        data: bytesToBase64(bytes),
      };
    }

    return {
      push, exportObject, durationSec,
      get count() { return samples.length; },
      get dropped() { return dropped; },
      get skippedFrozen() { return skippedFrozen; },
      get cap() { return cap; },
      clear() { samples = []; lastAt = null; firstAt = null; dropped = 0; lastQ = null; identicalRun = 0; skippedFrozen = 0; },
    };
  }

  // Decode an exported object back to trainable samples:
  // [{x: Float32Array(inputSize), y: [0/1 x outputSize], flags, dtMs}]
  function decodeDrivingData(obj) {
    if (!obj || obj.format !== FORMAT) throw new Error('not a ' + FORMAT + ' file');
    if (obj.version !== VERSION) throw new Error('unsupported driving-data version ' + obj.version);
    if (obj.encoding !== ENCODING) throw new Error('unsupported encoding ' + obj.encoding);
    const inputSize = obj.inputSize | 0;
    const outputSize = obj.outputSize | 0;
    const count = obj.count | 0;
    if (!inputSize || !outputSize || count < 0) throw new Error('driving-data header is broken');
    const stride = inputSize + 4;
    const bytes = base64ToBytes(obj.data || '');
    if (bytes.length < count * stride) throw new Error('driving-data file is truncated');
    const samples = new Array(count);
    for (let n = 0; n < count; n++) {
      const base = n * stride;
      const x = new Float32Array(inputSize);
      for (let i = 0; i < inputSize; i++) {
        const b = bytes[base + i];
        x[i] = (b > 127 ? b - 256 : b) / 64;
      }
      const bits = bytes[base + inputSize];
      const y = [];
      for (let k = 0; k < outputSize; k++) y.push(bits & (1 << k) ? 1 : 0);
      samples[n] = {
        x, y,
        flags: bytes[base + inputSize + 1],
        dtMs: bytes[base + inputSize + 2] | (bytes[base + inputSize + 3] << 8),
      };
    }
    return samples;
  }

  // How many distinct frames a decoded sample set really contains.
  // A healthy driving export is ~all unique; da's first export had 2
  // unique frames in 4241 samples (frozen capture). Trainer refuses to
  // bake from a frozen file.
  function uniqueFrameCount(samples) {
    const seen = new Set();
    for (const s of samples) {
      let h = 2166136261 >>> 0;
      for (let i = 0; i < s.x.length; i++) {
        h ^= Math.round(s.x[i] * 64) & 0xff;
        h = Math.imul(h, 16777619) >>> 0;
      }
      seen.add(h);
    }
    return seen.size;
  }

  const api = { FORMAT, VERSION, ENCODING, KEYS, FLAGS, DEFAULT_CAP, DEFAULT_INTERVAL_MS, createRecorder, decodeDrivingData, uniqueFrameCount };
  root.SmashDrivingData = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
