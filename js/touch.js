// Touch fallback for iPad landscape: left-side floating stick (move), right-side drag (look), big buttons.
// Hidden automatically while a controller or keyboard is the active input.

const BUTTONS = [
  // id, label, action ('hold:fire' | 'toggle:<state>' latched on-screen toggle | one-shot action)
  ['fire', 'FIRE', 'hold:fire'],
  ['aim', 'AIM', 'toggle:aim'],
  ['reload', 'RELOAD', 'reload'],
  ['crouch', 'CROUCH', 'toggle:crouch'],
  ['leanL', 'LEAN L', 'toggle:leanL'],
  ['leanR', 'LEAN R', 'toggle:leanR'],
  ['sprint', 'SPRINT', 'toggle:sprint'],
  ['view', '3RD', 'view'],
  ['weapon', 'PISTOL', 'switchWeapon'], // web-2.6: label shows the gun you switch TO
  ['menu', '☰ MENU', 'menu'],
];

export function setupTouch(input, root) {
  const t = input.touch;
  const layer = document.createElement('div');
  layer.id = 'touch';
  layer.className = 'hidden';
  layer.innerHTML = `
    <div id="stickZone"></div>
    <div id="lookZone"></div>
    <div id="stickBase"><div id="stickKnob"></div></div>
    <div id="touchButtons">${BUTTONS.map(([id, label]) => `<button class="tbtn" data-id="${id}" id="tb-${id}">${label}</button>`).join('')}</div>`;
  root.insertBefore(layer, root.querySelector('.overlay')); // under start/help overlays
  const base = layer.querySelector('#stickBase');
  const knob = layer.querySelector('#stickKnob');
  const R = 70; // stick radius in CSS px

  let stickId = null, sx = 0, sy = 0;
  const stickZone = layer.querySelector('#stickZone');
  stickZone.addEventListener('touchstart', e => {
    e.preventDefault();
    input.setSource('touch');
    const tc = e.changedTouches[0];
    if (stickId !== null) return;
    stickId = tc.identifier; sx = tc.clientX; sy = tc.clientY;
    base.style.left = `${sx}px`; base.style.top = `${sy}px`;
    base.classList.add('on');
  }, { passive: false });

  const lookTouches = new Map();
  const lookZone = layer.querySelector('#lookZone');
  lookZone.addEventListener('touchstart', e => {
    e.preventDefault();
    input.setSource('touch');
    for (const tc of e.changedTouches) lookTouches.set(tc.identifier, [tc.clientX, tc.clientY]);
  }, { passive: false });

  const onMove = e => {
    for (const tc of e.changedTouches) {
      if (tc.identifier === stickId) {
        let dx = tc.clientX - sx, dy = tc.clientY - sy;
        const m = Math.hypot(dx, dy);
        if (m > R) { dx *= R / m; dy *= R / m; }
        knob.style.transform = `translate(${dx}px, ${dy}px)`;
        const n = Math.hypot(dx, dy) / R;
        const dz = 0.12;
        const k = n < dz ? 0 : (n - dz) / (1 - dz) / (n || 1);
        t.moveX = (dx / R) * k; t.moveY = (-dy / R) * k;
      } else if (lookTouches.has(tc.identifier)) {
        const [px, py] = lookTouches.get(tc.identifier);
        t.dx += tc.clientX - px; t.dy += tc.clientY - py;
        lookTouches.set(tc.identifier, [tc.clientX, tc.clientY]);
      }
    }
  };
  const onEnd = e => {
    for (const tc of e.changedTouches) {
      if (tc.identifier === stickId) {
        stickId = null; t.moveX = t.moveY = 0;
        knob.style.transform = ''; base.classList.remove('on');
      }
      lookTouches.delete(tc.identifier);
    }
  };
  addEventListener('touchmove', onMove, { passive: true });
  addEventListener('touchend', onEnd);
  addEventListener('touchcancel', onEnd);

  // Buttons. The fire button also steers the view while held (thumb drag), like most mobile shooters.
  for (const [id, , action] of BUTTONS) {
    const el = layer.querySelector(`#tb-${id}`);
    el.addEventListener('touchstart', e => {
      e.preventDefault(); e.stopPropagation();
      input.setSource('touch');
      el.classList.add('down');
      if (action === 'hold:fire') {
        t.fire = true; input.queuedFire = true;
        for (const tc of e.changedTouches) lookTouches.set(tc.identifier, [tc.clientX, tc.clientY]);
      } else if (action.startsWith('toggle:')) {
        const k = action.slice(7);
        t[k] = !t[k]; el.classList.toggle('active', t[k]);
        const other = k === 'leanL' ? 'leanR' : k === 'leanR' ? 'leanL' : null; // leaning one way replaces the other
        if (other && t[k]) { t[other] = false; layer.querySelector(`#tb-${other}`)?.classList.remove('active'); }
      } else input.queued.add(action);
    }, { passive: false });
    const up = e => {
      e.preventDefault();
      el.classList.remove('down');
      if (action === 'hold:fire') t.fire = false;
    };
    el.addEventListener('touchend', up, { passive: false });
    el.addEventListener('touchcancel', up, { passive: false });
  }
  return {
    show(on) { layer.classList.toggle('hidden', !on); if (!on) { t.fire = false; t.moveX = t.moveY = 0; } },
    setLabel(id, text) { const el = layer.querySelector(`#tb-${id}`); if (el && el.textContent !== text) el.textContent = text; },
    setActive(id, on) { layer.querySelector(`#tb-${id}`)?.classList.toggle('active', !!on); },
    sync() { for (const k of ['aim', 'sprint', 'crouch', 'leanL', 'leanR']) layer.querySelector(`#tb-${k}`)?.classList.toggle('active', !!t[k]); },
    clearAim() { for (const k of ['aim', 'sprint']) { t[k] = false; layer.querySelector(`#tb-${k}`)?.classList.remove('active'); } },
  };
}
