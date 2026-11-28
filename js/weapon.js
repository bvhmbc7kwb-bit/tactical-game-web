// AR_Voxel_Rifle viewmodel + gunplay: hitscan, fire rate, magazine/reload, spread, recoil, flash, attachments.
import * as THREE from 'three';
import { buildRifleKit, handOnSocket, silencerLength } from './models.js';
import { Tracers, Dust } from './effects.js';
import { reportError } from './report.js';

const D2R = Math.PI / 180;
const lerp = THREE.MathUtils.lerp;

export class Weapon {
  constructor({ specs, tuning, camera, scene, sfx, targets, hud, input, settings }) {
    Object.assign(this, { specs, camera, scene, sfx, targets, hud, input, settings });
    this.w = tuning.weapon; this.att = tuning.attachments;
    this.ammo = this.w.mag_size;
    this.reloadT = 0; this.reloadDur = 0; this.reloadPhase = -1;
    this.bloom = 0; this.kick = 0; this.flashT = 0;
    this.scopeOn = settings.scopeOn; this.silencerOn = settings.silencerOn;
    this.aim = 0; // 0 hip .. 1 ADS
    this.ray = new THREE.Raycaster();
    this._dir = new THREE.Vector3(); this._origin = new THREE.Vector3(); this._hit = { object: null, point: new THREE.Vector3(), ground: false };

    // Viewmodel: rifle kit + hands on rifle sockets (arm blocks hidden, per v2 spec note)
    const kit = buildRifleKit(specs);
    this.kit = kit;
    handOnSocket(specs, kit.rifle, 'hand_R', specs.poses.hold_rifle.hands.hand_R.rifle_socket);
    this.handL = handOnSocket(specs, kit.rifle, 'hand_L', specs.poses.hold_rifle.hands.hand_L.rifle_socket);
    this.view = new THREE.Group();     // animated (sway, kick, reload)
    this.view.add(kit.rifle);
    kit.rifle.rotation.y = Math.PI / 2; // rifle +X (barrel) -> camera forward (-Z)
    camera.add(this.view);
    kit.rifle.traverse(o => { if (o.isMesh) { o.renderOrder = 10; } });

    // Muzzle flash: two crossed additive quads + a cube core, parented to the muzzle socket.
    const flashMat = new THREE.MeshBasicMaterial({ color: 0xffc46b, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    this.flash = new THREE.Group();
    const q = new THREE.PlaneGeometry(1, 1);
    for (const r of [0, Math.PI / 2]) { const m = new THREE.Mesh(q, flashMat); m.rotation.x = r; m.scale.set(0.16, 0.09, 1); m.position.x = 0.07; this.flash.add(m); }
    const face = new THREE.Mesh(q, flashMat); face.rotation.y = Math.PI / 2; face.scale.setScalar(0.08); this.flash.add(face);
    this.flash.visible = false;
    kit.rifle.userData.sockets.muzzle_tip.add(this.flash);
    this.silLen = silencerLength(specs);

    // Pooled effects
    this.tracers = new Tracers(scene);
    this.dust = new Dust(scene);
    this._v = new THREE.Vector3(); this._end = new THREE.Vector3();
    this.nextShot = 0; this.nextDry = 0; this.wasFiring = false;
    this.applyAttachments();
  }

  /** Attachments are switched in the menu only; this mirrors settings onto the models and HUD. */
  applyAttachments() {
    this.scopeOn = this.settings.scopeOn; this.silencerOn = this.settings.silencerOn;
    this.kit.scope.visible = this.scopeOn;
    this.kit.silencer.visible = this.silencerOn;
    this.flash.position.x = this.silencerOn ? this.silLen : 0;
    this.hud.setAttachments(this.scopeOn, this.silencerOn);
  }

  /** Make every pooled effect visible so renderer.compile() builds all shader programs at load, not on the first shot. */
  prewarm(renderer, camera) {
    const was = this.flash.visible;
    this.flash.visible = true; this.tracers.setAllVisible(true); this.dust.setAllVisible(true);
    this.kit.scope.visible = true; this.kit.silencer.visible = true;
    renderer.compile(this.scene, camera);
    renderer.render(this.scene, camera);
    this.flash.visible = was; this.tracers.setAllVisible(false); this.dust.setAllVisible(false);
    this.applyAttachments();
  }

  get reloading() { return this.reloadT > 0; }

  startReload() {
    if (this.reloading || this.ammo === this.w.mag_size) return;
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
    const w = this.w;
    const wantAim = st.aim && !this.reloading;
    this.aim = THREE.MathUtils.clamp(this.aim + (wantAim ? 1 : -1) * dt / player.cam.ads_time_s, 0, 1);
    this.bloom = Math.max(0, this.bloom - w.spread_recover_deg_s * dt * (st.fire ? 0.25 : 1));

    // Reload timeline: 0 mag out @15%, 1 mag in @55%, 2 charge @80% (only when empty)
    if (this.reloading) {
      this.reloadT -= dt;
      const p = 1 - this.reloadT / this.reloadDur;
      if (this.reloadPhase === 0 && p > 0.15) { this.sfx.reload(0); this.reloadPhase = 1; }
      if (this.reloadPhase === 1 && p > 0.55) { this.sfx.reload(1); this.reloadPhase = 2; }
      if (this.reloadPhase === 2 && p > 0.8) { if (this.reloadDur === w.reload_empty_s) this.sfx.reload(2); this.reloadPhase = 3; }
      this.kit.rifle.userData.parts.magazine.visible = !(p > 0.15 && p < 0.55);
      if (this.reloadT <= 0) { this.ammo = w.mag_size; this.reloadT = 0; this.hud.setReloading(false); this.kit.rifle.userData.parts.magazine.visible = true; }
    }

    // Trigger: full auto at the cyclic rate only. A press fires on the same frame (no extra cooldown);
    // fireTap catches taps shorter than a frame. Several rounds can be caught up in one long frame.
    const want = (st.fire || st.fireTap) && !this.reloading;
    const now = performance.now() / 1000, iv = 60 / w.rpm;
    if (want) {
      if (this.ammo <= 0) {
        if (now >= this.nextDry && (st.fireTap || !this.wasFiring || now - this.nextDry > 0.3)) { this.sfx.dryFire(); this.nextDry = now + 0.3; this.hud.toast('Reload'); }
      } else {
        let shots = 0;
        while (now >= this.nextShot && this.ammo > 0 && shots < 3) {
          this.fire(player);
          shots++;
          this.nextShot = (now - this.nextShot > iv) ? now + iv : this.nextShot + iv;
        }
        if (shots === 3 && now >= this.nextShot) this.nextShot = now + iv;
      }
    }
    this.wasFiring = want;
    this.tracers.update(dt);

    // Flash timer
    if (this.flashT > 0) { this.flashT -= dt; if (this.flashT <= 0) this.flash.visible = false; }

    // Viewmodel pose: blend hip -> ADS (iron or scope), plus kick, bob, reload dip
    const hip = w.viewmodel_hip, ads = this.scopeOn ? w.viewmodel_ads_scope : w.viewmodel_ads_iron;
    const a = this.aim * this.aim * (3 - 2 * this.aim);
    this.kick = Math.max(0, this.kick - dt * 10);
    const bob = player.bob;
    const rp = this.reloading ? Math.sin(Math.PI * (1 - this.reloadT / this.reloadDur)) : 0;
    const sprintT = player.sprintT;
    this.view.position.set(
      lerp(hip.pos[0], ads.pos[0], a) + Math.sin(bob) * 0.006 * (1 - a) - sprintT * 0.05,
      lerp(hip.pos[1], ads.pos[1], a) + Math.abs(Math.cos(bob)) * 0.006 * (1 - a) - rp * 0.08 - sprintT * 0.04,
      lerp(hip.pos[2], ads.pos[2], a) + this.kick * 0.035);
    this.view.rotation.set(rp * 0.5 + this.kick * 0.04 - sprintT * 0.3, lerp(hip.yaw_deg, ads.yaw_deg, a) * D2R + sprintT * 0.6, rp * 0.35);
    // Hide the viewmodel when looking through the scope (overlay takes over)
    const scoped = this.scopeOn && this.aim > 0.92;
    this.view.visible = !scoped;
    this.hud.setScoped(scoped);
    this.hud.setCrosshair(this.spreadDeg(player), player.cameraFovDeg, this.aim);
  }

  fire(player) {
    const w = this.w;
    this.ammo--;
    this.hud.setAmmo(this.ammo, w.mag_size);
    const vol = this.silencerOn ? this.att.Voxel_Silencer.volume : 1;
    this.sfx.shot(this.silencerOn, vol);
    this.input.rumble(this.silencerOn ? 0.15 : 0.3, 45);
    const flashScale = this.silencerOn ? this.att.Voxel_Silencer.flash_scale : 1;
    if (flashScale > 0) {
      this.flash.visible = true; this.flashT = 0.04;
      this.flash.scale.setScalar(flashScale * (0.8 + Math.random() * 0.5));
      this.flash.rotation.x = Math.random() * Math.PI;
    }
    this.kick = 1;

    // Hitscan from the eye along the view direction, jittered inside the spread cone (no per-shot allocations)
    const spread = this.spreadDeg(player) * D2R;
    const r = spread * Math.sqrt(Math.random()), th = Math.random() * Math.PI * 2;
    const dir = this._dir.set(Math.tan(r) * Math.cos(th), Math.tan(r) * Math.sin(th), -1).normalize();
    const origin = this._origin.copy(player.eye.position);
    dir.applyQuaternion(player.eye.quaternion);
    this.ray.set(origin, dir); this.ray.far = w.range_m;
    const h = this.targets.raycast(this.ray, w.range_m, this._hit);
    if (h) {
      if (!h.ground) {
        try { // a bad target can never kill the loop
          const res = this.targets.hit(h.object, 34, h.point, dir);
          if (res) {
            this.hud.hitMarker(res.head, res.killed);
            if (res.kind === 'plate') this.sfx.steel(); else this.sfx.hit(res.head);
          }
        } catch (e) { reportError('hit', e); }
      } else this.dust.mark(h.point);
    }
    // Tracer: from just ahead of the muzzle to the impact (or 120 m out on a miss)
    this.flash.getWorldPosition(this._v).addScaledVector(dir, 0.4);
    if (h) this._end.copy(h.point); else this._end.copy(origin).addScaledVector(dir, 120);
    this.tracers.spawn(this._v, this._end);

    // Recoil: camera climbs (player pulls down to compensate), bloom grows
    const rm = lerp(1, w.ads_recoil_mult, this.aim) * (player.crouched ? 0.85 : 1);
    player.addRecoil(w.recoil_pitch_deg * D2R * rm, (Math.random() * 2 - 1) * w.recoil_yaw_deg * D2R * rm);
    this.bloom = Math.min(w.spread_max_add_deg, this.bloom + w.spread_per_shot_deg);
  }
}
