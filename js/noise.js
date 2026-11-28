// web-2.9 noise: anything loud calls noise.emit(kind, pos, radius_m). Listeners (the zombies) get every event; the
// radii come from data (data/noise.json + per-weapon noise in data/weapons.json). The debug view (Advanced > Show
// noise rings) draws a fading ring per event from a small fixed pool, on the same additive/basic program as the muzzle
// flash (no new shader). emitMovement / emitTruck are helpers called every frame; they rate-limit themselves.
import * as THREE from 'three';

export class Noise {
  constructor(scene, cfg) {
    this.cfg = cfg; this.listeners = []; this.debug = false; this.stats = { events: 0, byKind: {} }; this.last = null;
    this.moveT = 0; this.truckT = 0;
    const D = cfg.debug || {}, g = new THREE.RingGeometry(0.96, 1.0, 48, 1); g.rotateX(-Math.PI / 2);
    this.rings = Array.from({ length: D.pool || 12 }, (_, i) => {
      const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
      m.name = `noise_ring_${i}`; m.visible = false; m.renderOrder = 3; m.userData.t = 0; scene.add(m); return m;
    });
    this.ringI = 0;
  }
  on(f) { this.listeners.push(f); }
  /** One noise event. pos = {x, y, z}; radius in metres (<= 0 = nothing). */
  emit(kind, pos, radius) {
    if (!(radius > 0)) return null;
    const e = { kind, x: pos.x, y: pos.y || 0, z: pos.z, radius };
    this.stats.events++; this.stats.byKind[kind] = (this.stats.byKind[kind] || 0) + 1; this.last = e;
    for (const f of this.listeners) f(e);
    if (this.debug) this.ring(e);
    return e;
  }
  shot(pos, def, suppressed) {
    const N = def?.noise || {};
    const r = suppressed ? (N.suppressed_m ?? (N.shot_m ?? this.cfg.shot_default_m) * 0.3) : (N.shot_m ?? this.cfg.shot_default_m);
    return this.emit('shot', pos, r);
  }
  /** [3.1] noise.json surface_mult for a surface tag (1 when untagged / missing). */
  surfaceMult(s) { const M = this.cfg.surface_mult; return M ? (M[s] ?? M.default ?? 1) : 1; }
  /** Player footsteps / aiming, every move.interval_s while it applies. */
  emitMovement(dt, pos, { speed = 0, sprinting = false, crouched = false, aiming = false, surface = null }) {
    const M = this.cfg.move; this.moveT -= dt; if (this.moveT > 0) return null;
    const moving = speed >= M.min_speed_mps;
    // [3.1] footsteps x noise.json surface_mult (grass 0.7 .. glass 1.5); aiming / standing still are not footsteps
    let r = moving ? (sprinting ? M.sprint_m : crouched ? M.crouch_m : M.walk_m) * this.surfaceMult(surface) : 0, kind = 'move';
    if (aiming) { if (r < M.aim_m) kind = 'aim'; r = Math.max(r, M.aim_m); }
    if (!(r > 0)) return null;
    this.moveT = M.interval_s;
    return this.emit(kind, pos, r);
  }
  /** Truck engine (by speed 0..1) every truck.interval_s while someone drives; horn = its own event on press. */
  emitTruck(dt, pos, speed01, horn) {
    const T = this.cfg.truck; let e = null;
    if (horn && !this.hornDown) e = this.emit('horn', pos, T.horn_m);
    this.hornDown = horn;
    this.truckT -= dt; if (this.truckT > 0) return e;
    this.truckT = horn ? T.interval_s / 2 : T.interval_s;
    return this.emit(horn ? 'horn' : 'truck', pos, horn ? T.horn_m : T.engine_idle_m + (T.engine_max_m - T.engine_idle_m) * Math.min(1, speed01)) || e;
  }
  ring(e) {
    const m = this.rings[this.ringI++ % this.rings.length], c = this.cfg.debug?.colors?.[e.kind] || [1, 1, 1];
    m.position.set(e.x, e.y + 0.08, e.z); m.scale.setScalar(e.radius); m.material.color.setRGB(...c); m.userData.t = this.cfg.debug?.ring_s || 1.2; m.visible = true;
  }
  update(dt) {
    for (const m of this.rings) if (m.visible) { m.userData.t -= dt; m.material.opacity = Math.max(0, m.userData.t / (this.cfg.debug?.ring_s || 1.2)) * 0.9; if (m.userData.t <= 0 || !this.debug) m.visible = false; }
  }
}
