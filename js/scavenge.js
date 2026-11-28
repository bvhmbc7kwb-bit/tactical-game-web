// [3.0] Scavenging flow wiring (behind data/scavenge.json flags.scavenging, default false = the 2.8 game, untouched).
// main.js only: loads the data (loadScavenge), builds `new Scavenge({...})` when the flag is on, prepends
// scav.provider to its interactables, calls scav.action(a) for jump / melee / backpack, scav.update(dt, st) every
// frame and scav.driving(truck) while driving. Everything else lives here, on top of the existing hooks:
//   - pistol-only start: weapon.slots = ['pistol', null], loaded + reserve from data/items/ammo.json `start`
//   - ammo per type: weapon.reserve = the backpack (js/inventory.js), reloads take rounds from it (js/weapon.js)
//   - loot: containers ONLY from data/maps/loot_points.json + street crates (js/loot.js), rolled once per run (seeded);
//     a crate's contents open when its lid is searched (crates.onLoot)
//   - pickup: the X tap / F context (the interactables list, first provider); the container opens in the shared menu
//     (js/menu.js picker: D-pad moves, A takes, B closes); guns / melee swap and drop the old one, ammo tops up stacks
//   - backpack: D-pad right / I, the same menu (grid, A = item menu, Y / G = drop, B = back);
//     found attachments equip onto a compatible gun (fits + socket from data), A unequip, B back;
//     a swap / unequip returns the old attachment to the pack, or drops it if the pack is full
//   - stamina (js/stamina.js) + jump (js/jump.js) on the player; melee (js/melee.js) on R3 (context) / Z
//   - rumble table (js/rumble.js, data/rumble.json), HUD line (reserve / stamina / pack)
// Models: modelId keys only (Fabricator): data/props/pickups.json `model` per item id (specs.json), else
// scavenge.json models.*, else a placeholder box (scavenge.json placeholder.size_m / colors).
import { Inventory } from './inventory.js';
import { Attachments } from './attach.js';
import { Stamina } from './stamina.js';
import { Jump, makeHeadroom } from './jump.js';
import { Melee, makeCast, makeNoise } from './melee.js';
import { Rumble } from './rumble.js';
import { rollLoot, collectContainers, Loot } from './loot.js';
import { buildModel } from './models.js';

/** Fetch the 3.0 data (scavenge.json is always loaded: it carries the flag). Returns { cfg, on, ... } */
export async function loadScavenge(json) {
  const cfg = await json('data/scavenge.json', 'scavenge').catch(() => ({ flags: {} }));
  // [3.0] release: the flag ships ON (web-3.0 = Scavenging). URL override ?scavenging=0 / 1 (tests of the 2.x sandbox, comparisons)
  const q = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('scavenging') : null;
  const on = q != null ? q !== '0' && q !== 'false' : !!(cfg.flags && cfg.flags.scavenging);
  if (!on) return { cfg, on };
  const opt = (u, w) => json(u, w).catch(() => null);
  const [ammo, melee, stamina, backpack, loot, points, pickups, rumble] = await Promise.all([
    json('data/items/ammo.json', 'ammo'), json('data/items/melee.json', 'melee'), json('data/player/stamina.json', 'stamina'),
    json('data/player/backpack.json', 'backpack'), json('data/loot/loot_tables.json', 'loot tables'), json('data/maps/loot_points.json', 'loot points'),
    opt('data/props/pickups.json', 'pickups'), opt('data/rumble.json', 'rumble'),
  ]);
  return { cfg, on, ammo, melee, stamina, backpack, loot, points, pickups, rumble };
}

const runSeed = s => (s === 'run' || s == null) ? ((Date.now() ^ (Math.random() * 0x7fffffff)) >>> 0) : (typeof s === 'number' ? s : [...String(s)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7));

