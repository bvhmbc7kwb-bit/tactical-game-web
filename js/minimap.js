// [3.0] Minimap HUD: a standalone 2D-canvas overlay (NOT Three.js: no extra shader programs, geometries or draw calls).
// The static map (road grid, building footprints + names, spawn, named areas) is pre-rendered ONCE into an offscreen
// canvas; each tick (~15 Hz, data/hud.json minimap.refresh_hz) only blits a window of it and draws the player arrow
// (or the vehicle you drive) + parked vehicles. Under the map: X / Z in metres, storey, heading, building / area name,
// e.g. "X 112.4  Z -38.0  F2  270°  office", so a bug screenshot shows exactly where the player was.
// Data only: footprints from maps/buildings.json, storeys from each building map's floors, roads from maps/roadside.json,
// spawn from maps/city.json, everything else from data/hud.json. No per-building code.
// Hook (main.js, one line):  Minimap.attach({ version: VERSION, player, vehicles, buildings, roadside: roadside.layout, city, settings });
// Settings (bindings.js TOGGLES): minimapOn (default on), minimapCoords (coords-only: text without the map).
// Map orientation: north-up with up = world -z (the way the range shoots); heading 0 = -z, 90 = +x, clockwise.

const D2R = Math.PI / 180, TAU = Math.PI * 2;
const mod360 = d => ((d % 360) + 360) % 360;
const rectHas = (r, x, z) => x >= r[0] && x <= r[2] && z >= r[1] && z <= r[3];

/** Heading in degrees (0 = world -z, clockwise seen from above) of a player yaw (camera yaw, forward = (-sin, -cos)). */
export const playerHeading = yaw => mod360(-yaw / D2R);
/** Heading of a vehicle yaw (vehicle.js forward = (sin yaw, cos yaw)). */
export const vehicleHeading = yaw => mod360(180 - yaw / D2R);

/**
 * Bounding rect [x0, z0, x1, z1] of everything the shooting range uses, computed from the data so it cannot drift:
 * tuning.json targets (steel plates, dummies, crates, Texas star, display operators, paper lanes at their max slider
 * distance, distance markers incl. marker_extra_m), the firing line + room behind it, the listed range buildings
 * (buildings.json footprints) and the city.json crates of the range zone, plus margin_m on every side. Firing is toward -z.
 */
export function deriveRange(d, tuning, footprints, city) {
  const T = tuning.targets, xs = [], zs = [], pt = (x, z) => { xs.push(x); zs.push(z); };
  for (const k of ['plates', 'dummies', 'crates']) for (const [x, dist] of T[k] || []) pt(x, -dist);
  for (const o of T.display_operators || []) pt(o.x, -o.dist);
  if (T.star) { pt(T.star.x - (T.star.arm_m + T.star.plate_m), -T.star.dist); pt(T.star.x + (T.star.arm_m + T.star.plate_m), -T.star.dist); }
  const far = Math.max(T.paper?.max_m || 0, ...(T.marker_extra_m || []), ...['plates', 'dummies', 'crates'].flatMap(k => (T[k] || []).map(e => e[1])));
  for (const x of T.paper?.lanes_x || []) { const hw = (T.paper.sheet_m?.[1] || 0.8) / 2; pt(x - hw, -T.paper.max_m); pt(x + hw, -T.paper.max_m); }
  for (const x of T.markers_x || []) pt(x, -far); // marker signs / ground lines span markers_x at every distance up to `far`
  pt(Math.min(...xs), 0); pt(Math.max(...xs), d.behind_firing_line_m ?? 8); // firing line (z 0) + room behind it
  for (const id of d.include_buildings || []) { const f = footprints[id]; if (f) { pt(f[0], f[2]); pt(f[3], f[5]); } }
  for (const c of city.crates || []) if (c.zone === d.include_crate_zone) pt(c.pos[0], c.pos[2]);
  const m = d.margin_m ?? 3;
  return [Math.min(...xs) - m, Math.min(...zs) - m, Math.max(...xs) + m, Math.max(...zs) + m];
}

