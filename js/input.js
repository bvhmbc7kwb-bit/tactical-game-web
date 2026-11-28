// Unified input: Xbox controller (Gamepad API, standard mapping) with remappable bindings,
// plus keyboard/mouse and touch. Each frame call poll(dt) -> state.
//   moveX, moveY (-1..1), lookX/lookY (radians; mouse+touch deltas), gpLookX/gpLookY (radians this frame),
//   aim, fire, fireTap (a press that may be shorter than one frame), sprint (held),
//   pressed:Set of one-shot actions, pad:{down,strong,ly} for the menu.

import { ACTIONS, BUTTON_COUNT, MENU_BUTTON, TRIGGERS, MODEABLE, CONTINUOUS, groupOf } from './bindings.js';
const LEANS = ['leanL', 'leanR'];

const KEY_ACTIONS = { KeyR: 'reloadForce', KeyF: 'use', KeyV: 'view', KeyK: 'clearHoles', KeyL: 'flashlight', KeyJ: 'crafting', KeyH: 'menu', Escape: 'menuEsc',
  Digit1: 'weaponRifle', Digit2: 'weaponPistol', Numpad1: 'weaponRifle', Numpad2: 'weaponPistol' }; // web-2.6: 1 rifle, 2 pistol (wheel toggles)
const MENU_ONLY = new Set(['menu', 'menuEsc']);

export class Input {
  constructor(tuning, settings) {
    this.t = tuning.look;
    this.settings = settings;
    this.keys = new Set(); this.keyTaps = new Set(); this.extraKeys = {}; // [3.0] code -> action, set by js/scavenge.js
    this.mouse = { dx: 0, dy: 0, fire: false, aim: false };
    // touch aim/sprint/crouch/lean are latched on-screen toggles (always toggles, whatever the Hold/Toggle setting)
    this.touch = { moveX: 0, moveY: 0, dx: 0, dy: 0, fire: false, aim: false, sprint: false, crouch: false, leanL: false, leanR: false };
    this.rawPrev = {}; this.tog = {}; this.lastRumble = 0;
    this.aimPrev = false;      // resolved aim last frame (any source) - picks the context button's action on press
    this.ctxTarget = null;     // action the held context button is driving (latched on the press)
    this.suppress = {};        // raw input ignored until released (no stuck sprint/lean across ADS changes)
    this.onTouchSync = null;   // called when touch latches are cleared so the on-screen buttons update
    this.queued = new Set();
    this.queuedFire = false;
    this.prev = new Array(BUTTON_COUNT).fill(false);
    this.downAt = new Array(BUTTON_COUNT).fill(0);       // when each button went down (tap vs hold)
    this.holdFired = new Array(BUTTON_COUNT).fill(false); // hold threshold already crossed during this press
    this.gesture = { last: null };                        // last gesture event (debug / tests)
    this.gamepadIndex = null;
    this.gamepadId = '';
    this.lastSource = 'none'; // 'gamepad' | 'keyboard' | 'touch'
    this.onSourceChange = null;
    this.onGamepad = null;
    this.enabled = true;
    this.mode = 'foot';        // web-2.7: 'foot' | 'vehicle' - which binding group is live
    this.fDownAt = 0; this.fHoldFired = false; // keyboard F while driving: tap = exit, hold = reset

    addEventListener('keydown', e => {
      if (e.repeat) return;
      this.keys.add(e.code); this.keyTaps.add(e.code); // keyTaps: a press shorter than one frame still registers
      const ka = KEY_ACTIONS[e.code] || this.extraKeys[e.code]; if (ka) this.queued.add(ka); // [3.0] extraKeys: data/scavenge.json controls
      this.setSource('keyboard');
      if (['Space', 'ArrowUp', 'ArrowDown', 'Tab'].includes(e.code)) e.preventDefault();
    });
    addEventListener('keyup', e => this.keys.delete(e.code));
    addEventListener('blur', () => { this.keys.clear(); this.mouse.fire = this.mouse.aim = false; });
    addEventListener('mousemove', e => {
      if (document.pointerLockElement) { this.mouse.dx += e.movementX; this.mouse.dy += e.movementY; }
    });
    addEventListener('mousedown', e => {
      if (!document.pointerLockElement) return;
      if (e.button === 0) { this.mouse.fire = true; this.queuedFire = true; }
      if (e.button === 2) this.mouse.aim = true;
      this.setSource('keyboard');
    });
    addEventListener('mouseup', e => {
      if (e.button === 0) this.mouse.fire = false;
      if (e.button === 2) this.mouse.aim = false;
    });
    addEventListener('contextmenu', e => e.preventDefault());
    let wheelT = 0; // web-2.6: mouse wheel toggles rifle / pistol (one switch per wheel gesture)
    addEventListener('wheel', e => {
      if (!document.pointerLockElement || Math.abs(e.deltaY) < 1) return;
      const now = performance.now(); if (now - wheelT > 250) this.queued.add('switchWeapon'); wheelT = now;
      this.setSource('keyboard');
    }, { passive: true });
    addEventListener('gamepadconnected', e => this.useGamepad(e.gamepad));
    addEventListener('gamepaddisconnected', e => {
      if (e.gamepad.index === this.gamepadIndex) { this.gamepadIndex = null; this.onGamepad?.(null); }
    });
  }

