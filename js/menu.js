// Menu (web-2.5, streamlined in web-2.9): six tabs - Controls, Look & camera, Loadout, World, Audio, Advanced (tap/hold
// threshold, range targets, rarely used switches, debug, reference card). Nothing was removed: 2.8's Range and Help
// tabs live in Advanced, Sensitivity is Look & camera (+ the driving camera), Attachments is Loadout. Fully usable with the Xbox controller: LB / RB switch tabs anywhere (or D-pad left/right on the tab
// bar), D-pad / left stick move focus, A select, B back, X clear a binding, Y cycle a binding's gesture
// (press / tap / hold), left/right adjust sliders or flip hold/toggle. Touch: tap tabs, rows and chips.
// While open, gameplay input is paused (see main.js).
import { ACTIONS, BUTTON_NAMES, BUTTON_COUNT, MENU_BUTTON, SLIDERS, TOGGLES, MODEABLE, CONTEXT_ACTIONS, GESTURES, GESTURE_LABEL } from './bindings.js';
import { BUILD } from './version.js';
import { SLOT_LABEL } from './weapon.js';

const LISTEN_SECONDS = 8;
export const TABS = [ // ids kept from 2.8 where the page survived (tests + muscle memory)
  { id: 'controls', label: 'Controls' },
  { id: 'sens', label: 'Look & camera' },
  { id: 'att', label: 'Loadout' },
  { id: 'world', label: 'World' },
  { id: 'audio', label: 'Audio' },
  { id: 'adv', label: 'Advanced' },
];
const hhmm = v => { const m = Math.round(((v % 24) + 24) % 24 * 60); return `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
const UNIT = { '%': v => `${Math.round(v)}%`, ms: v => `${Math.round(v)} ms`, m: v => `${Math.round(v)} m`, h: hhmm };

// [3.1] shared menu-nav helpers (every menu: settings, backpack, containers, crate picker, attachments)
export const NAV_DELAY_MS = 400, NAV_REPEAT_MS = 150;
/** One input source: the D-pad when any of its directions is held, else the left stick on its dominant axis. */
export function menuDirs(strong, pad) {
  const dp = { up: !!strong[12], down: !!strong[13], left: !!strong[14], right: !!strong[15] };
  if (dp.up || dp.down || dp.left || dp.right) return dp;
  const x = pad.lx || 0, y = pad.ly || 0, T = 0.6;
  if (Math.max(Math.abs(x), Math.abs(y)) < T) return {};
  return Math.abs(y) >= Math.abs(x) ? (y < 0 ? { up: true } : { down: true }) : (x < 0 ? { left: true } : { right: true });
}
/** A TRUE grid (opts.cols > 1): move one cell by row / column among the nav indices `cells` (row-major). Edges stop;
 *  down into a shorter last row lands on its last cell. */
export function gridStep(fi, dir, cells, cols) {
  const k = cells.indexOf(fi); if (k < 0) return fi;
  const r = Math.floor(k / cols), c = k % cols, rows = Math.ceil(cells.length / cols);
  if (dir === 'left') return c > 0 ? cells[k - 1] : fi;
  if (dir === 'right') return c < cols - 1 && k + 1 < cells.length ? cells[k + 1] : fi;
  if (dir === 'up') return r > 0 ? cells[k - cols] : fi;
  if (dir === 'down') return r < rows - 1 ? cells[Math.min(cells.length - 1, k + cols)] : fi;
  return fi;
}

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
            <h3>On foot <small>(A / tap a row = rebind · Y / tap the gesture chip = press → tap → hold · ◀ ▶ = hold vs toggle · X = clear)</small></h3>
            ${rows}
            <div class="row fixed"><span class="lbl">Menu</span><span class="alt">H / Esc</span><b class="btn">Menu</b><span class="lock">fixed</span></div>
            <div class="row fixed"><span class="lbl">Move / Look</span><span class="alt">WASD / mouse</span><b class="btn">L / R stick</b><span class="lock">fixed</span></div>
            <h3 data-vehicle-section>Driving <small>(only while driving, so these may reuse on-foot buttons · get in with the use button: X tap or F)</small></h3>
            ${vrows}
            <div class="row fixed"><span class="lbl">Steer / Look around</span><span class="alt">A D / mouse</span><b class="btn">L / R stick</b><span class="lock">fixed</span></div>
          </section><section>
            <h3>Context button <small>(one button, two jobs: depends on whether you are aiming)</small></h3>
            <div class="row ctx" data-nav data-ctx="on" tabindex="-1"><span class="lbl">Context button</span><b class="btn" data-cval></b></div>
            <div class="row ctx" data-nav data-ctx="button" tabindex="-1"><span class="lbl">Button <small>(A / tap = press a new one)</small></span><b class="btn" data-cval></b></div>
            <div class="row ctx" data-nav data-ctx="hip" tabindex="-1"><span class="lbl">When not aiming</span><span class="cyc">◀</span><b class="btn" data-cval></b><span class="cyc">▶</span></div>
            <div class="row ctx" data-nav data-ctx="ads" tabindex="-1"><span class="lbl">When aiming (ADS)</span><span class="cyc">◀</span><b class="btn" data-cval></b><span class="cyc">▶</span></div>
            <p class="small"><b>PRESS</b> acts the moment the button goes down, <b>TAP</b> = a short press, <b>HOLD</b> = keep it down (threshold: Advanced). One button can carry a TAP and a HOLD action (default: <b>X tap = use (door, crate, truck) or reload · X hold = reload</b>). The context action is picked on the press and lasts until you let go; entering ADS always stops sprint. Keyboard + touch layout: Advanced › Reference.</p>
          </section></div>`)}
        ${page('sens', `
          <h3>Look speed</h3>
          ${sl('look')}
          ${TOGGLES.filter(t => t.section === 'opt').map(toggleRow).join('')}
          <h3>Driving camera <small>(third-person chase view)</small></h3>
          ${TOGGLES.filter(t => t.section === 'cam').map(toggleRow).join('')}
          <p class="small">Aiming speed = ADS speed ÷ zoom, so the 2x scope turns slower than the iron sights. Driving camera OFF (default) = the chase view moves like on foot: push down and it looks down at the truck. ON = the 2.8 behaviour. The first-person cab view always follows the on-foot setting.</p>`)}
        ${page('att', `
          <h3>Loadout <small data-attgun></small></h3>
          <div data-attrows></div>
          <p class="small">Only what fits the gun in your hands is listed (◀ ▶ or A / tap cycles; each gun keeps its own set). <b>2x scope</b> = 2x zoom + scope overlay · <b>Red dot</b> = 1.35x · <b>Suppressor</b> = quieter (zombies hear it from much closer), no flash · <b>Compensator</b> = 40% less recoil and bloom · <b>Drum</b> = bigger magazine, slower reload · <b>Flashlight</b> = a beam where you look (<span data-lightkey></span> or the switch here). The sniper's 4x scope is built in.</p>`)}
        ${page('pick', `
          <h3 data-picktitle>Ammo crate</h3>
          <div data-pickrows></div>
          <p class="small" data-picknote></p>`)}
        ${page('world', `
          <h3>Time of day</h3>
          ${sl('world')}
          ${TOGGLES.filter(t => t.section === 'world').map(toggleRow).join('')}
          <p class="small" data-clock></p>
          <h3>Reset</h3>
          ${cmdRow('respawn', 'Back to the spawn point')}
          ${cmdRow('resetBuilding', 'Repair every building <small>(walls, glass, lights, doors closed)</small>')}
          ${cmdRow('resetTruck', 'Reset truck <small>(back to its parking spot: stuck / flipped)</small>')}
          <p class="small" data-wstats></p>`)}
        ${page('audio', `
          <h3>Volume <small>(0 = mute · saved on this device)</small></h3>
          ${sl('audio')}
          ${cmdRow('resetAudio', 'Reset volumes')}
          <p class="small">Master scales everything. Gunfire + weapon = shots, reload, dry fire. Impacts + world = hit ticks, steel, glass, light bulbs, doors, the truck. Menu / UI = these clicks.</p>`)}
        ${page('adv', `
          <div class="mcols"><section>
            <h3>Input</h3>
            ${sl('adv')}
            ${TOGGLES.filter(t => t.section === 'adv').map(toggleRow).join('')}
            <h3>Range targets <small>(◀ ▶ = 1 m)</small></h3>
            ${sl('paper')}
            ${cmdRow('clearHoles', 'Clear paper holes')}
            ${cmdRow('resetPaper', 'Reset paper distances (10 / 25 / 50 m)')}
            <h3>Debug / testing</h3>
            ${cmdRow('takeDamage', 'Take 10 damage <small>(tests the heart)</small>')}
            ${cmdRow('heal', 'Heal to full')}
            ${TOGGLES.filter(t => t.section === 'debug').map(toggleRow).join('')}
          </section><section>
            <h3>Reference</h3>
            <p class="small"><b>Controller (defaults, controls v2):</b> RT fire · LT aim · LS click = sprint, or lean left while aiming · RS click = melee, or lean right while aiming · LB sprint · B crouch · A jump · X tap = use (door / crate / truck / pick up) or reload · X hold = reload · View flashlight · Y switch weapon (drop inside the backpack) · D-pad ↑ change POV (1st / 3rd person) · D-pad → backpack · D-pad ↓ clear paper holes · Menu = this menu.</p>
            <p class="small"><b>Driving:</b> RT gas · LT brake / reverse · A handbrake · B horn · <b>View headlights</b> · <b>D-pad ↑ chase / cab camera</b> · X tap exit · X hold reset truck.</p>
            <p class="small"><b>Keyboard &amp; mouse:</b> WASD move · Shift sprint · mouse look (click to lock) · LMB fire · RMB aim · R reload · F use · C crouch · Q/E lean · V change POV · L flashlight (headlights in the truck) · Space jump · Z melee · I backpack (G drop) · G horn in the truck · 1 / 2 / wheel weapons · K clear paper holes · H/Esc menu. In menus: arrows / WASD, Enter, Backspace.</p>
            <p class="small"><b>Touch:</b> drag left = move, right = look; FIRE, RELOAD (turns into OPEN / CRATE / ENTER / EXIT next to things), 3RD, weapon switch; AIM, SPRINT, CROUCH, LEAN are toggles; ☰ MENU. Tap tabs, rows and chips in here.</p>
            <p class="small"><b>Ballistics:</b> every round is a real projectile (gravity, light drag); every gun and optic zeroed at 10 yd (9.1 m), the bolt-action and its scope at 25 yd. <b>Health:</b> the heart drains with damage (falls, debug); at zero you restart at the spawn point. <b>Zombies</b> never attack: they hear gunshots (suppressors help), footsteps (sprint &gt; walk &gt; crouch), aiming, the truck engine and horn, walk over to look, then wander off.</p>
          </section></div>`)}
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
    const ck = this.root.querySelector('[data-clock]');
    if (ck) ck.textContent = S.dayCycle ? `The clock runs (a full day = ${this.dayMinutes || 24} min; the menu pauses it). Move the slider to jump to a time; switch the cycle off to lock it.` : `Locked at ${hhmm(S.timeHour)}. Switch the cycle on to let the clock run from here.`;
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
   * [3.0] the ONE shared menu-nav for every inventory / menu (settings, crate picker, backpack, loot container, crafting):
   * D-pad / stick moves (up / down rows; left / right = columns when opts.cols > 1, else tabs / values), A selects / takes,
   * B backs out one level (opts.back = the picker to return to, else close). opts.onAlt(id, button) = an extra face button
   * inside this picker (backpack: Y drops). onPick may return another picker opts to stay open on it (take one item, list
   * refreshes), or nothing to close.
   */
  openPicker(opts, padDown) {
    this.picker = opts;
    this.root.querySelector('[data-picktitle]').textContent = opts.title;
    this.root.querySelector('[data-picknote]').innerHTML = opts.note || '';
    this.root.querySelector('[data-pickrows]').innerHTML = opts.items.map((it, i) => `<div class="row pick" data-nav data-pick="${it.id}" tabindex="-1"><span class="lbl"><b class="num">${i + 1}</b> ${it.label}${it.note ? ` <small>${it.note}</small>` : ''}${it.stats ? `<small class="stats">${it.stats}</small>` : ''}</span><b class="btn">${it.tag || 'A / tap'}</b></div>`).join('');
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
    if (this.picker !== p) return res;                                                   // onPick opened another menu itself
    if (res && typeof res === 'object' && Array.isArray(res.items)) { this.reopen(res); return res; } // [3.0] stay open on the new list
    this.close();
    return res;
  }
  /** [3.0] swap the open picker for another one without closing (no onClose of the old one). */
  reopen(opts) { const i = this.fi; this.picker = null; this.openPicker(opts); this.focus(Math.min(i, this.navs.length - 1)); }
  /** [3.0] B: back out one level (picker.back), else close. */
  back() { const p = this.picker; if (p?.back) { this.sfx.ui(); this.reopen(typeof p.back === 'function' ? p.back() : p.back); } else this.close(); } // [3.0] back may be a fresh-page function (live backpack after equip)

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

  /** [3.1] Held-direction repeat in real time (ms clock `now`): fire on press, again after NAV_DELAY_MS, then every
   *  NAV_REPEAT_MS. Returns { up, down, left, right } = true for the directions that move this tick (at most one). */
  navRepeat(dirs, now) {
    const R = this.rep, fire = {};
    if (R.wait) for (const d of Object.keys(R.wait)) { if (!dirs[d]) delete R.wait[d]; else dirs = { ...dirs, [d]: false }; }
    const on = ['up', 'down', 'left', 'right'].find(d => dirs[d] && R.held === d) || ['up', 'down', 'left', 'right'].find(d => dirs[d]) || null;
    if (!on) { R.held = null; return fire; }
    if (R.held !== on) { R.held = on; R.next = now + NAV_DELAY_MS; fire[on] = true; return fire; }
    if (now >= R.next) { R.next = Math.max(R.next + NAV_REPEAT_MS, now - NAV_REPEAT_MS); fire[on] = true; } // never a burst after a slow frame
    return fire;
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
    this.rep.wait = {}; for (const [d, b] of [['up', 12], ['down', 13], ['left', 14], ['right', 15]]) if (padDown?.[b]) this.rep.wait[d] = true; // [3.0] a D-pad button that opened this menu (backpack / crafting) does not also move it: wait for its release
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
        this.say({ clearHoles: 'All paper holes cleared.', resetBuilding: 'Buildings reset: every wall panel and window rebuilt, lights back on, doors closed.', resetTruck: 'Truck back at its parking spot.', repairHouse: 'Every broken house panel is rebuilt.', respawn: 'Back at the spawn point.', takeDamage: 'Took 10 damage (debug).', heal: 'Health full.' }[c] || '');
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
    // [3.1] menu nav (debug #29: the backpack selection jumped): ONE input source per tick (D-pad wins; the stick only
    // when no D-pad direction is held, dominant axis only, so a diagonal never moves twice), one move per press, and a
    // slow REAL-TIME repeat when held (navRepeat: 400 ms, then every 150 ms) - frame rate never changes the speed.
    const dirs = menuDirs(strong, pad);
    const fire = this.navRepeat(dirs, pad.now ?? performance.now());
    const cur = this.navs[this.fi];
    const cols = this.picker?.cols > 1 && cur?.dataset.pick ? this.picker.cols : 1; // a TRUE grid picker only (none in 3.1: lists)
    if (fire.down || fire.up) {
      const pi = this.navs.map((n, i) => (n.dataset.pick ? i : -1)).filter(i => i >= 0);
      this.focus(cols > 1 && cur?.dataset.pick ? gridStep(this.fi, fire.down ? 'down' : 'up', pi, cols) : this.fi + (fire.down ? 1 : -1));
    }
    if (cols > 1 && (fire.left || fire.right)) this.focus(gridStep(this.fi, fire.right ? 'right' : 'left', this.navs.map((n, i) => (n.dataset.pick ? i : -1)).filter(i => i >= 0), cols));
    if (this.picker) fire.left = fire.right = false; // lists (backpack, containers, crate picker): left / right never move the selection
    if ((fire.left || fire.right) && cur.dataset.tabs !== undefined) { if (!this.rep.modeLock) this.stepTab(fire.right ? 1 : -1); }
    else if ((fire.left || fire.right) && cur.classList.contains('slider')) this.adjust(cur, fire.right ? 1 : -1);
    else if ((fire.left || fire.right) && cur.dataset.ctx && cur.dataset.ctx !== 'button') { if (!this.rep.modeLock) this.cycleCtx(cur.dataset.ctx, fire.right ? 1 : -1); }
    else if ((fire.left || fire.right) && cur.dataset.att) this.cycleAtt(cur.dataset.att, fire.right ? 1 : -1);
    else if ((fire.left || fire.right) && cur.dataset.action) { if (!this.rep.modeLock) this.flipMode(cur.dataset.action); }
    this.rep.modeLock = !!(dirs.left || dirs.right);   // one flip per press (no auto-repeat) on hold/toggle and tabs
    if (edge(0)) this.activate(cur);                                         // A
    if (edge(2) && cur.dataset.action) this.clearAction(cur.dataset.action); // X
    if (edge(3) && cur.dataset.action) this.cycleGesture(cur.dataset.action); // Y
    if (this.picker?.onAlt && cur?.dataset.pick) for (const b of [2, 3]) if (edge(b)) { const p = this.picker, r = p.onAlt(cur.dataset.pick, b); if (this.picker === p && r && Array.isArray(r.items)) this.reopen(r); } // [3.0] e.g. Y = drop
    if (edge(1)) this.back();                                                // B: back one level / close
    this.prev = [...strong];
  }
}
