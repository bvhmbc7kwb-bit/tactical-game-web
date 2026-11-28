// Projectile ballistics (web-2.3): replaces hitscan. Every round is a pooled projectile integrated each frame
// (gravity + light quadratic drag) and tested with a swept segment (previous -> new position) against the
// targets and the ground, so a fast bullet can never tunnel through anything. Tracers are drawn from the
// projectiles themselves. No allocations while firing.
import * as THREE from 'three';
import { CUBE } from './models.js';

const Z = new THREE.Vector3(0, 0, 1);

/** Pure trajectory step shared by the game and the zero solver: semi-implicit Euler with a = g + (-k |v| v). */
export function stepBallistic(p, v, dt, g, k) {
  const s = Math.hypot(v.x, v.y, v.z);
  v.x -= k * s * v.x * dt; v.y -= (g + k * s * v.y) * dt; v.z -= k * s * v.z * dt;
  p.x += v.x * dt; p.y += v.y * dt; p.z += v.z * dt;
}

/**
 * Launch angle (radians, above the line of sight) so a round fired from `h` meters below the sight line
 * crosses the sight line again at `zero` meters. Solved once at load by bisection on the same integrator.
 */
export function zeroAngle(h, zero, v0, g, k, dt = 1 / 240) {
  const yAt = th => {
    const p = { x: 0, y: -h, z: 0 }, v = { x: v0 * Math.cos(th), y: v0 * Math.sin(th), z: 0 };
    let px = 0, py = -h;
    for (let i = 0; i < 2000 && p.x < zero; i++) { px = p.x; py = p.y; stepBallistic(p, v, dt, g, k); }
    return py + (p.y - py) * (zero - px) / Math.max(1e-9, p.x - px); // interpolate to exactly x = zero
  };
  let lo = 0, hi = 0.02;
  for (let i = 0; i < 50; i++) { const m = (lo + hi) / 2; if (yAt(m) > 0) hi = m; else lo = m; }
  return (lo + hi) / 2;
}

/** Height of the round relative to the sight line at distance x (m), for the docs/HUD. */
export function offsetAt(x, h, th, v0, g, k, dt = 1 / 240) {
  const p = { x: 0, y: -h, z: 0 }, v = { x: v0 * Math.cos(th), y: v0 * Math.sin(th), z: 0 };
  let px = 0, py = -h, t = 0;
  for (let i = 0; i < 4000 && p.x < x; i++) { px = p.x; py = p.y; stepBallistic(p, v, dt, g, k); t += dt; }
  return { y: py + (p.y - py) * (x - px) / Math.max(1e-9, p.x - px), t, v: Math.hypot(v.x, v.y) };
}

export class Projectiles {
  /**
   * cfg: muzzle_velocity_mps, gravity_mps2, drag_k_per_m, max_time_s, max_range_m, pool, tracer_*.
   * targets: Targets (swept raycast); onHit(hit, dir, speed, payload) is called for target and ground impacts.
   * web-2.6: each round can carry its own muzzle velocity, drag and payload (the gun that fired it), so the
   * rifle and the pistol share one pool.
   */
  constructor(scene, targets, cfg, onHit) {
    Object.assign(this, { targets, cfg, onHit });
    this.pool = []; this.next = 0; this.live = 0;
    this.ray = new THREE.Raycaster();
    this._hit = { object: null, point: new THREE.Vector3(), normal: new THREE.Vector3(), ground: false, house: false, panel: null, fixture: null, door: null };
    this._seg = new THREE.Vector3(); this._np = new THREE.Vector3(); this._a = new THREE.Vector3();
    const mat = new THREE.MeshBasicMaterial({ color: 0xffe7a0, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false });
    for (let i = 0; i < cfg.pool; i++) {
      const m = new THREE.Mesh(CUBE, mat);
      m.visible = false; m.frustumCulled = false;
      scene.add(m);
      this.pool.push({ m, live: false, pos: new THREE.Vector3(), vel: new THREE.Vector3(), start: new THREE.Vector3(), age: 0, dist: 0, tracer: true, dying: false, end: new THREE.Vector3(), k: 0, payload: null });
    }
  }

  setAllVisible(v) { for (const b of this.pool) { b.m.visible = v; if (v) { b.m.scale.set(0.012, 0.012, 1); b.m.position.set(0, 1, -2); } } }

  /** Fire one round. When the pool is full the oldest round is recycled (cap = cfg.pool). */
  spawn(origin, dir, tracer = true, v0 = this.cfg.muzzle_velocity_mps, k = this.cfg.drag_k_per_m, payload = null) {
    const b = this.pool[this.next]; this.next = (this.next + 1) % this.pool.length;
    if (!b.live) this.live++;
    b.live = true; b.dying = false; b.age = 0; b.dist = 0; b.tracer = tracer;
    b.pos.copy(origin); b.start.copy(origin);
    b.vel.copy(dir).multiplyScalar(v0); b.k = k; b.payload = payload;
    b.m.visible = false;
    return b;
  }

  update(dt) {
    const c = this.cfg, g = c.gravity_mps2;
    const steps = Math.max(1, Math.ceil(dt / (1 / 120))); // <= 8.3 ms integration steps, each swept
    const h = dt / steps;
    for (const b of this.pool) {
      if (!b.live) continue;
      if (b.dying) { this.kill(b); continue; } // impact streak was shown for one frame
      let hit = null;
      for (let s = 0; s < steps && !hit; s++) {
        const np = this._np.copy(b.pos);
        stepBallistic(np, b.vel, h, g, b.k);
        const seg = this._seg.subVectors(np, b.pos), len = seg.length();
        if (len > 1e-6) {
          this.ray.set(b.pos, seg.divideScalar(len)); this.ray.far = len;
          hit = this.targets.raycast(this.ray, len, this._hit);
        }
        if (hit) {
          b.dist += b.pos.distanceTo(hit.point);
          b.end.copy(hit.point);
          const speed = b.vel.length();
          this._a.copy(b.vel).divideScalar(speed || 1);
          try { this.onHit(hit, this._a, speed, b.payload, b.dist); } catch (e) { console.warn(e); }
        } else { b.dist += len; b.pos.copy(np); }
        b.age += h;
      }
      if (hit) { this.draw(b, b.end); b.dying = true; continue; }
      if (b.age > (b.payload?.maxTime || c.max_time_s) || b.dist > (b.payload?.maxRange || c.max_range_m)) { this.kill(b); continue; }
      this.draw(b, b.pos);
    }
  }

  /** Tracer streak: from the tail behind the head to the head, never behind the muzzle, hidden for the first meters. */
  draw(b, head) {
    const c = this.cfg;
    if (!b.tracer || b.dist < c.tracer_start_m) { b.m.visible = false; return; }
    const tail = Math.min(c.tracer_length_m, b.dist - c.tracer_start_m + 0.5);
    const d = this._seg.copy(b.vel).normalize();
    b.m.quaternion.setFromUnitVectors(Z, d);
    b.m.scale.set(c.tracer_width_m, c.tracer_width_m, Math.max(0.05, tail));
    b.m.position.copy(head).addScaledVector(d, -tail / 2);
    b.m.visible = true;
  }

  kill(b) { b.live = false; b.dying = false; b.m.visible = false; this.live--; }
}
