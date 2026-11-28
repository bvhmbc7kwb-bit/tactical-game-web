# Web test build (throwaway sandbox)

A super simple HTML / Three.js first-person test for checking **movement and gunplay feel** on the iPad (Safari, landscape, Xbox controller) before the Swift Playgrounds build exists. Approved by the developer as a one-off build; it is **not** the game and its code does not carry to Swift. What carries over is the data: models load at runtime from `data/specs.json` (a copy of `docs/models/specs.json`, v3.4) and feel numbers from `data/tuning.json`.

**Play:** https://bvhmbc7kwb-bit.github.io/tactical-game-web/ (public static copy of this folder; tip: Share → Add to Home Screen for full screen).

## What's in it

**New in web-3.0 — Scavenging** ([3.0]; the 2.9 sandbox is still there with `?scavenging=0` in the URL)
- **Pistol-only start.** You start with the pistol (17 loaded + 17 × 9mm), the knife and an empty second slot. Every other gun and attachment has to be found.
- **Loot.** Containers are furniture in all 7 buildings (desks, counters, shelves, cabinets, workbenches, racks, crates, barrels), plus the street crates. Contents come from loot tiers by building type (`data/loot/loot_tables.json`, points in `data/maps/loot_points.json`) and are rolled once per run. X tap / F opens the container in the shared menu.
- **Backpack** (D-pad → / I): 8 slots, ammo stacks per type, attachments one per slot. G drops; a full pack offers Swap / Drop. Found attachments are equipped from the pack onto any gun they fit (Menu > Attachments, A equip / unequip).
- **Limited ammo per type** (9mm, 5.56, .308, 12ga). Reloads take rounds from the backpack. Magazine sizes are the 2.9 numbers in `data/weapons.json` (`ammo.mag`), the one source.
- **Stamina** bar: sprinting and jumping drain it; it regenerates after a short delay. At 0, sprint and jump lock until it recovers.
- **Jump** (A / Space): 0.6 m, clears ledges, counters and low fences.
- **Melee:** knife to start, crowbar found. RS click at the hip / Z; backstabs; quiet. Breaking glass is loud (10 m).
- **Minimap + coordinates** (top-right). Menu > Look & camera turns it off or shows coordinates only.
- **Furnished interiors** in every building; the validator keeps door, stair and loot routes clear.
- **Controls v2:** View = flashlight on foot and headlights in the truck; D-pad ↑ = change POV on foot and truck camera. Older saves are migrated, and an untouched 2.9 "headlights on D-pad ↑" moves to View.
- **Rumble module** (data table); a no-op in iPad Safari (WebKit bug 263022).
- **Noise:** 2.9's radii are unchanged (shots 50 / 70 / 95 / 75 m, footsteps 9 / 18 / 3 m). 3.0 adds glass break 10 m and jump landing 13 m (`data/noise.json` `events`).

**New in web-2.9**
- **Truck redesign + cab.** Shorter nose, crew cab moved forward, more exterior detail (`tools/truck29.py` → `data/specs.json`). Press **Camera** in the truck for the first-person cab: dash, steering wheel (turns with the wheels), speedometer + rev gauges with live needles, and pillars and mirrors you can see out past. The prompt shows the speed in **mph** (m/s × 2.237).
- **Driving camera invert** (Menu > Look & camera > "Driving camera: invert up / down"). **Default: OFF** (stick up = look up). 2.8 behaved as if it were ON.
- **Settings page regrouped** into six tabs: **Controls · Look & camera · Loadout · World · Audio · Advanced**.
  - Controller: LB / RB switch tabs, D-pad / left stick moves, ◀ ▶ adjust, A select, B back.
  - Keyboard: arrows / W S, Enter, Backspace, Esc.
  - Touch: tap a tab, a row or a chip.
  - Nothing was removed: every 2.8 setting is on a tab (ui29 checks this). Old saves keep their values (the 2.8 "time of day" slider migrates to a locked hour).
- **Health.** A heart in the bottom-left drains from the top as you lose health and pulses when low.
  - `health.damage(source, amount)` is the one hook.
  - **Fall damage** starts above 9 m/s landing speed (about a 4 m drop).
  - Advanced > **Take 10 damage** is a debug button.
  - At 0 HP you restart at the spawn point after 1.5 s with full health. Zombies still never attack.
