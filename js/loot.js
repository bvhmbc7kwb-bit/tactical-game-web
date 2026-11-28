// [3.0] Scavenging: loot containers + the loot pickup interactable provider. Pure logic (no three.js, no DOM):
// tools/tests/loot30.mjs. Data (all from other bots, read as-is):
//   data/loot/loot_tables.json (Tactician)  tiers per building, containers.count / kinds, empty_chance, rolls, weights
//                                            (guns / attachments / ammo / melee), run caps, guarantees
//   data/maps/loot_points.json (Cartographer) WHERE a container may be: buildings[id].points[] { id, world, container,
//                                            buildingType, rarity }
//   data/maps/city.json crates               the 10 street crates (tier street_crate, per_crate)
//   data/items/ammo.json                     pickup_rounds per ammo type, loaded_on_find for guns
// rollLoot(): once per run with a seed (no respawn, no re-roll). Item = { kind: gun | attachment | ammo | melee, id, n,
// loaded? }. Loot (the provider): usable(pos, fwd) -> nearest container in reach and roughly faced (main.js
// interactables: one more provider), take(c, i), drop(item, pos) -> a ground container where the player stands.

export function rng(seed) {
  let a = typeof seed === 'number' ? seed >>> 0 : [...String(seed)].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0, 2166136261);
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const randInt = (R, [a, b]) => a + Math.floor(R() * (b - a + 1));
const GROUPS = { guns: 'gun', attachments: 'attachment', ammo: 'ammo', melee: 'melee' };

/** Every container candidate in the world: building points (loot_points.json) + street crates (city.json). */
export function collectContainers(tables, points, crates = []) {
  const out = [];
  for (const [bid, b] of Object.entries(points?.buildings || {})) {
    const tier = b.buildingType || tables.building_tiers?.[bid];
    for (const p of b.points || []) out.push({ id: p.id, building: bid, tier: p.buildingType || tier, kind: p.container || null, rarity: p.rarity || 'common', pos: [...(p.world || p.pos)], floor: p.floor ?? 0, tags: [].concat(p.tags || p.pointTags || p.pointTag || []) });
  }
  const ct0 = tables.building_tiers?.ammo_crate || 'street_crate';
  for (const c of crates) {
    if ((c.mode || 'loot') !== 'loot') continue; // 'random' = the mystery box (not a loot container), 'pick' = legacy 2.8 picker
    out.push({ id: c.id, building: c.id, tier: c.buildingType || ct0, kind: c.prop || 'ammo_crate', rarity: c.rarity || 'common', pos: [c.pos[0], (c.pos[1] || 0) + 0.55, c.pos[2]], crate: true, tags: [].concat(c.tags || c.pointTags || c.pointTag || []) });
  }
  return out;
}

/** Roll the run: picks the live containers per building and their contents. Returns the live containers with items. */
/** [3.0] The run's guarantee list. loot_tables.json top-level `guarantees` ({ id, class, count, pointTag }) is the source;
 * `class` maps to gun ids via `classes` (data/scavenge.json loot.classes). rules.guarantees entries whose id is in
 * `superseded` (scavenge.json loot.superseded_guarantees: the old nearest-buildings long_gun_near) are dropped; the
 * rest (pistol_ammo) still apply. */
export function guaranteeList(tables, { classes = {}, superseded = [] } = {}) {
  const top = (tables.guarantees || []).map(g => g.class ? { ...g, what: 'gun', ids: classes[g.class] || [], min: g.count ?? g.min ?? 1 } : { ...g, min: g.count ?? g.min });
  const topIds = new Set(top.map(g => g.id));
  const old = (tables.rules?.guarantees || []).filter(g => !superseded.includes(g.id) && !topIds.has(g.id));
  return top.filter(g => (g.ids || []).length).concat(old);
}

