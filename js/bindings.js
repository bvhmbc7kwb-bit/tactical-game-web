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
  { id: 'leanL',    label: 'Lean left',            mode: 'tap',  def: null, key: 'Q' }, // controller default: context button while aiming
  { id: 'leanR',    label: 'Lean right',           mode: 'tap',  def: 11, key: 'E' },
  { id: 'view',     label: '3rd-person inspect',   mode: 'tap',  def: 8,  key: 'V' },
  { id: 'clearHoles', label: 'Clear paper holes',   mode: 'tap',  def: 3,  key: 'K' },
];

export const MODEABLE = ['aim', 'sprint', 'crouch', 'leanL', 'leanR'];
export const DEFAULT_MODES = { aim: 'hold', sprint: 'hold', crouch: 'toggle', leanL: 'toggle', leanR: 'toggle' };
export const TOGGLES = [ // on/off switches shown in the menu (not controller-bound)
  { key: 'scopeOn',   label: '2x scope',          section: 'att', def: true },
  { key: 'silencerOn', label: 'Suppressor',       section: 'att', def: false },
  { key: 'vibration', label: 'Controller vibration', section: 'opt', def: false },
  { key: 'invertY',   label: 'Invert look Y',     section: 'opt', def: false },
  { key: 'unaimCancelsLean', label: 'Un-aiming cancels lean', section: 'opt', def: true },
];

export const SLIDERS = [
  { key: 'sensX',   label: 'Look sensitivity X (turn)', min: 0.25, max: 3, step: 0.05, def: 1 },
  { key: 'sensY',   label: 'Look sensitivity Y (up/down)', min: 0.25, max: 3, step: 0.05, def: 1 },
  { key: 'adsMult', label: 'ADS sensitivity multiplier', min: 0.3, max: 1.5, step: 0.05, def: 1 },
  // paper target distances (web-2.4): 5-100 m each, saved; defaults match data/tuning.json targets.paper.default_m
  { key: 'paperD1', label: 'Paper 1 distance (x 12 m lane)', min: 5, max: 100, step: 1, def: 10, section: 'paper', unit: 'm' },
  { key: 'paperD2', label: 'Paper 2 distance (x 14.5 m lane)', min: 5, max: 100, step: 1, def: 25, section: 'paper', unit: 'm' },
  { key: 'paperD3', label: 'Paper 3 distance (x 17 m lane)', min: 5, max: 100, step: 1, def: 50, section: 'paper', unit: 'm' },
];
export const PAPER_SLIDERS = SLIDERS.filter(s => s.section === 'paper');

// Smart context button: one button that does `hip` when not aiming and `ads` while aiming (ADS held or toggled on).
// The action is chosen on the press and kept until release, so a press never changes meaning half-way.
export const CONTEXT_ACTIONS = ['sprint', 'crouch', 'leanL', 'leanR', 'reload', 'view'];
export const DEFAULT_CONTEXT = { on: true, button: 10, hip: 'sprint', ads: 'leanL' }; // LS click: sprint / lean left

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
        if (s.context && typeof s.context === 'object') { // web-2.2+ save
          const c = s.context;
          if (typeof c.on === 'boolean') this.context.on = c.on;
          if (Number.isInteger(c.button) && c.button >= 0 && c.button < BUTTON_COUNT && c.button !== MENU_BUTTON) this.context.button = c.button;
          if (CONTEXT_ACTIONS.includes(c.hip)) this.context.hip = c.hip;
          if (CONTEXT_ACTIONS.includes(c.ads)) this.context.ads = c.ads;
        } else if (s.bindings) {
          // Migration from web-2.0/2.1 saves: the context button (LS click) takes over from whatever was on it
          // (by default Lean left). Everything else - other bindings, modes, sensitivity, toggles - is kept.
          this.migratedFrom = this.actionOn(this.context.button)?.id || 'none';
        }
        this.dedupe();
        if (this.migratedFrom) this.save(); // write the migrated settings once (the toast still shows this session)
      }
    } catch { /* ignore corrupt storage */ }
  }

  resetAll(notify = true) {
    this.bindings = Object.fromEntries(ACTIONS.map(a => [a.id, a.def]));
    for (const sl of SLIDERS) this[sl.key] = sl.def;
    for (const t of TOGGLES) this[t.key] = t.def;
    this.modes = { ...DEFAULT_MODES };
    this.context = { ...DEFAULT_CONTEXT };
    if (notify) this.changed();
  }

  dedupe() { // a corrupt/edited save could bind one button twice; keep the first. The context button is never also a binding.
    const seen = new Set(this.context.on ? [this.context.button] : []);
    for (const a of ACTIONS) {
      const b = this.bindings[a.id];
      if (b == null) continue;
      if (seen.has(b)) this.bindings[a.id] = null; else seen.add(b);
    }
  }

  save() {
    try { localStorage.setItem(KEY, JSON.stringify({ bindings: this.bindings, ...Object.fromEntries(SLIDERS.map(sl => [sl.key, this[sl.key]])), modes: this.modes, context: this.context, ...Object.fromEntries(TOGGLES.map(t => [t.key, this[t.key]])) })); } catch { /* private mode */ }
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
    if (this.context.on && button === this.context.button) return { rejected: 'context' };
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
  resetPaper() { for (const sl of PAPER_SLIDERS) this[sl.key] = sl.def; this.changed(); }
  setMode(id, mode) { this.modes[id] = mode; this.changed(); }
  isModeable(id) { return MODEABLE.includes(id); }

  /** Context button settings. Choosing a button (or switching the feature on) unbinds whatever action used that button. */
  setContext(patch) {
    const c = { ...this.context, ...patch };
    if (c.button === MENU_BUTTON) return { rejected: true };
    let freed = null;
    if (c.on) { const a = this.actionOn(c.button); if (a) { freed = a; this.bindings[a.id] = null; } }
    this.context = c;
    this.changed();
    return { freed };
  }
  /** Which action the context button triggers right now (null when off). */
  contextAction(aiming) { return this.context.on ? (aiming ? this.context.ads : this.context.hip) : null; }
}
