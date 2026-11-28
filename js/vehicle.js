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
  constructor(scene, { pl, spec }, tuning = {}, opts = {}) {
    this.T = { ...DEF, ...tuning, chase: { ...DEF.chase, ...(tuning.chase || {}) } };
    this.spec = spec; this.id = pl.id; this.label = pl.label || 'truck'; // prompt: "Enter truck"
    this.spawn = { x: pl.pos[0], y: pl.pos[1], z: pl.pos[2], yaw: (pl.yaw_deg || 0) * Math.PI / 180 };
    const boxes = spec.parts.map(partBox), all = bbox(boxes);
    this.hw = Math.max(-all[0], all[3]); this.hl = Math.max(-all[2], all[5]); this.h = all[4];  // half width incl. mirrors
    // [3.1] #30: what the player can stand on / walk into on top of the truck (roof, hood, bed floor, bed sides, cab
    // back): the solid exterior parts (not the cab interior, not tiny trim) as local boxes
    this.standBoxes = spec.parts.filter(p => p.role !== 'cab' && Math.max(...p.size) >= 0.05 && Math.min(p.size[0], p.size[2]) >= 0.02).map(partBox);
    // meshes (web-2.9): body, glass (hidden in the cab view), cab interior (only in the cab view), steering wheel +
    // gauge needles (pivots), lamp groups (head / tail / brake / reverse / marker / dash: unlit, brightness per frame),
    // front wheels (steer pivots). All on the shared voxel / glow programs: no new shader.
    this.root = new THREE.Group(); this.root.name = `vehicle:${pl.id}`;
    const front = p => /_(FR|FL)(\d|$)/.test(p.name) || /_(FR|FL)_/.test(p.name);
    const piv = /^(steer|needle_)/;
    const body = spec.parts.filter(p => !p.glow && !front(p) && p.role !== 'glass' && p.role !== 'cab' && !piv.test(p.role || ''));
    this.body = new THREE.Mesh(mergeBoxes(body), voxelMaterial()); this.body.name = 'truck_body'; this.root.add(this.body);
    const glass = spec.parts.filter(p => p.role === 'glass');
    const G = spec.glass;
    if (G?.see_through && opts.glassMat && glass.length) {
      // [3.1] tinted see-through glass (Fabricator spec.glass): the SHARED building-glass material (DestructionSystem
      // .material(opacity), Lambert transparent, depthWrite off) on ONE InstancedMesh of a unit cube, one instance per
      // glass part, instance colour = tint. Same program as the building windows: 0 new programs, 1 draw call. Drawn in
      // the cab view too (you see out through it).
      const m = this.glass = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), opts.glassMat, glass.length);
      const M = new THREE.Matrix4(), q = new THREE.Quaternion(), P = new THREE.Vector3(), S = new THREE.Vector3(), c = new THREE.Color().setRGB(...(G.tint || [0.22, 0.27, 0.3]));
      glass.forEach((p, i) => { m.setMatrixAt(i, M.compose(P.fromArray(p.pos), q, S.fromArray(p.size))); m.setColorAt(i, c); });
      m.renderOrder = G.render_order ?? 3; m.name = 'truck_glass'; this.glassSeeThrough = G.cab_view === 'draw'; this.root.add(m);
    } else { this.glass = new THREE.Mesh(mergeBoxes(glass.length ? glass : [{ pos: [0, 1.5, 0], size: [0.01, 0.01, 0.01], color: [0, 0, 0] }]), voxelMaterial()); this.glass.name = 'truck_glass'; this.root.add(this.glass); }
    const cabParts = spec.parts.filter(p => p.role === 'cab' && !p.glow);
    this.cab = new THREE.Group(); this.cab.name = 'truck_cab'; this.root.add(this.cab); this.cab.visible = false;
    if (cabParts.length) this.cab.add(new THREE.Mesh(mergeBoxes(cabParts), voxelMaterial()));
    this.lamps = {};
    const glowMat = () => new THREE.MeshBasicMaterial({ vertexColors: true }); // per group: its colour multiplier = brightness
    for (const p of spec.parts.filter(p => p.glow && !piv.test(p.role || ''))) (this.lamps[p.light || 'marker'] ||= []).push(p);
    for (const [k, parts] of Object.entries(this.lamps)) {
      const m = new THREE.Mesh(mergeBoxes(parts), glowMat()); m.name = `truck_lamp_${k}`;
      (k === 'dash' ? this.cab : this.root).add(m); this.lamps[k] = m;
    }
    this.glow = this.lamps.head || null; // (2.7 name kept for tools)
    // pivots: the steering wheel turns about the column (local z), needles about their gauge centre
    const pivot = (parts, c, mat, parent) => {
      const g = mergeBoxes(parts.map(p => ({ ...p, pos: [p.pos[0] - c[0], p.pos[1] - c[1], p.pos[2] - c[2]] })));
      const m = new THREE.Mesh(g, mat); m.position.set(c[0], c[1], c[2]); parent.add(m); return m;
    };
    const sw = spec.parts.filter(p => p.role === 'steer');
    this.steerWheel = sw.length ? pivot(sw, spec.steer_center || [0.42, 1.17, 0.92], voxelMaterial(), this.cab) : null;
    this.needles = {};
    for (const [k, G] of Object.entries(spec.gauges || {})) {
      const parts = spec.parts.filter(p => p.role === `needle_${k}`); if (!parts.length) continue;
      const z = parts[0].pos[2]; const m = pivot(parts, [G.center[0], G.center[1], z], glowMat(), this.cab);
      m.userData = { ...G }; this.needles[k] = m;
    }
    this.lightsOn = false; this.braking = 0; this.reversing = false; this.night = 0; this.invert = { x: false, y: false };
    this.beams = spec.lamps?.beam ? this.makeBeamShells(spec.lamps.head || [], spec.lamps.beam) : this.makeBeams(spec.lamps?.head || []);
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
    this.seat = spec.seat_eye ? [...spec.seat_eye] : [0.45, 1.6, 0.1];             // driver eye (left-hand drive: +x side)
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
  get mph() { return Math.abs(this.speed) * 2.236936; } // web-2.9: the HUD + dash speedometer read mph
  /** Local (truck) point -> world, yaw only. */
  toWorld(x, y, z, out = new THREE.Vector3()) { const s = Math.sin(this.yaw), c = Math.cos(this.yaw); return out.set(this.pos.x + x * c + z * s, this.pos.y + y, this.pos.z - x * s + z * c); }

  reset(keepDriver = true) {
    this.pos = new THREE.Vector3(this.spawn.x, this.spawn.y, this.spawn.z); this.yaw = this.spawn.yaw;
    this.speed = 0; this.steer = 0; this.rpm = 0; this.throttle = 0; this.braking = 0; this.reversing = false; this.pitch = 0; this.roll = 0; this.vy = 0; this.acc = 0; this.stuckT = 0;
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
    this.throttle = c.throttle || 0; this.braking = ctl ? Math.max(this.speed > 0.3 ? c.brake || 0 : 0, this.speed < -0.3 ? c.throttle || 0 : 0, c.handbrake ? 1 : 0) : 0;
    this.reversing = !!ctl && this.speed < -0.2;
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
    if (this.steerWheel) this.steerWheel.rotation.z = this.steer * 7; // ~13:1, exaggerated so you see it; + rotation.z = clockwise for the driver (seen from -z) = steering right
    const N = this.needles;
    if (N.speed) N.speed.rotation.z = -(N.speed.userData.sweep_deg / 2 - Math.min(1, this.mph / N.speed.userData.max_mph) * N.speed.userData.sweep_deg) * Math.PI / 180;
    if (N.tach) { this.rpm += ((this.driver ? 0.12 + 0.7 * Math.min(1, Math.abs(this.speed) / this.T.max_speed) + 0.18 * (this.throttle || 0) : 0) - (this.rpm || 0)) * 0.15; N.tach.rotation.z = -(N.tach.userData.sweep_deg / 2 - Math.min(1, this.rpm) * N.tach.userData.sweep_deg) * Math.PI / 180; }
    this.updateLamps();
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
  /** world -> local (x, z) */
  toLocalXZ(x, z) { const s = Math.sin(this.yaw), c = Math.cos(this.yaw), dx = x - this.pos.x, dz = z - this.pos.z; return [dx * c - dz * s, dx * s + dz * c]; }
  /** [3.1] #30 player support on the truck: highest solid part top under (x, z) that a body at y can step onto (0 = none). */
  supportAt(x, z, y, up = 0.35) {
    const [lx, lz] = this.toLocalXZ(x, z); if (Math.abs(lx) > this.hw + 0.05 || Math.abs(lz) > this.hl + 0.05) return 0;
    let s = 0; const ly = y - this.pos.y;
    for (const b of this.standBoxes) if (lx >= b[0] && lx <= b[3] && lz >= b[2] && lz <= b[5] && b[4] <= ly + up + 1e-4 && b[4] > s) s = b[4];
    return s > 0 ? this.pos.y + s : 0;
  }
  /** On foot: push the player circle out of the truck footprint (when nobody is driving it). [3.1] #30: a player up ON
   *  the truck (roof / hood / bed) is only pushed out of the parts that stick up above their feet (the cab back from the
   *  bed), in the truck's frame - never off the whole footprint. */
  pushOut(pos, radius, height) {
    if (!this.driver && pos.y >= this.pos.y + 0.6 && pos.y <= this.pos.y + this.h + 0.05) {
      let [lx, lz] = this.toLocalXZ(pos.x, pos.z); const ly = pos.y - this.pos.y; let moved = false;
      if (Math.abs(lx) > this.hw + radius || Math.abs(lz) > this.hl + radius) return;
      for (const b of this.standBoxes) {
        if (b[4] <= ly + 0.35 || b[1] >= ly + height) continue;
        const qx = Math.max(b[0], Math.min(lx, b[3])), qz = Math.max(b[2], Math.min(lz, b[5])), ox = lx - qx, oz = lz - qz, d = Math.hypot(ox, oz);
        if (d >= radius || d < 1e-6) continue;
        lx = qx + ox / d * radius; lz = qz + oz / d * radius; moved = true;
      }
      if (moved) { const s = Math.sin(this.yaw), c = Math.cos(this.yaw); pos.x = this.pos.x + lx * c + lz * s; pos.z = this.pos.z - lx * s + lz * c; }
      return;
    }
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
    // web-2.9: the chase camera's orbit follows the menu setting (Look & camera > Driving camera). Default = not
    // inverted: stick / mouse down = the view looks down (the camera rises behind the truck), the same as on foot.
    // 2.8 did the opposite (= the "inverted" option). Horizontal can be inverted on its own. The cab view is unaffected.
    const chase = this.camMode === 'chase', ix = chase && this.invert.x ? -1 : 1, iy = chase ? (this.invert.y ? 1 : -1) : 1;
    if (Math.abs(lx) + Math.abs(ly) > 1e-4) { this.lookYaw -= lx * ix; this.lookPitch = Math.max(-0.5, Math.min(0.7, this.lookPitch - ly * iy)); this.lookIdle = 0; }
    else if ((this.lookIdle += dt) > 1.5 && this.camMode === 'chase') { this.lookYaw *= Math.exp(-3 * dt); this.lookPitch *= Math.exp(-3 * dt); }
    const inCab = this.camMode !== 'chase' && !!this.driver;
    this.glass.visible = !inCab || !!this.glassSeeThrough; this.cab.visible = inCab; // [3.1] see-through glass stays in the cab view
    if (this.camMode === 'chase') {
      const C = this.T.chase, yaw = this.yaw + this.lookYaw;
      const want = _o.set(this.pos.x - Math.sin(yaw) * C.dist * Math.cos(this.lookPitch), this.pos.y + C.height + Math.sin(this.lookPitch) * C.dist, this.pos.z - Math.cos(yaw) * C.dist * Math.cos(this.lookPitch));
      const cam = this.chaseCam;
      if (!this.camInit) { cam.position.copy(want); this.camInit = true; } else cam.position.lerp(want, 1 - Math.exp(-C.lerp * dt));
      cam.position.y = Math.max(cam.position.y, this.pos.y + 0.6);
      cam.lookAt(this.pos.x, this.pos.y + C.look_h, this.pos.z);
      this.updateBeams(cam);
      return cam;
    }
    const p = this.toWorld(this.seat[0], this.seat[1], this.seat[2], _o);
    eye.position.copy(p);
    eye.rotation.set(this.lookPitch * 0.8 - this.pitch, this.yaw + Math.PI + this.lookYaw, -this.roll, 'YXZ');
    eye.fov = this.T.cockpit_fov; eye.updateProjectionMatrix();
    this.updateBeams(eye);
    return eye;
  }

  // ------------------------------------------------------------------ lamps (web-2.9)
  /** Lamp brightness (colour multiplier on each unlit group): head = on / off, tail = parking glow, brighter when
   * braking, brake (3rd light) = braking only, reverse = reversing, dash = with the engine. Night (0..1) makes lit
   * lamps punch a bit harder (they are unlit, so this only scales the multiplier). */
  updateLamps() {
    const L = this.lamps, T = this.T.lamps || {}, on = this.lightsOn && !!this.driver, k = 1 + (this.night || 0) * (T.night_boost ?? 0.6);
    const set = (m, v) => { if (m) m.material.color.setScalar(v); };
    set(L.head, on ? (T.head_on ?? 1.6) * k : (T.off ?? 0.3));
    set(L.tail, this.braking > 0.05 ? (T.tail_brake ?? 2.2) * k : on ? (T.tail_on ?? 0.9) * k : (T.off ?? 0.3));
    set(L.brake, this.braking > 0.05 ? (T.tail_brake ?? 2.2) * k : (T.off ?? 0.3) * 0.6);
    set(L.reverse, this.reversing ? (T.reverse_on ?? 1.4) * k : (T.off ?? 0.3) * 0.5);
    set(L.marker, on ? 1.0 * k : (T.off ?? 0.3) * 1.5);
    set(L.dash, this.driver ? 1.0 : 0.15);
    for (const b of this.beams || []) b.visible = on && (this.night || 0) > 0.05;
    if (this.beams) this.beamMat.opacity = (this.beamPeak ?? T.beam_opacity ?? 0.16) * Math.min(1, (this.night || 0) * 1.4);
  }
  /** Cheap fake beams: two additive cones in front of the headlamps (the real light is the one shared spot, see
   * claimSpot). Same additive / basic program as the muzzle flash. */
  makeBeams(heads) {
    if (!heads.length) return [];
    const T = this.T.lamps || {}, len = T.beam_len_m ?? 9, rad = T.beam_radius_m ?? 2.2;
    const g = new THREE.ConeGeometry(rad, len, 12, 1, true); g.translate(0, -len / 2, 0); g.rotateX(-Math.PI / 2 + 0.06); // apex at the lamp, opening forward (+z), dipped a little
    this.beamMat = new THREE.MeshBasicMaterial({ color: 0xfff1c8, transparent: true, opacity: 0.16, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    return heads.map((h, i) => { const m = new THREE.Mesh(g, this.beamMat); m.position.set(h[0], h[1], h[2]); m.name = `truck_beam_${i}`; m.visible = false; m.renderOrder = 2; this.root.add(m); return m; });
  }
  /** [3.1] Fabricator beams (spec.lamps.beam): per head lamp 3 FrontSide elliptical shells (r0 at the lens -> rx x ry at
   *  len, dipped dip_deg, toed out toe_deg) + a ground pool of flat elliptical rings, ALL merged into ONE geometry = one
   *  draw call. Per-shell opacity is baked into vertex colours (additive: colour x alpha), the material opacity is the
   *  peak x night ramp. MeshBasicMaterial + vertex colours = the existing glow program (0 new programs). */
  makeBeamShells(heads, B) {
    const pos = [], col = [], idx = [], C = this.T.lamps?.beam_color || [1, 0.95, 0.82];
    const peak = Math.max(...B.shells.map(s => s.opacity), ...(B.ground_pool?.rings || []).map(r => r.opacity));
    const seg = B.segments || 16, dip = (B.dip_deg ?? 3.5) * Math.PI / 180, toe = (B.toe_deg ?? 2) * Math.PI / 180, v = new THREE.Vector3(), e = new THREE.Euler();
    const push = (x, y, z, k) => { pos.push(x, y, z); col.push(C[0] * k, C[1] * k, C[2] * k); return pos.length / 3 - 1; };
    for (const h of heads) {
      e.set(dip, Math.sign(h[0] || 1) * toe, 0, 'YXZ');
      for (const s of B.shells) {
        const k = s.opacity / peak, base = pos.length / 3;
        for (let i = 0; i <= seg; i++) {
          const a = i / seg * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
          v.set(ca * s.r0, sa * s.r0, 0).applyEuler(e); push(h[0] + v.x, h[1] + v.y, h[2] + v.z, k);
          v.set(ca * s.rx, sa * s.ry, s.len).applyEuler(e); push(h[0] + v.x, h[1] + v.y, h[2] + v.z, 0); // fades to 0 at the far rim
        }
        for (let i = 0; i < seg; i++) { const a = base + i * 2; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); } // outward faces (FrontSide)
      }
    }
    const P = B.ground_pool;
    if (P) for (const r of P.rings) { // flat elliptical discs on the road in front of the truck, facing up
      const s = P.segments || 20, k = r.opacity / peak, c0 = push(0, P.ground_y ?? 0.03, P.center_z ?? 7, k);
      for (let i = 0; i <= s; i++) { const a = i / s * Math.PI * 2; push(Math.cos(a) * r.rx, P.ground_y ?? 0.03, (P.center_z ?? 7) + Math.sin(a) * r.rz, 0); }
      for (let i = 0; i < s; i++) idx.push(c0, c0 + 2 + i, c0 + 1 + i);
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.setIndex(idx);
    this.beamMat = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: peak, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.FrontSide });
    this.beamPeak = peak;
    const m = new THREE.Mesh(g, this.beamMat); m.name = 'truck_beams'; m.visible = false; m.renderOrder = 2; this.root.add(m);
    return [m];
  }
  updateBeams() { /* beams are children of the truck: nothing per camera yet (kept as a hook) */ }
  /** Headlights = the ONE flashlight SpotLight, moved onto the truck while you drive with the lights on (the light
   * count never changes, so no shader is rebuilt). release() puts it back on the gun. */
  claimSpot(spot) {
    const T = this.T.lamps || {};
    if (!this._spotSave) this._spotSave = { parent: spot.parent, tparent: spot.target.parent, pos: spot.position.clone(), tpos: spot.target.position.clone(), angle: spot.angle, distance: spot.distance, penumbra: spot.penumbra, decay: spot.decay, color: spot.color.clone() };
    this.root.add(spot); this.root.add(spot.target);
    spot.position.set(0, T.spot_y ?? 1.0, T.spot_z ?? 2.6); spot.target.position.set(0, 0, (T.spot_z ?? 2.6) + (T.spot_aim_m ?? 16));
    spot.angle = (T.spot_angle_deg ?? 34) * Math.PI / 180; spot.distance = T.spot_distance_m ?? 45; spot.penumbra = T.spot_penumbra ?? 0.55; spot.decay = T.spot_decay ?? 1.3;
    spot.color.setRGB(...(T.spot_color || [1, 0.95, 0.82])); spot.intensity = T.spot_intensity ?? 60;
  }
  releaseSpot(spot) {
    const S = this._spotSave; if (!S) return; this._spotSave = null;
    S.parent.add(spot); S.tparent.add(spot.target); spot.position.copy(S.pos); spot.target.position.copy(S.tpos);
    Object.assign(spot, { angle: S.angle, distance: S.distance, penumbra: S.penumbra, decay: S.decay }); spot.color.copy(S.color); spot.intensity = 0;
  }
  get spotClaimed() { return !!this._spotSave; }
}
