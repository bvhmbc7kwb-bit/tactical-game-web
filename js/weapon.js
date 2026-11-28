// Viewmodels + gunplay: AR_Voxel_Rifle (full auto, attachments) and, from web-2.6, Voxel_Pistol (semi-auto)
// with a short switch animation. Projectile ballistics (web-2.3) from one shared pool: every round carries the
// muzzle velocity, drag and damage of the gun that fired it. Fire rate, magazine/reload, spread, recoil, flash.
import * as THREE from 'three';
import { buildRifleKit, buildModel, handOnSocket, silencerLength } from './models.js';
import { Dust } from './effects.js';
import { Projectiles, zeroAngle } from './ballistics.js';
import { reportError } from './report.js';

const D2R = Math.PI / 180;
const lerp = THREE.MathUtils.lerp;
const smooth = t => t * t * (3 - 2 * t);

/** Muzzle flash: two crossed additive quads + a face quad, parented to a muzzle socket (layer 1 = viewmodel pass). */
function makeFlash(mat, len = 0.16, h = 0.09, face = 0.08) {
  const flash = new THREE.Group(), q = new THREE.PlaneGeometry(1, 1);
  for (const r of [0, Math.PI / 2]) { const m = new THREE.Mesh(q, mat); m.rotation.x = r; m.scale.set(len, h, 1); m.position.x = len * 0.44; flash.add(m); }
  const f = new THREE.Mesh(q, mat); f.rotation.y = Math.PI / 2; f.scale.setScalar(face); flash.add(f);
  flash.visible = false;
  flash.traverse(o => o.layers.set(1));
  return flash;
}

export class Weapon {
  constructor({ specs, tuning, camera, scene, sfx, targets, hud, input, settings }) {
    Object.assign(this, { specs, camera, scene, sfx, targets, hud, input, settings });
    this.att = tuning.attachments;
    this.switchTime = (tuning.weapon_switch && tuning.weapon_switch.time_s) || 0.45;
    this.reloadT = 0; this.reloadDur = 0; this.reloadPhase = -1;
    this.bloom = 0; this.kick = 0; this.flashT = 0; this.slideT = 0; this.slideLock = false;
    this._scope = settings.scopeOn; this._sil = settings.silencerOn;
    this.aim = 0; // 0 hip .. 1 ADS
    this._dir = new THREE.Vector3(); this._origin = new THREE.Vector3();
    this.view = new THREE.Group();     // animated (sway, kick, reload, switch)
    camera.add(this.view);
    const flashMat = new THREE.MeshBasicMaterial({ color: 0xffc46b, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });

    // Rifle: kit + hands on rifle sockets (arm blocks hidden, per v2 spec note)
    const kit = buildRifleKit(specs);
    this.kit = kit;
    handOnSocket(specs, kit.rifle, 'hand_R', specs.poses.hold_rifle.hands.hand_R.rifle_socket);
    this.handL = handOnSocket(specs, kit.rifle, 'hand_L', specs.poses.hold_rifle.hands.hand_L.rifle_socket);
    this.view.add(kit.rifle);
    kit.rifle.rotation.y = Math.PI / 2; // model +X (barrel) -> camera forward (-Z)
    const rifleFlash = makeFlash(flashMat);
    kit.rifle.userData.sockets.muzzle_tip.add(rifleFlash);
    this.silLen = silencerLength(specs);

    // Pistol (web-2.6): right glove on the grip socket, left glove on the support socket (cupping under/left of the grip)
    const pistol = buildModel(specs, 'Voxel_Pistol');
    const hands = tuning.pistol.hands || {};
    for (const [hn, sock] of [['hand_R', 'grip'], ['hand_L', 'support']]) {
      const h = handOnSocket(specs, pistol, hn, sock), c = hands[hn];
      if (c) { h.position.fromArray(c.pos); h.rotation.set(...c.rot_deg.map(d => d * D2R)); }
    }
    pistol.rotation.y = Math.PI / 2;
    pistol.visible = false;
    this.view.add(pistol);
    const pistolFlash = makeFlash(flashMat, 0.1, 0.06, 0.055);
    pistol.userData.sockets.muzzle_tip.add(pistolFlash);
    this.pistol = pistol;

    // Viewmodel lives on layer 1 and is drawn in a second pass after a depth clear (main.js), so it never clips
    // into walls or props, and nothing of it can sit behind the near plane in the world pass.
    for (const m of [kit.rifle, pistol]) m.traverse(o => { if (o.isMesh) o.layers.set(1); });

    const bal = tuning.ballistics, P = tuning.pistol;
    const slide = pistol.userData.nodes.slide;
    this.guns = {
      rifle: { id: 'rifle', label: 'AR_Voxel_Rifle', w: tuning.weapon, model: kit.rifle, flash: rifleFlash, ammo: tuning.weapon.mag_size, semi: false,
        v0: bal.muzzle_velocity_mps, k: bal.drag_k_per_m, damage: bal.damage ?? 34, mass: bal.bullet_mass_kg, mag: kit.rifle.userData.nodes.magazine, slide: null },
      pistol: { id: 'pistol', label: 'Voxel_Pistol', w: P, model: pistol, flash: pistolFlash, ammo: P.mag_size, semi: true,
        v0: P.muzzle_velocity_mps, k: P.drag_k_per_m, damage: P.damage, mass: P.bullet_mass_kg, mag: pistol.userData.nodes.magazine,
        slide, slideX: slide ? slide.position.x : 0 },
    };
    this.active = 'rifle'; this.pending = null; this.switchT = 0; this.swapped = false; this.after = null;

    // Pooled effects
    this.dust = new Dust(scene);
    this.initBallistics(specs, bal);
    this.nextShot = 0; this.nextDry = 0; this.wasFiring = false; this.queuedShot = 0;
    this.applyAttachments();
  }

