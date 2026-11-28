// Shooting targets: steel plates on posts, Operator_Base voxel dummies, crates, a Texas star (web-2.3) and paper grid
// targets with persistent bullet holes and adjustable distance (web-2.4).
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
  constructor(scene, specs, tuning, opts = {}) {
    this.scene = scene; this.specs = specs; this.cfg = tuning.targets;
    // [3.1] range target carrier (Fabricator range_target_carrier): when tuning targets.paper.carrier names it and main
    // passes its prop spec, each paper lane is a trolley on the overhead rail instead of the wooden stand. It rides along
    // z (min_m..max_m, carrier.speed_mps) to the slider distance, the paper face sits on sockets.target_face and faces
    // +z (the shooter) without turning, and hits / holes land on that face.
    this.carrier = this.cfg.paper?.carrier && opts.carrier ? { ...this.cfg.paper.carrier, spec: opts.carrier } : null;
    this.list = []; this.hitMeshes = []; this._hits = [];
    this._v = new THREE.Vector3(); this._w = new THREE.Vector3(); this._s3 = new THREE.Vector3();
    this._m4 = new THREE.Matrix4(); this._qI = new THREE.Quaternion();
    for (const [x, d] of this.cfg.plates) this.addPlate(x, -d);
    for (const [x, d] of this.cfg.dummies) this.addDummy(x, -d);
    for (const [x, d] of this.cfg.crates) this.addCrate(x, -d);
    if (this.cfg.star) this.addStar(this.cfg.star);
    this.papers = [];
    if (this.cfg.paper) this.cfg.paper.lanes_x.forEach((x, i) => this.addPaper(i, x, this.cfg.paper.default_m[i]));
    this.addDistanceMarkers();
    this.world = null; // static/breakable world geometry (the house), tested after the targets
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
    let wd = -1;
    if (this.world) { wd = this.world.raycast(raycaster.ray, bestD, out); if (wd >= 0) bestD = wd; } // fills `out` on a hit
    const o = raycaster.ray.origin, d = raycaster.ray.direction;
    if (d.y < -1e-6) {
      const gd = -o.y / d.y;
      if (gd > 0 && gd < bestD) { out.object = null; out.ground = true; out.house = false; raycaster.ray.at(gd, out.point); return out; }
    }
    if (wd >= 0) return out;
    if (!best) return null;
    out.object = best.object; out.ground = false; out.house = false; out.point.copy(best.point);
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

  /**
   * Paper grid target: a 60 x 80 cm sheet (grid + scoring rings, one shared canvas texture) on a wooden stand.
   * Every hit leaves a persistent hole at the exact impact point: holes are instances of ONE pooled InstancedMesh
   * per target (cap cfg.holes_per_target, oldest recycled). Holes are children of the stand, so moving the target
   * keeps them on the sheet (Clear holes empties them).
   */
  addPaper(i, x, dist) {
    const c = this.cfg.paper, K = this.carrier, F = K?.spec.sockets?.target_face;
    const [W, H] = K ? (K.spec.target_face_m || c.sheet_m) : c.sheet_m, CY = K ? F[1] : c.center_y_m;
    if (K) x = K.lanes_x?.[i] ?? x;
    if (!this.paperMat) this.paperMat = new THREE.MeshLambertMaterial({ map: paperTexture(c) });
    if (!this.holeMat) this.holeMat = new THREE.MeshBasicMaterial({ color: 0x0b0b0b, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    if (!this.holeGeo) this.holeGeo = new THREE.CircleGeometry(0.5, 10);
    if (K && !this.standGeo) // the trolley, arm, clip bar and backer; its printed paper / ring parts give way to the textured sheet
      this.standGeo = mergeBoxes(K.spec.parts.filter(p => !/^(paper|ring_)/.test(p.name || '')));
    if (!this.standGeo) {
      const WOODC = [0.3, 0.2, 0.1], CARD = [0.42, 0.31, 0.19], top = CY + H / 2 + 0.06, b = [];
      const box = (lo, hi, color) => b.push({ pos: lo.map((v, k) => (v + hi[k]) / 2), size: lo.map((v, k) => hi[k] - v), color });
      for (const sx of [-1, 1]) {
        box([sx * (W / 2 + 0.06) - 0.025, 0, -0.045], [sx * (W / 2 + 0.06) + 0.025, top, 0.005], WOODC); // upright
        box([sx * (W / 2 + 0.06) - 0.03, 0, -0.3], [sx * (W / 2 + 0.06) + 0.03, 0.05, 0.25], WOODC);     // foot
      }
      box([-(W / 2 + 0.085), top - 0.05, -0.045], [W / 2 + 0.085, top, 0.005], WOODC);                     // top bar
      box([-(W / 2 + 0.085), CY - H / 2 - 0.08, -0.045], [W / 2 + 0.085, CY - H / 2 - 0.02, 0.005], WOODC); // bottom bar
      box([-W / 2 - 0.02, CY - H / 2 - 0.02, -0.04], [W / 2 + 0.02, CY + H / 2 + 0.02, -0.01], CARD);      // cardboard backer
      this.standGeo = mergeBoxes(b);
    }
    const root = new THREE.Group(); root.name = `paper_${i + 1}`;
    const stand = new THREE.Mesh(this.standGeo, voxelMaterial()); root.add(stand);
    const sheet = new THREE.Mesh(CUBE, this.paperMat); sheet.name = 'paper_sheet';
    const front = K ? F[2] : -0.004;
    sheet.scale.set(W, H, 0.004); sheet.position.set(0, CY, front - 0.002); root.add(sheet);
    const holes = new THREE.InstancedMesh(this.holeGeo, this.holeMat, c.holes_per_target);
    holes.count = 0; holes.frustumCulled = false; holes.name = 'paper_holes';
    holes.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    root.add(holes);
    this.scene.add(root);
    const t = new Target('paper', root, root, [sheet], 1);
    Object.assign(t, { lane: i, x, dist, holes, holeNext: 0, holeCount: 0, shots: 0, cy: CY, sheetFront: front, carrier: !!K });
    this.list.push(t); this.hitMeshes.push(sheet);
    this.papers.push(t);
    this.setPaperDistance(i, dist, true);
  }

  /** Move paper target `i` to `d` meters (stand + holes move together; it turns to face the firing line at x = 0). */
  setPaperDistance(i, d, snap = false) {
    const t = this.papers[i]; if (!t) return;
    const c = this.cfg.paper; d = Math.min(c.max_m, Math.max(c.min_m, d));
    t.dist = d;
    if (t.carrier) { if (snap || t.at == null) this.placePaper(t, d); return; } // [3.1] the carrier rides there (update)
    this.placePaper(t, d);
  }
  /** Put paper target `t` at `d` m down-range (carrier: along its rail, never turned). */
  placePaper(t, d) {
    const c = this.cfg.paper, o = this.carrier?.origin || [0, 0];
    t.at = d;
    if (t.carrier) { t.root.position.set(o[0] + t.x, 0, o[1] - d); t.root.rotation.y = 0; t.root.updateMatrixWorld(true); t.sphere.set(this._v.set(o[0] + t.x, t.cy, o[1] - d).clone(), 0.5); return; }
    t.root.position.set(t.x, 0, -d);
    t.root.rotation.y = c.face_shooter ? Math.atan2(-t.x, d) : 0;
    t.root.updateMatrixWorld(true);
    t.sphere.set(this._v.set(t.x, t.cy, -d).clone(), 0.65);
  }

  clearHoles() { for (const t of this.papers) { t.holes.count = 0; t.holeNext = 0; t.holeCount = 0; t.shots = 0; } }

  /** Hole at the exact impact point (sheet space), oldest recycled at the cap. Returns the ring (10 = bull). */
  hitPaper(t, point) {
    const l = t.root.worldToLocal(this._v.copy(point)), c = this.cfg.paper;
    const i = t.holeNext; t.holeNext = (i + 1) % c.holes_per_target; t.holeCount = Math.min(c.holes_per_target, t.holeCount + 1); t.shots++;
    const d = c.hole_d_m;
    this._m4.compose(this._w.set(l.x, l.y, t.sheetFront + 0.0005), this._qI, this._s3.set(d, d, 1));
    t.holes.setMatrixAt(i, this._m4); t.holes.count = t.holeCount; t.holes.instanceMatrix.needsUpdate = true;
    const r = Math.hypot(l.x, l.y - t.cy), ring = Math.max(0, 10 - Math.floor(r / c.ring_step_m));
    return { kind: 'paper', head: false, killed: false, ring, lane: t.lane };
  }

  /** Compile the hole shader at load: give each target one (invisible-sized) hole while renderer.compile runs. */
  prewarm(on) { for (const t of this.papers) { if (on) t.holes.setMatrixAt(0, this._m4.makeScale(1e-6, 1e-6, 1e-6)); t.holes.count = on ? Math.max(1, t.holeCount) : t.holeCount; } }

  /** Range distances: every target distance (plates, dummies, crates, star) plus the paper-lane marks to tuning.json paper.max_m (50 m indoor hall, [3.1]). */
  distances() {
    const c = this.cfg, set = new Set([...c.plates, ...c.dummies, ...c.crates].map(e => e[1]));
    if (c.star) set.add(c.star.dist);
    for (const d of c.marker_extra_m || []) set.add(d);
    return [...set].sort((a, b) => a - b);
  }

  /**
   * Distance markers: a yellow sign with the meters number on both sides of the range plus a white ground line
   * across it, at every range distance. All posts/boards/lines are ONE merged vertex-colored mesh and all numbers
   * are ONE quad mesh using one canvas texture atlas (2 draw calls for every marker together).
   */
  addDistanceMarkers() {
    const ds = this.distances(), [LX0, LX1] = this.cfg.markers_x || [-10, 10], SXS = [LX0 - 0.6, LX1 + 0.6], W = 0.7, H = 0.42, Y = 1.05;
    const boxes = [];
    const box = (lo, hi, color) => boxes.push({ pos: lo.map((v, i) => (v + hi[i]) / 2), size: lo.map((v, i) => hi[i] - v), color });
    for (const d of ds) {
      const z = -d;
      box([LX0, 0, z - 0.04], [LX1, 0.02, z + 0.04], [0.9, 0.9, 0.85]);                    // ground line
      for (const x of SXS) {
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
      for (const x of SXS) {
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
    if (t.kind === 'paper') return this.hitPaper(t, point);
    const head = !!mesh.userData.head || !!mesh.userData.bull;
    t.flash = FLASH_S;
    t.hp -= t.kind === 'dummy' && head ? t.maxHp : damage;
    const killed = t.hp <= 0;
    if (killed) { t.down = true; t.downT = this.cfg.reset_s; t.fallDir = dir.z < 0 ? -1 : 1; }
    if (t.kind === 'crate' && !killed) t.pivot.position.addScaledVector(new THREE.Vector3(dir.x, 0, dir.z).normalize(), 0.06);
    return { kind: t.kind, head, killed };
  }

  update(dt) {
    if (this.carrier) for (const t of this.papers) if (t.at !== t.dist) { // [3.1] carrier: glide to the slider distance
      const v = (this.carrier.speed_mps ?? 3) * dt, e = t.dist - t.at;
      this.placePaper(t, Math.abs(e) <= v ? t.dist : t.at + Math.sign(e) * v);
    }
    for (const t of this.list) {
      if (t.flash > 0) {
        t.flash -= dt;
        const on = t.flash > 0;
        for (const m of t.meshes) on ? m.material.emissive.setRGB(0.9, 0.9, 0.9) : m.material.emissive.copy(m.userData.baseEmissive);
      }
      if (t.kind === 'star') { this.updateStar(t, dt); continue; }
      if (t.kind === 'paper') continue;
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

/** Shared paper face: 2.5 cm grid (10 cm major lines), scoring rings every ring_step_m, orange bull, ring numbers. */
function paperTexture(c) {
  const [W, H] = c.sheet_m, PX = 800, cv = document.createElement('canvas');
  cv.width = Math.round(W * PX); cv.height = Math.round(H * PX);
  const g = cv.getContext('2d'), cx = cv.width / 2, cy = cv.height / 2, step = 0.025 * PX;
  g.fillStyle = '#f4f2ea'; g.fillRect(0, 0, cv.width, cv.height);
  for (let k = -20; k <= 20; k++) {
    const major = k % 4 === 0;
    g.strokeStyle = major ? 'rgba(40,90,150,0.55)' : 'rgba(60,120,180,0.28)'; g.lineWidth = major ? 2 : 1;
    g.beginPath(); g.moveTo(cx + k * step, 0); g.lineTo(cx + k * step, cv.height); g.stroke();
    g.beginPath(); g.moveTo(0, cy + k * step); g.lineTo(cv.width, cy + k * step); g.stroke();
  }
  const rs = c.ring_step_m * PX;
  g.fillStyle = '#e8562a'; g.beginPath(); g.arc(cx, cy, rs * 2, 0, Math.PI * 2); g.fill();
  g.strokeStyle = '#151515';
  for (let k = 1; k <= 10; k++) { g.lineWidth = k <= 2 ? 3 : 2.2; g.beginPath(); g.arc(cx, cy, rs * k, 0, Math.PI * 2); g.stroke(); }
  g.fillStyle = '#151515'; g.font = 'bold 16px system-ui, -apple-system, Helvetica, Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  for (let k = 3; k <= 10; k++) { const r = rs * (k - 0.5); g.fillText(String(11 - k), cx + r, cy); g.fillText(String(11 - k), cx - r, cy); g.fillText(String(11 - k), cx, cy - r); g.fillText(String(11 - k), cx, cy + r); }
  g.beginPath(); g.moveTo(cx - 8, cy); g.lineTo(cx + 8, cy); g.moveTo(cx, cy - 8); g.lineTo(cx, cy + 8); g.lineWidth = 2; g.stroke();
  g.font = 'bold 22px system-ui, -apple-system, Helvetica, Arial, sans-serif'; g.textAlign = 'left'; g.fillText('2.5 cm GRID', 14, 22);
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
  return tex;
}
