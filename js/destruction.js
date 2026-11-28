// Shared destruction system (web-2.7). THE ONLY place that knows how anything breaks.
//
// Every building (data/maps/*.json, profile voxel-3d, listed in data/maps/buildings.json) is loaded by the one
// generic Building class (building.js), which hands its walls to this module. Buildings never contain destruction
// code: they only DECLARE parameters in their map data -
//   materials.<name>: { color, hp, breakable, opacity, kind, tint_min, debris: { chip_count, chip_size, chip_speed,
//                       break_count, break_size, break_speed } }   (anything left out falls back to DEFAULTS below)
//   panel_grid:       { max_w, max_h, overlap }                    (panel size; 0.5 m)
//   walls[]:          { material, bands[], openings[] (frames + doors stay solid), breakable (optional override) }
//   props fixture:    { hp, box, glow_parts, off_color, debris_color } (breakable light fixtures)
// Change how walls crack, tint, break, drop debris or repair HERE, once, and every building follows.
// tools/tests/check_shared_destruction.py fails the deploy if destruction code shows up anywhere else.
//
// Rendering budget: each building's panels are ONE InstancedMesh per render class (opaque / each glass opacity),
// breaking zero-scales an instance (no geometry rebuild, no new material or shader); all debris of all buildings is
// ONE pooled InstancedMesh. Materials are shared by every building (same programs, compiled at load).
// web-2.8 far LOD: beyond the building's lod.walls_m the opaque panels draw as a SHELL - intact panels run-merged along
// each wall, then up the rows, into a few big boxes (one plain voxel mesh, ~10x fewer triangles). A break or repair
// marks the shell dirty and it is rebuilt the next time it is needed. Bullets and collision always use the real panels.
import * as THREE from 'three';
import { CUBE, mergeBoxes, voxelMaterial } from './models.js';

export const DEFAULTS = {
  material: { color: [0.7, 0.7, 0.7], hp: 100, breakable: true, opacity: 1, kind: 'wall', tint_min: 0.5,
    debris: { chip_count: 3, chip_size: 0.03, chip_speed: 1.6, break_count: 14, break_size: 0.07, break_speed: 2.4 } },
  grid: { max_w: 0.5, max_h: 0.5, overlap: 0 },
  impacts: { // non-breakable hits (floors, frames, roof, props, doors): chips only
    static: { color: [0.35, 0.33, 0.3], count: 3, size: 0.025, speed: 1.5 },
    door: { color: [0.2, 0.1, 0.045], count: 4, size: 0.025, speed: 1.4 },
  },
  fixture: { break_count: 12, break_size: 0.03, break_speed: 2.0, soot: [0.08, 0.08, 0.09] },
  debris_pool: 256,
};

const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);
const QI = new THREE.Quaternion();
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _c = new THREE.Color();

/** Resolved material: map value over DEFAULTS (debris merged key by key). */
export function resolveMaterial(map, name) {
  const m = (map.materials || {})[name] || {};
  const imp = (map.destruction && map.destruction.materials && map.destruction.materials[name]) || {};
  return { ...DEFAULTS.material, ...m, ...imp, name, debris: { ...DEFAULTS.material.debris, ...(m.debris || {}), ...(imp.debris || {}) } };
}

/**
 * Cut one wall into breakable cells (pure data, shared with tools/coplanar.py wall_panels - keep the two in step).
 * Panels stop at each opening's rough outline and reach `overlap` into its frame (edges buried, nothing in the hole).
 * Returns { cells: [{ wall, lo, hi, mat }], glass: [...same, thin pane], frames: [placement], doors: [{ w, o, sign }] }.
 */
