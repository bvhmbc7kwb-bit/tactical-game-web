// Generic data-driven voxel building (web-2.7; was house.js, web-2.4..2.6). EVERY building - the range house, the gas
// station store, any future one - is this one class fed by a siege-map v0.2 "voxel-3d" map (data/maps/*.json, listed
// in data/maps/buildings.json) + reusable prop specs (data/props/*.json). There is no per-building code.
// Breakable walls, glass, light fixtures, damage, debris and repair live in the SHARED destruction system
// (destruction.js); this class only builds the static parts (floors, steps, frames, props, ceiling/roof), the point
// lights (created at load, never during play), the doors, and answers walk / collision / bullet queries.
// Draw calls per building: panels (1 InstancedMesh per render class), static, glow, roof, door leaves, spinners.
import * as THREE from 'three';
import { mergeBoxes, voxelMaterial, concatGeometries } from './models.js';
import { surfaceFor } from './surface.js';

const D2R = Math.PI / 180;
export const STEP_UP = 0.35; // highest ledge the player walks up without jumping
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _c = new THREE.Color();

export async function loadMap(url, version) {
  const get = u => fetch(`${u}?v=${version}`, { cache: 'no-cache' }).then(r => { if (!r.ok) throw new Error(`${u} ${r.status}`); return r.json(); });
  const map = await get(url);
  if (map.format !== 'siege-map' || map.profile !== 'voxel-3d') throw new Error(`${url}: not a siege-map voxel-3d file`);
  const files = Array.isArray(map.props_file) ? map.props_file : [map.props_file];
  const props = Object.assign({}, ...(await Promise.all(files.map(get))).map(p => p.props)); // later files add / override specs
  return { map, props };
}

/** All buildings listed in data/maps/buildings.json (the world's building list is data, not code). */
export async function loadBuildings(listUrl, version) {
  const r = await fetch(`${listUrl}?v=${version}`, { cache: 'no-cache' }); if (!r.ok) throw new Error(`${listUrl} ${r.status}`);
  const list = await r.json();
  // [3.1] door types (data/doors.json, Tactician): every map door picks one with leaf.type (default 'basic')
  const du = listUrl.replace(/maps\/[^/]*$/, 'doors.json');
  const doorTypes = await fetch(`${du}?v=${version}`, { cache: 'no-cache' }).then(x => (x.ok ? x.json() : null)).then(j => j?.types || null).catch(() => null);
  return Promise.all(list.buildings.map(u => loadMap(u, version).then(m => ({ ...m, doorTypes }))));
}

const bx = (lo, hi, color, extra) => ({ pos: lo.map((v, i) => (v + hi[i]) / 2), size: lo.map((v, i) => hi[i] - v), color, ...extra });
const rnd = (seed => () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; })(54321); // deterministic floor plank tones

/** Yaw-only rotation of a prop-space box (multiples of 90 deg), returned in the parent's space. */
function placeBox(b, pos, yawDeg) {
  const k = ((Math.round(yawDeg / 90) % 4) + 4) % 4;
  let xs = [], zs = [];
  for (const [x0, z0] of [[b[0], b[2]], [b[3], b[2]], [b[0], b[5]], [b[3], b[5]]]) {
    let x = x0, z = z0;
    for (let i = 0; i < k; i++) { const t = x; x = z; z = -t; }
    xs.push(x); zs.push(z);
  }
  return [pos[0] + Math.min(...xs), pos[1] + b[1], pos[2] + Math.min(...zs), pos[0] + Math.max(...xs), pos[1] + b[4], pos[2] + Math.max(...zs)];
}
/** [3.1] XZ overlap depth of two world boxes (min of the x / z overlaps; <= 0 = apart). */
function boxXZ(a, b) { return Math.min(Math.min(a[3], b[3]) - Math.max(a[0], b[0]), Math.min(a[5], b[5]) - Math.max(a[2], b[2])); }
function partsBox(parts) {
  const lo = [0, 1, 2].map(i => Math.min(...parts.map(p => p.pos[i] - p.size[i] / 2)));
  const hi = [0, 1, 2].map(i => Math.max(...parts.map(p => p.pos[i] + p.size[i] / 2)));
  return [...lo, ...hi];
}

export class Building {
  constructor(scene, { map, props, doorTypes = null }, destruction) {
    this.map = map; this.props = props; this.scene = scene; this.doorTypes = doorTypes || {};
    const root = this.root = new THREE.Group(); root.name = `map:${map.id}`;
    root.position.fromArray(map.placement.pos); root.rotation.y = (map.placement.yaw_deg || 0) * D2R;
    scene.add(root); root.updateMatrixWorld(true);
    this.yaw = map.placement.yaw_deg || 0;
    this.colliders = []; // world boxes that block walking: { b:[x0,y0,z0,x1,y1,z1], panel }
    this.walk = [];      // world boxes you can stand on (floor, steps)
    this.shoot = [];     // static world boxes that stop bullets (floor, roof, steps, frames, props)
    this.placed = [...map.props];
    this.destruction = destruction;
    this.dest = destruction.addBuilding(this, map, b => this.toWorld(b), this.root); // breakable walls + glass (shared system)
    this.panels = this.dest.panels;
    for (const p of this.panels) this.colliders.push({ b: p.b, panel: p });
    this.placed.push(...this.dest.frames); this.doorDefs = this.dest.doorDefs; // frames + door leaves stay solid
    this.panelCount = this.panels.length;
    this.buildStatic();
    this.buildLights();
    this.buildDoors();
    const all = [...this.colliders.map(c => c.b), ...this.walk, ...this.shoot, ...this.doors.map(d => d.swept)];
    this.aabb = new THREE.Box3(new THREE.Vector3(...[0, 1, 2].map(i => Math.min(...all.map(b => b[i])))), new THREE.Vector3(...[3, 4, 5].map(i => Math.max(...all.map(b => b[i])))));
    this.debris = destruction.debris; // shared pool (kept as a field for older callers)
    this._inv = new THREE.Vector3(); this._tb = new THREE.Vector3();
  }

