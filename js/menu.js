// Menu: live control bindings with press-to-bind remapping, sensitivity sliders, reset.
// Fully usable with the Xbox controller (D-pad / left stick move focus, A select, B back, X clear,
// left/right adjust sliders) and with touch. While open, gameplay input is paused (see main.js).
import { ACTIONS, BUTTON_NAMES, BUTTON_COUNT, MENU_BUTTON, SLIDERS, TOGGLES, MODEABLE, CONTEXT_ACTIONS } from './bindings.js';
import { BUILD } from './version.js';

const LISTEN_SECONDS = 8;

export class Menu {
  constructor({ root, settings, input, sfx, onToggle, onCommand }) {
    Object.assign(this, { root, settings, input, sfx, onToggle, onCommand });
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
        ${MODEABLE.includes(a.id) ? '<b class="mode" data-mode title="Hold or Toggle">HOLD</b>' : `<b class="mode fixed">${a.mode === 'hold' ? 'HOLD' : 'TAP'}</b>`}
        <b class="btn" data-binding></b>
        <button class="clr" data-clear title="Clear binding" aria-label="Clear ${a.label} binding">✕</button>
      </div>`).join('');
    const sliderRow = sl => `
      <div class="row slider" data-nav data-key="${sl.key}" tabindex="-1">
        <span class="lbl">${sl.label}</span>
        <input type="range" min="${sl.min}" max="${sl.max}" step="${sl.step}">
        <span class="val"></span>
      </div>`;
    const sliders = SLIDERS.filter(sl => !sl.section).map(sliderRow).join('');
    const paperSliders = SLIDERS.filter(sl => sl.section === 'paper').map(sliderRow).join('');
    const cmdRow = (cmd, label, extra = '') => `<div class="row cmd" data-nav data-cmd="${cmd}" tabindex="-1"><span class="lbl">${label}</span>${extra}<b class="btn">${cmd === 'clearHoles' ? '<span data-holekey></span>' : 'A / tap'}</b></div>`;
    const toggleRow = t => `
      <div class="row toggle" data-nav data-key="${t.key}" tabindex="-1"><span class="lbl">${t.label}</span><b class="btn" data-tval></b></div>`;
    this.root.innerHTML = `
      <div class="panel wide menu">
        <div class="mhead"><h2>Menu</h2><span class="ver">${BUILD}</span></div>
        <p class="navhint">🎮 D-pad / left stick: move · <b>A</b> select · <b>X</b> clear binding · <b>B</b> or <b>Menu</b>: back · ◀ ▶ adjust sliders / hold-toggle &nbsp;|&nbsp; touch: tap a row to rebind it</p>
        <div class="mcols">
          <section>
            <h3>Controller bindings <small>(A / tap row = rebind · ◀ ▶ or tap HOLD/TOGGLE chip = hold vs toggle)</small></h3>
            ${rows}
            <div class="row fixed"><span class="lbl">Menu</span><span class="alt">H / Esc</span><b class="btn">Menu</b><span class="lock">fixed</span></div>
            <div class="row fixed"><span class="lbl">Move / Look</span><span class="alt">WASD / mouse</span><b class="btn">L / R stick</b><span class="lock">fixed</span></div>
            <h3>Context button <small>(one button, two jobs: depends on whether you are aiming)</small></h3>
            <div class="row ctx" data-nav data-ctx="on" tabindex="-1"><span class="lbl">Context button</span><b class="btn" data-cval></b></div>
            <div class="row ctx" data-nav data-ctx="button" tabindex="-1"><span class="lbl">Button <small>(A / tap = press a new one)</small></span><b class="btn" data-cval></b></div>
            <div class="row ctx" data-nav data-ctx="hip" tabindex="-1"><span class="lbl">When not aiming</span><span class="cyc">◀</span><b class="btn" data-cval></b><span class="cyc">▶</span></div>
            <div class="row ctx" data-nav data-ctx="ads" tabindex="-1"><span class="lbl">When aiming (ADS)</span><span class="cyc">◀</span><b class="btn" data-cval></b><span class="cyc">▶</span></div>
            <p class="small">The action is picked when you press and lasts until you release. Its Hold/Toggle setting above still applies. Entering ADS always stops sprint.</p>
          </section>
          <section>
            <h3>Look &amp; aim</h3>
            ${sliders}
            ${TOGGLES.filter(t => t.section === 'opt').map(toggleRow).join('')}
            <h3>Attachments <small>(only switched here)</small></h3>
            ${TOGGLES.filter(t => t.section === 'att').map(toggleRow).join('')}
            <p class="small">ADS speed = ADS multiplier ÷ zoom, so the 2x scope automatically turns slower than the iron sights. Saved on this device.</p>
            <h3>Paper targets <small>(◀ ▶ = 1 m · saved on this device)</small></h3>
            ${paperSliders}
            ${cmdRow('clearHoles', 'Clear paper holes')}
            ${cmdRow('resetPaper', 'Reset paper distances (10 / 25 / 50 m)')}
            <h3>House</h3>
            ${cmdRow('repairHouse', 'Rebuild broken house walls')}
            <p class="small"><b>Ballistics:</b> every round is a real projectile (880 m/s, gravity, light drag; ~70 ms to 60 m). Irons and scope are zeroed at <b>50 m</b>: up close the round lands below the dot by the sight height (irons ~6 cm, scope ~10 cm at 7 m), dead on at 50 m, ~1–2 cm high at 60 m. <b>Range:</b> white lines + signs mark every target distance; the Texas star (20 m, left of center) spins as plates fall off. <b>Paper targets</b> (right lane) keep every hole: set each distance (5–100 m) below; Y / K clears holes. <b>House</b> (far left): walk in through the front door; every wall panel breaks after a few rounds (glass after one). Rebuild it below.</p>
            <h3>Keyboard &amp; touch</h3>
            <p class="small"><b>Controller (defaults):</b> RT fire · LT aim · <b>LS click = sprint, or lean left while aiming</b> · RS click lean right · LB sprint · B crouch · X reload · View inspect · Y clear paper holes · Menu = this menu. Letting go of aim cancels a lean (option above).<br>
            <b>Keyboard:</b> WASD move · Shift sprint · mouse look (click to lock) · LMB fire · RMB aim · R reload · C crouch · Q/E lean · V inspect · K clear paper holes · H/Esc menu. Hold/Toggle applies to keys, mouse and controller.<br>
            <b>Touch:</b> drag left side = move, right side = look; buttons FIRE (hold; drag to look), RELOAD and 3RD (taps); AIM, SPRINT, CROUCH, LEAN L/R and ☰ MENU. On touch, AIM/SPRINT/CROUCH/LEAN are always on-screen toggles. Scope and suppressor are in this menu.</p>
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
      if (row.dataset.ctx && e.target.closest('.cyc')) { e.stopPropagation(); this.cycleCtx(row.dataset.ctx, e.target.textContent === '◀' ? -1 : 1); return; }
      if (e.target.closest('[data-mode]')) { e.stopPropagation(); this.flipMode(row.dataset.action); return; }
      if (e.target.closest('[data-clear]')) { e.stopPropagation(); this.clearAction(row.dataset.action); return; }
      if (e.target.matches('input[type=range]')) return;
      this.activate(row);
    });
    for (const sl of this.root.querySelectorAll('.slider input')) {
      sl.addEventListener('input', () => { this.settings.set(sl.closest('.slider').dataset.key, +sl.value); });
    }
    this.root.querySelector('#bindCancel').addEventListener('click', e => { e.stopPropagation(); this.cancelListen(); });
    this.root.querySelector('#bindClear').addEventListener('click', e => {
      e.stopPropagation();
      if (!this.listen) return;
      if (this.listen.action === '@ctx') { this.cancelListen(true); this.setCtx({ on: false }); } else { this.clearAction(this.listen.action); this.cancelListen(); }
    });
    this.refresh();
  }

  refresh() {
    const S = this.settings;
    const C = S.context, cName = BUTTON_NAMES[C.button];
    for (const row of this.root.querySelectorAll('.bind')) {
      const id = row.dataset.action, b = S.bindings[id];
      const el = row.querySelector('[data-binding]');
      // show where the context button also triggers this action
      const via = C.on ? [C.hip === id && 'not aiming', C.ads === id && 'aiming'].filter(Boolean) : [];
      const ctx = via.length ? `${cName} (${via.length === 2 ? 'always' : via[0]})` : '';
      el.textContent = b == null ? (ctx || 'unbound') : (ctx ? `${BUTTON_NAMES[b]} + ${ctx}` : BUTTON_NAMES[b]);
      el.classList.toggle('unbound', b == null && !ctx);
    }
    const lab = id => ACTIONS.find(a => a.id === id).label;
    for (const row of this.root.querySelectorAll('.row.ctx')) {
      const k = row.dataset.ctx, el = row.querySelector('[data-cval]');
      el.textContent = k === 'on' ? (C.on ? 'ON' : 'OFF') : k === 'button' ? cName : lab(C[k]);
      el.classList.toggle('unbound', !C.on);
      row.classList.toggle('dim', !C.on && k !== 'on');
    }
    for (const row of this.root.querySelectorAll('.slider')) {
      const k = row.dataset.key, inp = row.querySelector('input');
      if (document.activeElement !== inp) inp.value = S[k];
      const sl = SLIDERS.find(x => x.key === k);
      row.querySelector('.val').textContent = sl.unit ? `${Math.round(S[k])} ${sl.unit}` : `${(+S[k]).toFixed(2)}x`;
    }
    for (const row of this.root.querySelectorAll('.bind')) {
      const chip = row.querySelector('[data-mode]');
      if (chip) { const m = S.modes[row.dataset.action]; chip.textContent = m === 'toggle' ? 'TOGGLE' : 'HOLD'; chip.classList.toggle('tg', m === 'toggle'); }
    }
    for (const el of this.root.querySelectorAll('[data-holekey]')) el.textContent = `${S.label('clearHoles')} / K`;
    for (const row of this.root.querySelectorAll('.row.toggle')) {
      const on = !!S[row.dataset.key], b = row.querySelector('[data-tval]');
      b.textContent = on ? 'ON' : 'OFF'; b.classList.toggle('unbound', !on);
    }
  }

  flipMode(actionId) {
    if (!MODEABLE.includes(actionId)) return;
    const m = this.settings.modes[actionId] === 'hold' ? 'toggle' : 'hold';
    this.settings.setMode(actionId, m);
    this.say(`${ACTIONS.find(a => a.id === actionId).label}: ${m === 'toggle' ? 'Toggle (press to switch on/off)' : 'Hold (active while held)'}.`);
    this.sfx.ui();
  }

  say(msg) { this.status.textContent = msg; }

  cycleCtx(key, dir) {
    const C = this.settings.context;
    if (key === 'on') { this.setCtx({ on: !C.on }); return; }
    if (key !== 'hip' && key !== 'ads') return;
    const i = CONTEXT_ACTIONS.indexOf(C[key]);
    const next = CONTEXT_ACTIONS[(i + dir + CONTEXT_ACTIONS.length) % CONTEXT_ACTIONS.length];
    this.setCtx({ [key]: next });
  }
  setCtx(patch) {
    const res = this.settings.setContext(patch);
    this.input.resetLatches?.();
    const C = this.settings.context, lab = id => ACTIONS.find(a => a.id === id).label;
    let msg = C.on ? `Context button ${BUTTON_NAMES[C.button]}: ${lab(C.hip)} when not aiming, ${lab(C.ads)} while aiming.` : 'Context button off: that button is free to bind.';
    if (res.freed) msg += ` ${res.freed.label} was on ${BUTTON_NAMES[C.button]} and is now unbound.`;
    this.say(msg); this.sfx.ui();
  }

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
    const a = actionId === '@ctx' ? { label: 'Context button' } : ACTIONS.find(x => x.id === actionId);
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
    if (this.listen.action === '@ctx') {
      this.listen = null; this.modal.classList.remove('show');
      this.setCtx({ button, on: true });
      return;
    }
    const a = ACTIONS.find(x => x.id === this.listen.action);
    const res = this.settings.bind(a.id, button);
    this.listen = null; this.modal.classList.remove('show');
    if (res.rejected === 'context') {
      this.say(`${BUTTON_NAMES[button]} is the context button. Pick another button, or change/turn off the context button below.`);
      this.sfx.ui(); return;
    }
    if (res.other) {
      const now = res.otherNow == null ? 'unbound' : BUTTON_NAMES[res.otherNow];
      this.say(`${a.label} → ${BUTTON_NAMES[button]}. Conflict: ${res.other.label} ${res.otherNow == null ? 'is now unbound' : 'swapped to ' + now}.`);
    } else this.say(`${a.label} → ${BUTTON_NAMES[button]}.`);
    this.sfx.ui();
  }

  activate(row) {
    if (row.dataset.action) this.startListen(row.dataset.action);
    else if (row.dataset.ctx === 'button') this.startListen('@ctx');
    else if (row.dataset.ctx) this.cycleCtx(row.dataset.ctx, 1);
    else if (row.classList.contains('toggle')) this.settings.set(row.dataset.key, !this.settings[row.dataset.key]);
    else if (row.dataset.cmd) {
      const c = row.dataset.cmd;
      if (c === 'resetPaper') { this.settings.resetPaper(); this.say('Paper targets back at 10 / 25 / 50 m.'); }
      else { this.onCommand?.(c); this.say(c === 'clearHoles' ? 'All paper holes cleared.' : 'Every broken house panel is rebuilt.'); }
      this.sfx.ui();
    }
    else if (row.id === 'mResume') this.close();
    else if (row.id === 'mReset') {
      if (this.resetArmed > 0) { this.settings.resetAll(); this.input.resetLatches(); this.resetArmed = 0; row.textContent = 'Reset to defaults'; this.say('Everything reset to defaults.'); this.sfx.ui(); }
      else { this.resetArmed = 3; row.textContent = 'Press again to confirm'; this.say('Reset bindings, hold/toggle, context button, sensitivity and options to defaults?'); }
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
    if ((fire.left || fire.right) && cur.classList.contains('slider')) this.adjust(cur, fire.right ? 1 : -1);
    else if ((fire.left || fire.right) && cur.dataset.ctx && cur.dataset.ctx !== 'button') { if (!this.rep.modeLock) this.cycleCtx(cur.dataset.ctx, fire.right ? 1 : -1); }
    else if ((fire.left || fire.right) && cur.dataset.action && fire.edgeOnly !== false) {
      if (!this.rep.modeLock) { this.flipMode(cur.dataset.action); }
    }
    this.rep.modeLock = dirs.left || dirs.right;   // one flip per press (no auto-repeat) on hold/toggle
    if (edge(0)) this.activate(cur);                                   // A
    if (edge(2) && cur.dataset.action) this.clearAction(cur.dataset.action); // X
    if (edge(1)) this.close();                                         // B
    this.prev = [...strong];
  }
}