- **Noise and zombie hearing** (`data/noise.json`, `js/noise.js`). Shots (rifle 70 m, pistol 50, sniper 95, shotgun 75; suppressed 16–30 m), sprinting, walking, the engine and the horn make noise. Zombies inside the radius walk to the source, look around, then wander again. Advanced > "Show noise rings" draws the radii.
- **22 zombies.** Beyond 25 m they share one InstancedMesh (one draw call). They respawn at least 60 m away and out of view.
- **Day / night.** Menu > World has a **0–24 h time slider** and a **cycle on / off** toggle. A full day takes 24 minutes; the menu pauses the clock; new games start at 17:30.
  - At night, building interiors show their baked ceiling lights (no real lights are added).
  - The truck headlights use the **shared flashlight spot**, so the shader programs stay the same. Taillights glow and get brighter when you brake; reverse lights come on when reversing.
- **Flashlight** beam starts at the lens of the fitted light. It no longer lights the gun itself, so the viewmodel doesn't wash out.
- **No crosshair in ADS** on any gun; the sights are the aim point.
- **Smooth stairs.** The eye follows step-ups and step-downs on a damped spring (no snapping).
- **Doorways never stop rounds.** Every building's open single or double doorway (barn, warehouse roll-up, Quick Stop, office…) lets shots through. Closed doors still block. This is fixed in the shared building code, and `tools/verify_props.py` checks it in the data.
- **Quick Stop OPEN signs** face the street: the window sign plus a new double-sided blade sign over the door.
- **Realistic ammo** (`data/weapons.json` → `ammo` per gun):

  | Gun | Caliber | Mag | Reserve | Effective range | Zero |
  |---|---|---|---|---|---|
  | AR rifle | 5.56 | 30 (drum 50) | 90 | ~300 m | 10 yd |
  | Pistol | 9mm | 17 (drum 33) | 51 | ~50 m | 10 yd |
  | Bolt-action | .308 | 5 | 25 | ~800 m | 25 yd (gun + its scope) |
  | Pump shotgun | 12ga | 6 | 24 | ~35 m | 10 yd |

  - The crate picker reads e.g. **"Mag 30 · Reserve 90 · 5.56 · Effective range ~300 m"**.
  - The HUD shows `30 / 30 +90 5.56`.
  - Reloads come out of the reserve, and crates refill it.
  - Damage is full out to the effective range, then falls off linearly to a floor at the end range.
- **Zeroing.** Every gun and optic is zeroed at **10 yd (9.144 m)**; the bolt-action and its scope at **25 yd (22.86 m)**. It's data (`zero_m` per gun's ammo and per optic in `data/attachments.json`). The sight line and the trajectory cross at that distance; beyond it, rounds strike a little high (rifle iron sights ~+7 cm at 18 m and ~+21 cm at 37 m; with the 2× scope, which sits higher, ~+12 cm and ~+36 cm).

**New in web-2.8**
- **A city block.** Main street (z 30) and north street (z 102) run x −108…108, with three side streets (x −90, 30 and 90) joined by T junctions. Seven enterable, breakable buildings stand on the grid:
  - the range house and the gas station (kept);
  - a **cottage**, the **Quick Stop** (striped awning, voxel sign, shelves), a **barn** (open double doorway, stalls, hay);
  - a **4-storey office** with stairs, desks and window bands;
  - a **warehouse**: one roll-up door open, one shut; racks and pallets inside.

  All are plain data (`data/maps/*.json`, generated by `tools/gen_city.py`). They break through the one shared destruction system. You spawn on the main street's south sidewalk facing the city; the range is kept behind you as the "range park" (paper targets included). The truck drives the whole grid and still fits through the canopy.
- **Four guns, all data** (`data/weapons.json`): AR rifle, pistol, **bolt-action sniper** (own 4× scope, 5 rounds, 120 damage, bolt cycle) and **pump shotgun** (8 pellets from the shared projectile pool, 6 shells, reloads shell by shell; firing interrupts the reload). Each gun has its own viewmodel, sound, sights and reload. **Two weapon slots:** Y / wheel switches, keys 1 / 2 pick a slot.
- **Attachments, filtered by the gun in your hands** (Menu > Attachments, `data/attachments.json`; each attachment lists the guns it fits):

  | Attachment | Fits | Effect |
  |---|---|---|
  | 2× scope | rifle | 2× zoom |
  | red dot | rifle, shotgun | its own sight picture, 1.35× |
  | suppressor | rifle, pistol, sniper | quieter shot |
  | compensator | rifle, pistol, sniper | recoil and spread ×0.6, smaller flash |
  | drum mag | rifle, pistol | 50 / 33 rounds, slower reload |
  | flashlight | rifle, sniper, shotgun | spotlight; View (3.0; 2.8: D-pad ↑) / L or the menu toggles it |