/** Pure lookup logic (no DOM): footprints, storeys, streets, areas -> name / floor / text. Unit-tested headless. */
export class MapIndex {
  /**
   * @param cfg       data/hud.json `minimap` block
   * @param footprints buildings.json `footprints` ({ id: [x0, y0, z0, x1, y1, z1] })
   * @param maps      building maps (siege-map objects; only id + floors + ceiling are read)
   * @param roadside  roadside.json layout (road.streets)
   * @param city      city.json (bounds, spawn, crates)
   * @param tuning    tuning.json (only for areas with `derive`: the range)
   */
  constructor(cfg, footprints, maps, roadside, city, tuning) {
    this.cfg = cfg; this.city = city; this.bounds = city.bounds;
    const byId = Object.fromEntries((maps || []).map(m => [m.id, m]));
    this.buildings = Object.entries(footprints || {}).map(([id, f]) => {
      const m = byId[id];
      const levels = m ? [...new Set((m.floors || []).map(fl => +fl.y0.toFixed(2)))].sort((a, b) => a - b) : [0];
      return { id, name: id.replace(/[-_]/g, ' '), rect: [f[0], f[2], f[3], f[5]], levels, roofY: m?.ceiling?.y ?? f[4] };
    });
    const R = cfg.road || { asphalt_m: 9, with_sidewalk_m: 12 };
    this.streets = (roadside?.road?.streets || []).map(s => {
      const ha = (s.asphalt_m ?? R.asphalt_m) / 2, hw = s.asphalt_m ? ha + (s.sidewalk_m ?? 2.5) : R.with_sidewalk_m / 2, x = s.axis === 'x'; // [3.1] per-street widths from roadside.json
      const box = h => x ? [s.from, s.line - h, s.to, s.line + h] : [s.line - h, s.from, s.line + h, s.to];
      const sn = cfg.names?.street_names?.[s.id];
      return { id: s.id, name: sn || `${s.id}${cfg.names?.street_suffix ?? ' st'}`, walk: box(hw), asphalt: box(ha) };
    });
    this.areas = (cfg.areas || []).map(a => {
      if (!a.derive) return { ...a };
      if (a.derive.from !== 'range') throw new Error(`minimap area ${a.id}: unknown derive.from ${a.derive.from}`);
      if (!tuning) throw new Error(`minimap area ${a.id}: derive needs tuning.json`);
      return { ...a, rect: deriveRange(a.derive, tuning, footprints || {}, city) };
    });
  }
  building(x, z) { return this.buildings.find(b => rectHas(b.rect, x, z)) || null; }
  /** Name: building footprint > named area > street (road + sidewalks) > default / off map. */
  nameAt(x, z) {
    const b = this.building(x, z); if (b) return b.name;
    for (const a of this.areas) if (rectHas(a.rect, x, z)) return a.name;
    for (const s of this.streets) if (rectHas(s.walk, x, z)) return s.name;
    return rectHas(this.bounds, x, z) ? (this.cfg.names?.default ?? 'open ground') : (this.cfg.names?.off_map ?? 'off map');
  }
  /** Storey label: F1.. inside a building (slabs at or below the feet), 'R' on its roof, else the ground label. */
  floorAt(x, y, z) {
    const F = this.cfg.floor || {}, b = this.building(x, z);
    if (!b) return F.ground_label ?? 'F1';
    if (y >= b.roofY - 0.1) return F.roof_label ?? 'R';
    let n = 0; for (const l of b.levels) if (y >= l - 0.02) n++;
    return `F${Math.max(1, n)}`;
  }
  /** The overlay line, from data/hud.json text.format. */
  text(x, y, z, heading) {
    const fmt = this.cfg.text?.format || 'X {x}  Z {z}  {floor}  {heading}\u00b0  {name}';
    return fmt.replace('{x}', x.toFixed(1)).replace('{z}', z.toFixed(1)).replace('{floor}', this.floorAt(x, y, z))
      .replace('{heading}', String(Math.round(heading) % 360)).replace('{name}', this.nameAt(x, z));
  }
}

const CSS = `
#minimap { position: absolute; right: max(16px, env(safe-area-inset-right)); top: max(56px, calc(env(safe-area-inset-top) + 44px)); pointer-events: none; text-align: right; z-index: 2; }
#minimap canvas { display: block; margin-left: auto; box-shadow: 0 0 0 1px rgba(255,255,255,.35); border-radius: 4px; background: #10151b; }
#minimap .mmText { margin-top: 3px; padding: 1px 4px; display: inline-block; border-radius: 4px; background: rgba(0,0,0,.45); color: #eef2f5; white-space: pre; font: 500 10px/1.25 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-variant-numeric: tabular-nums; text-shadow: 0 1px 2px #000; }
#minimap.off { display: none; }
#minimap.coords canvas { display: none; }
`;

