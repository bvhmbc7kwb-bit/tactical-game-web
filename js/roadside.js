// web-2.6 roadside world: road, gas station, parked pickup, zombie - static voxel props from data/maps/roadside.json +
// data/props/world_props.json (generated + validated by tools/gen_world_props.py).
// Rendering: every prop group (road / station / truck / zombie) is ONE merged mesh with the shared vertex-colored voxel
// material, plus one merged unlit mesh for all glow parts (canopy lights, sign letters, head/tail lights, pump digits)
// - 5 draw calls, no new shader programs, no lights. Physics: walk-blocking boxes, walkable tops (curbs, islands, lot),
// and bullet boxes with a material (impact sound + chips) - all static world AABBs with a per-placement broad phase.
import * as THREE from 'three';
import { mergeBoxes, concatGeometries, voxelMaterial } from './models.js';
import { surfaceFor } from './surface.js';

const STEP_UP = 0.35;
const EMPTY = [];
const CHIPS = { concrete: [0.42, 0.41, 0.39], asphalt: [0.08, 0.08, 0.085], metal: [0.7, 0.62, 0.4], flesh: [0.12, 0.2, 0.06], glass: [0.5, 0.55, 0.6] };

/** Prop-space box -> world box for a yaw that is a multiple of 90 deg (three.js rotation.y; same as tools/coplanar.py rot_box). */
export function rotBox(b, pos, yawDeg) {
  const k = ((Math.round(yawDeg / 90) % 4) + 4) % 4;
  const xs = [], zs = [];
  for (const [x0, z0] of [[b[0], b[2]], [b[3], b[2]], [b[0], b[5]], [b[3], b[5]]]) {
    let x = x0, z = z0;
    for (let i = 0; i < k; i++) { const t = x; x = z; z = -t; }
    xs.push(x); zs.push(z);
  }
  return [pos[0] + Math.min(...xs), pos[1] + b[1], pos[2] + Math.min(...zs), pos[0] + Math.max(...xs), pos[1] + b[4], pos[2] + Math.max(...zs)];
}
const partBox = p => [0, 1, 2].map(i => p.pos[i] - p.size[i] / 2).concat([0, 1, 2].map(i => p.pos[i] + p.size[i] / 2));
const boxPart = (name, b, color) => ({ name, pos: [0, 1, 2].map(i => (b[i] + b[i + 3]) / 2), size: [0, 1, 2].map(i => b[i + 3] - b[i]), color });

export async function loadRoadside(version = '', base = 'data/') {
  const get = async u => { const r = await fetch(`${base}${u}?v=${version}`, { cache: 'no-cache' }); if (!r.ok) throw new Error(`${u} ${r.status}`); return r.json(); };
  const layout = await get('maps/roadside.json');
  const props = (await get(layout.props_file)).props;
  return new Roadside(layout, props);
}

