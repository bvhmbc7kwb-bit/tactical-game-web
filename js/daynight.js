// web-2.9 day / night cycle. One clock (hours 0-24) drives the sky + fog colour, the hemisphere light, the sun (its
// colour, intensity and direction; at night the same directional light is the moon), the unlit ground, each
// building's ceiling lift and its baked interior lights (bake gain). Only uniforms + (throttled) vertex colours change:
// no light is added or removed and no shader is rebuilt. Data: tuning.json `world` (keys per hour, sun_path, moon).
// The clock runs (cycle_minutes per day) when the cycle is on, else it is locked at the menu's time.
import * as THREE from 'three';

const lerp = (a, b, t) => a + (b - a) * t;
const smooth = t => t * t * (3 - 2 * t);

export class DayNight {
  constructor(W, { scene, hemi, sun, ground, buildings }) {
    this.W = W; this.scene = scene; this.hemi = hemi; this.sun = sun; this.ground = ground; this.buildings = buildings;
    this.keys = [...W.keys].sort((a, b) => a.h - b.h);
    this.hour = W.default_hour ?? 17.5; this.running = true; this.night = 0; this.v = {};
    this.lastGain = -1; this._d = new THREE.Vector3(); this._m = new THREE.Vector3(); this._c = new THREE.Color();
  }
  get dayMinutes() { return this.W.cycle_minutes || 24; }
  /** Values at hour h (keys blended linearly). */
  sample(h) {
    h = ((h % 24) + 24) % 24;
    const K = this.keys; let i = 0;
    while (i < K.length - 2 && K[i + 1].h <= h) i++;
    const a = K[i], b = K[i + 1], t = b.h > a.h ? Math.min(1, Math.max(0, (h - a.h) / (b.h - a.h))) : 0, out = {};
    for (const k of Object.keys(a)) if (k !== 'h') out[k] = Array.isArray(a[k]) ? a[k].map((v, j) => lerp(v, b[k][j], t)) : lerp(a[k], b[k], t);
    return out;
  }
  /** Sun direction (toward the sun) for hour h, blended to the moon direction at night. */
  sunDir(h, out) {
    const P = this.W.sun_path, day = (h - P.rise_h) / (P.set_h - P.rise_h);   // 0 at sunrise .. 1 at sunset
    const th = Math.PI * Math.min(1, Math.max(0, day));
    out.set(Math.cos(th), Math.max(P.min_elev, Math.sin(th) * P.max_elev), P.south).normalize();
    let m = 0;
    for (const [a, b] of this.W.moon_blend_h || []) {
      if (a > b) continue;
      if (b > 12) { if (h >= b) m = 1; else if (h > a) m = Math.max(m, smooth((h - a) / (b - a))); } // evening: sun -> moon
      else { if (h <= a) m = 1; else if (h < b) m = Math.max(m, 1 - smooth((h - a) / (b - a))); } // morning: moon -> sun
    }
    if (m > 0) out.lerp(this._m.fromArray(this.W.moon_dir).normalize(), m).normalize();
    return out;
  }
  /** Apply hour h now (also used by the menu slider and tests). */
  apply(h) {
    this.hour = ((h % 24) + 24) % 24;
    const v = this.v = this.sample(this.hour), { scene, hemi, sun } = this;
    scene.background.setRGB(...v.sky); scene.fog.color.setRGB(...v.fog);
    hemi.color.setRGB(...v.hemi_sky); hemi.groundColor.setRGB(...v.hemi_ground); hemi.intensity = v.hemi_intensity;
    sun.color.setRGB(...v.sun_color); sun.intensity = v.sun_intensity;
    sun.position.copy(this.sunDir(this.hour, this._d)).multiplyScalar(60);
    // the unlit ground: the same formula three.js uses for a flat Lambert surface under hemisphere + directional light
    const k = Math.max(0, this._d.y);
    if (this.ground) this.ground.material.color.copy(hemi.color).multiplyScalar(hemi.intensity).add(this._c.copy(sun.color).multiplyScalar(sun.intensity * k)).multiplyScalar(1 / Math.PI);
    this.night = v.night;
    for (const b of this.buildings) b.setAmbient(v.interior_lift);
    // baked interior lights: rewriting vertex colours is not free, so only when the gain moved by bake_step
    if (Math.abs(v.bake_gain - this.lastGain) >= (this.W.bake_step ?? 0.04) || this.lastGain < 0) {
      this.lastGain = v.bake_gain; for (const b of this.buildings) b.setBakeGain?.(v.bake_gain);
    }
    return v;
  }
  /** Advance the clock (when running) and apply it. Throttled: the light only changes every ~1 game minute. */
  update(dt) {
    if (!this.running) return false;
    this.hour = (this.hour + dt * 24 / (this.dayMinutes * 60)) % 24;
    if (Math.abs(this.hour - this.applied) < 1 / 60 && this.applied != null) return false;
    this.applied = this.hour; this.apply(this.hour);
    return true;
  }
  set(h, running) { this.running = running; this.applied = h; this.apply(h); }
  get isNight() { return this.night >= (this.W.headlights_auto_night ?? 0.3); }
}