export class Scavenge {
  constructor(o) {
    Object.assign(this, o); // { THREE, scene, data, specs, weapon, player, hud, menu, input, settings, world, zombies, crates, city, sfx, noise? }
    const D = this.data, W = this.weapon;
    this.labels = Object.fromEntries((D.ammo.types || []).map(t => [t.id, t.label || t.id.replace('ammo_', '')]));
    this.inv = new Inventory({ ammo: D.ammo, backpack: D.backpack, melee: D.melee }).reset();
    // ---- pistol-only start (ammo.json start.guns / loaded) ----
    const start = D.ammo.start || {}, guns = (start.guns || ['pistol']).filter(id => W.guns[id]);
    W._cancelReload?.();
    for (const g of Object.values(W.guns)) { g.model.visible = false; g.ammo = 0; }
    W.slots = [guns[0] || 'pistol', guns[1] || null]; W.slotIdx = 0; W.active = W.slots[0]; W.pending = null; W._lo = null;
    for (const id of guns) W.guns[id].ammo = start.loaded?.[id] ?? W.magSizeOf(id);
    W.g.model.visible = true; W.slideLock = false;
    // run-local loadout (empty: design start is no attachments). Do not write through settings.setAtt:
    // that would persist over the player's 2.8 Menu > Attachments choices for when the flag is off.
    this._att = {};
    this.settings.getAtt = (gun, slot) => this._att[`${gun}.${slot}`] || null;
    this.settings.setAtt = (gun, slot, id) => { this._att[`${gun}.${slot}`] = id || null; };
    this.menu.cycleAtt = () => { this.hud.toast('Equip attachments from the backpack (D-pad right / I)'); };
    W.applyAttachments();
    this.att = new Attachments({
      inv: this.inv, attDefs: W.attDefs,
      weapons: Object.fromEntries(Object.entries(W.guns).map(([id, g]) => [id, { label: g.label, slots: g.def.slots }])),
      carried: () => W.slots,
      getAtt: (g, s) => this.settings.getAtt(g, s),
      setAtt: (g, s, id) => this.settings.setAtt(g, s, id),
      apply: () => W.applyAttachments(),
      magSizeOf: id => W.magSizeOf(id), ammoOf: id => W.guns[id].ammo, setAmmo: (id, n) => { W.guns[id].ammo = n; },
      drop: it => this.loot.drop(it, this.player.pos), toast: m => this.hud.toast(m), sfx: () => this.sfx?.ui?.(),
    });
    W.reserve = { count: gun => this.inv.ammoFor(gun), take: (gun, n) => this.inv.takeFor(gun, n), give: (gun, n) => { const t = this.inv.ammoTypeOf(gun); return t ? n - this.inv.addAmmo(t, n) : 0; }, /* [3.0] merge: drum off -> back to the pack */ emptyLabel: gun => `No ${this.labels[this.inv.ammoTypeOf(gun)] || ''} ammo left`.replace('  ', ' ') };
    // ---- stamina + jump on the player (player.js hooks) ----
    const P = this.player;
    P.stamina = new Stamina(D.stamina);
    P.jump = new Jump(D.stamina, P.stamina);
    P.jump.headroom = makeHeadroom(this.THREE, this.world);
    const NE = this.noise?.cfg?.events || {}, jl = NE.jump_land_m; // [3.0] data/noise.json events
    this.noiseFn = makeNoise(this.noise, this.zombies);
    P.jump.onLand = v => { // [3.1] landing noise x noise.json surface_mult of what you land on
      const s = this.world?.surfaceAt?.(P.pos.x, P.pos.z, P.pos.y); P.surface = s || P.surface;
      if (jl) this.noiseFn('jump', { x: P.pos.x, y: P.pos.y, z: P.pos.z }, jl * (this.noise?.surfaceMult?.(s) ?? 1)); this.rumble.play('land'); };
    P.stamina.onExhausted = () => { this.hud.toast('Exhausted'); this.rumble.play('exhausted'); };
    // ---- melee ----
    const THREE = this.THREE;
    this.melee = new Melee(D.melee, { cast: makeCast(THREE, this.world), hit: (h, d, dir) => this.world.hit(h, d, new THREE.Vector3(dir.x, dir.y, dir.z)), noise: this.noiseFn, noiseEvents: NE, stamina: P.stamina, targetHeadMult: this.zombies?.cfg?.head_mult ?? 1 });
    if (this.inv.melee) this.melee.setWeapon(this.inv.melee);
    this.melee.onResolve = out => { if (out.hit && out.target !== 'solid') this.rumble.play('melee'); };
    this._buildMeleeView();
    // ---- rumble (one table, feature-detected; no-op on iPad Safari) ----
    this.rumble = new Rumble(D.rumble || { effects: {} }, { getPad: () => (navigator.getGamepads?.() || [])[this.input.gamepadIndex ?? 0] || null, enabled: () => !!this.settings.vibration });
    // ---- keyboard: data-driven keys for the 3.0 actions (scavenge.json controls) ----
    for (const [id, c] of Object.entries(D.cfg.controls || {})) if (c && c.key && ['jump', 'melee', 'backpack'].includes(id)) this.input.extraKeys[c.key] = id;
    // ---- loot: roll the run ----
    const mag = id => W.guns[id] ? W.magSizeOf(id) : 0, LC = D.cfg.loot || {};
    this.seed = runSeed(D.cfg.seed);
    const cands = collectContainers(D.loot, D.points, D.cfg.containers?.street_crates === false ? [] : (this.city?.crates || []));
    this.loot = new Loot(rollLoot(D.loot, cands, { seed: this.seed, ammo: D.ammo, magSize: mag, classes: LC.classes, superseded: LC.superseded_guarantees || [], exclude: LC.excluded_until_3_2 || [] }), { reach_m: D.cfg.containers?.reach_m ?? 1.8 });
    this.crateIds = new Set(this.loot.list.filter(c => c.crate).map(c => c.id));
    if (this.crates) this.crates.onLoot = c => this.openContainer(this.loot.list.find(x => x.crate && x.id === c.id) || { id: c.id, items: [], crate: true, opened: true });
    this.loot.onChange = c => this._syncMarker(c);
    this.markers = new Map(); this.root = new THREE.Group(); this.root.name = 'scavenge'; this.scene.add(this.root);
    for (const c of this.loot.list) this._syncMarker(c);
    // ---- interactable provider (main.js puts it first: a container in reach beats doors / reload) ----
    this.provider = (eye, fwd) => {
      const c = this.loot.usable(this.player.pos, fwd, x => !x.crate || x.opened);
      if (!c || (c.crate && !c.opened)) return null; // crates: the crate provider opens the lid first
      return { kind: 'loot', container: c, label: c.items.length ? `Search (${c.items.length})` : 'Empty', touch: 'SEARCH', use: () => this.openContainer(c) };
    };
    // ---- HUD line ----
    this.hudEl = document.createElement('div'); this.hudEl.id = 'scavHud';
    // [3.0] merge: in the 2.9 bottom-left stack, above the health heart (a fixed spot overlapped the heart); hidden with it while driving
    const BL = document.getElementById('bottomLeft');
    Object.assign(this.hudEl.style, { font: '600 13px system-ui, sans-serif', color: '#fff', textShadow: '0 1px 2px #000', pointerEvents: 'none', marginBottom: '6px', whiteSpace: 'nowrap' },
      BL ? {} : { position: 'fixed', left: '16px', bottom: '64px', zIndex: 5 });
    if (BL) BL.insertBefore(this.hudEl, BL.firstChild); else (document.getElementById('ui') || document.body).appendChild(this.hudEl);
    this.inv.onChange(() => this._hud(true));
    this._hud(true);
    this.hud.toast('Scavenging: pistol only. Search containers (X tap / F), backpack D-pad right / I', 3);
  }

