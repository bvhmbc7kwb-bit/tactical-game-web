// Drivable pickup truck (web-2.7). Arcade model, fixed 120 Hz sub-steps, no physics engine:
//   - bicycle steering (yaw rate = v / wheelbase * tan(steer)), steering lock shrinks with speed, handbrake slide
//   - throttle / brake / reverse with drag; analog triggers
//   - ground: each wheel samples the world floor (lot, curbs, road, store floor); ledges up to climb_m are driven
//     over (curbs 0.16 m bump), anything higher is a wall (pump islands 0.2 m over the lot, walls, pillars, pumps, props)
//   - collision: the truck footprint INCLUDING mirrors as an oriented box vs every blocking world box near it
//     (intact building panels, door leaves, frames, furniture, roadside props); push-out + velocity response
// The truck mesh comes from the roadside prop spec (data/props/world_props.json pickup_truck, placement flagged
// `vehicle`): one merged body mesh, one unlit glow mesh, two steerable front wheels. Materials are the shared voxel /
// glow ones, so no new shader programs. Bullets hit it (metal chips); on foot the player collides with it.
import * as THREE from 'three';
import { mergeBoxes, voxelMaterial } from './models.js';

const DEF = { accel: 7.5, max_speed: 24, reverse_accel: 4.5, max_reverse: 7, brake: 14, drag: 0.012, roll: 0.6, handbrake: 9,
  max_steer_deg: 34, steer_rate: 3.2, steer_falloff_ms: 14, slide: 1.35, climb_m: 0.18, restitution: 0.15,
  chase: { dist: 7.2, height: 2.9, look_h: 1.3, lerp: 6, fov: 68 }, cockpit_fov: 72, enter_range_m: 1.7, step_hz: 120 };
const partBox = p => [0, 1, 2].map(i => p.pos[i] - p.size[i] / 2).concat([0, 1, 2].map(i => p.pos[i] + p.size[i] / 2));
const bbox = list => [0, 1, 2].map(i => Math.min(...list.map(b => b[i]))).concat([3, 4, 5].map(i => Math.max(...list.map(b => b[i]))));
const _v = new THREE.Vector3(), _o = new THREE.Vector3(), _d = new THREE.Vector3(), _c = new THREE.Color();
const METAL = { color: [0.05, 0.05, 0.055], count: 3, size: 0.015, speed: 1.6 };

