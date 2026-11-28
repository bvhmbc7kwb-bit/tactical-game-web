# Web test build (throwaway sandbox)

A super simple HTML / Three.js first-person test for checking **movement and gunplay feel** on the iPad (Safari, landscape, Xbox controller) before the Swift Playgrounds build exists. Approved by the developer as a one-off build; it is **not** the game and its code does not carry to Swift. What carries over is the data: models load at runtime from `data/specs.json` (a copy of `docs/models/specs.json`, v3.1) and feel numbers from `data/tuning.json`.

**Play:** https://bvhmbc7kwb-bit.github.io/tactical-game-web/ (public static copy of this folder; tip: Share → Add to Home Screen for full screen).

## What's in it

**New in web-2.5**
- **Z-fighting / overlap fixes (data level).** The flicker at the bed, the window sills and the door frame came from coplanar faces (two boxes sharing a face plane) and from wall panels poking into the frame openings. Now:
  - Wall panels stop at the frame's *rough opening* (its outline) and reach 5 mm into the frame. No wall slivers are left inside the doorway, and no panel face lines up with a frame face.
  - Window sill and head span the full frame width. Mullions, couch, TV and bed blanket were adjusted so no two faces share a plane.
  - A new automated check (`tools/coplanar.py`, run by `gen_range_house.py` and by the standalone `tools/verify_props.py`, which `tools/deploy_web.sh` also runs) rejects any same-plane, same-facing face pair over 1 mm², any panel in an opening and any panel reaching more than 5 mm into a frame. The 2.4 data had 106 such problems; 2.5 has 0.
- **Destructible lights.** One round breaks the table lamp, the wall sconce or the ceiling fan's light kit:
  - glass-colored voxel debris (pooled) and a glass tinkle;
  - the glowing parts turn dark at once;
  - the attached point light goes to intensity 0. It stays in the scene, so no shader recompiles; verified: programs stay at 11.
  - The fan's motor and blades **keep spinning** (only its light kit breaks).
  - With all three broken, the room is lit only by the dusk outside.
  - There is now a 3rd point light, on the fan light kit; the budget is still ≤ 3.
- **Front door opens and closes.**
  - It swings inward 92° in 0.45 s, animated; walking and bullet collision follow the leaf as it moves.
  - It starts closed. A prompt **"X Open" / "X Close"** shows when you are within 1.9 m and facing it (F on keyboard, the RELOAD button turns into OPEN/CLOSE on touch).
  - The door is **not breakable but stops bullets** (wood splinters, a thud).
  - There are no interior doors: the floor plan is open (the bedroom partition is a half-wall, no interior doorway), so only the front door is animated. The map format supports more (`leaf` on any door opening).
- **Tap vs hold input layer.** Every binding is now *button + gesture*:
  - **press**: acts on button down, as before.
  - **tap**: released before the threshold.
  - **hold**: kept down past the threshold.
  - The threshold is a slider (Controls tab, 150–600 ms, default 260 ms).
  - **X tap = use door if you face one, otherwise reload. X hold = reload, always** (so you can still reload while standing at a door).
  - A tap on a button that also has a hold action fires on release (≤ 260 ms later); press bindings stay instant.
  - Change the gesture with **Y** on a row or tap its gesture chip.
  - Saves from 2.4 and older migrate: X reload becomes X tap, and X hold = reload is added. A one-time toast explains it.
- **Menu tabs**:
  - Tabs: Controls · Sensitivity · Attachments · Range / Targets · World · Audio · Help.
  - **LB / RB** switch tabs anywhere in the menu; on the tab bar, D-pad left/right also works; tabs can be tapped. Same look as before.
  - **World tab:** *Reset building damage* (walls + glass + lights + door closed), live house stats and a *Time of day* slider.
  - *Reset to defaults* is kept.
- **Audio tab (master volume).**
  - **Master volume** (default 80%) plus **Gunfire + weapon**, **Impacts + world** (hits, steel, glass, bulbs, doors) and **Menu / UI** sliders.
  - Each is one WebAudio GainNode bus feeding a master gain (zero cost per shot); 0 = mute (shots are not even scheduled when master = 0).
  - Saved; *Reset to defaults* and *Reset volumes* restore them; usable with controller (◀ ▶) and touch.
- **Dusk lighting**:
  - Low warm sun from behind-left of the firing line, dimmer and warmer hemisphere light, dusky mauve sky and fog.
  - The ground is unlit with its color baked from the same sun and hemisphere values, so it always matches.
  - Targets stay readable at 100 m (sun on their faces).
  - Interior: the lamps and fan light carry the room; the ceiling's emissive lift is lowered for dusk.
  - The *Time of day* slider (World tab) blends dusk → afternoon (the 2.4 look). It only sets light colors and intensities: no new shaders.
  - All values live in `data/tuning.json` → `world`.