- **Ammo crates** (10 around the city). Walk up to one: "X Open ammo crate" (F on keyboard, CRATE on touch). The lid swings open and a picker lists rifle / pistol / sniper / shotgun. Choose with the D-pad + A, arrows / W S + Enter, number keys 1–4, or a tap; B / Esc cancels.
  - Slot rule: the picked gun goes into your hands with a full magazine and replaces the gun you were holding.
  - Picking the gun in your other slot switches to it, refilled.
  - Picking the gun you're holding refills it.
- **Zombies** (10, `data/zombies.json`). They wander roads, sidewalks and open ground, never chase or attack, and shamble (legs swing).
  - Shoot them: head shots do ×3 and give a head + kill marker.
  - They fall away from the shot, lie for a few seconds and sink.
  - They respawn after 6–12 s at least 35 m away and out of view (both in data).
  - The truck knocks them over.
- **Performance work for the bigger world:**
  - buildings far away draw their walls as merged shells, and interiors (furniture, stairs) are hidden beyond 40–50 m;
  - far crates and zombies use low-detail models;
  - one road mesh per street piece;
  - the store's ceiling light is baked into vertex colours, so the flashlight's spotlight keeps the light count at 4;
  - every LOD variant is prewarmed, so 11 shader programs throughout.

**New in web-2.7**
- **Drivable pickup.** Walk up to the black pickup under the canopy; the prompt says **"X Enter truck"** (F on keyboard, ENTER on touch). It is the same context button as doors.
  - Driving is arcade: **RT** gas (analog), **LT** brake then reverse, **left stick** steer (the lock shrinks with speed), **A** handbrake (slides the rear at speed), **B** horn.
  - **View** switches between the chase camera (the right stick looks around, then it swings back) and first person from the driver's seat.
  - **X tap** gets out on a free spot by the driver door (or the other side, or the back). **X hold** resets a flipped or stuck truck to its parking spot; so does Menu > World > *Reset truck*.
  - Keyboard: W/S or arrows, A/D steer, Space handbrake, G horn, V camera, **F tap** exit, **F hold** reset. Touch: the move stick drives, EXIT gets out.
  - **Weapons are put away while driving.** RT never fires; you get your gun back when you step out.
  - The truck collides with everything solid: the store, pillars, pumps, pump islands (0.2 m), bollards, cans, the zombie and building walls. It bounces off with a thud. It drives over curbs (0.16 m) and up the lot and store floor. All three canopy lanes (3.38 / 3.76 / 3.38 m vs the 2.28 m truck with mirrors) are clear end to end. Rounds hit it (metal chips) and on foot you collide with it.
- **Enterable gas station.** The store is now a real voxel building (10 × 8 m, painted block walls, red fascia band, tiled floor):
  - a working door (same door system as the house: X tap to open / close, it blocks rounds);
  - two big shop windows and two side windows (glass breaks with one round);
  - a counter with a register, two shelf aisles, a 3-door drinks cooler, and a ceiling light (one point light created at load; shooting the fixture turns it off).
  - Every wall panel breaks. **Blow a hole the width of the truck (≥ 2.3 m, up to 2 m high) and you can drive into the store.** Frames, door posts and the furniture still block. The truck itself does not break walls.
- **One shared destruction system** (`js/destruction.js`) for every building. The house and the store are both plain data (`data/maps/buildings.json`) loaded by one generic `js/building.js`. *Reset building damage* resets every building: walls, glass, lights and doors.
  - A deploy check fails on building-specific destruction code (`tools/tests/check_shared_destruction.py`).
  - How to add a building: `docs/TECH_NOTES.md` in the private repo.