  // ---------------------------------------------------------------- actions (main.js dispatch)
  action(a, st) {
    if (a === 'jump') { this.player.jump?.request(); return true; }
    if (a === 'melee') return this.swing(), true;
    if (a === 'backpack') { this.openBackpack(st?.pad?.strong); return true; }
    return false;
  }
  swing() {
    const P = this.player, e = new this.THREE.Vector3(), f = new this.THREE.Vector3();
    P.eye.getWorldPosition(e); P.eye.getWorldDirection(f);
    if (!this.melee.attack({ x: e.x, y: e.y, z: e.z }, { x: f.x, y: f.y, z: f.z })) return false;
    this.weapon._cancelReload?.(); // a swing cancels a reload (design open question 4)
    this.viewT = 0;
    return true;
  }

  // ---------------------------------------------------------------- menus (ONE shared nav: js/menu.js picker)
  itemLabel(it) {
    if (!it) return 'Empty';
    if (it.kind === 'ammo') return `${this.labels[it.id] || it.id} ammo × ${it.n}`;
    if (it.kind === 'gun') return `${this.weapon.guns[it.id]?.label || it.id}${it.loaded != null ? ` (${it.loaded} loaded)` : ''}`;
    if (it.kind === 'attachment') return this.weapon.attDefs?.[it.id]?.label || it.id;
    if (it.kind === 'melee') return this.melee.defs[it.id]?.label || it.id;
    return it.id;
  }
  containerMenu(c) {
    return { title: c.crate ? 'Crate' : c.ground ? 'On the ground' : (c.kind || 'Container').replace(/_/g, ' '),
      note: c.items.length ? 'A = take · B = close' : 'Nothing left.',
      items: c.items.map((it, i) => ({ id: String(i), label: this.itemLabel(it), note: it.kind === 'gun' && this.weapon.slots.includes(it.id) ? 'you carry it: ammo only' : '' })),
      onPick: id => { this.takeFrom(c, +id); return c.items.length ? this.containerMenu(c) : null; } };
  }
  openContainer(c) { if (!c) return; c.opened = true; c.searched = true; this.menu.openPicker(this.containerMenu(c), this.input.prev); }
  backpackMenu() {
    const I = this.inv, W = this.weapon;
    const items = I.slots.map((s, i) => ({ id: String(i), label: s ? this.itemLabel(s) : '— empty —', tag: s ? 'A / Y drop' : '' }));
    items.push({ id: 'melee', label: `Melee: ${I.melee ? this.itemLabel({ kind: 'melee', id: I.melee }) : 'none'}`, tag: I.melee ? 'Y drop' : '' });
    W.slots.forEach((g, k) => items.push({ id: `gun${k}`, label: `Weapon ${k + 1}: ${g ? W.guns[g].label : 'empty'}`, tag: g && W.slots.filter(Boolean).length > 1 ? 'Y drop' : '' }));
    const top = { title: `Backpack (${I.slots.filter(Boolean).length} / ${I.slots.length})`, note: 'D-pad moves · A = item / equip / unequip · Y / G = drop · B = close', items,
      onAlt: (id, b) => (b === 3 ? (this.dropSlot(id), this.backpackMenu()) : null),
      onPick: id => {
        if (/^gun\d$/.test(id)) { const g = W.slots[+id[3]]; return g ? this.att.gunMenu(g, () => this.backpackMenu()) : top; }
        const s = /^\d+$/.test(id) ? I.slots[+id] : null;
        if (s?.kind === 'attachment') return this.att.attMenu(s.id, () => this.backpackMenu(), () => this.dropSlot(id));
        if (!s) return top;
        return { title: this.itemLabel(s), back: top, items: [{ id: 'drop', label: 'Drop' }, { id: 'back', label: 'Back' }],
          onPick: k => { if (k === 'drop') this.dropSlot(id); return this.backpackMenu(); } }; } };
    return top;
  }
  openBackpack(padDown) { this.menu.openPicker(this.backpackMenu(), padDown); }

