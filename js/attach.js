// [3.0] Equip / unequip found attachments from the backpack onto compatible guns (behind flags.scavenging).
// Data (Tactician, the source of truth — no hardcoded stats): data/attachments.json (`id`, `slot`, `fits`, `label`;
// effects stay in js/weapon.js) and data/weapons.json (`slots` sockets: a gun must have the slot). One attachment per
// slot. Equipping onto an occupied slot swaps: the old attachment goes back to the pack, or drops in the world if the
// pack is full. Unequip is the same. A drum coming off dumps leftover rounds into the pack (or onto the ground).
// Pure logic (no three.js, no DOM): tools/tests/attach30.mjs. js/scavenge.js builds the shared menu (D-pad / A / B)
// from attMenu / gunMenu and parks drops through js/loot.js.

export const ATT_SLOTS = ['optic', 'muzzle', 'mag', 'light'];
export const SLOT_LABEL = { optic: 'Optic', muzzle: 'Muzzle', mag: 'Magazine', light: 'Light' };

/** True when attachment `attId` mounts on `gun` (fits list + the gun has that slot socket). */
export function fits(attDefs, weapons, attId, gun) {
  const a = attDefs?.[attId], w = weapons?.[gun];
  return !!(a && gun && (a.fits || []).includes(gun) && (!w?.slots || w.slots[a.slot]));
}

export class Attachments {
  /**
   * @param {object} o
   * @param {object} o.inv            js/inventory.js Inventory
   * @param {object} o.attDefs        id -> attachments.json entry
   * @param {object} o.weapons        id -> { label, slots }
   * @param {function(): string[]} o.carried  weapon-slot gun ids (holes are null)
   * @param {function(string,string): string|null} o.getAtt
   * @param {function(string,string,string|null): void} o.setAtt
   * @param {function(): void} [o.apply]      weapon.applyAttachments
   * @param {function(string): number} [o.magSizeOf]
   * @param {function(string): number} [o.ammoOf]
   * @param {function(string,number): void} [o.setAmmo]
   * @param {function(object): void} o.drop   ({ kind, id, n }) onto the ground
   * @param {function(string): void} [o.toast]
   * @param {function(): void} [o.sfx]
   * @param {function(string): void} [o.onDrop]  pack-slot drop, used by attMenu
   */
  constructor(o) { Object.assign(this, o); this.toast = o.toast || (() => {}); }
  /** `back` may be picker opts or a function that returns a fresh page (the live backpack). */
  resolve(back) { return typeof back === 'function' ? back() : back; }

  def(id) { return this.attDefs[id]; }
  label(id) { return this.attDefs[id]?.label || id; }
  gunLabel(g) { return this.weapons[g]?.label || g; }
  held() { return (this.carried() || []).filter(Boolean); }
  fits(attId, gun) { return fits(this.attDefs, this.weapons, attId, gun); }
  loadout(gun) { const o = {}; for (const s of ATT_SLOTS) o[s] = this.getAtt(gun, s) || null; return o; }
  /** Where `attId` is already mounted on a carried gun, or null. */
  mounted(attId) {
    for (const g of this.held()) for (const s of ATT_SLOTS) if (this.getAtt(g, s) === attId) return { gun: g, slot: s };
    return null;
  }

  /** Put attachment `id` in the pack, or drop it if the pack is full. @returns {'pack'|'drop'|'none'} */
  park(id) {
    if (!id) return 'none';
    if (this.inv.addAttachment(id) === 0) return 'pack';
    this.drop({ kind: 'attachment', id, n: 1 });
    return 'drop';
  }

  /** Rounds above the new magazine cap (drum taken off) go to the pack, then the ground. */
  overflow(gun) {
    if (!this.magSizeOf || !this.ammoOf || !this.setAmmo) return;
    const cap = this.magSizeOf(gun), have = this.ammoOf(gun);
    if (!(have > cap)) return;
    const extra = have - cap; this.setAmmo(gun, cap);
    const t = this.inv.ammoTypeOf?.(gun); if (!t) return;
    const left = this.inv.addAmmo(t, extra);
    if (left > 0) this.drop({ kind: 'ammo', id: t, n: left });
  }

