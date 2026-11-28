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
import { BUILD } from './version.js';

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
    loadSpecs('data/specs.json'),
    fetch('data/tuning.json', { cache: 'no-cache' }).then(r => { if (!r.ok) throw new Error(`tuning ${r.status}`); return r.json(); }),
  ]);
  const settings = new Settings();

  const canvas = $('game');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  renderer.setSize(innerWidth, innerHeight, false);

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
  const weapon = new Weapon({ specs, tuning, camera: player.eye, scene, sfx, targets, hud, input });
  hud.setAmmo(weapon.ammo, tuning.weapon.mag_size);
  const touch = setupTouch(input, $('ui'));
  touch.setActive('scope', weapon.scopeOn);
  const coarse = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;
  let started = false;

  const syncHints = () => hud.setAttHints(`${settings.label('scope')} / 1`, `${settings.label('silencer')} / 2`);
  settings.onChange(syncHints); syncHints();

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
  };
  $('startBtn').addEventListener('click', start);
  addEventListener('touchend', () => sfx.unlock(), { passive: true });
  addEventListener('click', () => started && sfx.unlock());
  $('loading').classList.add('hidden');
  $('startBtn').disabled = false;
  $('buildTag').textContent = BUILD;

  addEventListener('resize', () => { renderer.setSize(innerWidth, innerHeight, false); player.setAspect(innerWidth / innerHeight); });

  // ---- loop ----
  const clock = new THREE.Clock();
  renderer.setAnimationLoop(() => {
    const dt = Math.min(clock.getDelta(), 0.05);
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
      else if (a === 'crouch') player.toggleCrouch();
      else if (a === 'leanL') player.toggleLean(-1);
      else if (a === 'leanR') player.toggleLean(1);
      else if (a === 'scope') { weapon.toggleScope(); touch.setActive('scope', weapon.scopeOn); }
      else if (a === 'silencer') { weapon.toggleSilencer(); touch.setActive('silencer', weapon.silencerOn); }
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
  });

  window.__game = { THREE, scene, renderer, player, weapon, targets, input, hud, specs, tuning, settings, menu, start, get started() { return started; } };
}

boot().catch(err => {
  console.error(err);
  $('loading').textContent = `Failed to load: ${err.message}`;
});
