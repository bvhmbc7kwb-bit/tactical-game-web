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

const $ = id => document.getElementById(id);
const SETTINGS_KEY = 'tactical-game-web-settings-v1';
const settings = Object.assign({ sensIndex: 2, mouseSens: 1, touchSens: 1, invertY: false }, JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}'));
const saveSettings = () => localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));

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

  // Display operators near spawn so the developer can see the models
  for (const d of tuning.targets.display_operators) {
    const op = buildOperator(specs, d.pose);
    op.position.set(d.x, 0, -d.dist); op.rotation.y = THREE.MathUtils.degToRad(d.yaw_deg);
    scene.add(op);
  }

  const hud = new Hud();
  const sfx = new Sfx();
  const input = new Input(tuning, settings);
  const targets = new Targets(scene, specs, tuning);
  const player = new Player({ scene, specs, tuning, aspect: innerWidth / innerHeight });
  player.ground = ground;
  const weapon = new Weapon({ specs, tuning, camera: player.eye, scene, sfx, targets, hud, input });
  hud.setAmmo(weapon.ammo, tuning.weapon.mag_size);
  const touch = setupTouch(input, $('ui'));
  touch.setActive('scope', weapon.scopeOn);
  const coarse = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;

  // ---- input source / controller status ----
  const refreshTouch = () => touch.show(started && !helpOpen && (input.lastSource === 'touch' || (input.lastSource === 'none' && coarse && input.gamepadIndex == null)));
  input.onSourceChange = refreshTouch;
  input.onGamepad = gp => {
    if (gp) { hud.setPad('🎮 Controller connected', true); hud.toast('Controller connected'); $('startPad').textContent = '🎮 Controller connected - press A or tap Start'; }
    else hud.setPad('🎮 Press any controller button to connect', false);
    refreshTouch();
  };
  hud.setPad('🎮 Press any controller button to connect', false);

  // ---- help overlay + settings ----
  let helpOpen = false, started = false;
  const help = $('help');
  const setHelp = open => {
    helpOpen = open; help.classList.toggle('show', open); input.enabled = !open;
    if (open && document.pointerLockElement) document.exitPointerLock();
    refreshTouch();
  };
  $('helpClose').addEventListener('click', () => { setHelp(false); lockPointer(); });
  const sens = $('sensPad'), sensMouse = $('sensMouse'), sensTouch = $('sensTouch'), inv = $('invertY');
  const syncSettingsUI = () => {
    sens.value = settings.sensIndex; $('sensPadVal').textContent = `${settings.sensIndex + 1}/${tuning.look.sensitivity_steps.length}`;
    sensMouse.value = settings.mouseSens; sensTouch.value = settings.touchSens; inv.checked = settings.invertY;
  };
  sens.max = tuning.look.sensitivity_steps.length - 1;
  sens.oninput = () => { settings.sensIndex = +sens.value; saveSettings(); syncSettingsUI(); };
  sensMouse.oninput = () => { settings.mouseSens = +sensMouse.value; saveSettings(); };
  sensTouch.oninput = () => { settings.touchSens = +sensTouch.value; saveSettings(); };
  inv.onchange = () => { settings.invertY = inv.checked; saveSettings(); };
  syncSettingsUI();
  $('fsBtn').addEventListener('click', () => {
    const el = document.documentElement;
    (el.requestFullscreen || el.webkitRequestFullscreen)?.call(el)?.catch?.(() => {});
  });

  function lockPointer() {
    if (!coarse && started && !helpOpen && !document.pointerLockElement) canvas.requestPointerLock?.()?.catch?.(() => {});
  }
  canvas.addEventListener('click', lockPointer);
  document.addEventListener('pointerlockchange', () => {
    if (!document.pointerLockElement && started && !helpOpen && input.lastSource === 'keyboard') setHelp(true); // Esc pauses
  });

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
  // Any later tap also (re)unlocks audio on iOS
  addEventListener('touchend', () => sfx.unlock(), { passive: true });
  addEventListener('click', () => started && sfx.unlock());
  $('loading').classList.add('hidden');
  $('startBtn').disabled = false;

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
      if (a === 'help') { setHelp(!helpOpen); continue; }
      if (a === 'helpClose') { if (helpOpen) setHelp(false); continue; }
      if (helpOpen) continue;
      if (a === 'reload') weapon.startReload();
      else if (a === 'crouch') player.toggleCrouch();
      else if (a === 'leanL') player.toggleLean(-1);
      else if (a === 'leanR') player.toggleLean(1);
      else if (a === 'scope') { weapon.toggleScope(); touch.setActive("scope", weapon.scopeOn); }
      else if (a === 'silencer') { weapon.toggleSilencer(); touch.setActive('silencer', weapon.silencerOn); }
      else if (a === 'view') { player.thirdPerson = !player.thirdPerson; touch.setActive('view', player.thirdPerson); hud.toast(player.thirdPerson ? 'Third-person inspect view' : 'First person'); }
      else if (a === 'sens') {
        settings.sensIndex = (settings.sensIndex + 1) % tuning.look.sensitivity_steps.length; saveSettings(); syncSettingsUI();
        hud.toast(`Look sensitivity ${settings.sensIndex + 1}/${tuning.look.sensitivity_steps.length}`);
      }
    }
    player.update(dt, st, weapon);
    weapon.update(dt, st, player);
    if (player.thirdPerson) { weapon.view.visible = false; hud.setScoped(false); }
    targets.update(dt);
    hud.setStance(player.crouched, player.leanTarget, player.thirdPerson);
    hud.update(dt);
    renderer.render(scene, player.camera);
  });

  window.__game = { THREE, scene, renderer, player, weapon, targets, input, hud, specs, tuning, start, get started() { return started; } };
}

boot().catch(err => {
  console.error(err);
  $('loading').textContent = `Failed to load: ${err.message}`;
});