  /**
   * Equip `attId` onto `gun`. Source is the pack, or the same attachment already mounted on another carried gun.
   * @returns {{ ok: boolean, reason?: string, swapped?: string|null, parked?: 'pack'|'drop'|null }}
   */
  equip(attId, gun) {
    const a = this.def(attId);
    if (!a) return { ok: false, reason: 'unknown' };
    if (!this.held().includes(gun)) { this.toast('You are not carrying that gun'); return { ok: false, reason: 'not_carrying' }; }
    if (!this.fits(attId, gun)) { this.toast(`${this.label(attId)} does not fit the ${this.gunLabel(gun)}`); return { ok: false, reason: 'incompatible' }; }

    const fromPack = this.inv.hasAttachment(attId);
    const fromGun = this.mounted(attId);
    if (fromGun && fromGun.gun === gun) return { ok: false, reason: 'already' };
    if (!fromPack && !fromGun) { this.toast(`${this.label(attId)} is not in the pack`); return { ok: false, reason: 'not_in_pack' }; }

    const old = this.getAtt(gun, a.slot) || null;
    if (fromPack) this.inv.removeAttachment(attId);
    else { this.setAtt(fromGun.gun, fromGun.slot, null); this.overflow(fromGun.gun); }

    this.setAtt(gun, a.slot, attId);
    this.overflow(gun);
    const parked = old && old !== attId ? this.park(old) : null;
    this.apply?.(); this.sfx?.();
    if (parked === 'drop') this.toast(`Equipped ${this.label(attId)}; ${this.label(old)} dropped (pack full)`);
    else if (parked === 'pack') this.toast(`Equipped ${this.label(attId)}; ${this.label(old)} back in the pack`);
    else this.toast(`Equipped ${this.label(attId)} on the ${this.gunLabel(gun)}`);
    return { ok: true, swapped: old && old !== attId ? old : null, parked };
  }

  /** Unequip the attachment in `slotOrId` on `gun` (slot name or attachment id). */
  unequip(gun, slotOrId) {
    const slot = ATT_SLOTS.includes(slotOrId) ? slotOrId : this.def(slotOrId)?.slot;
    if (!slot) return { ok: false, reason: 'unknown' };
    const id = this.getAtt(gun, slot);
    if (!id) return { ok: false, reason: 'empty' };
    this.setAtt(gun, slot, null);
    this.overflow(gun);
    const parked = this.park(id);
    this.apply?.(); this.sfx?.();
    this.toast(parked === 'drop' ? `${this.label(id)} dropped (pack full)` : `${this.label(id)} back in the pack`);
    return { ok: true, id, parked };
  }

  /** Shared-menu picker for an attachment in the pack. `onDrop` is called when the player picks Drop. */
  attMenu(attId, back, onDrop) {
    const a = this.def(attId);
    const guns = this.held().filter(g => this.fits(attId, g));
    const items = [
      ...guns.map(g => ({ id: `equip:${g}`, label: `Equip on ${this.gunLabel(g)}`, note: this.getAtt(g, a.slot) ? `swap ${this.label(this.getAtt(g, a.slot))}` : '', tag: 'A' })),
      ...(guns.length ? [] : [{ id: 'nofit', label: `Fits: ${(a?.fits || []).map(g => this.gunLabel(g)).join(', ') || 'nothing'}`, note: 'you are not carrying a compatible gun' }]),
      { id: 'drop', label: 'Drop', tag: 'A' },
      { id: 'back', label: 'Back', tag: 'B' },
    ];
    return {
      title: this.label(attId), note: 'D-pad moves · A = equip / unequip / drop · B = back', back, items,
      onPick: id => {
        if (id === 'drop') { onDrop?.(); return this.resolve(back); }
        if (id === 'back' || id === 'nofit') return this.resolve(back);
        if (id.startsWith('equip:')) { this.equip(attId, id.slice(6)); return this.resolve(back); }
        return this.resolve(back);
      },
    };
  }

  /** Shared-menu picker for a carried gun: A unequips a mounted attachment, B back. */
  gunMenu(gun, back) {
    const lo = this.loadout(gun), slots = this.weapons[gun]?.slots || {};
    const items = [
      ...ATT_SLOTS.filter(s => slots[s]).map(s => ({ id: s, label: `${SLOT_LABEL[s]}: ${lo[s] ? this.label(lo[s]) : 'none'}`, tag: lo[s] ? 'A unequip' : '' })),
      { id: 'back', label: 'Back', tag: 'B' },
    ];
    const menu = () => this.gunMenu(gun, back);
    return {
      title: this.gunLabel(gun), note: 'A = unequip · B = back', back, items,
      onPick: id => {
        if (id === 'back' || !lo[id]) return id === 'back' ? this.resolve(back) : menu();
        this.unequip(gun, id);
        return menu();
      },
    };
  }
}