export function cutWall(w, G) {
  const out = { cells: [], frames: [], doors: [] };
  const add = (a0, a1, y0, y1, mat, thick = w.thickness) => {
    const t = thick / 2, L = w.line;
    out.cells.push({ wall: w.id, mat, lo: w.axis === 'x' ? [a0, y0, L - t] : [L - t, y0, a0], hi: w.axis === 'x' ? [a1, y1, L + t] : [L + t, y1, a1], breakable: w.breakable });
  };
  const a0 = Math.min(w.from, w.to), a1 = Math.max(w.from, w.to), H = w.height, by = w.base_y, ov = G.overlap || 0;
  const ops = (w.openings || []).map(o => {
    const r = o.rough || { a0: o.center - o.width / 2, a1: o.center + o.width / 2, y0: o.sill, y1: o.sill + o.height };
    return { ...o, a0: o.center - o.width / 2, a1: o.center + o.width / 2, y0: o.sill, y1: o.sill + o.height,
      r0: r.a0 + ov, r1: r.a1 - ov, ry0: r.y0 > 0 ? r.y0 + ov : 0, ry1: r.y1 - ov };
  });
  const brk = [...new Set([a0, a1, ...ops.flatMap(o => [o.r0, o.r1])])].sort((p, q) => p - q);
  const cuts = (w.bands || []).flatMap(b => [b.from, b.to]);
  for (let s = 0; s < brk.length - 1; s++) {
    const b0 = brk[s], b1 = brk[s + 1];
    if (b1 - b0 < 1e-4) continue;
    const mid = (b0 + b1) / 2, op = ops.find(o => mid > o.r0 && mid < o.r1);
    const iv = op ? [[0, op.ry0], [op.ry1, H]] : [[0, H]];
    const ncol = Math.ceil((b1 - b0) / G.max_w - 1e-6), cw = (b1 - b0) / ncol;
    for (const [v0, v1] of iv) {
      if (v1 - v0 < 1e-4) continue;
      const pts = [...new Set([v0, v1, ...cuts.filter(c => c > v0 + 1e-4 && c < v1 - 1e-4)])].sort((p, q) => p - q);
      for (let k = 0; k < pts.length - 1; k++) {
        const p0 = pts[k], p1 = pts[k + 1], pm = (p0 + p1) / 2;
        const band = (w.bands || []).find(b => pm > b.from && pm < b.to);
        const mat = band ? band.material : w.material;
        const nrow = Math.ceil((p1 - p0) / G.max_h - 1e-6), rh = (p1 - p0) / nrow;
        for (let c = 0; c < ncol; c++) for (let r = 0; r < nrow; r++) add(b0 + c * cw, b0 + (c + 1) * cw, by + p0 + r * rh, by + p0 + (r + 1) * rh, mat);
      }
    }
  }
  const sign = w.outside && w.outside[0] === '-' ? -1 : 1;
  for (const o of ops) {
    if (o.glass) add(o.a0, o.a1, by + o.y0, by + o.y1, o.glass, 0.02);
    const at = along => (w.axis === 'x' ? [along, by + o.y0, w.line] : [w.line, by + o.y0, along]);
    if (o.frame) out.frames.push({ id: `${o.id}_frame`, prop: o.frame, pos: at(o.center), yaw_deg: w.axis === 'x' ? 0 : 90, frame: true });
    if (o.leaf) out.doors.push({ w, o, sign });
  }
  return out;
}