export class Minimap {
  /**
   * Loads data/hud.json + maps/buildings.json, builds the DOM and starts the ~15 Hz loop. One call, no per-frame hook.
   * Returns the instance (also window.__minimap); `null` if hud.json has no minimap block.
   */
  static async attach(o) {
    const get = async u => { const r = await fetch(`${u}?v=${o.version || ''}`, { cache: 'no-cache' }); if (!r.ok) throw new Error(`${u} ${r.status}`); return r.json(); };
    const [hud, blist, tuning] = await Promise.all([get(o.hudUrl || 'data/hud.json'), get(o.buildingsUrl || 'data/maps/buildings.json'), o.tuning || get('data/tuning.json')]);
    if (!hud.minimap) return null;
    const mm = new Minimap({ ...o, cfg: hud.minimap, footprints: blist.footprints, tuning });
    mm.start();
    return mm;
  }

  /**
   * @param o.cfg, o.footprints   see MapIndex (cfg = hud.json minimap block)
   * @param o.buildings           Building instances ({map}) or plain building maps
   * @param o.roadside, o.city    roadside.json layout, city.json
   * @param o.player              { pos, yaw }
   * @param o.vehicles            [{ pos, yaw, driver }] (driver === player while you drive it)
   * @param o.settings            { minimapOn, minimapCoords } (bindings.js Settings)
   * @param o.root                parent element (default #hud, then #ui, then body)
   */
  constructor(o) {
    this.o = o; this.cfg = o.cfg; this.player = o.player; this.vehicles = o.vehicles || []; this.settings = o.settings || {};
    this.index = new MapIndex(this.cfg, o.footprints, (o.buildings || []).map(b => b.map || b), o.roadside, o.city, o.tuning);
    this.col = this.cfg.colors || {};
    this.size = this.cfg.size_px || 140;
    this.hz = this.cfg.refresh_hz || 15;
    this.dpr = Math.min(this.cfg.dpr_max || 2, (typeof devicePixelRatio === 'number' && devicePixelRatio) || 1);
    this.buf = Math.round(this.size * this.dpr);
    const b = this.index.bounds; this.b = { x0: b[0], z0: b[1], x1: b[2], z1: b[3] };
    this.view = this.cfg.view_m > 0 ? this.cfg.view_m : Math.max(this.b.x1 - this.b.x0, this.b.z1 - this.b.z0);
    this.follow = this.cfg.view_m > 0;
    const spanX = this.b.x1 - this.b.x0, spanZ = this.b.z1 - this.b.z0;
    // margin around the city so the view window always stays inside the image (follow: half a view; fixed: centre the shorter side)
    this.padX = this.follow ? this.view / 2 : (this.view - spanX) / 2; this.padZ = this.follow ? this.view / 2 : (this.view - spanZ) / 2;
    const s = this.buf / this.view; // offscreen pixels per metre = on-screen pixels per metre x dpr
    const w = spanX + 2 * this.padX, h = spanZ + 2 * this.padZ, cap = this.cfg.offscreen_max_px || 1400;
    this.scaleOff = Math.min(s, cap / Math.max(w, h)); // (only lowers the detail when the image would exceed the cap)
    this.stats = { renders: 0, staticRenders: 0, ticks: 0 };
    this.last = ''; this.pose = null; this._acc = 0; this._t = 0;
    this.buildDom(o.root);
    this.renderStatic();
  }

  buildDom(root) {
    const doc = globalThis.document; if (!doc) { this.el = null; return; }
    if (!doc.getElementById('minimapStyle')) { const st = doc.createElement('style'); st.id = 'minimapStyle'; st.textContent = CSS; (doc.head || doc.body || doc.documentElement).appendChild(st); }
    const el = this.el = doc.createElement('div'); el.id = 'minimap';
    const cv = this.canvas = doc.createElement('canvas'); cv.width = cv.height = this.buf; cv.style.width = cv.style.height = `${this.size}px`;
    const tx = this.textEl = doc.createElement('div'); tx.className = 'mmText';
    el.appendChild(cv); el.appendChild(tx);
    (root || doc.getElementById('hud') || doc.getElementById('ui') || doc.body).appendChild(el);
    this.ctx = cv.getContext('2d');
    this.applyFont();
  }
  applyFont() {
    if (!this.textEl) return;
    const coords = !!this.settings.minimapCoords;
    this.textEl.style.fontSize = `${coords ? (this.cfg.text?.coords_only_font_px || 12) : (this.cfg.text?.font_px || 10)}px`;
  }

