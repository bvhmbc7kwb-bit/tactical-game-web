// Tactical Game - web test build (throwaway sandbox). Boots the scene, loads JSON data, runs the loop.
import * as THREE from 'three';
import { loadSpecs, buildOperator } from './models.js';
import { Input } from './input.js';
import { setupTouch } from './touch.js';
import { Player } from './player.js';
import { Weapon } from './weapon.js';
import { Targets } from './targets.js';
import { House, loadMap } from './house.js';
import { loadRoadside, WorldSet } from './roadside.js';
import { Hud } from './hud.js';
import { Sfx } from './audio.js';
import { Settings } from './bindings.js';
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
  return ground;
}

async function boot() {
  const [specs, tuning, houseData, roadside] = await Promise.all([
    loadSpecs(`data/specs.json?v=${VERSION}`),
    fetch(`data/tuning.json?v=${VERSION}`, { cache: 'no-cache' }).then(r => { if (!r.ok) throw new Error(`tuning ${r.status}`); return r.json(); }),
    loadMap('data/maps/range_house.json', VERSION),
    loadRoadside(VERSION), // web-2.6: road, gas station, pickup, zombie (static, merged)
  ]);
  const settings = new Settings();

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
  const bakeGround = () => { // same formula three.js uses for a flat Lambert surface under hemisphere + directional light
    const k = Math.max(0, sun.position.clone().normalize().y);
    ground.material.color.copy(hemi.color).multiplyScalar(hemi.intensity).add(sun.color.clone().multiplyScalar(sun.intensity * k)).multiplyScalar(1 / Math.PI);
  };

  for (const d of tuning.targets.display_operators) {
    const op = buildOperator(specs, d.pose);
    op.position.set(d.x, 0, -d.dist); op.rotation.y = THREE.MathUtils.degToRad(d.yaw_deg);
    scene.add(op);
  }

  const hud = new Hud();
  const sfx = new Sfx();
  const input = new Input(tuning, settings);
  const targets = new Targets(scene, specs, tuning);
  const house = new House(scene, houseData);
  scene.add(roadside.root);
  const world = new WorldSet(house, roadside); // player collision, bullets and impacts see the house + the roadside props
  // ---- world lighting (web-2.5): dusk by default, a Time-of-day slider blends toward afternoon. Only colors,
  // intensities and the sun direction change (uniforms), so no shader is ever rebuilt.
  const WL = tuning.world;
  const applyWorld = t => {
    const A = WL.dusk, B = WL.afternoon, L = k => A[k].map((v, i) => v + (B[k][i] - v) * t), N = k => A[k] + (B[k] - A[k]) * t;
    scene.background.setRGB(...L('sky')); scene.fog.color.setRGB(...L('fog'));
    hemi.color.setRGB(...L('hemi_sky')); hemi.groundColor.setRGB(...L('hemi_ground')); hemi.intensity = N('hemi_intensity');
    sun.color.setRGB(...L('sun_color')); sun.intensity = N('sun_intensity'); sun.position.set(...L('sun_dir')).normalize().multiplyScalar(60);
    bakeGround(); house.setAmbient(N('interior_lift'));
  };
  applyWorld((settings.timeOfDay ?? WL.default_time ?? 0) / 100);
  targets.world = world;
  const player = new Player({ scene, specs, tuning, aspect: innerWidth / innerHeight, settings });
  player.ground = ground;
  player.world = world;
  const weapon = new Weapon({ specs, tuning, camera: player.eye, scene, sfx, targets, hud, input, settings });
  weapon.world = world;
  hud.setAmmo(weapon.ammo, tuning.weapon.mag_size);
  const touch = setupTouch(input, $('ui'));
  input.onTouchSync = () => touch.sync();
  const coarse = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;
  let started = false;

  const applyPaper = () => targets.papers.forEach((t, i) => { const d = settings[`paperD${i + 1}`]; if (Number.isFinite(d) && d !== t.dist) targets.setPaperDistance(i, d); });
  applyPaper();
  const applyAudio = () => sfx.setVolumes(settings.volMaster / 100, settings.volGun / 100, settings.volWorld / 100, settings.volUI / 100);
  applyAudio();
  settings.onChange(() => { weapon.applyAttachments(); applyPaper(); applyAudio(); applyWorld(settings.timeOfDay / 100); });
  const command = c => {
    if (c === 'clearHoles') { targets.clearHoles(); hud.toast('Paper holes cleared'); }
    else if (c === 'repairHouse') { house.repair(); hud.toast('House walls rebuilt'); }
    else if (c === 'resetBuilding') { house.resetAll(); hud.toast('Building reset: walls, glass, lights, doors closed'); }
  };
  house.onDoor = (d, open) => sfx.door(open);
  // ---- doors: X (tap) uses a door you are close to and facing; otherwise it reloads ----
  let usable = null;
  const _fwd = new THREE.Vector3(), _eye = new THREE.Vector3();
  const useLabel = () => {
    if (input.lastSource === 'keyboard') return 'F';
    if (input.lastSource === 'touch') return 'RELOAD btn';
    const b = settings.bindings.reload || settings.bindings.use;
    return b ? settings.label(settings.bindings.reload ? 'reload' : 'use') : 'F';
  };
  const updateUsable = () => {
    usable = null;
    if (!player.thirdPerson && !menu.isOpen) { player.eye.getWorldPosition(_eye); player.eye.getWorldDirection(_fwd); usable = house.usableDoor(_eye, _fwd); }
    hud.setPrompt(usable ? `${useLabel()}  ${house.isOpen(usable) ? 'Close' : 'Open'}` : '');
    touch.setLabel('reload', usable ? (house.isOpen(usable) ? 'CLOSE' : 'OPEN') : 'RELOAD');
  };

  // World pass, then the viewmodel (layer 1) after a depth clear so the rifle never clips into walls.
  const draw = () => {
    const cam = player.camera;
    renderer.info.reset();
    renderer.render(scene, cam);
    if (cam === player.eye && weapon.view.visible) {
      const bg = scene.background; scene.background = null; // a Color background would force a clear
      renderer.autoClear = false; renderer.clearDepth();
      const n0 = cam.near; cam.near = weapon.vmNear || n0; cam.updateProjectionMatrix(); // clips the stock in iron ADS
      cam.layers.set(1); renderer.render(scene, cam); cam.layers.set(0);
      cam.near = n0; cam.updateProjectionMatrix();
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
    root: $('menu'), settings, input, sfx, onCommand: c => command(c),
    stats: () => { const h = house.stats(); return `Now: ${h.broken} / ${h.panels} wall + glass panels broken · lights on ${h.lightsOn} / ${h.lights} · door ${h.doorsOpen ? 'open' : 'closed'}.`; },
    onToggle: open => {
      input.enabled = !open;
      input.mouse.fire = input.mouse.aim = false;
      if (open) { if (document.pointerLockElement) document.exitPointerLock(); touch.clearAim(); touch.show(false); }
      else { lockPointer(); refreshTouch(); }
    },
  });
  const openMenu = () => menu.open(input.prev.map(Boolean));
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

  addEventListener('resize', () => { ratio = Math.min(ratio, Math.sqrt(MAX_PIXELS / (innerWidth * innerHeight))); applySize(); player.setAspect(innerWidth / innerHeight); });

  // ---- pre-warm: build every shader program now (scene, effects, third-person body, scope/suppressor), not on the first shot ----
  player.body.visible = true; targets.prewarm(true);
  weapon.prewarm(renderer, player.eye);
  // ...and upload every geometry/texture now: one frame with frustum culling off, so turning toward something
  // (the house, a far paper target) never uploads buffers mid-play
  const culled = []; scene.traverse(o => { if (o.isMesh && o.frustumCulled) { o.frustumCulled = false; culled.push(o); } });
  draw(); for (const o of culled) o.frustumCulled = true;
  player.body.visible = false; targets.prewarm(false);

  onError((where, e, n) => { if (n === 1) hud.toast('Recovered from an error (see console)', 2); });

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
      if (a === 'reload') { if (usable) house.toggleDoor(usable); else weapon.startReload(); }   // context: use door / reload
      else if (a === 'reloadForce') weapon.startReload();
      else if (a === 'use') { if (usable) house.toggleDoor(usable); }
      else if (a === 'clearHoles') command('clearHoles');
      else if (a === 'switchWeapon') weapon.switchWeapon();             // web-2.6: Y / wheel / touch: rifle <-> pistol
      else if (a === 'weaponRifle') weapon.switchWeapon('rifle');       // key 1
      else if (a === 'weaponPistol') weapon.switchWeapon('pistol');     // key 2
      else if (a === 'view') { player.thirdPerson = !player.thirdPerson; touch.setActive('view', player.thirdPerson); hud.toast(player.thirdPerson ? 'Third-person inspect view' : 'First person'); }
    }
    if (menu.isOpen) {
      hud.setPrompt('');
      menu.update(dt, st.pad);   // gameplay is paused: no player/weapon update, no firing, no movement
      targets.update(dt); house.update(dt);
      hud.update(dt);
      draw();
      return;
    }
    player.update(dt, st, weapon);
    weapon.update(dt, st, player);
    touch.setLabel('weapon', (weapon.pending || weapon.active) === 'rifle' ? 'PISTOL' : 'RIFLE');
    updateUsable();
    if (player.thirdPerson) { weapon.view.visible = false; hud.setScoped(false); }
    targets.update(dt); house.update(dt);
    hud.setStance(player.crouched, player.leanTarget, player.thirdPerson);
    hud.update(dt);
    draw();
  };
  renderer.setAnimationLoop(() => { try { frame(); } catch (e) { reportError('frame', e); } });

  window.__game = { THREE, scene, renderer, player, weapon, targets, house, roadside, world, command, draw, input, hud, specs, tuning, settings, menu, start, sfx, hemi, sun, applyWorld, get usable() { return usable; }, get started() { return started; } };
}

boot().catch(err => {
  console.error(err);
  $('loading').textContent = `Failed to load: ${err.message}`;
});