/** The breakable panels of one building. Created by DestructionSystem.addBuilding, driven only by map data. */
class PanelSet {
  constructor(sys, owner, map, toWorld, root) {
    this.sys = sys; this.owner = owner; this.map = map;
    const G = { ...DEFAULTS.grid, ...(map.panel_grid || {}) };
    let seed = map.destruction?.seed ?? 12345; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    this.panels = []; this.frames = []; this.doorDefs = []; this.mats = {};
    for (const w of map.walls) {
      const cut = cutWall(w, G);
      this.frames.push(...cut.frames); this.doorDefs.push(...cut.doors);
      for (const c of cut.cells) {
        const m = this.mats[c.mat] ||= resolveMaterial(map, c.mat);
        const j = 0.975 + 0.03 * rnd(); // subtle per-panel shading jitter so the breakable grid reads as voxels
        this.panels.push({ wall: c.wall, lo: c.lo, hi: c.hi, b: toWorld([...c.lo, ...c.hi]), mat: c.mat, m, set: this,
          breakable: c.breakable ?? m.breakable, hp: m.hp, max: m.hp, broken: false,
          base: new THREE.Color().setRGB(m.color[0] * j, m.color[1] * j, m.color[2] * j) });
      }
    }
    // one InstancedMesh per render class (opaque, or one per glass opacity); instance colors = material + damage tint
    const classes = new Map();
    for (const p of this.panels) { const k = p.m.opacity < 1 ? p.m.opacity : 1; if (!classes.has(k)) classes.set(k, []); classes.get(k).push(p); }
    if (!classes.has(1)) classes.set(1, []);
    this.meshes = [];
    for (const [op, list] of classes) {
      const mesh = new THREE.InstancedMesh(CUBE, sys.material(op), Math.max(1, list.length));
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      list.forEach((p, i) => {
        p.mesh = mesh; p.idx = i;
        _p.set((p.lo[0] + p.hi[0]) / 2, (p.lo[1] + p.hi[1]) / 2, (p.lo[2] + p.hi[2]) / 2); _s.set(p.hi[0] - p.lo[0], p.hi[1] - p.lo[1], p.hi[2] - p.lo[2]);
        p.matrix = new THREE.Matrix4().compose(_p, QI, _s);
        mesh.setMatrixAt(i, p.matrix); mesh.setColorAt(i, p.base);
      });
      if (!list.length) { mesh.setMatrixAt(0, ZERO); mesh.setColorAt(0, _c.setRGB(0, 0, 0)); }
      mesh.computeBoundingSphere();
      mesh.name = `${map.id}:panels${op < 1 ? `_glass${op}` : ''}`;
      root.add(mesh); this.meshes.push(mesh);
    }
    this.brokenCount = 0;
    this.opaque = this.meshes.find(m => m.material.opacity >= 1 && !m.material.transparent) || this.meshes[0];
    this.root = root; this.shell = null; this.dirty = true; this.far = false;
    this.wallAxis = Object.fromEntries(map.walls.map(w => [w.id, w.axis === 'x' ? 0 : 2]));
  }
  /** Far LOD on / off (the owner calls this with its camera distance test). */
  setFar(far) {
    if (far && (this.dirty || !this.shell)) this.buildShell();
    this.far = far;
    if (this.shell) this.shell.visible = far;
    this.opaque.visible = !far;
  }
  buildShell() {
    // intact opaque panels; undamaged ones share their material colour (the per-panel jitter is invisible far away)
    const boxes = [];
    for (const p of this.panels) {
      if (p.broken || p.m.opacity < 1) continue;
      const dmg = p.hp < p.max, col = dmg ? (p.mesh.getColorAt(p.idx, _c), [_c.r, _c.g, _c.b]) : p.m.color;
      boxes.push({ lo: [...p.lo], hi: [...p.hi], col, ck: dmg ? `d${p.idx}` : p.mat, a: this.wallAxis[p.wall] ?? 0, w: p.wall });
    }
    const E = 0.006;
    const merge = (list, along, keyOf) => {
      const groups = new Map();
      for (const b of list) { const k = keyOf(b); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(b); }
      const out = [];
      for (const g of groups.values()) {
        g.sort((x, y) => x.lo[along(x)] - y.lo[along(x)]);
        let cur = null;
        for (const b of g) {
          const ax = along(b);
          if (cur && b.lo[ax] <= cur.hi[ax] + E) cur.hi[ax] = Math.max(cur.hi[ax], b.hi[ax]);
          else { cur = { ...b, lo: [...b.lo], hi: [...b.hi] }; out.push(cur); }
        }
      }
      return out;
    };
    const r = v => Math.round(v * 200);
    // 1) along each wall (same row, same depth, same colour), 2) up the wall (same span along it)
    let m = merge(boxes, b => b.a, b => `${b.w}|${b.ck}|${r(b.lo[1])}|${r(b.hi[1])}|${r(b.lo[2 - b.a])}|${r(b.hi[2 - b.a])}`);
    m = merge(m, () => 1, b => `${b.w}|${b.ck}|${r(b.lo[b.a])}|${r(b.hi[b.a])}|${r(b.lo[2 - b.a])}|${r(b.hi[2 - b.a])}`);
    const geo = mergeBoxes(m.map(b => ({ pos: [0, 1, 2].map(i => (b.lo[i] + b.hi[i]) / 2), size: [0, 1, 2].map(i => b.hi[i] - b.lo[i]), color: b.col })));
    if (this.shell) { this.shell.geometry.dispose(); this.shell.geometry = geo; }
    else { this.shell = new THREE.Mesh(geo, voxelMaterial()); this.shell.name = `${this.map.id}:shell`; this.shell.visible = false; this.root.add(this.shell); }
    this.dirty = false; this.shellBoxes = m.length;
  }
  /** Intact panels block walking, driving and bullets; broken ones are gone (the owner's queries call this). */
  blocks(p) { return !p.broken; }
  repair() {
    for (const p of this.panels) { p.broken = false; p.hp = p.max; p.mesh.setMatrixAt(p.idx, p.matrix); p.mesh.setColorAt(p.idx, p.base); }
    for (const m of this.meshes) { m.instanceMatrix.needsUpdate = true; if (m.instanceColor) m.instanceColor.needsUpdate = true; }
    this.brokenCount = 0; this.dirty = true;
  }
  stats() { return { panels: this.panels.length, broken: this.brokenCount, glass: this.panels.filter(p => p.m.opacity < 1).length }; }
}

