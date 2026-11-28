// Unified input: Xbox controller (Gamepad API, standard mapping) first, then keyboard/mouse and touch.
// Each frame call poll(dt) -> state { moveX, moveY, lookX, lookY (radians), aim, fire, sprint, pressed:Set }.
// Actions in `pressed` are one-shot: reload, crouch, leanL, leanR, scope, silencer, view, help, sens.

export const GP = { A: 0, B: 1, X: 2, Y: 3, LB: 4, RB: 5, LT: 6, RT: 7, VIEW: 8, MENU: 9, LS: 10, RS: 11, UP: 12, DOWN: 13, LEFT: 14, RIGHT: 15 };

// Gamepad button -> one-shot action (A intentionally unused, no jump in this game).
const GP_ACTIONS = {
  [GP.B]: 'crouch', [GP.X]: 'reload', [GP.LS]: 'leanL', [GP.RS]: 'leanR',
  [GP.Y]: 'scope', [GP.UP]: 'silencer', [GP.LEFT]: 'silencer', [GP.RIGHT]: 'scope',
  [GP.DOWN]: 'sens', [GP.VIEW]: 'view', [GP.MENU]: 'help',
};
const KEY_ACTIONS = {
  KeyR: 'reload', KeyC: 'crouch', ControlLeft: 'crouch', KeyQ: 'leanL', KeyE: 'leanR',
  Digit1: 'scope', Digit2: 'silencer', KeyV: 'view', KeyH: 'help', Escape: 'helpClose', Digit3: 'sens',
};

export class Input {
  constructor(tuning, settings) {
    this.t = tuning.look;
    this.settings = settings; // { sensIndex, mouseSens, touchSens, invertY }
    this.keys = new Set();
    this.mouse = { dx: 0, dy: 0, fire: false, aim: false };
    this.touch = { moveX: 0, moveY: 0, dx: 0, dy: 0, fire: false, aim: false };
    this.queued = new Set();
    this.prevButtons = [];
    this.gamepadIndex = null;
    this.gamepadId = '';
    this.lastSource = 'none'; // 'gamepad' | 'keyboard' | 'touch'
    this.onSourceChange = null;
    this.onGamepad = null;
    this.enabled = true;

    addEventListener('keydown', e => {
      if (e.repeat) return;
      this.keys.add(e.code);
      if (KEY_ACTIONS[e.code]) this.queued.add(KEY_ACTIONS[e.code]);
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
      if (e.button === 0) this.mouse.fire = true;
      if (e.button === 2) this.mouse.aim = true;
      this.setSource('keyboard');
    });
    addEventListener('mouseup', e => {
      if (e.button === 0) this.mouse.fire = false;
      if (e.button === 2) this.mouse.aim = false;
    });
    addEventListener('contextmenu', e => e.preventDefault());
    addEventListener('gamepadconnected', e => this.useGamepad(e.gamepad));
    addEventListener('gamepaddisconnected', e => {
      if (e.gamepad.index === this.gamepadIndex) { this.gamepadIndex = null; this.onGamepad?.(null); }
    });
  }

  useGamepad(gp) {
    if (this.gamepadIndex === gp.index) return;
    this.gamepadIndex = gp.index;
    this.gamepadId = gp.id;
    this.prevButtons = gp.buttons.map(b => b.pressed); // don't fire actions for the wake-up press
    this.onGamepad?.(gp);
  }

  setSource(s) {
    if (this.lastSource !== s) { this.lastSource = s; this.onSourceChange?.(s); }
  }

