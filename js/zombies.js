// web-2.8 roaming zombies: a pool of N (data/zombies.json `count`) built from the one voxel zombie model
// (data/props/world_props.json `zombie`). They walk the city nav graph (data/maps/city.json `nav`: an 8 m grid of nodes
// clear of buildings, the station and the range, edges only where the straight walk is clear), never chase or attack,
// die when shot (head shots x head_mult), fall away from the shot, lie, sink, and respawn after a delay at a node at
// least respawn.min_dist_m from the player and outside the camera view.
//
// Behaviour = a swappable state machine: STATES[name] = { enter(z, ctx, arg), update(z, ctx, dt) -> next state | null }.
// Built in: wander (walk to a random neighbour node), idle (stand), goto (A* along the graph to a point, then idle),
// dying, dead. zombies.goTo(point, {radius, count}) is the hook for 2.9 noise awareness: it sends living zombies toward
// a point without touching the rest of the code. Replace or add states with zombies.setStates({...}).
//
// Rendering: per zombie a group of 3 meshes (body + two legs pivoting at the hip) sharing 3 merged geometries and the
// shared voxel material (no new shader program, no lights); hidden beyond draw_m. Hit test: the model's head / body
// bullet boxes in the zombie's own frame (yaw only), with a sphere broad phase.
import * as THREE from 'three';
import { mergeBoxes, voxelMaterial } from './models.js';

const partBox = p => [0, 1, 2].map(i => p.pos[i] - p.size[i] / 2).concat([0, 1, 2].map(i => p.pos[i] + p.size[i] / 2));
const BLOOD = [0.12, 0.2, 0.06];
const ease = t => t * t * (3 - 2 * t);

/** Coarse LOD: re-voxelize parts on a `cell` grid (cell colour = average of the parts whose centre falls in it). */
function coarse(parts, cell) {
  const m = new Map();
  for (const p of parts) {
    const k = p.pos.map(v => Math.floor(v / cell + 1e-6)).join(',');
    const e = m.get(k) || { c: [0, 0, 0], n: 0, k: k.split(',').map(Number) };
    e.c[0] += p.color[0]; e.c[1] += p.color[1]; e.c[2] += p.color[2]; e.n++; m.set(k, e);
  }
  return mergeBoxes([...m.values()].map(e => ({ pos: e.k.map(i => (i + 0.5) * cell), size: [cell, cell, cell], color: e.c.map(v => v / e.n) })));
}

function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

/** Built-in states. Each zombie z has: pos (Vector3), yaw, node (current node), target (Vector2 | null), path, t, ... */
export const STATES = {
  wander: {
    enter(z, c) { z.path = null; z.pickNext(c); },
    update(z, c, dt) {
      if (z.walk(c, dt)) { // reached the node
        if (c.rand() < c.cfg.idle.chance) return 'idle';
        z.pickNext(c);
      }
      return null;
    },
  },
  idle: {
    enter(z, c) { const [a, b] = c.cfg.idle.time_s; z.t = a + c.rand() * (b - a); z.speed = 0; },
    update(z, c, dt) { z.t -= dt; z.animIdle(dt); return z.t <= 0 ? 'wander' : null; },
  },
  goto: { // walk the graph to `arg` ({x, z}; arg.tree = a shared Dijkstra tree toward it), then arg.then (default idle)
    enter(z, c, arg) {
      z.path = arg.tree ? c.nav.follow(arg.tree, z.node) : c.nav.path(z.node, c.nav.nearest(arg.x, arg.z));
      z.goal = arg; z.then = arg.then || 'idle'; z.gotoMult = arg.speed_mult || c.cfg.goto_speed_mult; z.nextOnPath(c);
    },
    update(z, c, dt) {
      if (z.walk(c, dt, z.gotoMult)) { if (!z.nextOnPath(c)) return z.then; }
      return null;
    },
  },
  search: { // web-2.9: arrived where the noise was - stand and look around, then wander off again
    enter(z, c) { const [a, b] = c.noiseCfg?.investigate?.search_s || [3, 6]; z.t = a + c.rand() * (b - a); z.speed = 0; z.look0 = z.yaw; z.lookT = 0; },
    update(z, c, dt) {
      z.t -= dt; z.lookT += dt; z.animIdle(dt);
      z.yaw = z.look0 + Math.sin(z.lookT * 1.3) * 1.1; z.group.rotation.y = z.yaw;
      return z.t <= 0 ? 'wander' : null;
    },
  },
  dying: {
    enter(z, c, dir) {
      z.t = 0; z.speed = 0;
      // fall away from the shot: the direction in the zombie's own frame decides forward / backward / sideways
      const lx = dir ? dir.x * Math.cos(z.yaw) - dir.z * Math.sin(z.yaw) : 0, lz = dir ? dir.x * Math.sin(z.yaw) + dir.z * Math.cos(z.yaw) : -1;
      z.fall = Math.abs(lz) >= Math.abs(lx) ? ['x', lz > 0 ? 1 : -1] : ['z', lx > 0 ? -1 : 1];
      c.onDeath?.(z);
    },
    update(z, c, dt) {
      const D = c.cfg.death; z.t += dt;
      const f = Math.min(1, z.t / D.fall_s), ang = ease(f) * Math.PI / 2 * z.fall[1];
      z.tilt.rotation.set(z.fall[0] === 'x' ? ang : 0, 0, z.fall[0] === 'z' ? ang : 0);
      const s = Math.max(0, z.t - D.fall_s - D.lie_s) / D.sink_s;
      z.tilt.position.y = -ease(Math.min(1, s)) * D.sink_m;
      return s >= 1 ? 'dead' : null;
    },
  },
  dead: {
    enter(z, c) { z.group.visible = false; const [a, b] = c.cfg.respawn.delay_s; z.t = a + c.rand() * (b - a); },
    update(z, c, dt) { z.t -= dt; if (z.t > 0) return null; return z.respawn(c) ? 'wander' : (z.t = 1, null); },
  },
};