  /** Map-local rect inside the walls [x0, z0, x1, z1] (from the wall lines). */
  innerRect() {
    const xs = [], zs = [];
    for (const w of this.map.walls) (w.axis === 'x' ? zs : xs).push(w.line);
    return xs.length && zs.length ? [Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs)] : [0, 0, 0, 0];
  }
  /** web-2.8 interior LOD: furniture + stairs only drawn when the camera is within map.lod.interior_m of the building. */
  setDetail(cam) {
    const A = this.aabb, dx = Math.max(A.min.x - cam.x, 0, cam.x - A.max.x), dz = Math.max(A.min.z - cam.z, 0, cam.z - A.max.z), d2 = dx * dx + dz * dz;
    if (this.interiorMesh) this.interiorMesh.visible = d2 < this.lodM * this.lodM;
    // web-2.8 far LOD for the walls (shared destruction system builds the merged shell): lod.walls_m, default 30 m
    const W = this.map.lod?.walls_m ?? 30, far = d2 > W * W;
    if (far !== this.dest.far || (far && this.dest.dirty)) this.dest.setFar(far);
  }
  /** Local (house) box -> world box (placement yaw is a multiple of 90 deg). */
  toWorld(b) { return placeBox(b, this.map.placement.pos, this.yaw); }

  // ---------------------------------------------------------------- floors, steps, props, ceiling/roof
  buildStatic() {
    const map = this.map, M = map.materials;
    const staticGeos = [], glowGeos = [], roofBoxes = [];
    // web-2.8 LOD: with map.lod, furniture / stairs inside the walls go into their own mesh, hidden from far away
    const lod = map.lod?.interior_m, inner = this.innerRect(), inside = (x, z, y = 0) => lod && y < map.ceiling.y - 0.01 && x > inner[0] && x < inner[2] && z > inner[1] && z < inner[3];
    const interiorGeos = [];
    // wood floor: thin planks (staggered, 4 tones) over a foundation slab
    for (const f of map.floors) {
      const [x0, z0, x1, z1] = f.rect, mat = M[f.material], top = f.y1;
      const [pw, pl] = mat.plank || mat.tile || [z1 - z0, x1 - x0], stagger = mat.plank ? 3 : 1; // planks staggered, tiles on a grid
      const boxes = [bx([x0, f.y0, z0], [x1, top - 0.02, z1], M[f.sides].color)];
      // web-2.8: an upper floor's underside is the ceiling of the storey below: a thin ceiling layer in the lifted roof
      // mesh (its emissive is what keeps ceilings from going black under the hemisphere's ground colour)
      if (f.y0 > 0.5 && map.ceiling) roofBoxes.push(bx([x0, f.y0 - 0.01, z0], [x1, f.y0, z1], M[map.ceiling.material].color));
      let row = 0;
      for (let z = z0; z < z1 - 1e-4; z += pw, row++) {
        const zz = Math.min(z1, z + pw);
        let x = x0 - (row % stagger) * pl / stagger;
        for (; x < x1 - 1e-4; x += pl) {
          const xa = Math.max(x0, x), xb = Math.min(x1, x + pl);
          if (xb - xa < 1e-3) continue;
          const cols = mat.colors || [mat.color], ci = mat.plank ? Math.floor(rnd() * cols.length) : (row + Math.round((x - x0) / pl)) % cols.length;
          boxes.push(bx([xa, top - 0.02, z], [xb, top, zz], cols[ci]));
        }
      }
      staticGeos.push(mergeBoxes(boxes));
      const wb = this.toWorld([x0, f.y0, z0, x1, top, z1]);
      wb.s = surfaceFor(f.surface || mat.surface, f.material); // [3.1] footstep surface
      this.walk.push(wb); this.shoot.push(wb);
    }
    for (const s of map.steps || []) {
      const b = s.box;
      (inside((b[0] + b[3]) / 2, (b[2] + b[5]) / 2, b[1]) ? interiorGeos : staticGeos).push(mergeBoxes([bx([b[0], b[1], b[2]], [b[3], b[4], b[5]], M[s.material].color)]));
      const wb = this.toWorld([b[0], 0, b[2], b[3], b[4], b[5]]);
      wb.s = surfaceFor(s.surface || M[s.material]?.surface, s.material); // [3.1] footstep surface
      this.walk.push(wb); this.shoot.push(wb);
      // web-2.8 solid steps (stairs): block walking like a wall until you are within a step's height of the top
      if (s.solid) this.colliders.push({ b: this.toWorld(b), panel: null });
    }
    // props
    this.propMeshes = {}; this.anchors = {}; this.fixtures = []; let glowVerts = 0;
    for (const pl of this.placed) {
      const spec = this.props[pl.prop];
      if (!spec) throw new Error(`unknown prop ${pl.prop}`);
      _q.setFromAxisAngle(_s.set(0, 1, 0), (pl.yaw_deg || 0) * D2R);
      _m.compose(_p.fromArray(pl.pos), _q, _s.set(1, 1, 1));
      const groups = {};
      for (const part of spec.parts) { const k = part.node ? `node:${part.node}` : part.glow ? 'glow' : 'static'; (groups[k] ||= []).push(part); }
      for (const [k, parts] of Object.entries(groups)) {
        const g = mergeBoxes(parts);
        if (k.startsWith('node:')) { // separately animated sub-mesh (e.g. the fan rotor)
          const mesh = new THREE.Mesh(g, voxelMaterial()); mesh.position.fromArray(pl.pos); mesh.rotation.y = (pl.yaw_deg || 0) * D2R;
          mesh.name = `${pl.id}:${k.slice(5)}`; this.root.add(mesh); this.propMeshes[`${pl.id}:${k.slice(5)}`] = mesh;
          continue;
        }
        g.applyMatrix4(_m);
        if (k === 'glow') { pl._glow = [glowVerts, g.attributes.position.count]; glowVerts += g.attributes.position.count; glowGeos.push(g); }
        else (inside(pl.pos[0], pl.pos[2], pl.pos[1]) ? interiorGeos : staticGeos).push(g);
      }
      if (spec.fixture) { // breakable light fixture: its glow parts go dark and its map lights go to 0 when shot
        const fx = spec.fixture;
        this.fixtures.push({ id: pl.id, owner: this, fx, hp: fx.hp, max: fx.hp, broken: false, glow: pl._glow || null, lights: [],
          box: this.toWorld(placeBox(fx.box, pl.pos, pl.yaw_deg || 0)), off: new THREE.Color().fromArray(fx.off_color || [0.1, 0.1, 0.1]),
          debris: new THREE.Color().fromArray(fx.debris_color || [1, 0.9, 0.7]) });
      }
      // web-2.9: an opening frame's bbox spans its whole doorway / window, so for frames 'bbox' means each part's own box
      // (jambs + head): an open doorway never stops a round, on every building (closed leaves are the door's own boxes).
      const boxes = key => { const c = spec[key]; return c === 'none' ? [] : c === 'bbox' ? (pl.frame ? spec.parts.map(q => partsBox([q])) : [partsBox(spec.parts)]) : c.map(b => b.box || b); }; // [3.1] bullets may be { box, mat } (roadside format, Fabricator kits)
      for (const b of boxes('collide')) this.colliders.push({ b: this.toWorld(placeBox(b, pl.pos, pl.yaw_deg || 0)), panel: null });
      for (const b of boxes('bullets')) this.shoot.push(this.toWorld(placeBox(b, pl.pos, pl.yaw_deg || 0)));
      this.anchors[pl.id] = { pl, spec };
    }
    // ceiling (white, seen from inside) + roof slab with overhang (seen from outside)
    const c = map.ceiling, r = map.roof;
    // ceiling tiles (<= 1 m, on a shared grid: no T-junctions and no giant quads)
    for (const [x0, z0, x1, z1] of c.rects) {
      const nx = Math.ceil((x1 - x0) - 1e-6), nz = Math.ceil((z1 - z0) - 1e-6), sx = (x1 - x0) / nx, sz = (z1 - z0) / nz;
      for (let i = 0; i < nx; i++) for (let k = 0; k < nz; k++) roofBoxes.push(bx([x0 + i * sx, c.y, z0 + k * sz], [x0 + (i + 1) * sx, c.y + c.thickness, z0 + (k + 1) * sz], M[c.material].color));
    }
    for (const [x0, z0, x1, z1] of r.rects) {
      const o = r.overhang, y = c.y + c.thickness;
      roofBoxes.push(bx([x0 - o, y, z0 - o], [x1 + o, y + r.thickness, z1 + o], M[r.material].color));
      this.shoot.push(this.toWorld([x0 - o, c.y, z0 - o, x1 + o, y + r.thickness, z1 + o]));
    }
    this.staticMesh = new THREE.Mesh(concatGeometries(staticGeos), voxelMaterial()); this.staticMesh.name = `${map.id}:static`;
    this.glowMesh = new THREE.Mesh(concatGeometries(glowGeos), new THREE.MeshBasicMaterial({ vertexColors: true })); this.glowMesh.name = `${map.id}:glow`;
    this.glowOn = Float32Array.from(this.glowMesh.geometry.attributes.color.array); // lit colors, restored on repair
    // the ceiling faces down, where the hemisphere light only gives its dark ground color: lift it with a little
    // emissive (a uniform on the same Lambert/vertex-color program, so no extra shader)
    const roofMat = voxelMaterial(true); roofMat.emissive.setRGB(...(c.emissive || [0.32, 0.31, 0.29])); this.ceilLift = roofMat.emissive.clone();
    this.roofMesh = new THREE.Mesh(concatGeometries(roofBoxes.map(b => mergeBoxes([b]))), roofMat); this.roofMesh.name = `${map.id}:roof`;
    this.root.add(this.staticMesh, this.glowMesh, this.roofMesh);
    this.interiorMesh = null;
    if (interiorGeos.length) {
      this.interiorMesh = new THREE.Mesh(concatGeometries(interiorGeos), voxelMaterial()); this.interiorMesh.name = `${map.id}:interior`;
      this.root.add(this.interiorMesh);
    }
    this.lodM = lod || 0;
    this.spinners = (map.animators || []).filter(a => a.type === 'spin').map(a => ({ mesh: this.propMeshes[`${a.prop}:${a.node}`], w: a.rpm * Math.PI / 30 })).filter(s => s.mesh);
    this.tris = [...this.dest.meshes, this.staticMesh, this.glowMesh, this.roofMesh, ...(this.interiorMesh ? [this.interiorMesh] : []), ...Object.values(this.propMeshes)].reduce((n, m) => n + (m.isInstancedMesh ? 12 * m.count : m.geometry.index.count / 3), 0);
  }

  buildLights() {
    this.lights = []; this.baked = [];
    for (const L of this.map.lights || []) {
      if (L.type !== 'point') continue;
      const a = this.anchors[L.attach], off = a.spec.anchors?.[L.anchor] || [0, 0, 0];
      const p = placeBox([off[0], off[1], off[2], off[0], off[1], off[2]], a.pl.pos, a.pl.yaw_deg || 0);
      if (L.bake) { // web-2.8: baked into vertex colours (no THREE light: keeps the per-pixel light count low)
        const b = { name: L.id, isBaked: true, intensity: L.intensity, userData: { on: L.intensity }, pos: p, color: L.color, distance: L.distance, decay: L.decay ?? 2, ref: L.bake_ref ?? 1.2 };
        this.lights.push(b); this.baked.push(b);
        this.fixtures.find(f => f.id === L.attach)?.lights.push(b);
        continue;
      }
      const light = new THREE.PointLight(0xffffff, L.intensity, L.distance, L.decay);
      light.color.setRGB(L.color[0], L.color[1], L.color[2]);
      light.position.set(p[0], p[1], p[2]); light.name = L.id;
      light.layers.enableAll(); // lit in the world pass and the viewmodel pass (same light count = same shader programs)
      this.root.add(light); this.lights.push(light);
      light.userData.on = L.intensity;
      this.fixtures.find(f => f.id === L.attach)?.lights.push(light); // shooting the fixture zeroes it (never removed: no recompile)
    }
    if (this.baked.length) this.initBake();
  }
  /**
   * Baked point lights (map light `bake: true`): per vertex of the static / interior / node meshes, the light's Lambert
   * term (three.js falloff: I * (1 - (d/dist)^4)^2 / d^decay * max(n.l, 0)) relative to a reference ambient (bake_ref)
   * multiplies the vertex colour. Walls (instanced panels) are not baked. On / off (fixture shot, Reset) = swap colours.
   */
  initBake() {
    const targets = [this.staticMesh, this.interiorMesh, ...Object.values(this.propMeshes)].filter(Boolean);
    this.bakeSets = [];
    const v = new THREE.Vector3(), n = new THREE.Vector3(), inv = new THREE.Matrix4();
    for (const m of targets) {
      const g = m.geometry, P = g.attributes.position, N = g.attributes.normal, C = g.attributes.color;
      m.updateMatrix(); inv.copy(m.matrix); // node meshes are positioned in the root; static ones have identity
      const contrib = this.baked.map(L => {
        const a = new Float32Array(P.count); let any = false;
        for (let i = 0; i < P.count; i++) {
          v.fromBufferAttribute(P, i).applyMatrix4(inv); n.fromBufferAttribute(N, i).transformDirection(inv);
          const dx = L.pos[0] - v.x, dy = L.pos[1] - v.y, dz = L.pos[2] - v.z, d = Math.hypot(dx, dy, dz);
          if (d >= L.distance) continue;
          const ndl = Math.max(0, (n.x * dx + n.y * dy + n.z * dz) / (d || 1));
          const f = Math.max(0, 1 - (d / L.distance) ** 4) ** 2 / Math.max(d ** L.decay, 0.01);
          a[i] = Math.min(2.5, L.userData.on * f * ndl / (Math.PI * L.ref)); if (a[i] > 0) any = true;
        }
        return any ? a : null;
      });
      if (contrib.some(Boolean)) this.bakeSets.push({ C, base: Float32Array.from(C.array), contrib });
    }
    this.applyBake();
  }
  /** web-2.9: the day / night clock scales the baked lights (1 by day, ~3 at night: the light the lamps add stays
   * visible when the ambient goes dark). Rewrites vertex colours, so the clock only calls this in steps. */
  setBakeGain(g) { if (this.bakeGain === g) return; this.bakeGain = g; if (this.bakeSets?.length) this.applyBake(); }
  applyBake() {
    const G = this.bakeGain ?? 1;
    for (const S of this.bakeSets || []) {
      const a = S.C.array; a.set(S.base);
      this.baked.forEach((L, k) => {
        const c = S.contrib[k]; if (!c || !(L.intensity > 0)) return;
        const r = L.color[0], g = L.color[1], b = L.color[2], cap = this.bakeCap ?? 8; // cap: no blow-out next to a lamp at night
        for (let i = 0; i < c.length; i++) if (c[i] > 0) { const k = Math.min(cap, c[i] * G); a[i * 3] += S.base[i * 3] * k * r; a[i * 3 + 1] += S.base[i * 3 + 1] * k * g; a[i * 3 + 2] += S.base[i * 3 + 2] * k * b; }
      });
      S.C.needsUpdate = true;
    }
  }

  // ---------------------------------------------------------------- doors (web-2.5)
  buildDoors() {
    this.doors = [];
    for (const { w, o, sign } of this.doorDefs) {
      const lf = o.leaf, spec = this.props[lf.prop], ax = w.axis === 'x';
      // [3.1] the door TYPE (data/doors.json) wins over the 3.0 per-door fields; no type data = 3.0 behaviour
      const T = this.doorTypes[lf.type || 'basic'] || null;
      // [3.1] Fabricator's leaf is used as-is (no stretch). With a door type, the hinge axis is placed so the slab's
      // hinge-side edge sits leaf_clearance_m (0.5 mm) inside the opening: the leaf runs partsBox x0..x1 around its hinge
      // axis (x0 = -24.5 mm behind it), so the axis lands 25 mm in from the jamb and the latch side also clears by 0.5 mm.
      const pb = partsBox(spec.parts), open = T?.open_deg ?? lf.open_deg ?? 90;
      const inset = T ? (T.leaf_clearance_m ?? 0) - Math.min(0, pb[0]) : (lf.hinge_inset ?? 0.025), hingeAlong = o.center - o.width / 2 + inset;
      const hinge = ax ? [hingeAlong, w.base_y, w.line] : [w.line, w.base_y, hingeAlong];
      // closed: slab (prop +x) along the wall axis; it opens toward the inside (opposite of `outside`)
      const along = ax ? [1, 0, 0] : [0, 0, 1], nin = ax ? [0, 0, -sign] : [-sign, 0, 0];
      const dirSign = (lf.swing === 'out' ? -1 : 1) * Math.sign(along[2] * nin[0] - along[0] * nin[2]) || 1;
      const mesh = new THREE.Mesh(mergeBoxes(spec.parts), voxelMaterial()); mesh.name = `door:${o.id}`;
      mesh.position.fromArray(hinge); this.root.add(mesh);
      const len = pb[3], top = pb[4];
      const openS = T?.open_s ?? lf.swing_s ?? 0.45, closeS = T?.close_s ?? openS;
      const d = { id: o.id, mesh, hinge, closedYaw: ax ? 0 : -90, dirSign, openDeg: open, rateOpen: open / openS, rateClose: open / closeS,
        easeDeg: T?.ease_out_deg ?? 0, angle: lf.start === 'open' ? open : 0, target: lf.start === 'open' ? open : 0, start: lf.start === 'open' ? open : 0,
        len, y0: hinge[1] + pb[1], y1: hinge[1] + top, t: 0.036, range: T?.use_range_m ?? lf.use_range_m ?? 1.9,
        cosFacing: Math.cos((T?.use_facing_deg ?? lf.use_facing_deg ?? 55) * D2R), boxes: [0, 1, 2, 3].map(() => [0, 0, 0, 0, 0, 0]),
        center: new THREE.Vector3(), moving: false, type: T ? (lf.type || 'basic') : null,
        swingMode: lf.swing_mode ?? (T ? (T.swing === 'away_from_player' ? 'away' : 'fixed') : 'away'),
        deadband: T?.side_deadband_m ?? 0.1, reverse: T?.reverse_mid_swing ?? true, retryS: T?.blocked?.retry_s ?? 1.0,
        shove: T?.shove ?? false, blocked: false, blockedT: 0, bumped: false, held: false };
      // swept area (broad-phase / AABB): the half circle the leaf can cover (both sides)
      const r = d.len + 0.05, hw = this.toWorld([hinge[0] - r, d.y0, hinge[2] - r, hinge[0] + r, d.y1, hinge[2] + r]);
      d.swept = hw;
      this.layDoor(d);
      for (const b of d.boxes) this.colliders.push({ b, panel: null, door: d });
      this.doors.push(d);
    }
    // [3.1] props that can block a leaf: static colliders inside the swept area that the CLOSED leaf does not already
    // touch (the frame, jambs and walls are left out). Computed once; nothing per frame unless a door moves.
    for (const d of this.doors) {
      const S = d.swept, closed = d.boxes.map(b => b.slice());
      d.props = this.colliders.filter(c => !c.panel && !c.door && boxXZ(c.b, S) > 0 && closed.every(b => boxXZ(c.b, b) <= 0)).map(c => c.b);
    }
  }
  /** Pose the leaf mesh and its 4 collision/bullet boxes for the current angle (boxes are updated in place). */
  layDoor(d) {
    const yaw = (d.closedYaw + d.dirSign * d.angle) * D2R;
    d.mesh.rotation.y = yaw;
    const cx = Math.cos(yaw), cz = -Math.sin(yaw), [hx, , hz] = d.hinge, t = d.t;
    for (let i = 0; i < 4; i++) {
      const a = d.len * i / 4, b = d.len * (i + 1) / 4;
      const x0 = hx + cx * a, z0 = hz + cz * a, x1 = hx + cx * b, z1 = hz + cz * b;
      const wb = this.toWorld([Math.min(x0, x1) - t, d.y0, Math.min(z0, z1) - t, Math.max(x0, x1) + t, d.y1, Math.max(z0, z1) + t]);
      for (let k = 0; k < 6; k++) d.boxes[i][k] = wb[k];
    }
    const m = this.toWorld([hx + cx * d.len / 2, d.y0, hz + cz * d.len / 2, hx + cx * d.len / 2, d.y1, hz + cz * d.len / 2]);
    d.center.set(m[0], d.y0 + 1.1, m[2]);
  }
  get anyDoorMoving() { return this.doors.some(d => d.angle !== d.target && !d.held); }
  isOpen(d) { return d.target !== 0; }
  /** World XZ of the leaf's middle at a signed angle (deg), without moving the leaf. [3.1] */
  leafMid(d, angle) {
    const yaw = (d.closedYaw + d.dirSign * angle) * D2R, m = d.len / 2, [hx, , hz] = d.hinge;
    const w = this.toWorld([hx + Math.cos(yaw) * m, 0, hz - Math.sin(yaw) * m, hx + Math.cos(yaw) * m, 0, hz - Math.sin(yaw) * m]);
    return [w[0], w[2]];
  }
  /** [3.1] Which way a door opens when used from world point `from` (x, z): always away from that side of the doorway
   *  (debug list 2.9: no one-way doors, no shove). A leaf with swing "fixed" keeps its 2.x one-way swing (future door types). */
  openSign(d, from, fwd = null) {
    if (d.swingMode === 'fixed' || !from) return 1;
    const a = this.leafMid(d, d.openDeg), b = this.leafMid(d, -d.openDeg);
    // standing in the doorway (closer than side_deadband_m to the door plane): swing away from where the camera looks
    const m = this.leafMid(d, 0), h = this.toWorld([...d.hinge, ...d.hinge]), ux = m[0] - h[0], uz = m[1] - h[2], L = Math.hypot(ux, uz) || 1;
    const plane = Math.abs(((from.x - h[0]) * -uz + (from.z - h[2]) * ux) / L);
    if (fwd && plane < d.deadband) { const fx = m[0] + fwd.x, fz = m[1] + fwd.z; return Math.hypot(a[0] - fx, a[1] - fz) >= Math.hypot(b[0] - fx, b[1] - fz) ? 1 : -1; } // the faced side counts as the near side
    return Math.hypot(a[0] - from.x, a[1] - from.z) >= Math.hypot(b[0] - from.x, b[1] - from.z) ? 1 : -1;
  }
  /** Use a door. from = the player's position (x, z), fwd = view direction (for the doorway deadband). [3.1] Opening
   *  swings away from the player; using it mid-swing reverses from the current angle (reverse_mid_swing). */
  toggleDoor(d, open = !this.isOpen(d), from = null, fwd = null) {
    let sign;
    if (open && d.angle !== 0 && d.reverse) sign = Math.sign(d.angle);          // reopen mid-close: same side
    else sign = this.openSign(d, from, fwd);
    if (open && d.angle === 0) this.doorNoise(d, 'door_open');
    d.target = open ? sign * d.openDeg : 0; d.blocked = false; d.blockedT = 0; d.bumped = false; d.held = false;
    this.onDoor?.(d, open); return open;
  }
  doorNoise(d, kind) { this.onDoorNoise?.(d, kind, d.center); }
  /** [3.1] How deep the leaf boxes cut into the bodies near the door (players / zombies as XZ circles), 0 = clear. */
  doorPenetration(d, bodies) {
    let pen = 0;
    if (d.props) for (const p of d.props) for (const b of d.boxes) { if (b[4] <= p[1] || b[1] >= p[4]) continue; const o = boxXZ(p, b); if (o > pen) pen = o; }
    if (bodies) for (const q of bodies) for (const b of d.boxes) {
      if (b[4] <= q.pos.y + 0.05 || b[1] >= q.pos.y + q.height) continue;
      const cx = Math.max(b[0], Math.min(q.pos.x, b[3])), cz = Math.max(b[2], Math.min(q.pos.z, b[5]));
      const p = q.radius - Math.hypot(q.pos.x - cx, q.pos.z - cz);
      if (p > pen) pen = p;
    }
    return pen;
  }
  /** The door the player can use: within range of the leaf's middle and roughly in front of the view. */
  usableDoor(eye, fwd) {
    let best = null, bestD = Infinity;
    for (const d of this.doors) {
      // distance to the leaf's middle and to the doorway (hinge side + closed middle), whichever is nearer
      _p.copy(d.center).sub(eye); const dist = _p.length();
      if (dist > d.range) continue;
      _p.y *= 0.5; _p.normalize();
      if (_p.dot(fwd) < d.cosFacing) continue;
      if (dist < bestD) { bestD = dist; best = d; }
    }
    return best;
  }

  // ---------------------------------------------------------------- per frame
  update(dt) {
    for (const s of this.spinners) s.mesh.rotation.y += s.w * dt;
    for (const d of this.doors) {
      if (d.angle === d.target || d.held) continue;
      // [3.1] open_s / close_s at constant speed, the last ease_out_deg eased (never below 25% speed)
      const closing = Math.abs(d.target) < Math.abs(d.angle) || Math.sign(d.target) !== Math.sign(d.angle) && d.angle !== 0;
      const rate = closing ? d.rateClose : d.rateOpen, diff = d.target - d.angle;
      const ease = d.easeDeg > 0 && Math.abs(diff) < d.easeDeg ? Math.max(0.25, Math.abs(diff) / d.easeDeg) : 1;
      const step = rate * ease * dt, prev = d.angle;
      const bodies = this.doorBodies?.() || null, pen0 = this.doorPenetration(d, bodies);
      d.angle = Math.abs(diff) <= step ? d.target : d.angle + Math.sign(diff) * step;
      this.layDoor(d);
      // [3.1] no shove (addendum 2.2 / 2.4): a leaf that would cut deeper into the player, a zombie, a prop or a vehicle
      // stops at contact (ajar), bumps once, keeps trying for retry_s, then holds that angle until it is used again
      if (!d.shove && this.doorPenetration(d, bodies) > pen0 + 1e-4) {
        d.angle = prev; this.layDoor(d); d.blocked = true; d.blockedT += dt;
        if (!d.bumped) { d.bumped = true; this.doorNoise(d, 'door_bump'); this.onDoorBump?.(d); }
        if (d.blockedT >= d.retryS) { d.held = true; d.target = d.angle; }
        continue;
      }
      d.blocked = false;
      if (d.angle === 0 && prev !== 0) this.doorNoise(d, 'door_close'); // the latch
    }
  }

  /** True when (x, z) is within `m` m of this building (broad phase for collision). */
  near(x, z, m = 1) { const A = this.aabb; return x > A.min.x - m && x < A.max.x + m && z > A.min.z - m && z < A.max.z + m; }

  /** Height of the floor/steps under (x, z) that something at height y can step onto (`up` = max step, 0 = ground). */
  supportAt(x, z, y, up = STEP_UP, tops = false) {
    let s = 0;
    for (const b of this.walk) if (x >= b[0] && x <= b[3] && z >= b[2] && z <= b[5] && b[4] <= y + up + 1e-4 && b[4] > s) s = b[4];
    // [3.1] #30: the top of any solid prop / furniture / frame is walkable for the player (land on a crate, a counter)
    if (tops) for (const c of this.colliders) { if (c.panel || c.door) continue; const b = c.b;
      if (x >= b[0] && x <= b[3] && z >= b[2] && z <= b[5] && b[4] <= y + up + 1e-4 && b[4] > s) s = b[4]; }
    return s;
  }

  /** [3.1] Surface tag of the floor / step the feet (y) stand on at (x, z), or null when not on one of this building's. */
  surfaceAt(x, z, y) {
    let best = -Infinity, s;
    for (const b of this.walk) if (x >= b[0] && x <= b[3] && z >= b[2] && z <= b[5] && Math.abs(b[4] - y) < 0.08 && b[4] > best) { best = b[4]; s = b.s; }
    return best === -Infinity ? null : (s || surfaceFor(this.map?.surface) || 'concrete');
  }
  /** Every box that blocks movement right now (intact panels, furniture, frames, door leaves): calls f(box). */
  forEachBlocker(f) { for (const c of this.colliders) if (!c.panel || this.dest.blocks(c.panel)) f(c.b); }

  /** Push a standing/crouching player (circle in XZ) out of walls and furniture (horizontal only; see WorldSet.collide). */
  pushOut(pos, radius, height) {
    for (let it = 0; it < 2; it++) this.forEachBlocker(b => {
      if (b[4] <= pos.y + STEP_UP || b[1] >= pos.y + height) return;
      const cx = Math.max(b[0], Math.min(pos.x, b[3])), cz = Math.max(b[2], Math.min(pos.z, b[5]));
      const dx = pos.x - cx, dz = pos.z - cz, d2 = dx * dx + dz * dz;
      if (d2 >= radius * radius) return;
      if (d2 > 1e-10) { const d = Math.sqrt(d2), k = (radius - d) / d; pos.x += dx * k; pos.z += dz * k; }
      else { // center inside the box: leave by the shallowest side
        const o = [[pos.x - b[0] + radius, -1, 0], [b[3] - pos.x + radius, 1, 0], [pos.z - b[2] + radius, 0, -1], [b[5] - pos.z + radius, 0, 1]].sort((p, q) => p[0] - q[0]);
        pos.x += o[0][1] * o[0][0]; pos.z += o[0][2] * o[0][0];
      }
    });
  }

  /**
   * Nearest bullet hit along `ray` within `far`: intact panels + static boxes + fixtures + door leaves (slab test,
   * broad-phase on the building AABB). Fills out { house:true, building, panel, fixture, door, point, normal }.
   */
  raycast(ray, far, out) {
    if (!this.aabb.containsPoint(ray.origin)) { const e = ray.intersectBox(this.aabb, this._tb); if (!e || ray.origin.distanceTo(e) > far) return -1; }
    const o = ray.origin, d = ray.direction, inv = this._inv.set(1 / d.x, 1 / d.y, 1 / d.z);
    let best = far, bestAxis = -1, bestPanel = null, bestTag = null;
    const test = (b, panel, tag = null) => {
      let t0 = -Infinity, t1 = Infinity, ax = -1;
      for (let i = 0; i < 3; i++) {
        const oi = i === 0 ? o.x : i === 1 ? o.y : o.z, ii = i === 0 ? inv.x : i === 1 ? inv.y : inv.z;
        let a = (b[i] - oi) * ii, c = (b[i + 3] - oi) * ii;
        if (a > c) { const t = a; a = c; c = t; }
        if (a > t0) { t0 = a; ax = i; }
        if (c < t1) t1 = c;
        if (t0 > t1) return;
      }
      if (t0 >= 0 && t0 < best) { best = t0; bestAxis = ax; bestPanel = panel; bestTag = tag; }
    };
    for (const p of this.panels) if (this.dest.blocks(p)) test(p.b, p);
    for (const b of this.shoot) test(b, null);
    for (const f of this.fixtures) if (!f.broken) test(f.box, null, f);
    for (const dr of this.doors) for (const b of dr.boxes) test(b, null, dr); // doors stop rounds (solid wood, not breakable)
    if (bestAxis < 0) return -1;
    out.house = true; out.ground = false; out.object = null; out.prop = null; out.vehicle = null; out.building = this; out.panel = bestPanel;
    out.fixture = bestTag && bestTag.fx ? bestTag : null; out.door = bestTag && bestTag.hinge ? bestTag : null;
    ray.at(best, out.point);
    out.normal.set(0, 0, 0).setComponent(bestAxis, -Math.sign(bestAxis === 0 ? d.x : bestAxis === 1 ? d.y : d.z));
    return best;
  }

  floorUnder(point) { let s = 0; for (const b of this.walk) if (point.x >= b[0] && point.x <= b[3] && point.z >= b[2] && point.z <= b[5] && b[4] <= point.y + 0.05) s = Math.max(s, b[4]); return s; }

  /** Bullet impact: all damage rules are in the shared destruction system. */
  hit(h, damage) { return this.destruction.hit(h, damage, this.floorUnder(h.point)); }

  /** Rendering side of a fixture's state (called by the destruction system): glow parts lit/dark, its lights on/0
   *  (lights are never removed or added, so the light count and every shader program stay the same). */
  setFixtureOn(f, on) {
    for (const l of f.lights) l.intensity = on ? l.userData.on : 0;
    if (f.lights.some(l => l.isBaked)) this.applyBake();
    if (!f.glow) return;
    const col = this.glowMesh.geometry.attributes.color, a = col.array, [s0, n] = f.glow;
    for (let i = s0; i < s0 + n; i++) {
      if (on) { a[i * 3] = this.glowOn[i * 3]; a[i * 3 + 1] = this.glowOn[i * 3 + 1]; a[i * 3 + 2] = this.glowOn[i * 3 + 2]; }
      else { a[i * 3] = f.off.r; a[i * 3 + 1] = f.off.g; a[i * 3 + 2] = f.off.b; }
    }
    col.needsUpdate = true;
  }
  /** Scale the ceiling's emissive lift with the world light (dusk = dimmer, so the lamps matter). A uniform only. */
  setAmbient(k) { this.roofMesh.material.emissive.copy(this.ceilLift).multiplyScalar(k); }
  get lightsOn() { return this.lights.filter(l => l.intensity > 0).length; }
  get brokenCount() { return this.dest.brokenCount; }
  resetDoors() { for (const d of this.doors) { d.angle = d.target = d.start; d.blocked = d.held = d.bumped = false; d.blockedT = 0; this.layDoor(d); } }
  /** This building only (the menu's "Reset building damage" resets every building through the destruction system). */
  resetAll() {
    this.dest.repair();
    for (const f of this.fixtures) { f.broken = false; f.hp = f.max; this.setFixtureOn(f, true); }
    this.resetDoors();
  }
  repair() { this.dest.repair(); }

  stats() {
    const d = this.dest.stats();
    return { id: this.map.id, panels: d.panels, broken: d.broken, glass: d.glass, props: this.placed.length,
      propSpecs: Object.keys(this.props).length, lights: this.lights.length, lightsOn: this.lightsOn, fixtures: this.fixtures.length,
      fixturesBroken: this.fixtures.filter(f => f.broken).length, doors: this.doors.length, doorsOpen: this.doors.filter(x => x.target !== 0).length,
      colliders: this.colliders.length, tris: Math.round(this.tris + this.doors.reduce((n, x) => n + x.mesh.geometry.index.count / 3, 0)),
      meshes: this.dest.meshes.length + 3 + this.doors.length + Object.keys(this.propMeshes).length };
  }
}
