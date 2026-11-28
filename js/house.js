// Data-driven voxel house (web-2.4, web-2.5: rough openings, breakable light fixtures, animated doors). Reads a siege-map v0.2 "voxel-3d" map (data/maps/*.json) and the reusable prop
// specs (data/props/props.json). Draw-call budget: every wall panel of every wall is ONE InstancedMesh (+ one for the
// glass), breaking a panel only zero-scales its instance and turns its collider off (no geometry rebuild, no new
// material or shader). Floor, steps, frames and all props are ONE merged static mesh, glow parts ONE unlit mesh,
// ceiling + roof ONE mesh, the fan rotor ONE spinning mesh, debris ONE pooled InstancedMesh. Point lights (<= 3)
// are created here at load, never during play.
import * as THREE from 'three';
import { CUBE, mergeBoxes, voxelMaterial, concatGeometries } from './models.js';

const D2R = Math.PI / 180;
export const STEP_UP = 0.35; // highest ledge the player walks up without jumping
const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _c = new THREE.Color();
const QI = new THREE.Quaternion();

export async function loadMap(url, version) {
  const get = u => fetch(`${u}?v=${version}`, { cache: 'no-cache' }).then(r => { if (!r.ok) throw new Error(`${u} ${r.status}`); return r.json(); });
  const map = await get(url);
  if (map.format !== 'siege-map' || map.profile !== 'voxel-3d') throw new Error(`${url}: not a siege-map voxel-3d file`);
  const props = await get(map.props_file);
  return { map, props: props.props };
}

const bx = (lo, hi, color, extra) => ({ pos: lo.map((v, i) => (v + hi[i]) / 2), size: lo.map((v, i) => hi[i] - v), color, ...extra });
const rnd = (seed => () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; })(12345); // deterministic shading jitter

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
function partsBox(parts) {
  const lo = [0, 1, 2].map(i => Math.min(...parts.map(p => p.pos[i] - p.size[i] / 2)));
  const hi = [0, 1, 2].map(i => Math.max(...parts.map(p => p.pos[i] + p.size[i] / 2)));
  return [...lo, ...hi];
}

export class House {
  constructor(scene, { map, props }) {
    this.map = map; this.props = props; this.scene = scene;
    const root = this.root = new THREE.Group(); root.name = `map:${map.id}`;
    root.position.fromArray(map.placement.pos); root.rotation.y = (map.placement.yaw_deg || 0) * D2R;
    scene.add(root); root.updateMatrixWorld(true);
    this.yaw = map.placement.yaw_deg || 0;
    this.colliders = []; // world boxes that block walking: { b:[x0,y0,z0,x1,y1,z1], panel }
    this.walk = [];      // world boxes you can stand on (floor, steps)
    this.shoot = [];     // static world boxes that stop bullets (floor, roof, steps, frames, props)
    this.placed = [...map.props];
    this.buildPanels();
    this.buildStatic();
    this.buildLights();
    this.buildDoors();
    const all = [...this.colliders.map(c => c.b), ...this.walk, ...this.shoot, ...this.doors.map(d => d.swept)];
    this.aabb = new THREE.Box3(new THREE.Vector3(...[0, 1, 2].map(i => Math.min(...all.map(b => b[i])))), new THREE.Vector3(...[3, 4, 5].map(i => Math.max(...all.map(b => b[i])))));
    this.debris = new Debris(scene, 192);
    this.brokenCount = 0;
    this._inv = new THREE.Vector3(); this._tb = new THREE.Vector3();
  }

  /** Local (house) box -> world box (placement yaw is a multiple of 90 deg). */
  toWorld(b) { return placeBox(b, this.map.placement.pos, this.yaw); }

