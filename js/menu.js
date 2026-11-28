// Menu (web-2.5): the same look as before, organised in tabs - Controls, Sensitivity, Attachments, Range, World,
// Audio, Help. Fully usable with the Xbox controller: LB / RB switch tabs anywhere (or D-pad left/right on the tab
// bar), D-pad / left stick move focus, A select, B back, X clear a binding, Y cycle a binding's gesture
// (press / tap / hold), left/right adjust sliders or flip hold/toggle. Touch: tap tabs, rows and chips.
// While open, gameplay input is paused (see main.js).
import { ACTIONS, BUTTON_NAMES, BUTTON_COUNT, MENU_BUTTON, SLIDERS, TOGGLES, MODEABLE, CONTEXT_ACTIONS, GESTURES, GESTURE_LABEL } from './bindings.js';
import { BUILD } from './version.js';
import { SLOT_LABEL } from './weapon.js';

const LISTEN_SECONDS = 8;
export const TABS = [
  { id: 'controls', label: 'Controls' },
  { id: 'sens', label: 'Sensitivity' },
  { id: 'att', label: 'Attachments' },
  { id: 'range', label: 'Range / Targets' },
  { id: 'world', label: 'World' },
  { id: 'audio', label: 'Audio' },
  { id: 'help', label: 'Help' },
];
const UNIT = { '%': v => `${Math.round(v)}%`, ms: v => `${Math.round(v)} ms`, m: v => `${Math.round(v)} m` };

export class Menu {
  constructor({ root, settings, input, sfx, onToggle, onCommand, stats, weapon }) {
    Object.assign(this, { root, settings, input, sfx, onToggle, onCommand, stats, weapon });
    this.picker = null; // web-2.8: ammo-crate picker mode (openPicker)
    this.isOpen = false; this.listen = null; this.fi = 0; this.resetArmed = 0; this.tab = 'controls';
    this.prev = new Array(BUTTON_COUNT).fill(false);
    this.rep = {}; // direction repeat timers
    this.build();
    settings.onChange(() => this.refresh());
  }

