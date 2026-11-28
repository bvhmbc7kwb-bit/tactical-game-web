// Tactical Game - web test build (throwaway sandbox). Boots the scene, loads JSON data, runs the loop.
import * as THREE from 'three';
import { loadSpecs, buildOperator } from './models.js';
import { Input } from './input.js';
import { setupTouch } from './touch.js';
import { Player } from './player.js';
import { Weapon } from './weapon.js';
import { Targets } from './targets.js';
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
  const [specs, tuning] = await Promise.all([
    loadSpecs(`data/specs.json?v=${VERSION}`),
    fetch(`data/tuning.json?v=${VERSION}`, { cache: 'no-cache' }).then(r => { if (!r.ok) throw new Error(`tuning ${r.status}`); return r.json(); }),
  ]);
  const settings = new Settings();

  const canvas = $('game');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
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
  scene.fog = new THREE.Fog(0x9fc3e0, 60, 160);
  scene.add(new THREE.HemisphereLight(0xdfefff, 0x4a4a3a, 1.6));
  const sun = new THREE.DirectionalLight(0xffffff, 2.2); sun.position.set(-30, 50, 20); scene.add(sun);

  const ground = makeGround(); scene.add(ground);

  for (const d of tuning.targets.display_operators) {
    const op = buildOperator(specs, d.pose);
    op.position.set(d.x, 0, -d.dist); op.rotation.y = THREE.MathUtils.degToRad(d.yaw_deg);
    scene.add(op);
  }

  const hud = new Hud();
  const sfx = new Sfx();
  const input = new Input(tuning, settings);
  const targets = new Targets(scene, specs, tuning);
  const player = new Player({ scene, specs, tuning, aspect: innerWidth / innerHeight, settings });
  player.ground = ground;
  const weapon = new Weapon({ specs, tuning, camera: player.eye, scene, sfx, targets, hud, input, settings });
  hud.setAmmo(weapon.ammo, tuning.weapon.mag_size);
  const touch = setupTouch(input, $('ui'));
  input.onTouchSync = () => touch.sync();
  const coarse = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;
  let started = false;

  settings.onChange(() => weapon.applyAttachments());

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
    root: $('menu'), settings, input, sfx,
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
    else if (settings.migratedFrom) hud.toast('New: LS click = sprint, or lean left while aiming (Menu > Context button)', 5);
  };
  $('startBtn').addEventListener('click', start);
  addEventListener('touchend', () => sfx.unlock(), { passive: true });
  addEventListener('click', () => started && sfx.unlock());
  $('loading').classList.add('hidden');
  $('startBtn').disabled = false;
  $('buildTag').textContent = BUILD;

  addEventListener('resize', () => { ratio = Math.min(ratio, Math.sqrt(MAX_PIXELS / (innerWidth * innerHeight))); applySize(); player.setAspect(innerWidth / innerHeight); });

  // ---- pre-warm: build every shader program now (scene, effects, third-person body, scope/suppressor), not on the first shot ----
  player.body.visible = true;
  weapon.prewarm(renderer, player.eye);
  player.body.visible = false;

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
      renderer.render(scene, player.camera);
      return;
    }
    for (const a of st.pressed) {
      if (a === 'menu') { if (menu.isOpen && menu.listening) menu.cancelListen(); else if (menu.isOpen) menu.close(); else openMenu(); continue; }
      if (a === 'menuEsc') { if (menu.isOpen) { menu.listening ? menu.cancelListen() : menu.close(); } else if (!document.pointerLockElement) openMenu(); continue; }
      if (menu.isOpen) continue;
      if (a === 'reload') weapon.startReload();
      else if (a === 'view') { player.thirdPerson = !player.thirdPerson; touch.setActive('view', player.thirdPerson); hud.toast(player.thirdPerson ? 'Third-person inspect view' : 'First person'); }
    }
    if (menu.isOpen) {
      menu.update(dt, st.pad);   // gameplay is paused: no player/weapon update, no firing, no movement
      targets.update(dt);
      hud.update(dt);
      renderer.render(scene, player.camera);
      return;
    }
    player.update(dt, st, weapon);
    weapon.update(dt, st, player);
    if (player.thirdPerson) { weapon.view.visible = false; hud.setScoped(false); }
    targets.update(dt);
    hud.setStance(player.crouched, player.leanTarget, player.thirdPerson);
    hud.update(dt);
    renderer.render(scene, player.camera);
  };
  renderer.setAnimationLoop(() => { try { frame(); } catch (e) { reportError('frame', e); } });

  window.__game = { THREE, scene, renderer, player, weapon, targets, input, hud, specs, tuning, settings, menu, start, get started() { return started; } };
}

boot().catch(err => {
  console.error(err);
  $('loading').textContent = `Failed to load: ${err.message}`;
});