  // ---------------------------------------------------------------- pickup / drop rules (backpack.json rules)
  takeFrom(c, i) {
    const it = c.items[i]; if (!it) return false;
    const W = this.weapon, I = this.inv, P = this.player;
    let ok = true;
    if (it.kind === 'ammo') { const left = I.addAmmo(it.id, it.n); if (left === it.n) { this.hud.toast('Backpack full'); return false; } if (left > 0) { it.n = left; this.hud.toast(`Took ${this.labels[it.id]} (${left} left: pack full)`); this._done(c); return true; } }
    else if (it.kind === 'attachment') { if (I.addAttachment(it.id)) { this.hud.toast('Backpack full'); return false; } }
    else if (it.kind === 'melee') { const old = I.setMelee(it.id); this.melee.setWeapon(it.id); this._buildMeleeView(); if (old && old !== it.id) this.loot.drop({ kind: 'melee', id: old, n: 1 }, P.pos); }
    else if (it.kind === 'gun') ok = this._takeGun(it);
    if (!ok) return false;
    this.loot.take(c, i); this._done(c);
    this.hud.toast(`Took ${this.itemLabel(it)}`); this.rumble.play('pickup');
    return true;
  }
  _takeGun(it) {
    const W = this.weapon, I = this.inv, held = W.pending || W.active;
    if (!W.guns[it.id]) return false;
    if (W.slots.includes(it.id)) { // same gun = one magazine of its ammo (ammo.json duplicate_gun_gives)
      const mags = this.data.ammo.duplicate_gun_gives?.mags ?? 1, t = I.ammoTypeOf(it.id), n = mags * W.magSizeOf(it.id);
      if (t) { const left = I.addAmmo(t, n); if (left === n) { this.hud.toast('Backpack full'); return false; } }
      return true;
    }
    const free = W.slots.indexOf(null);
    if (free >= 0) { W.slots[free] = it.id; W.guns[it.id].ammo = it.loaded ?? 0; return true; }
    // both slots full: swap with the held gun, the old one is dropped (with what is left in its magazine)
    const k = W.slots.indexOf(held), old = W.guns[held];
    this.loot.drop({ kind: 'gun', id: held, n: 1, loaded: old.ammo }, this.player.pos);
    W.slots[k] = it.id; W.slotIdx = k; W.guns[it.id].ammo = it.loaded ?? 0; W._beginSwitch(it.id);
    return true;
  }
  dropSlot(id) {
    const I = this.inv, W = this.weapon, P = this.player;
    if (id === 'melee') { if (!I.melee) return; const old = I.setMelee(null); this.melee.setWeapon(null); this.melee.id = null; this._buildMeleeView(); this.loot.drop({ kind: 'melee', id: old, n: 1 }, P.pos); }
    else if (/^gun\d$/.test(id)) {
      const k = +id[3], g = W.slots[k]; if (!g || W.slots.filter(Boolean).length < 2) { this.hud.toast('Keep at least one gun'); return; }
      this.loot.drop({ kind: 'gun', id: g, n: 1, loaded: W.guns[g].ammo }, P.pos); W.slots[k] = null;
      if ((W.pending || W.active) === g) { const o = W.slots.findIndex(Boolean); W.slotIdx = o; W._beginSwitch(W.slots[o]); }
    } else { const it = I.drop(+id); if (!it) return; this.loot.drop(it, P.pos); }
    this.hud.toast('Dropped'); this.sfx?.ui?.();
  }
  _done(c) { this._syncMarker(c); this._hud(true); }

