// Shooting targets: steel plates on posts, Operator_Base voxel dummies, crates, and a Texas star (web-2.3).
// Every target flashes when hit, knocks down after enough damage, then resets. Distance signs + ground lines
// mark every range distance. Everything is built at load (merged geometry, one texture), nothing while playing.
import * as THREE from 'three';
import { CUBE, colorMaterial, buildOperator, mergeBoxes, voxelMaterial, concatGeometries } from './models.js';

const FLASH_S = 0.08;

class Target {
  constructor(kind, root, pivot, meshes, hp) {
    this.kind = kind; this.root = root; this.pivot = pivot; this.meshes = meshes;
    this.sphere = new THREE.Sphere(); // cheap broad-phase for the hitscan ray
    this.maxHp = hp; this.hp = hp; this.down = false; this.downT = 0; this.flash = 0; this.fall = 0;
    for (const m of meshes) { m.userData.target = this; m.userData.baseEmissive = m.material.emissive.clone(); }
  }
}

export class Targets {
  constructor(scene, specs, tuning) {
    this.scene = scene; this.specs = specs; this.cfg = tuning.targets;
    this.list = []; this.hitMeshes = []; this._hits = [];
    this._v = new THREE.Vector3(); this._w = new THREE.Vector3();
    for (const [x, d] of this.cfg.plates) this.addPlate(x, -d);
    for (const [x, d] of this.cfg.dummies) this.addDummy(x, -d);
    for (const [x, d] of this.cfg.crates) this.addCrate(x, -d);
    if (this.cfg.star) this.addStar(this.cfg.star);
    this.addDistanceMarkers();
  }

  register(t, cy, r) {
    t.sphere.set(new THREE.Vector3(t.root.position.x, cy, t.root.position.z), r);
    this.list.push(t); this.hitMeshes.push(...t.meshes);
  }

  /**
   * Nearest hit along `raycaster` among standing targets, or the ground (analytic - no 400 m plane raycast).
   * Fills and returns `out` ({ object, point, ground }) or null. Broad-phase sphere test first, so only
   * the few meshes near the ray are tested.
   */
  raycast(raycaster, far, out) {
    let best = null, bestD = far;
    for (const t of this.list) {
      if (t.down || !raycaster.ray.intersectsSphere(t.sphere)) continue;
      const hits = raycaster.intersectObjects(t.meshes, false, this._hits);
      for (const h of hits) { if (h.object.userData.off) continue; if (h.distance < bestD) { best = h; bestD = h.distance; } break; }
      hits.length = 0;
    }
    const o = raycaster.ray.origin, d = raycaster.ray.direction;
    if (d.y < -1e-6) {
      const gd = -o.y / d.y;
      if (gd > 0 && gd < bestD) { out.object = null; out.ground = true; raycaster.ray.at(gd, out.point); return out; }
    }
    if (!best) return null;
    out.object = best.object; out.ground = false; out.point.copy(best.point);
    return out;
  }

  addPlate(x, z) {
    const root = new THREE.Group(); root.position.set(x, 0, z);
    const post = new THREE.Mesh(CUBE, colorMaterial([0.3, 0.22, 0.12])); post.scale.set(0.08, 1.0, 0.08); post.position.y = 0.5;
    root.add(post);
    const pivot = new THREE.Group(); pivot.position.y = 1.0; root.add(pivot);
    const plate = new THREE.Mesh(CUBE, colorMaterial([0.85, 0.85, 0.8], { unique: true }));
    plate.scale.set(0.5, 0.6, 0.04); plate.position.y = 0.3; pivot.add(plate);
    const bull = new THREE.Mesh(CUBE, colorMaterial([0.75, 0.1, 0.08], { unique: true }));
    bull.scale.set(0.14, 0.14, 0.01); bull.position.set(0, 0.3, 0.025); pivot.add(bull);
    bull.userData.bull = true;
    this.scene.add(root);
    this.register(new Target('plate', root, pivot, [plate, bull], 1), 1.3, 0.9);
  }

  addDummy(x, z) {
    const root = new THREE.Group(); root.position.set(x, 0, z);
    const pivot = new THREE.Group(); root.add(pivot);
    const op = buildOperator(this.specs, 'stand', { unique: true }); // faces +Z = toward the player
    pivot.add(op);
    this.scene.add(root);
    const meshes = Object.values(op.userData.nodes); // merged nodes; they share one unique material per dummy
    for (const m of meshes) m.userData.head = m.name === 'head'; // head node = head, helmet, face details
    this.register(new Target('dummy', root, pivot, meshes, 100), 0.9, 1.2);
  }

