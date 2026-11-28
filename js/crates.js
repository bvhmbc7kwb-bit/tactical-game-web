// web-2.8 ammo crates, [3.0] loot crates: voxel crates placed around the city (data/maps/city.json `crates`, model data/props/city_props.json
// `ammo_crate`, both from tools/gen_*.py). Per crate: the full voxel model (body + a lid that swings open on its hinge
// anchor) within lod_m (30 m) of the camera, a two-block stand-in beyond (frustum culled per crate, shared voxel program). The crate is an interactable provider
// (main.js `interactables`): close + facing -> "Open loot crate" -> main.js openCrate. Each placement has a `mode`:
//   [3.0] 'loot'   a loot container of the data/loot/loot_tables.json tier `buildingType` ('street_crate'): the lid opens ONCE and stays open
//                  (c.looted), the crate calls `crates.onLoot(c)` (the scavenging flow rolls / hands out the contents; with no handler the
//                  crate is just opened). No free gun any more.
//   'random'       reserved for the mystery box: same lid, same onLoot hook, the game picks (and may charge) instead of the player. Not used yet.
//   'pick'         the web-2.8 free-gun picker (placement `offers`), kept as a legacy / test path; no shipped placement uses it.
// Physics: each crate is a solid box for the player / vehicles and a wooden bullet box (chips, no damage).
import * as THREE from 'three';
import { mergeBoxes, voxelMaterial } from './models.js';
import { rotBox } from './roadside.js';

const partBox = p => [0, 1, 2].map(i => p.pos[i] - p.size[i] / 2).concat([0, 1, 2].map(i => p.pos[i] + p.size[i] / 2));
const boxPart = (b, color) => ({ pos: [0, 1, 2].map(i => (b[i] + b[i + 3]) / 2), size: [0, 1, 2].map(i => b[i + 3] - b[i]), color });
const WOOD_CHIPS = [0.16, 0.2, 0.06];

export class Crates {
  /** city: data/maps/city.json; spec: the ammo_crate prop; cfg: { open_deg, open_s, reach_m } */
  constructor(scene, city, spec, cfg = {}) {
    this.cfg = { open_deg: 105, open_s: 0.35, reach_m: 1.7, offers: ['rifle', 'pistol', 'sniper', 'shotgun'], ...cfg };
    this.root = new THREE.Group(); this.root.name = 'crates';
    this.list = [];
    const hinge = spec.anchors?.lid_hinge || [0, 0.42, -0.3];
    const bodyParts = spec.parts.filter(p => p.node !== 'lid'), lidParts = spec.parts.filter(p => p.node === 'lid');
    const lidGeo = mergeBoxes(lidParts.map(p => ({ pos: p.pos.map((v, i) => v - hinge[i]), size: p.size, color: p.color })));
    const box0 = (spec.collide && spec.collide[0]) || [-0.5, 0, -0.35, 0.5, 0.52, 0.35];
    // near model (every voxel) and far model (body + lid blocks in the dominant colours): per crate, so frustum culling works
    const nearGeo = mergeBoxes(bodyParts);
    const big = (list) => list.reduce((a, p) => (p.size[0] * p.size[1] * p.size[2] > a.size[0] * a.size[1] * a.size[2] ? p : a), list[0]);
    const lidMain = big(lidParts.length ? lidParts : bodyParts), bodyMain = big(bodyParts), lidY = hinge[1];
    const farGeo = mergeBoxes([
      { pos: [(box0[0] + box0[3]) / 2, lidY / 2, (box0[2] + box0[5]) / 2], size: [box0[3] - box0[0] - 0.02, lidY, box0[5] - box0[2] - 0.02], color: bodyMain.color },
      { pos: [(box0[0] + box0[3]) / 2, (lidY + box0[4]) / 2, (box0[2] + box0[5]) / 2], size: [box0[3] - box0[0], box0[4] - lidY, box0[5] - box0[2]], color: lidMain.color }]);
    this.lodM = this.cfg.lod_m ?? 30;
    for (const pl of city.crates || []) {
      const grp = new THREE.Group(); grp.name = pl.id; grp.position.set(...pl.pos); grp.rotation.y = (pl.yaw_deg || 0) * Math.PI / 180;
      const near = new THREE.Group(), body = new THREE.Mesh(nearGeo, voxelMaterial());
      const pivot = new THREE.Group(); pivot.name = `${pl.id}:lid`; pivot.position.set(...hinge);
      pivot.add(new THREE.Mesh(lidGeo, voxelMaterial())); near.add(body, pivot);
      const far = new THREE.Mesh(farGeo, voxelMaterial()); far.visible = false;
      grp.add(near, far); this.root.add(grp);
      const b = rotBox(box0, pl.pos, pl.yaw_deg || 0);
      this.list.push({ id: pl.id, pl, mode: pl.mode || 'loot', buildingType: pl.buildingType || 'street_crate', rarity: pl.rarity || 'common', looted: false, offers: pl.offers || this.cfg.offers, pivot, near, far, box: b, c: new THREE.Vector3((b[0] + b[3]) / 2, b[4], (b[2] + b[5]) / 2), t: 0, open: false });
    }
    this.tris = { near: nearGeo.index.count / 3 + lidGeo.index.count / 3, far: farGeo.index.count / 3 };
    scene.add(this.root);
    this._inv = new THREE.Vector3(); this._d = new THREE.Vector3();
    this.opened = 0;
  }

  stats() { return { crates: this.list.length, near: this.list.filter(c => c.near.visible).length, trisNear: this.tris.near, trisFar: this.tris.far }; }