  useGamepad(gp) {
    if (this.gamepadIndex === gp.index) return;
    this.gamepadIndex = gp.index;
    this.gamepadId = gp.id;
    this.prev = this.snapshotDown(gp); // don't fire actions for the wake-up press
    this.onGamepad?.(gp);
  }

  setSource(s) {
    if (this.lastSource !== s) { this.lastSource = s; this.onSourceChange?.(s); }
  }

  snapshotDown(gp) {
    return Array.from({ length: BUTTON_COUNT }, (_, i) => { const b = gp.buttons[i]; return !!b && (b.pressed || b.value > 0.5); });
  }

  deadzone2(x, y) {
    const dz = this.t.gamepad_deadzone;
    const m = Math.hypot(x, y);
    if (m < dz) return [0, 0, 0];
    const n = Math.min(1, (m - dz) / (1 - dz));
    return [(x / m) * n, (y / m) * n, n];
  }

  readGamepad() {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    if (this.gamepadIndex == null) {
      for (const p of pads) if (p && p.connected) { this.useGamepad(p); break; }
    }
    const gp = this.gamepadIndex != null ? pads[this.gamepadIndex] : null;
    if (!gp || !gp.connected) return null;
    const t = this.t;
    const down = new Array(BUTTON_COUNT).fill(false);   // gameplay state (light threshold on triggers, with hysteresis)
    const strong = new Array(BUTTON_COUNT).fill(false); // menu / rebind state (firm press)
    let anyBtn = false;
    for (let i = 0; i < BUTTON_COUNT; i++) {
      const b = gp.buttons[i];
      if (!b) continue;
      const v = Math.max(b.value || 0, b.pressed ? 1 : 0);
      const trig = TRIGGERS.includes(i);
      const on = trig ? t.trigger_threshold : 0.5, off = trig ? t.trigger_release : 0.4;
      down[i] = v >= on || (this.prev[i] && v > off);
      strong[i] = v >= 0.5;
      if (strong[i]) anyBtn = true;
    }
    const out = { pressed: new Set(), hold: {}, any: anyBtn, pad: { down, strong } };
    // ---- gesture layer (web-2.5): per button press / tap / hold events ----
    const now = performance.now(), thr = this.settings.holdMs || 260, B = this.settings.bindings;
    const ev = [], hasHold = new Set();
    const live = ACTIONS.filter(a => groupOf(a) === this.mode); // only the live group's bindings act (vehicle actions reuse on-foot buttons)
    for (const a of live) { const v = B[a.id]; if (v && v.g === 'hold') hasHold.add(v.b); }
    for (let i = 0; i < BUTTON_COUNT; i++) {
      const press = down[i] && !this.prev[i], release = !down[i] && this.prev[i];
      if (press) { this.downAt[i] = now; this.holdFired[i] = false; }
      const dur = now - this.downAt[i];
      const holdStart = (down[i] || release) && !this.holdFired[i] && dur >= thr; // [3.0] a release first seen past the threshold (a slow frame) is a late hold, not nothing
      if (holdStart) this.holdFired[i] = true;
      const tapEnd = release && !this.holdFired[i] && dur < thr;
      ev[i] = { press, release, holdStart, tapEnd };
    }
    // [3.0] gate: Melee (hip) and Lean right (ads) can share R3. The aim state at the moment of the press (aimPrev, as for the context button) picks one;
    // the gate only applies while the opposite-gated action sits on the same button, so a lone binding works everywhere as before.
    const gated = a => { const v = B[a.id]; return !!(a.gate && v && live.some(o => o !== a && o.gate && o.gate !== a.gate && B[o.id] && B[o.id].b === v.b)); };
    for (const a of live) {
      const v = B[a.id];
      if (!v) { out.hold[a.id] = false; continue; }
      if (gated(a) && (a.gate === 'hip' ? this.aimPrev : !this.aimPrev)) { out.hold[a.id] = false; continue; }
      const i = v.b, e = ev[i];
      let edge, active;
      if (v.g === 'hold') { edge = e.holdStart; active = down[i] && this.holdFired[i]; }
      else if (v.g === 'tap' && hasHold.has(i)) { edge = e.tapEnd; active = e.tapEnd; } // shares the button with a hold: decide on release
      else { edge = e.press; active = down[i]; }                                      // press (or a tap with no hold rival: instant)
      if (edge) this.gesture.last = { action: a.id, button: i, g: v.g, t: now };
      if (CONTINUOUS.has(a.id)) { out.hold[a.id] = active; if (a.id === 'fire' && edge) out.fireEdge = true; }
      else if (edge) out.pressed.add(a.id);
    }
    // Smart context button: hip action when not aiming, ADS action while aiming; latched for the whole press.
    const C = this.settings.context;
    if (C.on && C.button != null && this.mode === 'foot') {
      const cb = C.button;
      if (down[cb] && !this.prev[cb]) {
        this.ctxTarget = this.settings.contextAction(this.aimPrev);
        if (this.ctxTarget && !MODEABLE.includes(this.ctxTarget)) out.pressed.add(this.ctxTarget); // reload / view: one-shot
      }
      if (!down[cb]) this.ctxTarget = null;
      if (this.ctxTarget && MODEABLE.includes(this.ctxTarget)) out.hold[this.ctxTarget] = true;
    } else this.ctxTarget = null;
    out.ctx = this.ctxTarget;
    if (down[MENU_BUTTON] && !this.prev[MENU_BUTTON]) out.pressed.add('menu');
    this.prev = down;
    const [mx, my] = this.deadzone2(gp.axes[0] || 0, gp.axes[1] || 0);
    const [lx, ly, ln] = this.deadzone2(gp.axes[2] || 0, gp.axes[3] || 0);
    const curve = ln > 0 ? Math.pow(ln, t.gamepad_curve_exponent) / ln : 0; // exponential response
    out.moveX = mx; out.moveY = -my;
    out.lookX = lx * curve; out.lookY = ly * curve;
    out.pad.lx = gp.axes[0] || 0; out.pad.ly = gp.axes[1] || 0;
    if (this.mode === 'vehicle') { // analog drive inputs: trigger value when the action sits on LT / RT, else 0 / 1
      const val = id => { const v = B[id]; if (!v || !down[v.b]) return 0; const b = gp.buttons[v.b]; return TRIGGERS.includes(v.b) ? Math.min(1, Math.max(0.15, b.value || 0)) : 1; };
      out.drive = { throttle: val('vThrottle'), brake: val('vBrake'), steer: mx };
    }
    if (Math.abs(mx) + Math.abs(my) + Math.abs(lx) + Math.abs(ly) > 0) out.any = true;
    return out;
  }