  // ---- static layer: drawn once --------------------------------------------------------------------------
  wx(x) { return (x - this.b.x0 + this.padX) * this.scaleOff; }
  wz(z) { return (z - this.b.z0 + this.padZ) * this.scaleOff; }
  renderStatic() {
    const doc = globalThis.document; if (!doc) return;
    const S = this.scaleOff, c = this.col, W = Math.ceil((this.b.x1 - this.b.x0 + 2 * this.padX) * S) + 1, H = Math.ceil((this.b.z1 - this.b.z0 + 2 * this.padZ) * S) + 1;
    const cv = this.off = doc.createElement('canvas'); cv.width = W; cv.height = H;
    const g = cv.getContext('2d'); if (!g) return;
    const rect = (r, fill) => { g.fillStyle = fill; g.fillRect(this.wx(r[0]), this.wz(r[1]), (r[2] - r[0]) * S, (r[3] - r[1]) * S); };
    g.fillStyle = c.out_of_bounds || '#0a0d11'; g.fillRect(0, 0, W, H);
    rect([this.b.x0, this.b.z0, this.b.x1, this.b.z1], c.ground || '#2a3328');
    for (const a of this.index.areas) rect(a.rect, a.fill || c.ground);
    for (const s of this.index.streets) rect(s.walk, c.sidewalk || '#4a4d52');
    for (const s of this.index.streets) rect(s.asphalt, c.road || '#34373d');
    const px = Math.max(1, this.dpr), fs = Math.round(7 * this.dpr);
    for (const b of this.index.buildings) { // footprints (labels are separate sprites, see below)
      const r = b.rect; g.fillStyle = c.building || '#6c7684'; g.strokeStyle = c.building_edge || '#aeb8c6'; g.lineWidth = px;
      g.fillRect(this.wx(r[0]), this.wz(r[1]), (r[2] - r[0]) * S, (r[3] - r[1]) * S); g.strokeRect(this.wx(r[0]), this.wz(r[1]), (r[2] - r[0]) * S, (r[3] - r[1]) * S);
    }
    const sp = this.index.city.spawn?.pos; // spawn: a ring (its label is a sprite too)
    if (sp) { g.strokeStyle = c.spawn || '#5fd0ff'; g.lineWidth = 1.5 * this.dpr; g.beginPath(); g.arc(this.wx(sp[0]), this.wz(sp[2]), 3.5 * this.dpr, 0, TAU); g.stroke(); }
    // Labels are pre-rendered ONCE, one small sprite each, and blitted per tick between the map and the arrow: the arrow is
    // always above every label, and the label of the building / area the player is in is skipped (the coords line names it).
    this.labels = [];
    const sprite = (text, x, z, hideable) => {
      const ctx0 = doc.createElement('canvas').getContext('2d'); if (!ctx0) return;
      const font = `600 ${fs}px ui-monospace, Menlo, Consolas, monospace`; ctx0.font = font;
      const w = Math.ceil((ctx0.measureText(text).width || text.length * fs * 0.6) + 6 * px), h = fs + 6 * px;
      const cv = doc.createElement('canvas'); cv.width = w; cv.height = h; const t = cv.getContext('2d'); if (!t) return;
      t.font = font; t.textAlign = 'center'; t.textBaseline = 'middle'; t.lineWidth = Math.max(2, px * 1.6); t.lineJoin = 'round'; t.strokeStyle = 'rgba(0,0,0,.8)'; t.strokeText(text, w / 2, h / 2); t.fillStyle = c.label || '#fff'; t.fillText(text, w / 2, h / 2);
      this.labels.push({ name: text, x, z, w, h, cv, hideable });
    };
    for (const a of this.index.areas) if (a.label) sprite(a.name, (a.rect[0] + a.rect[2]) / 2, (a.rect[1] + a.rect[3]) / 2, true);
    for (const b of this.index.buildings) sprite(b.name, (b.rect[0] + b.rect[2]) / 2, (b.rect[1] + b.rect[3]) / 2, true);
    if (sp) { sprite('spawn', sp[0], sp[2] + 9 / (this.buf / this.view), false); }
    this.stats.staticRenders++;
  }

  // ---- pose: the vehicle you drive, else the player ------------------------------------------------------
  currentPose() {
    const drv = this.vehicles.find(v => v.driver === this.player);
    if (drv) return { x: drv.pos.x, y: drv.pos.y, z: drv.pos.z, heading: vehicleHeading(drv.yaw), driving: true, vehicle: drv };
    const p = this.player; return { x: p.pos.x, y: p.pos.y, z: p.pos.z, heading: playerHeading(p.yaw), driving: false };
  }

