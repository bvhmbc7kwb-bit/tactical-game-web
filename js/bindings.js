// Action list, default controller bindings, and persisted settings (localStorage).
// Gamepad button indices follow the W3C "standard" mapping that Safari exposes for Xbox controllers.

export const BUTTON_NAMES = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'View', 'Menu', 'LS click', 'RS click', 'D-pad ↑', 'D-pad ↓', 'D-pad ←', 'D-pad →', 'Guide'];
export const BUTTON_COUNT = BUTTON_NAMES.length;
export const MENU_BUTTON = 9;   // reserved: always opens/closes the menu so you can never lock yourself out
export const TRIGGERS = [6, 7];

// mode: 'hold' = fixed hold (fire); 'tap' = one-shot (reload, view);
// MODEABLE actions are 'hold' or 'toggle' per the user's setting (settings.modes).
//
// Bindings (web-2.5) are BUTTON + GESTURE: { b: buttonIndex, g: 'press' | 'tap' | 'hold' } (or null = unbound).
//   press - acts the moment the button goes down (and stays active while held) - the classic behaviour
//   tap   - a press shorter than the hold threshold (settings.holdMs). If the same button also has a HOLD binding
//           the tap fires on release; otherwise it fires on press (no added latency)
//   hold  - fires once the button has been held for holdMs (and stays active while held)
// One button can carry ONE press binding, or a tap binding AND a hold binding.
export const GESTURES = ['press', 'tap', 'hold'];
export const GESTURE_LABEL = { press: 'PRESS', tap: 'TAP', hold: 'HOLD' };
export const ACTIONS = [
  { id: 'fire',     label: 'Fire',                 mode: 'hold', def: { b: 7, g: 'press' },  key: 'Left click', pressOnly: true },
  { id: 'aim',      label: 'Aim (ADS)',            mode: 'hold', def: { b: 6, g: 'press' },  key: 'Right click' },
  { id: 'sprint',   label: 'Sprint',               mode: 'hold', def: { b: 4, g: 'press' },  key: 'Shift' },
  { id: 'crouch',   label: 'Crouch',               mode: 'tap',  def: { b: 1, g: 'press' },  key: 'C' },
  { id: 'reload',   label: 'Use door / Reload', mode: 'tap', def: { b: 2, g: 'tap' }, key: 'context', note: 'door if you face one' },
  { id: 'reloadForce', label: 'Reload (always)',   mode: 'tap',  def: { b: 2, g: 'hold' },   key: 'R' },
  { id: 'use',      label: 'Use door (only)',      mode: 'tap',  def: null,                  key: 'F' },
  { id: 'leanL',    label: 'Lean left',            mode: 'tap',  def: null, key: 'Q' }, // controller default: context button while aiming
  { id: 'leanR',    label: 'Lean right',           mode: 'tap',  def: { b: 11, g: 'press' }, key: 'E', gate: 'ads' }, // [3.0] R3 while aiming; at the hip R3 is Melee
  { id: 'view',     label: 'Change POV (1st / 3rd person)', mode: 'tap',  def: { b: 12, g: 'press' }, key: 'V' }, // [3.0] was View (8): swapped with the flashlight
  { id: 'switchWeapon', label: 'Switch weapon (rifle / pistol)', mode: 'tap', def: { b: 3, g: 'press' }, key: '1 / 2 / wheel' }, // web-2.6
  { id: 'clearHoles', label: 'Clear paper holes',  mode: 'tap',  def: { b: 13, g: 'press' }, key: 'K' },  // web-2.6: Y -> D-pad down
  { id: 'flashlight', label: 'Flashlight on / off', mode: 'tap', def: { b: 8, g: 'press' }, key: 'L' },  // web-2.8 (needs a flashlight fitted); [3.0] was D-pad up (12): now the View button
  // [3.0] Scavenging (docs/design/3.0-scavenging.md section 8; data/scavenge.json controls). Active with flags.scavenging only.
  { id: 'jump',     label: 'Jump (3.0)',            mode: 'tap',  def: { b: 0, g: 'press' },  key: 'Space' },  // A (free on foot; the vehicle handbrake is another group)
  { id: 'melee',    label: 'Melee (3.0)',           mode: 'tap',  def: { b: 11, g: 'press' }, key: 'Z', gate: 'hip', note: 'R3 when NOT aiming (while aiming R3 is Lean right); RB stays unbound' },
  { id: 'crafting', label: 'Crafting menu (stub until 3.3)', mode: 'tap', def: { b: 14, g: 'press' }, key: 'J' }, // D-pad left; no screen yet (3.3)
  { id: 'backpack', label: 'Backpack (3.0)',        mode: 'tap',  def: { b: 15, g: 'press' }, key: 'I', note: 'Y / G drops the selected item' },
  // [3.0] context-only actions (own groups, so they never clash with or act as on-foot bindings; input.js polls only the live group):
  // pickup = the X tap / F that already drives "use" (interactables: doors, loot); drop = Y / G, read by js/scavenge.js only while the backpack is open.
  { id: 'pickup',   label: 'Pick up (3.0)',         mode: 'tap',  def: { b: 2, g: 'tap' },    key: 'F', group: 'interact', note: 'same X tap as Use / Reload; hold X still reloads' },
  { id: 'drop',     label: 'Drop item (3.0)',       mode: 'tap',  def: { b: 3, g: 'press' },  key: 'G', group: 'backpack', note: 'only while the backpack is open' },
  // web-2.7 VEHICLE group: active only while driving, so they may reuse on-foot buttons (clashes are per group).
  // Steering is the left stick (or A / D), like walking. Analog actions read the trigger value when bound to LT / RT.
  { id: 'vThrottle',  group: 'vehicle', label: 'Throttle',               mode: 'hold', def: { b: 7, g: 'press' }, key: 'W / ↑', pressOnly: true, analog: true },
  { id: 'vBrake',     group: 'vehicle', label: 'Brake / reverse',        mode: 'hold', def: { b: 6, g: 'press' }, key: 'S / ↓', pressOnly: true, analog: true },
  { id: 'vHandbrake', group: 'vehicle', label: 'Handbrake',              mode: 'hold', def: { b: 0, g: 'press' }, key: 'Space' },
  { id: 'vExit',      group: 'vehicle', label: 'Exit truck',             mode: 'tap',  def: { b: 2, g: 'tap' },   key: 'F (tap)' },
  { id: 'vReset',     group: 'vehicle', label: 'Reset truck (stuck / flipped)', mode: 'tap', def: { b: 2, g: 'hold' }, key: 'F (hold)' },
  { id: 'vCamera',    group: 'vehicle', label: 'Camera: chase / first person', mode: 'tap', def: { b: 12, g: 'press' }, key: 'V' }, // [3.0] D-pad up, mirrors on-foot Change POV (2.8: View)
  { id: 'vLights',    group: 'vehicle', label: 'Headlights on / off',    mode: 'tap', def: { b: 8, g: 'press' }, key: 'L' },  // [3.0] View, mirrors on-foot flashlight
  { id: 'vHorn',      group: 'vehicle', label: 'Horn',                   mode: 'hold', def: { b: 1, g: 'press' }, key: 'G' },
];
export const GROUPS = { foot: 'On foot', vehicle: 'Vehicle (while driving)' };
export const groupOf = a => a.group || 'foot';
// [3.0] `gate`: 'hip' | 'ads' - two actions on the SAME button coexist when their gates differ (R3 = Melee at the hip, Lean right while aiming).
// input.js applies the gate only while both are bound to one button; otherwise each action works as it always did.
const same = (a, b) => groupOf(a) === groupOf(b) && !(a.gate && b.gate && a.gate !== b.gate);
export const CONTINUOUS = new Set(['fire', 'aim', 'sprint', 'crouch', 'leanL', 'leanR', 'vThrottle', 'vBrake', 'vHandbrake', 'vHorn']); // have a held state (others are one-shots)
const sameBinding = (x, y) => !!x && !!y && x.b === y.b && x.g === y.g;
/** Do two gestures on the SAME button clash? (press clashes with everything; tap+hold can share a button) */
export const clashes = (g1, g2) => g1 === 'press' || g2 === 'press' || g1 === g2;
export function normBinding(v) {
  if (v === null) return null;
  if (Number.isInteger(v)) return { b: v, g: 'press' }; // web-2.0 .. 2.4 saves: plain button index = press
  if (v && Number.isInteger(v.b) && GESTURES.includes(v.g)) return { b: v.b, g: v.g };
  return undefined; // invalid -> keep default
}

