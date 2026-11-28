// Menu: live control bindings with press-to-bind remapping, sensitivity sliders, reset.
// Fully usable with the Xbox controller (D-pad / left stick move focus, A select, B back, X clear,
// left/right adjust sliders) and with touch. While open, gameplay input is paused (see main.js).
import { ACTIONS, BUTTON_NAMES, BUTTON_COUNT, MENU_BUTTON, SLIDERS } from './bindings.js';
import { BUILD } from './version.js';

const LISTEN_SECONDS = 8;

export class Menu {
  constructor({ root, settings, input, sfx, onToggle }) {
    Object.assign(this, { root, settings, input, sfx, onToggle });
    this.isOpen = false; this.listen = null; this.fi = 0; this.resetArmed = 0;
    this.prev = new Array(BUTTON_COUNT).fill(false);
    this.rep = {}; // direction repeat timers
    this.build();
    settings.onChange(() => this.refresh());
  }

  build() {
    const rows = ACTIONS.map(a => `
      <div class="row bind" data-nav data-action="${a.id}" tabindex="-1">
        <span class="lbl">${a.label}</span>
        <span class="alt">${a.key}</span>
        <b class="btn" data-binding></b>
        <button class="clr" data-clear title="Clear binding" aria-label="Clear ${a.label} binding">✕</button>
      </div>`).join('');
    const sliders = SLIDERS.map(sl => `
      <div class="row slider" data-nav data-key="${sl.key}" tabindex="-1">
        <span class="lbl">${sl.label}</span>
        <input type="range" min="${sl.min}" max="${sl.max}" step="${sl.step}">
        <span class="val"></span>
      </div>`).join('');
    this.root.innerHTML = `
      <div class="panel wide menu">
        <div class="mhead"><h2>Menu</h2><span class="ver">${BUILD}</span></div>
        <p class="navhint">🎮 D-pad / left stick: move · <b>A</b> select · <b>X</b> clear binding · <b>B</b> or <b>Menu</b>: back · ◀ ▶ adjust sliders &nbsp;|&nbsp; touch: tap a row to rebind it</p>
        <div class="mcols">
          <section>
            <h3>Controller bindings <small>(tap / A on a row, then press the new button)</small></h3>
            ${rows}
            <div class="row fixed"><span class="lbl">Menu</span><span class="alt">H / Esc</span><b class="btn">Menu</b><span class="lock">fixed</span></div>
            <div class="row fixed"><span class="lbl">Move / Look</span><span class="alt">WASD / mouse</span><b class="btn">L / R stick</b><span class="lock">fixed</span></div>
          </section>
          <section>
            <h3>Look &amp; aim</h3>
            ${sliders}
            <div class="row toggle" data-nav data-key="invertY" tabindex="-1"><span class="lbl">Invert look Y</span><b class="btn" data-invert></b></div>
            <p class="small">ADS speed = ADS multiplier ÷ zoom, so the 2x scope automatically turns slower than the iron sights. Saved on this device.</p>
            <h3>Keyboard &amp; touch</h3>
            <p class="small"><b>Keyboard:</b> WASD move · Shift sprint · mouse look (click to lock) · LMB fire · RMB aim · R reload · C crouch · Q/E lean · 1 scope · 2 suppressor · V inspect · H/Esc menu.<br>
            <b>Touch:</b> drag left side = move, right side = look; buttons FIRE (hold; drag to look), AIM, SPRINT, RELOAD, CROUCH, LEAN L/R, SCOPE, SUPP, 3RD, ☰ MENU.</p>
          </section>
        </div>
        <div id="mStatus" class="status"></div>
        <div class="mbtns">
          <button class="mbtn danger" data-nav id="mReset" tabindex="-1">Reset to defaults</button>
          <button class="mbtn" data-nav id="mResume" tabindex="-1">Resume</button>
        </div>
        <div id="bindModal" class="modal"><div class="box">
          <div class="mtitle">Press a controller button for<br><b id="bindName"></b></div>
          <div class="msub">Any button, trigger, stick click or D-pad. Menu button (or the buttons below) cancels · auto-cancel in <span id="bindCount"></span> s</div>
          <div class="mrow"><button class="mbtn" id="bindCancel">Cancel</button><button class="mbtn" id="bindClear">Clear binding</button></div>
        </div></div>
      </div>`;
    this.status = this.root.querySelector('#mStatus');
    this.modal = this.root.querySelector('#bindModal');
    this.navs = [...this.root.querySelectorAll('[data-nav]')];

    this.root.addEventListener('click', e => {
      const row = e.target.closest('[data-nav]');
      if (!row) return;
      this.focus(this.navs.indexOf(row), false);
      if (e.target.closest('[data-clear]')) { e.stopPropagation(); this.clearAction(row.dataset.action); return; }
      if (e.target.matches('input[type=range]')) return;
      this.activate(row);
    });
    for (const sl of this.root.querySelectorAll('.slider input')) {
      sl.addEventListener('input', () => { this.settings.set(sl.closest('.slider').dataset.key, +sl.value); });
    }
    this.root.querySelector('#bindCancel').addEventListener('click', e => { e.stopPropagation(); this.cancelListen(); });
    this.root.querySelector('#bindClear').addEventListener('click', e => { e.stopPropagation(); if (this.listen) { this.clearAction(this.listen.action); this.cancelListen(); } });
    this.refresh();
  }

  refresh() {
    const S = this.settings;
    for (const row of this.root.querySelectorAll('.bind')) {
      const b = S.bindings[row.dataset.action];
      const el = row.querySelector('[data-binding]');
      el.textContent = b == null ? 'unbound' : BUTTON_NAMES[b];
      el.classList.toggle('unbound', b == null);
    }
    for (const row of this.root.querySelectorAll('.slider')) {
      const k = row.dataset.key, inp = row.querySelector('input');
      if (document.activeElement !== inp) inp.value = S[k];
      row.querySelector('.val').textContent = `${(+S[k]).toFixed(2)}x`;
    }
    this.root.querySelector('[data-invert]').textContent = S.invertY ? 'ON' : 'OFF';
  }