  // ---- per tick ------------------------------------------------------------------------------------------
  /** One refresh (also what the ~15 Hz loop calls). Redraws only the arrow + vehicles over the blitted static map. */
  tick() {
    this.stats.ticks++;
    const on = this.settings.minimapOn !== false, coords = !!this.settings.minimapCoords;
    if (this.el) { this.el.classList.toggle('off', !on); this.el.classList.toggle('coords', coords); this.applyFont(); }
    if (!on) return null;
    const pose = this.pose = this.currentPose();
    const text = this.index.text(pose.x, pose.y, pose.z, pose.heading);
    if (text !== this.last) { this.last = text; if (this.textEl) this.textEl.textContent = text; }
    if (!coords && this.ctx && this.off) this.draw(pose);
    return text;
  }
  draw(pose) {
    const g = this.ctx, N = this.buf, c = this.col, S = this.scaleOff, k = N / this.view; // k: buffer px per metre on screen
    this.stats.renders++;
    let cx = (this.b.x0 + this.b.x1) / 2, cz = (this.b.z0 + this.b.z1) / 2; // whole-city mode: fixed centre
    if (this.follow) { cx = Math.min(this.b.x1, Math.max(this.b.x0, pose.x)); cz = Math.min(this.b.z1, Math.max(this.b.z0, pose.z)); }
    const half = this.view / 2;
    g.fillStyle = c.bg || '#10151b'; g.fillRect(0, 0, N, N);
    g.drawImage(this.off, (cx - half - this.b.x0 + this.padX) * S, (cz - half - this.b.z0 + this.padZ) * S, this.view * S, this.view * S, 0, 0, N, N);
    const sx = x => (x - (cx - half)) * k, sz = z => (z - (cz - half)) * k;
    const here = this.index.nameAt(pose.x, pose.z); this.hiddenLabel = null; this.labelsDrawn = [];
    for (const l of this.labels || []) { // pre-rendered label sprites, under the arrow; not the one of the place you are in
      if (l.hideable && l.name === here) { this.hiddenLabel = l.name; continue; }
      const x = sx(l.x), z = sz(l.z); if (x < -l.w || x > N + l.w || z < -l.h || z > N + l.h) continue;
      g.drawImage(l.cv, Math.round(x - l.w / 2), Math.round(z - l.h / 2)); this.labelsDrawn.push(l.name);
    }
    for (const v of this.vehicles) { // parked / coasting vehicles (a truck that is spawned); the one you drive is the arrow
      if (v === pose.vehicle) continue;
      this.marker(g, sx(v.pos.x), sz(v.pos.z), vehicleHeading(v.yaw), c.vehicle || '#ff8a3d', true);
    }
    this.marker(g, sx(pose.x), sz(pose.z), pose.heading, pose.driving ? (c.vehicle_driven || '#ffcc4d') : (c.arrow || '#ffcc4d'), false);
  }
  marker(g, x, z, headingDeg, fill, truck) {
    const u = this.dpr; g.save(); g.translate(x, z); g.rotate(headingDeg * D2R); g.lineWidth = 1.2 * u; g.strokeStyle = this.col.arrow_edge || '#000'; g.fillStyle = fill; g.beginPath();
    if (truck) { g.rect(-3 * u, -5 * u, 6 * u, 10 * u); g.fill(); g.stroke(); g.beginPath(); g.moveTo(-3 * u, -5 * u); g.lineTo(0, -8 * u); g.lineTo(3 * u, -5 * u); g.closePath(); }
    else { g.moveTo(0, -7 * u); g.lineTo(5 * u, 6 * u); g.lineTo(0, 3 * u); g.lineTo(-5 * u, 6 * u); g.closePath(); }
    g.fill(); g.stroke(); g.restore();
  }

  // ---- loop: ~15 Hz on requestAnimationFrame (pauses with the tab) ---------------------------------------
  start() {
    if (this._on || typeof requestAnimationFrame !== 'function') return this;
    this._on = true; this._t = 0;
    const step = now => {
      if (!this._on) return;
      requestAnimationFrame(step);
      if (now - this._t >= 1000 / this.hz - 2) { this._t = now; try { this.tick(); } catch (e) { console.warn('minimap', e); } }
    };
    requestAnimationFrame(step);
    if (typeof window !== 'undefined') window.__minimap = this;
    return this;
  }
  stop() { this._on = false; }
}
