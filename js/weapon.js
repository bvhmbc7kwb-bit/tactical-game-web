// Viewmodels + gunplay (web-2.8: data-driven). Every gun comes from data/weapons.json (model, action, sound, sight,
// slot sockets, hands) + the tuning.json block it names (fire rate, magazine, reload, spread, recoil, ballistics,
// viewmodel poses); every attachment from data/attachments.json (model, slot, the guns it `fits`, effects). No per-gun
// code: actions are auto / semi / bolt / pump, reloads are magazine or shell-by-shell. All guns and every compatible
// attachment are built at load (hidden) and prewarmed, so picking a gun or an attachment never compiles a shader.
// Projectile ballistics (web-2.3) from one shared pool: every round carries the velocity, drag, damage and lifetime
// of the gun that fired it; a shotgun shell spawns `pellets` rounds (capped) from the same pool.
// Two weapon slots (weapons.json `slots`): Y / wheel toggles, 1 / 2 select, an ammo crate replaces the held gun.
import * as THREE from 'three';
import { buildModel, handOnSocket } from './models.js';
import { Dust } from './effects.js';
import { Projectiles, zeroAngle } from './ballistics.js';
import { reportError } from './report.js';

const D2R = Math.PI / 180;
const lerp = THREE.MathUtils.lerp;
const smooth = t => t * t * (3 - 2 * t);
const MAX_PELLETS = 12;
const SLOTS = ['optic', 'muzzle', 'mag', 'light'];
export const SLOT_LABEL = { optic: 'Optic', muzzle: 'Muzzle', mag: 'Magazine', light: 'Light' };

/** Muzzle flash: two crossed additive quads + a face quad, parented to a muzzle socket (layer 1 = viewmodel pass). */
function makeFlash(mat, len = 0.16, h = 0.09, face = 0.08) {
  const flash = new THREE.Group(), q = new THREE.PlaneGeometry(1, 1);
  for (const r of [0, Math.PI / 2]) { const m = new THREE.Mesh(q, mat); m.rotation.x = r; m.scale.set(len, h, 1); m.position.x = len * 0.44; flash.add(m); }
  const f = new THREE.Mesh(q, mat); f.rotation.y = Math.PI / 2; f.scale.setScalar(face); flash.add(f);
  flash.visible = false;
  flash.traverse(o => o.layers.set(1));
  return flash;
}
const sockOf = (spec, n) => spec.sockets.find(s => s.name === n)?.pos;
const partTop = (spec, n) => { const p = spec.parts.find(q => q.name === n); return p ? p.pos[1] + p.size[1] / 2 : null; };
const maxX = spec => Math.max(...spec.parts.map(p => p.pos[0] + p.size[0] / 2));

