// Tactical Game - web test build (throwaway sandbox). Boots the scene, loads JSON data, runs the loop.
import * as THREE from 'three';
import { loadSpecs, buildOperator } from './models.js';
import { Input } from './input.js';
import { setupTouch } from './touch.js';
import { Player } from './player.js';
import { Weapon } from './weapon.js';
import { Targets } from './targets.js';
import { Building, loadBuildings } from './building.js';
import { DestructionSystem } from './destruction.js';
import { Vehicle } from './vehicle.js';
import { loadRoadside, WorldSet } from './roadside.js';
import { Crates } from './crates.js';
import { Zombies } from './zombies.js';
import { DayNight } from './daynight.js';
import { Noise } from './noise.js';
import { Health } from './health.js';
import { Hud } from './hud.js';
import { loadScavenge, Scavenge } from './scavenge.js'; // [3.0] scavenging flow (data/scavenge.json flags.scavenging)
import { Minimap } from './minimap.js'; // [3.0] minimap HUD (2D canvas, standalone)
import { Sfx } from './audio.js';
import { Settings, setPaperRange } from './bindings.js';
import { Menu } from './menu.js';
import { BUILD, VERSION } from './version.js';
import { reportError, onError } from './report.js';

const $ = id => document.getElementById(id);

function makeGround() {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = '#6f7a5c'; g.fillRect(0, 0, 128, 128);
  g.fillStyle = '#66714f'; g.fillRect(0, 0, 64, 64); g.fillRect(64, 64, 64, 64);
  g.strokeStyle = 'rgba(0,0,0,0.12)'; g.lineWidth = 2; g.strokeRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.repeat.set(100, 100);
  tex.magFilter = THREE.NearestFilter; tex.anisotropy = 4; tex.colorSpace = THREE.SRGBColorSpace;
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), new THREE.MeshLambertMaterial({ map: tex }));
  ground.rotation.x = -Math.PI / 2; ground.name = 'ground';
  ground.position.y = -0.03; // [3.1] under every floor / slab that sits at y 0 (range hall, lots): no z-fight far away
  return ground;
}