- **Scope / weapon z-fighting fixed** (specs v3.3). The scope eyepiece and ocular lens, the suppressor end cap and index mark, and several rifle parts no longer share faces. The viewmodel near plane is 4.5 cm at the hip with a 2.5 m far plane, so the depth buffer has precision to spare. `tools/verify_models.py` now fails on coplanar faces in any weapon model or mounted kit.
- **Controls: new Vehicle section** in Menu > Controls (remap, press / tap / hold, same as on foot). Vehicle buttons are only live while driving, so they can reuse on-foot buttons without a clash. Saves migrate to input version 5: your on-foot bindings are kept and the vehicle defaults are added.

**New in web-2.6**
- **Roadside area** behind the firing line (turn around from the spawn), built from the reference images. Every item is a data-driven voxel prop in `data/props/world_props.json`, placed by `data/maps/roadside.json`, generated and validated by `tools/gen_world_props.py`:
  - **Road**: 10 tileable 12 m segments (120 m, x −60…60 at z 30). Each has asphalt, a yellow dashed center line (3 m dash per 12 m tile, so the pattern continues across tiles), white edge lines, curbs and a sidewalk. One tile has a curb cut + apron into the gas station.
  - **Gas station**: store (10 × 8 m, awning, sign, door, window, vending machine, AC unit); a 13 × 12 m canopy on 4 pillars with 9 glowing downlights and a "GAS" sign; 2 pump islands with 2 double-sided pumps each (screens, glowing digits, nozzles, hoses); bollards, trash cans; a 28 × 20 m tiled lot.
  - **Black pickup**: 5.84 m long, 2.00 m body (2.28 m with mirrors), 1.95 m high, parked under the canopy in the middle lane. Glowing head and tail lights.
  - **Zombie**: 1.80 m, 7.5 cm voxels, mid-stride, with the reference's colours (green skin, torn grey-brown tee, dark jeans, brown boots, one pale eye, teeth).
  - **Static and solid.** You collide with the store, pillars, pumps, bollards, trash cans, truck and zombie. You step up onto curbs, the lot and the pump islands. Rounds stop on all of them, with chips and a sound by material: concrete / asphalt "tick", metal "ping", zombie flesh with a hit marker (head shots show the head marker).
  - **Cost.** 5 merged meshes (road, station, truck, zombie + one unlit mesh for every glowing part) and no new lights or shader programs (still 11).
- **Clearance + overlap checks that block the deploy.** `tools/world_check.py` (run by the generator and by `tools/verify_props.py`, which `deploy_web.sh` runs) rejects:
  - coplanar faces in any new prop, or between placed props;
  - props intersecting each other, the house (+2 m) or the range (all targets + 3 m);
  - a broken road run;
  - canopy failures: underside clearance under truck height + 0.3 m, any drive lane narrower than truck width (incl. mirrors) + 0.5 m, or the parked truck not inside a lane.

  Current numbers: **underside 4.60 m over the 0.05 m lot = 4.55 m clearance (needs ≥ 2.25 m)**; **lanes 3.38 / 3.76 / 3.38 m (need ≥ 2.78 m)**. The parked truck has 0.74 m to each island and 2.6 m of headroom.
