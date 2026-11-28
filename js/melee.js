// [3.0] Scavenging: quiet melee. Pure logic (no three.js, no DOM): tools/tests/melee30.mjs runs it with the real
// zombies hit code. Data: data/items/melee.json (Tactician): per weapon damage, head_mult, backstab_mult, range_m,
// arc_deg, interval_s, windup_s, stamina_cost, noise_radius_m (hit) / noise_radius_miss_m, rumble; backstab.angle_deg;
// `model` = the modelId Fabricator supplies (js/scavenge.js draws a placeholder box until it exists).
// It plugs into the EXISTING hooks, passed in by js/scavenge.js:
//   cast(origin, dir, far) -> { h, dist } | null   the same world.raycast bullets use (zombies, buildings, props)
//   hit(h, damage, dir)    -> result               the same world.hit bullets use (zombies.hit, destruction)
//   noise(kind, pos, r)                            2.9 noise.emit when present, else 2.8 zombies.goTo(pos, { radius })
//   stamina                                        js/stamina.js spend(cost, 'melee')
// A swing: attack() -> windup_s later the hit is resolved over the arc (centre ray + two rays at +-arc/4), the
// nearest thing within range_m is hit. Head x head_mult, from behind (target facing away within backstab.angle_deg)
// body x backstab_mult. The world hit code applies its own zombie head multiplier, so melee divides it back out
// (targetHeadMult) to land exactly on the melee.json number. Noise: a hit = noise_radius_m, a miss = noise_radius_miss_m.
// Targets: melee damages zombies and glass (panes, light fixtures) only; anything else stops the swing with no damage.
// Broken glass also emits data/noise.json events.glass_break_m at the glass (2.9 event shape). No radius in code.

const isGlass = h => !!(h && (h.fixture || (h.panel && h.panel.m && h.panel.m.kind === 'glass')));
const rotY = (d, a) => { const c = Math.cos(a), s = Math.sin(a); return { x: d.x * c + d.z * s, y: d.y, z: -d.x * s + d.z * c }; };