  build() {
    const row = a => `
      <div class="row bind" data-nav data-action="${a.id}" tabindex="-1">
        <span class="lbl">${a.label}${a.note ? `<small><br>${a.note}</small>` : ''}</span>
        <span class="alt">${a.key}</span>
        ${MODEABLE.includes(a.id) ? '<b class="mode" data-mode title="Hold or Toggle">HOLD</b>' : `<b class="mode fixed">${a.mode === 'hold' ? 'HOLD' : 'ONE-SHOT'}</b>`}
        ${a.pressOnly ? '<b class="gest fixed">PRESS</b>' : '<b class="gest" data-gest title="Gesture: press / tap / hold (Y or tap)">PRESS</b>'}
        <b class="btn" data-binding></b>
        <button class="clr" data-clear title="Clear binding" aria-label="Clear ${a.label} binding">✕</button>
      </div>`;
    const rows = ACTIONS.filter(a => !a.group).map(row).join('');
    const vrows = ACTIONS.filter(a => a.group === 'vehicle').map(row).join(''); // web-2.7
    const sliderRow = sl => `
      <div class="row slider" data-nav data-key="${sl.key}" tabindex="-1">
        <span class="lbl">${sl.label}</span>
        <input type="range" min="${sl.min}" max="${sl.max}" step="${sl.step}">
        <span class="val"></span>
      </div>`;
    const sl = sec => SLIDERS.filter(x => (x.section || 'look') === sec).map(sliderRow).join('');
    const cmdRow = (cmd, label) => `<div class="row cmd" data-nav data-cmd="${cmd}" tabindex="-1"><span class="lbl">${label}</span><b class="btn">${cmd === 'clearHoles' ? '<span data-holekey></span>' : 'A / tap'}</b></div>`;
    const toggleRow = t => `
      <div class="row toggle" data-nav data-key="${t.key}" tabindex="-1"><span class="lbl">${t.label}</span><b class="btn" data-tval></b></div>`;
    const page = (id, html) => `<div class="page" data-page="${id}">${html}</div>`;
    this.root.innerHTML = `
      <div class="panel wide menu">
        <div class="mhead"><h2>Menu</h2><span class="ver">${BUILD}</span></div>
        <div class="tabs row" data-nav data-tabs tabindex="-1">
          <span class="tabkey">LB</span>
          ${TABS.map(t => `<button class="tab" data-tab="${t.id}" tabindex="-1">${t.label}</button>`).join('')}
          <span class="tabkey">RB</span>
        </div>
        <p class="navhint">🎮 <b>LB / RB</b> tabs · D-pad / left stick: move · <b>A</b> select · <b>X</b> clear binding · <b>Y</b> press/tap/hold · <b>B</b> or <b>Menu</b>: back · ◀ ▶ adjust &nbsp;|&nbsp; touch: tap a tab, a row, or a chip</p>
        <p class="navhint pickhint">🎮 D-pad / left stick: move · <b>A</b> pick · <b>B</b> cancel &nbsp;|&nbsp; ⌨ arrows or W/S, <b>Enter</b>, number keys, <b>Esc</b> &nbsp;|&nbsp; touch: tap a row</p>
        ${page('controls', `
          <div class="mcols"><section>
            <h3>Controller bindings <small>(A / tap row = rebind · Y / tap gesture chip = press → tap → hold · ◀ ▶ = hold vs toggle)</small></h3>
            ${rows}
            <div class="row fixed"><span class="lbl">Menu</span><span class="alt">H / Esc</span><b class="btn">Menu</b><span class="lock">fixed</span></div>
            <div class="row fixed"><span class="lbl">Move / Look</span><span class="alt">WASD / mouse</span><b class="btn">L / R stick</b><span class="lock">fixed</span></div>
            <h3 data-vehicle-section>Vehicle <small>(only while driving, so these may reuse on-foot buttons · get in with the context / use button: X tap or F)</small></h3>
            ${vrows}
            <div class="row fixed"><span class="lbl">Steer / Look around</span><span class="alt">A D / mouse</span><b class="btn">L / R stick</b><span class="lock">fixed</span></div>
          </section><section>
            <h3>Tap vs hold</h3>
            ${sl('controls')}
            <p class="small"><b>PRESS</b> acts the moment the button goes down. <b>TAP</b> = a press shorter than the hold threshold; <b>HOLD</b> = keep it down past the threshold. One button can carry a TAP and a HOLD action (default: <b>X tap = open/close a door you face, otherwise reload · X hold = reload</b>). A tap that shares its button with a hold acts when you let go; otherwise it acts on press.</p>
            <h3>Context button <small>(one button, two jobs: depends on whether you are aiming)</small></h3>
            <div class="row ctx" data-nav data-ctx="on" tabindex="-1"><span class="lbl">Context button</span><b class="btn" data-cval></b></div>
            <div class="row ctx" data-nav data-ctx="button" tabindex="-1"><span class="lbl">Button <small>(A / tap = press a new one)</small></span><b class="btn" data-cval></b></div>
            <div class="row ctx" data-nav data-ctx="hip" tabindex="-1"><span class="lbl">When not aiming</span><span class="cyc">◀</span><b class="btn" data-cval></b><span class="cyc">▶</span></div>
            <div class="row ctx" data-nav data-ctx="ads" tabindex="-1"><span class="lbl">When aiming (ADS)</span><span class="cyc">◀</span><b class="btn" data-cval></b><span class="cyc">▶</span></div>
            <p class="small">The context action is picked when you press and lasts until you release. Its Hold/Toggle setting still applies. Entering ADS always stops sprint.</p>
          </section></div>`)}
        ${page('sens', `
          <h3>Look &amp; aim</h3>
          ${sl('look')}
          ${TOGGLES.filter(t => t.section === 'opt').map(toggleRow).join('')}
          <p class="small">ADS speed = ADS multiplier ÷ zoom, so the 2x scope automatically turns slower than the iron sights. Saved on this device.</p>`)}
        ${page('att', `
          <h3>Attachments <small data-attgun></small></h3>
          <div data-attrows></div>
          <p class="small">Only what fits the gun in your hands is listed (◀ ▶ or A / tap cycles; each gun keeps its own set). <b>2x scope</b> = 2x zoom + scope overlay · <b>Red dot</b> = 1.35x, its own dot in the window · <b>Suppressor</b> = quiet, no flash · <b>Compensator</b> = 40% less recoil and bloom · <b>Drum</b> = bigger magazine (50 rifle / 33 pistol), slower reload · <b>Flashlight</b> = a beam where you look (<span data-lightkey></span> or the switch here). The sniper's 4x scope is built in.</p>`)}
        ${page('pick', `
          <h3 data-picktitle>Ammo crate</h3>
          <div data-pickrows></div>
          <p class="small" data-picknote></p>`)}
        ${page('range', `
          <h3>Paper targets <small>(◀ ▶ = 1 m · saved on this device)</small></h3>
          ${sl('paper')}
          ${cmdRow('clearHoles', 'Clear paper holes')}
          ${cmdRow('resetPaper', 'Reset paper distances (10 / 25 / 50 m)')}
          <p class="small"><b>Ballistics:</b> every round is a real projectile (880 m/s, gravity, light drag). Irons and scope are zeroed at <b>50 m</b>: up close the round lands below the dot by the sight height (irons ~6 cm, scope ~10 cm at 7 m), dead on at 50 m, ~4 cm high at 100 m. White lines + signs mark the distances; the Texas star (20 m) spins as plates fall. <b>Pistol:</b> 375 m/s, semi-auto, 17 rounds, irons zeroed at <b>25 m</b>. Paper targets keep every hole (<span data-holekey></span> clears them); moving a target keeps its holes.</p>`)}
        ${page('world', `
          <h3>Building</h3>
          ${cmdRow('resetBuilding', 'Reset building damage <small>(every building: walls, glass, lights, doors closed)</small>')}
          ${cmdRow('resetTruck', 'Reset truck <small>(back to its parking spot: stuck / flipped)</small>')}
          <p class="small" data-wstats></p>
          <h3>Light</h3>
          ${sl('world')}
          <p class="small">The range starts at <b>dusk</b> so the house lamps matter. Every wall panel and window breaks; the lamp, the sconce and the fan light break with one round and their light goes out (the fan keeps turning). Door frames and the front door don't break; the door stops rounds. Walk up to the door and tap <b>X</b> (or F) to open / close it. The gas station store has the same door, an interior (counter, shelves, cooler, a ceiling light) and breakable block walls and windows - blow a truck-sized hole and you can drive through it. Walk up to the black pickup and tap <b>X</b> (or F) to drive it.</p>`)}
        ${page('audio', `
          <h3>Volume <small>(0 = mute · saved on this device)</small></h3>
          ${sl('audio')}
          ${cmdRow('resetAudio', 'Reset volumes')}
          <p class="small">Master scales everything. Gunfire + weapon = shots, reload, dry fire. Impacts + world = hit ticks, steel, glass, light bulbs, doors. Menu / UI = these clicks.</p>`)}
        ${page('help', `
          <h3>Controller (defaults)</h3>
          <p class="small">RT fire · LT aim · <b>LS click = sprint, or lean left while aiming</b> · RS click lean right · LB sprint · B crouch · <b>X tap = open/close a door you face, otherwise reload · X hold = reload</b> · View inspect · <b>Y switch rifle / pistol</b> · D-pad ↓ clear paper holes · Menu = this menu. Letting go of aim cancels a lean (Sensitivity tab).</p>
          <h3>Keyboard &amp; mouse</h3>
          <p class="small">WASD move · Shift sprint · mouse look (click to lock) · LMB fire · RMB aim · R reload · F open/close door · C crouch · Q/E lean · V inspect · <b>1 rifle · 2 pistol · mouse wheel switch</b> · K clear paper holes · H/Esc menu. Hold/Toggle applies to keys, mouse and controller.</p>
          <h3>Touch</h3>
          <p class="small">Drag left side = move, right side = look; FIRE (hold; drag to look), RELOAD (turns into OPEN / CLOSE next to a door), 3RD, PISTOL / RIFLE (switch weapon); AIM, SPRINT, CROUCH, LEAN L/R are on-screen toggles; ☰ MENU.</p>
          <h3>The range</h3>
          <p class="small">Steel plates, dummies, a Texas star, paper grid targets (5–100 m) and a breakable house on the far left at dusk. Shoot walls, windows and lights; walk in through the front door.</p>`)}
        <div id="mStatus" class="status"></div>
        <div class="mbtns">
          <button class="mbtn danger" data-nav id="mReset" tabindex="-1">Reset to defaults</button>
          <button class="mbtn" data-nav id="mResume" tabindex="-1">Resume</button>
        </div>
        <div id="bindModal" class="modal"><div class="box">
          <div class="mtitle">Press a controller button for<br><b id="bindName"></b></div>
          <div class="mcount"><span id="bindCount">8</span></div>
          <div class="mrow"><button class="mbtn" id="bindCancel">Cancel</button><button class="mbtn" id="bindClear">Clear binding</button></div>
        </div></div>
      </div>`;
    this.status = this.root.querySelector('#mStatus');
    this.modal = this.root.querySelector('#bindModal');
    this.allNavs = [...this.root.querySelectorAll('[data-nav]')];

    this.root.addEventListener('click', e => {
      const tab = e.target.closest('[data-tab]');
      if (tab) { e.stopPropagation(); this.setTab(tab.dataset.tab, false); this.sfx.ui(); return; }
      const row = e.target.closest('[data-nav]');
      if (!row) return;
      this.focus(this.navs.indexOf(row), false);
      if (row.dataset.ctx && e.target.closest('.cyc')) { e.stopPropagation(); this.cycleCtx(row.dataset.ctx, e.target.textContent === '◀' ? -1 : 1); return; }
      if (row.dataset.att && e.target.closest('.cyc')) { e.stopPropagation(); this.cycleAtt(row.dataset.att, e.target.textContent === '◀' ? -1 : 1); return; }
      if (e.target.closest('[data-mode]')) { e.stopPropagation(); this.flipMode(row.dataset.action); return; }
      if (e.target.closest('[data-gest]')) { e.stopPropagation(); this.cycleGesture(row.dataset.action); return; }
      if (e.target.closest('[data-clear]')) { e.stopPropagation(); this.clearAction(row.dataset.action); return; }
      if (e.target.matches('input[type=range]')) return;
      this.activate(row);
    });
    for (const s of this.root.querySelectorAll('.slider input')) {
      s.addEventListener('input', () => { this.settings.set(s.closest('.slider').dataset.key, +s.value); });
    }
    this.root.querySelector('#bindCancel').addEventListener('click', e => { e.stopPropagation(); this.cancelListen(); });
    this.root.querySelector('#bindClear').addEventListener('click', e => {
      e.stopPropagation();
      if (!this.listen) return;
      if (this.listen.action === '@ctx') { this.cancelListen(true); this.setCtx({ on: false }); } else { this.clearAction(this.listen.action); this.cancelListen(); }
    });
    this.setTab(this.tab, false);
    this.refresh();
  }

  /** Show one tab; the controller focus list becomes: tab bar, that page's rows, Reset, Resume. */
  setTab(id, focusFirstRow = true) {
    if (this.picker && id !== 'pick') return;
    this.tab = id;
    for (const p of this.root.querySelectorAll('.page')) p.classList.toggle('show', p.dataset.page === id);
    for (const t of this.root.querySelectorAll('.tab')) t.classList.toggle('on', t.dataset.tab === id);
    this.navs = this.allNavs.filter(n => (!n.closest('.page') || n.closest('.page').dataset.page === id) && !(this.picker && (n.dataset.tabs !== undefined || n.id === 'mReset')));
    this.focus(focusFirstRow && this.navs.length > 3 ? 1 : 0, true);
    this.refresh();
  }
  stepTab(dir) {
    if (this.picker) return;
    const i = TABS.findIndex(t => t.id === this.tab);
    const onBar = this.navs[this.fi]?.dataset.tabs !== undefined;
    this.setTab(TABS[(i + dir + TABS.length) % TABS.length].id, !onBar);
    this.sfx.ui();
  }

  refresh() {
    const S = this.settings;
    const C = S.context, cName = BUTTON_NAMES[C.button];
    for (const row of this.root.querySelectorAll('.bind')) {
      const id = row.dataset.action, v = S.bindings[id];
      const el = row.querySelector('[data-binding]');
      const via = C.on ? [C.hip === id && 'not aiming', C.ads === id && 'aiming'].filter(Boolean) : [];
      const ctx = via.length ? `${cName} (${via.length === 2 ? 'always' : via[0]})` : '';
      el.textContent = !v ? (ctx || 'unbound') : (ctx ? `${BUTTON_NAMES[v.b]} + ${ctx}` : BUTTON_NAMES[v.b]);
      el.classList.toggle('unbound', !v && !ctx);
      const g = row.querySelector('[data-gest]');
      if (g) { g.textContent = v ? GESTURE_LABEL[v.g] : '—'; g.classList.toggle('tap', v?.g === 'tap'); g.classList.toggle('hold', v?.g === 'hold'); }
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
      row.querySelector('.val').textContent = sl.unit ? (UNIT[sl.unit] || (v => `${Math.round(v)} ${sl.unit}`))(S[k]) + (sl.unit === '%' && S[k] <= 0 && sl.section === 'audio' ? ' (mute)' : '') : `${(+S[k]).toFixed(2)}x`;
    }
    for (const row of this.root.querySelectorAll('.bind')) {
      const chip = row.querySelector('[data-mode]');
      if (chip) { const m = S.modes[row.dataset.action]; chip.textContent = m === 'toggle' ? 'TOGGLE' : 'HOLD'; chip.classList.toggle('tg', m === 'toggle'); }
    }
    for (const el of this.root.querySelectorAll('[data-holekey]')) el.textContent = `${S.label('clearHoles', true)} / K`;
    for (const row of this.root.querySelectorAll('.row.toggle')) {
      const on = !!S[row.dataset.key], b = row.querySelector('[data-tval]');
      b.textContent = on ? 'ON' : 'OFF'; b.classList.toggle('unbound', !on);
    }
    const ws = this.root.querySelector('[data-wstats]');
    if (ws && this.stats) ws.textContent = this.stats();
    const W = this.weapon, gun = W && (W.pending || W.active);
    for (const row of this.root.querySelectorAll('.row.attrow')) {
      const id = S.getAtt(gun, row.dataset.att), el = row.querySelector('[data-aval]');
      el.textContent = id && W.attDefs[id] ? W.attDefs[id].label : 'None'; el.classList.toggle('unbound', !id);
    }
    for (const el of this.root.querySelectorAll('[data-lightkey]')) el.textContent = `${S.label('flashlight')} / L`;
  }

  /** web-2.8: Attachments page = one row per slot of the gun in your hands with what fits it (+ the flashlight switch). */
  buildAtt() {
    const W = this.weapon, box = this.root.querySelector('[data-attrows]');
    if (!W || !box) return;
    const gun = W.pending || W.active, g = W.guns[gun];
    this.root.querySelector('[data-attgun]').textContent = `(${g.label} · ${gun === W.slots[0] ? 'slot 1' : 'slot 2'})`;
    const rows = [];
    if (g.def.sight?.type === 'scope') rows.push(`<div class="row note"><span class="lbl">Optic</span><b class="btn">4x scope (built in)</b></div>`);
    for (const slot of ['optic', 'muzzle', 'mag', 'light']) {
      if (!W.options(gun, slot).length) continue;
      rows.push(`<div class="row attrow" data-nav data-att="${slot}" tabindex="-1"><span class="lbl">${SLOT_LABEL[slot]} <small>(${W.options(gun, slot).map(a => W.attDefs[a].label).join(' / ')})</small></span><span class="cyc">◀</span><b class="btn" data-aval></b><span class="cyc">▶</span></div>`);
    }
    if (W.options(gun, 'light').length) rows.push(`<div class="row toggle" data-nav data-key="lightOn" tabindex="-1"><span class="lbl">Flashlight on</span><b class="btn" data-tval></b></div>`);
    if (!rows.length) rows.push('<p class="small">Nothing fits this gun.</p>');
    box.innerHTML = rows.join('');
    this.allNavs = [...this.root.querySelectorAll('[data-nav]')];
  }
  cycleAtt(slot, dir) {
    const W = this.weapon, gun = W.pending || W.active;
    const opts = [null, ...W.options(gun, slot)];
    const i = Math.max(0, opts.indexOf(this.settings.getAtt(gun, slot)));
    const next = opts[(i + dir + opts.length) % opts.length];
    this.settings.setAtt(gun, slot, next);
    this.say(`${W.guns[gun].label}: ${SLOT_LABEL[slot]} = ${next ? W.attDefs[next].label : 'none'}.`);
    this.sfx.ui();
  }

  /**
   * web-2.8: picker mode (ammo crate): the menu shows one list of choices instead of the tabs; controller (D-pad /
   * stick + A, B = cancel), touch (tap a row) and keyboard (arrows / W S + Enter, Esc = cancel, number keys) all work.
   * opts: { title, note, items: [{ id, label, note }], onPick(id), onClose() }
   */
  openPicker(opts, padDown) {
    this.picker = opts;
    this.root.querySelector('[data-picktitle]').textContent = opts.title;
    this.root.querySelector('[data-picknote]').innerHTML = opts.note || '';
    this.root.querySelector('[data-pickrows]').innerHTML = opts.items.map((it, i) => `<div class="row pick" data-nav data-pick="${it.id}" tabindex="-1"><span class="lbl"><b class="num">${i + 1}</b> ${it.label}${it.note ? ` <small>${it.note}</small>` : ''}</span><b class="btn">${it.tag || 'A / tap'}</b></div>`).join('');
    this.root.querySelector('#mResume').textContent = 'Cancel';
    this.root.classList.add('picker');
    this.allNavs = [...this.root.querySelectorAll('[data-nav]')];
    this.prevTab = this.tab;
    if (this.isOpen) { this.setTab('pick', false); this.focus(0); }
    else { this.tab = 'pick'; this.open(padDown); this.focus(0); }
  }
  pick(id) {
    const p = this.picker; if (!p) return;
    this.sfx.ui();
    const res = p.onPick?.(id);
    this.close();
    return res;
  }

  flipMode(actionId) {
    if (!MODEABLE.includes(actionId)) return;
    const m = this.settings.modes[actionId] === 'hold' ? 'toggle' : 'hold';
    this.settings.setMode(actionId, m);
    this.say(`${ACTIONS.find(a => a.id === actionId).label}: ${m === 'toggle' ? 'Toggle (press to switch on/off)' : 'Hold (active while held)'}.`);
    this.sfx.ui();
  }
  cycleGesture(actionId) {
    const a = ACTIONS.find(x => x.id === actionId), v = this.settings.bindings[actionId];
    if (!a || a.pressOnly) { this.say(`${a?.label}: always PRESS.`); return; }
    if (!v) { this.say(`${a.label} is unbound: bind a button first (A), then pick press / tap / hold.`); return; }
    const g = GESTURES[(GESTURES.indexOf(v.g) + 1) % GESTURES.length];
    const res = this.settings.setGesture(actionId, g);
    let msg = `${a.label}: ${BUTTON_NAMES[v.b]} ${GESTURE_LABEL[g]}.`;
    if (res.cleared?.length) msg += ` Unbound (same button): ${res.cleared.map(x => x.label).join(', ')}.`;
    this.say(msg); this.sfx.ui();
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
    this.allNavs.forEach(n => n.classList.toggle('focus', n === this.navs[this.fi]));
    if (scroll) this.navs[this.fi].scrollIntoView({ block: 'nearest' });
  }

  open(padDown) {
    if (this.isOpen) return;
    if (!this.picker) this.buildAtt();
    this.isOpen = true; this.root.classList.add('show');
    this.prev = padDown ? [...padDown] : new Array(BUTTON_COUNT).fill(false);
    this.rep = {}; this.resetArmed = 0;
    this.setTab(this.tab, false); this.say('');
    this.onToggle?.(true);
  }
  close() {
    if (!this.isOpen) return;
    this.cancelListen(true);
    this.isOpen = false; this.root.classList.remove('show');
    if (this.picker) {
      const p = this.picker; this.picker = null;
      this.root.classList.remove('picker'); this.root.querySelector('#mResume').textContent = 'Resume';
      this.tab = this.prevTab && this.prevTab !== 'pick' ? this.prevTab : 'controls';
      p.onClose?.();
    }
    this.onToggle?.(false);
  }
  toggle(padDown) { this.isOpen ? this.close() : this.open(padDown); }

  get listening() { return !!this.listen; }
  startListen(actionId) {
    const a = actionId === '@ctx' ? { label: 'Context button' } : ACTIONS.find(x => x.id === actionId);
    this.listen = { action: actionId, t: LISTEN_SECONDS };
    const v = actionId === '@ctx' ? null : this.settings.bindings[actionId];
    const g = actionId === '@ctx' ? '' : ` <small>(${GESTURE_LABEL[v?.g || a.def?.g || 'press']})</small>`;
    this.root.querySelector('#bindName').innerHTML = a.label + g;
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
    const g = this.settings.bindings[a.id]?.g || a.def?.g || 'press';
    const res = this.settings.bind(a.id, button, g);
    this.listen = null; this.modal.classList.remove('show');
    if (res.rejected === 'context') {
      this.say(`${BUTTON_NAMES[button]} is the context button. Pick another button, or change/turn off the context button.`);
      this.sfx.ui(); return;
    }
    const gl = g === 'press' ? '' : ` (${g})`;
    if (res.other) {
      const now = res.otherNow == null ? 'unbound' : this.settings.label(res.other.id, true);
      this.say(`${a.label} → ${BUTTON_NAMES[button]}${gl}. Conflict: ${res.other.label} ${res.otherNow == null ? 'is now unbound' : 'swapped to ' + now}.${res.alsoCleared ? ' Also unbound: ' + res.alsoCleared.map(x => x.label).join(', ') + '.' : ''}`);
    } else this.say(`${a.label} → ${BUTTON_NAMES[button]}${gl}.`);
    this.sfx.ui();
  }

  activate(row) {
    if (row.dataset.tabs !== undefined) { this.stepTab(1); return; }
    if (row.dataset.pick) { this.pick(row.dataset.pick); return; }
    if (row.dataset.att) { this.cycleAtt(row.dataset.att, 1); return; }
    if (row.dataset.action) this.startListen(row.dataset.action);
    else if (row.dataset.ctx === 'button') this.startListen('@ctx');
    else if (row.dataset.ctx) this.cycleCtx(row.dataset.ctx, 1);
    else if (row.classList.contains('toggle')) this.settings.set(row.dataset.key, !this.settings[row.dataset.key]);
    else if (row.dataset.cmd) {
      const c = row.dataset.cmd;
      if (c === 'resetPaper') { this.settings.resetPaper(); this.say('Paper targets back at 10 / 25 / 50 m.'); }
      else if (c === 'resetAudio') { this.settings.resetAudio(); this.say('Volumes back to defaults.'); }
      else {
        this.onCommand?.(c);
        this.say({ clearHoles: 'All paper holes cleared.', resetBuilding: 'Buildings reset: every wall panel and window rebuilt, lights back on, doors closed.', resetTruck: 'Truck back at its parking spot.', repairHouse: 'Every broken house panel is rebuilt.' }[c] || '');
        this.refresh();
      }
      this.sfx.ui();
    }
    else if (row.id === 'mResume') this.close();
    else if (row.id === 'mReset') {
      if (this.resetArmed > 0) { this.settings.resetAll(); this.input.resetLatches(); this.resetArmed = 0; row.textContent = 'Reset to defaults'; this.say('Everything reset to defaults.'); this.sfx.ui(); }
      else { this.resetArmed = 3; row.textContent = 'Press again to confirm'; this.say('Reset bindings, gestures, hold/toggle, context button, sensitivity, volumes, light and options to defaults?'); }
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
    this.statT = (this.statT || 0) - dt;
    if (this.tab === 'world' && this.statT <= 0) { this.statT = 0.5; const ws = this.root.querySelector('[data-wstats]'); if (ws && this.stats) ws.textContent = this.stats(); }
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

    if (this.picker) for (let i = 0; i < 9; i++) if (pad.num?.[i] && !this.prevNum?.[i]) { const r = this.navs.filter(n => n.dataset.pick)[i]; if (r) { this.prevNum = pad.num; this.pick(r.dataset.pick); return; } }
    this.prevNum = pad.num;
    if (edge(4)) this.stepTab(-1);   // LB
    if (edge(5)) this.stepTab(1);    // RB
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
    if ((fire.left || fire.right) && cur.dataset.tabs !== undefined) { if (!this.rep.modeLock) this.stepTab(fire.right ? 1 : -1); }
    else if ((fire.left || fire.right) && cur.classList.contains('slider')) this.adjust(cur, fire.right ? 1 : -1);
    else if ((fire.left || fire.right) && cur.dataset.ctx && cur.dataset.ctx !== 'button') { if (!this.rep.modeLock) this.cycleCtx(cur.dataset.ctx, fire.right ? 1 : -1); }
    else if ((fire.left || fire.right) && cur.dataset.att) this.cycleAtt(cur.dataset.att, fire.right ? 1 : -1);
    else if ((fire.left || fire.right) && cur.dataset.action) { if (!this.rep.modeLock) this.flipMode(cur.dataset.action); }
    this.rep.modeLock = dirs.left || dirs.right;   // one flip per press (no auto-repeat) on hold/toggle and tabs
    if (edge(0)) this.activate(cur);                                         // A
    if (edge(2) && cur.dataset.action) this.clearAction(cur.dataset.action); // X
    if (edge(3) && cur.dataset.action) this.cycleGesture(cur.dataset.action); // Y
    if (edge(1)) this.close();                                               // B
    this.prev = [...strong];
  }
}