- **Pistol + weapon switching.**
  - **Y** (controller), **1 / 2** (keyboard: rifle / pistol), the **mouse wheel**, or the touch **PISTOL / RIFLE** button switches between the rifle and a Glock-style pistol (`Voxel_Pistol`, 186.6 mm long, 142.5 mm tall, specs v3.2).
  - The switch takes 0.45 s: lower, swap, raise. No firing or aiming during the switch; switching cancels a reload, and each gun keeps its own magazine.
  - "Switch weapon" is a normal remappable action (Menu > Controls) with press / tap / hold gestures.
  - **Clear paper holes moved from Y to D-pad ↓** (still remappable; K unchanged).
  - Older saves migrate once with a toast. Clear holes leaves Y for D-pad ↓ if that is free. Switch weapon takes Y if nothing of yours is on it, else the first free of RB / D-pad ← / D-pad → / D-pad ↑ / A.
  - **Pistol**: semi-auto (one round per trigger press, at most every 0.13 s; a press slightly early is buffered), 17-round magazine. Reload is 1.6 s, or 2.0 s from empty; the slide locks back on the last round and is released by the reload.
  - **Pistol ballistics**: 375 m/s, 8 g, 25 damage, from the same projectile pool as the rifle (each round carries its own velocity, drag and damage). Irons are zeroed at **25 m** from 22.5 mm below the sight line: −1.2 cm at 7 m, 0 at 25 m, −2.4 cm at 50 m.
  - **Viewmodel**: its own model in the viewmodel pass, with the slide cycling on each shot. In ADS the rear and front sight tops sit exactly on the screen center (checked automatically to < 3 px), with the eye 0.40 m behind the rear sight. It has its own lighter, sharper shot sound and a smaller flash.
  - **Attachments**: the scope and suppressor are rifle-only. They keep their menu setting but do nothing while the pistol is out; their HUD chips hide and the Attachments tab says so. The scope overlay never shows with the pistol, which uses the 1.25x iron zoom.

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
  - Targets stay readable at 50 m, the far end of the [3.1] indoor hall (sun on their faces).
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
- **Paper grid targets:** three paper sheets (60 × 80 cm, 2.5 cm grid, scoring rings every 2.5 cm) on stands in lanes right of the steel. Every round leaves a hole at the exact hit point (instanced decals, 200 per target, the oldest is recycled). Each target's distance is a menu slider (Paper targets section, 5–50 m from `tuning.json` `targets.paper.max_m`, default 10 / 25 / 50 m, saved, with *Reset paper distances*). Moving a target moves its stand and **keeps its holes**. Clear holes with **Y** (controller), **K** (keyboard) or *Clear paper holes* in the menu. Targets turn to face the firing line. The ground, lane lines and distance signs (5 and 50 m extra markers) reach 50 m, the far end of the [3.1] indoor hall, and the same ballistics and zero apply.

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
| Fire (rifle full auto ~800 rpm; pistol semi-auto) | RT (light pull > 15%) | hold (fixed) | LMB | FIRE (hold) |
| **Switch weapon** (rifle ↔ pistol, web-2.6) | **Y** | press | **1** rifle · **2** pistol · mouse wheel | PISTOL / RIFLE |
| Aim (ADS) | LT | **hold** | RMB | AIM (on-screen toggle) |
| Sprint (forward) | LB, **and LS click when not aiming** (context) | **hold** | Shift | SPRINT (on-screen toggle) |
| Crouch | B | **toggle** | C | CROUCH (on-screen toggle) |
| Lean left | **LS click while aiming** (context); no direct binding by default | **toggle** | Q | LEAN L (on-screen toggle) |
| Lean right | **RS click while aiming** ([3.0]; at the hip RS click = melee) | **toggle** | E | LEAN R (on-screen toggle) |
| Use door / Reload (context) | **X tap**: open/close the door you face, else reload | tap (< 260 ms) | F = use, R = reload | RELOAD (shows OPEN/CLOSE at a door) |
| Reload (always) | **X hold** (≥ 260 ms) | hold | R | |
| Use door (only) | unbound (optional) | | F | |
| Change POV (1st / 3rd person, playable) [3.0] | **D-pad ↑** (2.8: View) | press | V | 3RD |
| Flashlight [3.0 layout] | **View** (2.8: D-pad ↑) | press | L | |
| Menu (fixed) | Menu | | H / Esc | ☰ MENU |
| Clear paper holes | **D-pad ↓** (was Y before web-2.6) | press | K | menu row |
| Jump [3.0, scavenging flag] | **A** | press | Space | |
| Melee [3.0, scavenging flag] | **RS click when not aiming** | press | Z | |
| Pick up [3.0] | **X tap** (same as use; X hold = reload) | tap | F | |
| Backpack [3.0, scavenging flag] | **D-pad →** (Y / G drops inside it) | press | I | |
| Crafting [3.0 stub: "coming in 3.3"] | **D-pad ←** | press | J | |
| (free) | RB | | | |

Every menu (settings, crate picker, backpack, loot container, crafting) uses one shared nav: D-pad moves (↑ ↓ rows, ← → columns / tabs), A selects / takes, B backs out one level. Old saves (inputVersion 5) migrate once: only untouched defaults move (POV / flashlight swap, vehicle camera / headlights), new actions fill free buttons only.

**Vehicle (only while driving; Menu > Controls > Vehicle, web-2.7):**

