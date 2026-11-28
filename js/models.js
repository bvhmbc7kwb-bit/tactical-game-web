// Builds voxel models from the shared spec data (data/specs.json, a copy of docs/models/specs.json, spec v3).
// Every part is a unit cube scaled to `size` and centered at `pos` (meters). For speed, each rigid
// `node` of a model (Operator: body/head/arm_R/arm_L/hand_R/hand_L, Rifle: body/magazine, attachments:
// body) is merged into ONE BufferGeometry with per-vertex colors, so a model costs one draw call per
// node instead of one per voxel. Faces fully covered by another box of the same node are culled.
import * as THREE from 'three';

export const CUBE = new THREE.BoxGeometry(1, 1, 1);
const matCache = new Map();

export function colorMaterial(rgb, { unique = false } = {}) {
  const key = rgb.join(',');
  if (!unique && matCache.has(key)) return matCache.get(key);
  const m = new THREE.MeshLambertMaterial();
  m.color.setRGB(rgb[0], rgb[1], rgb[2]); // spec colors are linear RGB = three's working space
  if (!unique) matCache.set(key, m);
  return m;
}

// One shared vertex-colored material for all voxel models (unique copies only for hit-flash targets).
const VOXEL_MAT = new THREE.MeshLambertMaterial({ vertexColors: true });
export function voxelMaterial(unique = false) { return unique ? new THREE.MeshLambertMaterial({ vertexColors: true }) : VOXEL_MAT; }

export async function loadSpecs(url = 'data/specs.json') {
  const r = await fetch(url, { cache: 'no-cache' });
  if (!r.ok) throw new Error(`specs ${r.status}`);
  return r.json();
}

/** All boxes of a model (parts + expanded repeat blocks) as { name, pos, size, color, node }. */
export function modelBoxes(m) {
  const out = m.parts.map(p => ({ ...p, node: p.node || 'body' }));
  for (const rep of m.repeat || []) {
    for (let k = 0; k < rep.count; k++) {
      out.push({ name: `${rep.name}_${String(k + 1).padStart(2, '0')}`, pos: rep.first_pos.map((v, i) => v + rep.step[i] * k),
        size: rep.size, color: rep.color, node: rep.node || 'body' });
    }
  }
  return out;
}

// face table: axis, sign, and the 4 corners (unit cube, CCW seen from outside)
const FACES = [
  [0, 1, [[1, -1, 1], [1, -1, -1], [1, 1, -1], [1, 1, 1]]],
  [0, -1, [[-1, -1, -1], [-1, -1, 1], [-1, 1, 1], [-1, 1, -1]]],
  [1, 1, [[-1, 1, 1], [1, 1, 1], [1, 1, -1], [-1, 1, -1]]],
  [1, -1, [[-1, -1, -1], [1, -1, -1], [1, -1, 1], [-1, -1, 1]]],
  [2, 1, [[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]]],
  [2, -1, [[1, -1, -1], [-1, -1, -1], [-1, 1, -1], [1, 1, -1]]],
];
const EPS = 1e-6, OUT = 1e-4;