  /** lookX/lookY are radians this frame (+X = turn right, +Y = look down). */
  poll(dt) {
    const S = this.settings;
    const s = { moveX: 0, moveY: 0, lookX: 0, lookY: 0, gpLookX: 0, gpLookY: 0, aim: false, fire: false, fireTap: false, sprint: false, pressed: new Set(this.queued), pad: null };
    this.queued.clear();
    const inv = S.invertY ? -1 : 1;

    // Keyboard / mouse
    const k = c => this.keys.has(c) || this.keyTaps.has(c);
    s.moveX += (k('KeyD') ? 1 : 0) - (k('KeyA') ? 1 : 0);
    s.moveY += (k('KeyW') ? 1 : 0) - (k('KeyS') ? 1 : 0);
    const raw = { sprint: k('ShiftLeft') || k('ShiftRight'), crouch: k('KeyC') || k('ControlLeft'), leanL: k('KeyQ'), leanR: k('KeyE'), aim: this.mouse.aim };
    const mr = this.t.mouse_rad_per_px;
    s.lookX += this.mouse.dx * mr * S.sensX; s.lookY += this.mouse.dy * mr * S.sensY * inv;
    this.mouse.dx = this.mouse.dy = 0;
    s.fire ||= this.mouse.fire;

    this.keyTaps.clear();

    // Touch
    const tr = this.t.touch_rad_per_px;
    s.moveX += this.touch.moveX; s.moveY += this.touch.moveY;
    s.lookX += this.touch.dx * tr * S.sensX; s.lookY += this.touch.dy * tr * S.sensY * inv;
    this.touch.dx = this.touch.dy = 0;
    s.fire ||= this.touch.fire;

    // A press that came and went between frames still counts as one tap
    if (this.queuedFire) { s.fireTap = true; this.queuedFire = false; }

    // Gamepad (rate-based look)
    const g = this.readGamepad();
    s.gamepad = !!g;
    if (g) {
      if (g.any) this.setSource('gamepad');
      s.pad = g.pad;
      s.moveX += g.moveX; s.moveY += g.moveY;
      s.gpLookX = g.lookX * this.t.gamepad_yaw_deg_s * S.sensX * (Math.PI / 180) * dt;
      s.gpLookY = g.lookY * this.t.gamepad_pitch_deg_s * S.sensY * (Math.PI / 180) * dt * inv;
      s.fire ||= !!g.hold.fire;
      for (const id of MODEABLE) raw[id] ||= !!g.hold[id];
      if (g.fireEdge) s.fireTap = true;
      for (const a of g.pressed) s.pressed.add(a);
    }
    // Hold vs Toggle per action (settings.modes). While the menu is open nothing flips, so menu presses (e.g. B = back) can't toggle crouch.
    // `aim` is resolved first so sprint/lean can react to ADS changes in the same frame.
    let aimOn = this.aimPrev;
    for (const id of MODEABLE) {
      if (id !== 'aim') {
        // Suppressed inputs count as released until the player lets go of them (prevents stuck sprint/lean).
        if (id === 'sprint' && aimOn) this.suppress.sprint = true; // sprint can't start or be toggled on while aiming
        if (this.suppress[id]) { if (!raw[id] && !(id === 'sprint' && aimOn)) this.suppress[id] = false; else raw[id] = false; }
      }
      const down = !!raw[id], edge = down && !this.rawPrev[id];
      this.rawPrev[id] = down;
      let active;
      if (this.settings.modes[id] === 'toggle') {
        if (edge && this.enabled) {
          this.tog[id] = !this.tog[id];
          if (this.tog[id] && id === 'leanL') this.tog.leanR = false;   // R6: leaning the other way replaces the lean
          if (this.tog[id] && id === 'leanR') this.tog.leanL = false;
        }
        active = !!this.tog[id];
      } else { this.tog[id] = false; active = down; }
      s[id] = active || !!this.touch[id];
      if (id === 'aim' && this.enabled) { // menu open: ADS state is frozen, so opening the menu never cancels a lean
        aimOn = s.aim;
        if (aimOn && !this.aimPrev) this.onAimStart();
        else if (!aimOn && this.aimPrev) this.onAimEnd(raw);
        this.aimPrev = aimOn;
      }
      if (id === 'sprint' && aimOn && this.touch.sprint) { this.touch.sprint = false; s.sprint = active; this.onTouchSync?.(); } // touch SPRINT can't latch during ADS
    }
    if (this.mode === 'vehicle') {
      // keyboard W/S/A/D (+ arrows), Space handbrake, G horn; F tap = exit, F hold = reset; touch stick = throttle/brake + steer
      const kb = (c1, c2) => (k(c1) || k(c2) ? 1 : 0);
      const d = g?.drive || { throttle: 0, brake: 0, steer: 0 };
      s.drive = {
        throttle: Math.min(1, d.throttle + kb('KeyW', 'ArrowUp') + Math.max(0, this.touch.moveY)),
        brake: Math.min(1, d.brake + kb('KeyS', 'ArrowDown') + Math.max(0, -this.touch.moveY)),
        steer: Math.max(-1, Math.min(1, d.steer + kb('KeyD', 'ArrowRight') - kb('KeyA', 'ArrowLeft') + this.touch.moveX)),
        handbrake: !!g?.hold?.vHandbrake || this.keys.has('Space'),
        horn: !!g?.hold?.vHorn || this.keys.has('KeyG'),
      };
      const fDown = this.keys.has('KeyF'), now = performance.now();
      if (fDown && !this.fWas) { this.fDownAt = now; this.fHoldFired = false; }
      if (fDown && !this.fHoldFired && now - this.fDownAt >= (S.holdMs || 260)) { this.fHoldFired = true; s.pressed.add('vReset'); }
      if (!fDown && this.fWas && !this.fHoldFired) s.pressed.add('vExit');
      this.fWas = fDown;
      s.pressed.delete('use'); // F is handled above while driving
      if (s.pressed.delete('view')) s.pressed.add('vCamera');
      if (s.pressed.delete('flashlight')) s.pressed.add('vLights'); // [3.0] L while driving = headlights
      if (s.pressed.delete('reload')) s.pressed.add('vExit'); // touch context button
    } else this.fWas = this.keys.has('KeyF');
    const m = Math.hypot(s.moveX, s.moveY);
    if (m > 1) { s.moveX /= m; s.moveY /= m; }
    if (!this.enabled) { // menu open: gameplay input is paused, only menu keys pass
      s.fire = s.aim = s.sprint = s.fireTap = false; s.crouch = s.leanL = s.leanR = false; s.moveX = s.moveY = s.lookX = s.lookY = s.gpLookX = s.gpLookY = 0;
      for (const a of [...s.pressed]) if (!MENU_ONLY.has(a)) s.pressed.delete(a);
    }
    return s;
  }

