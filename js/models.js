// Builds voxel models from the shared spec data (data/specs.json, a copy of docs/models/specs.json).
// Every part is the ONE shared unit cube, scaled to `size` and centered at `pos`.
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

export async function loadSpecs(url = 'data/specs.json') {
  const r = await fetch(url, { cache: 'no-cache' });
  if (!r.ok) throw new Error(`specs ${r.status}`);
  return r.json();
}

function partMesh(p, opts) {
  const mesh = new THREE.Mesh(CUBE, colorMaterial(p.color, opts));
  mesh.position.fromArray(p.pos);
  mesh.scale.fromArray(p.size);
  mesh.name = p.name;
  return mesh;
}

/**
 * Build one model. Returns a Group with:
 *   userData.parts   name -> Mesh
 *   userData.sockets name -> Object3D (positioned at the socket)
 */
export function buildModel(specs, modelName, opts = {}) {
  const m = specs.models[modelName];
  if (!m) throw new Error(`no model ${modelName}`);
  const g = new THREE.Group();
  g.name = modelName;
  const parts = {};
  for (const p of m.parts) {
    const mesh = partMesh(p, opts);
    g.add(mesh);
    parts[p.name] = mesh;
  }
  for (const rep of m.repeat || []) {
    for (let k = 0; k < rep.count; k++) {
      const pos = rep.first_pos.map((v, i) => v + rep.step[i] * k);
      const mesh = partMesh({ name: `${rep.name}_${k + 1}`, pos, size: rep.size, color: rep.color }, opts);
      g.add(mesh);
      parts[mesh.name] = mesh;
    }
  }
  const sockets = {};
  for (const s of m.sockets || []) {
    const o = new THREE.Object3D();
    o.name = `socket:${s.name}`;
    o.position.fromArray(s.pos);
    g.add(o);
    sockets[s.name] = o;
  }
  g.userData.parts = parts;
  g.userData.sockets = sockets;
  g.userData.spec = m;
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

/** Skin-colored hand cube sized like Operator_Base hands, placed on a rifle socket (arms hidden per v2 note). */
export function handOnSocket(specs, rifle, handName, socketName, opts = {}) {
  const hp = specs.models.Operator_Base.parts.find(p => p.name === handName);
  const mesh = partMesh({ ...hp, pos: [0, 0, 0] }, opts);
  rifle.userData.sockets[socketName].add(mesh);
  return mesh;
}

/** Operator_Base, either standing (spec pose) or in the hold_rifle pose with a rifle kit. */
export function buildOperator(specs, pose = 'stand', opts = {}) {
  const op = buildModel(specs, 'Operator_Base', opts);
  if (pose === 'hold_rifle') {
    const hold = specs.poses.hold_rifle;
    const parts = op.userData.parts;
    for (const n of ['arm_R', 'arm_L', 'hand_R', 'hand_L']) parts[n].visible = false;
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
