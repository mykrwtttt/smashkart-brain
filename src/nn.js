// Tiny multi-label MLP, no dependencies. Input -> hidden (tanh) -> 6 key outputs (sigmoid).
// Works in the content script (global SmashBrainNN) and in Node tests (module.exports).
(function (root) {
  'use strict';

  function rand(scale) { return (Math.random() * 2 - 1) * scale; }

  class Brain {
    constructor(inputSize, hiddenSize, outputSize) {
      this.inputSize = inputSize;
      this.hiddenSize = hiddenSize;
      this.outputSize = outputSize;
      const s1 = Math.sqrt(2 / inputSize);
      const s2 = Math.sqrt(2 / hiddenSize);
      this.w1 = new Float32Array(inputSize * hiddenSize);
      this.b1 = new Float32Array(hiddenSize);
      this.w2 = new Float32Array(hiddenSize * outputSize);
      this.b2 = new Float32Array(outputSize);
      for (let i = 0; i < this.w1.length; i++) this.w1[i] = rand(s1);
      for (let i = 0; i < this.w2.length; i++) this.w2[i] = rand(s2);
      // Space / Shift are rare in human play; weight their positive examples up
      // so the net does not learn "never shoot" as the safest answer.
      this.posWeight = [1, 1.4, 1.4, 1.4, 6, 3].slice(0, outputSize);
      this.trainedSteps = 0;
      // Momentum velocities: same lessons, noticeably faster convergence.
      this.vW1 = new Float32Array(this.w1.length);
      this.vB1 = new Float32Array(hiddenSize);
      this.vW2 = new Float32Array(this.w2.length);
      this.vB2 = new Float32Array(outputSize);
    }

    forward(x) {
      const { inputSize: I, hiddenSize: H, outputSize: O, w1, b1, w2, b2 } = this;
      const h = new Float32Array(H);
      for (let j = 0; j < H; j++) {
        let sum = b1[j];
        for (let i = 0; i < I; i++) sum += x[i] * w1[i * H + j];
        h[j] = Math.tanh(sum);
      }
      const out = new Float32Array(O);
      for (let k = 0; k < O; k++) {
        let sum = b2[k];
        for (let j = 0; j < H; j++) sum += h[j] * w2[j * O + k];
        out[k] = 1 / (1 + Math.exp(-sum));
      }
      return { h, out };
    }

    predict(x) { return this.forward(x).out; }

    // One SGD step on one (frame, keys) sample. Returns {loss, correct, total}.
    trainOne(x, y, lr) {
      const { inputSize: I, hiddenSize: H, outputSize: O, w1, b1, w2, b2 } = this;
      const { h, out } = this.forward(x);
      const dOut = new Float32Array(O);
      let loss = 0, correct = 0;
      for (let k = 0; k < O; k++) {
        const p = Math.min(0.999, Math.max(0.001, out[k]));
        const w = y[k] ? (this.posWeight[k] || 1) : 1;
        loss += -w * (y[k] * Math.log(p) + (1 - y[k]) * Math.log(1 - p));
        if ((p > 0.5) === !!y[k]) correct++;
        dOut[k] = w * (out[k] - y[k]); // d(BCE)/d(logit), weighted
      }
      const MOMENTUM = 0.85;
      const step = (weights, velocity, idx, grad) => {
        velocity[idx] = MOMENTUM * velocity[idx] - lr * grad;
        weights[idx] += velocity[idx];
      };
      const dH = new Float32Array(H);
      for (let j = 0; j < H; j++) {
        let sum = 0;
        for (let k = 0; k < O; k++) {
          sum += dOut[k] * w2[j * O + k];
          step(w2, this.vW2, j * O + k, dOut[k] * h[j]);
        }
        dH[j] = sum * (1 - h[j] * h[j]);
      }
      for (let k = 0; k < O; k++) step(b2, this.vB2, k, dOut[k]);
      for (let i = 0; i < I; i++) {
        if (x[i] === 0) continue;
        const base = i * H;
        for (let j = 0; j < H; j++) step(w1, this.vW1, base + j, dH[j] * x[i]);
      }
      for (let j = 0; j < H; j++) step(b1, this.vB1, j, dH[j]);
      this.trainedSteps++;
      return { loss: loss / O, correct, total: O };
    }

    // Self-cleaning (da: jo useless/wrong seekha, khud saaf kare):
    // unlearn a penalised behaviour (spinning, wall-stuck) by training
    // the opposite on the frames where it happened — bad keys off,
    // forward on. (Pure negative gradient vanishes on saturated
    // sigmoids; flipped-target training actually moves the behaviour.)
    unlearn(x, badY, lr) {
      const target = badY.map((v, k) => (k === 0 ? 1 : v ? 0 : v));
      const capped = Math.min(lr || 0.03, 0.06);
      this.trainOne(x, target, capped);
      this.trainOne(x, target, capped);
    }

    // Prune connections too small to matter + gentle weight decay, so
    // stale/useless wiring fades instead of accumulating. Returns the
    // number of weights pruned to zero.
    selfClean(threshold = 0.004, decay = 0.999) {
      let pruned = 0;
      for (const arr of [this.w1, this.w2]) {
        for (let i = 0; i < arr.length; i++) {
          arr[i] *= decay;
          if (arr[i] !== 0 && Math.abs(arr[i]) < threshold) { arr[i] = 0; pruned++; }
        }
      }
      return pruned;
    }

    toJSON() {
      const round = (a) => Array.from(a, (v) => Math.round(v * 10000) / 10000);
      return {
        v: 1,
        inputSize: this.inputSize, hiddenSize: this.hiddenSize, outputSize: this.outputSize,
        w1: round(this.w1), b1: round(this.b1), w2: round(this.w2), b2: round(this.b2),
        trainedSteps: this.trainedSteps,
      };
    }

    static fromJSON(data) {
      if (!data || data.v !== 1) throw new Error('unknown brain format');
      const brain = new Brain(data.inputSize, data.hiddenSize, data.outputSize);
      brain.w1 = Float32Array.from(data.w1);
      brain.b1 = Float32Array.from(data.b1);
      brain.w2 = Float32Array.from(data.w2);
      brain.b2 = Float32Array.from(data.b2);
      brain.trainedSteps = data.trainedSteps || 0;
      if (brain.w1.length !== brain.inputSize * brain.hiddenSize) throw new Error('brain size mismatch');
      return brain;
    }
  }

  // Grow a brain: more input channels (gray -> gray+colour+motion) and more
  // hidden units, keeping everything it already learned. New weights start
  // at zero so predictions are unchanged on day one; they learn from there.
  Brain.expand = function (old, channels, newHidden) {
    const frameSize = old.inputSize; // old input was a single channel
    const brain = new Brain(frameSize * channels, newHidden, old.outputSize);
    brain.w1.fill(0); brain.b1.fill(0); brain.w2.fill(0);
    for (let i = 0; i < frameSize; i++) {
      for (let j = 0; j < old.hiddenSize; j++) {
        brain.w1[i * newHidden + j] = old.w1[i * old.hiddenSize + j];
      }
    }
    for (let j = 0; j < old.hiddenSize; j++) {
      brain.b1[j] = old.b1[j];
      for (let k = 0; k < old.outputSize; k++) {
        brain.w2[j * old.outputSize + k] = old.w2[j * old.outputSize + k];
      }
    }
    brain.b2.set(old.b2);
    brain.trainedSteps = old.trainedSteps;
    return brain;
  };

  // ---- shareable save-file codec for the replay buffer ----
  // Each sample: inputSize int8-quantized frame values + 1 byte of key bits.
  // Base64 keeps the .json save file small enough to send anywhere.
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
  function encodeReplay(replay, inputSize, outputSize) {
    const stride = inputSize + 1;
    const bytes = new Uint8Array(replay.length * stride);
    replay.forEach((sample, n) => {
      const base = n * stride;
      for (let i = 0; i < inputSize; i++) {
        const q = Math.max(-128, Math.min(127, Math.round(sample.x[i] * 64)));
        bytes[base + i] = q & 0xff;
      }
      let bits = 0;
      for (let k = 0; k < outputSize; k++) if (sample.y[k]) bits |= (1 << k);
      bytes[base + inputSize] = bits;
    });
    return { count: replay.length, inputSize, outputSize, data: bytesToBase64(bytes) };
  }
  function decodeReplay(packed) {
    if (!packed || !packed.count) return [];
    const { count, inputSize, outputSize } = packed;
    const stride = inputSize + 1;
    const bytes = base64ToBytes(packed.data);
    if (bytes.length < count * stride) throw new Error('save file replay is truncated');
    const replay = [];
    for (let n = 0; n < count; n++) {
      const base = n * stride;
      const x = new Array(inputSize);
      for (let i = 0; i < inputSize; i++) {
        const q = bytes[base + i] > 127 ? bytes[base + i] - 256 : bytes[base + i];
        x[i] = q / 64;
      }
      const bits = bytes[base + inputSize];
      const y = [];
      for (let k = 0; k < outputSize; k++) y.push(bits & (1 << k) ? 1 : 0);
      replay.push({ x, y });
    }
    return replay;
  }

  root.SmashBrainNN = { Brain, encodeReplay, decodeReplay };
  if (typeof module !== 'undefined' && module.exports) module.exports = { Brain, encodeReplay, decodeReplay };
})(typeof window !== 'undefined' ? window : globalThis);