  // ---------------------------------------------------------------- world markers (models by modelId, else boxes)
  _modelFor(it) {
    const pk = this.data.pickups?.pickups?.[it.id];
    const id = pk?.model || (it.kind === 'ammo' ? this.data.cfg.models?.ammo?.[it.id] : it.kind === 'melee' ? this.melee.defs[it.id]?.model : null);
    if (id && this.specs?.models?.[id]) { try { const m = buildModel(this.specs, id); if (pk?.rot_deg) m.rotation.set(...pk.rot_deg.map(d => d * Math.PI / 180)); if (pk?.offset) m.position.set(...pk.offset); const g = new this.THREE.Group(); g.add(m); g.userData.modelId = id; return g; } catch { /* placeholder */ } }
    return this._box(it.kind, id);
  }
  _box(kind, modelId = null) {
    const PH = this.data.cfg.placeholder || {}, s = PH.size_m?.[kind] || [0.2, 0.12, 0.14], col = PH.colors?.[kind] || [0.5, 0.5, 0.5];
    const m = new this.THREE.Mesh(new this.THREE.BoxGeometry(...s), new this.THREE.MeshLambertMaterial({ color: new this.THREE.Color(...col) }));
    m.position.y = s[1] / 2; m.userData.modelId = modelId; m.userData.placeholder = true;
    const g = new this.THREE.Group(); g.add(m); return g;
  }
  _syncMarker(c) {
    const old = this.markers.get(c.id); if (old) { this.root.remove(old); this.markers.delete(c.id); }
    if (!c.items.length || (c.crate && !c.opened)) return;
    const g = c.ground ? this._box('bag', this.data.cfg.models?.ground_drop) : this._modelFor(c.items[0]);
    g.position.set(c.pos[0], c.ground ? c.pos[1] : c.pos[1], c.pos[2]); g.userData.container = c.id;
    this.root.add(g); this.markers.set(c.id, g);
  }