class Nav {
  constructor(nav) {
    this.nodes = nav.nodes; this.adj = nav.nodes.map(() => []);
    for (const [a, b] of nav.edges) { this.adj[a].push(b); this.adj[b].push(a); }
  }
  nearest(x, z) { let best = 0, bd = Infinity; this.nodes.forEach((n, i) => { const d = (n[0] - x) ** 2 + (n[1] - z) ** 2; if (d < bd) { bd = d; best = i; } }); return best; }
  /** web-2.9: Dijkstra from `to` over the whole graph -> next[] (the neighbour one step closer to `to`). One per noise
   * event, shared by every zombie that heard it (an A* per zombie would cost ~20x for a horde). */
  tree(to) {
    const N = this.nodes, n = N.length, dist = new Float64Array(n).fill(Infinity), next = new Int32Array(n).fill(-1), done = new Uint8Array(n);
    dist[to] = 0; next[to] = to;
    for (let k = 0; k < n; k++) {
      let u = -1, bd = Infinity; for (let i = 0; i < n; i++) if (!done[i] && dist[i] < bd) { bd = dist[i]; u = i; }
      if (u < 0) break; done[u] = 1;
      for (const v of this.adj[u]) { const d = bd + Math.hypot(N[u][0] - N[v][0], N[u][1] - N[v][1]); if (d < dist[v]) { dist[v] = d; next[v] = u; } }
    }
    return { to, next };
  }
  follow(tree, from) { const out = []; let v = from, guard = 0; if (tree.next[v] < 0) return out; while (v !== tree.to && guard++ < 999) { v = tree.next[v]; out.push(v); } return out; }
  /** A* over the graph; returns the node list after `from` up to `to` (empty when from === to or unreachable). */
  path(from, to) {
    if (from === to) return [];
    const N = this.nodes, h = i => Math.hypot(N[i][0] - N[to][0], N[i][1] - N[to][1]);
    const g = new Map([[from, 0]]), prev = new Map(), open = [[h(from), from]], done = new Set();
    while (open.length) {
      let bi = 0; for (let i = 1; i < open.length; i++) if (open[i][0] < open[bi][0]) bi = i;
      const [, u] = open.splice(bi, 1)[0];
      if (u === to) break;
      if (done.has(u)) continue; done.add(u);
      for (const v of this.adj[u]) {
        const nd = g.get(u) + Math.hypot(N[u][0] - N[v][0], N[u][1] - N[v][1]);
        if (nd < (g.get(v) ?? Infinity)) { g.set(v, nd); prev.set(v, u); open.push([nd + h(v), v]); }
      }
    }
    if (!prev.has(to)) return [];
    const out = []; for (let v = to; v !== from; v = prev.get(v)) out.push(v);
    return out.reverse();
  }
}

