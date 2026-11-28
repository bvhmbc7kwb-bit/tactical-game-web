// Action list, default controller bindings, and persisted settings (localStorage).
// Gamepad button indices follow the W3C "standard" mapping that Safari exposes for Xbox controllers.

export const BUTTON_NAMES = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'View', 'Menu', 'LS click', 'RS click', 'D-pad ↑', 'D-pad ↓', 'D-pad ←', 'D-pad →', 'Guide'];
export const BUTTON_COUNT = BUTTON_NAMES.length;
export const MENU_BUTTON = 9;   // reserved: always opens/closes the menu so you can never lock yourself out
export const TRIGGERS = [6, 7];

// mode: 'hold' = fixed hold (fire); 'tap' = one-shot on press (reload, view);
// MODEABLE actions are 'hold' or 'toggle' per the user's setting (settings.modes).
export const ACTIONS = [
  { id: 'fire',     label: 'Fire',                 mode: 'hold', def: 7,  key: 'Left click' },
  { id: 'aim',      label: 'Aim (ADS)',            mode: 'hold', def: 6,  key: 'Right click' },
  { id: 'sprint',   label: 'Sprint',               mode: 'hold', def: 4,  key: 'Shift' },
  { id: 'crouch',   label: 'Crouch',               mode: 'tap',  def: 1,  key: 'C' },
  { id: 'reload',   label: 'Reload',               mode: 'tap',  def: 2,  key: 'R' },
  { id: 'leanL',    label: 'Lean left',            mode: 'tap',  def: 10, key: 'Q' },
  { id: 'leanR',    label: 'Lean right',           mode: 'tap',  def: 11, key: 'E' },
  { id: 'view',     label: '3rd-person inspect',   mode: 'tap',  def: 8,  key: 'V' },
];

export const MODEABLE = ['aim', 'sprint', 'crouch', 'leanL', 'leanR'];
export const DEFAULT_MODES = { aim: 'hold', sprint: 'hold', crouch: 'toggle', leanL: 'toggle', leanR: 'toggle' };
export const TOGGLES = [ // on/off switches shown in the menu (not controller-bound)
  { key: 'scopeOn',   label: '2x scope',          section: 'att', def: true },
  { key: 'silencerOn', label: 'Suppressor',       section: 'att', def: false },
  { key: 'vibration', label: 'Controller vibration', section: 'opt', def: false },
  { key: 'invertY',   label: 'Invert look Y',     section: 'opt', def: false },
];

export const SLIDERS = [
  { key: 'sensX',   label: 'Look sensitivity X (turn)', min: 0.25, max: 3, step: 0.05, def: 1 },
  { key: 'sensY',   label: 'Look sensitivity Y (up/down)', min: 0.25, max: 3, step: 0.05, def: 1 },
  { key: 'adsMult', label: 'ADS sensitivity multiplier', min: 0.3, max: 1.5, step: 0.05, def: 1 },
];

const KEY = 'tactical-game-web-settings-v2'; // same key as web-2.0 so saved bindings/sensitivity carry over; new fields are optional

export class Settings {
  constructor() {
    this.listeners = [];
    this.resetAll(false);
    try {
      const s = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (s && typeof s === 'object') {
        for (const sl of SLIDERS) if (Number.isFinite(s[sl.key])) this[sl.key] = Math.min(sl.max, Math.max(sl.min, s[sl.key]));
        for (const t of TOGGLES) if (typeof s[t.key] === 'boolean') this[t.key] = s[t.key];
        if (s.modes) for (const id of MODEABLE) if (s.modes[id] === 'hold' || s.modes[id] === 'toggle') this.modes[id] = s.modes[id];
        if (s.bindings) for (const a of ACTIONS) {
          const v = s.bindings[a.id];
          if (v === null || (Number.isInteger(v) && v >= 0 && v < BUTTON_COUNT && v !== MENU_BUTTON)) this.bindings[a.id] = v;
        }
        this.dedupe();
      }
    } catch { /* ignore corrupt storage */ }
  }

  resetAll(notify = true) {
    this.bindings = Object.fromEntries(ACTIONS.map(a => [a.id, a.def]));
    for (const sl of SLIDERS) this[sl.key] = sl.def;
    for (const t of TOGGLES) this[t.key] = t.def;
    this.modes = { ...DEFAULT_MODES };
    if (notify) this.changed();
  }

  dedupe() { // a corrupt/edited save could bind one button twice; keep the first
    const seen = new Set();
    for (const a of ACTIONS) {
      const b = this.bindings[a.id];
      if (b == null) continue;
      if (seen.has(b)) this.bindings[a.id] = null; else seen.add(b);
    }
  }

  save() {
    try { localStorage.setItem(KEY, JSON.stringify({ bindings: this.bindings, sensX: this.sensX, sensY: this.sensY, adsMult: this.adsMult, modes: this.modes, ...Object.fromEntries(TOGGLES.map(t => [t.key, this[t.key]])) })); } catch { /* private mode */ }
  }
  changed() { this.save(); for (const f of this.listeners) f(); }
  onChange(f) { this.listeners.push(f); }

  label(actionId) { const b = this.bindings[actionId]; return b == null ? '—' : BUTTON_NAMES[b]; }
  actionOn(button) { return ACTIONS.find(a => this.bindings[a.id] === button); }

  /**
   * Bind `actionId` to `button`. If another action already uses it, the two swap
   * (the other action takes this action's old button, or becomes unbound if this one had none).
   * Returns { other, otherNow } describing any conflict resolution.
   */
  bind(actionId, button) {
    if (button === MENU_BUTTON) return { rejected: true };
    const old = this.bindings[actionId];
    const other = this.actionOn(button);
    let res = {};
    if (other && other.id !== actionId) {
      this.bindings[other.id] = old == null ? null : old;
      res = { other, otherNow: this.bindings[other.id] };
    }
    this.bindings[actionId] = button;
    this.changed();
    return res;
  }
  clear(actionId) { this.bindings[actionId] = null; this.changed(); }
  set(key, value) { this[key] = value; this.changed(); }
  setMode(id, mode) { this.modes[id] = mode; this.changed(); }
  isModeable(id) { return MODEABLE.includes(id); }
}