**New in web-2.4**
- **Iron-sight viewmodel fix.** Before, in iron ADS the rifle sat 0.5 m in front of the eye, so the buttstock and buffer tube were 18–34 cm ahead of the camera and filled the bottom-center of the screen; at the hip the muzzle was angled outward. Now the eye sits on the sight line about 20 cm behind the rear sight (the front post is centered in the rear aperture), the hip pose is lower-right with the muzzle angled in, and the viewmodel is drawn in its own pass after a depth clear, with its own near plane (0.17 m in iron ADS, so the stock and buffer tube are clipped; 0.03 m at the hip; 0.05 m with the scope). Bonus: the rifle no longer pokes into walls. The 50 m zero is unchanged (sight heights come from the specs).
- **Range house** (~74 m² / ~800 sq ft L-shaped house, left of the lanes, from `data/maps/range_house.json` + `data/props/props.json`):
  - bedroom corner: bed, nightstand + lamp, rug, plant
  - living area: rug, coffee table, couch, TV console
  - dining table with 4 chairs, cabinet
  - ceiling fan (spinning), wall sconce, windows, front door with steps, plants
  - white walls with gray trim, wood plank floor, ceiling and roof
  - Walk in through the door: wall and furniture collision plus a 0.35 m step-up.
- **Destruction:** every wall (including trim and glass) is a grid of panels up to 0.5 × 0.5 m (587 panels + 4 glass in 2.4; 598 + 4 in 2.5 with rough openings). Each panel has HP: wall 100 (3 rounds), trim 140 (5), glass 1. Panels darken as they take damage and vanish with a pooled debris puff when broken; their collision turns off, so you can shoot a hole and walk or shoot through it. Window and door frames and the door leaf are **not** breakable. All opaque panels are one instanced mesh, so breaking a panel only changes one instance matrix (no geometry rebuild, no shader compile). Menu → World → *Reset building damage* restores it (2.5: also lights and the door).
- **Lights:** the lamp shade and sconce glow (unlit parts) and carry the build's only 2 point lights, created at load.
- **Paper grid targets:** three paper sheets (60 × 80 cm, 2.5 cm grid, scoring rings every 2.5 cm) on stands in lanes right of the steel. Every round leaves a hole at the exact hit point (instanced decals, 200 per target, the oldest is recycled). Each target's distance is a menu slider (Paper targets section, 5–100 m, default 10 / 25 / 50 m, saved, with *Reset paper distances*). Moving a target moves its stand and **keeps its holes**. Clear holes with **Y** (controller), **K** (keyboard) or *Clear paper holes* in the menu. Targets turn to face the firing line. The ground, lane lines and distance signs (now also 5, 50, 75, 100 m) reach 100 m, and the same ballistics and zero apply.

- One flat range: steel plates (10/25/45/60 m), Operator_Base voxel dummies (7/15/30 m, headshot = instant knockdown), crates. Hits flash, knock down, then reset after 2.5 s.
- **Distance markers (web-2.3):** a white ground line across the lane at every target distance (7, 10, 12, 15, 20, 25, 30, 45, 60 m) plus a yellow "N m" sign on posts on both sides. All lines/posts are one merged mesh and all signs are one quad mesh with a canvas-texture atlas, so 2 draw calls total.
- **Texas star (web-2.3):** at 20 m, 2.5 m left of center. A hub on an axle with 5 spokes carrying 16 cm steel plates (2 kg each). A hit knocks the plate off; the star then turns from the off-balance gravity torque of the plates still attached (τ = −Σ m·g·r·cos θᵢ, I = I_hub + Σ m·r², viscous damping + a little axle friction) and also takes the bullet's angular impulse. Steel "ping" on every hit (slightly higher on the star). It resets 2.5 s after the last plate falls (the normal target reset) or after 10 s idle with plates left.
- Two display Operator_Base models near spawn (standing pose and hold_rifle pose).
- **v3.1 model fixes (web-2.3):** scope rail mount centered under the scope body (optic middle = mount middle, flush on 2 rail teeth; eye relief and ADS line unchanged), suppressor slimmed to 5.5 cm OD with proportionate baffles, realistic-size gloves (9 × 10 × 9 cm) in dark coyote against ranger-green sleeves. Hand sockets still 0 mm off grip/support.
- **v3 detailed voxel models** (build web-2.2):
  - Operator: face, helmet, plate carrier and pouches, belt, gloves, knee pads, boots with soles.
  - Rifle: receiver details, ejection port, charging handle, rail ribs, vents, mag ribs, grip texture, iron sights.
  - Suppressor: baffles and end cap.
  - Scope: tinted lenses, turrets, rings, eyepiece.

  See `docs/models/*.v3.md` in the private repo. Each rigid part group (node) is merged into one mesh with hidden faces culled, so a full operator is 6 draw calls and the rifle is 2.