/** Merge boxes into one geometry (positions relative to `origin`), culling faces covered by another box. */
export function mergeBoxes(boxes, origin = [0, 0, 0]) {
  const lo = boxes.map(b => b.pos.map((c, i) => c - b.size[i] / 2));
  const hi = boxes.map(b => b.pos.map((c, i) => c + b.size[i] / 2));
  const pos = [], nor = [], col = [], idx = [];
  let culled = 0, faces = 0;
  for (let a = 0; a < boxes.length; a++) {
    const b = boxes[a];
    for (const [ax, s, corners] of FACES) {
      faces++;
      const v = s > 0 ? hi[a][ax] : lo[a][ax];
      const u = (ax + 1) % 3, w = (ax + 2) % 3;
      let hidden = false;
      for (let c = 0; c < boxes.length && !hidden; c++) {
        if (c === a) continue;
        const reaches = s > 0 ? (lo[c][ax] <= v + EPS && hi[c][ax] >= v + OUT) : (hi[c][ax] >= v - EPS && lo[c][ax] <= v - OUT);
        hidden = reaches && lo[c][u] <= lo[a][u] + EPS && hi[c][u] >= hi[a][u] - EPS && lo[c][w] <= lo[a][w] + EPS && hi[c][w] >= hi[a][w] - EPS;
      }
      if (hidden) { culled++; continue; }
      const base = pos.length / 3;
      for (const k of corners) {
        pos.push(b.pos[0] - origin[0] + k[0] * b.size[0] / 2, b.pos[1] - origin[1] + k[1] * b.size[1] / 2, b.pos[2] - origin[2] + k[2] * b.size[2] / 2);
        nor.push(ax === 0 ? s : 0, ax === 1 ? s : 0, ax === 2 ? s : 0);
        col.push(b.color[0], b.color[1], b.color[2]);
      }
      idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeBoundingSphere(); g.computeBoundingBox();
  g.userData = { voxels: boxes.length, faces, culled };
  return g;
}

/** Concatenate geometries that all have position/normal/color + index (e.g. merged boxes after applyMatrix4). */
export function concatGeometries(geos) {
  const pos = [], nor = [], col = [], idx = [];
  for (const g of geos) {
    const base = pos.length / 3;
    pos.push(...g.attributes.position.array); nor.push(...g.attributes.normal.array); col.push(...g.attributes.color.array);
    for (const i of g.index.array) idx.push(base + i);
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  out.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  out.setIndex(idx); out.computeBoundingSphere(); out.computeBoundingBox();
  return out;
}

const geoCache = new Map(); // geometry per model node is shared by every instance of that model

function nodeOrigin(boxes, node) {
  const base = boxes.find(b => b.name === node); // arm_X / hand_X nodes pivot on their base part
  return base ? base.pos : [0, 0, 0];
}

export function nodeGeometry(specs, modelName, node) {
  const key = `${specs.spec_version}:${modelName}:${node}`;
  if (geoCache.has(key)) return geoCache.get(key);
  const all = modelBoxes(specs.models[modelName]);
  const boxes = all.filter(b => b.node === node);
  const origin = nodeOrigin(all, node);
  const geo = mergeBoxes(boxes, origin);
  geo.userData.origin = origin;
  geoCache.set(key, geo);
  return geo;
}

/**
 * Build one model. Returns a Group with:
 *   userData.nodes   node name -> Mesh (merged geometry, one draw call)
 *   userData.sockets name -> Object3D (positioned at the socket)
 */
export function buildModel(specs, modelName, opts = {}) {
  const m = specs.models[modelName];
  if (!m) throw new Error(`no model ${modelName}`);
  const g = new THREE.Group();
  g.name = modelName;
  const mat = voxelMaterial(!!opts.unique);
  const nodes = {};
  for (const node of [...new Set(modelBoxes(m).map(b => b.node))]) {
    const geo = nodeGeometry(specs, modelName, node);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = node;
    mesh.position.fromArray(geo.userData.origin);
    mesh.userData.voxels = geo.userData.voxels;
    g.add(mesh);
    nodes[node] = mesh;
  }
  const sockets = {};
  for (const s of m.sockets || []) {
    const o = new THREE.Object3D();
    o.name = `socket:${s.name}`;
    o.position.fromArray(s.pos);
    g.add(o);
    sockets[s.name] = o;
  }
  g.userData.nodes = nodes;
  g.userData.sockets = sockets;
  g.userData.spec = m;
  g.userData.material = mat;
  return g;
}

/** Attach child model to parent socket using the child's `attach` block (child socket at parent socket). */
export function attach(specs, parentModel, childModel) {
  const spec = childModel.userData.spec.attach;
  const ps = parentModel.userData.sockets[spec.parent_socket];
  const cs = childModel.userData.sockets[spec.child_socket];
  if (!ps || !cs) throw new Error(`attach sockets missing for ${childModel.name}`);
  ps.add(childModel);
  childModel.position.copy(cs.position).negate(); // child socket lands on parent socket (identity rotation)
  return childModel;
}

/** Rifle with both attachments mounted on their sockets; returns { rifle, silencer, scope }. */
export function buildRifleKit(specs, opts = {}) {
  const rifle = buildModel(specs, 'AR_Voxel_Rifle', opts);
  const silencer = attach(specs, rifle, buildModel(specs, 'Voxel_Silencer', opts));
  const scope = attach(specs, rifle, buildModel(specs, 'Voxel_2xScope', opts));
  return { rifle, silencer, scope };
}

/** Length of the silencer along +X from its mount (for moving the muzzle flash). */
export function silencerLength(specs) {
  let max = 0;
  for (const p of specs.models.Voxel_Silencer.parts) max = Math.max(max, p.pos[0] + p.size[0] / 2);
  return max;
}

/** The gloved hand node of Operator_Base (hand + its details), centered on a rifle socket (hold_rifle pose). */
export function handOnSocket(specs, rifle, handName, socketName, opts = {}) {
  const mesh = new THREE.Mesh(nodeGeometry(specs, 'Operator_Base', handName), voxelMaterial(!!opts.unique));
  mesh.name = handName; mesh.userData.voxels = mesh.geometry.userData.voxels;
  rifle.userData.sockets[socketName].add(mesh);
  return mesh;
}

/** Operator_Base, either standing (spec pose) or in the hold_rifle pose with a rifle kit. */
export function buildOperator(specs, pose = 'stand', opts = {}) {
  const op = buildModel(specs, 'Operator_Base', opts);
  if (pose === 'hold_rifle') {
    const hold = specs.poses.hold_rifle;
    const nodes = op.userData.nodes;
    for (const n of ['arm_R', 'arm_L', 'hand_R', 'hand_L']) if (nodes[n]) nodes[n].visible = false;
    const kit = buildRifleKit(specs, opts);
    kit.rifle.position.fromArray(hold.rifle_root.pos);
    kit.rifle.rotation.y = THREE.MathUtils.degToRad(hold.rifle_root.yaw_deg);
    op.add(kit.rifle);
    handOnSocket(specs, kit.rifle, 'hand_R', hold.hands.hand_R.rifle_socket, opts);
    handOnSocket(specs, kit.rifle, 'hand_L', hold.hands.hand_L.rifle_socket, opts);
    op.userData.kit = kit;
  }
  return op;
}
