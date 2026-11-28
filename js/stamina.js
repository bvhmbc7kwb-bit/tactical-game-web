// [3.0] Scavenging: stamina for sprint, jump and melee. Pure logic (no three.js, no DOM); tools/tests/stamina30.mjs.
// Data: data/player/stamina.json (Tactician). One pool: sprint drains it continuously (sprint.drain_per_s); jump and
// melee take a one-off cost (spend). Regen (regen.per_s x regen.mult[idle | walk | crouch | sprint]) starts
// regen.delay_s after the last spend. At exhausted.enter_at the player is exhausted until stamina is back at
// exhausted.recover_at: no sprint / jump (exhausted.sprint / .jump false), melee still allowed (exhausted.melee),
// walk x exhausted.walk_speed_mult, spread + exhausted.spread_add_deg.
// Hooks: player.js asks canSprint(wasSprinting) and walkMult; js/jump.js and js/melee.js call spend(cost, kind).

export class Stamina {
  constructor(cfg = {}) {
    this.cfg = cfg;
    this.max = cfg.max ?? 100; this.value = this.max;
    this.exhausted = false; this.sinceSpend = Infinity; this.onExhausted = null;
  }
  get frac() { return this.value / this.max; }
  reset() { this.value = this.max; this.exhausted = false; this.sinceSpend = Infinity; }
  _drop(n) {
    this.value = Math.max(0, this.value - n); this.sinceSpend = 0;
    const E = this.cfg.exhausted || {};
    if (!this.exhausted && this.value <= (E.enter_at ?? 0)) { this.exhausted = true; this.onExhausted?.(); }
  }
  /** Sprint allowed now? A sprint already running continues until exhausted; a new one needs sprint.min_to_start. */
  canSprint(already = false) {
    if (this.exhausted && this.cfg.exhausted?.sprint === false) return false;
    return already ? this.value > 0 : this.value >= (this.cfg.sprint?.min_to_start ?? 0);
  }
  /** Can a one-off action of `kind` ('jump' | 'melee') costing `cost` happen? */
  can(kind, cost = 0) {
    if (this.exhausted && this.cfg.exhausted?.[kind] === false) return false;
    if (kind === 'melee' && this.cfg.exhausted?.melee) return true; // a last-ditch swing, stamina floors at 0
    return this.value > 0 && (kind === 'jump' ? true : this.value >= cost);
  }
  /** Take a one-off cost. Returns false (and spends nothing) when not allowed. */
  spend(cost, kind = 'jump') { if (!this.can(kind, cost)) return false; this._drop(cost); return true; }
  get walkMult() { return this.exhausted ? (this.cfg.exhausted?.walk_speed_mult ?? 1) : 1; }
  get spreadAdd() { return this.exhausted ? (this.cfg.exhausted?.spread_add_deg ?? 0) : 0; }
  /** Per frame. s = { sprinting, moving, crouched } */
  update(dt, s = {}) {
    const R = this.cfg.regen || {}, M = R.mult || {};
    if (s.sprinting) { this._drop((this.cfg.sprint?.drain_per_s ?? 0) * dt); }
    else {
      this.sinceSpend += dt;
      if (this.sinceSpend >= (R.delay_s ?? 0)) {
        const m = s.crouched ? (M.crouch ?? 1) : s.moving ? (M.walk ?? 1) : (M.idle ?? 1);
        this.value = Math.min(this.max, this.value + (R.per_s ?? 0) * m * dt);
      }
    }
    if (this.exhausted && this.value >= (this.cfg.exhausted?.recover_at ?? 0)) this.exhausted = false;
    return this.value;
  }
}