| Action | Xbox controller (default) | Gesture | Keyboard | Touch |
|---|---|---|---|---|
| Enter truck (on foot, at the driver door) | **X tap** (context / use) | tap | F | ENTER |
| Gas (analog) | **RT** | press (fixed) | W / ↑ | stick up |
| Brake / reverse (analog) | **LT** | press | S / ↓ | stick down |
| Steer | Left stick (fixed) | | A / D, ← → | stick left / right |
| Handbrake | **A** | press | Space | |
| Exit truck | **X tap** | tap | F tap | EXIT |
| Reset truck (flipped / stuck) | **X hold** | hold | F hold | Menu > World |
| Camera: chase ↔ first person | **D-pad ↑** ([3.0], mirrors on-foot POV; 2.8: View) | press | V | 3RD |
| Headlights [3.0] | **View** (mirrors the flashlight; the truck has no lamps yet: toast) | press | L | |
| Look around (chase camera) | Right stick (fixed) | | mouse | right side drag |
| Horn | **B** | press | G | |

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

## Stability notes (web-2.1, kept through web-2.7)

- web-2.7: still **11 shader programs** at load and flat during play, including driving, both cameras and breaking the store. The store, truck and interior reuse the shared voxel / glow / glass materials, and the store light exists from load (4 point lights total). Store panels are instanced like the house (one InstancedMesh per render class per building, one shared 256-piece debris pool). Geometries are 41 at load and flat during play.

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
data/specs.json              copy of docs/models/specs.json (v3.2, adds Voxel_Pistol) - do not edit here
data/tuning.json             movement / weapon / pistol / weapon_switch / camera / ballistics / Texas star / paper target numbers
data/maps/buildings.json     every enterable / breakable building (web-2.7): one generic loader, one shared destruction system
data/maps/range_house.json   range house map (siege-map v0.2, profile voxel-3d; see maps/schema/SCHEMA-v0.2-voxel3d.md in the private repo)
data/maps/gas_store.json     gas station store (voxel-3d building, web-2.7) + data/props/store_props.json (counter, shelves, cooler, light)
data/props/props.json        reusable voxel prop specs for maps (bed, couch, fan, lamp, frames, ...)
data/maps/roadside.json      roadside layout (profile props-layout): road tiles, gas station, pickup, zombie (web-2.6)
data/props/world_props.json  roadside voxel props + their collide / walk / bullet boxes and the canopy clearance block (web-2.6)
js/main.js     boot, scene, loop
js/models.js   voxel models from JSON: merged per node (one draw call each), hidden faces culled, sockets, attach
js/input.js    gamepad (standard mapping) + keyboard/mouse merge
js/touch.js    touch stick, look drag, buttons
js/player.js   movement, crouch, lean, look, recoil, 3rd-person camera, house collision / step-up
js/weapon.js   rifle + pistol viewmodels, weapon switch, firing (spawns projectiles), sight zeros, mag/reload, spread, flash, attachments
js/roadside.js roadside props: merged meshes, collision / step-up, bullet raycast, impacts; WorldSet = buildings + roadside + vehicles
js/ballistics.js  projectile pool, integrator, swept hit tests, tracers, zero solver
js/targets.js  plates, dummies, crates, Texas star physics, paper targets + hole decals, distance markers
js/building.js generic building from a voxel-3d map: props, lights, fan, fixtures (render side), doors, floors, collision, bullet raycast (web-2.7; was house.js)
js/destruction.js  SHARED destruction for every building: wall panel cut, hp, breaking, glass, fixtures, debris pool, reset-all (web-2.7)
js/vehicle.js  drivable pickup: arcade driving, oriented-box collision, ground contacts, chase / cockpit camera (web-2.7)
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
- Regenerate and validate the roadside props + layout: `python3 tools/gen_world_props.py` (private repo; prints the canopy clearance numbers and exits non-zero on any overlap / coplanar / clearance failure). The pistol model: `python3 tools/gen_pistol.py` then `python3 tools/verify_models.py`.
- Regenerate and validate the house map and props: `python3 tools/gen_range_house.py` (private repo; checks area, openings, props vs walls, the door walk path, the light budget and the overlap / coplanar rules). Check any map + props pair alone: `python3 tools/verify_props.py [map.json]` (also run by `deploy_web.sh`).
- Redeploy the public copy: `tools/deploy_web.sh` (syncs `docs/models/specs.json`, pushes this folder to the public `tactical-game-web` repo on `main` + `gh-pages`; Pages serves `gh-pages`). This private repo stays the source of truth; never edit the public repo directly.