export const MODEABLE = ['aim', 'sprint', 'crouch', 'leanL', 'leanR'];
export const DEFAULT_MODES = { aim: 'hold', sprint: 'hold', crouch: 'toggle', leanL: 'toggle', leanR: 'toggle' };
export const TOGGLES = [ // on/off switches shown in the menu (not controller-bound). section = where the menu shows it
  { key: 'scopeOn',   label: '2x scope',          section: 'att', def: true },
  { key: 'silencerOn', label: 'Suppressor',       section: 'att', def: false },
  { key: 'lightOn',   label: 'Flashlight on',     section: 'att', def: false }, // web-2.8 (only with a flashlight fitted)
  { key: 'invertY',   label: 'Invert look up / down (on foot)', section: 'opt', def: false },
  { key: 'chaseInvertY', label: 'Driving camera: invert up / down', section: 'cam', def: false },   // web-2.9 (2.8 behaved as ON)
  { key: 'chaseInvertX', label: 'Driving camera: invert left / right', section: 'cam', def: false }, // web-2.9
  { key: 'dayCycle',  label: 'Day / night cycle running', section: 'world', def: true },             // web-2.9 (off = time locked)
  { key: 'vibration', label: 'Controller vibration', section: 'adv', def: false },
  { key: 'unaimCancelsLean', label: 'Letting go of aim cancels a lean', section: 'adv', def: true },
  { key: 'fallDamage', label: 'Fall damage', section: 'adv', def: true },                            // web-2.9
  { key: 'noiseDebug', label: 'Show noise rings (zombie hearing)', section: 'debug', def: false },    // web-2.9
  { key: 'minimapOn', label: 'Minimap + coordinates (top-right)', section: 'opt', def: true }, // [3.0] js/minimap.js
  { key: 'minimapCoords', label: 'Minimap: coordinates only (no map)', section: 'opt', def: false }, // [3.0]
];

