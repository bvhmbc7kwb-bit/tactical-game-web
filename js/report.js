// Central, rate-limited error reporting so one exception can't kill the loop or flood the console.
const seen = new Map();
export let errorCount = 0;
let sink = null;
export function onError(f) { sink = f; }
export function reportError(where, e) {
  errorCount++;
  const key = where + ':' + (e && e.message);
  const n = (seen.get(key) || 0) + 1; seen.set(key, n);
  if (n <= 3) console.error(`[${where}]`, e);   // first few only
  sink?.(where, e, n);
}
