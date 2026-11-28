// [3.0] Scavenging: controller rumble from ONE effect table in data (data/rumble.json): shot, hit, melee, damage, land,
// pickup, exhausted, crash, engine. Pure logic (navigator injected): tools/tests/rumble30.mjs.
//   play(name, { scale, weapon, suppressed })  one named effect; per_weapon / suppressed_mult for 'shot'
//   raw(strength, ms)                           the 2.8 input.rumble(strength, ms) signature, routed through here
//   engine(speed01)                             continuous truck rumble, by_speed lerp, rate-limited by min_gap_ms
// Feature detection: navigator.getGamepads()[i].vibrationActuator.playEffect('dual-rumble', ...). Missing = no-op.
// iPad Safari: always a no-op (WebKit bug 263022: the actuator is missing / does nothing there), silent: no throw, no
// console output, no toast. playEffect returns a promise that rejects on some browsers (pad asleep, headless, Safari):
// it always gets .catch(() => {}) so there is never an unhandled rejection (QA finding F1).
// Native GameController hook (future iPad app): register a bridge and every effect goes there instead, by NAME plus the
// table values, so the native side can map names to CHHapticPattern / GCController haptics:
//   Rumble.setNativeBridge(fn)   fn({ effect, strong, weak, ms, scale }) -> true when handled
//   or a WKWebView message handler named `siegeRumble` (window.webkit.messageHandlers.siegeRumble.postMessage(sameObject))
// The bridge works on iPad too (it does not go through the Gamepad API). settings.vibration still gates everything.

let NATIVE = null;
export function isIPadSafari(nav = globalThis.navigator) {
  if (!nav) return false;
  const ua = nav.userAgent || '';
  const ios = /iPad|iPhone|iPod/.test(ua) || (nav.platform === 'MacIntel' && (nav.maxTouchPoints || 0) > 1);
  return ios; // every iOS / iPadOS browser is WebKit, so all of them share the bug
}

export class Rumble {
  static setNativeBridge(fn) { NATIVE = typeof fn === 'function' ? fn : null; }
  /** table: data/rumble.json; getPad(): the active Gamepad or null; enabled(): settings.vibration */
  constructor(table, { getPad = () => null, enabled = () => true, nav = globalThis.navigator, win = globalThis, now = () => (globalThis.performance?.now?.() ?? Date.now()) } = {}) {
    Object.assign(this, { table, getPad, enabled, nav, win, now });
    this.fx = table?.effects || {};
    this.iPadSafari = isIPadSafari(nav);
    this.last = {}; this.lastAny = -Infinity; this.mute = false;
    this.stats = { sent: 0, native: 0, dropped: 0, unsupported: 0 };
  }
  _native() { return NATIVE || (this.win?.webkit?.messageHandlers?.siegeRumble ? (m => { this.win.webkit.messageHandlers.siegeRumble.postMessage(m); return true; }) : null); }
  /** Can the Gamepad API rumble here at all? */
  supported(pad = this.getPad()) { return !this.iPadSafari && !!pad && typeof pad.vibrationActuator?.playEffect === 'function'; }
  _send(effect, strong, weak, ms, scale = 1, gap = 0) {
    if (this.mute || !this.enabled()) return false;
    const t = this.now(), G = this.table?.global_gap_ms ?? 130;
    if (t - this.lastAny < G || t - (this.last[effect] ?? -Infinity) < gap) { this.stats.dropped++; return false; }
    const clamp = v => Math.max(0, Math.min(1, v));
    const msg = { effect, strong: clamp(strong * scale), weak: clamp(weak * scale), ms: Math.max(1, Math.round(ms)), scale };
    const nat = this._native();
    if (nat) { try { if (nat(msg) !== false) { this.lastAny = this.last[effect] = t; this.stats.native++; return true; } } catch { return false; } }
    const pad = this.getPad();
    if (!this.supported(pad)) { this.stats.unsupported++; return false; }
    try {
      const p = pad.vibrationActuator.playEffect('dual-rumble', { startDelay: 0, duration: msg.ms, strongMagnitude: msg.strong, weakMagnitude: msg.weak });
      if (p && typeof p.catch === 'function') p.catch(() => {}); // F1: rejects on Safari / headless / sleeping pads
    } catch { return false; }
    this.lastAny = this.last[effect] = t; this.stats.sent++;
    return true;
  }
  play(name, { scale = 1, weapon = null, suppressed = false } = {}) {
    const e = this.fx[name]; if (!e) return false;
    let k = scale;
    if (weapon && e.per_weapon) k *= e.per_weapon[weapon] ?? 1;
    if (suppressed && e.suppressed_mult) k *= e.suppressed_mult;
    return this._send(name, e.strong ?? 0, e.weak ?? 0, e.ms ?? 50, k, e.min_gap_ms ?? 0);
  }
  /** The 2.8 input.rumble(strength, ms) call sites (vehicle impact etc.): weak = 0.6 x strong, like 2.8. */
  raw(strength = 0.25, ms = 90) { return this._send('raw', strength, strength * 0.6, ms, 1, 0); }
  engine(speed01) {
    const e = this.fx.engine; if (!e) return false;
    const s = Math.max(0, Math.min(1, speed01)), B = e.by_speed || {}, L = (a, d) => (a ? a[0] + (a[1] - a[0]) * s : d);
    return this._send('engine', L(B.strong, e.strong ?? 0), L(B.weak, e.weak ?? 0), e.ms ?? 120, 1, e.min_gap_ms ?? 110);
  }
}