// Menu sliders. section: look (Look & camera), world, audio, adv (Advanced: tap/hold), paper (Advanced: range targets)
export const SLIDERS = [
  { key: 'sensX',   label: 'Turn speed (left / right)', min: 0.25, max: 3, step: 0.05, def: 1 },
  { key: 'sensY',   label: 'Look speed (up / down)', min: 0.25, max: 3, step: 0.05, def: 1 },
  { key: 'adsMult', label: 'Aiming (ADS) speed', min: 0.3, max: 1.5, step: 0.05, def: 1 },
  // paper target distances (web-2.3): the three paper grid targets slide along their lanes
  { key: 'paperD1', label: 'Paper 1 distance (x 12 m lane)', min: 5, max: 50, step: 1, def: 10, section: 'paper', unit: 'm' },
  { key: 'paperD2', label: 'Paper 2 distance (x 14.5 m lane)', min: 5, max: 50, step: 1, def: 25, section: 'paper', unit: 'm' },
  { key: 'paperD3', label: 'Paper 3 distance (x 17 m lane)', min: 5, max: 50, step: 1, def: 50, section: 'paper', unit: 'm' },
  // tap vs hold (web-2.5): a press shorter than this is a TAP, longer is a HOLD
  { key: 'holdMs', label: 'Tap / hold threshold', min: 150, max: 600, step: 10, def: 260, section: 'adv', unit: 'ms' },
  { key: 'volMaster', label: 'Master volume', min: 0, max: 100, step: 5, def: 80, section: 'audio', unit: '%' },
  { key: 'volGun', label: 'Gunfire + weapon', min: 0, max: 100, step: 5, def: 100, section: 'audio', unit: '%' },
  { key: 'volWorld', label: 'Impacts + world (steel, glass, doors, truck)', min: 0, max: 100, step: 5, def: 100, section: 'audio', unit: '%' },
  { key: 'volUI', label: 'Menu / UI clicks', min: 0, max: 100, step: 5, def: 100, section: 'audio', unit: '%' },
  // web-2.9: time of day in hours (0-24). With the cycle running the clock moves on from here; off = locked here.
  // (Replaces 2.5's timeOfDay 0..100 = dusk..afternoon; old saves are converted in Settings, see below.)
  { key: 'timeHour', label: 'Time of day', min: 0, max: 24, step: 0.25, def: 17.5, section: 'world', unit: 'h' },
];
export const PAPER_SLIDERS = SLIDERS.filter(s => s.section === 'paper');
/** [3.1] paper slider range from data (tuning.json targets.paper min_m / max_m / default_m; 50 m indoor hall). Call
 *  before new Settings() so saved distances clamp to it. The 5 / 50 literals above are only the no-data fallback. */