export class Roadside {
  constructor(layout, props) {
    this.layout = layout; this.props = props;
    this.root = new THREE.Group(); this.root.name = 'roadside';
    this.colliders = []; this.walk = []; this.placed = [];
    const groups = new Map(), glow = [], lamps = [], pools = []; // [3.1] lamps = parts with light (street / sign); pools = kind decal
    this.vehicleSpawns = []; // web-2.7: placements flagged `vehicle` are drivable (vehicle.js), not static scenery
    for (const pl of layout.placements) {
      const spec = props[pl.prop]; if (!spec) continue;
      if (pl.vehicle) { this.vehicleSpawns.push({ pl, spec }); continue; }
      const g = pl.group || spec.group || pl.prop; // web-2.8: a placement can pick its mesh group (one road mesh per street, so streets cull)
      if (!groups.has(g)) groups.set(g, []);
      const list = groups.get(g);
      for (const p of spec.parts) {
        const b = rotBox(partBox(p), pl.pos, pl.yaw_deg || 0);
        (spec.kind === 'decal' ? pools : p.light ? lamps : p.glow ? glow : list).push(boxPart(p.name, b, p.color));
      }
      const W = b => rotBox(b, pl.pos, pl.yaw_deg || 0);
      for (const b of spec.collide || []) this.colliders.push(W(b));
      const ws = surfaceFor(pl.surface || spec.surface, pl.prop); // [3.1] footstep surface of this prop's walk tops (curb, sidewalk, island...)
      (spec.walk || []).forEach((b, k) => { const w = W(b); w.s = surfaceFor(spec.walk_surfaces?.[k]) || ws; this.walk.push(w); });
      const bullets = (spec.bullets || []).map(x => ({ b: W(x.box), mat: x.mat || 'concrete', zone: x.zone || null }));
      if (bullets.length) {
        const all = bullets.map(x => x.b);
        const bb = [0, 1, 2].map(i => Math.min(...all.map(b => b[i]))).concat([3, 4, 5].map(i => Math.max(...all.map(b => b[i]))));
        this.placed.push({ id: pl.id, prop: pl.prop, bullets, box: new THREE.Box3(new THREE.Vector3(bb[0], bb[1], bb[2]), new THREE.Vector3(bb[3], bb[4], bb[5])) });
      }
    }
    this.meshes = [];
    for (const [name, list] of groups) {
      if (!list.length) continue; // [3.1] a group of only decals / lamp heads has no opaque boxes: no empty mesh
      const m = new THREE.Mesh(mergeBoxes(list), voxelMaterial()); m.name = `roadside:${name}`;
      this.root.add(m); this.meshes.push(m);
    }
    if (glow.length) { // unlit (same program as the house glow parts)
      const m = new THREE.Mesh(mergeBoxes(glow), new THREE.MeshBasicMaterial({ vertexColors: true })); m.name = 'roadside:glow';
      this.root.add(m); this.meshes.push(m);
    }
    // [3.1] street-light heads + glowing signs (parts with `light`): ONE unlit mesh for every head in the map (same
    // MeshBasicMaterial vertex-colour program as the glow parts = 0 new programs). Dimmer by day (setNight).
    this.lampMesh = null; this.poolMesh = null; this.lampParts = lamps.length; this.poolParts = pools.length;
    if (lamps.length) {
      const m = this.lampMesh = new THREE.Mesh(mergeBoxes(lamps), new THREE.MeshBasicMaterial({ vertexColors: true })); m.name = 'roadside:lamps';
      this.root.add(m); this.meshes.push(m);
    }
    // [3.1] light pools (props of kind `decal`): ONE merged additive mesh, depthWrite off, drawn after the opaque world;
    // brightness ramps in with the night (setNight) and the mesh is hidden by day (no draw call). Same basic
    // vertex-colour program (blending / depthWrite are not part of the program key).
    if (pools.length) {
      const m = this.poolMesh = new THREE.Mesh(mergeBoxes(pools), new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: true }));
      m.name = 'roadside:pools'; m.renderOrder = 2; m.visible = false; this.root.add(m); this.meshes.push(m);
    }
    this.setNight(0);
    this.streetLights = layout.street_lights || []; // [3.1] lamp heads (world, roadside.json street_lights) for the 4-light pool
    this.tris = this.meshes.reduce((n, m) => n + m.geometry.index.count / 3, 0);
    const all = [...this.colliders, ...this.walk, ...this.placed.map(p => [p.box.min.x, p.box.min.y, p.box.min.z, p.box.max.x, p.box.max.y, p.box.max.z])];
    this.aabb = new THREE.Box3(new THREE.Vector3(...[0, 1, 2].map(i => Math.min(...all.map(b => b[i])))), new THREE.Vector3(...[3, 4, 5].map(i => Math.max(...all.map(b => b[i])))));
    this._inv = new THREE.Vector3(); this._tb = new THREE.Vector3();
    this.hits = 0;
    // web-2.8: the props now cover a whole city block, so walk tops / colliders are bucketed in a 12 m grid (each box
    // listed in every cell it touches); supportAt / pushOut / forEachBlocker only look at the cells they need.
    this.cell = 12; this.gWalk = new Map(); this.gCol = new Map();
    const put = (g, b) => { for (let i = Math.floor(b[0] / this.cell); i <= Math.floor(b[3] / this.cell); i++) for (let j = Math.floor(b[2] / this.cell); j <= Math.floor(b[5] / this.cell); j++) { const k = i * 4096 + j; let l = g.get(k); if (!l) g.set(k, (l = [])); l.push(b); } };
    for (const b of this.walk) put(this.gWalk, b);
    for (const b of this.colliders) put(this.gCol, b);
    this._seen = new Set();
  }
  _cellList(g, x, z) { return g.get(Math.floor(x / this.cell) * 4096 + Math.floor(z / this.cell)) || EMPTY; }
  /** Calls f(box) once for every box of grid g touching the square (x +- r, z +- r). */
  _each(g, x, z, r, f) {
    const c = this.cell, i0 = Math.floor((x - r) / c), i1 = Math.floor((x + r) / c), j0 = Math.floor((z - r) / c), j1 = Math.floor((z + r) / c);
    if (i0 === i1 && j0 === j1) { for (const b of g.get(i0 * 4096 + j0) || EMPTY) f(b); return; }
    const seen = this._seen; seen.clear();
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) for (const b of g.get(i * 4096 + j) || EMPTY) if (!seen.has(b)) { seen.add(b); f(b); }
  }

  /** [3.1] night 0..1 (DayNight.night): pools ramp in (smoothstep pool_ramp [0.15, 0.6]), lamp heads go from day_dim to full. */
  setNight(n) {
    const R = this.layout.lights || {}, [a, b] = R.pool_ramp || [0.15, 0.6], t = Math.min(1, Math.max(0, (n - a) / (b - a))), k = t * t * (3 - 2 * t);
    if (this.poolMesh) { this.poolMesh.visible = k > 0.01; this.poolMesh.material.color.setScalar(k * (R.pool_gain ?? 1)); }
    if (this.lampMesh) this.lampMesh.material.color.setScalar((R.lamp_day ?? 0.45) + (1 - (R.lamp_day ?? 0.45)) * k);
    this.nightK = k;
  }
  stats() { return { groups: this.meshes.length, tris: Math.round(this.tris), colliders: this.colliders.length, walk: this.walk.length, placements: this.layout.placements.length }; }

  /** True when (x, z) is near the roadside props (the player then collides with them instead of the house). */
  near(x, z) { const A = this.aabb; return x > A.min.x - 1 && x < A.max.x + 1 && z > A.min.z - 1 && z < A.max.z + 1; }

  supportAt(x, z, y, up = STEP_UP, tops = false) {
    let s = 0;
    for (const b of this._cellList(this.gWalk, x, z)) if (x >= b[0] && x <= b[3] && z >= b[2] && z <= b[5] && b[4] <= y + up + 1e-4 && b[4] > s) s = b[4];
    if (tops) for (const b of this._cellList(this.gCol, x, z)) if (x >= b[0] && x <= b[3] && z >= b[2] && z <= b[5] && b[4] <= y + up + 1e-4 && b[4] > s) s = b[4]; // [3.1] #30
    return s;
  }

  /** [3.1] Surface of the walk top the feet (y) stand on, or null. */
  surfaceAt(x, z, y) {
    let best = -Infinity, s = null;
    for (const b of this._cellList(this.gWalk, x, z)) if (x >= b[0] && x <= b[3] && z >= b[2] && z <= b[5] && Math.abs(b[4] - y) < 0.08 && b[4] > best) { best = b[4]; s = b.s || 'concrete'; }
    return s;
  }
  /** Walk-blocking boxes (pumps, pillars, bollards, vending...): calls f(box). Vehicles also treat high walk tops as walls. */
  forEachBlocker(f, x, z, r = 4) { if (x === undefined) { for (const b of this.colliders) f(b); return; } this._each(this.gCol, x, z, r, f); }
  /** Walk tops near (x, z) (vehicles treat high ones - curbs, islands - as walls). */
  forEachWalk(f, x, z, r = 4) { this._each(this.gWalk, x, z, r, f); }

  /** Circle-vs-box push-out in XZ (horizontal only; WorldSet.collide does the step-up / fall for every body at once). */
  pushOut(pos, radius, height) {
    const near = this._near || (this._near = []); near.length = 0;
    this._each(this.gCol, pos.x, pos.z, radius + 0.5, b => near.push(b));
    for (let it = 0; it < 2; it++) {
      for (const b of near) {
        if (b[4] <= pos.y + STEP_UP || b[1] >= pos.y + height) continue;
        const cx = Math.max(b[0], Math.min(pos.x, b[3])), cz = Math.max(b[2], Math.min(pos.z, b[5]));
        const dx = pos.x - cx, dz = pos.z - cz, d2 = dx * dx + dz * dz;
        if (d2 >= radius * radius) continue;
        if (d2 > 1e-10) { const d = Math.sqrt(d2), k = (radius - d) / d; pos.x += dx * k; pos.z += dz * k; }
        else {
          const o = [[pos.x - b[0] + radius, -1, 0], [b[3] - pos.x + radius, 1, 0], [pos.z - b[2] + radius, 0, -1], [b[5] - pos.z + radius, 0, 1]].sort((p, q) => p[0] - q[0]);
          pos.x += o[0][1] * o[0][0]; pos.z += o[0][2] * o[0][0];
        }
      }
    }
  }

  /** Nearest bullet box along the ray within `far` (slab test, per-placement broad phase). Fills `out` and returns the distance, or -1. */
  raycast(ray, far, out) {
    if (!this.aabb.containsPoint(ray.origin)) { const e = ray.intersectBox(this.aabb, this._tb); if (!e || ray.origin.distanceTo(e) > far) return -1; }
    const o = ray.origin, d = ray.direction, inv = this._inv.set(1 / d.x, 1 / d.y, 1 / d.z);
    let best = far, ax = -1, hitP = null, hitB = null;
    for (const p of this.placed) {
      if (!p.box.containsPoint(o)) { const e = ray.intersectBox(p.box, this._tb); if (!e || o.distanceTo(e) > best) continue; }
      for (const x of p.bullets) {
        const b = x.b; let t0 = -Infinity, t1 = Infinity, a = -1, ok = true;
        for (let i = 0; i < 3 && ok; i++) {
          const oi = i === 0 ? o.x : i === 1 ? o.y : o.z, ii = i === 0 ? inv.x : i === 1 ? inv.y : inv.z;
          let u = (b[i] - oi) * ii, w = (b[i + 3] - oi) * ii;
          if (u > w) { const t = u; u = w; w = t; }
          if (u > t0) { t0 = u; a = i; }
          if (w < t1) t1 = w;
          if (t0 > t1) ok = false;
        }
        if (ok && t0 >= 0 && t0 < best) { best = t0; ax = a; hitP = p; hitB = x; }
      }
    }
    if (ax < 0) return -1;
    out.house = true; out.ground = false; out.object = null; out.panel = null; out.fixture = null; out.door = null; out.building = null; out.vehicle = null;
    out.prop = hitP; out.propBox = hitB;
    ray.at(best, out.point);
    out.normal.set(0, 0, 0).setComponent(ax, -Math.sign(ax === 0 ? d.x : ax === 1 ? d.y : d.z));
    return best;
  }

  /** Impact on a static prop: chips from the shared destruction system's debris pool, kind = the box material. */
  hit(h, destruction) {
    this.hits++;
    const x = h.propBox, c = CHIPS[x.mat] || CHIPS.concrete;
    destruction?.chips(h.point, h.normal, { color: c, count: x.mat === 'flesh' ? 5 : 3, speed: 1.5, size: x.mat === 'metal' ? 0.015 : 0.025 }, Math.max(0, h.point.y - 2));
    return { kind: x.mat === 'flesh' ? 'zombie' : x.mat, broken: false, head: x.zone === 'head', prop: h.prop.prop };
  }
}