- AR_Voxel_Rifle viewmodel with gloved hands on the `grip` / `support` sockets (arm blocks hidden, per the v2 note). Voxel_2xScope mounts on `rail_top`, Voxel_Silencer on `muzzle_tip`, both via the spec sockets, switched in the menu.
- **Projectile ballistics (web-2.3, no hitscan)**, 800 rpm, 30-round mag, reload (2.2 s / 2.7 s empty), spread + bloom, recoil climb, muzzle flash, hit markers (red = headshot), ammo HUD, crosshair that shows the real spread.
- ADS: irons = 1.25x zoom; scope ON = 2x zoom with a scope overlay. Suppressor ON = quieter synthesized shot and no muzzle flash.
- Crouch, R6-style lean left/right (camera roll + offset), sprint, no jump; hold or toggle per action. Third-person inspect view.

## Ballistics (web-2.3)

Every shot is a pooled projectile (max 64 live) integrated each frame (semi-implicit Euler, substeps ≤ 1/120 s) with a **swept segment raycast** from the previous to the new position against targets, dummies, steel and the ground, so nothing tunnels (one 50 ms frame at 880 m/s is a 44 m segment and still hits a plate 0.5 m away). Tracers are drawn from the projectile itself (hidden for the first 3 m, 8 m streak).

| Value | Setting | Why |
|---|---|---|
| Muzzle velocity | **880 m/s** | Typical 5.56 from a 14.5–16" AR (M855 ~880–940 m/s). Not scaled: the range is only 60 m, so flight time stays ≤ ~70 ms and a real number costs nothing. Scaling it down would add fake lead and drop that an AR doesn't have at these distances. |
| Gravity | 9.81 m/s² | real |
| Drag | a = −k·|v|·v, k = 0.0008 /m | ~8% speed lost per 100 m, roughly 5.56 behaviour; 838 m/s left at 60 m |
| Bullet mass | 4 g | used for the impulse on steel and the Texas star |
| Zero | **50 m**, both sights | Round leaves the bore below the sight line by the sight height (irons 7.2 cm, scope 12.2 cm, from specs.json) and is angled up to cross it at 50 m |

Point of impact relative to the aim point (same integrator as the game):

| Distance | 7 m | 10 m | 15 m | 20 m | 25 m | 30 m | 45 m | 50 m | 60 m |
|---|---|---|---|---|---|---|---|---|---|
| Irons (zero angle 1.79 mrad) | −6.0 cm | −5.5 | −4.7 | −3.9 | −3.2 | −2.5 | −0.6 | 0 | +1.0 |
| 2x scope (2.79 mrad) | −10.3 cm | −9.5 | −8.2 | −6.9 | −5.7 | −4.5 | −1.1 | 0 | +2.0 |

So the visible ballistic effect on this range is sight-height offset up close (like a real AR), not drop. All numbers live in `data/tuning.json` → `ballistics`.

## Controls

Default Xbox bindings (every one except Menu can be remapped in the in-game menu: press **Menu**, **Esc**, **H** or the touch **☰ MENU** button, pick a row with A / tap, then press the new button; conflicts swap, ✕ / X clears, Menu button cancels). The browser saves these settings, and "Reset to defaults" restores all of them:

- bindings
- **Hold vs Toggle** per action
- the **context button**
- look sensitivity X / Y and the ADS multiplier
- invert-Y, vibration and *Un-aiming cancels lean*
- the attachment switches
- gestures, the hold threshold, volumes and time of day (web-2.5)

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
| Use door / Reload (context) | **X tap**: open/close the door you face, else reload | tap (< 260 ms) | F = use, R = reload | RELOAD (shows OPEN/CLOSE at a door) |
| Reload (always) | **X hold** (≥ 260 ms) | hold | R | |
| Use door (only) | unbound (optional) | | F | |
| 3rd-person inspect | View | tap | V | 3RD |
| Menu (fixed) | Menu | | H / Esc | ☰ MENU |
| Clear paper holes | Y | press | K | menu row |
| (free) | A, RB, D-pad | | | |

**Gestures (web-2.5):** each binding is a button plus a gesture: PRESS (instant), TAP (released before the hold threshold) or HOLD (held past it). One button can carry a TAP action and a HOLD action (default: X). Continuous actions (fire, aim, sprint, crouch, lean) use PRESS; their Hold/Toggle mode is separate. In the menu: **Y** on a row (or tap the gesture chip) cycles the gesture; the threshold slider is at the top of the Controls tab. Menu tabs: **LB / RB**.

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

