// Private-lobby autostart hook (v0.9.0).
//
// GitHub Actions private-lobby bots open da's OWN private room link with
// a hash like:
//   https://smashkarts.io/link/?...&room=in640425&...#autopilot=1&bot=3&gen=1
// and the extension starts autopilot by itself (no side panel on a
// headless runner). Safety gate: autostart is allowed ONLY when the URL
// is smashkarts.io AND carries a private room code (?room=...). No room
// code = no autostart, ever — this can never auto-drive a public lobby.
// Optional &genome=<base64url JSON> gives this bot its generation genome.
(function (root) {
  'use strict';

  function decodeGenome(s) {
    if (!s) return null;
    try {
      const b64 = s.replace(/-/g, '+').replace(/_/g, '/');
      const json = typeof Buffer !== 'undefined'
        ? Buffer.from(b64, 'base64').toString('utf8')
        : decodeURIComponent(escape(atob(b64)));
      const g = JSON.parse(json);
      return g && typeof g === 'object' ? (g.genome || g) : null;
    } catch (e) { return null; }
  }
  function encodeGenome(g) {
    const json = JSON.stringify(g);
    const b64 = typeof Buffer !== 'undefined'
      ? Buffer.from(json, 'utf8').toString('base64')
      : btoa(unescape(encodeURIComponent(json)));
    return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  // hash: location.hash, search: location.search, hostname: location.hostname
  function parseAutostart(hash, search, hostname) {
    const out = { autopilot: false, allowed: false, botId: null,
                  generation: null, genome: null, room: '', reason: '' };
    let h, q;
    try {
      h = new URLSearchParams(String(hash || '').replace(/^#/, ''));
      q = new URLSearchParams(String(search || '').replace(/^\?/, ''));
    } catch (e) { out.reason = 'bad url params'; return out; }
    if (h.get('bot')) out.botId = String(h.get('bot'));
    if (h.get('gen') != null && Number.isFinite(+h.get('gen'))) out.generation = +h.get('gen');
    out.genome = decodeGenome(h.get('genome'));
    out.room = q.get('room') || h.get('room') || '';
    out.autopilot = h.get('autopilot') === '1';
    if (!out.autopilot) { out.reason = 'autopilot not requested'; return out; }
    const host = String(hostname || '');
    if (host !== 'smashkarts.io' && !host.endsWith('.smashkarts.io')) {
      out.reason = 'not smashkarts.io — autostart refused';
      return out;
    }
    if (!out.room) {
      out.reason = 'no private room code (?room=) — autostart refused (public lobby safety)';
      return out;
    }
    out.allowed = true;
    out.reason = 'private room ' + out.room;
    return out;
  }

  const api = { parseAutostart, encodeGenome, decodeGenome };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.SmashAutostart = api;
})(typeof window !== 'undefined' ? window : globalThis);
