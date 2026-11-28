// Shooting targets: steel plates on posts, Operator_Base voxel dummies, and crates.
// Every target flashes when hit, knocks down after enough damage, then resets.
import * as THREE from 'three';
import { CUBE, colorMaterial, buildOperator } from './models.js';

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
    this.list = []; this.hitMeshes = [];
    for (const [x, d] of this.cfg.plates) this.addPlate(x, -d);
    for (const [x, d] of this.cfg.dummies) this.addDummy(x, -d);
    for (const [x, d] of this.cfg.crates) this.addCrate(x, -d);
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
      const hits = raycaster.intersectObjects(t.meshes, false);
      if (hits.length && hits[0].distance < bestD) { best = hits[0]; bestD = best.distance; }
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

  addDistanceMarkers() {
    // little posts every 10 m down the range so distances are readable
    const m = colorMaterial([0.9, 0.75, 0.2]);
    for (let d = 10; d <= 60; d += 10) {
      for (const x of [-10, 10]) {
        const p = new THREE.Mesh(CUBE, m); p.scale.set(0.15, 0.15 + d / 100, 0.15); p.position.set(x, p.scale.y / 2, -d);
        this.scene.add(p);
      }
    }
  }

  /** Apply a hit. Returns { kind, head, killed } for the HUD/audio. */
  hit(mesh, damage, point, dir) {
    const t = mesh.userData.target;
    if (!t || t.down) return null;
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
