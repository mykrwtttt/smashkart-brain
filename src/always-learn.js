// Always-learn state machine (da's idea, 2026-12-24): learn from every
// game he plays from now on, without pressing Learn-from-me each match.
//
// Previous games cannot be recovered: smashkarts.io exposes no replay or
// match-history (checked public pages/UI 2026-12-24; only aggregate stats,
// and third-party trackers that record going forward). So this records
// FORWARD: toggle ON once, and every live match he drives is captured
// into the same driving-data buffer (src/driving-data.js) for export.
//
// Pure + shared between extension and Node tests. content.js computes a
// `live` boolean per frame (frames flowing + HUD present + da driving);
// this machine debounces it so menus pause recording and brief HUD
// flicker (respawn, popup) does not split a match:
//   live sustained >= startMs  -> recording, matches++
//   not-live sustained >= endMs -> paused (match over / menu)
// It never records on its own — content.js only feeds it da's own keys,
// never autopilot keys, so the bot cannot teach itself its own mistakes.
(function (root) {
  'use strict';

  const DEFAULT_START_MS = 800;  // live this long = really in a match
  const DEFAULT_END_MS = 3000;   // not-live this long = menu / match over

  function createAlwaysLearn(opts) {
    const o = opts || {};
    const startMs = o.startMs == null ? DEFAULT_START_MS : o.startMs;
    const endMs = o.endMs == null ? DEFAULT_END_MS : o.endMs;
    let enabled = !!o.enabled;
    let recording = false;
    let liveSince = null, deadSince = null;
    let matches = 0, recordedMs = 0, lastTickAt = null;

    // Returns {recording, started, ended} — started/ended true only on
    // the tick where a match begins/ends, so caller can log once.
    function update(live, nowMs) {
      const now = nowMs == null ? Date.now() : nowMs;
      let started = false, ended = false;
      if (recording && lastTickAt !== null) recordedMs += Math.max(0, now - lastTickAt);
      lastTickAt = now;
      if (!enabled) {
        if (recording) { recording = false; ended = true; }
        liveSince = deadSince = null;
        return { recording, started, ended };
      }
      if (live) {
        deadSince = null;
        if (!recording) {
          if (liveSince === null) liveSince = now;
          if (now - liveSince >= startMs) {
            recording = true; started = true; matches++; liveSince = null;
          }
        }
      } else {
        liveSince = null;
        if (recording) {
          if (deadSince === null) deadSince = now;
          if (now - deadSince >= endMs) {
            recording = false; ended = true; deadSince = null;
          }
        }
      }
      return { recording, started, ended };
    }

    return {
      update,
      setEnabled(v) {
        enabled = !!v;
        if (!enabled) { recording = false; liveSince = deadSince = null; }
      },
      get enabled() { return enabled; },
      get recording() { return recording; },
      get matches() { return matches; },
      get recordedMinutes() { return Math.round(recordedMs / 6000) / 10; },
      reset() { recording = false; liveSince = deadSince = null; matches = 0; recordedMs = 0; lastTickAt = null; },
    };
  }

  // Is this frame a live match da is driving? Frames flowing (std),
  // HUD present (health strip or weapon icon), and da actually on the
  // keys recently. Menus fail the HUD+keys test; autopilot frames are
  // excluded by the caller (mode check), not here.
  function isLiveMatch(sig) {
    if (!sig || !(sig.std > 5)) return false;
    const hud = sig.hud || {};
    const hudPresent = hud.healthRed > 0.04 || hud.weaponVar > 6;
    return hudPresent && !!sig.humanActive;
  }

  const api = { createAlwaysLearn, isLiveMatch, DEFAULT_START_MS, DEFAULT_END_MS };
  root.SmashAlwaysLearn = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