export class Melee {
  constructor(data, hooks = {}) {
    this.data = data; this.defs = Object.fromEntries((data.weapons || []).map(w => [w.id, w]));
    Object.assign(this, { cast: null, hit: null, noise: null, noiseEvents: null, stamina: null, targetHeadMult: 1, ...hooks });
    this.id = data.start || data.weapons?.[0]?.id || null;
    this.cool = 0; this.swing = null; this.stats = { swings: 0, hits: 0, kills: 0, misses: 0, backstabs: 0 };
    this.onSwing = null; this.onResolve = null;
  }
  static isGlass(h) { return isGlass(h); } // a window pane or a light fixture (bulb)
  get def() { return this.defs[this.id] || null; }
  setWeapon(id) { if (this.defs[id]) this.id = id; return this.def; }
  get busy() { return !!this.swing; }
  /** Start a swing from origin along dir ({x,y,z}, unit). False when there is no weapon, on cooldown or no stamina. */
  attack(origin, dir) {
    const w = this.def; if (!w || this.cool > 0 || this.swing) return false;
    const cost = w.stamina_cost ?? this.data.melee_cost ?? 0;
    if (this.stamina && !this.stamina.spend(cost, 'melee')) return false;
    this.cool = w.interval_s ?? 0.5; this.stats.swings++;
    this.swing = { t: 0, origin: { ...origin }, dir: { ...dir }, w, done: false };
    this.onSwing?.(w);
    if (!(w.windup_s > 0)) this._resolve();
    return true;
  }
  /** Keep the aim fresh during the windup (the player can turn while swinging). */
  aim(origin, dir) { if (this.swing && !this.swing.done) { Object.assign(this.swing.origin, origin); Object.assign(this.swing.dir, dir); } }
  update(dt) {
    this.cool = Math.max(0, this.cool - dt);
    const s = this.swing; if (!s) return;
    s.t += dt;
    if (!s.done && s.t >= (s.w.windup_s ?? 0)) this._resolve();
    if (s.done && s.t >= Math.max(s.w.windup_s ?? 0, (s.w.interval_s ?? 0.5) * 0.6)) this.swing = null; // swing animation length
  }
  _resolve() {
    const s = this.swing; s.done = true;
    const w = s.w, range = w.range_m ?? 1.5, q = ((w.arc_deg ?? 0) / 4) * Math.PI / 180;
    let best = null;
    for (const a of q ? [0, -q, q] : [0]) {
      const r = this.cast?.(s.origin, a ? rotY(s.dir, a) : s.dir, range);
      if (r && r.dist <= range && (!best || r.dist < best.dist - 1e-6 || (r.h?.zombie && !best.h?.zombie && r.dist < best.dist + 0.3))) best = r;
    }
    const out = { weapon: w.id, hit: !!best, res: null, damage: 0, head: false, backstab: false };
    if (best) {
      const h = best.h, z = h.zombie;
      out.head = h.zone === 'head';
      let dmg = w.damage ?? 0;
      if (z) {
        const fx = Math.sin(z.yaw ?? 0), fz = Math.cos(z.yaw ?? 0), dl = Math.hypot(s.dir.x, s.dir.z) || 1;
        const cos = (fx * s.dir.x + fz * s.dir.z) / dl; // target forward vs swing direction: same way = from behind
        out.backstab = cos >= Math.cos(((this.data.backstab?.angle_deg ?? 100) / 2) * Math.PI / 180);
        if (out.head) dmg *= (w.head_mult ?? 1) / (this.targetHeadMult || 1);
        else if (out.backstab) dmg *= w.backstab_mult ?? 1;
      }
      out.target = z ? 'zombie' : Melee.isGlass(h) ? 'glass' : 'solid';
      out.damage = out.target === 'solid' ? 0 : dmg; // melee damages zombies and glass only (no props, vehicles, crates, walls)
      out.res = out.target === 'solid' ? { kind: 'solid', broken: false } : (this.hit?.(h, dmg, s.dir) || null);
      this.stats.hits++; if (out.backstab) this.stats.backstabs++; if (out.res?.killed) this.stats.kills++;
      this.noise?.('melee', h.point || s.origin, w.noise_radius_m ?? 0);
      if (out.target === 'glass' && out.res?.broken) { // breaking glass is loud: its own event at the glass (data/noise.json events.glass_break_m)
        const G = this.noiseEvents?.glass_break_m; // [3.0] data/noise.json events (moved there at the merge)
        out.glassRadius = G ?? w.noise_radius_m ?? 0; out.glassFallback = G == null; // fallback only when the data is missing (flagged)
        this.noise?.('glass_break', h.point || s.origin, out.glassRadius); this.stats.glass = (this.stats.glass || 0) + 1;
      }
    } else {
      this.stats.misses++;
      this.noise?.('melee_miss', s.origin, w.noise_radius_miss_m ?? 0);
    }
    this.onResolve?.(out);
    return out;
  }
}

/** cast() for Melee from the shared world raycast (THREE passed in, so this file stays pure for node tests). */
export function makeCast(THREE, world) {
  const ray = new THREE.Ray(new THREE.Vector3(), new THREE.Vector3());
  return (o, d, far) => {
    const out = { point: new THREE.Vector3(), normal: new THREE.Vector3() };
    ray.origin.set(o.x, o.y, o.z); ray.direction.set(d.x, d.y, d.z).normalize();
    const dist = world.raycast(ray, far, out);
    if (dist < 0) return null;
    if (out.body) out.house = true; // world.hit routes bodies (zombies, crates) like a bullet impact does
    return { h: out, dist };
  };
}
/** noise() for Melee: the 2.9 noise module when present (noise.emit(kind, pos, radius)), else the 2.8 hook zombies.goTo. */
export function makeNoise(noise, zombies) {
  return (kind, pos, r) => { if (!(r > 0)) return 0; if (noise?.emit) { noise.emit(kind, pos, r); return -1; } return zombies?.goTo ? zombies.goTo(pos, { radius: r }) : 0; };
}
