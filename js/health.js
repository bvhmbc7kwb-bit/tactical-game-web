// web-2.9 player health. The data-driven damage hook: health.damage(source, amount?) - amount defaults to
// tuning.health.sources[source]; anything that hurts the player later (zombie attacks, explosions) calls this.
// Fall damage is computed by the player on landing (fall.safe_mps / per_mps). At 0: onDeath, then a restart at the
// spawn point after respawn_s with full health. The HUD heart drains with hp / max (js/hud.js setHealth).
export class Health {
  constructor(cfg = {}) {
    this.cfg = { max: 100, fall: { safe_mps: 9, per_mps: 7 }, respawn_s: 1.5, sources: { debug: 10 }, ...cfg };
    this.max = this.cfg.max; this.hp = this.max; this.dead = false; this.deadT = 0; this.log = []; this.deaths = 0;
  }
  get frac() { return Math.max(0, this.hp) / this.max; }
  damage(source, amount) {
    const a = amount ?? this.cfg.sources?.[source] ?? 0;
    if (this.dead || !(a > 0)) return 0;
    this.hp = Math.max(0, this.hp - a);
    this.log.push({ source, amount: a, hp: this.hp }); if (this.log.length > 20) this.log.shift();
    this.onDamage?.(a, source, this.hp);
    if (this.hp <= 0) { this.dead = true; this.deadT = this.cfg.respawn_s; this.deaths++; this.onDeath?.(source); }
    return a;
  }
  /** Landing speed (m/s, downward) -> fall damage (0 under safe_mps). */
  fall(vy) { const F = this.cfg.fall; return vy > F.safe_mps ? this.damage('fall', Math.round((vy - F.safe_mps) * F.per_mps)) : 0; }
  heal(a = Infinity) { this.hp = Math.min(this.max, this.hp + a); this.onDamage?.(0, 'heal', this.hp); }
  update(dt) {
    if (!this.dead) return;
    this.deadT -= dt;
    if (this.deadT <= 0) { this.dead = false; this.hp = this.max; this.onRespawn?.(); }
  }
}