  say(msg) { this.status.textContent = msg; }

  focus(i, scroll = true) {
    this.fi = Math.max(0, Math.min(this.navs.length - 1, i));
    this.navs.forEach((n, k) => n.classList.toggle('focus', k === this.fi));
    if (scroll) this.navs[this.fi].scrollIntoView({ block: 'nearest' });
  }

  open(padDown) {
    if (this.isOpen) return;
    this.isOpen = true; this.root.classList.add('show');
    this.prev = padDown ? [...padDown] : new Array(BUTTON_COUNT).fill(false);
    this.rep = {}; this.resetArmed = 0;
    this.refresh(); this.focus(0); this.say('');
    this.onToggle?.(true);
  }
  close() {
    if (!this.isOpen) return;
    this.cancelListen(true);
    this.isOpen = false; this.root.classList.remove('show');
    this.onToggle?.(false);
  }
  toggle(padDown) { this.isOpen ? this.close() : this.open(padDown); }

  get listening() { return !!this.listen; }
  startListen(actionId) {
    const a = ACTIONS.find(x => x.id === actionId);
    this.listen = { action: actionId, t: LISTEN_SECONDS };
    this.root.querySelector('#bindName').textContent = a.label;
    this.root.querySelector('#bindCount').textContent = LISTEN_SECONDS;
    this.modal.classList.add('show');
    this.sfx.ui();
  }
  cancelListen(silent) {
    if (!this.listen) return;
    this.listen = null; this.modal.classList.remove('show');
    if (!silent) this.say('Rebind cancelled.');
  }
  clearAction(actionId) {
    this.settings.clear(actionId);
    this.say(`${ACTIONS.find(a => a.id === actionId).label}: binding cleared.`);
    this.sfx.ui();
  }

  bindTo(button) {
    const a = ACTIONS.find(x => x.id === this.listen.action);
    const res = this.settings.bind(a.id, button);
    this.listen = null; this.modal.classList.remove('show');
    if (res.other) {
      const now = res.otherNow == null ? 'unbound' : BUTTON_NAMES[res.otherNow];
      this.say(`${a.label} → ${BUTTON_NAMES[button]}. Conflict: ${res.other.label} ${res.otherNow == null ? 'is now unbound' : 'swapped to ' + now}.`);
    } else this.say(`${a.label} → ${BUTTON_NAMES[button]}.`);
    this.sfx.ui();
  }

  activate(row) {
    if (row.dataset.action) this.startListen(row.dataset.action);
    else if (row.dataset.key === 'invertY') this.settings.set('invertY', !this.settings.invertY);
    else if (row.id === 'mResume') this.close();
    else if (row.id === 'mReset') {
      if (this.resetArmed > 0) { this.settings.resetAll(); this.resetArmed = 0; row.textContent = 'Reset to defaults'; this.say('Everything reset to defaults.'); this.sfx.ui(); }
      else { this.resetArmed = 3; row.textContent = 'Press again to confirm'; this.say('Reset bindings, sensitivity and invert to defaults?'); }
    }
  }

  adjust(row, dir) {
    const sl = SLIDERS.find(s => s.key === row.dataset.key);
    if (!sl) return;
    const v = Math.min(sl.max, Math.max(sl.min, Math.round((this.settings[sl.key] + dir * sl.step) / sl.step) * sl.step));
    this.settings.set(sl.key, +v.toFixed(2));
  }

  /** Called every frame while the menu is open with the gamepad snapshot (or null). */
  update(dt, pad) {
    if (this.resetArmed > 0) {
      this.resetArmed -= dt;
      if (this.resetArmed <= 0) { const r = this.root.querySelector('#mReset'); r.textContent = 'Reset to defaults'; }
    }
    if (!pad) return;
    const strong = pad.strong, prev = this.prev;
    const edge = i => strong[i] && !prev[i];

    if (this.listen) {
      this.listen.t -= dt;
      this.root.querySelector('#bindCount').textContent = Math.max(0, Math.ceil(this.listen.t));
      if (this.listen.t <= 0) this.cancelListen();
      else for (let i = 0; i < BUTTON_COUNT; i++) {
        if (!edge(i) || i === MENU_BUTTON) continue;
        this.bindTo(i); break;
      }
      this.prev = [...strong]; return;
    }

    const dirs = {
      up: strong[12] || pad.ly < -0.6, down: strong[13] || pad.ly > 0.6,
      left: strong[14] || pad.lx < -0.6, right: strong[15] || pad.lx > 0.6,
    };
    const fire = {};
    for (const [d, on] of Object.entries(dirs)) {
      if (!on) { this.rep[d] = null; continue; }
      if (this.rep[d] == null) { this.rep[d] = 0.4; fire[d] = true; }
      else { this.rep[d] -= dt; if (this.rep[d] <= 0) { this.rep[d] = 0.09; fire[d] = true; } }
    }
    const cur = this.navs[this.fi];
    if (fire.down) this.focus(this.fi + 1);
    if (fire.up) this.focus(this.fi - 1);
    if (fire.left && cur.classList.contains('slider')) this.adjust(cur, -1);
    if (fire.right && cur.classList.contains('slider')) this.adjust(cur, 1);
    if (edge(0)) this.activate(cur);                                   // A
    if (edge(2) && cur.dataset.action) this.clearAction(cur.dataset.action); // X
    if (edge(1)) this.close();                                         // B
    this.prev = [...strong];
  }
}
