// Key gate (da bug report, 2026-12-24): with Learn-from-me pressed,
// dying in a match made the extension press a key by itself (respawn /
// match start). In learn / always-learn / spectator modes the extension
// must send ZERO synthetic key presses — observe and record only.
//
// This is the final gate on every bot key set, same idea as the
// anti-rotate watchdog: no matter which layer asked (brain, hunter,
// exploration, unstick, watchdog recovery, auto-loop), keydowns only
// pass in autopilot ('drive') mode. Releasing keys (empty wanted set ->
// keyups) is always allowed so a key can never stay stuck after a mode
// switch. Blocked attempts are reported so content.js can log them.
//
// Pure + shared between extension and Node tests.
(function (root) {
  'use strict';

  // wanted: Set of key indexes. mode: 'idle' | 'learn' | 'drive'.
  // Returns {allowed: Set, blocked: [indexes]}.
  function filterWanted(wanted, mode) {
    const want = wanted || new Set();
    if (mode === 'drive') return { allowed: new Set(want), blocked: [] };
    return { allowed: new Set(), blocked: [...want] };
  }

  const api = { filterWanted };
  root.SmashKeyGate = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