  get g() { return this.guns[this.active]; }
  get w() { return this.g.w; }
  get ammo() { return this.g.ammo; }
  set ammo(v) { this.g.ammo = v; }
  get flash() { return this.g.flash; }
  get isRifle() { return this.active === 'rifle'; }
  /** Scope / suppressor are rifle-only: the menu settings stay as chosen, they just do nothing while the pistol is out. */
  get scopeOn() { return this._scope && this.isRifle; }
  get silencerOn() { return this._sil && this.isRifle; }
  get switching() { return !!this.pending; }

  /**
   * Ballistics setup. Sight height over the bore comes from the model specs (rifle iron: front-sight post tip,
   * scope: rail_top + optical axis height; pistol: sight tops over the bore), and each sight is zeroed by solving
   * the launch angle once (rifle at cfg.zero_m, pistol at its own zero_m with its own velocity and drag).
   */
  initBallistics(specs, cfg) {
    this.bal = cfg;
    const rifle = specs.models.AR_Voxel_Rifle, sk = n => rifle.sockets.find(s => s.name === n).pos;
    const bore = sk('muzzle_tip')[1];
    const post = rifle.parts.find(p => p.name === 'front_sight_post');
    const ironTop = post ? post.pos[1] + post.size[1] / 2 : bore + 0.07;
    const scopeAxis = sk('rail_top')[1] + (cfg.scope_axis_above_mount_m ?? 0.08);
    const v0 = cfg.muzzle_velocity_mps, g = cfg.gravity_mps2, k = cfg.drag_k_per_m;
    this.sight = {
      iron: { h: ironTop - bore, th: zeroAngle(ironTop - bore, cfg.zero_m, v0, g, k) },
      scope: { h: scopeAxis - bore, th: zeroAngle(scopeAxis - bore, cfg.zero_m, v0, g, k) },
    };
    const ps = specs.models.Voxel_Pistol.sockets, pk = n => ps.find(s => s.name === n).pos, P = this.guns.pistol;
    const ph = pk('front_sight')[1] - pk('muzzle_tip')[1];
    P.sight = { h: ph, th: zeroAngle(ph, P.w.zero_m, P.v0, g, P.k) };
    this.guns.rifle.sight = this.sight.iron;
    this.projectiles = new Projectiles(this.scene, this.targets, cfg, (h, dir, speed, gun) => this.onImpact(h, dir, speed, gun));
    this._up = new THREE.Vector3(); this._fwd = new THREE.Vector3();
  }