  /** Interactable provider: the crate the player stands at (within reach_m of its edge) and roughly faces, or null. */
  usable(pos, fwd) {
    let best = null, bd = Infinity;
    for (const c of this.list) {
      if (c.looted) continue; // [3.0] a searched loot crate stays open and has nothing more to give
      const b = c.box, dx = Math.max(b[0] - pos.x, 0, pos.x - b[3]), dz = Math.max(b[2] - pos.z, 0, pos.z - b[5]), d = Math.hypot(dx, dz);
      if (d > this.cfg.reach_m || Math.abs(pos.y - b[1]) > 1.2) continue;
      const tx = c.c.x - pos.x, tz = c.c.z - pos.z, tl = Math.hypot(tx, tz) || 1, fl = Math.hypot(fwd.x, fwd.z) || 1;
      if ((tx * fwd.x + tz * fwd.z) / (tl * fl) < 0.45 && d > 0.15) continue; // facing it (or touching it)
      if (d < bd) { bd = d; best = c; }
    }
    return best;
  }
  open(c) { c.open = true; this.opened++; this.onLid?.(c, true); }
  /** [3.0] search a loot / random crate: open the lid for good and hand the crate to the loot flow (`onLoot(c)`, set by main.js / the scavenging flow). */
  loot(c) { if (c.looted) return false; this.open(c); c.looted = true; this.onLoot?.(c); return true; }
  close(c) { if (!c.open) return; c.open = false; this.onLid?.(c, false); }
  closeAll() { for (const c of this.list) this.close(c); }

  update(dt, cam) {
    if (cam) for (const c of this.list) { const n = (c.c.x - cam.x) ** 2 + (c.c.z - cam.z) ** 2 < this.lodM * this.lodM || c.open || c.t > 0; c.near.visible = n; c.far.visible = !n; }
    const k = dt / this.cfg.open_s, a = this.cfg.open_deg * Math.PI / 180;
    for (const c of this.list) {
      const t = Math.min(1, Math.max(0, c.t + (c.open ? k : -k)));
      if (t === c.t) continue;
      c.t = t; const e = t * t * (3 - 2 * t);
      c.pivot.rotation.x = -a * e; // hinge at the back: the front edge swings up
    }
  }

  // ---- WorldSet body ----
  raycast(ray, far, out) {
    const o = ray.origin, d = ray.direction, inv = this._inv.set(1 / d.x, 1 / d.y, 1 / d.z);
    let best = far, ax = -1, hit = null;
    for (const c of this.list) {
      const b = c.box; let t0 = -Infinity, t1 = Infinity, a = -1;
      for (let i = 0; i < 3; i++) {
        const oi = i === 0 ? o.x : i === 1 ? o.y : o.z, ii = i === 0 ? inv.x : i === 1 ? inv.y : inv.z;
        let u = (b[i] - oi) * ii, w = (b[i + 3] - oi) * ii;
        if (u > w) { const t = u; u = w; w = t; }
        if (u > t0) { t0 = u; a = i; }
        if (w < t1) t1 = w;
      }
      if (t0 <= t1 && t0 >= 0 && t0 < best) { best = t0; ax = a; hit = c; }
    }
    if (!hit) return -1;
    out.house = true; out.ground = false; out.object = null; out.panel = null; out.fixture = null; out.door = null;
    out.crate = hit; ray.at(best, out.point);
    out.normal.set(0, 0, 0).setComponent(ax, -Math.sign(ax === 0 ? d.x : ax === 1 ? d.y : d.z));
    return best;
  }
  hit(h, damage, destruction) {
    destruction?.chips(h.point, h.normal, { color: WOOD_CHIPS, count: 3, speed: 1.5, size: 0.025 }, Math.max(0, h.point.y - 2));
    return { kind: 'wood', broken: false, prop: 'ammo_crate' };
  }
  pushOut(pos, radius, height) {
    for (const c of this.list) {
      const b = c.box;
      if (b[4] <= pos.y + 0.35 || b[1] >= pos.y + height) continue;
      const cx = Math.max(b[0], Math.min(pos.x, b[3])), cz = Math.max(b[2], Math.min(pos.z, b[5]));
      const dx = pos.x - cx, dz = pos.z - cz, d2 = dx * dx + dz * dz;
      if (d2 >= radius * radius) continue;
      if (d2 > 1e-10) { const dd = Math.sqrt(d2), k = (radius - dd) / dd; pos.x += dx * k; pos.z += dz * k; }
      else { const o = [[pos.x - b[0] + radius, -1, 0], [b[3] - pos.x + radius, 1, 0], [pos.z - b[2] + radius, 0, -1], [b[5] - pos.z + radius, 0, 1]].sort((p, q) => p[0] - q[0]); pos.x += o[0][1] * o[0][0]; pos.z += o[0][2] * o[0][0]; }
    }
  }
  /** [3.1] #30: the player can stand on a crate lid (tops only; zombies / vehicles don't ask for tops). */
  supportAt(x, z, y, up = 0.35, tops = false) {
    let s = 0; if (!tops) return s;
    for (const c of this.list) { const b = c.box; if (x >= b[0] && x <= b[3] && z >= b[2] && z <= b[5] && b[4] <= y + up + 1e-4 && b[4] > s) s = b[4]; }
    return s;
  }
  forEachBlocker(x, z, r, f) { for (const c of this.list) { const b = c.box; if (b[0] < x + r && b[3] > x - r && b[2] < z + r && b[5] > z - r) f(b); } }
}
