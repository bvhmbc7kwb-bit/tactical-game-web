// DOM HUD: crosshair, hit markers, ammo, attachment + stance indicators, scope overlay, toasts, fps.
const $ = id => document.getElementById(id);

export class Hud {
  constructor() {
    this.el = {
      cross: $('crosshair'), hit: $('hitmarker'), ammo: $('ammo'), mag: $('mag'), res: $('reserve'), reload: $('reloadTag'),
      scope: $('attScope'), sil: $('attSil'), stance: $('stance'), lean: $('lean'), scopeOverlay: $('scopeOverlay'),
      toast: $('toast'), pad: $('padStatus'), atts: $('atts'), wname: $('wname'), fps: $('fps'), view: $('viewTag'), prompt: $('usePrompt'),
    };
    this.hitT = 0; this.toastT = 0; this.frames = 0; this.fpsT = 0; this.worst = 0; this.lastCross = -1;
  }
  /** web-2.9: rounds in the magazine / magazine size, then the reserve you carry and the caliber ("25 / 30  +90 5.56"). */
  setAmmo(n, max, reserve = null, cal = '') {
    this.el.ammo.textContent = n; this.el.mag.textContent = `/ ${max}`;
    if (this.el.res) this.el.res.textContent = reserve == null || reserve === Infinity ? '' : `+${reserve}${cal ? ' ' + cal : ''}`;
    this.el.res?.classList.toggle('empty', reserve === 0);
    this.el.ammo.classList.toggle('low', n <= Math.ceil(max * 0.2));
  }
  setReloading(on) { this.el.reload.classList.toggle('show', on); if (!on) this.el.ammo.classList.remove('low'); }
  setAttachments(scope, sil) { /* web-2.8: the chips come from setLoadout (one per slot of the held gun) */ }
  /** web-2.8: one chip per attachment slot of the held gun (label or OFF); keeps the attScope / attSil ids on optic / muzzle. */
  setLoadout(chips, light) {
    const el = this.el.atts; if (!el) return;
    const key = JSON.stringify([chips, light]); if (key === this._lk) return; this._lk = key;
    const ids = { optic: 'attScope', muzzle: 'attSil' };
    el.innerHTML = chips.map(c => `<div ${ids[c.slot] ? `id="${ids[c.slot]}" ` : ''}class="att${c.label ? ' on' : ''}" data-slot="${c.slot}">${c.label ? c.label.toUpperCase() : c.slot.toUpperCase()} <b>${c.slot === 'light' && c.label ? (light ? 'ON' : 'OFF') : c.label ? (c.fixed ? 'FIXED' : 'ON') : 'OFF'}</b></div>`).join('');
    this.el.scope = el.querySelector('#attScope') || this._dummy || (this._dummy = document.createElement('div'));
    this.el.sil = el.querySelector('#attSil') || this._dummy2 || (this._dummy2 = document.createElement('div'));
    for (const c of [this.el.scope, this.el.sil]) if (!c.querySelector('b')) c.innerHTML = '<b></b>';
  }
  /** web-2.6: active gun name; the scope / suppressor chips are rifle-only and hidden while the pistol is out. */
  setWeapon(label, rifle) {
    if (this.el.wname) this.el.wname.textContent = label;
    if (this.el.atts) this.el.atts.style.visibility = rifle ? '' : 'hidden';
  }
  setStance(crouched, leanTarget, third) {
    this.el.stance.textContent = crouched ? 'CROUCH' : 'STAND';
    this.el.lean.textContent = leanTarget < 0 ? '◀ LEAN L' : leanTarget > 0 ? 'LEAN R ▶' : '';
    this.el.view.textContent = third ? '3RD PERSON' : ''; // [3.0] playable POV
  }
  setScoped(on) {
    if (this.scoped === on) return;
    this.scoped = on;
    this.el.scopeOverlay.classList.toggle('show', on);
    this.el.cross.classList.toggle('hidden', on);
  }
  /** Crosshair gap follows the real spread cone: px = tan(spread) / tan(fov/2) * (h/2). */
  setCrosshair(spreadDeg, fovDeg, aim) {
    const h = innerHeight;
    const gap = Math.max(3, Math.tan(spreadDeg * Math.PI / 180) / Math.tan(fovDeg * Math.PI / 360) * h / 2);
    const g = Math.round(gap);
    if (g !== this.lastCross) { this.el.cross.style.setProperty('--gap', `${g}px`); this.lastCross = g; }
    this.el.cross.style.opacity = aim > 0.5 ? 0 : 1; // web-2.9: no crosshair in ADS on any gun (the sights are the aim point)
    this.crossHidden = aim > 0.5;
  }
  hitMarker(head, killed) {
    const c = this.el.hit;
    c.className = 'show' + (head ? ' head' : '') + (killed ? ' kill' : '');
    this.hitT = 0.18;
  }
  /** Small contextual prompt under the crosshair, e.g. "X  Open" near a door ('' hides it). */
  setPrompt(text) {
    if (this.promptText === text) return;
    this.promptText = text;
    const el = this.el.prompt; if (!el) return;
    if (text) { const [k, ...rest] = text.split('  '); el.innerHTML = `<b>${k}</b> ${rest.join(' ')}`; }
    el.classList.toggle('show', !!text);
  }
  /** web-2.9: heart = health fraction (fill drains from the top), flashes when hit, pulses below low_frac. */
  setHealth(frac, hit = false) {
    const f = Math.max(0, Math.min(1, frac)), fill = document.getElementById('heartFill'), el = document.getElementById('heart');
    if (!fill) return;
    fill.setAttribute('y', String(29 * (1 - f))); fill.setAttribute('height', String(29 * f));
    document.getElementById('hpNum').textContent = Math.round(f * 100);
    el.classList.toggle('low', f > 0 && f <= (this.lowFrac ?? 0.3));
    if (hit) { el.classList.remove('hit'); void el.offsetWidth; el.classList.add('hit'); }
    this.health = f;
  }
  setDead(on) { document.getElementById('deathFade')?.classList.toggle('show', on); }
  toast(msg, s = 1.4) { this.el.toast.textContent = msg; this.el.toast.classList.add('show'); this.toastT = s; }
  setPad(text, ok) { this.el.pad.textContent = text; this.el.pad.classList.toggle('ok', !!ok); }
  update(dt) {
    if (this.hitT > 0) { this.hitT -= dt; if (this.hitT <= 0) this.el.hit.className = ''; }
    if (this.toastT > 0) { this.toastT -= dt; if (this.toastT <= 0) this.el.toast.classList.remove('show'); }
    this.frames++; this.fpsT += dt;
    if (this.fpsT >= 0.5) { this.el.fps.textContent = `${Math.round(this.frames / this.fpsT)} fps`; this.frames = 0; this.fpsT = 0; this.worst = 0; }
  }
}