  /** web-2.7: switch the live binding group ('foot' | 'vehicle'). A key / button still held from the switch is ignored. */
  setMode(m) {
    if (this.mode === m) return;
    this.mode = m; this.fWas = this.keys.has('KeyF'); this.fHoldFired = true;
    this.holdFired.fill(true); // a press in progress can't turn into a tap / hold of the new group
    this.tog = {}; this.suppress = {}; this.ctxTarget = null;
  }
    /** Entering ADS stops sprint (toggle latch and touch latch cleared; a held sprint input must be re-pressed). */
  onAimStart() {
    this.tog.sprint = false; this.suppress.sprint = true;
    if (this.touch.sprint) { this.touch.sprint = false; this.onTouchSync?.(); }
  }
  /** Leaving ADS: optionally cancels both leans (setting "Un-aiming cancels lean"). Held lean inputs must be re-pressed. */
  onAimEnd(raw) {
    if (!this.settings.unaimCancelsLean) return;
    let touched = false;
    for (const id of LEANS) {
      this.tog[id] = false;
      if (raw[id]) this.suppress[id] = true;
      if (this.touch[id]) { this.touch[id] = false; touched = true; }
    }
    if (touched) this.onTouchSync?.();
  }
  /** Clear every latch (used by Reset and when the menu opens). */
  resetLatches() { this.tog = {}; this.suppress = {}; this.ctxTarget = null; }

  rumble(strength = 0.25, ms = 90) {
    if (!this.settings.vibration) return;
    const now = performance.now();
    if (now - this.lastRumble < 130) return; // never hammer the haptics engine at full-auto rates
    this.lastRumble = now;
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const gp = this.gamepadIndex != null ? pads[this.gamepadIndex] : null;
    try { gp?.vibrationActuator?.playEffect?.('dual-rumble', { duration: ms, strongMagnitude: strength, weakMagnitude: strength * 0.6 })?.catch?.(() => {}); } catch {} // [3.0] F1: the promise rejects on Safari / headless
  }
}