export class DestructionSystem {
  constructor(scene, opts = {}) {
    this.scene = scene; this.sets = []; this.mats = new Map();
    this.debris = new Debris(scene, opts.debris ?? DEFAULTS.debris_pool);
    this.onBreak = null; // (kind, panelOrFixture) - sounds / stats hooks
  }
  /** Shared panel materials: one opaque, one per glass opacity, for every building (programs compiled once). */
  material(opacity) {
    if (!this.mats.has(opacity)) this.mats.set(opacity, opacity < 1 ? new THREE.MeshLambertMaterial({ transparent: true, opacity, depthWrite: false }) : new THREE.MeshLambertMaterial());
    return this.mats.get(opacity);
  }
  /** Register a building's walls (map data only). Returns its PanelSet (panels, frames, doorDefs). */
  addBuilding(owner, map, toWorld, root) { const s = new PanelSet(this, owner, map, toWorld, root); this.sets.push(s); return s; }

  /**
   * A bullet impact on a building (h from Building.raycast: h.panel | h.fixture | h.door | static), `damage` hp.
   * Returns { kind, broken }. Weakened panels darken (toward tint_min), break at 0 hp into debris.
   */
  hit(h, damage, floorY = 0) {
    if (h.fixture) return this.damageFixture(h.fixture, damage, h.point, h.normal, floorY);
    if (h.door) { this.chips(h.point, h.normal, DEFAULTS.impacts.door, floorY); return { kind: 'door', broken: false }; }
    const p = h.panel;
    if (!p) { this.chips(h.point, h.normal, DEFAULTS.impacts.static, floorY); return { kind: 'house', broken: false }; }
    const m = p.m, d = m.debris;
    if (!p.breakable) { this.debris.emit(h.point, h.normal, p.base, d.chip_count, d.chip_speed, d.chip_size, floorY); return { kind: m.kind, broken: false }; }
    p.hp -= damage;
    if (p.hp <= 0) { this.breakPanel(p, h.point, h.normal, floorY); return { kind: m.kind, broken: true }; }
    const k = m.tint_min + (1 - m.tint_min) * Math.max(0, p.hp / p.max);
    p.mesh.setColorAt(p.idx, _c.copy(p.base).multiplyScalar(k)); p.mesh.instanceColor.needsUpdate = true; p.set.dirty = true;
    this.debris.emit(h.point, h.normal, p.base, d.chip_count, d.chip_speed, d.chip_size, floorY);
    return { kind: m.kind, broken: false };
  }
  breakPanel(p, point, normal, floorY = 0) {
    if (p.broken) return;
    const d = p.m.debris;
    p.broken = true; p.hp = 0; p.set.brokenCount++; p.set.dirty = true;
    if (p.m.opacity < 1) (this.brokenGlass ||= []).push(p); // [3.1] shards underfoot (glassNear)
    p.mesh.setMatrixAt(p.idx, ZERO); p.mesh.instanceMatrix.needsUpdate = true;
    if (point) this.debris.emit(point, normal, p.base, d.break_count, d.break_speed, d.break_size, floorY, p);
    this.onBreak?.('panel', p);
  }
  /** Light fixtures (props with `fixture`): hp from data; at 0 the owner turns its glow + lights off (kept, so no recompile). */
  damageFixture(f, damage, point, normal, floorY = 0) {
    f.hp -= damage;
    if (f.hp > 0 || f.broken) return { kind: 'fixture', broken: false };
    f.broken = true; f.hp = 0;
    f.owner.setFixtureOn(f, false);
    const F = DEFAULTS.fixture;
    this.debris.emit(point, normal, f.debris, F.break_count, F.break_speed, F.break_size, floorY);
    this.debris.emit(point, normal, _c.setRGB(...F.soot), 4, 1.5, 0.02, floorY);
    this.onBreak?.('fixture', f);
    f.owner.onFixture?.(f);
    return { kind: 'fixture', broken: true };
  }
  /** Chips for any non-breakable impact (buildings, roadside props, the truck): { color, count, size, speed }. */
  chips(point, normal, spec, floorY = 0) { this.debris.emit(point, normal, _c.setRGB(spec.color[0], spec.color[1], spec.color[2]), spec.count, spec.speed, spec.size, floorY); }