  sensMult() { return this.t.sensitivity_steps[this.settings.sensIndex] ?? 1; }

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
    const b = i => gp.buttons[i] || { pressed: false, value: 0 };
    const val = i => Math.max(b(i).value || 0, b(i).pressed ? 1 : 0);
    const out = { pressed: new Set(), any: false };
    gp.buttons.forEach((btn, i) => {
      const was = this.prevButtons[i];
      const now = btn.pressed;
      if (now && !was && GP_ACTIONS[i]) out.pressed.add(GP_ACTIONS[i]);
      if (now) out.any = true;
      this.prevButtons[i] = now;
    });
    const [mx, my] = this.deadzone2(gp.axes[0] || 0, gp.axes[1] || 0);
    const [lx, ly, ln] = this.deadzone2(gp.axes[2] || 0, gp.axes[3] || 0);
    const curve = ln > 0 ? Math.pow(ln, this.t.gamepad_curve_exponent) / ln : 0; // exponential response
    out.moveX = mx; out.moveY = -my;
    out.lookX = lx * curve; out.lookY = ly * curve;
    out.aim = val(GP.LT) > this.t.trigger_threshold;
    out.fire = val(GP.RT) > this.t.trigger_threshold;
    if (Math.abs(mx) + Math.abs(my) + Math.abs(lx) + Math.abs(ly) > 0 || out.aim || out.fire) out.any = true;
    out.gp = gp;
    return out;
  }

  /** Returns merged input for this frame. lookX/lookY are radians to apply this frame (+X = turn right, +Y = look down). */
  poll(dt) {
    const s = { moveX: 0, moveY: 0, lookX: 0, lookY: 0, aim: false, fire: false, sprint: false, pressed: new Set(this.queued), lookMult: 1 };
    this.queued.clear();
    const sens = this.sensMult();
    const inv = this.settings.invertY ? -1 : 1;

    // Keyboard / mouse
    const k = c => this.keys.has(c);
    s.moveX += (k('KeyD') ? 1 : 0) - (k('KeyA') ? 1 : 0);
    s.moveY += (k('KeyW') ? 1 : 0) - (k('KeyS') ? 1 : 0);
    s.sprint = k('ShiftLeft') || k('ShiftRight');
    const mr = this.t.mouse_rad_per_px * this.settings.mouseSens;
    s.lookX += this.mouse.dx * mr; s.lookY += this.mouse.dy * mr * inv;
    this.mouse.dx = this.mouse.dy = 0;
    s.fire ||= this.mouse.fire; s.aim ||= this.mouse.aim;

    // Touch
    const tr = this.t.touch_rad_per_px * this.settings.touchSens;
    s.moveX += this.touch.moveX; s.moveY += this.touch.moveY;
    s.lookX += this.touch.dx * tr; s.lookY += this.touch.dy * tr * inv;
    this.touch.dx = this.touch.dy = 0;
    s.fire ||= this.touch.fire; s.aim ||= this.touch.aim;

    // Gamepad (rate-based look)
    const g = this.readGamepad();
    s.gamepad = !!g;
    if (g) {
      if (g.any) this.setSource('gamepad');
      s.moveX += g.moveX; s.moveY += g.moveY;
      s.gpLookX = g.lookX * this.t.gamepad_yaw_deg_s * sens * (Math.PI / 180) * dt;
      s.gpLookY = g.lookY * this.t.gamepad_pitch_deg_s * sens * (Math.PI / 180) * dt * inv;
      s.fire ||= g.fire; s.aim ||= g.aim;
      for (const a of g.pressed) s.pressed.add(a);
    }
    const m = Math.hypot(s.moveX, s.moveY);
    if (m > 1) { s.moveX /= m; s.moveY /= m; }
    if (!this.enabled) { s.fire = false; s.moveX = s.moveY = s.lookX = s.lookY = 0; s.gpLookX = s.gpLookY = 0; }
    return s;
  }

  rumble(strength = 0.25, ms = 40) {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const gp = this.gamepadIndex != null ? pads[this.gamepadIndex] : null;
    try { gp?.vibrationActuator?.playEffect?.('dual-rumble', { duration: ms, strongMagnitude: strength, weakMagnitude: strength * 0.6 }); } catch {}
  }
}
