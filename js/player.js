// First-person player: movement (walk/sprint/crouch), R6-style toggle lean, look, recoil, third-person camera ([3.0] playable POV, D-pad up / V).
// web-2.4: collides with the house (walls, furniture) and walks up its floor/steps (player.world = House).
import * as THREE from 'three';
import { buildOperator } from './models.js';

const D2R = Math.PI / 180;
const lerp = THREE.MathUtils.lerp;
const clamp = THREE.MathUtils.clamp;

export class Player {
  constructor({ scene, specs, tuning, aspect, settings }) {
    this.settings = settings;
    this.p = tuning.player; this.cam = tuning.camera; this.look = tuning.look;
    this.pos = new THREE.Vector3(0, 0, 0);
    this.vel = new THREE.Vector3();
    this.yaw = 0; this.pitch = 0;
    this.crouched = false; this.crouchT = 0;
    this.lean = 0; this.leanTarget = 0; // -1 left, +1 right
    this.sprinting = false; this.sprintT = 0;
    this.moveFactor = 0; this.bob = 0;
    this.thirdPerson = false;
    this.zoom = 1; this.cameraFovDeg = this.cam.fov_vertical_deg;

    this._fwd = new THREE.Vector3(); this._right = new THREE.Vector3(); this._want = new THREE.Vector3();
    this._off = new THREE.Vector3(); this._qy = new THREE.Quaternion(); this._eu = new THREE.Euler(0, 0, 0, 'YXZ');
    this.world = null; this.fall = { vy: 0 }; this.driveCam = null;
    this.eye = new THREE.PerspectiveCamera(this.cam.fov_vertical_deg, aspect, this.cam.near_m ?? 0.01, 400);
    this.eye.rotation.order = 'YXZ';
    scene.add(this.eye);
    this.tpCam = new THREE.PerspectiveCamera(this.cam.fov_vertical_deg, aspect, 0.05, 400);
    this.tpCam.rotation.order = 'YXZ';

    // Own body (Operator_Base in hold_rifle pose), shown only in third person
    this.body = buildOperator(specs, 'hold_rifle');
    this.body.visible = false;
    scene.add(this.body);
    this.eyeSocketY = specs.models.Operator_Base.sockets.find(s => s.name === 'eye_camera').pos[1];
  }

  get camera() { return this.driveCam || (this.thirdPerson ? this.tpCam : this.eye); } // driveCam: web-2.7 truck chase / seat camera

  /** [3.1] Distance from the eye to the near plane's farthest corner (+ 2 cm): walls must stay at least this far. */
  eyeClear() { const c = this.eye, t = Math.tan(c.fov * Math.PI / 360); return c.near * Math.hypot(1, t, t * Math.max(c.aspect, 21 / 9)) + 0.02; }
  addRecoil(pitch, yaw) { this.pitch = clamp(this.pitch + pitch, -1.45, 1.45); this.yaw -= yaw; }

  setAspect(a) { this.eye.aspect = this.tpCam.aspect = a; this.eye.updateProjectionMatrix(); this.tpCam.updateProjectionMatrix(); }

