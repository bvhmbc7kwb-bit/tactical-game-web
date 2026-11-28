// Touch fallback for iPad landscape: left-side floating stick (move), right-side drag (look), big buttons.
// Hidden automatically while a controller or keyboard is the active input.

const BUTTONS = [
  // id, label, action ('hold:fire' | 'toggle:aim' | one-shot action), css grid area
  ['fire', 'FIRE', 'hold:fire'],
  ['aim', 'AIM', 'toggle:aim'],
  ['reload', 'RELOAD', 'reload'],
  ['crouch', 'CROUCH', 'crouch'],
  ['leanL', 'LEAN L', 'leanL'],
  ['leanR', 'LEAN R', 'leanR'],
  ['scope', 'SCOPE', 'scope'],
  ['silencer', 'SUPP', 'silencer'],
  ['view', '3RD', 'view'],
  ['sprint', 'SPRINT', 'toggle:sprint'],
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
      } else if (action === 'toggle:aim') {
        t.aim = !t.aim; el.classList.toggle('active', t.aim);
      } else if (action === 'toggle:sprint') {
        t.sprint = !t.sprint; el.classList.toggle('active', t.sprint);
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
    setActive(id, on) { layer.querySelector(`#tb-${id}`)?.classList.toggle('active', !!on); },
    clearAim() { t.aim = false; t.sprint = false; for (const id of ['aim', 'sprint']) layer.querySelector(`#tb-${id}`)?.classList.remove('active'); },
  };
}
