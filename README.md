# Web test build (throwaway sandbox)

A super simple HTML / Three.js first-person test for checking **movement and gunplay feel** on the iPad (Safari, landscape, Xbox controller) before the Swift Playgrounds build exists. Approved by the developer as a one-off build; it is **not** the game and its code does not carry to Swift. What carries over is the data: models load at runtime from `data/specs.json` (a copy of `docs/models/specs.json`, v2) and feel numbers from `data/tuning.json`.

**Play:** https://bvhmbc7kwb-bit.github.io/tactical-game-web/ (public static copy of this folder; tip: Share → Add to Home Screen for full screen).

## What's in it

- One flat range: steel plates (10/25/45/60 m), Operator_Base voxel dummies (7/15/30 m, headshot = instant knockdown), crates. Hits flash, knock down, then reset after 2.5 s. Yellow posts mark every 10 m.
- Two display Operator_Base models near spawn (standing pose and hold_rifle pose).
- AR_Voxel_Rifle viewmodel with hands on the `grip` / `support` sockets (arm blocks hidden, per the v2 note). Voxel_2xScope mounts on `rail_top`, Voxel_Silencer on `muzzle_tip`, both via the spec sockets, toggleable in game.
- Hitscan, 800 rpm, 30-round mag, reload (2.2 s / 2.7 s empty), spread + bloom, recoil climb, muzzle flash, hit markers (red = headshot), ammo HUD, crosshair that shows the real spread.
- ADS: irons = 1.25x zoom; scope ON = 2x zoom with a scope overlay. Suppressor ON = quieter synthesized shot and no muzzle flash.
- Crouch (toggle), R6-style lean left/right (toggle, camera roll + offset), sprint on keyboard only, no jump. Third-person inspect view.

## Controls

Default Xbox bindings (every one except Menu can be remapped in the in-game menu: press **Menu**, **Esc**, **H** or the touch **☰ MENU** button, pick a row with A / tap, then press the new button; conflicts swap, ✕ / X clears, Menu button cancels). Bindings, look sensitivity X / Y, ADS multiplier and invert-Y are saved in the browser; "Reset to defaults" restores everything.

| Action | Xbox controller (default) | Keyboard / mouse | Touch |
|---|---|---|---|
| Move | Left stick | WASD | Left side: drag stick |
| Look | Right stick | Mouse (click to lock) | Right side: drag (also while holding FIRE) |
| Fire (full auto, ~800 rpm) | RT (light pull > 15%) | LMB | FIRE (hold) |
| Aim (ADS, hold) | LT | RMB | AIM (toggle) |
| Sprint (hold, forward) | LB | Shift | SPRINT (toggle) |
| Crouch (toggle) | B | C | CROUCH |
| Reload | X | R | RELOAD |
| Lean left (toggle) | LS click | Q | LEAN L |
| Lean right (toggle) | RS click | E | LEAN R |
| Scope on/off | Y | 1 | SCOPE |
| Suppressor on/off | D-pad ↑ | 2 | SUPP |
| Third-person inspect | View | V | 3RD |
| Menu (fixed) | Menu | H / Esc | ☰ MENU |
| (free) | A, RB, D-pad ←/→/↓ | | |

Menu navigation with the controller: D-pad or left stick moves focus, A selects, X clears a binding, left/right adjusts sliders, B or Menu goes back. Gameplay is paused while the menu is open. Firing or aiming cancels sprint.

Safari only exposes a controller after a button press, so the start screen says "press any button".

## Files

```
index.html  style.css  manifest.webmanifest  icon-*.png
vendor/three.module.min.js   three.js r170 (MIT, vendored - no CDN needed)
data/specs.json              copy of docs/models/specs.json (v2) - do not edit here
data/tuning.json             movement / weapon / camera numbers
js/main.js     boot, scene, loop
js/models.js   voxel models from JSON (one shared cube geometry), sockets, attach
js/input.js    gamepad (standard mapping) + keyboard/mouse merge
js/touch.js    touch stick, look drag, buttons
js/player.js   movement, crouch, lean, look, recoil, 3rd-person camera
js/weapon.js   viewmodel, hitscan, mag/reload, spread, flash, attachments
js/targets.js  plates, dummies, crates
js/bindings.js  actions, default bindings, saved settings
js/menu.js      menu: remap, sliders, controller navigation
js/effects.js   pooled tracers + ground marks
js/version.js   build id (shown on the start screen and in the menu)
js/hud.js      HUD
js/audio.js    WebAudio-synthesized sounds (no audio files)
```

## Run locally / redeploy

- Local: `cd web-prototype && python3 -m http.server 8000`, open http://localhost:8000.
- Redeploy the public copy: `tools/deploy_web.sh` (syncs `docs/models/specs.json`, pushes this folder to the public `tactical-game-web` repo on `main` + `gh-pages`; Pages serves `gh-pages`). This private repo stays the source of truth; never edit the public repo directly.