async function boot() {
  const json = (u, what) => fetch(`${u}?v=${VERSION}`, { cache: 'no-cache' }).then(r => { if (!r.ok) throw new Error(`${what} ${r.status}`); return r.json(); });
  const [specs, tuning, buildingData, roadside, weaponData, attachmentData, city, cityProps, zombieData, noiseData] = await Promise.all([
    loadSpecs(`data/specs.json?v=${VERSION}`),
    fetch(`data/tuning.json?v=${VERSION}`, { cache: 'no-cache' }).then(r => { if (!r.ok) throw new Error(`tuning ${r.status}`); return r.json(); }),
    loadBuildings('data/maps/buildings.json', VERSION), // web-2.7: every building is data (range house, gas store)
    loadRoadside(VERSION), // web-2.6: road, gas station, pickup, zombie (static, merged)
    json('data/weapons.json', 'weapons'), json('data/attachments.json', 'attachments'), // web-2.8: data-driven guns + attachments
    json('data/maps/city.json', 'city'), json('data/props/city_props.json', 'city props'), json('data/zombies.json', 'zombies'), // web-2.8 city: spawn, crates, zombies
    json('data/noise.json', 'noise'), // web-2.9 zombie hearing radii
  ]);
  setPaperRange(tuning.targets?.paper); // [3.1] paper sliders: tuning.json targets.paper.max_m (50 m hall), not a hardcoded 100
  const settings = new Settings();
  const KC = tuning.targets?.paper?.carrier; // [3.1] range target carrier (off until tuning names it, i.e. once the 50 m hall is placed)
  const carrierSpec = KC ? (await json(KC.props_file || 'data/props/range31.json', 'range props')).props?.[KC.prop || 'range_target_carrier'] || null : null;
  const scavData = await loadScavenge(json); // [3.0] always reads data/scavenge.json (the flag); the rest only when it is on

  const canvas = $('game');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.info.autoReset = false; // two render passes per frame (world + viewmodel): reset the counters once per frame
  // Drawing-buffer budget: a 13" iPad Pro at devicePixelRatio 2 is ~5.7 MP (x4 MSAA) which risks iOS killing the tab.
  // Cap the buffer at ~3 MP, and step the ratio down further if frames stay slow.
  const MAX_PIXELS = 3.0e6;
  let ratio = Math.min(devicePixelRatio || 1, 2, Math.sqrt(MAX_PIXELS / (innerWidth * innerHeight)));
  const applySize = () => { renderer.setPixelRatio(ratio); renderer.setSize(innerWidth, innerHeight, false); };
  applySize();

  // WebGL context loss (iOS memory pressure): show a message instead of a dead page; three.js rebuilds GPU resources on restore.
  const gfx = $('gfxLost');
  let gfxTimer = 0;
  canvas.addEventListener('webglcontextlost', e => {
    e.preventDefault();
    console.warn('webglcontextlost');
    gfx.classList.add('show'); $('gfxMsg').textContent = 'Graphics were reset by iPadOS (it ran low on memory). Recovering…';
    $('gfxReload').style.display = 'none';
    gfxTimer = setTimeout(() => { $('gfxMsg').textContent = 'Graphics could not recover automatically.'; $('gfxReload').style.display = 'inline-block'; }, 4000);
  });
  canvas.addEventListener('webglcontextrestored', () => {
    console.warn('webglcontextrestored');
    clearTimeout(gfxTimer); gfx.classList.remove('show');
  });
  $('gfxReload').addEventListener('click', () => location.reload());

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x9fc3e0);
  const fog = tuning.camera.fog_m || [60, 160];
  scene.fog = new THREE.Fog(0x9fc3e0, fog[0], fog[1]);
  const hemi = new THREE.HemisphereLight(0xdfefff, 0x4a4a3a, 1.6); scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xffffff, 2.2); sun.position.set(-30, 50, 20); scene.add(sun);
  // (the actual sky / fog / hemisphere / sun values come from tuning.world: dusk <-> afternoon, see applyWorld)
  for (const l of [hemi, sun]) l.layers.enableAll(); // the viewmodel pass (layer 1) sees the same lights -> same shader programs

  const ground = makeGround(); scene.add(ground);
  // The ground is flat and lit only by the hemisphere + sun (the house lamps don't reach it), so its shading is one
  // constant: bake it into an unlit material. Same look, but the biggest on-screen surface no longer evaluates the
  // house point lights per pixel.
  { const lit = ground.material; ground.material = new THREE.MeshBasicMaterial({ map: lit.map }); lit.dispose(); }

  for (const d of tuning.targets.display_operators) {
    const op = buildOperator(specs, d.pose);
    op.position.set(d.x, 0, -d.dist); op.rotation.y = THREE.MathUtils.degToRad(d.yaw_deg);
    scene.add(op);
  }

  const hud = new Hud();
  const sfx = new Sfx();
  const input = new Input(tuning, settings);
  const targets = new Targets(scene, specs, tuning, { carrier: carrierSpec });
  // web-2.7: ONE shared destruction system for every building; buildings are generic and data-driven (building.js)
  const destruction = new DestructionSystem(scene);
  const buildings = buildingData.map(d => new Building(scene, d, destruction));
  const house = buildings[0]; // the range house (kept for tools/tests and older callers)
  scene.add(roadside.root);
  const world = new WorldSet(buildings, roadside, destruction); // collision, bullets and impacts see every building + roadside + vehicles
  world.groundRegions = city.surfaces || []; // [3.1] footstep ground regions (Cartographer: city.json surfaces [{ box: [x0, z0, x1, z1], surface }])
  const vehicles = roadside.vehicleSpawns.map(sp => new Vehicle(scene, sp, tuning.vehicle || {}, { glassMat: destruction.material(sp.spec.glass?.opacity ?? 0.3) })); // [3.1] shared building-glass material
  world.vehicles.push(...vehicles);
  let truck = vehicles[0] || null; // the vehicle being driven (or last driven); vehicles[] can hold more
  // ---- world lighting (web-2.9 day / night): one clock drives sky, fog, hemisphere, sun / moon, the unlit ground and the
  // buildings' ceiling lift + baked interior lights. Uniforms (+ throttled vertex colours) only: no shader is rebuilt.
  const dayNight = new DayNight(tuning.world, { scene, hemi, sun, ground, buildings });
  dayNight.set(settings.timeHour, settings.dayCycle);
  const applyWorld = h => dayNight.apply(h); // (tools / tests: hour 0-24)
  targets.world = world;
  const player = new Player({ scene, specs, tuning, aspect: innerWidth / innerHeight, settings });
  player.ground = ground;
  player.world = world;
  // web-2.8 city: spawn on the main street sidewalk, stay inside the city bounds
  player.bounds = city.bounds;
  const spawn = () => { const s = city.spawn; player.fall.safeX = player.fall.safeZ = null; player.fall.ride = null; player.pos.set(...s.pos); player.yaw = s.yaw_deg * Math.PI / 180; player.pitch = 0; player.vel.set(0, 0, 0); player.camY = null; };
  spawn();
  const crates = world.add(new Crates(scene, city, cityProps.props.ammo_crate));
  crates.onLid = (c, open) => sfx.door(open);
  const noise = new Noise(scene, noiseData);
  const zombies = world.add(new Zombies(scene, city, roadside.props[zombieData.model], zombieData, { world, playerPos: player.pos, noise: noiseData }));
  noise.on(e => zombies.hear(e)); // web-2.9: zombies walk over to what they hear (never attack)
  const health = new Health(tuning.health);
  const weapon = new Weapon({ specs, tuning, camera: player.eye, scene, sfx, targets, hud, input, settings, weapons: weaponData, attachments: attachmentData });
  weapon.world = world;
  weapon.showAmmo();
  weapon.onShot = (g, supp) => noise.shot(player.pos, g.def, supp);
  // ---- health (web-2.9): heart HUD, fall damage on landing, restart at the spawn point at 0 ----
  hud.setHealth(1);
  health.onDamage = (a, src) => { hud.setHealth(health.frac, a > 0); if (a > 0) input.rumble(Math.min(0.8, a / 40), 120); };
  health.onDeath = src => { hud.toast(src === 'fall' ? 'You fell to your death - restarting at the spawn point' : 'You died - restarting at the spawn point', 2.5); hud.setDead(true); };
  health.onRespawn = () => { if (drivingNow()) exitTruck(true); spawn(); hud.setDead(false); hud.setHealth(1); };
  player.onLand = vy => { if (settings.fallDamage && !drivingNow()) health.fall(vy); };
  const touch = setupTouch(input, $('ui'));
  input.onTouchSync = () => touch.sync();
  const coarse = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;
  let started = false;

  const applyPaper = () => targets.papers.forEach((t, i) => { const d = settings[`paperD${i + 1}`]; if (Number.isFinite(d) && d !== t.dist) targets.setPaperDistance(i, d); });
  applyPaper();
  const applyAudio = () => sfx.setVolumes(settings.volMaster / 100, settings.volGun / 100, settings.volWorld / 100, settings.volUI / 100);
  applyAudio();
  let clockSet = [settings.timeHour, settings.dayCycle];
  const applyOptions = () => {
    for (const v of vehicles) v.invert = { x: !!settings.chaseInvertX, y: !!settings.chaseInvertY };
    noise.debug = !!settings.noiseDebug;
  };
  applyOptions();
  settings.onChange(() => {
    weapon.applyAttachments(); applyPaper(); applyAudio(); applyOptions();
    if (settings.timeHour !== clockSet[0] || settings.dayCycle !== clockSet[1]) { clockSet = [settings.timeHour, settings.dayCycle]; dayNight.set(settings.timeHour, settings.dayCycle); }
  });
  const command = c => {
    if (c === 'clearHoles') { targets.clearHoles(); hud.toast('Paper holes cleared'); }
    else if (c === 'repairHouse') { destruction.repairWalls(); hud.toast('Walls rebuilt'); }
    else if (c === 'resetBuilding') { destruction.resetAll(); hud.toast(`Buildings reset (${buildings.length}): walls, glass, lights, doors closed`); }
    else if (c === 'resetTruck' && truck) { truck.reset(); hud.toast('Truck reset to its parking spot'); }
    else if (c === 'respawn') { if (drivingNow()) exitTruck(true); spawn(); hud.toast('Back at the spawn point'); }
    else if (c === 'takeDamage') { health.damage('debug'); hud.toast(`Took ${tuning.health?.sources?.debug ?? 10} damage (debug) - ${Math.round(health.hp)} / ${health.max}`); }
    else if (c === 'heal') { health.heal(); hud.toast('Health full'); }
  };
  for (const b of buildings) b.onDoor = (d, open) => sfx.door(open);
  // [3.1] doors (data/doors.json basic): swing away from the player, never shove - the leaf stops at the player or a
  // zombie (and props, in building.js), bumps, retries retry_s, then holds ajar. Noise: noise.json events door_*_m.
  { const P = tuning.player || {}, me = { pos: player.pos, get radius() { return P.radius_m ?? 0.25; }, get height() { return player.crouched ? (P.height_crouch_m ?? 1.2) : (P.height_stand_m ?? 1.75); } };
    const bodies = [], zr = zombieData.radius_m ?? 0.3, zb = [];
    for (const b of buildings) {
      b.doorBodies = () => {
        bodies.length = 0; if (!drivingNow()) bodies.push(me);
        let k = 0; for (const z of zombies.zombies) if (z.alive && b.near(z.pos.x, z.pos.z, 2)) { const q = zb[k] || (zb[k] = { pos: null, radius: zr, height: 1.8 }); q.pos = z.pos; bodies.push(q); k++; }
        return bodies;
      };
      b.onDoorNoise = (d, kind, pos) => noise.emit(kind, pos, noiseData.events?.[`${kind}_m`] ?? 0);
      b.onDoorBump = () => sfx.crash?.(0.08);
    } }
  for (const v of vehicles) v.onImpact = speed => { sfx.crash(Math.min(1, speed / 12)); if (v.driver) input.rumble(Math.min(0.6, speed / 15), 120); }; // thud (+ rumble if vibration is on)
  // ---- doors: X (tap) uses a door you are close to and facing; otherwise it reloads ----
  let usable = null;
  const _fwd = new THREE.Vector3(), _eye = new THREE.Vector3();
  const IDLE = { fire: false, fireTap: false, aim: false, sprint: false, crouch: false, leanL: false, leanR: false, moveX: 0, moveY: 0, lookX: 0, lookY: 0, gpLookX: 0, gpLookY: 0, pressed: new Set() };
  const useLabel = () => {
    if (input.lastSource === 'keyboard') return 'F';
    if (input.lastSource === 'touch') return 'RELOAD btn';
    const b = settings.bindings.reload || settings.bindings.use;
    return b ? settings.label(settings.bindings.reload ? 'reload' : 'use') : 'F';
  };
  // ---- context / use (X tap / F / touch RELOAD): a list of interactable providers, checked in order. Each returns
  // null or a candidate { kind, label, touch, use() }. A new interactable type (e.g. an ammo crate) = one more provider.
  const interactables = [
    (eye, fwd) => { for (const b of buildings) { const d = b.usableDoor(eye, fwd); if (d) { const open = b.isOpen(d);
      return { kind: 'door', door: d, building: b, label: open ? 'Close' : 'Open', touch: open ? 'CLOSE' : 'OPEN', use: () => b.toggleDoor(d, undefined, player.pos, fwd) }; } } return null; },
    (eye, fwd) => { const c = crates.usable(player.pos, fwd); return c && { kind: 'crate', crate: c, label: c.mode === 'pick' ? 'Open ammo crate' : 'Open loot crate', touch: 'CRATE', use: () => openCrate(c) }; }, // web-2.8
    (eye, fwd) => { for (const v of vehicles) if (v.canEnter(player.pos, fwd)) return { kind: 'vehicle', vehicle: v, truck: v, label: `Enter ${v.label}`, touch: 'ENTER', use: () => enterTruck(v) }; return null; },
  ];
  const updateUsable = () => {
    usable = null;
    if (!menu.isOpen) { // [3.0] third person is playable: doors / crates / loot work there too
      player.eye.getWorldPosition(_eye); player.eye.getWorldDirection(_fwd);
      for (const f of interactables) if ((usable = f(_eye, _fwd))) break;
    }
    hud.setPrompt(usable ? `${useLabel()}  ${usable.label}` : '');
    touch.setLabel('reload', usable ? usable.touch : 'RELOAD');
  };
  const useThing = () => { if (!usable) return false; usable.use(); return true; };
  // ---- ammo crate (web-2.8): the lid opens, the menu shows the picker; the slot rule is data (weapons.json slots.rule) ----
  const WDEF = Object.fromEntries(weaponData.weapons.map(w => [w.id, w]));
  // [3.0] loot crates (city.json crates mode 'loot' / 'random'): the lid opens for good and crates.onLoot(c) gets the crate (the scavenging
  // flow sets it). Until a handler is set, this placeholder only tells the player what the crate is. Mode 'pick' = the 2.8 gun picker below.
  crates.onLoot = c => hud.toast(`Loot crate (${c.buildingType}, ${c.rarity}): nothing to roll yet - the scavenging flow hands out its contents`, 3);
  // web-2.9: what the numbers mean, from weapons.json `ammo` (mag = with the attachments fitted, e.g. the drum mag)
  const ammoLine = id => { const A = WDEF[id].ammo || {}, m = weapon.magSizeOf(id), drum = m !== A.mag;
    return `Mag ${m}${drum ? ` (drum; ${A.mag} standard)` : ''} · Reserve ${A.reserve} · ${A.caliber} · Effective range ~${A.effective_m} m`; };
  const openCrate = c => {
    if (c.mode !== 'pick') { crates.loot(c); return; }
    crates.open(c);
    const held = weapon.pending || weapon.active, other = weapon.slots[1 - weapon.slotIdx];
    const items = c.offers.filter(id => WDEF[id]).map(id => ({ id, label: WDEF[id].label,
      note: id === held ? 'in your hands: refill' : id === other ? 'other slot: switch + refill' : `replaces your ${WDEF[held].label}`,
      stats: ammoLine(id), tag: id === held ? 'Refill' : id === other ? 'Switch' : 'Take' }));
    menu.openPicker({
      title: 'Ammo crate', items,
      note: `Slots: ${weapon.slots.map(id => id ? `<b>${WDEF[id].label}</b>` : '<i>empty</i>').join(' · ')} (${settings.label('switchWeapon')} switches)./* [3.0] a slot can be empty (pistol-only start) */ Pick a gun: it goes into your hands with a full magazine and a full reserve. <i>Mag</i> = rounds per magazine, <i>Reserve</i> = spare rounds you carry, <i>Effective range</i> = full damage up to there.`,
      onPick: id => { const r = weapon.pick(id); hud.toast(r === 'refill' ? `${WDEF[id].label} refilled` : r === 'switch' ? `Switched to ${WDEF[id].label} (refilled)` : `${WDEF[id].label} picked up (replaces the gun in your hands)`); return r; },
      onClose: () => crates.close(c),
    }, input.prev.map(Boolean));
  };
  // ---- truck (web-2.7): enter / exit / reset; weapons are put away while driving ----
  const drivingNow = () => !!(truck && truck.driver === player);
  const vLabel = id => input.lastSource === 'keyboard' ? ({ vExit: 'F', vReset: 'hold F', vCamera: 'V', vLights: 'L' }[id]) : input.lastSource === 'touch' ? 'EXIT btn' : settings.label(id);
  const enterTruck = (v = truck) => { player.fall.ride = null; // [3.1] #30 not riding on top any more
    truck = v; truck.driver = player; truck.camInit = false; truck.lookYaw = 0; truck.lookPitch = 0; truck.lightsOn = dayNight.isNight; // web-2.9: headlights on at night
    input.setMode('vehicle'); input.mouse.fire = input.mouse.aim = false;
    weapon.view.visible = false; hud.setScoped(false); player.thirdPerson = false;
    $('hud').classList.add('driving');
    touch.setLabel('reload', 'EXIT');
    hud.toast(`Driving: ${settings.label('vThrottle')} gas · ${settings.label('vBrake')} brake/reverse · stick steer · ${settings.label('vHandbrake')} handbrake · ${vLabel('vExit')} exit · ${vLabel('vCamera')} camera`, 4);
    sfx.door(true);
  };
  const freeSpot = (x, z, y) => {
    let ok = true; const r = 0.32;
    world.forEachBlocker(x, z, 1, b => { if (!ok || b[4] <= y + 0.35 || b[1] >= y + 1.75) return; const dx = Math.max(b[0] - x, 0, x - b[3]), dz = Math.max(b[2] - z, 0, z - b[5]); if (dx * dx + dz * dz < r * r) ok = false; });
    return ok;
  };
  const exitTruck = (force = false) => {
    let p = truck.exitSpot(freeSpot);
    if (!p && force) p = truck.toWorld(truck.hw + 0.55, 0, 0);
    if (!p) { hud.toast('No room to get out here'); return false; }
    releaseHeadlights();
    truck.driver = null; player.driveCam = null; truck.updateLamps(); truck.glass.visible = true; truck.cab.visible = false;
    player.pos.set(p.x, world.supportAt(p.x, p.z, truck.pos.y + 0.3), p.z); player.vel.set(0, 0, 0); player.fall.vy = 0; player.fall.safeX = player.fall.safeZ = null; player.fall.ride = null; // [3.1] #30 teleport
    player.yaw = truck.yaw + Math.PI; player.pitch = 0;
    input.setMode('foot'); sfx.engine(false); sfx.horn(false); sfx.door(false);
    $('hud').classList.remove('driving');
    return true;
  };

  // ---- headlights (web-2.9): the truck borrows the ONE flashlight spot while you drive with the lights on ----
  const claimHeadlights = () => { if (!truck.spotClaimed) { weapon.spotLocked = true; truck.claimSpot(weapon.spot); } };
  const releaseHeadlights = () => { if (truck?.spotClaimed) { truck.releaseSpot(weapon.spot); weapon.spotLocked = false; weapon.applyAttachments(); } };
  // World pass, then the viewmodel (layer 1) after a depth clear so the rifle never clips into walls.
  const draw = () => {
    const cam = player.camera;
    renderer.info.reset();
    renderer.render(scene, cam);
    if (cam === player.eye && weapon.view.visible) {
      const bg = scene.background; scene.background = null; // a Color background would force a clear
      renderer.autoClear = false; renderer.clearDepth();
      // Own near/far for the viewmodel (tuning weapon.viewmodel_near_m): clips the stock in iron ADS, and a tight
      // 0.045-2.5 m range at hip keeps depth precision high on the viewmodel (web-2.7 scope z-fight check).
      const n0 = cam.near, f0 = cam.far; cam.near = weapon.vmNear || n0; cam.far = weapon.vmFar || f0; cam.updateProjectionMatrix();
      const si = weapon.spot.intensity; weapon.spot.intensity = 0; // web-2.9: the flashlight never lights the gun itself (no white wash-out)
      cam.layers.set(1); renderer.render(scene, cam); cam.layers.set(0);
      weapon.spot.intensity = si;
      cam.near = n0; cam.far = f0; cam.updateProjectionMatrix();
      renderer.autoClear = true; scene.background = bg;
    }
  };

  // ---- input source / controller status ----
  const refreshTouch = () => touch.show(started && !menu.isOpen && (input.lastSource === 'touch' || (input.lastSource === 'none' && coarse && input.gamepadIndex == null)));
  input.onSourceChange = () => refreshTouch();
  input.onGamepad = gp => {
    if (gp) { hud.setPad('🎮 Controller connected', true); hud.toast('Controller connected'); $('startPad').textContent = '🎮 Controller connected - press any button to start'; }
    else hud.setPad('🎮 Press any controller button to connect', false);
    refreshTouch();
  };
  hud.setPad('🎮 Press any controller button to connect', false);

  function lockPointer() {
    if (!coarse && started && !menu.isOpen && !document.pointerLockElement) canvas.requestPointerLock?.()?.catch?.(() => {});
  }
  canvas.addEventListener('click', lockPointer);

  // ---- menu ----
  const menu = new Menu({
    root: $('menu'), settings, input, sfx, weapon, onCommand: c => command(c),
    stats: () => { const d = destruction.stats(), L = buildings.reduce((a, b) => [a[0] + b.lightsOn, a[1] + b.lights.length], [0, 0]); return `Now: ${d.broken} / ${d.panels} wall + glass panels broken in ${d.buildings} buildings · lights on ${L[0]} / ${L[1]} · doors open ${buildings.reduce((n, b) => n + b.stats().doorsOpen, 0)}.`; },
    onToggle: open => {
      input.enabled = !open;
      input.mouse.fire = input.mouse.aim = false;
      if (open) { if (document.pointerLockElement) document.exitPointerLock(); touch.clearAim(); touch.show(false); }
      else { lockPointer(); refreshTouch(); }
    },
  });
  // [3.0] scavenging flow behind flags.scavenging (default off = the 2.8 game): pistol-only start, backpack, loot, stamina, jump, melee, rumble
  const scav = scavData.on ? new Scavenge({ THREE, scene, data: scavData, specs, weapon, player, hud, menu, input, settings, world, zombies, crates, city, sfx, noise }) : null; // [3.0] merge: the 2.9 noise module (melee / glass / jump events)
  if (scav) interactables.unshift(scav.provider); // a container in reach beats doors / crates / reload
  else for (const c of crates.list) c.mode = 'pick'; // [3.0] merge: scavenging off (?scavenging=0) = the 2.9 game, street crates are the gun picker again
  menu.dayMinutes = dayNight.dayMinutes;
  const openMenu = () => menu.open(input.prev.map(Boolean));
  // web-2.8: the keyboard drives the menu like a controller: arrows / W S A D = D-pad, Enter / Space = A, Backspace = B,
  // 1-9 pick a row in the crate picker (Esc / H close it, as before).
  const KB_PAD = { 12: ['ArrowUp', 'KeyW'], 13: ['ArrowDown', 'KeyS'], 14: ['ArrowLeft', 'KeyA'], 15: ['ArrowRight', 'KeyD'], 0: ['Enter', 'NumpadEnter', 'Space'], 1: ['Backspace'], 3: ['KeyG'] }; // [3.0] G = Y (drop, inside the backpack)
  const menuPad = pad => {
    const strong = pad ? [...pad.strong] : new Array(17).fill(false);
    for (const [b, codes] of Object.entries(KB_PAD)) if (codes.some(c => input.keys.has(c))) strong[b] = true;
    const num = Array.from({ length: 9 }, (_, i) => input.keys.has(`Digit${i + 1}`) || input.keys.has(`Numpad${i + 1}`));
    return { ...(pad || { lx: 0, ly: 0 }), strong, num };
  };
  document.addEventListener('pointerlockchange', () => {
    if (!document.pointerLockElement && started && !menu.isOpen && input.lastSource === 'keyboard') openMenu(); // Esc releases the mouse -> menu
  });
  $('fsBtn')?.addEventListener('click', () => { const el = document.documentElement; (el.requestFullscreen || el.webkitRequestFullscreen)?.call(el)?.catch?.(() => {}); });

  // ---- start ----
  const start = () => {
    if (started) return;
    started = true;
    sfx.unlock();
    $('start').classList.add('hidden');
    $('hud').classList.remove('hidden');
    lockPointer();
    refreshTouch();
    if (!sfx.ctx || sfx.ctx.state !== 'running') hud.toast('Tap the screen once to enable sound', 3);
    else if (settings.migratedFrom || settings.migratedInput || settings.migratedWeapon) hud.toast([
      settings.migratedWeapon && `New: ${settings.label('switchWeapon')} = switch rifle / pistol (keys 1 / 2) · clear paper holes is now ${settings.label('clearHoles')} (or K)`,
      settings.migratedFrom && 'New: LS click = sprint, or lean left while aiming (Menu > Context button)',
      settings.migratedInput && 'New: tap X = open/close doors (or reload) · hold X = reload · Menu > Controls'].filter(Boolean).join(' · '), 6);
  };
  $('startBtn').addEventListener('click', start);
  addEventListener('touchend', () => sfx.unlock(), { passive: true });
  addEventListener('click', () => started && sfx.unlock());
  $('loading').classList.add('hidden');
  $('startBtn').disabled = false;
  $('buildTag').textContent = BUILD;

  const setAspect = () => { player.setAspect(innerWidth / innerHeight); for (const v of vehicles) { v.chaseCam.aspect = innerWidth / innerHeight; v.chaseCam.updateProjectionMatrix(); } };
  setAspect();
  addEventListener('resize', () => { ratio = Math.min(ratio, Math.sqrt(MAX_PIXELS / (innerWidth * innerHeight))); applySize(); setAspect(); });

  // ---- pre-warm: build every shader program now (scene, effects, third-person body, scope/suppressor), not on the first shot ----
  player.body.visible = true; targets.prewarm(true);
  weapon.prewarm(renderer, player.eye);
  // ...and upload every geometry/texture now: one frame with frustum culling off, so turning toward something
  // (the house, a far paper target) never uploads buffers mid-play
  // web-2.8: every LOD variant too (building wall shells, far crates, coarse zombies, interiors) so a LOD switch never uploads
  for (const b of buildings) { b.dest.buildShell(); b.dest.shell.visible = true; if (b.interiorMesh) b.interiorMesh.visible = true; }
  for (const c of crates.list) c.far.visible = true;
  // web-2.9: truck cab + beams + lamps, the far-zombie instances, the noise rings: same programs, uploaded now
  const pw = { cab: vehicles.map(v => v.cab.visible), beams: vehicles.flatMap(v => v.beams.map(b => b.visible)) };
  for (const v of vehicles) { v.cab.visible = true; for (const b of v.beams) b.visible = true; }
  zombies.prewarmFar(player.pos);
  for (const r of noise.rings) { r.visible = true; r.position.copy(player.pos); }
  const lodTmp = [zombies.geosFar.body].map(g => { const m = new THREE.Mesh(g, zombies.zombies[0].body.material); m.position.copy(player.pos); scene.add(m); return m; });
  const culled = []; scene.traverse(o => { if (o.isMesh && o.frustumCulled) { o.frustumCulled = false; culled.push(o); } });
  draw(); for (const o of culled) o.frustumCulled = true;
  for (const m of lodTmp) scene.remove(m);
  for (const b of buildings) b.dest.setFar(false);
  for (const c of crates.list) c.far.visible = false;
  vehicles.forEach((v, i) => { v.cab.visible = pw.cab[i]; v.beams.forEach(b => { b.visible = false; }); });
  zombies.farMesh.count = 0; for (const r of noise.rings) r.visible = false;
  player.body.visible = false; targets.prewarm(false);

  onError((where, e, n) => { if (n === 1) hud.toast('Recovered from an error (see console)', 2); });

  // web-2.8: crates (lids), zombies (state machines), interior LOD per building - also while the menu is open (the crate lid)
  const _cam = new THREE.Vector3();
  const cityUpdate = dt => {
    // web-2.9: clock (paused while the menu is open), noise rings, health (death -> restart)
    if (!menu.isOpen) { if (dayNight.update(dt)) settings.timeHour = Math.round(dayNight.hour * 100) / 100; health.update(dt); } // silent: saved with the next real change
    for (const v of vehicles) v.night = dayNight.night;
    if (!(Math.abs(roadside.lastNight - dayNight.night) <= 0.005)) { roadside.setNight(dayNight.night); roadside.lastNight = dayNight.night; } // [3.1] light pools + lamp heads
    noise.update(dt);
    player.camera.getWorldPosition(_cam);
    crates.update(dt, _cam);
    if (!menu.isOpen) zombies.update(dt, { camera: player.camera, playerPos: player.pos, camPos: _cam, vehicles, night: dayNight.night, flashlight: weapon.lightOn || !!(truck && truck.lightsOn) }); // [3.1] sight_m by light
    for (const b of buildings) b.setDetail(_cam);
  };
  // ---- loop ----
  const clock = new THREE.Clock();
  let slowT = 0, slowN = 0;
  const frame = () => {
    const rawDt = clock.getDelta();
    const dt = Math.min(rawDt, 0.05);
    hud.rawDt = rawDt;
    // adaptive resolution: if the average frame stays slow, drop the render scale a little (never raises again)
    if (started && rawDt < 0.5) { slowT += rawDt; slowN++; if (slowT > 3) { if (slowT / slowN > 0.026 && ratio > 1.0) { ratio = Math.max(1.0, ratio - 0.2); applySize(); } slowT = 0; slowN = 0; } }
    const st = input.poll(dt);
    if (!started) {
      const pads = navigator.getGamepads ? [...navigator.getGamepads()] : [];
      if (pads.some(p => p && p.buttons.some(b => b.pressed))) start(); // any controller button starts
      weapon.view.visible = false; // no viewmodel behind the start screen (its pose is set by the first update)
      draw();
      return;
    }
    for (const a of st.pressed) {
      if (a === 'menu') { if (menu.isOpen && menu.listening) menu.cancelListen(); else if (menu.isOpen) menu.close(); else openMenu(); continue; }
      if (a === 'menuEsc') { if (menu.isOpen) { menu.listening ? menu.cancelListen() : menu.close(); } else if (!document.pointerLockElement) openMenu(); continue; }
      if (menu.isOpen) continue;
      if (drivingNow()) { // vehicle group (input.mode = 'vehicle')
        if (a === 'vExit') exitTruck();
        else if (a === 'vReset') { truck.reset(); hud.toast('Truck reset to its parking spot'); }
        else if (a === 'vLights') { truck.lightsOn = !truck.lightsOn; hud.toast(truck.lightsOn ? 'Headlights on' : 'Headlights off'); } // [3.0] View in the truck drives the 2.9 lamps (head / tail glow + the shared spot)
        else if (a === 'vCamera') { truck.camMode = truck.camMode === 'chase' ? 'cockpit' : 'chase'; truck.camInit = false; hud.toast(truck.camMode === 'chase' ? 'Chase camera' : 'First person (driver seat)'); }
        continue;
      }
      if (scav?.action(a, st)) continue;                                // [3.0] jump / melee / backpack
      if (a === 'reload') { if (!useThing()) weapon.startReload(); }   // context: use door / enter truck / reload
      else if (a === 'reloadForce') weapon.startReload();
      else if (a === 'use') useThing();
      else if (a === 'clearHoles') command('clearHoles');
      else if (a === 'switchWeapon') weapon.switchWeapon();             // web-2.6: Y / wheel / touch: other weapon slot
      else if (a === 'weaponRifle') weapon.selectSlot(0);               // key 1 = slot 1 (web-2.8)
      else if (a === 'weaponPistol') weapon.selectSlot(1);              // key 2 = slot 2
      else if (a === 'flashlight') weapon.toggleLight();                // web-2.8; [3.0] View / L
      else if (a === 'view') { player.thirdPerson = !player.thirdPerson; touch.setActive('view', player.thirdPerson); hud.toast(player.thirdPerson ? 'Third person' : 'First person'); } // [3.0] playable POV toggle (D-pad up / V)
      else if (a === 'crafting') menu.openPicker({ title: 'Crafting', note: 'Crafting — coming in 3.3', items: [] }, st.pad?.strong); // [3.0] stub panel (D-pad left / J)
    }
    if (menu.isOpen) {
      hud.setPrompt('');
      menu.update(dt, menuPad(st.pad));   // gameplay is paused: no player/weapon update, no firing, no movement
      targets.update(dt); for (const b of buildings) b.update(dt); destruction.update(dt); cityUpdate(dt);
      sfx.engine(false); sfx.horn(false);
      hud.update(dt);
      draw();
      return;
    }
    if (drivingNow()) {
      truck.update(dt, st.drive, world);
      player.driveCam = truck.updateCamera(dt, st, player.eye);
      player.pos.copy(truck.pos); player.vel.set(0, 0, 0);
      weapon.update(dt, IDLE, player); weapon.view.visible = false; hud.setScoped(false); // in-flight rounds finish; no firing
      scav?.driving(truck);
      const d = st.drive || {};
      sfx.engine(true, Math.min(1, Math.abs(truck.speed) / truck.T.max_speed), d.throttle || 0); sfx.horn(!!d.horn);
      noise.emitTruck(dt, truck.pos, Math.abs(truck.speed) / truck.T.max_speed, !!d.horn); // engine + horn (zombies hear it)
      if (truck.lightsOn) claimHeadlights(); else releaseHeadlights();
      hud.setPrompt(`${Math.round(truck.mph)} mph  ·  ${vLabel('vExit')}  Exit ${truck.label}  ·  ${vLabel('vReset')}  Reset  ·  ${vLabel('vCamera')}  Camera`);
      targets.update(dt); for (const b of buildings) b.update(dt); destruction.update(dt); cityUpdate(dt);
      hud.setStance(false, 0, false);
      hud.update(dt);
      draw();
      return;
    }
    for (const v of vehicles) if (!v.driver && (v.speed !== 0 || v.vy !== 0)) v.update(dt, null, world); // coasting to a stop after you get out
    if (health.dead) { player.vel.set(0, 0, 0); weapon.update(dt, IDLE, player); updateUsable(); targets.update(dt); for (const b of buildings) b.update(dt); destruction.update(dt); cityUpdate(dt); hud.update(dt); draw(); return; }
    player.update(dt, st, weapon);
    weapon.update(dt, st, player);
    scav?.update(dt, st);
    weapon.updateBeam(player); // web-2.9: the flashlight beam leaves the lens of the fitted flashlight, along the gun
    if (noise.moveT - dt <= 0) player.surface = world.surfaceAt(player.pos.x, player.pos.z, player.pos.y); // [3.1] footstep surface (only when a step can sound)
    noise.emitMovement(dt, player.pos, { speed: Math.hypot(player.vel.x, player.vel.z), sprinting: player.sprinting, crouched: player.crouched, aiming: weapon.aim > 0.5, surface: player.surface });
    { const o = weapon.guns[weapon.slots[1 - weapon.slotIdx]]; touch.setLabel('weapon', o ? (o.def.short || o.label).toUpperCase() : '—'); } // the other slot's gun ([3.0] may be empty)
    updateUsable();
    if (player.thirdPerson) { weapon.view.visible = false; hud.setScoped(false); }
    targets.update(dt); for (const b of buildings) b.update(dt); destruction.update(dt); cityUpdate(dt);
    hud.setStance(player.crouched, player.leanTarget, player.thirdPerson);
    hud.update(dt);
    draw();
  };
  renderer.setAnimationLoop(() => { try { frame(); } catch (e) { reportError('frame', e); } });

  Minimap.attach({ version: VERSION, player, vehicles, buildings, roadside: roadside.layout, city, settings }).catch(e => console.warn('minimap off:', e.message)); // [3.0] minimap HUD hook (js/minimap.js: own ~15 Hz loop, data/hud.json)
  window.__game = { THREE, scene, renderer, player, weapon, targets, house, buildings, destruction, get truck() { return truck; }, vehicles, enterTruck: v => enterTruck(v), exitTruck: () => exitTruck(), roadside, world, crates, zombies, city, spawn, command, draw, input, hud, specs, tuning, settings, menu, start, sfx, hemi, sun, applyWorld, dayNight, noise, health, claimHeadlights, releaseHeadlights, get usable() { return usable; }, get started() { return started; }, scav };
}

boot().catch(err => {
  console.error(err);
  $('loading').textContent = `Failed to load: ${err.message}`;
});
