# Web test build (throwaway sandbox)

A super simple HTML / Three.js first-person test for checking **movement and gunplay feel** on the iPad (Safari, landscape, Xbox controller) before the Swift Playgrounds build exists. Approved by the developer as a one-off build; it is **not** the game and its code does not carry to Swift. What carries over is the data: models load at runtime from `data/specs.json` (a copy of `docs/models/specs.json`, v3) and feel numbers from `data/tuning.json`.

**Play:** https://bvhmbc7kwb-bit.github.io/tactical-game-web/ (public static copy of this folder; tip: Share → Add to Home Screen for full screen).

## What's in it

- One flat range: steel plates (10/25/45/60 m), Operator_Base voxel dummies (7/15/30 m, headshot = instant knockdown), crates. Hits flash, knock down, then reset after 2.5 s. Yellow posts mark every 10 m.
- Two display Operator_Base models near spawn (standing pose and hold_rifle pose).
- **v3 detailed voxel models** (build web-2.2):
  - Operator: face, helmet, plate carrier and pouches, belt, gloves, knee pads, boots with soles.
  - Rifle: receiver details, ejection port, charging handle, rail ribs, vents, mag ribs, grip texture, iron sights.
  - Suppressor: baffles and end cap.
  - Scope: tinted lenses, turrets, rings, eyepiece.

  See `docs/models/*.v3.md` in the private repo. Each rigid part group (node) is merged into one mesh with hidden faces culled, so a full operator is 6 draw calls and the rifle is 2.
- AR_Voxel_Rifle viewmodel with gloved hands on the `grip` / `support` sockets (arm blocks hidden, per the v2 note). Voxel_2xScope mounts on `rail_top`, Voxel_Silencer on `muzzle_tip`, both via the spec sockets, switched in the menu.
- Hitscan, 800 rpm, 30-round mag, reload (2.2 s / 2.7 s empty), spread + bloom, recoil climb, muzzle flash, hit markers (red = headshot), ammo HUD, crosshair that shows the real spread.
- ADS: irons = 1.25x zoom; scope ON = 2x zoom with a scope overlay. Suppressor ON = quieter synthesized shot and no muzzle flash.
- Crouch, R6-style lean left/right (camera roll + offset), sprint, no jump; hold or toggle per action. Third-person inspect view.

## Controls

Default Xbox bindings (every one except Menu can be remapped in the in-game menu: press **Menu**, **Esc**, **H** or the touch **☰ MENU** button, pick a row with A / tap, then press the new button; conflicts swap, ✕ / X clears, Menu button cancels). The browser saves these settings, and "Reset to defaults" restores all of them:

- bindings
- **Hold vs Toggle** per action
- the **context button**
- look sensitivity X / Y and the ADS multiplier
- invert-Y, vibration and *Un-aiming cancels lean*
- the attachment switches

| Action | Xbox controller (default) | Mode (default) | Keyboard / mouse | Touch |
|---|---|---|---|---|
| Move | Left stick | | WASD | Left side: drag stick |
| Look | Right stick | | Mouse (click to lock) | Right side: drag (also while holding FIRE) |
| Fire (full auto, ~800 rpm) | RT (light pull > 15%) | hold (fixed) | LMB | FIRE (hold) |
| Aim (ADS) | LT | **hold** | RMB | AIM (on-screen toggle) |
| Sprint (forward) | LB, **and LS click when not aiming** (context) | **hold** | Shift | SPRINT (on-screen toggle) |
| Crouch | B | **toggle** | C | CROUCH (on-screen toggle) |
| Lean left | **LS click while aiming** (context); no direct binding by default | **toggle** | Q | LEAN L (on-screen toggle) |
| Lean right | RS click | **toggle** | E | LEAN R (on-screen toggle) |
| Reload | X | tap | R | RELOAD |
| 3rd-person inspect | View | tap | V | 3RD |
| Menu (fixed) | Menu | | H / Esc | ☰ MENU |
| (free) | A, RB, Y, D-pad | | | |

**Scope and suppressor have no button bindings.** Switch them in the menu (Attachments section: 2x scope, Suppressor); the HUD chips only show their state. Hold/Toggle: in the menu, press ◀ ▶ on a row (controller) or tap its HOLD/TOGGLE chip; it applies to controller, keyboard and mouse. Leaning one way replaces the other. Touch buttons are always on-screen toggles.

