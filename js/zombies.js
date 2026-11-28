// web-2.8 roaming zombies: a pool of N (data/zombies.json `count`) built from the one voxel zombie model
// (data/props/world_props.json `zombie`). They walk the city nav graph (data/maps/city.json `nav`: an 8 m grid of nodes
// clear of buildings, the station and the range, edges only where the straight walk is clear), never attack ([3.1]: they pursue the player they hear, see `pursue`),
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
    // [3.1] pursuit v2 (data/zombies.json pursuit): with arg.sx/sz this is INVESTIGATE - committed to the exact source,
    // arrives within investigate.arrival_tolerance_m (the last leg walks straight there when clear), gives up after
    // give_up_s, repaths when stuck; on arrival: sees the player -> chase, fresh player trail -> follow it, else search.
    enter(z, c, arg) {
      z.path = arg.tree ? c.nav.follow(arg.tree, z.node) : c.nav.path(z.node, c.nav.nearest(arg.x, arg.z));
      z.goal = arg; z.then = arg.then || 'idle'; z.gotoMult = arg.speed_mult || c.cfg.goto_speed_mult; z.nextOnPath(c);
      z.giveT = 0; z.sightT = 0; c.stuckReset(z);
    },
    update(z, c, dt) {
      const g = z.goal, inv = g && g.sx !== undefined, V = c.pv;
      if (inv) {
        if ((z.giveT += dt) > V.inv.giveUp) { c.ignoreSource(z, g); return 'wander'; } // gave up
        if ((z.sightT -= dt) <= 0) { z.sightT = V.arr.check; if (c.canSee(z) && c.startChase(z)) return null; }
        if (Math.hypot(g.x - z.pos.x, g.z - z.pos.z) <= V.inv.tol) return c.arrive(z); // arrived (tolerance)
        const st = c.stuck(z, dt);
        if (st === 'give') return c.arrive(z, true);
        if (st === 'repath') { z.node = c.nav.nearest(z.pos.x, z.pos.z); z.path = c.nav.follow(c.treeTo(c.nav.nearest(g.x, g.z)), z.node); g.final = false; if (!z.nextOnPath(c)) z.target = { x: g.x, z: g.z }; }
      }
      if (z.walk(c, dt, z.gotoMult)) {
        if (z.nextOnPath(c)) return null;
        // [3.1] no loitering at the node / hearing edge: the last leg goes all the way to the source when the walk is clear
        if (inv && !g.final && Math.hypot(g.x - z.pos.x, g.z - z.pos.z) > 0.3 && c.clearLine(z.pos, g.x, g.z)) { g.final = true; z.target = { x: g.x, z: g.z }; return null; }
        return inv ? c.arrive(z) : z.then;
      }
      return null;
    },
  },
  pursue: { // [3.1] CHASE: heard (inside chase_frac) or saw the player - follow where they are now until lose_s passes unseen
    enter(z, c) {
      const V = c.pv.chase, me = c.playerPos; z.repath = 0; z.direct = false; z.gotoMult = V.speed;
      z.mem = c.pursuitMemory(z); z.chaseT = 0; z.sightT = 0; z.aim = null; z.last = me ? { x: me.x, z: me.z } : null; c.stuckReset(z);
    },
    update(z, c, dt) {
      const V = c.pv.chase, me = c.playerPos;
      if (!me) return 'wander';
      const d = Math.hypot(me.x - z.pos.x, me.z - z.pos.z);
      z.mem -= dt; z.chaseT += dt;
      if ((z.sightT -= dt) <= 0) { z.sightT = c.pv.arr.check; if (c.canSee(z)) { z.mem = Math.max(z.mem, V.lose); z.last = { x: me.x, z: me.z }; } }
      if (z.mem <= 0 || d > V.drop || z.chaseT > V.max) { // lost them: walk to the LAST KNOWN spot, search there
        const L = z.last || { x: me.x, z: me.z }; z.node = c.nav.nearest(z.pos.x, z.pos.z);
        z.setState('goto', { x: L.x, z: L.z, sx: L.x, sz: L.z, then: 'search', speed_mult: c.pv.inv.speed, kind: 'lost', radius: 0 });
        return null;
      }
      if (d <= V.stop + 0.3) { // at the player: stand ~stop_distance away, face them, sway (no attacks / damage until 3.3+)
        z.speed = 0; z.animIdle(dt); z.target = null; c.stuckReset(z);
        z.lookT = (z.lookT || 0) + dt; z.tilt.rotation.z = Math.sin(z.lookT * 1.7) * 0.06;
        const want = Math.atan2(me.x - z.pos.x, me.z - z.pos.z), dy = ((want - z.yaw + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
        const turn = c.cfg.turn_rate_rad_s * dt; z.yaw += Math.max(-turn, Math.min(turn, dy)); z.group.rotation.y = z.yaw;
        z.repath = 0; return null;
      }
      if (c.stuck(z, dt) === 'give') { z.mem = 0; return null; }
      z.repath -= dt;
      const moved = !z.aim || Math.hypot(me.x - z.aim.x, me.z - z.aim.z) >= V.retargetMove;
      if (z.repath <= 0 && (moved || !z.target)) { // retarget every retarget_s, only once the player moved retarget_min_move_m
        z.repath = V.retarget; z.aim = { x: me.x, z: me.z };
        z.direct = d <= V.direct && c.clearLine(z.pos, me.x, me.z);
        if (!z.direct) {
          z.node = c.nav.nearest(z.pos.x, z.pos.z);
          z.path = c.nav.follow(c.treeTo(c.nav.nearest(me.x, me.z)), z.node); z.goal = { x: me.x, z: me.z };
          if (!z.nextOnPath(c)) z.direct = true;
        }
      }
      if (z.direct) { // straight at the player, but aim at the stop ring (never into them: the step can't overshoot)
        const k = V.stop / Math.max(d, 1e-6); z.path = null; z.target = { x: me.x + (z.pos.x - me.x) * k, z: me.z + (z.pos.z - me.z) * k };
      }
      if (z.walk(c, dt, z.gotoMult) && !z.direct) { if (!z.nextOnPath(c)) z.repath = 0; }
      return null;
    },
  },
  search: { // [3.1] arrived, nothing seen: look around, walk sweep_points spots within sweep_radius_m (dwell at each), then wander
    enter(z, c) {
      const S = c.pv.search; z.t = S.time[0] + c.rand() * (S.time[1] - S.time[0]); z.searchT = 0; z.speed = 0; z.look0 = z.yaw; z.lookT = 0; z.dwell = S.dwell; z.sightT = 0;
      z.sweeps = [];
      for (let k = 0, tries = 0; k < S.sweeps && tries < 8; tries++) {
        const a = c.rand() * Math.PI * 2, r = S.radius * (0.5 + 0.5 * c.rand()), x = z.pos.x + Math.sin(a) * r, q = z.pos.z + Math.cos(a) * r;
        if (c.clearLine(z.pos, x, q)) { z.sweeps.push({ x, z: q }); k++; }
      }
      z.target = null; z.path = null;
    },
    update(z, c, dt) {
      const S = c.pv.search; z.searchT += dt;
      if ((z.sightT -= dt) <= 0) { z.sightT = c.pv.arr.check; if (c.canSee(z) && c.startChase(z)) return null; }
      if (z.searchT >= S.max) return 'wander';
      if (z.target) { if (z.walk(c, dt)) { z.target = null; z.dwell = S.dwell; z.look0 = z.yaw; z.lookT = 0; } return null; }
      z.dwell -= dt; z.lookT += dt; z.animIdle(dt);
      z.yaw = z.look0 + Math.sin(z.lookT * 1.3) * 1.1; z.group.rotation.y = z.yaw;
      if (z.dwell > 0) return null;
      if (z.sweeps.length) { z.target = z.sweeps.shift(); return null; }
      return z.searchT >= z.t ? 'wander' : null;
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
    // [3.1] pursuit (debug list 2.9: no loitering at the hearing edge). Data: data/noise.json `pursuit` (Tactician);
    // these defaults apply until it lands. player_link_m = an event this close to the player is the player's noise.
    this.pursuitCfg = { player_link_m: 4, memory_s: 8, sense_m: 6, repath_s: 0.6, direct_m: 12, stop_m: 1.4, speed_mult: null, ...(opts.noise?.pursuit || {}) };
    // [3.1] pursuit v2: the full rule set from data/zombies.json `pursuit` (Tactician, addendum section 3); noise.json
    // pursuit keys are the fallback. Zombies never attack or damage (3.3+).
    const ZP = cfg.pursuit || {}, NP = this.pursuitCfg, C = ZP.chase || {}, I = ZP.investigate || {}, A = ZP.arrival || {}, S = ZP.search || {}, St = ZP.stuck || {};
    this.pv = {
      chaseFrac: ZP.chase_frac ?? 1, link: NP.player_link_m,
      chase: { speed: C.speed_mult ?? NP.speed_mult ?? 2.6, retarget: C.retarget_s ?? NP.repath_s, retargetMove: C.retarget_min_move_m ?? 2, direct: C.direct_m ?? NP.direct_m, stop: C.stop_distance_m ?? NP.stop_m,
        spacing: C.spacing_m ?? 0.7, lose: C.lose_s ?? NP.memory_s, drop: C.drop_distance_m ?? 80, max: C.max_chase_s ?? 90, maxChasers: C.max_chasers ?? 8 },
      inv: { tol: I.arrival_tolerance_m ?? 1.5, jitter: I.jitter_m ?? 0.5, speed: I.speed_mult ?? 1.6, refresh: I.refresh_m ?? 6, giveUp: I.give_up_s ?? 20, ignore: I.ignore_same_source_s ?? 6 },
      arr: { sight: A.sight_m || { day: 20, dusk: 14, night: 8, night_flashlight_on: 14 }, los: A.sight_los ?? true, check: A.sight_check_s ?? 0.25, trailFresh: A.trail_fresh_s ?? 6, trailMove: A.trail_min_move_m ?? 3, trailHops: A.trail_max_hops ?? 3 },
      search: { time: S.time_s || [4, 8], sweeps: S.sweep_points ?? 2, radius: S.sweep_radius_m ?? 5, dwell: S.sweep_dwell_s ?? 1.5, max: S.max_total_s ?? 12 },
      stuck: { window: St.window_s ?? 3, prog: St.min_progress_m ?? 0.5, repaths: St.repaths ?? 2 },
    };
    this.pursuitCfg.stop_m = this.pv.chase.stop; this.pursuitCfg.memory_s = this.pv.chase.lose;
    this.time = 0; this.light = { night: 0, flashlight: false }; this.playerTrail = null;
    this.pursuits = 0; this._ray = new THREE.Ray(); this._hit = { point: new THREE.Vector3(), normal: new THREE.Vector3() };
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
  /** [3.1] How long a pursuer keeps after the player without hearing them again: memory_s on top of the time it
   *  needs to walk there (so a zombie at the hearing edge always arrives instead of giving up half way). */
  pursuitMemory(z) {
    const P = this.pursuitCfg, me = this.playerPos; if (!me) return P.memory_s;
    const v = Math.max(0.2, z.baseSpeed * (z.gotoMult || 1));
    return P.memory_s + 1.5 * Math.hypot(me.x - z.pos.x, me.z - z.pos.z) / v;
  }
  /** [3.1] Dijkstra tree toward a nav node, cached (shared by every zombie heading there). */
  treeTo(goalNode) {
    let tree = this.trees.get(goalNode);
    if (!tree) { tree = this.nav.tree(goalNode); this.trees.set(goalNode, tree); if (this.trees.size > 24) this.trees.delete(this.trees.keys().next().value); }
    return tree;
  }
  /** [3.1] True when a zombie at `p` can walk straight to (x, z): no building / roadside box in the way at knee and
   *  chest height (zombies, crates and vehicles are ignored). No world = always clear (headless tests). */
  clearLine(p, x, z) {
    const W = this.world; if (!W || !W.buildings) return true;
    const dx = x - p.x, dz = z - p.z, L = Math.hypot(dx, dz); if (L < 1e-3) return true;
    const R = this._ray, h = this._hit;
    for (const y of [0.5, 1.3]) {
      R.origin.set(p.x, p.y + y, p.z); R.direction.set(dx / L, 0, dz / L);
      for (const b of W.buildings) if (b.raycast(R, L, h) >= 0) return false;
      if (W.roadside && W.roadside.raycast(R, L, h) >= 0) return false;
    }
    return true;
  }
  /** [3.1] Sight distance now (zombies.json pursuit.arrival.sight_m by light: day / dusk / night / night + flashlight). */
  sightM() { const S = this.pv.arr.sight, n = this.light.night || 0; return n > 0.7 ? (this.light.flashlight ? S.night_flashlight_on : S.night) : n > 0.3 ? S.dusk : S.day; }
  /** [3.1] Can zombie z see the player (within sight_m, line of sight clear)? */
  canSee(z) {
    const me = this.playerPos; if (!me) return false;
    if (Math.hypot(me.x - z.pos.x, me.z - z.pos.z) > this.sightM()) return false;
    return !this.pv.arr.los || this.clearLine(z.pos, me.x, me.z);
  }
  chasers() { let n = 0; for (const z of this.zombies) if (z.alive && z.state === 'pursue') n++; return n; }
  /** [3.1] Start chasing if under max_chasers. */
  startChase(z) { if (this.chasers() >= this.pv.chase.maxChasers) return false; z.setState('pursue'); this.pursuits++; return true; }
  /** [3.1] Investigation reached its goal (or got stuck): see the player -> chase; a fresh player trail -> follow it; else search. */
  arrive(z, stuck = false) {
    const g = z.goal, A = this.pv.arr, T = this.playerTrail;
    if (this.canSee(z) && this.startChase(z)) return null;
    this.ignoreSource(z, g);
    if (!stuck && T && this.time - T.t <= A.trailFresh && (g?.hops || 0) < A.trailHops && Math.hypot(T.x - z.pos.x, T.z - z.pos.z) >= A.trailMove) {
      z.node = this.nav.nearest(z.pos.x, z.pos.z);
      z.setState('goto', { x: T.x, z: T.z, sx: T.x, sz: T.z, then: 'search', speed_mult: this.pv.inv.speed, kind: 'trail', hops: (g?.hops || 0) + 1, radius: g?.radius || 0, tree: this.treeTo(this.nav.nearest(T.x, T.z)) });
      return null;
    }
    return 'search';
  }
  ignoreSource(z, g) { if (g && g.sx !== undefined) z.ignore = { x: g.sx, z: g.sz, until: this.time + this.pv.inv.ignore }; }
  stuckReset(z) { z.stuckT = 0; z.stuckP = { x: z.pos.x, z: z.pos.z }; z.repaths = 0; }
  /** [3.1] stuck rule: less than min_progress_m in window_s -> 'repath' (up to `repaths` times), then 'give'. */
  stuck(z, dt) {
    const K = this.pv.stuck; if (!z.stuckP) this.stuckReset(z);
    if ((z.stuckT += dt) < K.window) return null;
    const moved = Math.hypot(z.pos.x - z.stuckP.x, z.pos.z - z.stuckP.z); z.stuckT = 0; z.stuckP = { x: z.pos.x, z: z.pos.z };
    if (moved >= K.prog) { z.repaths = 0; return null; }
    return ++z.repaths > K.repaths ? 'give' : 'repath';
  }
  /** web-2.9 noise listener. [3.1] pursuit v2 (zombies.json pursuit): the player's noise heard within chase_frac x its
   *  radius -> CHASE the player (max_chasers); otherwise (outer ring, or not the player's) -> INVESTIGATE the exact
   *  source. A new event replaces an investigation only if it scores higher (radius - distance) and is more than
   *  refresh_m from the current goal; within refresh_m it only resets the give-up timer. A just-finished source is
   *  ignored for ignore_same_source_s. Chasers only refresh on the player's noise; other noise doesn't pull them off. */
  hear(e) {
    const NI = this.noiseCfg?.investigate || {}, r2 = e.radius * e.radius, V = this.pv;
    let list = this.zombies.filter(z => z.alive && z.state !== 'dying' && z.state !== 'dead' && (z.pos.x - e.x) ** 2 + (z.pos.z - e.z) ** 2 <= r2);
    const me = this.playerPos, linked = !!me && Math.hypot(me.x - e.x, me.z - e.z) <= V.link;
    if (linked) this.playerTrail = { x: me.x, z: me.z, t: this.time };
    if (!list.length) return 0;
    const dist = z => Math.hypot(z.pos.x - e.x, z.pos.z - e.z);
    list.sort((a, b) => dist(a) - dist(b));
    if (NI.max_per_event > 0) list = list.slice(0, NI.max_per_event);
    let n = 0, tree = null, chasing = this.chasers();
    for (const z of list) {
      const d = dist(z);
      if (z.state === 'pursue') { if (linked) { z.mem = Math.max(z.mem, this.pursuitMemory(z)); z.last = { x: me.x, z: me.z }; n++; } continue; }
      if (linked && d <= V.chaseFrac * e.radius && chasing < V.chase.maxChasers) { z.setState('pursue'); this.pursuits++; chasing++; n++; continue; }
      if (z.ignore && this.time < z.ignore.until && Math.hypot(z.ignore.x - e.x, z.ignore.z - e.z) <= V.inv.refresh) continue;
      const g = z.goal;
      if ((z.state === 'goto' || z.state === 'search') && g && g.sx !== undefined && z.state === 'goto') {
        if (Math.hypot(g.sx - e.x, g.sz - e.z) <= V.inv.refresh) { z.giveT = 0; continue; } // same spot: just keep going
        if (e.radius - d <= (g.radius || 0) - Math.hypot(g.sx - z.pos.x, g.sz - z.pos.z)) continue; // not more interesting
      }
      tree ||= this.treeTo(this.nav.nearest(e.x, e.z));
      const j = V.inv.jitter;
      z.node = this.nav.nearest(z.pos.x, z.pos.z);
      z.setState('goto', { x: e.x + (this.rand() - 0.5) * 2 * j, z: e.z + (this.rand() - 0.5) * 2 * j, sx: e.x, sz: e.z, tree, then: 'search', speed_mult: V.inv.speed, kind: e.kind, radius: e.radius });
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
  stats() { return { count: this.zombies.length, alive: this.alive, kills: this.kills, headshots: this.headshots, respawns: this.respawns, tris: Math.round((this.geos.body.index.count + this.geos.legL.index.count + this.geos.legR.index.count) / 3), trisFar: Math.round(this.geosFar.body.index.count / 3), near: this.zombies.filter(z => z.group.visible && z.lodG === this.geos).length, far: this.farMesh.count, heard: this.heard, pursuits: this.pursuits, states: this.zombies.reduce((o, z) => (o[z.state] = (o[z.state] || 0) + 1, o), {}) }; }

  /** ctx: { camera, playerPos, vehicles } */
  update(dt, ctx = {}) {
    this.playerPos = ctx.playerPos || this.playerPos;
    this.time += dt; if (ctx.night !== undefined) this.light.night = ctx.night; if (ctx.flashlight !== undefined) this.light.flashlight = ctx.flashlight;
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
    this.spaceChasers();
    this.updateFar();
  }
  /** [3.1] chase.spacing_m: chasers don't stack into each other (pairwise nudge apart), and never end up inside the
   *  player's stop ring (a nudge can't push one into the player; zombies never push the player either). */
  spaceChasers() {
    const ch = this.zombies.filter(z => z.alive && z.state === 'pursue'), S = this.pv.chase.spacing, me = this.playerPos;
    for (let a = 0; a < ch.length; a++) for (let b = a + 1; b < ch.length; b++) {
      const A = ch[a].pos, B = ch[b].pos, dx = B.x - A.x, dz = B.z - A.z, d = Math.hypot(dx, dz);
      if (d >= S || d < 1e-6) continue;
      const k = (S - d) / 2 / d; A.x -= dx * k; A.z -= dz * k; B.x += dx * k; B.z += dz * k;
    }
    if (me) for (const z of ch) {
      const dx = z.pos.x - me.x, dz = z.pos.z - me.z, d = Math.hypot(dx, dz), m = this.pv.chase.stop;
      if (d < m && d > 1e-6) { z.pos.x = me.x + dx / d * m; z.pos.z = me.z + dz / d * m; }
    }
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