export class Weapon {
  constructor({ specs, tuning, camera, scene, sfx, targets, hud, input, settings, weapons, attachments, glowMaterial }) {
    Object.assign(this, { specs, camera, scene, sfx, targets, hud, input, settings, tuning });
    this.switchTime = (tuning.weapon_switch && tuning.weapon_switch.time_s) || 0.45;
    this.reloadT = 0; this.reloadDur = 0; this.reloadPhase = -1; this.shell = null;
    this.bloom = 0; this.kick = 0; this.flashT = 0; this.slideT = 0; this.slideLock = false; this.cycleT = 0; this.cycleDur = 0;
    this.aim = 0; // 0 hip .. 1 ADS
    this._dir = new THREE.Vector3(); this._origin = new THREE.Vector3(); this._up = new THREE.Vector3(); this._fwd = new THREE.Vector3();
    this.view = new THREE.Group();     // animated (sway, kick, reload, switch)
    camera.add(this.view);
    this.flashMat = new THREE.MeshBasicMaterial({ color: 0xffc46b, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    this.glowMat = glowMaterial || new THREE.MeshBasicMaterial({ vertexColors: true });
    this.defs = weapons.weapons; this.slotCfg = weapons.slots;
    this.attDefs = Object.fromEntries(attachments.attachments.map(a => [a.id, a]));
    this.bal = tuning.ballistics;
    this.guns = {};
    for (const def of this.defs) this.guns[def.id] = this.buildGun(def);
    this.slots = [...(this.slotCfg.start || ['rifle', 'pistol'])];
    this.slotIdx = 0; this.active = this.slots[0];
    this.guns[this.active].model.visible = true;
    this.pending = null; this.switchT = 0; this.swapped = false; this.after = null;

    // Flashlight beam: ONE spotlight for every gun, made at load (lights are never added later: that would recompile
    // every lit material). Off = intensity 0. On layers 0 + 1 so the viewmodel pass sees the same light set.
    const sp = Object.values(this.attDefs).find(a => a.slot === 'light')?.effects.spot || { color: [1, 1, 1], intensity: 30, distance_m: 30, angle_deg: 20, penumbra: 0.4, decay: 1.6 };
    this.spotCfg = sp;
    this.spot = new THREE.SpotLight(new THREE.Color(...sp.color), 0, sp.distance_m, sp.angle_deg * D2R, sp.penumbra, sp.decay);
    this.spot.position.set(0.12, -0.12, -0.1); this.spot.target.position.set(0.02, -0.4, -12);
    camera.add(this.spot); camera.add(this.spot.target);
    this.spot.layers.enableAll();

    this.dust = new Dust(scene);
    this.projectiles = new Projectiles(this.scene, this.targets, this.bal, (h, dir, speed, gun, dist) => this.onImpact(h, dir, speed, gun, dist));
    this.nextShot = 0; this.nextDry = 0; this.wasFiring = false; this.queuedShot = 0;
    this.applyAttachments();
  }

  /** One gun from its weapons.json entry: model, hands, flash, compatible attachments, sights. */
  buildGun(def) {
    const specs = this.specs, spec = specs.models[def.model], W = this.tuning[def.stats], bal = this.bal;
    const model = buildModel(specs, def.model);
    const S = model.userData.sockets, N = model.userData.nodes;
    for (const [hn, h] of Object.entries(def.hands || {})) {
      const hand = handOnSocket(specs, model, hn, h.socket), c = h.tuning && W.hands?.[h.tuning];
      if (c) { hand.position.fromArray(c.pos); hand.rotation.set(...c.rot_deg.map(d => d * D2R)); }
    }
    model.rotation.y = Math.PI / 2; // model +X (barrel) -> camera forward (-Z)
    model.visible = false;
    this.view.add(model);
    const flash = makeFlash(this.flashMat, ...(def.flash || []));
    S.muzzle_tip.add(flash);
    // attachments that fit this gun, each mounted on the gun's slot socket (hidden until chosen)
    const atts = {};
    for (const a of Object.values(this.attDefs)) {
      const sock = def.slots?.[a.slot];
      if (!a.fits.includes(def.id) || !sock || !S[sock]) continue;
      const mid = a.model_by_gun?.[def.id] || a.model; // [3.1] per-gun model (pistol: Voxel_Silencer_Pistol keeps the sights clear in ADS)
      const m = buildModel(specs, mid);
      S[sock].add(m);
      m.position.copy(m.userData.sockets.mount.position).negate(); // mount lands on the slot socket (identity rotation)
      if (m.userData.nodes.glow) m.userData.nodes.glow.material = this.glowMat;
      m.visible = false;
      atts[a.id] = { def: a, model: m, modelId: mid, len: maxX(specs.models[mid]) };
    }
    model.traverse(o => { if (o.isMesh) o.layers.set(1); });
    // sights: height over the bore + launch angle that zeroes it at the gun's zero distance
    const v0 = W.muzzle_velocity_mps ?? bal.muzzle_velocity_mps, k = W.drag_k_per_m ?? bal.drag_k_per_m, gr = bal.gravity_mps2;
    const A = def.ammo || {}; // web-2.9: caliber, mag, reserve, effective range + falloff, zero (weapons.json, one source)
    const zero = A.zero_m ?? W.zero_m ?? bal.zero_m;
    const bore = sockOf(spec, 'muzzle_tip')[1];
    const zeroed = (h, z = zero) => ({ h, th: zeroAngle(h, z, v0, gr, k) });
    const sights = {};
    const sd = def.sight || {};
    if (sd.type === 'scope') {
      const rear = sockOf(spec, sd.rear_socket);
      sights.base = { ...zeroed(rear[1] - bore), zero_m: zero, overlay: true, zoom: W.ads_zoom || 4, pose: W.viewmodel_ads_scope, near: W.viewmodel_near_m?.ads_scope, spread: W.spread_ads_deg, label: 'scope' };
    } else {
      const top = sd.front_part ? partTop(spec, sd.front_part) : sockOf(spec, sd.front_socket)[1];
      sights.base = { ...zeroed(top - bore), zero_m: zero, overlay: false, zoom: this.tuning.camera.ads_zoom_iron, pose: W.viewmodel_ads_iron, near: W.viewmodel_near_m?.ads_iron, spread: W.spread_ads_deg, label: 'iron' };
    }
    for (const [id, a] of Object.entries(atts)) {
      if (a.def.slot !== 'optic') continue;
      const e = a.def.effects, mount = sockOf(spec, def.slots.optic);
      const axis = mount[1] + e.axis_above_mount_m;
      const eye = sockOf(specs.models[a.modelId], 'eye');
      const rearX = mount[0] + (eye ? eye[0] : 0);
      const pose = (e.ads_pose && W[e.ads_pose]) || { pos: [0, -axis, +(rearX - (e.eye_relief_m ?? 0.2)).toFixed(4)], yaw_deg: 0 };
      sights[id] = { ...zeroed(axis - bore, a.def.zero_m ?? zero), zero_m: a.def.zero_m ?? zero, overlay: !!e.overlay, zoom: e.zoom, pose, near: (e.near_key && W.viewmodel_near_m?.[e.near_key]) ?? Math.min(W.viewmodel_near_m?.ads_iron ?? 0.1, (e.eye_relief_m ?? 0.2) - 0.05),
        spread: e.spread_key ? W[e.spread_key] : W.spread_ads_deg * (e.spread_mult ?? 1), label: a.def.label };
    }
    const node = n => n ? N[n] : null;
    const magBase = A.mag ?? W.mag_size ?? 30;
    const g = { id: def.id, def, label: def.label, w: W, model, flash, ammo: magBase, magBase, reserve: A.reserve ?? Infinity, ammoDef: A, action: def.action, semi: def.action !== 'auto',
      v0, k, damage: W.damage ?? bal.damage ?? 34, mass: W.bullet_mass_kg ?? bal.bullet_mass_kg, maxTime: W.max_time_s || 0, maxRange: W.max_range_m || 0,
      mag: node(def.mag_node), slide: node(def.slide_node), bolt: node(def.bolt_node), pump: node(def.pump_node), atts, sights };
    for (const n of ['slide', 'bolt', 'pump']) if (g[n]) g[n + 'X'] = g[n].position.x;
    if (g.pump) { const hl = def.hands?.hand_L; g.pumpSock = hl?.node === 'pump' ? S[hl.socket] : null; g.pumpSockX = g.pumpSock?.position.x; }
    return g;
  }

  get g() { return this.guns[this.active]; }
  get w() { return this.g.w; }
  get ammo() { return this.g.ammo; }
  set ammo(v) { this.g.ammo = v; }
  get flash() { return this.g.flash; }
  get isRifle() { return this.active === 'rifle'; }
  get switching() { return !!this.pending; }
  /** web-2.7 names kept for tools/tests: the rifle kit and the pistol model. */
  get kit() { const r = this.guns.rifle; return { rifle: r.model, scope: r.atts.scope2x?.model, silencer: r.atts.silencer?.model }; }
  get pistol() { return this.guns.pistol.model; }
  /** Attachment ids on gun `id` per slot ({ optic, muzzle, mag, light }; null = none). */
  loadout(id = this.active) {
    const g = this.guns[id], out = {};
    for (const s of SLOTS) { const a = this.settings.getAtt(id, s); out[s] = a && g.atts[a] ? a : null; }
    return out;
  }
  /** Attachment ids that fit gun `id` in `slot` (for the menu). */
  options(id, slot) { return Object.keys(this.guns[id].atts).filter(a => this.attDefs[a].slot === slot); }
  get lo() { return this._lo || (this._lo = this.loadout()); }
  get sightCur() { const o = this.lo.optic; return (o && this.g.sights[o]) || this.g.sights.base; }
  /** Overlay scope in use (2x scope on the rifle, the sniper's own scope): zoom + overlay, viewmodel hidden. */
  get scopeOn() { return this.sightCur.overlay; }
  get silencerOn() { return this.lo.muzzle === 'silencer'; }
  get adsZoom() { return this.sightCur.zoom; }
  get adsTime() { return this.w.ads_time_s; }
  magSizeOf(id) { const g = this.guns[id], m = this.loadout(id).mag; return (m && this.attDefs[m].effects.mag?.[id]) || g.magBase; }
  /** web-2.9: the HUD ammo readout (rounds in the mag / mag size, reserve + caliber). */
  showAmmo() { const g = this.g; this.hud.setAmmo(g.ammo, this.magSize, this.reserveCount(), g.ammoDef.caliber); }
  // [3.0] ONE reserve: with flags.scavenging the backpack (this.reserve = js/scavenge.js adapter, rounds per ammo type);
  // otherwise the 2.9 per-gun reserve from weapons.json `ammo.reserve` (crates refill it). Magazine size is always
  // weapons.json `ammo.mag` (+ attachments, magSizeOf) - no other file carries a magazine size.
  reserveCount(id = this.active) { if (this.reserve) return this.reserve.count(id); const g = this.guns[id]; return g ? (g.reserve ?? 0) : 0; }
  takeReserve(id, n) { if (!(n > 0)) return 0; if (this.reserve) return this.reserve.take(id, n); const g = this.guns[id], t = Math.min(n, g?.reserve ?? 0); if (t > 0) g.reserve -= t; return t; }
  giveReserve(id, n) { if (!(n > 0)) return 0; if (this.reserve) return this.reserve.give ? this.reserve.give(id, n) : 0; const g = this.guns[id]; if (g) g.reserve = (g.reserve ?? 0) + n; return n; }
  /** web-2.9: damage multiplier at `dist` m: 1 up to effective_m, linear down to falloff_min at falloff_end_m (data). */
  falloff(gun, dist) {
    const A = gun.ammoDef || {}, e = A.effective_m, end = A.falloff_end_m, min = A.falloff_min ?? 1;
    if (!(e > 0) || !(dist > e)) return 1;
    return end > e ? Math.max(min, 1 - (1 - min) * (dist - e) / (end - e)) : min;
  }
  get magSize() { return this.magSizeOf(this.active); }
  fx(key, def = 1) { let v = def; for (const a of Object.values(this.lo)) { const e = a && this.attDefs[a].effects; if (e && e[key] != null) v = typeof def === 'number' && key.endsWith('_mult') ? v * e[key] : e[key]; } return v; }
  get magObj() { const m = this.lo.mag; return m ? this.g.atts[m].model : this.g.mag; }
  get lightOn() { return !!this.lo.light && !!this.settings.lightOn; }

  onImpact(h, dir, speed, gun, dist = 0) {
    gun = gun || this.guns.rifle;
    const dmg = gun.damage * this.falloff(gun, dist); // web-2.9: effective range falloff (data)
    this.lastImpact = { dist, dmg, gun: gun.id };
    if (h.ground) { this.dust.mark(h.point); return; }
    if (h.house) { // buildings + roadside props + zombies (main.js WorldSet)
      try {
        const res = this.world.hit(h, dmg, dir);
        if (res.kind === 'glass' || (res.kind === 'fixture' && res.broken)) this.sfx.glass();
        else if (res.kind === 'door') this.sfx.click(500, 0.5, 'world');
        else if (res.kind === 'metal') this.sfx.steel(0.75);
        else if (res.kind === 'zombie') { this.sfx.hit(res.head); this.hud.hitMarker(res.head, !!res.killed); }
        else this.sfx.hit(false);
        if (res.broken) this.hud.hitMarker(false, false);
      } catch (e) { reportError('house', e); }
      return;
    }
    try { // a bad target can never kill the loop
      const res = this.targets.hit(h.object, dmg, h.point, dir, speed * gun.mass);
      if (res) {
        this.hud.hitMarker(res.head, res.killed);
        if (res.kind === 'plate' || res.kind === 'star') this.sfx.steel(res.kind === 'star' ? 1.15 : 1); else this.sfx.hit(res.head);
        this.lastPaper = res.kind === 'paper' ? res : this.lastPaper;
      }
    } catch (e) { reportError('hit', e); }
  }

  _cancelReload() {
    if (!this.reloading) return;
    this.reloadT = 0; this.reloadPhase = -1; this.shell = null; this.hud.setReloading(false);
    const m = this.magObj; if (m) m.visible = true;
  }
  /** Raise gun `id` (lower the current one first). Queued when a switch is already running. */
  _beginSwitch(id) {
    const dest = this.pending || this.active;
    if (id === dest) return false;
    if (this.pending) { this.after = id; return true; }
    this._cancelReload();
    this.pending = id; this.switchT = 0; this.swapped = false; this.queuedShot = 0;
    this.sfx.reload(0);
    return true;
  }
  /** Select weapon slot i (0 / 1). */
  selectSlot(i) {
    if (!this.slots[i]) return false;
    this.slotIdx = i;
    return this._beginSwitch(this.slots[i]);
  }
  /** Switch to `id` if it is in a slot, or to the other slot. Returns false when there is nothing to do. */
  switchWeapon(id) {
    if (id) { const i = this.slots.indexOf(id); return i >= 0 ? this.selectSlot(i) : false; }
    return this.selectSlot(1 - this.slotIdx);
  }
  /**
   * Ammo crate pick (weapons.json slots.rule): the held gun refills; a gun in the other slot -> switch to it (refilled);
   * any other gun replaces the gun in your hands, with a full magazine. Returns 'refill' | 'switch' | 'replace'.
   */
  pick(id) {
    if (!this.guns[id]) return null;
    const held = this.pending || this.active, i = this.slots.indexOf(id);
    this.guns[id].ammo = this.magSizeOf(id); this.guns[id].reserve = this.guns[id].ammoDef.reserve ?? Infinity; // web-2.9: crate = full mag + reserve
    if (id === held) { this._cancelReload(); this.slideLock = false; this.showAmmo(); this.sfx.reload(1); return 'refill'; }
    if (i >= 0) { this.selectSlot(i); return 'switch'; }
    this.slots[this.slotIdx] = id;
    this._beginSwitch(id);
    return 'replace';
  }

  _swap() {
    this.g.model.visible = false; this.g.flash.visible = false;
    this.active = this.pending; this.swapped = true; this._lo = null;
    this.g.model.visible = true;
    this.bloom = 0; this.kick = 0; this.slideT = 0; this.cycleT = 0;
    this.slideLock = !!this.g.slide && this.g.ammo === 0;
    this.applyAttachments();
    this.sfx.reload(1);
  }
  /** [3.1] ADS sight corridor (addendum quality item 5): in ADS nothing but the sight itself may enter the screen region
   *  x within +-6 % (of the width) and y from tuning.json ads_corridor (y0 -1 % .. y1 +6 % of the height) around the centre. Once per gun + loadout, at
   *  full ADS and at rest (no kick / reload / switch), every fitted attachment except the active optic is projected
   *  (its model box, 8 corners) through the camera; one that enters the corridor fades to its `ads_fade` (default 0.25)
   *  with the ADS blend. Own material copy per faded attachment (same program, no recompile). */
  corridorHits(g = this.g, detail = null) {
    const lo = this.loadout(g.id), C = this.tuning.ads_corridor || { x: 0.06, y0: -0.01, y1: 0.06 }, hits = [], cam = this.camera;
    cam.updateMatrixWorld(true);
    const box = this._cbox ||= new THREE.Box3(), v = this._cv ||= new THREE.Vector3();
    for (const [id, a] of Object.entries(g.atts)) {
      if (lo[a.def.slot] !== id || a.def.slot === 'optic') continue; // not fitted / the sight itself
      box.setFromObject(a.model, true); if (box.isEmpty()) continue;
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, front = false;
      for (let k = 0; k < 8; k++) {
        v.set(k & 1 ? box.max.x : box.min.x, k & 2 ? box.max.y : box.min.y, k & 4 ? box.max.z : box.min.z);
        const zc = v.clone().applyMatrix4(cam.matrixWorldInverse).z; if (zc < -1e-4) front = true;
        v.project(cam); x0 = Math.min(x0, v.x / 2); x1 = Math.max(x1, v.x / 2); y0 = Math.min(y0, v.y / 2); y1 = Math.max(y1, v.y / 2);
      }
      if (front && x1 > -C.x && x0 < C.x && y1 > C.y0 && y0 < C.y1) hits.push(id);
      if (detail) detail[id] = { x0, x1, y0, y1 };
    }
    return hits;
  }
  updateCorridor(a) {
    const g = this.g, key = `${g.id}|${JSON.stringify(this.loadout(g.id))}`, cache = this._corr ||= new Map();
    if (!cache.has(key) && this.aim >= 0.999 && this.kick < 0.002 && !(this.reloadT > 0) && !this.pending && this.view.visible) cache.set(key, this.corridorHits(g));
    const hits = cache.get(key) || [];
    for (const [id, at] of Object.entries(g.atts)) {
      const on = hits.includes(id), f = at.def.ads_fade ?? this.tuning.ads_corridor?.fade ?? 0.25, op = on ? 1 + (f - 1) * a : 1;
      if (!at.fadeMats && op >= 1) continue;
      if (!at.fadeMats) { at.fadeMats = []; at.model.traverse(o => { if (o.isMesh) { o.material = o.material.clone(); o.material.transparent = true; at.fadeMats.push(o.material); } }); }
      for (const m of at.fadeMats) { m.opacity = op; m.depthWrite = op >= 0.999; }
    }
    this.corridor = hits;
  }
  /** Attachments are chosen in the menu; this mirrors the settings onto the models, the light and the HUD. */
  applyAttachments() {
    for (const g of Object.values(this.guns)) {
      const lo = this.loadout(g.id);
      for (const [id, a] of Object.entries(g.atts)) a.model.visible = lo[a.def.slot] === id;
      if (g.mag) g.mag.visible = !lo.mag;
      g.flash.position.x = lo.muzzle ? g.atts[lo.muzzle].len : 0;
      const ms = this.magSizeOf(g.id);
      if (g.ammo > ms) { this.giveReserve(g.id, g.ammo - ms); g.ammo = ms; } // drum taken off: the extra rounds go back to the reserve (web-2.9; [3.0] the backpack when scavenging)
    }
    this._lo = this.loadout();
    if (!this.spotLocked) this.spot.intensity = this.lightOn ? this.spotCfg.intensity : 0; // web-2.9: the truck borrows the spot as its headlights
    const lo = this._lo, L = s => lo[s] ? this.attDefs[lo[s]].label : null;
    const chips = Object.keys(this.g.def.slots || {}).map(s => ({ slot: s, label: L(s) }));
    if (this.g.def.sight?.type === 'scope') chips.unshift({ slot: 'optic', label: 'Scope 4x', fixed: true });
    this.hud.setLoadout?.(chips, this.lightOn);
    this.hud.setAttachments(this.scopeOn, this.silencerOn);
    this.hud.setWeapon?.(this.g.label, true);
    this.showAmmo();
  }
  /** Flashlight on/off (Menu > Attachments or its binding). Only does something when the held gun carries one. */
  toggleLight() {
    if (!this.lo.light) { this.hud.toast(`No flashlight on the ${this.g.label.toLowerCase()} (Menu > Attachments)`); return false; }
    this.settings.set('lightOn', !this.settings.lightOn);
    this.sfx.click(this.settings.lightOn ? 2200 : 1600, 0.25);
    return true;
  }

  /** Make every gun, attachment and pooled effect visible so renderer.compile() builds all programs at load. */
  prewarm(renderer, camera) {
    for (const g of Object.values(this.guns)) { g.flash.visible = true; g.model.visible = true; for (const a of Object.values(g.atts)) a.model.visible = true; if (g.mag) g.mag.visible = true; }
    this.projectiles.setAllVisible(true); this.dust.setAllVisible(true);
    const culled = []; this.view.traverse(o => { if (o.isMesh && o.frustumCulled) { o.frustumCulled = false; culled.push(o); } }); // upload every viewmodel buffer now
    renderer.compile(this.scene, camera);
    renderer.render(this.scene, camera);
    camera.layers.set(1); renderer.compile(this.scene, camera); renderer.render(this.scene, camera); camera.layers.set(0); // viewmodel pass
    for (const o of culled) o.frustumCulled = true;
    for (const g of Object.values(this.guns)) { g.flash.visible = false; g.model.visible = g.id === this.active; }
    this.projectiles.setAllVisible(false); this.dust.setAllVisible(false);
    this.applyAttachments();
  }

  get reloading() { return this.reloadT > 0 || !!this.shell; }

  startReload() {
    if (this.reloading || this.pending || this.ammo >= this.magSize) return;
    if (this.reserveCount() <= 0) { this.hud.toast(this.reserve?.emptyLabel?.(this.active) || `No ${this.g.ammoDef.caliber || ''} reserve: find an ammo crate`); return; } // [3.0] one reserve API (backpack when scavenging, else the 2.9 per-gun reserve)
    const w = this.w;
    if (w.reload_mode === 'shell') { this.shell = { t: w.reload_start_s }; this.hud.setReloading(true); this.sfx.reload(0); return; }
    const mult = this.fx('reload_mult');
    this.reloadDur = this.reloadT = (this.ammo === 0 ? w.reload_empty_s : w.reload_s) * mult;
    this.reloadPhase = 0;
    this.hud.setReloading(true);
  }

  /** Current spread cone half-angle in degrees (the aim cone; shotgun pellets add their own cone). */
  spreadDeg(player) {
    const w = this.w;
    let s = lerp(w.spread_hip_deg, this.sightCur.spread, this.aim);
    s += w.spread_move_add_deg * player.moveFactor * (1 - 0.7 * this.aim);
    s += this.bloom;
    s += player.stamina ? player.stamina.spreadAdd : 0; // [3.0] exhausted
    if (player.crouched) s *= w.crouch_spread_mult;
    return s;
  }

  update(dt, st, player) {
    // Weapon switch: lower the current gun for the first half, swap at the midpoint, raise the new one
    let dip = 0;
    if (this.pending) {
      this.switchT += dt;
      const p = Math.min(1, this.switchT / this.switchTime);
      if (p >= 0.5 && !this.swapped) this._swap();
      dip = smooth(p < 0.5 ? p * 2 : (1 - p) * 2);
      if (p >= 1) {
        this.pending = null; this.switchT = 0; dip = 0;
        if (this.after) { const t = this.after; this.after = null; this._beginSwitch(t); }
      }
    }
    const g = this.g, w = g.w;
    const wantAim = st.aim && !this.reloading && !this.pending;
    const adsT = this.adsTime || player.cam.ads_time_s;
    this.aim = THREE.MathUtils.clamp(this.aim + (wantAim ? 1 : -1) * dt / adsT, 0, 1);
    this.bloom = Math.max(0, this.bloom - w.spread_recover_deg_s * dt * (st.fire ? 0.25 : 1));
    const now = performance.now() / 1000;
    const edge = st.fireTap || (st.fire && !this.wasFiring);

    // Shell-by-shell reload (shotgun): one shell per reload_shell_s; a trigger press with a shell in stops it
    if (this.shell) {
      if (edge && g.ammo > 0) { this.shell = null; this.hud.setReloading(false); }
      else {
        this.shell.t -= dt;
        if (this.shell.t <= 0) {
          const got = this.takeReserve(this.active, 1); // [3.0] one shell from the reserve (backpack or 2.9 per-gun)
          g.ammo += got; if (got) this.sfx.reload(1); this.showAmmo();
          if (g.ammo >= this.magSize || !got || this.reserveCount() <= 0) { this.shell = null; this.hud.setReloading(false); if (g.pump) { this.cycleT = this.cycleDur = w.pump_s; this.cycleSnd = 0; } }
          else this.shell.t = w.reload_shell_s;
        }
      }
    }
    // Magazine reload timeline: 0 mag out @15%, 1 mag in @55%, 2 charge / slide release @80% (only when empty)
    if (this.reloadT > 0) {
      this.reloadT -= dt;
      const p = 1 - this.reloadT / this.reloadDur;
      if (this.reloadPhase === 0 && p > 0.15) { this.sfx.reload(0); this.reloadPhase = 1; }
      if (this.reloadPhase === 1 && p > 0.55) { this.sfx.reload(1); this.reloadPhase = 2; }
      if (this.reloadPhase === 2 && p > 0.8) { if (this.reloadEmpty) this.sfx.reload(2); this.slideLock = false; this.reloadPhase = 3; }
      const m = this.magObj; if (m) m.visible = !(p > 0.15 && p < 0.55);
      if (this.reloadT <= 0) { g.ammo += this.takeReserve(this.active, this.magSize - g.ammo); this.reloadT = 0; this.hud.setReloading(false); this.showAmmo(); if (m) m.visible = true; this.slideLock = false; } // [3.0] rounds from the one reserve
    } else this.reloadEmpty = g.ammo === 0;

    // Bolt / pump cycle after a shot: back for the first half, forward for the second; no firing until it closes
    if (this.cycleT > 0) {
      this.cycleT = Math.max(0, this.cycleT - dt);
      const p = 1 - this.cycleT / this.cycleDur;
      if (this.cycleSnd === 0 && p > 0.1) { this.sfx.action(g.action, 0); this.cycleSnd = 1; }
      if (this.cycleSnd === 1 && p > 0.6) { this.sfx.action(g.action, 1); this.cycleSnd = 2; }
    }
    const cyc = this.cycleDur ? Math.sin(Math.PI * (1 - this.cycleT / this.cycleDur)) * (this.cycleT > 0 ? 1 : 0) : 0;
    if (g.bolt) g.bolt.position.x = g.boltX - (w.bolt_travel_m || 0.06) * cyc;
    if (g.pump) { const d = (w.pump_travel_m || 0.07) * cyc; g.pump.position.x = g.pumpX - d; if (g.pumpSock) g.pumpSock.position.x = g.pumpSockX - d; }

    const blocked = this.reloading || this.pending || this.cycleT > 0;
    if (g.semi) {
      // Semi / bolt / pump: one round per trigger press (press edge, or a tap shorter than a frame), at most every
      // min_interval_s. A press slightly early is buffered for 0.12 s instead of being dropped.
      if (edge && !(this.reloading || this.pending)) {
        if (g.ammo <= 0) { if (now >= this.nextDry) { this.sfx.dryFire(); this.nextDry = now + 0.2; this.hud.toast('Reload'); } }
        else if (now >= this.nextShot && !blocked) { this.fire(player); this.nextShot = now + w.min_interval_s; }
        else this.queuedShot = now + 0.12;
      }
      if (this.queuedShot && now >= this.nextShot && !(this.cycleT > 0)) {
        if (now <= this.queuedShot && g.ammo > 0 && !blocked) { this.fire(player); this.nextShot = now + w.min_interval_s; }
        this.queuedShot = 0;
      }
      this.wasFiring = !!st.fire;
    } else {
      // Full auto at the cyclic rate only. A press fires on the same frame (no extra cooldown);
      // fireTap catches taps shorter than a frame. Several rounds can be caught up in one long frame.
      const want = (st.fire || st.fireTap) && !blocked;
      const iv = 60 / w.rpm;
      if (want) {
        if (g.ammo <= 0) {
          if (now >= this.nextDry && (st.fireTap || !this.wasFiring || now - this.nextDry > 0.3)) { this.sfx.dryFire(); this.nextDry = now + 0.3; this.hud.toast('Reload'); }
        } else {
          let shots = 0;
          while (now >= this.nextShot && g.ammo > 0 && shots < 3) {
            this.fire(player);
            shots++;
            this.nextShot = (now - this.nextShot > iv) ? now + iv : this.nextShot + iv;
          }
          if (shots === 3 && now >= this.nextShot) this.nextShot = now + iv;
        }
      }
      this.wasFiring = want;
    }
    this.projectiles.update(dt);

    // Flash timer
    if (this.flashT > 0) { this.flashT -= dt; if (this.flashT <= 0) g.flash.visible = false; }
    // Pistol slide: snaps back on each shot and returns; locks back on the last round until the reload
    if (g.slide) {
      this.slideT = Math.max(0, this.slideT - dt / 0.07);
      g.slide.position.x = g.slideX - (w.slide_travel_m || 0.026) * (this.slideLock ? 1 : this.slideT); // back on the shot, returns in 70 ms
    }

    // Viewmodel pose: blend hip -> ADS (the active sight's pose), plus kick, bob, reload dip, switch dip
    const sc = this.sightCur;
    const hip = w.viewmodel_hip, ads = sc.pose || w.viewmodel_ads_iron;
    const a = smooth(this.aim);
    const kd = g.def.kick || { rot: 0.04, back: 0.035, decay: 10 };
    this.kick = Math.max(0, this.kick - dt * kd.decay);
    const bob = player.bob;
    const rp = this.reloadT > 0 ? Math.sin(Math.PI * (1 - this.reloadT / this.reloadDur)) : this.shell ? 0.35 : 0;
    const sprintT = player.sprintT;
    this.view.position.set(
      lerp(hip.pos[0], ads.pos[0], a) + Math.sin(bob) * 0.006 * (1 - a) - sprintT * 0.05,
      lerp(hip.pos[1], ads.pos[1], a) + Math.abs(Math.cos(bob)) * 0.006 * (1 - a) - rp * 0.08 - sprintT * 0.04 - dip * 0.28,
      lerp(hip.pos[2], ads.pos[2], a) + this.kick * kd.back);
    this.view.rotation.set(rp * 0.5 + this.kick * kd.rot - sprintT * 0.3 - dip * 0.9, lerp(hip.yaw_deg, ads.yaw_deg, a) * D2R + sprintT * 0.6, rp * 0.35 + dip * 0.25);
    const nr = w.viewmodel_near_m || { hip: 0.01 };
    this.vmNear = lerp(nr.hip, sc.near ?? nr.hip, a); // near plane of the viewmodel pass (main.js)
    this.vmFar = nr.far || 0; // far plane of the viewmodel pass (0 = keep the camera's)
    this.updateCorridor(a);
    // Hide the viewmodel when looking through an overlay scope (the overlay takes over)
    const scoped = sc.overlay && this.aim > 0.92;
    this.view.visible = !scoped;
    this.hud.setScoped(scoped);
    this.hud.setCrosshair(this.spreadDeg(player), player.cameraFovDeg, this.aim);
  }

  fire(player) {
    const g = this.g, w = g.w;
    g.ammo--;
    this.showAmmo();
    const supp = this.fx('suppressed', false);
    this.onShot?.(g, supp); // web-2.9: noise (zombies hear it; radius per weapon in data/weapons.json)
    this.sfx.shot(supp ? true : g.def.sound === 'rifle' ? false : g.def.sound, supp ? this.fx('volume') : 1);
    const heavy = g.action === 'bolt' || g.action === 'pump';
    this.input.rumble(supp ? 0.15 : heavy ? 0.55 : g.semi ? 0.25 : 0.3, heavy ? 80 : 45);
    const flashScale = this.fx('flash_scale');
    if (flashScale > 0) {
      g.flash.visible = true; this.flashT = 0.04;
      g.flash.scale.setScalar(flashScale * (0.8 + Math.random() * 0.5));
      g.flash.rotation.x = Math.random() * Math.PI;
    }
    this.kick = 1;
    if (g.slide) { this.slideT = 1; if (g.ammo === 0) this.slideLock = true; }
    if ((g.bolt || g.pump) && g.ammo >= 0) { this.cycleT = this.cycleDur = g.bolt ? w.bolt_s : w.pump_s; this.cycleSnd = 0; }

    // Projectile(s): leave the bore line (sight height below the eye) inside the spread cone, tilted up by the zero
    // angle of the active sight so they cross the line of sight again at the zero distance.
    const sight = this.sightCur;
    const spread = this.spreadDeg(player) * D2R;
    const q = player.eye.quaternion;
    const up = this._up.set(0, 1, 0).applyQuaternion(q);
    const origin = this._origin.copy(player.eye.position).addScaledVector(up, -sight.h);
    const n = Math.min(MAX_PELLETS, w.pellets || 1);
    // aim point of this shot (one spread draw), then each pellet scatters around it inside the pellet cone
    const r0 = spread * Math.sqrt(Math.random()), t0 = Math.random() * Math.PI * 2;
    const ax = Math.tan(r0) * Math.cos(t0), ay = Math.tan(r0) * Math.sin(t0);
    const pc = (w.pellet_spread_deg || 0) * D2R;
    for (let i = 0; i < n; i++) {
      const r = n > 1 ? pc * Math.sqrt(Math.random()) : 0, th = Math.random() * Math.PI * 2;
      const dir = this._dir.set(ax + Math.tan(r) * Math.cos(th), ay + Math.tan(r) * Math.sin(th) + Math.tan(sight.th), -1).normalize().applyQuaternion(q);
      this.projectiles.spawn(origin, dir, i < 3, g.v0, g.k, g);
    }

    // Recoil: camera climbs (player pulls down to compensate), bloom grows; a compensator damps both
    const rm = lerp(1, w.ads_recoil_mult, this.aim) * (player.crouched ? 0.85 : 1) * this.fx('recoil_mult');
    player.addRecoil(w.recoil_pitch_deg * D2R * rm, (Math.random() * 2 - 1) * w.recoil_yaw_deg * D2R * rm);
    this.bloom = Math.min(w.spread_max_add_deg, this.bloom + w.spread_per_shot_deg * this.fx('bloom_mult'));
  }

  /**
   * web-2.9: the flashlight beam starts at the fitted flashlight's lens and points along the gun (first person: the
   * viewmodel gun incl. sway / kick / ADS; third person: the rifle the body holds). The spot stays a child of the
   * camera (same light list in both passes = same programs); its position / target are set in camera space each frame.
   * The viewmodel pass draws with the spot at 0 (main.js draw), so the beam never washes the gun out.
   */
  updateBeam(player) {
    if (this.spotLocked || !this.lightOn) return false;
    const cam = this.camera, sp = this.spot, lens = this._lens ||= new THREE.Vector3(), dir = this._dir ||= new THREE.Vector3();
    let src = null;
    if (player?.thirdPerson && player.body?.userData.kit) { const r = player.body.userData.kit.rifle; src = r.userData.sockets.muzzle_tip || r; }
    else { const a = this.g.atts[this.lo.light]; src = a?.model.userData.sockets.lens || a?.model; }
    if (!src) return false;
    (player?.thirdPerson ? player.body : cam).updateMatrixWorld(true);
    src.getWorldPosition(lens);
    dir.set(1, 0, 0).transformDirection(src.matrixWorld); // models face +x
    if (player?.thirdPerson) lens.addScaledVector(dir, 0.05);
    const tgt = this._tgt ||= new THREE.Vector3();
    tgt.copy(lens).addScaledVector(dir, 12);
    sp.position.copy(cam.worldToLocal(lens)); sp.target.position.copy(cam.worldToLocal(tgt));
    this.beamSrc = { x: lens.x, y: lens.y, z: lens.z, dx: dir.x, dy: dir.y, dz: dir.z };
    return true;
  }
}