Menu navigation with the controller: D-pad or left stick moves focus, A selects / flips a switch, X clears a binding, left/right adjusts sliders or flips hold/toggle, B or Menu goes back. Gameplay is paused while the menu is open. Firing or aiming cancels sprint.

### Smart context button (web-2.2)

- **LS click** sprints when you are not aiming (hip-fire or moving).
- **While aiming** (LT held, or toggled on), the same click leans left.
- **RS click** always leans right.
- The action is chosen when you press and lasts until you release.
- The action's own Hold/Toggle setting still applies, so with the defaults a context sprint is hold and a context lean is toggle.

Changing it in the menu (*Context button* section):
- Turn it on or off.
- Pick another button (A, then press it).
- Choose the two actions with ◀ ▶ or tap the arrows. Options: sprint, crouch, lean left, lean right, reload, inspect.

While the context button is on, no other action can be bound to that button. Choosing a context button unbinds whatever used it.

**LB stays bound to sprint** as a second sprint button. That way a long sprint does not need a stick click, and saved web-2.1 bindings keep working. Clear it in the menu if you want LB free.

**Saves from web-2.0/2.1 migrate automatically.** LS click becomes the context button and whatever was on it (normally Lean left) is unbound; everything else is kept. A one-time toast explains the change.

Transitions:
- Entering ADS stops sprint, whether it came from hold, toggle or touch. A sprint input held into ADS (or toggled during it) must be pressed again afterwards, so there is no stuck sprint when ADS ends.
- LS while aiming only leans and never starts a sprint.
- **Un-aiming cancels lean** (both sides). This is on by default and can be switched off in Look & aim. Held lean inputs must be pressed again.

Safari only exposes a controller after a button press, so the start screen says "press any button".

## Stability notes (web-2.1, kept in web-2.2)

- All shader programs (including muzzle flash, tracers, ground marks, third-person body, scope, suppressor) are built at load (`renderer.compile`), so the first shot does not stall.
- Targets are hit with a broad-phase sphere test plus an analytic ground hit; tracers, ground marks, flash and sounds come from fixed-size pools; no geometry, material or texture is created while playing.
- Shots use pre-rendered audio buffers with a voice cap; no sound is scheduled while the AudioContext is suspended.
- Drawing buffer capped at ~3 MP (a 13" iPad Pro at 2x would be ~5.7 MP) and stepped down automatically if frames stay slow.
- The frame loop and the hit path are guarded; WebGL context loss shows a message and recovers (or offers a reload).
- web-2.2 models are merged per node with per-vertex colors, which cuts the scene from about 174 to about 66 draw calls even with about 4.5x more voxels. Model geometry is built once at load and shared; no geometry is created while playing.
- Vibration is off by default and rate-limited. All script/style URLs carry `?v=<VERSION>` (import map) so Safari never serves stale modules; `tools/deploy_web.sh` refuses to deploy if they disagree with `js/version.js`.

## Files

```
index.html  style.css  manifest.webmanifest  icon-*.png
vendor/three.module.min.js   three.js r170 (MIT, vendored - no CDN needed)
data/specs.json              copy of docs/models/specs.json (v3) - do not edit here
data/tuning.json             movement / weapon / camera numbers
js/main.js     boot, scene, loop
js/models.js   voxel models from JSON: merged per node (one draw call each), hidden faces culled, sockets, attach
js/input.js    gamepad (standard mapping) + keyboard/mouse merge
js/touch.js    touch stick, look drag, buttons
js/player.js   movement, crouch, lean, look, recoil, 3rd-person camera
js/weapon.js   viewmodel, hitscan, mag/reload, spread, flash, attachments
js/targets.js  plates, dummies, crates
js/bindings.js  actions, default bindings, saved settings
js/menu.js      menu: remap, hold/toggle, attachments, sliders, controller navigation
js/report.js    rate-limited error reporting
js/effects.js   pooled tracers + ground marks
js/version.js   build id (shown on the start screen and in the menu)
js/hud.js      HUD
js/audio.js    WebAudio-synthesized sounds (no audio files)
```

## Run locally / redeploy

- Local: `cd web-prototype && python3 -m http.server 8000`, open http://localhost:8000.
- Redeploy the public copy: `tools/deploy_web.sh` (syncs `docs/models/specs.json`, pushes this folder to the public `tactical-game-web` repo on `main` + `gh-pages`; Pages serves `gh-pages`). This private repo stays the source of truth; never edit the public repo directly.