  /** Menu "Reset building damage": every panel of every building, fixtures (lights back on), doors to start state. */
  resetAll() {
    for (const s of this.sets) {
      s.repair();
      for (const f of s.owner.fixtures || []) { f.broken = false; f.hp = f.max; f.owner.setFixtureOn(f, true); }
      s.owner.resetDoors?.();
    }
  }
  repairWalls() { for (const s of this.sets) s.repair(); this.brokenGlass = []; }
  /** [3.1] True when feet at (x, y, z) are on the shards of a broken window: within r m (XZ) of its pane, standing
   *  near the floor below it (glass surface for footsteps). */
  glassNear(x, y, z, r = 0.9) {
    for (const p of this.brokenGlass || []) {
      if (!p.broken) continue; const b = p.b;
      if (y > b[1] + 0.3 || y < b[1] - 1.6) continue; // feet between the floor under the sill and a bit above the pane bottom
      const dx = Math.max(b[0] - x, 0, x - b[3]), dz = Math.max(b[2] - z, 0, z - b[5]);
      if (dx * dx + dz * dz <= r * r) return true;
    }
    return false;
  }
  update(dt) { this.debris.update(dt); }
  stats() {
    const per = this.sets.map(s => ({ id: s.map.id, ...s.stats() }));
    return { buildings: per.length, panels: per.reduce((n, x) => n + x.panels, 0), broken: per.reduce((n, x) => n + x.broken, 0), per, debrisActive: this.debris.active };
  }
}

/** Pooled debris chunks: one InstancedMesh, fixed size, no allocation while playing. */
class Debris {
  constructor(scene, n) {
    this.n = n; this.next = 0; this.active = 0;
    this.mesh = new THREE.InstancedMesh(CUBE, new THREE.MeshLambertMaterial(), n);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < n; i++) { this.mesh.setMatrixAt(i, ZERO); this.mesh.setColorAt(i, _c.setRGB(1, 1, 1)); }
    this.mesh.frustumCulled = false; this.mesh.name = 'debris';
    scene.add(this.mesh);
    this.p = new Float32Array(n * 3); this.v = new Float32Array(n * 3); this.r = new Float32Array(n * 3);
    this.life = new Float32Array(n); this.size = new Float32Array(n); this.floor = new Float32Array(n);
  }
  emit(point, normal, color, count, speed, size, floorY, panel) {
    for (let k = 0; k < count; k++) {
      const i = this.next; this.next = (this.next + 1) % this.n;
      if (this.life[i] <= 0) this.active++;
      let x = point.x, y = point.y, z = point.z;
      if (panel) { x = panel.b[0] + Math.random() * (panel.b[3] - panel.b[0]); y = panel.b[1] + Math.random() * (panel.b[4] - panel.b[1]); z = panel.b[2] + Math.random() * (panel.b[5] - panel.b[2]); }
      this.p[i * 3] = x + normal.x * 0.02; this.p[i * 3 + 1] = y + normal.y * 0.02; this.p[i * 3 + 2] = z + normal.z * 0.02;
      const s = speed * (0.4 + Math.random() * 0.8);
      this.v[i * 3] = normal.x * s + (Math.random() - 0.5) * speed; this.v[i * 3 + 1] = normal.y * s + Math.random() * speed * 0.8; this.v[i * 3 + 2] = normal.z * s + (Math.random() - 0.5) * speed;
      this.r[i * 3] = Math.random() * 6; this.r[i * 3 + 1] = Math.random() * 6; this.r[i * 3 + 2] = Math.random() * 6;
      this.life[i] = 0.9 + Math.random() * 0.6; this.size[i] = size * (0.5 + Math.random() * 0.7); this.floor[i] = floorY;
      this.mesh.setColorAt(i, _c.copy(color).multiplyScalar(0.75 + Math.random() * 0.35));
    }
    this.mesh.instanceColor.needsUpdate = true;
  }
  update(dt) {
    if (this.active <= 0) return;
    const p = this.p, v = this.v;
    for (let i = 0; i < this.n; i++) {
      if (this.life[i] <= 0) continue;
      this.life[i] -= dt;
      if (this.life[i] <= 0) { this.mesh.setMatrixAt(i, ZERO); this.active--; continue; }
      const j = i * 3, sz = this.size[i];
      v[j + 1] -= 9.8 * dt;
      p[j] += v[j] * dt; p[j + 1] += v[j + 1] * dt; p[j + 2] += v[j + 2] * dt;
      const fl = this.floor[i] + sz / 2;
      if (p[j + 1] < fl) { p[j + 1] = fl; v[j + 1] *= -0.25; v[j] *= 0.5; v[j + 2] *= 0.5; }
      const s = sz * Math.min(1, this.life[i] / 0.35);
      _q.setFromEuler(_e.set(this.r[j] * this.life[i], this.r[j + 1] * this.life[i], this.r[j + 2] * this.life[i]));
      this.mesh.setMatrixAt(i, _m.compose(_p.set(p[j], p[j + 1], p[j + 2]), _q, _s.set(s, s, s)));
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}