  addCrate(x, z) {
    const root = new THREE.Group(); root.position.set(x, 0, z);
    const pivot = new THREE.Group(); root.add(pivot);
    const meshes = [];
    const cols = [[0.45, 0.32, 0.16], [0.52, 0.38, 0.2]];
    let i = 0;
    for (const [px, py] of [[-0.3, 0.3], [0.3, 0.3], [0, 0.9]]) {
      const c = new THREE.Mesh(CUBE, colorMaterial(cols[i++ % 2], { unique: true }));
      c.scale.setScalar(0.6); c.position.set(px, py, 0); pivot.add(c); meshes.push(c);
    }
    this.scene.add(root);
    this.register(new Target('crate', root, pivot, meshes, 4), 0.7, 1.1);
  }

  /** Range distances: every target distance (plates, dummies, crates, star). */
  distances() {
    const c = this.cfg, set = new Set([...c.plates, ...c.dummies, ...c.crates].map(e => e[1]));
    if (c.star) set.add(c.star.dist);
    return [...set].sort((a, b) => a - b);
  }

  /**
   * Distance markers: a yellow sign with the meters number on both sides of the range plus a white ground line
   * across it, at every range distance. All posts/boards/lines are ONE merged vertex-colored mesh and all numbers
   * are ONE quad mesh using one canvas texture atlas (2 draw calls for every marker together).
   */
  addDistanceMarkers() {
    const ds = this.distances(), SX = 10.6, W = 0.7, H = 0.42, Y = 1.05;
    const boxes = [];
    const box = (lo, hi, color) => boxes.push({ pos: lo.map((v, i) => (v + hi[i]) / 2), size: lo.map((v, i) => hi[i] - v), color });
    for (const d of ds) {
      const z = -d;
      box([-10, 0, z - 0.04], [10, 0.02, z + 0.04], [0.9, 0.9, 0.85]);                    // ground line
      for (const x of [-SX, SX]) {
        box([x - 0.04, 0, z - 0.06], [x + 0.04, Y - H / 2, z - 0.02], [0.3, 0.22, 0.12]); // post
        box([x - W / 2 - 0.02, Y - H / 2 - 0.02, z - 0.02], [x + W / 2 + 0.02, Y + H / 2 + 0.02, z], [0.12, 0.12, 0.12]); // board
      }
    }
    const frame = new THREE.Mesh(mergeBoxes(boxes), voxelMaterial());
    frame.name = 'rangeMarkers';
    this.scene.add(frame);
    // number atlas: 5 x 2 cells
    const COLS = 5, ROWS = Math.ceil(ds.length / COLS), CW = 256, CH = 154;
    const cv = document.createElement('canvas'); cv.width = COLS * CW; cv.height = ROWS * CH;
    const g = cv.getContext('2d');
    ds.forEach((d, k) => {
      const cx = (k % COLS) * CW, cy = Math.floor(k / COLS) * CH;
      g.fillStyle = '#f2c230'; g.fillRect(cx + 2, cy + 2, CW - 4, CH - 4);
      g.fillStyle = '#111'; g.font = 'bold 104px system-ui, -apple-system, Helvetica, Arial, sans-serif';
      g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(`${d} m`, cx + CW / 2, cy + CH / 2 + 6);
    });
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
    const pos = [], uv = [], nor = [], idx = [];
    ds.forEach((d, k) => {
      const u0 = (k % COLS) / COLS, u1 = u0 + 1 / COLS, v1 = 1 - Math.floor(k / COLS) / ROWS, v0 = v1 - 1 / ROWS;
      for (const x of [-SX, SX]) {
        const b = pos.length / 3, z = -d + 0.002;
        pos.push(x - W / 2, Y - H / 2, z, x + W / 2, Y - H / 2, z, x + W / 2, Y + H / 2, z, x - W / 2, Y + H / 2, z);
        uv.push(u0, v0, u1, v0, u1, v1, u0, v1);
        nor.push(0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1);
        idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
      }
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(idx);
    const signs = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ map: tex }));
    signs.name = 'rangeNumbers';
    this.scene.add(signs);
    this.markerDistances = ds;
  }

  /**
   * Texas star: a hub on a post with 5 steel plates on spokes. Rotor = one merged mesh, each plate one mesh (they
   * detach). Simple rigid-body spin about the hub axle: gravity torque from the plates still attached, viscous
   * damping and bearing friction; bullet hits add angular momentum (r x p).
   */
  addStar(c) {
    const root = new THREE.Group(); root.position.set(c.x, 0, -c.dist);
    const mat = voxelMaterial(true); // unique: hit flash
    const POST = [0.22, 0.22, 0.24], FRAME = [0.14, 0.14, 0.15], STEEL = [0.9, 0.42, 0.06];
    const HY = c.hub_height_m;
    const post = new THREE.Mesh(mergeBoxes([
      { pos: [0, 0.025, 0], size: [0.6, 0.05, 0.5], color: POST },
      { pos: [0, (0.05 + HY) / 2, 0], size: [0.08, HY - 0.05, 0.08], color: POST },
      { pos: [0, HY, 0.065], size: [0.05, 0.05, 0.05], color: FRAME },
    ]), mat);
    post.name = 'star_post';
    root.add(post);
    const rotor = new THREE.Group(); rotor.position.set(0, HY, 0.09); root.add(rotor);
    // spokes: built axis-aligned along +X, then rotated into place and merged into one geometry
    const parts = [mergeBoxes([{ pos: [0, 0, 0.02], size: [0.13, 0.13, 0.04], color: FRAME }])];
    const base = [];
    for (let i = 0; i < 5; i++) {
      const a = Math.PI / 2 + i * 2 * Math.PI / 5; base.push(a);
      const g = mergeBoxes([{ pos: [(0.06 + c.arm_m) / 2, 0, 0.02], size: [c.arm_m - 0.06, 0.03, 0.02], color: FRAME }]);
      g.applyMatrix4(new THREE.Matrix4().makeRotationZ(a)); parts.push(g);
    }
    const hub = new THREE.Mesh(concatGeometries(parts), mat); hub.name = 'star_hub';
    rotor.add(hub);
    const plateGeo = mergeBoxes([{ pos: [0, 0, 0], size: [c.plate_m, c.plate_m, 0.012], color: STEEL }]);
    const plates = [];
    for (let i = 0; i < 5; i++) {
      const p = new THREE.Mesh(plateGeo, mat); p.name = 'star_plate';
      p.userData.slot = i; rotor.add(p); plates.push(p);
    }
    this.scene.add(root);
    const t = new Target('star', root, rotor, [...plates, hub, post], 1);
    Object.assign(t, { c, rotor, hub, plates, base, phi: 0, omega: 0, attached: [true, true, true, true, true],
      fall: plates.map(() => ({ v: new THREE.Vector3(), spin: new THREE.Vector3(), landed: false })), idle: 0, resetT: 0, hits: 0 });
    this.placePlates(t);
    this.register(t, HY, c.arm_m + c.plate_m + 0.1);
    this.star = t;
  }

  placePlates(t) {
    for (let i = 0; i < 5; i++) {
      const p = t.plates[i];
      if (p.parent !== t.rotor) t.rotor.add(p);
      p.position.set(t.c.arm_m * Math.cos(t.base[i]), t.c.arm_m * Math.sin(t.base[i]), 0.045);
      p.rotation.set(0, 0, t.base[i]);
      p.userData.off = false; t.attached[i] = true; t.fall[i].landed = false;
    }
    t.phi = 0; t.omega = 0; t.rotor.rotation.z = 0; t.idle = 0; t.resetT = 0;
  }

  starInertia(t) { const c = t.c; return c.hub_inertia_kgm2 + t.attached.filter(Boolean).length * c.plate_mass_kg * c.arm_m * c.arm_m; }

  /** Bullet on the star: impulse (r x p) spins the rotor; a plate hit knocks that plate off. */
  hitStar(t, mesh, point, dir, impulse) {
    const hubW = t.rotor.getWorldPosition(this._v);
    const rx = point.x - hubW.x, ry = point.y - hubW.y;
    if (mesh.name === 'star_hub' || (mesh.name === 'star_plate' && !mesh.userData.off)) {
      t.omega += (rx * dir.y - ry * dir.x) * impulse / this.starInertia(t); // angular impulse about the axle (+Z)
    }
    t.idle = 0; t.hits++;
    if (mesh.name !== 'star_plate' || mesh.userData.off) return { kind: 'star', head: false, killed: false };
    const i = mesh.userData.slot, c = t.c;
    // detach with the rotor's tangential velocity at the plate plus a push along the bullet
    const pw = mesh.getWorldPosition(this._w);
    const tx = -t.omega * (pw.y - hubW.y), ty = t.omega * (pw.x - hubW.x);
    t.attached[i] = false; mesh.userData.off = true;
    t.root.attach(mesh);
    const f = t.fall[i];
    f.v.set(tx + dir.x * 1.2, ty + 0.6 + dir.y * 1.2, dir.z * 1.2 - 0.4); f.spin.set((Math.random() - 0.5) * 14, (Math.random() - 0.5) * 10, (Math.random() - 0.5) * 14); f.landed = false;
    const left = t.attached.filter(Boolean).length;
    if (left === 0) t.resetT = this.cfg.reset_s;
    return { kind: 'star', head: false, killed: true, left };
  }

  updateStar(t, dt) {
    const c = t.c, g = 9.81, N = 4, h = dt / N;
    for (let s = 0; s < N; s++) {
      let tau = 0;
      for (let i = 0; i < 5; i++) if (t.attached[i]) tau -= c.plate_mass_kg * g * c.arm_m * Math.cos(t.phi + t.base[i]);
      const I = this.starInertia(t);
      let a = tau / I - c.damping_per_s * t.omega;
      const fr = c.friction_nm / I; // bearing friction: opposes motion, holds it still when the torque is tiny
      if (Math.abs(t.omega) > 1e-3) a -= Math.sign(t.omega) * fr;
      else if (Math.abs(tau / I) <= fr) { a = 0; t.omega = 0; }
      t.omega += a * h; t.phi += t.omega * h;
    }
    t.rotor.rotation.z = t.phi;
    for (let i = 0; i < 5; i++) {
      if (t.attached[i]) continue;
      const p = t.plates[i], f = t.fall[i];
      if (f.landed) continue;
      f.v.y -= g * dt;
      p.position.addScaledVector(f.v, dt);
      p.rotation.x += f.spin.x * dt; p.rotation.y += f.spin.y * dt; p.rotation.z += f.spin.z * dt;
      if (p.position.y <= 0.008) { p.position.y = 0.007; p.rotation.set(-Math.PI / 2, 0, p.rotation.z); f.landed = true; }
    }
    t.idle += dt;
    const left = t.attached.filter(Boolean).length;
    if (left === 0) { t.resetT -= dt; if (t.resetT <= 0) this.placePlates(t); }
    else if (left < 5 && t.idle > c.idle_reset_s) this.placePlates(t);
  }

  /** Apply a hit. Returns { kind, head, killed } for the HUD/audio. */
  hit(mesh, damage, point, dir, impulse = 3.5) {
    const t = mesh.userData.target;
    if (!t || t.down) return null;
    if (t.kind === 'star') { t.flash = FLASH_S; return this.hitStar(t, mesh, point, dir, impulse); }
    const head = !!mesh.userData.head || !!mesh.userData.bull;
    t.flash = FLASH_S;
    t.hp -= t.kind === 'dummy' && head ? t.maxHp : damage;
    const killed = t.hp <= 0;
    if (killed) { t.down = true; t.downT = this.cfg.reset_s; t.fallDir = dir.z < 0 ? -1 : 1; }
    if (t.kind === 'crate' && !killed) t.pivot.position.addScaledVector(new THREE.Vector3(dir.x, 0, dir.z).normalize(), 0.06);
    return { kind: t.kind, head, killed };
  }

  update(dt) {
    for (const t of this.list) {
      if (t.flash > 0) {
        t.flash -= dt;
        const on = t.flash > 0;
        for (const m of t.meshes) on ? m.material.emissive.setRGB(0.9, 0.9, 0.9) : m.material.emissive.copy(m.userData.baseEmissive);
      }
      if (t.kind === 'star') { this.updateStar(t, dt); continue; }
      const goal = t.down ? 1 : 0;
      t.fall += (goal - t.fall) * Math.min(1, dt * (t.down ? 12 : 6));
      const ang = t.fall * Math.PI / 2 * (t.fallDir || -1);
      if (t.kind === 'crate') { t.pivot.scale.setScalar(Math.max(0.001, 1 - t.fall)); }
      else t.pivot.rotation.x = ang;
      if (t.down) {
        t.downT -= dt;
        if (t.downT <= 0) { t.down = false; t.hp = t.maxHp; if (t.kind === 'crate') t.pivot.position.set(0, 0, 0); }
      }
    }
  }
}