export class Vehicle {
  constructor(scene, { pl, spec }, tuning = {}) {
    this.T = { ...DEF, ...tuning, chase: { ...DEF.chase, ...(tuning.chase || {}) } };
    this.spec = spec; this.id = pl.id; this.label = pl.label || 'truck'; // prompt: "Enter truck"
    this.spawn = { x: pl.pos[0], y: pl.pos[1], z: pl.pos[2], yaw: (pl.yaw_deg || 0) * Math.PI / 180 };
    const boxes = spec.parts.map(partBox), all = bbox(boxes);
    this.hw = Math.max(-all[0], all[3]); this.hl = Math.max(-all[2], all[5]); this.h = all[4];  // half width incl. mirrors
    // meshes: body (merged), glow (unlit), front wheels (steer pivots)
    this.root = new THREE.Group(); this.root.name = `vehicle:${pl.id}`;
    const front = p => /_(FR|FL)(\d|$)/.test(p.name) || /_(FR|FL)_/.test(p.name);
    const body = spec.parts.filter(p => !p.glow && !front(p)), glow = spec.parts.filter(p => p.glow);
    this.body = new THREE.Mesh(mergeBoxes(body), voxelMaterial()); this.body.name = 'truck_body'; this.root.add(this.body);
    if (glow.length) { this.glow = new THREE.Mesh(mergeBoxes(glow), new THREE.MeshBasicMaterial({ vertexColors: true })); this.glow.name = 'truck_glow'; this.root.add(this.glow); }
    this.wheels = [];
    for (const side of ['FR', 'FL']) {
      const parts = spec.parts.filter(p => p.name.includes(`_${side}`)); if (!parts.length) continue;
      const b = bbox(parts.map(partBox)), c = [(b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2];
      const g = mergeBoxes(parts.map(p => ({ ...p, pos: [p.pos[0] - c[0], p.pos[1] - c[1], p.pos[2] - c[2]] })));
      const m = new THREE.Mesh(g, voxelMaterial()); m.position.fromArray(c); m.name = `wheel_${side}`; this.root.add(m); this.wheels.push(m);
    }
    const tire = k => bbox(spec.parts.filter(p => p.name.startsWith(`tire_${k}`)).map(partBox));
    this.wheelPts = ['FR', 'FL', 'RR', 'RL'].map(k => { const b = tire(k); return [(b[0] + b[3]) / 2, (b[2] + b[5]) / 2]; });
    this.wheelbase = Math.abs(this.wheelPts[0][1] - this.wheelPts[2][1]) || 3.6;
    this.track = Math.abs(this.wheelPts[0][0] - this.wheelPts[1][0]) || 1.7;
    const gh = spec.parts.find(p => p.name === 'greenhouse'), g0 = gh ? partBox(gh) : [-0.9, 1.25, -0.7, 0.9, 1.9, 1.0];
    this.seat = [g0[3] - 0.45, g0[1] + 0.36, (g0[2] + g0[5]) / 2 - 0.05];          // driver eye (left-hand drive: +x side)
    this.door = [this.hw + 0.55, 0, this.seat[2]];                                     // where you step out (driver side)
    this.bullets = (spec.bullets || [{ box: all, mat: 'metal' }]).map(x => x.box);
    scene.add(this.root);
    this.chaseCam = new THREE.PerspectiveCamera(this.T.chase.fov, 1, 0.1, 400); this.chaseCam.name = 'chase_cam';
    this.camMode = 'chase'; this.lookYaw = 0; this.lookPitch = 0; this.lookIdle = 0;
    this.driver = null; this.stats = { impacts: 0, maxSpeed: 0, dist: 0, steps: 0 };
    this.reset(false);
  }

  get forward() { return _v.set(Math.sin(this.yaw), 0, Math.cos(this.yaw)); }
  get kmh() { return Math.abs(this.speed) * 3.6; }
  /** Local (truck) point -> world, yaw only. */
  toWorld(x, y, z, out = new THREE.Vector3()) { const s = Math.sin(this.yaw), c = Math.cos(this.yaw); return out.set(this.pos.x + x * c + z * s, this.pos.y + y, this.pos.z - x * s + z * c); }

  reset(keepDriver = true) {
    this.pos = new THREE.Vector3(this.spawn.x, this.spawn.y, this.spawn.z); this.yaw = this.spawn.yaw;
    this.speed = 0; this.steer = 0; this.pitch = 0; this.roll = 0; this.vy = 0; this.acc = 0; this.stuckT = 0;
    if (!keepDriver) this.driver = null;
    this.pose();
  }

  // ------------------------------------------------------------------ driving
  /** ctl = { throttle 0..1, brake 0..1, steer -1..1 (+ = right), handbrake } (null = parked: engine off, brakes on). */
  update(dt, ctl, world) {
    const T = this.T, h = 1 / T.step_hz;
    this.acc += Math.min(dt, 0.1);
    while (this.acc >= h) { this.acc -= h; this.step(h, ctl, world); this.stats.steps++; }
    this.pose();
  }
  step(h, ctl, world) {
    const T = this.T, c = ctl || { throttle: 0, brake: 0, steer: 0, handbrake: true };
    // steering: lock shrinks with speed, rate-limited
    const lock = T.max_steer_deg * Math.PI / 180 / (1 + Math.abs(this.speed) / T.steer_falloff_ms);
    const want = c.steer * lock;
    this.steer += Math.max(-T.steer_rate * h, Math.min(T.steer_rate * h, want - this.steer));
    // longitudinal
    let a = 0; const v = this.speed;
    if (c.throttle > 0) a += v < -0.3 ? T.brake * c.throttle : T.accel * c.throttle * Math.max(0, 1 - v / T.max_speed);
    if (c.brake > 0) a -= v > 0.3 ? T.brake * c.brake : T.reverse_accel * c.brake * Math.max(0, 1 + v / T.max_reverse);
    if (c.handbrake) a -= Math.sign(v) * Math.min(Math.abs(v) / h, T.handbrake);
    const res = (T.roll + T.drag * v * v) * Math.sign(v);
    this.speed = v + a * h;
    if (Math.abs(this.speed) <= Math.abs(res * h) && !c.throttle && !c.brake) this.speed = 0; else this.speed -= res * h;
    // yaw (bicycle model; + steer = right = yaw decreasing); handbrake lets the rear step out
    const yawRate = -(this.speed / this.wheelbase) * Math.tan(this.steer) * (c.handbrake && Math.abs(this.speed) > 3 ? T.slide : 1);
    this.yaw += yawRate * h;
    const f = this.forward;
    const px = this.pos.x, pz = this.pos.z;
    this.pos.x += f.x * this.speed * h; this.pos.z += f.z * this.speed * h;
    this.collide(world);
    this.stats.dist += Math.hypot(this.pos.x - px, this.pos.z - pz);
    this.stats.maxSpeed = Math.max(this.stats.maxSpeed, Math.abs(this.speed));
    // ground: wheel contact heights (step onto ledges <= climb), smooth vertical, pitch / roll from the 4 contacts
    const g = this.wheelPts.map(([x, z]) => { const w = this.toWorld(x, 0, z, _o); return world.supportAt(w.x, w.z, this.pos.y, T.climb_m); });
    const target = (g[0] + g[1] + g[2] + g[3]) / 4;
    if (target > this.pos.y) { this.pos.y += Math.min(target - this.pos.y, 2.5 * h + (target - this.pos.y) * 12 * h); this.vy = 0; }
    else { this.vy += 9.8 * h; this.pos.y = Math.max(target, this.pos.y - this.vy * h); if (this.pos.y === target) this.vy = 0; }
    const pt = Math.atan2(((g[2] + g[3]) - (g[0] + g[1])) / 2, this.wheelbase), rl = Math.atan2(((g[1] + g[3]) - (g[0] + g[2])) / 2, this.track);
    this.pitch += (pt - this.pitch) * Math.min(1, 10 * h); this.roll += (rl - this.roll) * Math.min(1, 10 * h);
  }

  /** Oriented footprint (incl. mirrors) vs every blocking box near the truck (SAT in XZ), 3 passes. */
  collide(world) {
    const T = this.T, top = this.pos.y + this.h, low = this.pos.y + T.climb_m;
    for (let pass = 0; pass < 3; pass++) {
      const f = this.forward, fx = f.x, fz = f.z, rx = -fz, rz = fx; // r = right
      let best = null;
      world.forEachBlocker(this.pos.x, this.pos.z, this.hl + 1, b => {
        if (b[4] <= low || b[1] >= top) return;                  // ledge we drive over, or overhead (canopy)
        const bx = (b[0] + b[3]) / 2, bz = (b[2] + b[5]) / 2, ex = (b[3] - b[0]) / 2, ez = (b[5] - b[2]) / 2;
        const dx = bx - this.pos.x, dz = bz - this.pos.z;
        let minO = Infinity, nx = 0, nz = 0;
        const axes = [[1, 0], [0, 1], [fx, fz], [rx, rz]];
        for (const [ax, az] of axes) {
          const rA = Math.abs(fx * ax + fz * az) * this.hl + Math.abs(rx * ax + rz * az) * this.hw;
          const rB = Math.abs(ax) * ex + Math.abs(az) * ez, d = dx * ax + dz * az;
          const o = rA + rB - Math.abs(d);
          if (o <= 0) return;
          if (o < minO) { minO = o; const s = d > 0 ? -1 : 1; nx = ax * s; nz = az * s; }
        }
        if (!best || minO > best.o) best = { o: minO, nx, nz, b };
      });
      if (!best) return;
      this.pos.x += best.nx * (best.o + 1e-4); this.pos.z += best.nz * (best.o + 1e-4);
      const vx = fx * this.speed, vz = fz * this.speed, vn = vx * best.nx + vz * best.nz;
      if (vn < 0) {
        const nvx = vx - (1 + T.restitution) * vn * best.nx, nvz = vz - (1 + T.restitution) * vn * best.nz;
        this.speed = (nvx * fx + nvz * fz) * 0.92;
        if (-vn > 2) { this.stats.impacts++; this.stats.lastHit = best.b.slice(); this.onImpact?.(-vn); }
      }
    }
  }

  pose() {
    this.root.position.copy(this.pos);
    this.root.rotation.set(0, 0, 0); this.root.rotateY(this.yaw); this.root.rotateX(this.pitch); this.root.rotateZ(this.roll);
    for (const w of this.wheels) w.rotation.y = -this.steer;
    this.root.updateMatrixWorld(true);
  }

  // ------------------------------------------------------------------ people
  /** Is the player (feet at pos, looking along fwd) close enough to the truck to get in? */
  canEnter(pos, fwd) {
    if (this.driver) return false;
    const s = Math.sin(this.yaw), c = Math.cos(this.yaw), dx = pos.x - this.pos.x, dz = pos.z - this.pos.z;
    const lx = dx * c - dz * s, lz = dx * s + dz * c;   // world -> local
    const qx = Math.max(-this.hw, Math.min(this.hw, lx)), qz = Math.max(-this.hl, Math.min(this.hl, lz));
    if (Math.hypot(lx - qx, lz - qz) > this.T.enter_range_m || Math.abs(pos.y - this.pos.y) > 1.2) return false;
    _d.set(this.pos.x - pos.x, 0, this.pos.z - pos.z).normalize();
    return _d.x * fwd.x + _d.z * fwd.z > -0.2 || Math.hypot(lx - qx, lz - qz) < 0.6;
  }
  /** Free spot to step out to (driver side first), or null. `free(x, z, y)` tests the world for the player. */
  exitSpot(free) {
    const cands = [[this.hw + 0.55, this.seat[2]], [-this.hw - 0.55, this.seat[2]], [this.hw + 0.55, -1.2], [-this.hw - 0.55, -1.2], [0, -this.hl - 0.7], [0, this.hl + 0.7]];
    for (const [x, z] of cands) { const w = this.toWorld(x, 0, z); if (free(w.x, w.z, this.pos.y)) return w; }
    return null;
  }
  /** On foot: push the player circle out of the truck footprint (when nobody is driving it). */
  pushOut(pos, radius, height) {
    if (this.driver || pos.y > this.pos.y + this.h - 0.2 || pos.y + height < this.pos.y) return;
    const s = Math.sin(this.yaw), c = Math.cos(this.yaw), dx = pos.x - this.pos.x, dz = pos.z - this.pos.z;
    let lx = dx * c - dz * s, lz = dx * s + dz * c;
    const hw = this.hw - 0.08, hl = this.hl; // body side (mirrors are above the player's hips)
    const qx = Math.max(-hw, Math.min(hw, lx)), qz = Math.max(-hl, Math.min(hl, lz));
    let ox = lx - qx, oz = lz - qz; const d = Math.hypot(ox, oz);
    if (d >= radius) return;
    if (d > 1e-6) { lx = qx + ox / d * radius; lz = qz + oz / d * radius; }
    else { const px = hw - Math.abs(lx), pz = hl - Math.abs(lz); if (px < pz) lx = Math.sign(lx || 1) * (hw + radius); else lz = Math.sign(lz || 1) * (hl + radius); }
    pos.x = this.pos.x + lx * c + lz * s; pos.z = this.pos.z - lx * s + lz * c;
  }

  // ------------------------------------------------------------------ bullets
  raycast(ray, far, out) {
    const s = Math.sin(this.yaw), c = Math.cos(this.yaw);
    const ox = ray.origin.x - this.pos.x, oy = ray.origin.y - this.pos.y, oz = ray.origin.z - this.pos.z;
    const o = [ox * c - oz * s, oy, ox * s + oz * c], d = [ray.direction.x * c - ray.direction.z * s, ray.direction.y, ray.direction.x * s + ray.direction.z * c];
    let best = far, ax = -1, sgn = 0;
    for (const b of this.bullets) {
      let t0 = -Infinity, t1 = Infinity, a = -1, ok = true;
      for (let i = 0; i < 3 && ok; i++) {
        const inv = 1 / d[i]; let u = (b[i] - o[i]) * inv, w = (b[i + 3] - o[i]) * inv;
        if (u > w) { const t = u; u = w; w = t; }
        if (u > t0) { t0 = u; a = i; } if (w < t1) t1 = w; if (t0 > t1) ok = false;
      }
      if (ok && t0 >= 0 && t0 < best) { best = t0; ax = a; sgn = -Math.sign(d[a]); }
    }
    if (ax < 0) return -1;
    out.house = true; out.ground = false; out.object = null; out.panel = null; out.fixture = null; out.door = null; out.prop = null; out.building = null; out.vehicle = this;
    ray.at(best, out.point);
    const n = [0, 0, 0]; n[ax] = sgn; out.normal.set(n[0] * c + n[2] * s, n[1], -n[0] * s + n[2] * c);
    return best;
  }
  hit(h, destruction) { this.stats.hits = (this.stats.hits || 0) + 1; destruction?.chips(h.point, h.normal, METAL, Math.max(0, this.pos.y)); return { kind: 'metal', broken: false }; }

  // ------------------------------------------------------------------ cameras
  /** Chase camera (smoothed, orbit with look input, returns behind after a moment) or first-person from the seat. */
  updateCamera(dt, st, eye) {
    const lx = (st?.lookX || 0) + (st?.gpLookX || 0), ly = (st?.lookY || 0) + (st?.gpLookY || 0);
    if (Math.abs(lx) + Math.abs(ly) > 1e-4) { this.lookYaw -= lx; this.lookPitch = Math.max(-0.5, Math.min(0.7, this.lookPitch - ly)); this.lookIdle = 0; }
    else if ((this.lookIdle += dt) > 1.5 && this.camMode === 'chase') { this.lookYaw *= Math.exp(-3 * dt); this.lookPitch *= Math.exp(-3 * dt); }
    if (this.camMode === 'chase') {
      const C = this.T.chase, yaw = this.yaw + this.lookYaw;
      const want = _o.set(this.pos.x - Math.sin(yaw) * C.dist * Math.cos(this.lookPitch), this.pos.y + C.height + Math.sin(this.lookPitch) * C.dist, this.pos.z - Math.cos(yaw) * C.dist * Math.cos(this.lookPitch));
      const cam = this.chaseCam;
      if (!this.camInit) { cam.position.copy(want); this.camInit = true; } else cam.position.lerp(want, 1 - Math.exp(-C.lerp * dt));
      cam.position.y = Math.max(cam.position.y, this.pos.y + 0.6);
      cam.lookAt(this.pos.x, this.pos.y + C.look_h, this.pos.z);
      return cam;
    }
    const p = this.toWorld(this.seat[0], this.seat[1], this.seat[2], _o);
    eye.position.copy(p);
    eye.rotation.set(this.lookPitch * 0.8 - this.pitch, this.yaw + Math.PI + this.lookYaw, -this.roll, 'YXZ');
    eye.fov = this.T.cockpit_fov; eye.updateProjectionMatrix();
    return eye;
  }
}
