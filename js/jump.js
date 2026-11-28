// [3.0] Scavenging: jumping. Pure logic (three.js only through the optional headroom helper); tools/tests/jump30.mjs.
// Data: data/player/stamina.json `jump` (Tactician): takeoff_speed_mps (= sqrt(2 g height_m)), cost, cooldown_s,
// air_control, allowed_while { crouched, ads, reloading }. Stamina: js/stamina.js spend(cost, 'jump').
// How it plays with the stairs / step code: a jump only sets the player's vertical state BEFORE world.collide
// (fall.vy < 0 = going up, fall.grounded = false, a 1-frame lift), so the shared collision does everything else:
// gravity, step-up (STEP_UP), solid stairs, landing on whatever support is under you. Both the 2.8 collide
// (js/roadside.js WorldSet.collide) and the 2.9 one (stick-to-ground on steps down, `grounded`, `landed`) treat a
// body above its support with vy < 0 as airborne, so walking up / down stairs without jumping is unchanged.
// Player hook (js/player.js): jump.pre(...) before collide, jump.post(...) after, jump.accelMult for air control.
// Headroom: an optional headroom(pos, height) -> metres free above the head; a ceiling stops the rise (no tunnelling).

export class Jump {
  constructor(cfg = {}, stamina = null) {
    this.cfg = { takeoff_speed_mps: Math.sqrt(2 * (cfg.gravity_mps2 ?? 9.8) * (cfg.height_m ?? 0.6)), cost: 0, cooldown_s: 0.3, air_control: 1, allowed_while: {}, ...cfg };
    this.stamina = stamina; this.headroom = null;
    this.airborne = false; this.cool = 0; this.jumps = 0; this.lastVy = 0; this.queued = false;
    this.onJump = null; this.onLand = null; // onLand(downward speed m/s)
  }
  /** Ask for a jump (a key / button press). Consumed by the next pre(). */
  request() { this.queued = true; }
  /** Standing on support (no vertical speed, at the support height)? */
  grounded(pos, fall, world, eps = 0.02) {
    if (fall.grounded === false || (fall.vy || 0) !== 0) return false;
    return !world || pos.y - world.supportAt(pos.x, pos.z, pos.y, undefined, true) <= eps; // [3.1] #30 prop tops count // at or easing up to the support (2.8 step-up lag)
  }
  /** Why a jump would be refused now (null = allowed). s = { crouched, aiming, reloading, driving } */
  blocked(s = {}) {
    const A = this.cfg.allowed_while || {};
    if (s.driving) return 'driving';
    if (s.crouched && A.crouched === false) return 'crouched';
    if (s.aiming && A.ads === false) return 'ads';
    if (s.reloading && A.reloading === false) return 'reloading';
    if (this.cool > 0) return 'cooldown';
    return null;
  }
  get accelMult() { return this.airborne ? (this.cfg.air_control ?? 1) : 1; }
  /** Before world.collide. Returns true on the frame a jump starts. */
  pre(dt, pos, fall, world, s = {}) {
    this.cool = Math.max(0, this.cool - dt);
    const want = this.queued; this.queued = false;
    if (this.airborne && (fall.vy || 0) < 0 && this.headroom) { // rising: stop at a ceiling
      const free = this.headroom(pos, s.height ?? 1.75);
      if (free < -fall.vy * dt + 0.01) { pos.y += Math.max(0, free - 0.01); fall.vy = 0.001; }
    }
    if (!want || this.airborne || !this.grounded(pos, fall, world) || this.blocked(s)) return false;
    if (this.stamina && !this.stamina.spend(this.cfg.cost, 'jump')) return false;
    const v = this.cfg.takeoff_speed_mps;
    if (world) pos.y = Math.max(pos.y, world.supportAt(pos.x, pos.z, pos.y, undefined, true)); // finish a step-up first
    fall.vy = -v; fall.grounded = false; pos.y += v * dt; // lift off this frame: the collide sees a body above support
    if (this.headroom && this.headroom(pos, s.height ?? 1.75) < 0.01) { pos.y -= v * dt; fall.vy = 0; fall.grounded = true; return false; }
    this.airborne = true; this.cool = this.cfg.cooldown_s; this.jumps++;
    this.onJump?.();
    return true;
  }
  /** After world.collide: detects the landing. */
  post(pos, fall) {
    if (!this.airborne) return false;
    if ((fall.vy || 0) !== 0) { this.lastVy = fall.vy; return false; }
    this.airborne = false; if (fall.grounded === false) fall.grounded = true; // the 2.8 collide has no grounded flag
    const land = Math.max(0, fall.landed || this.lastVy);
    this.onLand?.(land);
    return true;
  }
}

/** Headroom helper for Jump.headroom: metres free above the head, from world.raycast straight up (THREE passed in). */
export function makeHeadroom(THREE, world, far = 1.2) {
  const ray = new THREE.Ray(new THREE.Vector3(), new THREE.Vector3(0, 1, 0)), out = { point: new THREE.Vector3(), normal: new THREE.Vector3() };
  return (pos, height) => { ray.origin.set(pos.x, pos.y + height - 0.05, pos.z); const d = world.raycast(ray, far, out); return d < 0 ? Infinity : d - 0.05; };
}