class Zombie {
  constructor(i, geos, c) {
    this.i = i; this.c = c;
    this.group = new THREE.Group(); this.group.name = `zombie_${i}`; this.group.rotation.order = 'YXZ';
    this.tilt = new THREE.Group(); this.group.add(this.tilt);
    const mat = voxelMaterial(), hip = c.cfg.anim.hip_y;
    this.body = new THREE.Mesh(geos.body, mat); this.tilt.add(this.body);
    this.legs = [geos.legL, geos.legR].map(g => { const p = new THREE.Group(); p.position.y = hip; const m = new THREE.Mesh(g, mat); m.position.y = -hip; p.add(m); this.tilt.add(p); return p; });
    this.pos = this.group.position; this.yaw = 0; this.node = 0; this.target = null; this.path = null;
    this.speed = 0; this.baseSpeed = 0.6; this.phase = c.rand() * 10; this.hp = c.cfg.health; this.state = null; this.alive = true;
    this.t = 0; this.fall = null; this.goal = null; this.prevNode = -1;
  }
  setLod(G) {
    if (this.lodG === G) return; this.lodG = G; this.body.geometry = G.body;
    for (const [i, k] of [[0, 'legL'], [1, 'legR']]) { this.legs[i].visible = !G.far; if (!G.far) this.legs[i].children[0].geometry = G[k]; }
  }
  setState(name, arg) {
    const S = this.c.states[name]; if (!S) throw new Error(`zombie state ${name}?`);
    this.state = name; S.enter?.(this, this.c, arg);
  }
  pickNext(c) {
    const adj = c.nav.adj[this.node]; if (!adj.length) { this.target = null; return; }
    let n = adj[Math.floor(c.rand() * adj.length)];
    if (n === this.prevNode && adj.length > 1) n = adj[(adj.indexOf(n) + 1) % adj.length]; // keep going, don't pace back and forth
    this.prevNode = this.node; this.node = n; const p = c.nav.nodes[n];
    this.target = { x: p[0] + (c.rand() - 0.5) * 3, z: p[1] + (c.rand() - 0.5) * 3 }; // a little off the grid so they don't walk in lines
  }
  nextOnPath(c) {
    if (!this.path || !this.path.length) { this.target = null; return false; }
    this.prevNode = this.node; this.node = this.path.shift(); const p = c.nav.nodes[this.node];
    this.target = this.path.length ? { x: p[0], z: p[1] } : { x: this.goal.x, z: this.goal.z };
    return true;
  }
  /** Step toward the target; true once it is reached. Turns smoothly, follows the ground (curbs, sidewalks). */
  walk(c, dt, mult = 1) {
    if (!this.target) return true;
    const dx = this.target.x - this.pos.x, dz = this.target.z - this.pos.z, d = Math.hypot(dx, dz);
    if (d < 0.25) return true;
    const want = Math.atan2(dx, dz);
    let dy = ((want - this.yaw + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
    const turn = c.cfg.turn_rate_rad_s * dt; this.yaw += Math.max(-turn, Math.min(turn, dy));
    this.speed = this.baseSpeed * mult * Math.max(0.2, Math.cos(dy)); // slow down while turning
    const s = Math.min(d, this.speed * dt);
    this.pos.x += Math.sin(this.yaw) * s; this.pos.z += Math.cos(this.yaw) * s;
    this.pos.y = c.world ? c.world.supportAt(this.pos.x, this.pos.z, this.pos.y + 0.05, 0.3) : 0;
    this.group.rotation.y = this.yaw;
    // shamble: legs swing with distance walked, a little side-to-side sway
    const A = c.cfg.anim; this.phase += s / A.stride_m * Math.PI;
    const a = Math.sin(this.phase) * A.leg_deg * Math.PI / 180;
    this.legs[0].rotation.x = a; this.legs[1].rotation.x = -a;
    this.tilt.rotation.z = Math.sin(this.phase * 0.5) * A.sway_deg * Math.PI / 180;
    return false;
  }
  animIdle(dt) { for (const l of this.legs) l.rotation.x *= Math.max(0, 1 - dt * 6); this.tilt.rotation.z *= Math.max(0, 1 - dt * 3); }
  place(c, n) {
    const p = c.nav.nodes[n]; this.node = n; this.prevNode = -1;
    this.pos.set(p[0], 0, p[1]); this.pos.y = c.world ? c.world.supportAt(p[0], p[1], 0.5, 0.6) : 0;
    this.yaw = c.rand() * Math.PI * 2; this.group.rotation.y = this.yaw;
    this.tilt.rotation.set(0, 0, 0); this.tilt.position.y = 0; for (const l of this.legs) l.rotation.x = 0;
    this.hp = c.cfg.health; this.alive = true; this.group.visible = true; this.inRange = true;
    this.baseSpeed = c.cfg.speed_mps[0] + c.rand() * (c.cfg.speed_mps[1] - c.cfg.speed_mps[0]);
  }
  /** Respawn at a node far enough from the player and out of the camera view (respawn.* in data). */
  respawn(c) {
    const R = c.cfg.respawn, P = c.playerPos;
    for (let k = 0; k < R.tries; k++) {
      const n = Math.floor(c.rand() * c.nav.nodes.length), p = c.nav.nodes[n];
      const d = P ? Math.hypot(p[0] - P.x, p[1] - P.z) : Infinity;
      if (P && d < R.min_dist_m) continue;
      if (R.max_dist_m && d > R.max_dist_m) continue;
      if (R.out_of_view && c.frustum && c.frustum.intersectsSphere(c._sph.set(c._v.set(p[0], 0.9, p[1]), 1.2))) continue;
      if (c.zombies.some(o => o !== this && o.alive && Math.hypot(o.pos.x - p[0], o.pos.z - p[1]) < 3)) continue;
      this.place(c, n); c.respawns++;
      return true;
    }
    return false;
  }
  kill(dir) { if (!this.alive) return; this.alive = false; this.hp = 0; this.setState('dying', dir); }
}

export class Zombies {
  constructor(scene, city, spec, cfg, opts = {}) {
    this.cfg = cfg; this.nav = new Nav(city.nav); this.world = opts.world || null;
    this.rand = rng(opts.seed ?? 2808); this.states = { ...STATES };
    this.root = new THREE.Group(); this.root.name = 'zombies'; scene.add(this.root);
    // split the model at the hip: parts that start below hip_y are legs (left = -x, right = +x), the rest is the body
    const hip = cfg.anim.hip_y, parts = spec.parts.filter(p => !p.glow), eps = 1e-4;
    const legs = parts.filter(p => p.pos[1] - p.size[1] / 2 < hip - eps);
    const sets = { body: parts.filter(p => !legs.includes(p)), legL: legs.filter(p => p.pos[0] < 0), legR: legs.filter(p => p.pos[0] >= 0) };
    this.geos = Object.fromEntries(Object.entries(sets).map(([k, v]) => [k, mergeBoxes(v)]));
    // far LOD (beyond lod_m): the same model re-voxelized at 2x the voxel size (~1/4 of the triangles)
    const cell = cfg.lod_cell_m ?? 0.15;
    this.geosFar = { body: coarse(parts, cell), legL: null, legR: null, far: true }; // one mesh (legs still, 1 draw call)
    this.lodM = cfg.lod_m ?? 25;
    // web-2.9: every far zombie is one instance of the coarse model: the whole far crowd = 1 draw call
    this.farMesh = new THREE.InstancedMesh(this.geosFar.body, voxelMaterial(), cfg.count); this.farMesh.name = 'zombies_far';
    this.farMesh.count = 0; this.farMesh.frustumCulled = false; this.farMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage); this.root.add(this.farMesh);
    this._mat = new THREE.Matrix4(); this.heard = 0; this.trees = new Map(); this.noiseCfg = opts.noise || null;
    this.boxes = (spec.bullets || []).map(b => ({ b: b.box, zone: b.zone || 'body' }));
    this.zombies = [];
    this._v = new THREE.Vector3(); this._sph = new THREE.Sphere(); this._o = new THREE.Vector3(); this._d = new THREE.Vector3(); this._inv = new THREE.Vector3();
    this.frustum = null; this.playerPos = null; this.respawns = 0; this.kills = 0; this.headshots = 0;
    for (let i = 0; i < cfg.count; i++) {
      const z = new Zombie(i, this.geos, this); this.root.add(z.group); this.zombies.push(z);
    }
    this.spawnAll(opts.playerPos || null);
  }
  /** Place every zombie at a random node (not right next to the player), walking. */
  spawnAll(playerPos) {
    this.playerPos = playerPos;
    const save = this.frustum; this.frustum = null; // at load nothing is "in view" yet
    for (const z of this.zombies) { if (!z.respawn(this)) z.place(this, Math.floor(this.rand() * this.nav.nodes.length)); z.setState('wander'); }
    this.frustum = save; this.respawns = 0;
  }
  setStates(extra) { Object.assign(this.states, extra); }
  /** web-2.9 noise listener: living zombies inside the radius walk to (near) the source, look around, then wander. */
  hear(e) {
    const I = this.noiseCfg?.investigate || {}, r2 = e.radius * e.radius;
    let list = this.zombies.filter(z => z.alive && z.state !== 'dying' && (z.pos.x - e.x) ** 2 + (z.pos.z - e.z) ** 2 <= r2);
    if (!list.length) return 0;
    if (I.max_per_event > 0) list = list.sort((a, b) => ((a.pos.x - e.x) ** 2 + (a.pos.z - e.z) ** 2) - ((b.pos.x - e.x) ** 2 + (b.pos.z - e.z) ** 2)).slice(0, I.max_per_event);
    const goalNode = this.nav.nearest(e.x, e.z), gn = this.nav.nodes[goalNode];
    let tree = this.trees.get(goalNode);
    if (!tree) { tree = this.nav.tree(goalNode); this.trees.set(goalNode, tree); if (this.trees.size > 24) this.trees.delete(this.trees.keys().next().value); }
    let n = 0;
    for (const z of list) {
      if ((z.state === 'goto' || z.state === 'search') && z.goal && Math.hypot(z.goal.sx - e.x, z.goal.sz - e.z) < (I.reissue_m ?? 4)) continue; // already on it
      const j = I.jitter_m ?? 2;
      z.setState('goto', { x: gn[0] + (this.rand() - 0.5) * 2 * j, z: gn[1] + (this.rand() - 0.5) * 2 * j, sx: e.x, sz: e.z, tree, then: 'search', speed_mult: I.speed_mult, kind: e.kind });
      n++;
    }
    this.heard += n; return n;
  }
  /** 2.9 hook: send living zombies (within `radius` of the point, at most `count`, nearest first) toward a point. */
  goTo(point, { radius = Infinity, count = Infinity } = {}) {
    const live = this.zombies.filter(z => z.alive && Math.hypot(z.pos.x - point.x, z.pos.z - point.z) <= radius)
      .sort((a, b) => Math.hypot(a.pos.x - point.x, a.pos.z - point.z) - Math.hypot(b.pos.x - point.x, b.pos.z - point.z)).slice(0, count);
    for (const z of live) z.setState('goto', { x: point.x, z: point.z });
    return live.length;
  }
  get alive() { return this.zombies.filter(z => z.alive).length; }
  stats() { return { count: this.zombies.length, alive: this.alive, kills: this.kills, headshots: this.headshots, respawns: this.respawns, tris: Math.round((this.geos.body.index.count + this.geos.legL.index.count + this.geos.legR.index.count) / 3), trisFar: Math.round(this.geosFar.body.index.count / 3), near: this.zombies.filter(z => z.group.visible && z.lodG === this.geos).length, far: this.farMesh.count, heard: this.heard, states: this.zombies.reduce((o, z) => (o[z.state] = (o[z.state] || 0) + 1, o), {}) }; }

  /** ctx: { camera, playerPos, vehicles } */
  update(dt, ctx = {}) {
    this.playerPos = ctx.playerPos || this.playerPos;
    if (ctx.camera) { const cam = ctx.camera; this.frustum ||= new THREE.Frustum(); this._m ||= new THREE.Matrix4(); this.frustum.setFromProjectionMatrix(this._m.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)); }
    const D2 = this.cfg.draw_m ** 2, P = this.playerPos, C = ctx.camPos || P, L2 = this.lodM * this.lodM;
    for (const z of this.zombies) {
      const next = this.states[z.state].update(z, this, dt);
      if (next) z.setState(next);
      if (z.state !== 'dead') {
        const d2 = C ? (z.pos.x - C.x) ** 2 + (z.pos.z - C.z) ** 2 : 0;
        z.inRange = d2 < D2; z.far = d2 > L2;
        z.group.visible = z.inRange && !z.far;     // near: own meshes (animated legs); far: an instance (below)
        if (!z.far) z.setLod(this.geos);
      } else z.inRange = false;
      // run over by a moving vehicle
      if (z.alive && ctx.vehicles) for (const v of ctx.vehicles) {
        if (Math.abs(v.speed) < this.cfg.vehicle_kill_mps) continue;
        const dx = z.pos.x - v.pos.x, dz = z.pos.z - v.pos.z;
        if (dx * dx + dz * dz < 2.4 * 2.4 && Math.abs(z.pos.y - v.pos.y) < 1.5) { this.kills++; z.kill(this._v.set(Math.sin(v.yaw) * Math.sign(v.speed), 0, Math.cos(v.yaw) * Math.sign(v.speed))); this.onHit?.(z, false, true); }
      }
    }
    this.updateFar();
  }