export function rollLoot(tables, candidates, { seed = 1, ammo = null, magSize = () => 0, classes = null, superseded = [], exclude = [] } = {}) {
  // [3.0] exclude: item ids that never roll or get guaranteed (scavenge.json loot.excluded_until_3_2: consumables). Only the four
  // GROUPS (guns / attachments / ammo / melee) ever roll, so a consumables weight group in loot_tables.json is ignored as well.
  const EX = new Set(exclude);
  const R = rng(seed), T = tables.tiers || {}, caps = tables.rules?.caps || {}, count = {};
  const ids = { gun: new Set(Object.keys(caps.guns || {})) };
  const ammoT = Object.fromEntries((ammo?.types || []).map(t => [t.id, t]));
  const capOf = (kind, id) => (kind === 'gun' ? caps.guns : kind === 'attachment' ? caps.attachments : kind === 'melee' ? caps.melee : null)?.[id] ?? Infinity;
  const make = (kind, id) => {
    if (kind === 'ammo') return { kind, id, n: randInt(R, ammoT[id]?.pickup_rounds || [1, 1]) };
    if (kind === 'gun') { const f = ammo?.loaded_on_find || [1, 1]; return { kind, id, n: 1, loaded: Math.min(magSize(id), Math.ceil(magSize(id) * (f[0] + R() * (f[1] - f[0])))) }; }
    return { kind, id, n: 1 };
  };
  const pick = (tier, only = null) => { // only: weight groups the container kind may roll (container_kinds[kind].groups); null = all four
    const list = []; let sum = 0;
    for (const [g, kind] of Object.entries(GROUPS)) if (!only || only.includes(g)) for (const [id, w] of Object.entries(tier.weights?.[g] || {})) if (w > 0 && !EX.has(id)) { list.push([kind, id, w]); sum += w; }
    for (let tries = 0; tries < 6 && sum > 0; tries++) {
      let x = R() * sum, e = list[list.length - 1]; for (const it of list) { x -= it[2]; if (x < 0) { e = it; break; } }
      const k = `${e[0]}:${e[1]}`; if ((count[k] || 0) < capOf(e[0], e[1])) { count[k] = (count[k] || 0) + 1; return make(e[0], e[1]); }
    }
    return make('ammo', 'ammo_9mm'); // over the cap 5 times: becomes 9mm (loot_tables rules.caps)
  };
  // live containers per building
  const byB = {}; for (const c of candidates) (byB[c.building] ||= []).push(c);
  const live = [];
  for (const list of Object.values(byB)) {
    const tier = T[list[0].tier]; if (!tier) continue;
    const C = tier.containers || {}, kinds = new Set(C.kinds || []);
    const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(R() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
    // the tier's container kinds first (Cartographer's furniture points), then any other point of the building
    const pool = C.per_crate ? list : shuffle(list.filter(c => kinds.has(c.kind))).concat(shuffle(list.filter(c => !kinds.has(c.kind))));
    const chosen = C.per_crate ? list : pool.slice(0, Math.min(randInt(R, C.count || [1, 1]), pool.length));
    for (const c of chosen) {
      const items = [];
      // [3.0] container_kinds (loot_tables.json): a point of a light storage kind (shelf_unit, desk, ...) rolls the kind's own per-tier
      // empty_chance / rolls and only its groups (ammo + attachments, no consumables). Any other kind uses the tier as before.
      // kind undefined / not in defs: only=null, empty_chance/rolls = the building tier (2.8 / 3.0 default).
      // kind in defs: always that kind's groups, even when this building has no per-tier override (rolls then fall back to the tier).
      const kd = tables.container_kinds?.defs?.[c.kind], kt = kd?.tiers?.[c.tier], only = kd ? (kd.groups || tables.container_kinds.groups || null) : null;
      if (R() >= (kt?.empty_chance ?? tier.empty_chance ?? 0)) { const n = randInt(R, kt?.rolls || tier.rolls || [1, 1]); for (let i = 0; i < n; i++) items.push(pick(tier, only)); }
      live.push({ ...c, items, searched: false });
    }
  }
  // guarantees (generic, data-driven; list from guaranteeList): every entry is { what: gun | attachment |
  // melee | ammo, ids, min (copies, default 1) | min_rounds (ammo), scope }. Scope = tiers ('all' | [tier ids]) and/or
  // pointTag (Cartographer's loot_points tags) and/or buildings ([ids]). A missed guarantee converts a random non-empty
  // pick in scope, else fills an empty live container in scope, else lights up a candidate point in scope; run caps
  // stay respected (a copy outside the scope is moved in when every id is at its cap).
  const KIND = { gun: 'gun', guns: 'gun', attachment: 'attachment', attachments: 'attachment', melee: 'melee', ammo: 'ammo' };
  const inScope = g => c => (g.tiers == null || g.tiers === 'all' || [].concat(g.tiers).includes(c.tier))
    && (g.pointTag == null || (c.tags || []).includes(g.pointTag)) && (g.buildings == null || g.buildings.includes(c.building));
  for (const g of guaranteeList(tables, { classes: classes || {}, superseded })) {
    if (!KIND[g.what] && g.what != null) continue; // [3.0] e.g. a consumable guarantee: not before 3.2
    const kind = KIND[g.what] || (ids.gun?.has?.(g.ids?.[0]) ? 'gun' : 'ammo'), ids0 = (g.ids || []).filter(x => !EX.has(x)), inT = inScope(g);
    if (!ids0.length) continue;
    const scopeLive = () => live.filter(inT);
    const host = () => { // a container in scope to put something in
      const sl = scopeLive(), empty = sl.filter(c => !c.items.length);
      if (empty.length) return empty[Math.floor(R() * empty.length)];
      const spare = candidates.filter(c => inT(c) && !live.some(l => l.id === c.id));
      if (spare.length) { const c = { ...spare[Math.floor(R() * spare.length)], items: [], searched: false }; live.push(c); return c; }
      return sl.length ? sl[Math.floor(R() * sl.length)] : null;
    };
    if (kind === 'ammo') {
      const have = () => scopeLive().reduce((a, c) => a + c.items.filter(it => it.kind === 'ammo' && ids0.includes(it.id)).reduce((x, it) => x + it.n, 0), 0);
      const want = g.min_rounds ?? (g.min ?? 1) * ((ammoT[ids0[0]]?.pickup_rounds || [1, 1])[0]);
      for (let guard = 0; have() < want && guard < 100; guard++) { const c = scopeLive().filter(x => x.items.length)[0] && R() < 0.5 ? scopeLive()[Math.floor(R() * scopeLive().length)] : host(); if (!c) break; c.items.push({ kind: 'ammo', id: ids0[0], n: (ammoT[ids0[0]]?.pickup_rounds || [1, 1])[1] }); }
      continue;
    }
    const copies = () => scopeLive().reduce((a, c) => a + c.items.filter(it => it.kind === kind && ids0.includes(it.id)).length, 0);
    for (let guard = 0; copies() < (g.min ?? 1) && guard < 20; guard++) {
      let free = ids0.filter(x => (count[`${kind}:${x}`] || 0) < capOf(kind, x));
      if (!free.length) { // every id at its run cap: move one copy from outside the scope (it becomes 9mm there)
        const far = live.find(c => !inT(c) && c.items.some(it => it.kind === kind && ids0.includes(it.id) && !it.guaranteed));
        if (!far) break;
        const k = far.items.findIndex(it => it.kind === kind && ids0.includes(it.id) && !it.guaranteed); count[`${kind}:${far.items[k].id}`]--; free = [far.items[k].id]; far.items[k] = make('ammo', 'ammo_9mm');
      }
      const id = free[Math.floor(R() * free.length)], it = { ...make(kind, id), guaranteed: g.id || true }; count[`${kind}:${id}`] = (count[`${kind}:${id}`] || 0) + 1;
      const conv = x => !x.guaranteed && !(x.kind === kind && ids0.includes(x.id)); // never undo another guarantee
      const full = scopeLive().filter(c => c.items.some(conv));
      if (full.length) { const c = full[Math.floor(R() * full.length)], ks = c.items.map((x, k) => k).filter(k => conv(c.items[k])), k = ks[Math.floor(R() * ks.length)], old = c.items[k]; if (old.kind !== 'ammo') count[`${old.kind}:${old.id}`]--; c.items[k] = it; }
      else { const c = host(); if (!c) break; c.items.push(it); }
      g.fired = (g.fired || 0) + 1;
    }
  }
  return live;
}

export class Loot {
  constructor(containers = [], cfg = {}) { this.list = containers; this.cfg = { reach_m: 1.8, ...cfg }; this.drops = 0; this.onChange = null; }
  /** Interactable provider: the container in reach (feet `pos`, view `fwd`) with something to do, or null. */
  usable(pos, fwd) {
    let best = null, bd = Infinity;
    for (const c of this.list) {
      if (c.searched && !c.items.length) continue;
      if (c.crate && !c.opened) continue; // [3.0] a street crate's contents show once its lid is searched (crates.onLoot)
      const dx = c.pos[0] - pos.x, dz = c.pos[2] - pos.z, dy = c.pos[1] - pos.y, d = Math.hypot(dx, dz);
      if (d > this.cfg.reach_m || dy < -0.5 || dy > 2.3) continue;
      const fl = Math.hypot(fwd.x, fwd.z) || 1; if (d > 0.35 && (dx * fwd.x + dz * fwd.z) / (d * fl) < 0.4) continue;
      if (d < bd) { bd = d; best = c; }
    }
    return best;
  }
  take(c, i) { const it = c.items.splice(i, 1)[0] || null; c.searched = true; this.onChange?.(c); return it; }
  /** Lay an item in the world where the player stands (ground container, stays for the run). */
  drop(item, pos) {
    const c = { id: `drop_${++this.drops}`, building: null, tier: null, kind: 'ground', pos: [pos.x, pos.y, pos.z], items: [item], searched: true, ground: true };
    this.list.push(c); this.onChange?.(c); return c;
  }
  get remaining() { return this.list.reduce((a, c) => a + c.items.length, 0); }
}