export function setPaperRange(paper) {
  if (!paper) return;
  PAPER_SLIDERS.forEach((sl, i) => {
    if (Number.isFinite(paper.min_m)) sl.min = paper.min_m;
    if (Number.isFinite(paper.max_m)) sl.max = paper.max_m;
    const d = paper.default_m?.[i]; if (Number.isFinite(d)) sl.def = d;
    sl.def = Math.min(sl.max, Math.max(sl.min, sl.def));
  });
}

// Smart context button: one button that does `hip` when not aiming and `ads` while aiming (ADS held or toggled on).
// The action is chosen on the press and kept until release, so a press never changes meaning half-way.
export const CONTEXT_ACTIONS = ['sprint', 'crouch', 'leanL', 'leanR', 'reload', 'view'];
export const DEFAULT_CONTEXT = { on: true, button: 10, hip: 'sprint', ads: 'leanL' }; // LS click: sprint / lean left

const KEY = 'tactical-game-web-settings-v2'; // same key as web-2.0 so saved bindings/sensitivity carry over; new fields are optional
export const NEW30 = ['jump', 'melee', 'backpack', 'crafting', 'pickup', 'drop', 'vLights']; // [3.0] actions added in INPUT_VERSION 6
export const INPUT_VERSION = 6;            // 3 = web-2.5 button+gesture bindings, 4 = web-2.6 Switch weapon on Y, 5 = web-2.7 vehicle group, 6 = [3.0] jump (A) / melee + backpack (D-pad)

