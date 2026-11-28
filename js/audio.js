// All sounds are synthesized with WebAudio (no audio files). Must be unlocked by a user gesture (Tap to Start).
export class Sfx {
  constructor() { this.ctx = null; this.master = null; this.noise = null; }

  unlock() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.8;
      const comp = this.ctx.createDynamicsCompressor();
      this.master.connect(comp).connect(this.ctx.destination);
      const len = this.ctx.sampleRate * 0.6;
      this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = this.noise.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    }
    if (this.ctx.state !== 'running') this.ctx.resume();
    // iOS: play a silent blip inside the gesture to fully unlock output
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    g.gain.value = 0; o.connect(g).connect(this.master); o.start(); o.stop(this.ctx.currentTime + 0.01);
  }

  _noise(t, dur, { type = 'lowpass', f0 = 4000, f1 = 300, q = 0.7, gain = 1 }) {
    const c = this.ctx, src = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
    src.buffer = this.noise;
    f.type = type; f.Q.value = q;
    f.frequency.setValueAtTime(f0, t); f.frequency.exponentialRampToValueAtTime(Math.max(40, f1), t + dur);
    g.gain.setValueAtTime(gain, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(f).connect(g).connect(this.master);
    src.start(t, Math.random() * 0.2); src.stop(t + dur + 0.02);
  }

  _tone(t, dur, { f0 = 120, f1 = 40, type = 'sine', gain = 0.8 }) {
    const c = this.ctx, o = c.createOscillator(), g = c.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    g.gain.setValueAtTime(gain, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g).connect(this.master); o.start(t); o.stop(t + dur + 0.02);
  }

  shot(suppressed, volume = 1) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    if (suppressed) {
      // short, filtered "thwip" + bolt clack
      this._noise(t, 0.09, { type: 'bandpass', f0: 2200, f1: 700, q: 1.2, gain: 0.9 * volume * 3 });
      this._tone(t, 0.06, { f0: 220, f1: 90, gain: 0.35 * volume * 3 });
      this._noise(t + 0.03, 0.03, { type: 'highpass', f0: 5000, f1: 3000, q: 0.5, gain: 0.25 });
    } else {
      // loud crack + low boom + tail
      this._noise(t, 0.05, { type: 'highpass', f0: 3000, f1: 1200, q: 0.5, gain: 1.0 * volume });
      this._noise(t, 0.35, { type: 'lowpass', f0: 5000, f1: 200, q: 0.8, gain: 0.9 * volume });
      this._tone(t, 0.18, { f0: 140, f1: 45, gain: 0.9 * volume });
    }
  }

  click(freq = 1800, gain = 0.25) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this._noise(t, 0.025, { type: 'bandpass', f0: freq, f1: freq * 0.8, q: 4, gain });
  }
  dryFire() { this.click(2500, 0.3); }
  reload(phase) { // phase 0 = mag out, 1 = mag in, 2 = charge
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    if (phase === 0) this._noise(t, 0.06, { type: 'bandpass', f0: 900, f1: 600, q: 3, gain: 0.5 });
    if (phase === 1) { this._noise(t, 0.05, { type: 'bandpass', f0: 1400, f1: 1000, q: 3, gain: 0.6 }); this._tone(t, 0.05, { f0: 300, f1: 150, gain: 0.2 }); }
    if (phase === 2) { this.click(1200, 0.45); setTimeout(() => this.click(1700, 0.4), 90); }
  }
  hit(head = false) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this._tone(t, head ? 0.12 : 0.07, { f0: head ? 1800 : 1200, f1: head ? 1400 : 900, type: 'square', gain: 0.12 });
  }
  steel() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this._tone(t, 0.4, { f0: 1650, f1: 1500, type: 'triangle', gain: 0.25 });
    this._tone(t, 0.3, { f0: 2480, f1: 2300, type: 'sine', gain: 0.12 });
  }
  ui() { this.click(3000, 0.15); }
}