  /** Far zombies -> instances of the coarse model (pose = group yaw + the dying tilt / sink). */
  /** Prewarm: one far instance at `pos` so its program is compiled at load (the next updateFar() rewrites it). */
  prewarmFar(pos) { this.farMesh.count = 1; this.farMesh.setMatrixAt(0, new THREE.Matrix4().makeTranslation(pos.x, pos.y, pos.z)); this.farMesh.instanceMatrix.needsUpdate = true; }
  updateFar() {
    let n = 0; const M = this._mat;
    for (const z of this.zombies) {
      if (!z.inRange || !z.far || z.state === 'dead') continue;
      z.group.updateMatrix(); z.tilt.updateMatrix(); M.multiplyMatrices(z.group.matrix, z.tilt.matrix);
      this.farMesh.setMatrixAt(n++, M);
    }
    this.farMesh.count = n; this.farMesh.instanceMatrix.needsUpdate = true;
    return n;
  }
  // ---- WorldSet body ----
  raycast(ray, far, out) {
    let best = far, hit = null, zone = null, ax = -1;
    for (const z of this.zombies) {
      if (!z.alive || !z.inRange) continue;
      // broad phase: sphere around the zombie (center 0.9 m up, radius 1.1)
      const cx = z.pos.x - ray.origin.x, cy = z.pos.y + 0.9 - ray.origin.y, cz = z.pos.z - ray.origin.z;
      const tc = cx * ray.direction.x + cy * ray.direction.y + cz * ray.direction.z;
      if (tc < -1.1 || tc - 1.1 > best || cx * cx + cy * cy + cz * cz - tc * tc > 1.21) continue;
      // ray into the zombie's frame (yaw only; dying zombies are not hittable)
      const c = Math.cos(-z.yaw), s = Math.sin(-z.yaw);
      const ox = -cx, oz = -cz, oy = ray.origin.y - z.pos.y;
      const lo = this._o.set(ox * c + oz * s, oy, -ox * s + oz * c);
      const ld = this._d.set(ray.direction.x * c + ray.direction.z * s, ray.direction.y, -ray.direction.x * s + ray.direction.z * c);
      for (const bb of this.boxes) {
        const b = bb.b; let t0 = -Infinity, t1 = Infinity, a = -1;
        for (let i = 0; i < 3; i++) {
          const oi = lo.getComponent(i), di = ld.getComponent(i);
          if (Math.abs(di) < 1e-12) { if (oi < b[i] || oi > b[i + 3]) { t0 = Infinity; break; } continue; }
          let u = (b[i] - oi) / di, w = (b[i + 3] - oi) / di;
          if (u > w) { const t = u; u = w; w = t; }
          if (u > t0) { t0 = u; a = i; }
          if (w < t1) t1 = w;
        }
        if (t0 <= t1 && t0 >= 0 && t0 < best) { best = t0; hit = z; zone = bb.zone; ax = a; }
      }
    }
    if (!hit) return -1;
    out.house = true; out.ground = false; out.object = null; out.panel = null; out.fixture = null; out.door = null;
    out.zombie = hit; out.zone = zone; ray.at(best, out.point);
    out.normal.copy(ray.direction).negate();
    return best;
  }
  hit(h, damage, destruction, dir) {
    const z = h.zombie, head = h.zone === 'head';
    destruction?.chips(h.point, h.normal, { color: BLOOD, count: head ? 8 : 5, speed: 1.8, size: 0.025 }, Math.max(0, h.point.y - 2));
    if (!z.alive) return { kind: 'zombie', head, killed: false };
    z.hp -= damage * (head ? this.cfg.head_mult : 1);
    let killed = false;
    if (z.hp <= 0) { killed = true; this.kills++; if (head) this.headshots++; z.kill(dir); }
    this.onHit?.(z, head, killed);
    return { kind: 'zombie', head, killed, prop: 'zombie' };
  }
  pushOut(pos, radius, height) {
    const r = radius + this.cfg.radius_m;
    for (const z of this.zombies) {
      if (!z.alive) continue;
      if (z.pos.y + 1.7 <= pos.y + 0.35 || z.pos.y >= pos.y + height) continue;
      const dx = pos.x - z.pos.x, dz = pos.z - z.pos.z, d2 = dx * dx + dz * dz;
      if (d2 >= r * r || d2 < 1e-10) continue;
      const d = Math.sqrt(d2), k = (r - d) / d; pos.x += dx * k; pos.z += dz * k;
    }
  }
}