  onImpact(h, dir, speed, gun) {
    gun = gun || this.guns.rifle;
    if (h.ground) { this.dust.mark(h.point); return; }
    if (h.house) { // house + roadside props (main.js WorldSet)
      try {
        const res = this.world.hit(h, gun.damage);
        if (res.kind === 'glass' || (res.kind === 'fixture' && res.broken)) this.sfx.glass();
        else if (res.kind === 'door') this.sfx.click(500, 0.5, 'world');
        else if (res.kind === 'metal') this.sfx.steel(0.75);
        else if (res.kind === 'zombie') { this.sfx.hit(res.head); this.hud.hitMarker(res.head, false); }
        else this.sfx.hit(false);
        if (res.broken) this.hud.hitMarker(false, false);
      } catch (e) { reportError('house', e); }
      return;
    }
    try { // a bad target can never kill the loop
      const res = this.targets.hit(h.object, gun.damage, h.point, dir, speed * gun.mass);
      if (res) {
        this.hud.hitMarker(res.head, res.killed);
        if (res.kind === 'plate' || res.kind === 'star') this.sfx.steel(res.kind === 'star' ? 1.15 : 1); else this.sfx.hit(res.head);
        this.lastPaper = res.kind === 'paper' ? res : this.lastPaper;
      }
    } catch (e) { reportError('hit', e); }
  }

  /** Start switching to `id` ('rifle' | 'pistol'), or to the other gun. Returns false when there is nothing to do. */
  switchWeapon(id) {
    const dest = this.pending || this.active;
    const target = id || (dest === 'rifle' ? 'pistol' : 'rifle');
    if (target === dest) return false;
    if (this.pending) { this.after = target; return true; } // queued: runs right after the current switch
    if (this.reloading) { this.reloadT = 0; this.reloadPhase = -1; this.hud.setReloading(false); if (this.g.mag) this.g.mag.visible = true; }
    this.pending = target; this.switchT = 0; this.swapped = false; this.queuedShot = 0;
    this.sfx.reload(0);
    return true;
  }

  _swap() {
    this.g.model.visible = false; this.g.flash.visible = false;
    this.active = this.pending; this.swapped = true;
    this.g.model.visible = true;
    this.bloom = 0; this.kick = 0; this.slideT = 0;
    this.slideLock = this.active === 'pistol' && this.g.ammo === 0;
    this.hud.setAmmo(this.g.ammo, this.w.mag_size);
    this.applyAttachments();
    this.sfx.reload(1);
  }
  /** Attachments are switched in the menu only; this mirrors settings onto the models and HUD. */
  applyAttachments() {
    this._scope = this.settings.scopeOn; this._sil = this.settings.silencerOn;
    this.kit.scope.visible = this._scope;
    this.kit.silencer.visible = this._sil;
    this.guns.rifle.flash.position.x = this._sil ? this.silLen : 0;
    this.hud.setAttachments(this._scope, this._sil);
    this.hud.setWeapon?.(this.g.label, this.isRifle); // chips hidden while the pistol is out (rifle-only attachments)
  }

  /** Make every pooled effect visible so renderer.compile() builds all shader programs at load, not on the first shot. */
  prewarm(renderer, camera) {
    for (const g of Object.values(this.guns)) { g.flash.visible = true; g.model.visible = true; }
    this.projectiles.setAllVisible(true); this.dust.setAllVisible(true);
    this.kit.scope.visible = true; this.kit.silencer.visible = true;
    const culled = []; this.view.traverse(o => { if (o.isMesh && o.frustumCulled) { o.frustumCulled = false; culled.push(o); } }); // upload every viewmodel buffer now
    renderer.compile(this.scene, camera);
    renderer.render(this.scene, camera);
    camera.layers.set(1); renderer.compile(this.scene, camera); renderer.render(this.scene, camera); camera.layers.set(0); // viewmodel pass
    for (const o of culled) o.frustumCulled = true;
    for (const g of Object.values(this.guns)) { g.flash.visible = false; g.model.visible = g.id === this.active; }
    this.projectiles.setAllVisible(false); this.dust.setAllVisible(false);
    this.applyAttachments();
  }