  update(dt, st, weapon) {
    const p = this.p;
    const aim = weapon.aim;
    // Stance comes straight from input (already resolved as Hold or Toggle per the menu setting)
    this.crouched = !!st.crouch;
    // Look (gamepad rate already scaled by dt; mouse/touch are deltas). Slower while aiming / scoped.
    // ADS look speed = adsMult setting, divided by zoom^k so the 2x scope slows the view on its own.
    const sa = aim * aim * (3 - 2 * aim);
    const lm = lerp(1, this.settings.adsMult, sa) / Math.pow(this.zoom, this.look.ads_zoom_look_exponent);
    this.yaw -= ((st.lookX || 0) + (st.gpLookX || 0)) * lm;
    this.pitch = clamp(this.pitch - ((st.lookY || 0) + (st.gpLookY || 0)) * lm, -1.45, 1.45);

    // Movement relative to yaw
    this.sprinting = st.sprint && st.moveY > 0.5 && !this.crouched && !st.aim && !st.fire && !weapon.reloading
      && (!this.stamina || this.stamina.canSprint(this.sprinting)); // [3.0] stamina hook (js/stamina.js, only with the scavenging flag)
    this.sprintT += ((this.sprinting ? 1 : 0) - this.sprintT) * Math.min(1, dt * 8);
    this.leanTarget = this.sprinting ? 0 : (st.leanL && !st.leanR ? -1 : st.leanR && !st.leanL ? 1 : 0);
    let speed = this.sprinting ? p.sprint_speed : p.walk_speed;
    if (this.crouched) speed = Math.min(speed, p.crouch_speed);
    if (aim > 0.5) speed = Math.min(speed, p.ads_speed);
    if (this.stamina) speed *= this.stamina.walkMult; // [3.0] exhausted walk
    const sin = Math.sin(this.yaw), cos = Math.cos(this.yaw);
    const fwd = this._fwd.set(-sin, 0, -cos), right = this._right.set(cos, 0, -sin);
    const want = this._want.set(0, 0, 0).addScaledVector(fwd, st.moveY * speed).addScaledVector(right, st.moveX * speed);
    this.vel.lerp(want, Math.min(1, dt * p.accel * (this.jump ? this.jump.accelMult : 1))); // [3.0] air control while jumping
    this.pos.addScaledVector(this.vel, dt);
    const L = p.map_half_size, B = this.bounds; // web-2.8: city bounds [x0, z0, x1, z1] from data/maps/city.json
    if (B) { this.pos.x = clamp(this.pos.x, B[0], B[2]); this.pos.z = clamp(this.pos.z, B[1], B[3]); }
    else { this.pos.x = clamp(this.pos.x, -L, L); this.pos.z = clamp(this.pos.z, -L, L); }
    const bodyH = this.crouched ? (p.height_crouch_m ?? 1.2) : (p.height_stand_m ?? 1.75);
    this.fall.stickDown = p.step_down_m ?? 0.36; this.fall.landed = 0;
    this.jump?.pre(dt, this.pos, this.fall, this.world, { crouched: this.crouched, aiming: aim > 0.5, reloading: weapon.reloading, height: bodyH }); // [3.0] js/jump.js
    if (this.world) this.world.collide(this.pos, p.radius_m ?? 0.25, this.crouched ? (p.height_crouch_m ?? 1.2) : (p.height_stand_m ?? 1.75), dt, this.fall);
    else this.pos.y = 0;
    this.jump?.post(this.pos, this.fall); // [3.0] landing
    if (this.fall.landed > 0) this.onLand?.(this.fall.landed); // web-2.9: landing speed -> fall damage (main.js / health.js)
    // web-2.9 eye smoothing: while on the ground the camera height eases toward the body (steps up and down stairs,
    // curbs) with a critically damped spring; falling / teleports follow exactly.
    const dy = this.pos.y - (this.camY ?? this.pos.y);
    // never reset (a reset is a snap): the spring always runs; the lag is clamped to eye_smooth_max_m, so falls / jumps /
    // teleports move the eye with the body once the lag is used up (continuous, no jump). camY = null = hard reset (spawn).
    // stiffness grows with the lag (soft limit eye_smooth_soft_m) so a long, steep flight keeps a small steady lag instead
    // of hitting the hard clamp.
    const M = p.eye_smooth_max_m ?? 0.6, S = p.eye_smooth_soft_m ?? 0.2;
    if (this.camY == null || Math.abs(dy) > 3) { this.camY = this.pos.y; this.camV = 0; }
    else { const w = (p.eye_smooth_hz ?? 11) * Math.max(1, Math.abs(dy) / S), k = Math.exp(-w * dt); const x = -dy, v = this.camV || 0; let x1 = (x + (v + w * x) * dt) * k; this.camV = (v - w * (v + w * x) * dt) * k;
      if (Math.abs(x1) > M) { x1 = Math.sign(x1) * M; this.camV = 0; } this.camY = this.pos.y + x1; }
    const hs = Math.hypot(this.vel.x, this.vel.z);
    this.moveFactor = clamp(hs / p.walk_speed, 0, 1);
    this.bob += hs * dt * 2.2;
    this.stamina?.update(dt, { sprinting: this.sprinting && hs > 0.5, moving: hs > 0.6, crouched: this.crouched }); // [3.0]

    // Stance + lean smoothing
    this.crouchT += ((this.crouched ? 1 : 0) - this.crouchT) * Math.min(1, dt / p.stance_lerp_s * 2);
    this.lean += (this.leanTarget - this.lean) * Math.min(1, dt / p.lean_lerp_s * 2);
    const eyeH = lerp(p.eye_height_stand, p.eye_height_crouch, this.crouchT);

    // Eye camera: position + lean (offset sideways and slightly down, roll toward the lean)
    let leanOff = this.lean * p.lean_offset_m;
    // [3.1] the eye may not lean into a wall (near plane 0.05): clamp the sideways offset to keep the near plane's
    // corners (eyeClear) off every blocker; the collision radius already keeps the unleaned eye clear.
    if (this.world?.freeAlong && Math.abs(leanOff) > 1e-4) {
      const sg = Math.sign(leanOff), y = (this.camY ?? this.pos.y) + eyeH;
      leanOff = sg * this.world.freeAlong(this.pos.x, this.pos.z, right.x * sg, right.z * sg, Math.abs(leanOff), y, this.eyeClear());
    }
    this.eye.position.set(this.pos.x, (this.camY ?? this.pos.y) + eyeH - Math.abs(this.lean) * 0.05 + Math.abs(Math.cos(this.bob)) * 0.015 * this.moveFactor * (1 - aim), this.pos.z)
      .addScaledVector(right, leanOff);
    this.eye.rotation.set(this.pitch, this.yaw, -this.lean * p.lean_angle_deg * D2R);

    // FOV: ADS zooms 1.25x (irons) or 2x (scope); zoom is applied to tan(fov/2)
    const zt = weapon.adsZoom ?? (weapon.scopeOn ? this.cam.ads_zoom_scope : this.cam.ads_zoom_iron); // web-2.8: per sight (iron 1.25, red dot 1.35, 2x, sniper 4x)
    const a = aim * aim * (3 - 2 * aim);
    this.zoom = lerp(1, zt, a) * lerp(1, 0.94, this.sprintT);
    const base = this.cam.fov_vertical_deg * D2R;
    this.cameraFovDeg = 2 * Math.atan(Math.tan(base / 2) / this.zoom) / D2R;
    this.eye.fov = this.cameraFovDeg; this.eye.updateProjectionMatrix();

    // Third-person camera + body ([3.0] playable; pulled in front of walls)
    this.body.visible = this.thirdPerson;
    if (this.thirdPerson) {
      this.body.position.set(this.pos.x, this.pos.y, this.pos.z);
      this.body.rotation.set(0, this.yaw + Math.PI, this.lean * 10 * D2R);
      const s = lerp(1, eyeH / p.eye_height_stand, this.crouchT);
      this.body.scale.set(1, s, 1);
      const o = this.cam.third_person_offset;
      const q = this.eye.quaternion;
      this._qy.setFromEuler(this._eu.set(this.pitch * 0.6, this.yaw, 0, 'YXZ'));
      this.tpCam.position.copy(this.eye.position).add(this._off.set(o[0], o[1], o[2]).applyQuaternion(this._qy));
      this.tpCam.position.y = Math.max(this.pos.y + 0.3, this.tpCam.position.y);
      if (this.world?.raycast) { // [3.0] playable third person: pull the camera in front of walls between the head and the camera
        this._tpRay ||= new THREE.Ray(); this._tpHit ||= {};
        const len = this.tpCam.position.distanceTo(this.eye.position);
        if (len > 0.01) {
          this._tpRay.origin.copy(this.eye.position); this._tpRay.direction.copy(this.tpCam.position).sub(this.eye.position).divideScalar(len);
          const d = this.world.raycast(this._tpRay, len, this._tpHit);
          if (d >= 0 && d < len) this.tpCam.position.copy(this.eye.position).addScaledVector(this._tpRay.direction, Math.max(0.15, d - 0.2));
        }
      }
      this.tpCam.quaternion.copy(q);
      this.tpCam.rotation.z = 0;
      this.tpCam.fov = this.cameraFovDeg; this.tpCam.updateProjectionMatrix();
    }
  }
}