## Stability notes (web-2.1, kept through web-2.5)

- web-2.5: still 11 shader programs at load, flat during play. Breaking lights sets intensity 0 (the light count never changes, so no recompiles) and rewrites a few glow vertex colors. The door is one extra mesh whose 4 collision/bullet boxes are updated in place; volume sliders only set GainNode values; the time-of-day slider only sets uniforms. The house is 8 draw calls.

- web-2.4: 10 shader programs at load, flat during play (new: instanced walls/glass/debris, unlit glow, hole decals). Prewarm also renders one frame with frustum culling off, so all geometry and textures are uploaded before you start. The house is 7 draw calls (~12.6k triangles), each paper target 3, ~75 draw calls total at spawn. Breaking panels only writes instance matrices; debris is a pooled 192-instance mesh; holes are a 200-instance ring buffer per target. The 2 point lights exist from load and are on both render layers, so the viewmodel pass uses the same programs.

- All shader programs (including muzzle flash, tracers, ground marks, third-person body, scope, suppressor) are built at load (`renderer.compile`), so the first shot does not stall.
- Projectile segments are tested with a broad-phase sphere test plus an analytic ground hit; projectiles (64), ground marks, flash and sounds come from fixed-size pools; the Texas star's plates are the same meshes re-parented, never recreated; no geometry, material or texture is created while playing.
- Shots use pre-rendered audio buffers with a voice cap; no sound is scheduled while the AudioContext is suspended.
- Drawing buffer capped at ~3 MP (a 13" iPad Pro at 2x would be ~5.7 MP) and stepped down automatically if frames stay slow.
- The frame loop and the hit path are guarded; WebGL context loss shows a message and recovers (or offers a reload).
- web-2.2 models are merged per node with per-vertex colors, which cuts the scene from about 174 to about 66 draw calls even with about 4.5x more voxels. Model geometry is built once at load and shared; no geometry is created while playing.
- Vibration is off by default and rate-limited. All script/style URLs carry `?v=<VERSION>` (import map) so Safari never serves stale modules; `tools/deploy_web.sh` refuses to deploy if they disagree with `js/version.js`.

## Files

```
index.html  style.css  manifest.webmanifest  icon-*.png
vendor/three.module.min.js   three.js r170 (MIT, vendored - no CDN needed)
data/specs.json              copy of docs/models/specs.json (v3.1) - do not edit here
data/tuning.json             movement / weapon / camera / ballistics / Texas star / paper target numbers
data/maps/range_house.json   range house map (siege-map v0.2, profile voxel-3d; see maps/schema/SCHEMA-v0.2-voxel3d.md in the private repo)
data/props/props.json        reusable voxel prop specs for maps (bed, couch, fan, lamp, frames, ...)
js/main.js     boot, scene, loop
js/models.js   voxel models from JSON: merged per node (one draw call each), hidden faces culled, sockets, attach
js/input.js    gamepad (standard mapping) + keyboard/mouse merge
js/touch.js    touch stick, look drag, buttons
js/player.js   movement, crouch, lean, look, recoil, 3rd-person camera, house collision / step-up
js/weapon.js   viewmodel, firing (spawns projectiles), sight zero, mag/reload, spread, flash, attachments
js/ballistics.js  projectile pool, integrator, swept hit tests, tracers, zero solver
js/targets.js  plates, dummies, crates, Texas star physics, paper targets + hole decals, distance markers
js/house.js    map loader: breakable wall panels, props, lights, fan, breakable fixtures, doors, collision, bullet raycast, debris
js/bindings.js  actions, default bindings (button + gesture), saved settings + migration
js/menu.js      tabbed menu: remap + gestures, hold/toggle, attachments, sliders, world, audio, help; controller navigation
js/report.js    rate-limited error reporting
js/effects.js   pooled ground marks
js/version.js   build id (shown on the start screen and in the menu)
js/hud.js      HUD
js/audio.js    WebAudio-synthesized sounds (no audio files); gun / world / UI buses into a master gain
```

## Run locally / redeploy

- Local: `cd web-prototype && python3 -m http.server 8000`, open http://localhost:8000.
- Regenerate and validate the house map and props: `python3 tools/gen_range_house.py` (private repo; checks area, openings, props vs walls, the door walk path, the light budget and the overlap / coplanar rules). Check any map + props pair alone: `python3 tools/verify_props.py [map.json]` (also run by `deploy_web.sh`).
- Redeploy the public copy: `tools/deploy_web.sh` (syncs `docs/models/specs.json`, pushes this folder to the public `tactical-game-web` repo on `main` + `gh-pages`; Pages serves `gh-pages`). This private repo stays the source of truth; never edit the public repo directly.