export class Settings {
  constructor() {
    this.listeners = [];
    this.resetAll(false);
    try {
      const s = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (s && typeof s === 'object') {
        for (const sl of SLIDERS) if (Number.isFinite(s[sl.key])) this[sl.key] = Math.min(sl.max, Math.max(sl.min, s[sl.key]));
        for (const t of TOGGLES) if (typeof s[t.key] === 'boolean') this[t.key] = s[t.key];
        // web-2.9: a 2.5-2.8 save has timeOfDay (0 = dusk 18:30 .. 100 = afternoon 15:00). A time you picked (not the
        // default 0) is kept as a locked clock (cycle off); an untouched one gets the new default (cycle running).
        if (!Number.isFinite(s.timeHour) && Number.isFinite(s.timeOfDay) && s.timeOfDay > 0) {
          this.timeHour = Math.round((18.5 - Math.min(100, s.timeOfDay) / 100 * 3.5) * 4) / 4;
          if (typeof s.dayCycle !== 'boolean') this.dayCycle = false;
          this.migratedTime = true;
        }
        if (s.att && typeof s.att === 'object') for (const [k, v] of Object.entries(s.att)) if (/^\w+\.\w+$/.test(k) && (v === null || typeof v === 'string')) this.att[k] = v;
        if (s.modes) for (const id of MODEABLE) if (s.modes[id] === 'hold' || s.modes[id] === 'toggle') this.modes[id] = s.modes[id];
        if (s.bindings) for (const a of ACTIONS) {
          if (!(a.id in s.bindings)) continue;
          const v = normBinding(s.bindings[a.id]);
          if (v === null || (v && v.b >= 0 && v.b < BUTTON_COUNT && v.b !== MENU_BUTTON)) this.bindings[a.id] = v;
        }
        // [3.0] a pre-v6 save: the 3.0 actions start unbound (so the older migrations below see the pre-3.0 button map, and
        // fresh-install defaults never replace a saved binding); the v6 step fills them in.
        if (s.bindings && (s.inputVersion || 0) < 6) for (const id of NEW30) if (!(id in s.bindings)) this.bindings[id] = null;
        if (s.bindings && (s.inputVersion || 0) < 5) { // [3.0] was `< INPUT_VERSION` (= 5): pinned so a v5 save is not re-migrated
          // web-2.4 and older saves: the reload button becomes "tap = use door / reload, hold = reload" (if its hold slot
          // is free); every other binding keeps working as a press. New actions keep their defaults unless they clash.
          const r = this.bindings.reload;
          if (r) { this.bindings.reload = { b: r.b, g: 'tap' }; this.bindings.reloadForce = { b: r.b, g: 'hold' }; }
          else this.bindings.reloadForce = null;
          this.migratedInput = true;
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
        if (s.bindings && (s.inputVersion || 0) < 4) {
          // web-2.6: Y becomes Switch weapon. Clear paper holes leaves Y for D-pad down (when that is free; K still
          // works). Switch weapon takes Y if nothing else of yours is on it, else the first free of RB / D-pad left /
          // D-pad right / D-pad up / A, else stays unbound (bind it in Menu > Controls).
          const used = (b, except) => (this.context.on && this.context.button === b) || ACTIONS.some(a => !a.group && a.id !== except && !['jump', 'melee', 'backpack', 'crafting'].includes(a.id) && this.bindings[a.id]?.b === b); // [3.0] the v6 actions are not yet in a pre-v4 save: the v6 step below leaves them unbound if their button is taken
          const ch = this.bindings.clearHoles;
          if (ch && ch.b === 3) this.bindings.clearHoles = used(13, 'clearHoles') ? null : { b: 13, g: 'press' };
          const free = [3, 5, 14, 15, 12, 0].find(b => !used(b, 'switchWeapon'));
          this.bindings.switchWeapon = free == null ? null : { b: free, g: 'press' };
          this.migratedWeapon = true;
        }
        if (s.bindings && (s.inputVersion || 0) < 6) {
          // [3.0] v6 (controls FINAL v2): Change POV moves from View to D-pad up and the flashlight from D-pad up to View, but only for an
          // UNTOUCHED default pair (a customised layout is left alone; a 2.7-era save without a flashlight binding just gets POV moved).
          const pv = this.bindings.view, fl = this.bindings.flashlight, flSaved = s.bindings.flashlight;
          const on12 = (this.context.on && this.context.button === 12) || ACTIONS.some(a => groupOf(a) === 'foot' && !['view', 'flashlight'].includes(a.id) && this.bindings[a.id]?.b === 12);
          if (pv && pv.b === 8 && pv.g === 'press' && !on12) {
            if (!flSaved) this.bindings.view = { b: 12, g: 'press' };
            else if (fl && fl.b === 12 && fl.g === 'press') { this.bindings.view = { b: 12, g: 'press' }; this.bindings.flashlight = { b: 8, g: 'press' }; }
          }
          // [3.0] v6 vehicle group mirrors on foot: Camera View -> D-pad up only if it is still the 2.8 default and D-pad up is
          // free while driving; then Headlights (new) fills View if free. A customised vehicle layout is left alone.
          const vc = this.bindings.vCamera;
          if (s.bindings.vCamera !== undefined && vc && vc.b === 8 && vc.g === 'press' && !ACTIONS.some(a => a.group === 'vehicle' && a.id !== 'vCamera' && a.id !== 'vLights' && this.bindings[a.id]?.b === 12)) this.bindings.vCamera = { b: 12, g: 'press' };
          // [3.0] merge: a web-2.9 save had Headlights on D-pad up (its default). Once Camera sits there, an untouched 2.9 Headlights
          // binding moves to View (free now: Camera left it), so the two never share a button. A customised one is left alone.
          const vl = this.bindings.vLights;
          if (vl && vl.b === 12 && vl.g === 'press' && this.bindings.vCamera?.b === 12 && !ACTIONS.some(a => a.group === 'vehicle' && a.id !== 'vLights' && this.bindings[a.id]?.b === 8)) this.bindings.vLights = { b: 8, g: 'press' };
          // [3.0] v6: then fills in the new actions (Jump A, Melee R3 (hip-gated), Backpack D-pad right, Crafting stub D-pad left; pickup / drop
          // are context groups) and only where that button + gesture is free in the same group (and not the context button).
          // No existing binding is changed. A taken target leaves the new action unbound (Menu > Controls).
          for (const a of ACTIONS) {
            if (!NEW30.includes(a.id) || (a.id in s.bindings) || !a.def) continue;
            const v = a.def, grp = groupOf(a);
            const taken = (grp === 'foot' && this.context.on && this.context.button === v.b)
              || ACTIONS.some(o => o.id !== a.id && same(o, a) && this.bindings[o.id] && this.bindings[o.id].b === v.b && clashes(this.bindings[o.id].g, v.g));
            if (!taken) this.bindings[a.id] = { ...v };
          }
          this.migratedScav = true;
        }
        this.dedupe();
        if (this.migratedFrom || this.migratedInput || this.migratedWeapon || this.migratedScav || this.migratedTime) this.save(); // write the migrated settings once (the toast still shows this session)
      }
    } catch { /* ignore corrupt storage */ }
  }

  resetAll(notify = true) {
    this.bindings = Object.fromEntries(ACTIONS.map(a => [a.id, a.def ? { ...a.def } : null]));
    for (const sl of SLIDERS) this[sl.key] = sl.def;
    for (const t of TOGGLES) this[t.key] = t.def;
    this.modes = { ...DEFAULT_MODES };
    this.context = { ...DEFAULT_CONTEXT };
    this.att = {}; // web-2.8: 'gun.slot' -> attachment id | null (rifle optic / muzzle mirror scopeOn / silencerOn)
    if (notify) this.changed();
  }

  dedupe() { // a corrupt/edited save could bind clashing gestures on one button; keep the first. The context button is never also a binding.
    const kept = [];
    for (const a of ACTIONS) {
      const v = this.bindings[a.id];
      if (!v) continue;
      if (a.pressOnly && v.g !== 'press') v.g = 'press';
      if ((!a.group && this.context.on && v.b === this.context.button) || kept.some(k => same(k.a, a) && k.b === v.b && clashes(k.g, v.g))) this.bindings[a.id] = null;
      else kept.push({ ...v, a });
    }
  }

  save() {
    try { localStorage.setItem(KEY, JSON.stringify({ inputVersion: INPUT_VERSION, bindings: this.bindings, ...Object.fromEntries(SLIDERS.map(sl => [sl.key, this[sl.key]])), modes: this.modes, context: this.context, att: this.att, ...Object.fromEntries(TOGGLES.map(t => [t.key, this[t.key]])) })); } catch { /* private mode */ }
  }
  changed() { this.save(); for (const f of this.listeners) f(); }
  onChange(f) { this.listeners.push(f); }

  /** "X", or "X (tap)" / "X (hold)" when `withGesture` and the gesture isn't a plain press. */
  label(actionId, withGesture = false) {
    const v = this.bindings[actionId];
    if (!v) return '—';
    return withGesture && v.g !== 'press' ? `${BUTTON_NAMES[v.b]} (${v.g})` : BUTTON_NAMES[v.b];
  }
  /** First action bound to `button` (any gesture, or one that clashes with `gesture`). */
  actionOn(button, gesture = null, group = 'foot') { return ACTIONS.find(a => { const v = this.bindings[a.id]; return groupOf(a) === group && v && v.b === button && (gesture == null || clashes(v.g, gesture)); }); }
  actionsOn(button, group = 'foot') { return ACTIONS.filter(a => groupOf(a) === group && this.bindings[a.id]?.b === button); }

  /**
   * Bind `actionId` to `button`. If another action already uses it, the two swap
   * (the other action takes this action's old button, or becomes unbound if this one had none).
   * Returns { other, otherNow } describing any conflict resolution.
   */
  bind(actionId, button, gesture) {
    if (button === MENU_BUTTON) return { rejected: true };
    const act = ACTIONS.find(a => a.id === actionId);
    if (!act.group && this.context.on && button === this.context.button) return { rejected: 'context' };
    const old = this.bindings[actionId];
    const g = act.pressOnly ? 'press' : (gesture || old?.g || 'press');
    const want = { b: button, g };
    let res = {};
    // every other action whose gesture clashes on that button: the first takes this action's old binding (when that
    // fits), the rest become unbound
    const others = ACTIONS.filter(a => a.id !== actionId && same(a, act) && this.bindings[a.id] && this.bindings[a.id].b === button && clashes(this.bindings[a.id].g, g));
    this.bindings[actionId] = want;
    others.forEach((o, i) => {
      let to = null;
      if (i === 0 && old && !o.pressOnly) {
        const cand = { b: old.b, g: o.pressOnly ? 'press' : this.bindings[o.id].g };
        if (!ACTIONS.some(a => a.id !== o.id && same(a, o) && this.bindings[a.id] && this.bindings[a.id].b === cand.b && clashes(this.bindings[a.id].g, cand.g))) to = cand;
      } else if (i === 0 && old && o.pressOnly && old.g === 'press') to = { ...old };
      this.bindings[o.id] = to;
      if (i === 0) res = { other: o, otherNow: to };
      else res.alsoCleared = [...(res.alsoCleared || []), o];
    });
    this.changed();
    return res;
  }
  /** Change only the gesture of an action's binding (same button). Clashing actions on that button are unbound. */
  setGesture(actionId, g) {
    const v = this.bindings[actionId], act = ACTIONS.find(a => a.id === actionId);
    if (!v || act.pressOnly) return { rejected: true };
    const cleared = ACTIONS.filter(a => a.id !== actionId && same(a, act) && this.bindings[a.id]?.b === v.b && clashes(this.bindings[a.id].g, g));
    for (const a of cleared) this.bindings[a.id] = null;
    this.bindings[actionId] = { b: v.b, g };
    this.changed();
    return { cleared };
  }
  clear(actionId) { this.bindings[actionId] = null; this.changed(); }
  set(key, value) {
    this[key] = value;
    // web-2.8: the legacy rifle switches drive the rifle's optic / muzzle slot
    if (key === 'scopeOn') { const c = this.att['rifle.optic']; if (value) this.att['rifle.optic'] = 'scope2x'; else if (c === undefined || c === 'scope2x') this.att['rifle.optic'] = null; }
    if (key === 'silencerOn') { const c = this.att['rifle.muzzle']; if (value) this.att['rifle.muzzle'] = 'silencer'; else if (c === undefined || c === 'silencer') this.att['rifle.muzzle'] = null; }
    this.changed();
  }
  /** web-2.8: attachment on `gun` in `slot` (null = none). The rifle's optic / muzzle default to the scopeOn / silencerOn switches. */
  getAtt(gun, slot) {
    const k = `${gun}.${slot}`;
    if (k in this.att) return this.att[k];
    if (k === 'rifle.optic') return this.scopeOn ? 'scope2x' : null;
    if (k === 'rifle.muzzle') return this.silencerOn ? 'silencer' : null;
    return null;
  }
  setAtt(gun, slot, id) {
    this.att[`${gun}.${slot}`] = id || null;
    if (gun === 'rifle' && slot === 'optic') this.scopeOn = id === 'scope2x';
    if (gun === 'rifle' && slot === 'muzzle') this.silencerOn = id === 'silencer';
    this.changed();
  }
  resetAudio() { for (const sl of SLIDERS.filter(x => x.section === 'audio')) this[sl.key] = sl.def; this.changed(); }
  resetPaper() { for (const sl of PAPER_SLIDERS) this[sl.key] = sl.def; this.changed(); }
  setMode(id, mode) { this.modes[id] = mode; this.changed(); }
  isModeable(id) { return MODEABLE.includes(id); }

  /** Context button settings. Choosing a button (or switching the feature on) unbinds whatever action used that button. */
  setContext(patch) {
    const c = { ...this.context, ...patch };
    if (c.button === MENU_BUTTON) return { rejected: true };
    let freed = null;
    if (c.on) { const as = this.actionsOn(c.button); if (as.length) { freed = as[0]; for (const a of as) this.bindings[a.id] = null; } }
    this.context = c;
    this.changed();
    return { freed };
  }
  /** Which action the context button triggers right now (null when off). */
  contextAction(aiming) { return this.context.on ? (aiming ? this.context.ads : this.context.hip) : null; }
}