  get reloading() { return this.reloadT > 0; }

  startReload() {
    if (this.reloading || this.pending || this.ammo === this.w.mag_size) return;
    this.reloadDur = this.reloadT = this.ammo === 0 ? this.w.reload_empty_s : this.w.reload_s;
    this.reloadPhase = 0;
    this.hud.setReloading(true);
  }

  /** Current spread cone half-angle in degrees. */
  spreadDeg(player) {
    const w = this.w;
    const ads = this.scopeOn ? w.spread_scope_deg : w.spread_ads_deg;
    let s = lerp(w.spread_hip_deg, ads, this.aim);
    s += w.spread_move_add_deg * player.moveFactor * (1 - 0.7 * this.aim);
    s += this.bloom;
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
        if (this.after) { const t = this.after; this.after = null; this.switchWeapon(t); }
      }
    }
    const g = this.g, w = g.w;
    const wantAim = st.aim && !this.reloading && !this.pending;
    this.aim = THREE.MathUtils.clamp(this.aim + (wantAim ? 1 : -1) * dt / player.cam.ads_time_s, 0, 1);
    this.bloom = Math.max(0, this.bloom - w.spread_recover_deg_s * dt * (st.fire ? 0.25 : 1));

    // Reload timeline: 0 mag out @15%, 1 mag in @55%, 2 charge / slide release @80% (only when empty)
    if (this.reloading) {
      this.reloadT -= dt;
      const p = 1 - this.reloadT / this.reloadDur;
      if (this.reloadPhase === 0 && p > 0.15) { this.sfx.reload(0); this.reloadPhase = 1; }
      if (this.reloadPhase === 1 && p > 0.55) { this.sfx.reload(1); this.reloadPhase = 2; }
      if (this.reloadPhase === 2 && p > 0.8) { if (this.reloadDur === w.reload_empty_s) this.sfx.reload(2); this.slideLock = false; this.reloadPhase = 3; }
      if (g.mag) g.mag.visible = !(p > 0.15 && p < 0.55);
      if (this.reloadT <= 0) { g.ammo = w.mag_size; this.reloadT = 0; this.hud.setReloading(false); this.hud.setAmmo(g.ammo, w.mag_size); if (g.mag) g.mag.visible = true; this.slideLock = false; }
    }

    const now = performance.now() / 1000;
    const blocked = this.reloading || this.pending;
    if (g.semi) {
      // Semi-auto: one round per trigger press (press edge, or a tap shorter than a frame), at most every
      // min_interval_s. A press slightly early is buffered for 0.12 s instead of being dropped.
      const edge = st.fireTap || (st.fire && !this.wasFiring);
      if (edge && !blocked) {
        if (g.ammo <= 0) { if (now >= this.nextDry) { this.sfx.dryFire(); this.nextDry = now + 0.2; this.hud.toast('Reload'); } }
        else if (now >= this.nextShot) { this.fire(player); this.nextShot = now + w.min_interval_s; }
        else this.queuedShot = now + 0.12;
      }
      if (this.queuedShot && now >= this.nextShot) {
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

    // Viewmodel pose: blend hip -> ADS (iron or scope), plus kick, bob, reload dip, switch dip
    const hip = w.viewmodel_hip, ads = this.scopeOn ? w.viewmodel_ads_scope : w.viewmodel_ads_iron;
    const a = smooth(this.aim);
    this.kick = Math.max(0, this.kick - dt * (g.semi ? 8 : 10));
    const bob = player.bob;
    const rp = this.reloading ? Math.sin(Math.PI * (1 - this.reloadT / this.reloadDur)) : 0;
    const sprintT = player.sprintT;
    const kickRot = g.semi ? 0.16 : 0.04, kickBack = g.semi ? 0.03 : 0.035;
    this.view.position.set(
      lerp(hip.pos[0], ads.pos[0], a) + Math.sin(bob) * 0.006 * (1 - a) - sprintT * 0.05,
      lerp(hip.pos[1], ads.pos[1], a) + Math.abs(Math.cos(bob)) * 0.006 * (1 - a) - rp * 0.08 - sprintT * 0.04 - dip * 0.28,
      lerp(hip.pos[2], ads.pos[2], a) + this.kick * kickBack);
    this.view.rotation.set(rp * 0.5 + this.kick * kickRot - sprintT * 0.3 - dip * 0.9, lerp(hip.yaw_deg, ads.yaw_deg, a) * D2R + sprintT * 0.6, rp * 0.35 + dip * 0.25);
    // Hide the viewmodel when looking through the scope (overlay takes over)
    const nr = w.viewmodel_near_m || { hip: 0.01, ads_iron: 0.01, ads_scope: 0.01 };
    this.vmNear = lerp(nr.hip, this.scopeOn ? nr.ads_scope : nr.ads_iron, a); // near plane of the viewmodel pass (main.js)
    this.vmFar = nr.far || 0; // far plane of the viewmodel pass (0 = keep the camera's)
    const scoped = this.scopeOn && this.aim > 0.92;
    this.view.visible = !scoped;
    this.hud.setScoped(scoped);
    this.hud.setCrosshair(this.spreadDeg(player), player.cameraFovDeg, this.aim);
  }

  fire(player) {
    const g = this.g, w = g.w;
    g.ammo--;
    this.hud.setAmmo(g.ammo, w.mag_size);
    let flashScale = 1;
    if (g.semi) {
      this.sfx.shot('pistol', 1);
      this.input.rumble(0.25, 40);
      this.slideT = 1; if (g.ammo === 0) this.slideLock = true;
    } else {
      const vol = this.silencerOn ? this.att.Voxel_Silencer.volume : 1;
      this.sfx.shot(this.silencerOn, vol);
      this.input.rumble(this.silencerOn ? 0.15 : 0.3, 45);
      flashScale = this.silencerOn ? this.att.Voxel_Silencer.flash_scale : 1;
    }
    if (flashScale > 0) {
      g.flash.visible = true; this.flashT = 0.04;
      g.flash.scale.setScalar(flashScale * (0.8 + Math.random() * 0.5));
      g.flash.rotation.x = Math.random() * Math.PI;
    }
    this.kick = 1;

    // Projectile: leaves the bore line (sight height below the eye) inside the spread cone, tilted up by the
    // zero angle of the active sight so it crosses the line of sight again at the zero distance.
    const sight = g.semi ? g.sight : this.scopeOn ? this.sight.scope : this.sight.iron;
    const spread = this.spreadDeg(player) * D2R;
    const r = spread * Math.sqrt(Math.random()), th = Math.random() * Math.PI * 2;
    const q = player.eye.quaternion;
    const dir = this._dir.set(Math.tan(r) * Math.cos(th), Math.tan(r) * Math.sin(th) + Math.tan(sight.th), -1).normalize().applyQuaternion(q);
    const up = this._up.set(0, 1, 0).applyQuaternion(q);
    const origin = this._origin.copy(player.eye.position).addScaledVector(up, -sight.h);
    this.projectiles.spawn(origin, dir, true, g.v0, g.k, g);

    // Recoil: camera climbs (player pulls down to compensate), bloom grows
    const rm = lerp(1, w.ads_recoil_mult, this.aim) * (player.crouched ? 0.85 : 1);
    player.addRecoil(w.recoil_pitch_deg * D2R * rm, (Math.random() * 2 - 1) * w.recoil_yaw_deg * D2R * rm);
    this.bloom = Math.min(w.spread_max_add_deg, this.bloom + w.spread_per_shot_deg);
  }
}
