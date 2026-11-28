// [3.1] footstep surfaces (docs/design/3.1-addendum.md section 5.3). A walk box / floor / ground region carries a
// `surface` tag from the map (Cartographer); untagged floors are named from their material (planks -> wood, carpet,
// tile_floor -> tile, ...); everything else is `concrete` (the addendum default). noise.json surface_mult turns the tag
// into the footstep / landing noise multiplier.
export const SURFACES = ['grass', 'carpet', 'dirt', 'gravel', 'asphalt', 'concrete', 'sidewalk', 'wood', 'tile', 'metal', 'glass'];
const BY_NAME = [[/carpet|rug/, 'carpet'], [/tile/, 'tile'], [/plank|wood|deck/, 'wood'], [/metal|steel|grate|catwalk/, 'metal'],
  [/gravel/, 'gravel'], [/dirt|mud|soil/, 'dirt'], [/grass|lawn|turf/, 'grass'], [/asphalt|road/, 'asphalt'], [/sidewalk|curb|kerb/, 'sidewalk'], [/concrete|slab|stone/, 'concrete']];
/** Surface for an explicit tag, else a material / prop name, else null. */
export function surfaceFor(tag, name) {
  if (tag && SURFACES.includes(tag)) return tag;
  const n = String(name || '').toLowerCase();
  for (const [re, s] of BY_NAME) if (re.test(n)) return s;
  return null;
}
/** noise.json surface_mult for a surface (default when missing). */
export function surfaceMult(cfg, s) { const M = cfg?.surface_mult; if (!M) return 1; return M[s] ?? M.default ?? 1; }