  // ---------------------------------------------------------------- walls -> breakable panel grids
  buildPanels() {
    const map = this.map, M = map.materials, G = map.panel_grid;
    const P = this.panels = []; // { lo, hi (world), c, s (local center/size), mat, hp, max, base: Color, mesh, idx, broken }
    const add = (w, a0, a1, y0, y1, mat, thick = w.thickness) => {
      const t = thick / 2, L = w.line;
      const lo = w.axis === 'x' ? [a0, y0, L - t] : [L - t, y0, a0];
      const hi = w.axis === 'x' ? [a1, y1, L + t] : [L + t, y1, a1];
      const m = M[mat];
      const j = 0.975 + 0.03 * rnd(); // subtle per-panel shading jitter so the breakable grid reads as voxels
      P.push({ wall: w.id, lo, hi, b: this.toWorld([...lo, ...hi]), mat, hp: m.hp, max: m.hp, base: new THREE.Color().setRGB(m.color[0] * j, m.color[1] * j, m.color[2] * j), broken: false });
    };
    this.openingProps = []; this.doorDefs = [];
    const ov = G.overlap || 0;
    for (const w of map.walls) {
      const a0 = Math.min(w.from, w.to), a1 = Math.max(w.from, w.to), H = w.height, by = w.base_y;
      // panels stop at the rough opening (the frame outline) and reach `overlap` into the frame: every panel edge
      // is buried inside the frame, so nothing pokes into the opening and no faces are coplanar (web-2.5)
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
            for (let c = 0; c < ncol; c++) for (let r = 0; r < nrow; r++) add(w, b0 + c * cw, b0 + (c + 1) * cw, by + p0 + r * rh, by + p0 + (r + 1) * rh, mat);
          }
        }
      }
      // openings: glass panes (breakable panels), frames + door leaf (static props)
      const sign = w.outside && w.outside[0] === '-' ? -1 : 1;
      for (const o of ops) {
        if (o.glass) add(w, o.a0, o.a1, by + o.y0, by + o.y1, o.glass, 0.02);
        const at = (along, y, perp = 0) => w.axis === 'x' ? [along, y, w.line + perp] : [w.line + perp, y, along];
        const yaw = w.axis === 'x' ? 0 : 90;
        if (o.frame) this.placed.push({ id: `${o.id}_frame`, prop: o.frame, pos: at(o.center, by + o.y0), yaw_deg: yaw });
        if (o.leaf) this.doorDefs.push({ w, o, sign }); // animated door (buildDoors)
      }
    }
    // one InstancedMesh for opaque panels, one for glass; instance colors carry the material + damage tint
    const make = (list, material) => {
      const mesh = new THREE.InstancedMesh(CUBE, material, Math.max(1, list.length));
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      list.forEach((p, i) => {
        p.mesh = mesh; p.idx = i;
        _p.set((p.lo[0] + p.hi[0]) / 2, (p.lo[1] + p.hi[1]) / 2, (p.lo[2] + p.hi[2]) / 2); _s.set(p.hi[0] - p.lo[0], p.hi[1] - p.lo[1], p.hi[2] - p.lo[2]);
        p.matrix = new THREE.Matrix4().compose(_p, QI, _s);
        mesh.setMatrixAt(i, p.matrix); mesh.setColorAt(i, p.base);
      });
      if (!list.length) mesh.setMatrixAt(0, ZERO);
      mesh.computeBoundingSphere();
      this.root.add(mesh);
      return mesh;
    };
    const glass = P.filter(p => p.mat === 'glass'), solid = P.filter(p => p.mat !== 'glass');
    this.wallMesh = make(solid, new THREE.MeshLambertMaterial());
    this.wallMesh.name = 'house_walls';
    const gm = M.glass || { opacity: 0.35 };
    this.glassMesh = make(glass, new THREE.MeshLambertMaterial({ transparent: true, opacity: gm.opacity, depthWrite: false }));
    this.glassMesh.name = 'house_glass';
    for (const p of P) this.colliders.push({ b: p.b, panel: p });
    this.panelCount = P.length;
  }

  // ---------------------------------------------------------------- floors, steps, props, ceiling/roof
  buildStatic() {
    const map = this.map, M = map.materials;
    const staticGeos = [], glowGeos = [], roofBoxes = [];
    // wood floor: thin planks (staggered, 4 tones) over a foundation slab
    for (const f of map.floors) {
      const [x0, z0, x1, z1] = f.rect, mat = M[f.material], [pw, pl] = mat.plank, top = f.y1;
      const boxes = [bx([x0, f.y0, z0], [x1, top - 0.02, z1], M[f.sides].color)];
      let row = 0;
      for (let z = z0; z < z1 - 1e-4; z += pw, row++) {
        const zz = Math.min(z1, z + pw);
        let x = x0 - (row % 3) * pl / 3;
        for (; x < x1 - 1e-4; x += pl) {
          const xa = Math.max(x0, x), xb = Math.min(x1, x + pl);
          if (xb - xa < 1e-3) continue;
          boxes.push(bx([xa, top - 0.02, z], [xb, top, zz], mat.colors[Math.floor(rnd() * mat.colors.length)]));
        }
      }
      staticGeos.push(mergeBoxes(boxes));
      const wb = this.toWorld([x0, f.y0, z0, x1, top, z1]);
      this.walk.push(wb); this.shoot.push(wb);
    }
    for (const s of map.steps || []) {
      const b = s.box;
      staticGeos.push(mergeBoxes([bx([b[0], b[1], b[2]], [b[3], b[4], b[5]], M[s.material].color)]));
      const wb = this.toWorld([b[0], 0, b[2], b[3], b[4], b[5]]);
      this.walk.push(wb); this.shoot.push(wb);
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
        else staticGeos.push(g);
      }
      if (spec.fixture) { // breakable light fixture: its glow parts go dark and its map lights go to 0 when shot
        const fx = spec.fixture;
        this.fixtures.push({ id: pl.id, fx, hp: fx.hp, max: fx.hp, broken: false, glow: pl._glow || null, lights: [],
          box: this.toWorld(placeBox(fx.box, pl.pos, pl.yaw_deg || 0)), off: new THREE.Color().fromArray(fx.off_color || [0.1, 0.1, 0.1]),
          debris: new THREE.Color().fromArray(fx.debris_color || [1, 0.9, 0.7]) });
      }
      const boxes = key => { const c = spec[key]; return c === 'none' ? [] : c === 'bbox' ? [partsBox(spec.parts)] : c; };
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
    this.staticMesh = new THREE.Mesh(concatGeometries(staticGeos), voxelMaterial()); this.staticMesh.name = 'house_static';
    this.glowMesh = new THREE.Mesh(concatGeometries(glowGeos), new THREE.MeshBasicMaterial({ vertexColors: true })); this.glowMesh.name = 'house_glow';
    this.glowOn = Float32Array.from(this.glowMesh.geometry.attributes.color.array); // lit colors, restored on repair
    // the ceiling faces down, where the hemisphere light only gives its dark ground color: lift it with a little
    // emissive (a uniform on the same Lambert/vertex-color program, so no extra shader)
    const roofMat = voxelMaterial(true); roofMat.emissive.setRGB(...(c.emissive || [0.32, 0.31, 0.29])); this.ceilLift = roofMat.emissive.clone();
    this.roofMesh = new THREE.Mesh(concatGeometries(roofBoxes.map(b => mergeBoxes([b]))), roofMat); this.roofMesh.name = 'house_roof';
    this.root.add(this.staticMesh, this.glowMesh, this.roofMesh);
    this.spinners = (map.animators || []).filter(a => a.type === 'spin').map(a => ({ mesh: this.propMeshes[`${a.prop}:${a.node}`], w: a.rpm * Math.PI / 30 })).filter(s => s.mesh);
    this.tris = [this.wallMesh, this.staticMesh, this.glowMesh, this.roofMesh, ...Object.values(this.propMeshes)].reduce((n, m) => n + (m.isInstancedMesh ? 12 * m.count : m.geometry.index.count / 3), 0);
  }

  buildLights() {
    this.lights = [];
    for (const L of this.map.lights || []) {
      if (L.type !== 'point') continue;
      const a = this.anchors[L.attach], off = a.spec.anchors?.[L.anchor] || [0, 0, 0];
      const p = placeBox([off[0], off[1], off[2], off[0], off[1], off[2]], a.pl.pos, a.pl.yaw_deg || 0);
      const light = new THREE.PointLight(0xffffff, L.intensity, L.distance, L.decay);
      light.color.setRGB(L.color[0], L.color[1], L.color[2]);
      light.position.set(p[0], p[1], p[2]); light.name = L.id;
      light.layers.enableAll(); // lit in the world pass and the viewmodel pass (same light count = same shader programs)
      this.root.add(light); this.lights.push(light);
      light.userData.on = L.intensity;
      this.fixtures.find(f => f.id === L.attach)?.lights.push(light); // shooting the fixture zeroes it (never removed: no recompile)
    }
  }

  // ---------------------------------------------------------------- doors (web-2.5)
  buildDoors() {
    this.doors = [];
    for (const { w, o, sign } of this.doorDefs) {
      const lf = o.leaf, spec = this.props[lf.prop], ax = w.axis === 'x';
      const inset = lf.hinge_inset ?? 0.025, hingeAlong = o.center - o.width / 2 + inset;
      const hinge = ax ? [hingeAlong, w.base_y, w.line] : [w.line, w.base_y, hingeAlong];
      // closed: slab (prop +x) along the wall axis; it opens toward the inside (opposite of `outside`)
      const along = ax ? [1, 0, 0] : [0, 0, 1], nin = ax ? [0, 0, -sign] : [-sign, 0, 0];
      const dirSign = (lf.swing === 'out' ? -1 : 1) * Math.sign(along[2] * nin[0] - along[0] * nin[2]) || 1;
      const mesh = new THREE.Mesh(mergeBoxes(spec.parts), voxelMaterial()); mesh.name = `door:${o.id}`;
      mesh.position.fromArray(hinge); this.root.add(mesh);
      const pb = partsBox(spec.parts), open = lf.open_deg ?? 90;
      const d = { id: o.id, mesh, hinge, closedYaw: ax ? 0 : -90, dirSign, openDeg: open, rate: open / (lf.swing_s ?? 0.45),
        angle: lf.start === 'open' ? open : 0, target: lf.start === 'open' ? open : 0, start: lf.start === 'open' ? open : 0,
        len: pb[3], y0: hinge[1] + pb[1], y1: hinge[1] + pb[4], t: 0.036, range: lf.use_range_m ?? 1.9,
        cosFacing: Math.cos((lf.use_facing_deg ?? 55) * D2R), boxes: [0, 1, 2, 3].map(() => [0, 0, 0, 0, 0, 0]),
        center: new THREE.Vector3(), moving: false };
      // swept area (broad-phase / AABB): the quarter circle the leaf can cover
      const r = d.len + 0.05, hw = this.toWorld([hinge[0] - r, d.y0, hinge[2] - r, hinge[0] + r, d.y1, hinge[2] + r]);
      d.swept = hw;
      this.layDoor(d);
      for (const b of d.boxes) this.colliders.push({ b, panel: null, door: d });
      this.doors.push(d);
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
  get anyDoorMoving() { return this.doors.some(d => d.angle !== d.target); }
  isOpen(d) { return d.target > 0; }
  toggleDoor(d, open = !this.isOpen(d)) { d.target = open ? d.openDeg : 0; this.onDoor?.(d, open); return open; }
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
      if (d.angle === d.target) continue;
      const step = d.rate * dt, diff = d.target - d.angle;
      d.angle = Math.abs(diff) <= step ? d.target : d.angle + Math.sign(diff) * step; // constant-speed swing (swing_s)
      this.layDoor(d);
    }
    this.debris.update(dt);
  }

  /** Height of the floor/steps under (x, z) that a player at feet height y can stand on (0 = ground). */
  supportAt(x, z, y) {
    let s = 0;
    for (const b of this.walk) if (x >= b[0] && x <= b[3] && z >= b[2] && z <= b[5] && b[4] <= y + STEP_UP + 1e-4 && b[4] > s) s = b[4];
    return s;
  }

  /** Push a standing/crouching player (circle in XZ) out of walls and furniture, and walk up floors/steps. */
  collide(pos, radius, height, dt, state) {
    const A = this.aabb;
    if (pos.x < A.min.x - 1 || pos.x > A.max.x + 1 || pos.z < A.min.z - 1 || pos.z > A.max.z + 1) { pos.y = Math.max(0, pos.y - 6 * dt); state.vy = 0; return; }
    for (let it = 0; it < 2; it++) {
      for (const c of this.colliders) {
        if (c.panel && c.panel.broken) continue;
        const b = c.b;
        if (b[4] <= pos.y + STEP_UP || b[1] >= pos.y + height) continue;
        const cx = Math.max(b[0], Math.min(pos.x, b[3])), cz = Math.max(b[2], Math.min(pos.z, b[5]));
        let dx = pos.x - cx, dz = pos.z - cz; const d2 = dx * dx + dz * dz;
        if (d2 >= radius * radius) continue;
        if (d2 > 1e-10) { const d = Math.sqrt(d2), k = (radius - d) / d; pos.x += dx * k; pos.z += dz * k; }
        else { // center inside the box: leave by the shallowest side
          const opts = [[pos.x - b[0] + radius, -1, 0], [b[3] - pos.x + radius, 1, 0], [pos.z - b[2] + radius, 0, -1], [b[5] - pos.z + radius, 0, 1]].sort((p, q) => p[0] - q[0]);
          pos.x += opts[0][1] * opts[0][0]; pos.z += opts[0][2] * opts[0][0];
        }
      }
    }
    const s = this.supportAt(pos.x, pos.z, pos.y);
    if (s >= pos.y) { pos.y = Math.min(s, pos.y + Math.max(0.02, (s - pos.y)) * Math.min(1, dt * 18) + 1e-4); if (s - pos.y < 0.003) pos.y = s; state.vy = 0; }
    else { state.vy = (state.vy || 0) + 9.8 * dt; pos.y = Math.max(s, pos.y - state.vy * dt); if (pos.y === s) state.vy = 0; }
  }

  /**
   * Nearest bullet hit along `ray` within `far`: intact panels + static boxes (slab test, broad-phase on the
   * house AABB). Fills out { house:true, panel, point, normal } and returns the distance, or returns -1.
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
    for (const p of this.panels) if (!p.broken) test(p.b, p);
    for (const b of this.shoot) test(b, null);
    for (const f of this.fixtures) if (!f.broken) test(f.box, null, f);
    for (const d of this.doors) for (const b of d.boxes) test(b, null, d); // doors stop rounds (solid wood, not breakable)
    if (bestAxis < 0) return -1;
    out.house = true; out.ground = false; out.object = null; out.panel = bestPanel;
    out.fixture = bestTag && bestTag.fx ? bestTag : null; out.door = bestTag && bestTag.hinge ? bestTag : null;
    ray.at(best, out.point);
    out.normal.set(0, 0, 0).setComponent(bestAxis, -Math.sign(bestAxis === 0 ? d.x : bestAxis === 1 ? d.y : d.z));
    return best;
  }

  floorUnder(point) { let s = 0; for (const b of this.walk) if (point.x >= b[0] && point.x <= b[3] && point.z >= b[2] && point.z <= b[5] && b[4] <= point.y + 0.05) s = Math.max(s, b[4]); return s; }

  /** Bullet impact: damage the panel (darker as it weakens), break it at 0 HP with a debris puff. */
  hit(h, damage) {
    const p = h.panel, fy = this.floorUnder(h.point);
    if (h.fixture) {
      const f = h.fixture; f.hp -= damage;
      if (f.hp <= 0 && !f.broken) { this.breakFixture(f, h.point, h.normal, fy); return { kind: 'fixture', broken: true }; }
      return { kind: 'fixture', broken: false };
    }
    if (h.door) { this.debris.emit(h.point, h.normal, _c.setRGB(0.2, 0.1, 0.045), 4, 1.4, 0.025, fy); return { kind: 'door', broken: false }; }
    if (!p) { this.debris.emit(h.point, h.normal, _c.setRGB(0.35, 0.33, 0.3), 3, 1.5, 0.025, fy); return { kind: 'house', broken: false }; }
    p.hp -= damage;
    if (p.hp <= 0) { this.breakPanel(p, h.point, h.normal, fy); return { kind: p.mat === 'glass' ? 'glass' : 'wall', broken: true }; }
    const k = 0.5 + 0.5 * Math.max(0, p.hp / p.max);
    p.mesh.setColorAt(p.idx, _c.copy(p.base).multiplyScalar(k)); p.mesh.instanceColor.needsUpdate = true;
    this.debris.emit(h.point, h.normal, p.base, 3, 1.6, 0.03, fy);
    return { kind: 'wall', broken: false };
  }

  breakPanel(p, point, normal, fy) {
    p.broken = true; p.hp = 0; this.brokenCount++;
    p.mesh.setMatrixAt(p.idx, ZERO); p.mesh.instanceMatrix.needsUpdate = true;
    const big = p.mat === 'glass' ? 0.035 : 0.07;
    this.debris.emit(point, normal, p.base, p.mat === 'glass' ? 10 : 14, 2.4, big, fy, p);
  }

  /** A shot light fixture: glow parts go dark, its point lights go to intensity 0 (kept in the scene, so the light
   *  count and every shader program stay the same), and it bursts into pooled debris. */
  breakFixture(f, point, normal, fy) {
    f.broken = true; f.hp = 0;
    for (const l of f.lights) l.intensity = 0;
    this.setGlow(f, false);
    this.debris.emit(point, normal, f.debris, 12, 2.0, 0.03, fy);
    this.debris.emit(point, normal, _c.setRGB(0.08, 0.08, 0.09), 4, 1.5, 0.02, fy);
    this.onFixture?.(f);
  }
  setGlow(f, on) {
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

  /** Reset building damage: walls + glass, light fixtures (lights back on), doors back to their start state (closed). */
  resetAll() {
    this.repair();
    for (const f of this.fixtures) { f.broken = false; f.hp = f.max; for (const l of f.lights) l.intensity = l.userData.on; this.setGlow(f, true); }
    for (const d of this.doors) { d.angle = d.target = d.start; this.layDoor(d); }
  }

  repair() {
    for (const p of this.panels) {
      p.broken = false; p.hp = p.max;
      p.mesh.setMatrixAt(p.idx, p.matrix); p.mesh.setColorAt(p.idx, p.base);
    }
    for (const m of [this.wallMesh, this.glassMesh]) { m.instanceMatrix.needsUpdate = true; if (m.instanceColor) m.instanceColor.needsUpdate = true; }
    this.brokenCount = 0;
  }

  stats() {
    return { panels: this.panelCount, broken: this.brokenCount, glass: this.panels.filter(p => p.mat === 'glass').length, props: this.placed.length,
      propSpecs: Object.keys(this.props).length, lights: this.lights.length, lightsOn: this.lightsOn, fixtures: this.fixtures.length,
      fixturesBroken: this.fixtures.filter(f => f.broken).length, doors: this.doors.length, doorsOpen: this.doors.filter(d => d.target > 0).length,
      colliders: this.colliders.length, tris: Math.round(this.tris + this.doors.reduce((n, d) => n + d.mesh.geometry.index.count / 3, 0)),
      meshes: 7 + this.doors.length };
  }

}

/** Pooled debris chunks: one InstancedMesh, fixed size, no allocation while playing. */
class Debris {
  constructor(scene, n) {
    this.n = n; this.next = 0; this.active = 0;
    this.mesh = new THREE.InstancedMesh(CUBE, new THREE.MeshLambertMaterial(), n);
    this.mesh.name = 'debris'; this.mesh.frustumCulled = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < n; i++) { this.mesh.setMatrixAt(i, ZERO); this.mesh.setColorAt(i, _c.setRGB(1, 1, 1)); }
    this.p = new Float32Array(n * 3); this.v = new Float32Array(n * 3); this.r = new Float32Array(n * 3);
    this.life = new Float32Array(n); this.size = new Float32Array(n); this.floor = new Float32Array(n);
    scene.add(this.mesh);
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
