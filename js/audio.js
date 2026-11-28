// All sounds are synthesized with WebAudio (no audio files). Must be unlocked by a user gesture (Tap to Start).
// Gunshots are pre-rendered once into AudioBuffers (OfflineAudioContext) so firing at 800 rpm costs one
// buffer source per shot instead of ~10 live nodes; a voice cap keeps the audio thread safe.
const SUPP_BAKED_VOLUME = 0.28;
const MAX_SHOT_VOICES = 10;
const MAX_MISC_VOICES = 24;   // hit / reload / click / steel nodes alive at once

export class Sfx {
  constructor() {
    this.ctx = null; this.master = null; this.noise = null;
    this.vol = { master: 0.8, gun: 1, world: 1, ui: 1 }; this.bus = {};
    this.shots = { loud: [], supp: [], pistol: [], sniper: [], shotgun: [] }; this.shotIdx = 0; this.voices = 0; this.misc = 0; this.lastHit = 0; this.blipped = false; this.prerendered = false;
  }

  unlock() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      const comp = this.ctx.createDynamicsCompressor();
      this.master.connect(comp).connect(this.ctx.destination);
      // mixer (web-2.5): source -> bus (gun / world / ui) -> master -> compressor. Volumes are just gain values,
      // so a volume change costs nothing per shot.
      for (const k of ['gun', 'world', 'ui']) { this.bus[k] = this.ctx.createGain(); this.bus[k].connect(this.master); }
      this.applyVolumes();
      const len = Math.floor(this.ctx.sampleRate * 0.6);
      this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = this.noise.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      this.prerender();
    }
    if (this.ctx.state !== 'running') this.ctx.resume()?.catch?.(() => {});
    // iOS: one silent blip inside a gesture fully unlocks output (not on every tap)
    if (!this.blipped && this.ctx.state === 'running') {
      this.blipped = true;
      const o = this.ctx.createOscillator(), g = this.ctx.createGain();
      g.gain.value = 0; o.connect(g).connect(this.master); o.start(); o.stop(this.ctx.currentTime + 0.01);
    }
  }

  /** Volumes 0..1 (0 = mute). A squared curve, so the slider feels even. Applied now or when audio unlocks. */
  setVolumes(master, gun, world, ui) { this.vol = { master, gun, world, ui }; this.applyVolumes(); }
  applyVolumes() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime, sq = v => Math.max(0, Math.min(1, v)) ** 2;
    this.master.gain.setTargetAtTime(sq(this.vol.master) * 1.25, t, 0.015); // default 80% = the old fixed 0.8
    for (const k of ['gun', 'world', 'ui']) this.bus[k].gain.setTargetAtTime(sq(this.vol[k]), t, 0.015);
  }
  get muted() { return this.vol.master <= 0; }

  /** Only schedule sound while the context is actually running; a suspended context would queue nodes forever. */
  get live() { return !!this.ctx && this.ctx.state === 'running'; }

  _noise(c, dest, noise, t, dur, { type = 'lowpass', f0 = 4000, f1 = 300, q = 0.7, gain = 1 }) {
    const liveCtx = c === this.ctx;
    if (liveCtx && this.misc >= MAX_MISC_VOICES) return;
    const src = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
    src.buffer = noise;
    f.type = type; f.Q.value = q;
    f.frequency.setValueAtTime(f0, t); f.frequency.exponentialRampToValueAtTime(Math.max(40, f1), t + dur);
    g.gain.setValueAtTime(gain, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(f).connect(g).connect(dest);
    if (liveCtx) { this.misc++; src.onended = () => { this.misc--; src.disconnect(); }; }
    src.start(t, Math.random() * 0.2); src.stop(t + dur + 0.02);
  }

  _tone(c, dest, t, dur, { f0 = 120, f1 = 40, type = 'sine', gain = 0.8 }) {
    const liveCtx = c === this.ctx;
    if (liveCtx && this.misc >= MAX_MISC_VOICES) return;
    const o = c.createOscillator(), g = c.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    g.gain.setValueAtTime(gain, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g).connect(dest);
    if (liveCtx) { this.misc++; o.onended = () => { this.misc--; o.disconnect(); }; }
    o.start(t); o.stop(t + dur + 0.02);
  }

  _shotGraph(c, dest, noise, suppressed, volume, t = 0) {
    if (suppressed === 'sniper') { // web-2.8: heavy rifle - big crack, long low boom and tail
      this._noise(c, dest, noise, t, 0.06, { type: 'highpass', f0: 2600, f1: 900, q: 0.5, gain: 1.15 * volume });
      this._noise(c, dest, noise, t, 0.6, { type: 'lowpass', f0: 4200, f1: 120, q: 0.8, gain: 1.0 * volume });
      this._tone(c, dest, t, 0.32, { f0: 110, f1: 32, gain: 1.1 * volume });
      return;
    }
    if (suppressed === 'shotgun') { // web-2.8: 12 gauge - wide, thumpy blast, less crack
      this._noise(c, dest, noise, t, 0.05, { type: 'highpass', f0: 1800, f1: 700, q: 0.5, gain: 0.9 * volume });
      this._noise(c, dest, noise, t, 0.45, { type: 'lowpass', f0: 3000, f1: 150, q: 0.7, gain: 1.1 * volume });
      this._tone(c, dest, t, 0.22, { f0: 95, f1: 38, gain: 1.15 * volume });
      return;
    }
    if (suppressed === 'pistol') { // web-2.6: 9 mm pistol - sharper crack, shorter and lighter low end than the rifle
      this._noise(c, dest, noise, t, 0.04, { type: 'highpass', f0: 3800, f1: 1500, q: 0.6, gain: 1.0 * volume });
      this._noise(c, dest, noise, t, 0.24, { type: 'lowpass', f0: 6500, f1: 300, q: 0.9, gain: 0.75 * volume });
      this._tone(c, dest, t, 0.1, { f0: 230, f1: 70, gain: 0.55 * volume });
    } else if (suppressed) {
      this._noise(c, dest, noise, t, 0.09, { type: 'bandpass', f0: 2200, f1: 700, q: 1.2, gain: 0.9 * volume * 3 });
      this._tone(c, dest, t, 0.06, { f0: 220, f1: 90, gain: 0.35 * volume * 3 });
      this._noise(c, dest, noise, t + 0.03, 0.03, { type: 'highpass', f0: 5000, f1: 3000, q: 0.5, gain: 0.25 });
    } else {
      this._noise(c, dest, noise, t, 0.05, { type: 'highpass', f0: 3000, f1: 1200, q: 0.5, gain: 1.0 * volume });
      this._noise(c, dest, noise, t, 0.35, { type: 'lowpass', f0: 5000, f1: 200, q: 0.8, gain: 0.9 * volume });
      this._tone(c, dest, t, 0.18, { f0: 140, f1: 45, gain: 0.9 * volume });
    }
  }

  /** Render a few variations of each shot into buffers. Falls back to live synthesis if unsupported. */
  prerender() {
    if (this.prerendered) return; this.prerendered = true;
    const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (!OAC) return;
    const rate = this.ctx.sampleRate;
    for (const kind of ['loud', 'supp', 'pistol', 'sniper', 'shotgun']) {
      for (let v = 0; v < 3; v++) {
        try {
          const oc = new OAC(1, Math.floor(rate * (kind === 'sniper' ? 0.7 : 0.45)), rate);
          const n = oc.createBuffer(1, Math.floor(rate * 0.6), rate);
          const d = n.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
          this._shotGraph(oc, oc.destination, n, ['pistol', 'sniper', 'shotgun'].includes(kind) ? kind : kind === 'supp', kind === 'supp' ? SUPP_BAKED_VOLUME : 1);
          const p = oc.startRendering();
          p.then?.(buf => this.shots[kind].push(buf)).catch?.(() => {});
          if (!p.then) oc.oncomplete = e => this.shots[kind].push(e.renderedBuffer);
        } catch { /* leave empty -> live synth fallback */ }
      }
    }
  }

  /** suppressed: false (rifle), true (any gun + suppressor), 'pistol' (web-2.6), 'sniper' / 'shotgun' (web-2.8). */
  shot(suppressed, volume = 1) {
    if (!this.live || this.muted || this.vol.gun <= 0) return; // muted: don't even start voices
    const bank = this.shots[typeof suppressed === 'string' ? suppressed : suppressed ? 'supp' : 'loud'];
    if (bank.length) {
      if (this.voices >= MAX_SHOT_VOICES) return;
      const src = this.ctx.createBufferSource(), g = this.ctx.createGain();
      src.buffer = bank[this.shotIdx++ % bank.length];
      src.playbackRate.value = 0.96 + Math.random() * 0.08;
      g.gain.value = suppressed === true ? volume / SUPP_BAKED_VOLUME : volume;
      src.connect(g).connect(this.bus.gun);
      this.voices++; src.onended = () => { this.voices--; src.disconnect(); g.disconnect(); };
      src.start();
      return;
    }
    this._liveShot(this.ctx.currentTime, suppressed, volume); // fallback until pre-rendered buffers exist
  }

  _liveShot(t, suppressed, volume) {
    const c = this.ctx, d = this.bus.gun;
    if (typeof suppressed === 'string') { this._shotGraph(c, d, this.noise, suppressed, volume, t); return; }
    if (suppressed) {
      this._noise(c, d, this.noise, t, 0.09, { type: 'bandpass', f0: 2200, f1: 700, q: 1.2, gain: 0.9 * volume * 3 });
      this._tone(c, d, t, 0.06, { f0: 220, f1: 90, gain: 0.35 * volume * 3 });
    } else {
      this._noise(c, d, this.noise, t, 0.05, { type: 'highpass', f0: 3000, f1: 1200, q: 0.5, gain: volume });
      this._noise(c, d, this.noise, t, 0.35, { type: 'lowpass', f0: 5000, f1: 200, q: 0.8, gain: 0.9 * volume });
      this._tone(c, d, t, 0.18, { f0: 140, f1: 45, gain: 0.9 * volume });
    }
  }

  click(freq = 1800, gain = 0.25, bus = 'gun') {
    if (!this.live) return;
    this._noise(this.ctx, this.bus[bus], this.noise, this.ctx.currentTime, 0.025, { type: 'bandpass', f0: freq, f1: freq * 0.8, q: 4, gain });
  }
  dryFire() { this.click(2500, 0.3); }
  /** web-2.8: bolt (open/close) or pump (back/forward) cycle, `phase` 0 = back, 1 = forward. */
  action(kind, phase) {
    if (!this.live) return;
    const c = this.ctx, t = c.currentTime, G = this.bus.gun;
    if (kind === 'pump') this._noise(c, G, this.noise, t, phase ? 0.05 : 0.07, { type: 'bandpass', f0: phase ? 1300 : 800, f1: phase ? 900 : 500, q: 2.5, gain: 0.6 });
    else { this.click(phase ? 1500 : 1000, 0.45); this._tone(c, G, t, 0.04, { f0: phase ? 420 : 300, f1: 180, gain: 0.15 }); }
  }
  reload(phase) { // phase 0 = mag out, 1 = mag in, 2 = charge
    if (!this.live) return;
    const c = this.ctx, t = c.currentTime;
    const G = this.bus.gun;
    if (phase === 0) this._noise(c, G, this.noise, t, 0.06, { type: 'bandpass', f0: 900, f1: 600, q: 3, gain: 0.5 });
    if (phase === 1) { this._noise(c, G, this.noise, t, 0.05, { type: 'bandpass', f0: 1400, f1: 1000, q: 3, gain: 0.6 }); this._tone(c, G, t, 0.05, { f0: 300, f1: 150, gain: 0.2 }); }
    if (phase === 2) { this.click(1200, 0.45); setTimeout(() => this.click(1700, 0.4), 90); }
  }
  hit(head = false) {
    if (!this.live) return;
    const t = this.ctx.currentTime;
    if (t - this.lastHit < 0.03) return; // throttle at full-auto
    this.lastHit = t;
    this._tone(this.ctx, this.bus.world, t, head ? 0.12 : 0.07, { f0: head ? 1800 : 1200, f1: head ? 1400 : 900, type: 'square', gain: 0.12 });
  }
  steel(pitch = 1) { // steel 'ping': two detuned partials with a short ring; pitch varies per target type
    if (!this.live) return;
    const t = this.ctx.currentTime;
    if (t - this.lastHit < 0.03) return;
    this.lastHit = t;
    const p = pitch * (0.97 + Math.random() * 0.06);
    this._tone(this.ctx, this.bus.world, t, 0.45, { f0: 1650 * p, f1: 1500 * p, type: 'triangle', gain: 0.25 });
    this._tone(this.ctx, this.bus.world, t, 0.32, { f0: 2480 * p, f1: 2300 * p, type: 'sine', gain: 0.12 });
  }
  ui() { this.click(3000, 0.15, 'ui'); }
  /** Glass / light bulb shatter: bright noise burst + two high partials. */
  glass() {
    if (!this.live) return;
    const c = this.ctx, t = c.currentTime, W = this.bus.world;
    this._noise(c, W, this.noise, t, 0.22, { type: 'highpass', f0: 6000, f1: 2500, q: 0.7, gain: 0.45 });
    this._tone(c, W, t, 0.18, { f0: 3900, f1: 3500, type: 'triangle', gain: 0.08 });
    this._tone(c, W, t + 0.04, 0.14, { f0: 5200, f1: 4700, type: 'sine', gain: 0.05 });
  }
  /** Door: a low wooden knock + short creak (open) or a thud (close). */
  door(open) {
    if (!this.live) return;
    const c = this.ctx, t = c.currentTime, W = this.bus.world;
    this._noise(c, W, this.noise, t, 0.08, { type: 'lowpass', f0: 900, f1: 200, q: 1, gain: 0.5 });
    if (open) this._tone(c, W, t + 0.03, 0.35, { f0: 420, f1: 520, type: 'sawtooth', gain: 0.025 });
    else this._tone(c, W, t + 0.38, 0.12, { f0: 120, f1: 60, gain: 0.5 });
  }
  /** web-2.7 truck engine: one looping sawtooth through a lowpass (created once, on first use); pitch/volume follow rpm. */
  engine(on, rpm = 0, load = 0) {
    if (!this.live) return;
    const c = this.ctx, t = c.currentTime;
    if (!this.eng) {
      const o = c.createOscillator(), o2 = c.createOscillator(), f = c.createBiquadFilter(), g = c.createGain();
      o.type = 'sawtooth'; o2.type = 'square'; f.type = 'lowpass'; f.frequency.value = 420; g.gain.value = 0;
      const g2 = c.createGain(); g2.gain.value = 0.35;
      o.connect(f); o2.connect(g2).connect(f); f.connect(g).connect(this.bus.world); o.start(); o2.start();
      this.eng = { o, o2, f, g };
    }
    const e = this.eng, hz = 38 + rpm * 95;
    e.o.frequency.setTargetAtTime(hz, t, 0.06); e.o2.frequency.setTargetAtTime(hz * 0.5, t, 0.06);
    e.f.frequency.setTargetAtTime(300 + 900 * load + 400 * rpm, t, 0.08);
    e.g.gain.setTargetAtTime(on ? 0.05 + 0.07 * load : 0, t, on ? 0.08 : 0.25);
  }
  /** Horn: two detuned square tones while held. */
  horn(on) {
    if (!this.live) return;
    const c = this.ctx, t = c.currentTime;
    if (!this.hornV) {
      const g = c.createGain(); g.gain.value = 0; const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 1800;
      for (const hz of [392, 494]) { const o = c.createOscillator(); o.type = 'square'; o.frequency.value = hz; o.connect(f); o.start(); }
      f.connect(g).connect(this.bus.world); this.hornV = g;
    }
    this.hornV.gain.setTargetAtTime(on ? 0.09 : 0, t, 0.02);
  }
  /** Vehicle impact: low thump scaled by impact speed. */
  crash(k = 1) {
    if (!this.live) return;
    const c = this.ctx, t = c.currentTime;
    this._noise(c, this.bus.world, this.noise, t, 0.18, { type: 'lowpass', f0: 700, f1: 120, q: 1, gain: Math.min(0.9, 0.2 + 0.1 * k) });
    this._tone(c, this.bus.world, t, 0.2, { f0: 90, f1: 45, gain: Math.min(0.6, 0.15 + 0.08 * k) });
  }
}