  // ---------------------------------------------------------------- melee viewmodel (placeholder box, layer 1)
  _buildMeleeView() {
    const T = this.THREE, cam = this.player.eye;
    if (this.meleeView) cam.remove(this.meleeView);
    const id = this.inv.melee, def = id && this.melee.defs[id];
    if (!def) { this.meleeView = null; return; }
    const v = (def.model && this.specs?.models?.[def.model]) ? (() => { try { const g = new T.Group(); g.add(buildModel(this.specs, def.model)); return g; } catch { return this._box('melee', def.model); } })() : this._box('melee', def.model);
    const MV = this.data.cfg.placeholder?.melee_view || {};
    v.position.set(...(MV.pos || [0.22, -0.22, -0.42])); v.visible = false;
    v.traverse(o => o.layers.set(1));
    cam.add(v); this.meleeView = v; this.viewT = 1;
  }

  // ---------------------------------------------------------------- per frame
  update(dt, st) {
    const P = this.player;
    this.melee.update(dt);
    if (this.melee.swing) { const e = new this.THREE.Vector3(), f = new this.THREE.Vector3(); P.eye.getWorldPosition(e); P.eye.getWorldDirection(f); this.melee.aim({ x: e.x, y: e.y, z: e.z }, { x: f.x, y: f.y, z: f.z }); }
    if (this.meleeView) { // swing pose (scavenge.json placeholder.melee_view.swing_deg: start / end, tunable)
      const MV = this.data.cfg.placeholder?.melee_view || {}, sw = MV.swing_deg || [-35, 70], busy = !!this.melee.swing;
      this.viewT = busy ? Math.min(1, (this.viewT || 0) + dt / Math.max(0.1, (this.melee.def?.interval_s ?? 0.5) * 0.6)) : 1;
      this.meleeView.visible = busy && !P.thirdPerson;
      this.meleeView.rotation.set(0, 0, (sw[0] + (sw[1] - sw[0]) * this.viewT) * Math.PI / 180);
      if (busy) this.weapon.view.visible = false;
    }
    this._hud(false, dt);
  }
  driving(truck) { if (truck) this.rumble.engine(Math.min(1, Math.abs(truck.speed) / (truck.T?.max_speed || 20))); }
  _hud(force, dt = 0) {
    this.hudT = (this.hudT || 0) - dt; if (!force && this.hudT > 0) return; this.hudT = 0.15;
    const W = this.weapon, I = this.inv, S = this.player.stamina, t = I.ammoTypeOf(W.active);
    const bar = S ? Math.round(10 * S.value / S.max) : 0;
    this.hudEl.textContent = `${t ? `${this.labels[t]} ${I.ammo(t)}` : 'no ammo type'}  ·  STAMINA ${'█'.repeat(bar)}${'░'.repeat(10 - bar)}${S?.exhausted ? ' EXHAUSTED' : ''}  ·  PACK ${I.slots.filter(Boolean).length}/${I.slots.length}${I.melee ? `  ·  ${this.melee.defs[I.melee]?.label || I.melee}` : ''}`;
  }
  get state() { return { seed: this.seed, slots: [...this.weapon.slots], inv: this.inv.toJSON(), stamina: this.player.stamina?.value, containers: this.loot.list.length, remaining: this.loot.remaining }; }
}