/**
 * The world the player, bullets, impacts and vehicles see (web-2.7): every building (data/maps/buildings.json), the
 * roadside props and the vehicles. Collision = horizontal push-out from every body that is near, then ONE vertical
 * step (highest support of all bodies, else fall). Bullets = nearest hit over all bodies.
 */
export class WorldSet {
  constructor(buildings, roadside, destruction) {
    this.buildings = buildings; this.roadside = roadside; this.destruction = destruction; this.vehicles = [];
    this.house = buildings[0];
    this.bodies = []; // web-2.8: extra bodies (ammo crates, zombies): { raycast(ray, far, out), hit(h), pushOut?, supportAt?, forEachBlocker? }
  }
  add(body) { this.bodies.push(body); return body; }
  raycast(ray, far, out) {
    out.prop = null; out.vehicle = null; out.building = null; out.body = null;
    let best = -1, lim = far;
    for (const b of this.buildings) { const d = b.raycast(ray, lim, out); if (d >= 0) { best = d; lim = d; } }
    if (this.roadside) { const d = this.roadside.raycast(ray, lim, out); if (d >= 0) { best = d; lim = d; } }
    for (const v of this.vehicles) { const d = v.raycast(ray, lim, out); if (d >= 0) { best = d; lim = d; out.body = null; } }
    for (const o of this.bodies) { const d = o.raycast(ray, lim, out); if (d >= 0) { best = d; lim = d; out.body = o; out.vehicle = null; out.prop = null; out.building = null; } }
    return best;
  }
  hit(h, damage, dir) {
    if (h.body) return h.body.hit(h, damage, this.destruction, dir);
    if (h.vehicle) return h.vehicle.hit(h, this.destruction);
    if (h.prop) return this.roadside.hit(h, this.destruction);
    return (h.building || this.house).hit(h, damage);
  }
  /** Support height under (x, z) for a body at y. tops = [3.1] #30 the PLAYER also stands on the top of any solid prop
   *  (crates, furniture, roadside props); vehicles and zombies keep walk boxes only. */
  supportAt(x, z, y, up = STEP_UP, tops = false) {
    let s = 0;
    for (const b of this.buildings) if (b.near(x, z)) s = Math.max(s, b.supportAt(x, z, y, up, tops));
    if (this.roadside && this.roadside.near(x, z)) s = Math.max(s, this.roadside.supportAt(x, z, y, up, tops));
    for (const o of this.bodies) if (o.supportAt) s = Math.max(s, o.supportAt(x, z, y, up, tops));
    // [3.1] #30 (Recon): the PLAYER (tops) also stands on vehicles - roof, hood, bed; zombies / vehicles don't
    this.supportVehicle = null;
    if (tops) for (const v of this.vehicles) if (v.supportAt && !v.driver) { const h = v.supportAt(x, z, y, up); if (h > s) { s = h; this.supportVehicle = v; } }
    return s;
  }
  /** [3.1] Footstep surface under feet at (x, y, z) (addendum 5.3): broken glass shards close by -> glass; else the tagged
   *  floor / step / walk top the feet stand on (buildings, roadside); else a ground region (roadside layout `surfaces` or
   *  `groundRegions`: [{ box: [x0, z0, x1, z1], surface }], first match); else the layout's `ground_surface`; else concrete. */
  surfaceAt(x, z, y) {
    if (this.destruction?.glassNear?.(x, y, z)) return 'glass';
    for (const b of this.buildings) if (b.near(x, z, 0.2)) { const s = b.surfaceAt(x, z, y); if (s) return s; }
    if (this.roadside?.near(x, z)) { const s = this.roadside.surfaceAt(x, z, y); if (s) return s; }
    const L = this.roadside?.layout || {};
    for (const R of [...(this.groundRegions || []), ...(L.surfaces || [])]) { const b = R.box; if (x >= b[0] && x <= b[2] && z >= b[1] && z <= b[3]) return surfaceFor(R.surface) || 'concrete'; }
    return surfaceFor(L.ground_surface) || 'concrete';
  }
  /** [3.1] #30 wall check: true when the XZ segment (ax, az) -> (bx, bz) passes through a blocker taller than a step
   *  above the feet y (a wall, a prop), not counting boxes the start point is already inside. */
  crossesWall(ax, az, bx, bz, y, height) {
    let hit = false; const dx = bx - ax, dz = bz - az, r = Math.hypot(dx, dz) + 1;
    this.forEachBlocker((ax + bx) / 2, (az + bz) / 2, r, b => {
      if (hit || b[4] <= y + STEP_UP || b[1] >= y + height) return;
      if (ax > b[0] && ax < b[3] && az > b[2] && az < b[5]) return;
      let t0 = 0, t1 = 1;
      for (const [o, d, lo, hi] of [[ax, dx, b[0], b[3]], [az, dz, b[2], b[5]]]) {
        if (Math.abs(d) < 1e-12) { if (o <= lo || o >= hi) { t0 = 2; break; } continue; }
        let u = (lo - o) / d, w = (hi - o) / d; if (u > w) { const t = u; u = w; w = t; }
        t0 = Math.max(t0, u); t1 = Math.min(t1, w);
      }
      if (t0 < t1 && t0 <= 1) hit = true;
    });
    return hit;
  }
  /** [3.1] near plane 0.05: how far (<= max) a point at height y can move from (x, z) along the unit XZ direction
   *  (dx, dz) and still stay `clear` m (XZ box distance) from every blocker spanning y. Used to clamp the lean offset
   *  so the eye never gets within the near plane's reach of a wall (corners included). */
  freeAlong(x, z, dx, dz, max, y, clear) {
    const near = this._fa || (this._fa = []); near.length = 0;
    this.forEachBlocker(x + dx * max / 2, z + dz * max / 2, max / 2 + clear + 0.3, b => { if (b[1] < y && b[4] > y) near.push(b); });
    const ok = s => { const px = x + dx * s, pz = z + dz * s;
      for (const b of near) { const ex = Math.max(b[0] - px, 0, px - b[3]), ez = Math.max(b[2] - pz, 0, pz - b[5]); if (ex * ex + ez * ez < clear * clear) return false; } return true; };
    let s = 0; const step = 0.01;
    while (s + step <= max + 1e-9 && ok(s + step)) s += step;
    return Math.min(max, s);
  }
  /** Every box that blocks a vehicle near (x, z) within radius r: f(box). */
  forEachBlocker(x, z, r, f) {
    for (const b of this.buildings) if (b.near(x, z, r)) b.forEachBlocker(f);
    if (this.roadside && this.roadside.near(x, z)) { this.roadside.forEachBlocker(f, x, z, r + 1); this.roadside.forEachWalk(f, x, z, r + 1); }
    for (const o of this.bodies) o.forEachBlocker?.(x, z, r, f);
  }
  collide(pos, radius, height, dt, state) {
    // [3.1] #30: the XZ point before this frame's move + push-out; a push-out may never carry the body through a wall
    // [3.1] #30: standing on a vehicle that moved -> carried with it (its translation + turn since last frame), unless
    // the carry would cross a wall (then you stay put and drop off it beside the truck, never into geometry)
    const R = state.ride;
    if (R && R.v && (R.v.pos.x !== R.x || R.v.pos.z !== R.z || R.v.yaw !== R.yaw || R.v.pos.y !== R.y)) {
      const v = R.v, dyaw = v.yaw - R.yaw, s = Math.sin(dyaw), c = Math.cos(dyaw), rx = pos.x - R.x, rz = pos.z - R.z;
      const nx = v.pos.x + rx * c + rz * s, nz = v.pos.z - rx * s + rz * c;
      if (!this.crossesWall(pos.x, pos.z, nx, nz, pos.y, height)) {
        const ox = (state.safeX ?? pos.x) - pos.x, oz = (state.safeZ ?? pos.z) - pos.z;
        pos.x = nx; pos.z = nz; pos.y += v.pos.y - R.y; state.safeX = nx + ox; state.safeZ = nz + oz; state.carried = (state.carried || 0) + 1;
      }
    }
    const sx = state.safeX ?? pos.x, sz = state.safeZ ?? pos.z;
    for (let it = 0; it < 2; it++) { // [3.1] two passes over every source: a later source can't leave you in an earlier one
      for (const b of this.buildings) if (b.near(pos.x, pos.z)) b.pushOut(pos, radius, height);
      if (this.roadside && this.roadside.near(pos.x, pos.z)) this.roadside.pushOut(pos, radius, height);
      for (const v of this.vehicles) v.pushOut(pos, radius, height);
      for (const o of this.bodies) o.pushOut?.(pos, radius, height);
    }
    // wall clamp: if the resolved centre crossed a wall-height blocker since the last safe point (teleports > 1.5 m are
    // not checked), the body stays at the last safe point this frame instead of ending up on the far side
    if (Math.hypot(pos.x - sx, pos.z - sz) < 1.5 && this.crossesWall(sx, sz, pos.x, pos.z, pos.y, height)) {
      pos.x = sx; pos.z = sz; state.wallClamps = (state.wallClamps || 0) + 1;
    }
    const s = this.supportAt(pos.x, pos.z, pos.y, STEP_UP, true);
    // web-2.9 stairs: the body steps straight onto a step (up) and sticks to the ground going down a step (no
    // airborne hop per stair); the CAMERA eases over it (player.js eye smoothing), so there is no snap or jitter.
    // A real drop (more than stick_down_m, or already falling) still falls with gravity.
    const stick = state.stickDown ?? 0;
    if (s >= pos.y) { const land = state.vy || 0; pos.y = s; state.vy = 0; state.grounded = true; if (land > 0) state.landed = land; }
    else if (state.grounded && pos.y - s <= stick && !(state.vy > 0.5)) { pos.y = s; state.vy = 0; }
    else { state.vy = (state.vy || 0) + 9.8 * dt; state.grounded = false; pos.y = Math.max(s, pos.y - state.vy * dt); if (pos.y === s) { state.landed = state.vy; state.vy = 0; state.grounded = true; } }
    state.safeX = pos.x; state.safeZ = pos.z;
    const v = state.grounded && this.supportVehicle && Math.abs(pos.y - s) < 1e-6 ? this.supportVehicle : null;
    state.ride = v ? { v, x: v.pos.x, z: v.pos.z, y: v.pos.y, yaw: v.yaw } : null;
  }
}
