// [3.0] Scavenging: backpack inventory. Pure logic (no three.js, no DOM) so tools/tests/inventory30.mjs runs it in node.
// Data (Tactician's, the source of truth): data/player/backpack.json (slot count, start), data/items/ammo.json (ammo
// types: guns, stack = rounds per slot, cap_total, start reserve), data/items/melee.json (start melee id).
// Rules (backpack.json): guns are NOT in the pack (two weapon slots, js/scavenge.js), melee has its own slot
// (`melee`), the pack holds ammo stacks (one stack = one slot, a partial stack still takes a slot) and spare attachments
// (one per slot). Ammo tops up partial stacks first, then takes new slots; what does not fit is returned (it stays in the
// container). Reloading takes rounds from the pack (takeFor), partial stacks first.
//   addAmmo(id, n) / addAttachment(id) / add({ kind, id, n }) -> how many did NOT fit (0 = all taken)
//   drop(slot, n)  -> { kind, id, n } removed (the caller lays it in the world, js/loot.js)
//   setMelee(id)   -> the previous melee id (dropped by the caller) | null
// onChange(fn) is called after every change (HUD / menu refresh).

export class Inventory {
  constructor({ ammo, backpack, melee } = {}) {
    this.types = Object.fromEntries((ammo?.types || []).map(t => [t.id, t]));
    this.gunAmmo = {}; for (const t of ammo?.types || []) for (const g of t.guns || []) this.gunAmmo[g] = t.id;
    this.cfg = { backpack, ammo, melee };
    this.slots = new Array(backpack?.slots ?? 8).fill(null); // { kind: 'ammo' | 'attachment', id, n } | null
    this.melee = null; // melee slot (melee.json weapon id)
    this.listeners = [];
  }
  /** Start state from the data: reserve ammo (ammo.json start.reserve, else backpack.json start.ammo), start melee. */
  reset() {
    this.slots.fill(null); this.melee = this.cfg.melee?.start ?? null;
    const res = this.cfg.ammo?.start?.reserve || this.cfg.backpack?.start?.ammo || {};
    for (const [id, n] of Object.entries(res)) if (n > 0) this.addAmmo(id, n);
    for (const a of this.cfg.backpack?.start?.attachments || []) this.addAttachment(a);
    this._changed(); return this;
  }
  onChange(f) { this.listeners.push(f); }
  _changed() { for (const f of this.listeners) f(this); }

  // ---- ammo per type
  ammo(id) { return this.slots.reduce((a, s) => a + (s && s.kind === 'ammo' && s.id === id ? s.n : 0), 0); }
  stackOf(id) { return Math.max(1, this.types[id]?.stack ?? 1); }
  capOf(id) { return this.types[id]?.cap_total ?? Infinity; }
  ammoTypeOf(gun) { return this.gunAmmo[gun] || null; }
  ammoFor(gun) { const t = this.ammoTypeOf(gun); return t ? this.ammo(t) : 0; }
  addAmmo(id, n) {
    n = Math.floor(n); if (!this.types[id] || !(n > 0)) return Math.max(0, n || 0);
    let left = Math.min(n, Math.max(0, this.capOf(id) - this.ammo(id))); const over = n - left, max = this.stackOf(id);
    for (const s of this.slots) if (left && s && s.kind === 'ammo' && s.id === id && s.n < max) { const k = Math.min(max - s.n, left); s.n += k; left -= k; }
    for (let i = 0; i < this.slots.length && left; i++) if (!this.slots[i]) { const k = Math.min(max, left); this.slots[i] = { kind: 'ammo', id, n: k }; left -= k; }
    if (left + over !== n) this._changed();
    return left + over;
  }
  /** Take up to n rounds of ammo `id`, smallest stack first. Returns rounds taken. */
  takeAmmo(id, n) {
    let left = Math.max(0, Math.floor(n)); const want = left;
    const idx = this.slots.map((s, i) => i).filter(i => this.slots[i]?.kind === 'ammo' && this.slots[i].id === id).sort((a, b) => this.slots[a].n - this.slots[b].n);
    for (const i of idx) { if (!left) break; const s = this.slots[i], k = Math.min(s.n, left); s.n -= k; left -= k; if (!s.n) this.slots[i] = null; }
    if (left !== want) this._changed();
    return want - left;
  }
  /** Rounds for gun `gun` from its ammo type: how many were taken (<= n). */
  takeFor(gun, n) { const t = this.ammoTypeOf(gun); return t ? this.takeAmmo(t, n) : 0; }

  // ---- attachments + generic
  attachments() { return this.slots.filter(s => s?.kind === 'attachment').map(s => s.id); }
  hasAttachment(id) { return this.slots.some(s => s?.kind === 'attachment' && s.id === id); }
  addAttachment(id) { const i = this.slots.indexOf(null); if (i < 0) return 1; this.slots[i] = { kind: 'attachment', id, n: 1 }; this._changed(); return 0; }
  removeAttachment(id) { const i = this.slots.findIndex(s => s?.kind === 'attachment' && s.id === id); if (i < 0) return false; this.slots[i] = null; this._changed(); return true; }
  get used() { return this.slots.filter(Boolean).length; }
  get free() { return this.slots.length - this.used; }
  /** Room for at least one more of this pick? */
  canAdd(kind, id) {
    if (kind === 'ammo') return this.ammo(id) < this.capOf(id) && (this.free > 0 || this.slots.some(s => s?.kind === 'ammo' && s.id === id && s.n < this.stackOf(id)));
    if (kind === 'attachment') return this.free > 0;
    return false;
  }
  /** A loot pick { kind: 'ammo' | 'attachment', id, n }: leftover count (guns + melee are handled by js/scavenge.js). */
  add(p) { return p.kind === 'ammo' ? this.addAmmo(p.id, p.n) : p.kind === 'attachment' ? this.addAttachment(p.id) : (p.n ?? 1); }
  /** Take n (default all) out of slot i: { kind, id, n } or null. */
  drop(i, n = Infinity) {
    const s = this.slots[i]; if (!s) return null;
    const k = Math.min(s.n, Math.max(1, Math.floor(n)));
    s.n -= k; if (s.n <= 0) this.slots[i] = null;
    this._changed();
    return { kind: s.kind, id: s.id, n: k };
  }
  setMelee(id) { const old = this.melee; this.melee = id; this._changed(); return old; }
  toJSON() { return { slots: this.slots.map(s => s && { ...s }), melee: this.melee }; }
}
