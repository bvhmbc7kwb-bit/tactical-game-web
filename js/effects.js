// Pooled visual effects: bullet tracers (a short bright streak that travels to the hit point) and ground dust marks.
import * as THREE from 'three';
import { CUBE } from './models.js';

const Z = new THREE.Vector3(0, 0, 1);

export class Tracers {
  constructor(scene, size = 24) {
    this.pool = [];
    this.idx = 0;
    const mat = new THREE.MeshBasicMaterial({ color: 0xffe7a0, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false });
    for (let i = 0; i < size; i++) {
      const m = new THREE.Mesh(CUBE, mat);
      m.visible = false; m.frustumCulled = false;
      scene.add(m);
      this.pool.push({ m, start: new THREE.Vector3(), dir: new THREE.Vector3(), len: 0, age: 0, live: false });
    }
  }
  setAllVisible(v) { for (const t of this.pool) { t.m.visible = v; if (v) { t.m.scale.set(0.012, 0.012, 1); t.m.position.set(0, 1, -2); } } }
  spawn(from, to) {
    const t = this.pool[this.idx++ % this.pool.length];
    t.start.copy(from); t.dir.subVectors(to, from); t.len = t.dir.length();
    if (t.len < 0.5) return;
    t.dir.divideScalar(t.len);
    t.m.quaternion.setFromUnitVectors(Z, t.dir);
    t.age = 0; t.live = true; t.m.visible = true;
  }
  update(dt) {
    const SPEED = 420, TAIL = 5, LIFE_PAD = 0.02;
    for (const t of this.pool) {
      if (!t.live) continue;
      t.age += dt;
      const head = Math.min(t.len, SPEED * t.age);
      const tail = Math.max(0, head - TAIL);
      if (tail >= t.len || t.age > t.len / SPEED + LIFE_PAD + 0.06) { t.live = false; t.m.visible = false; continue; }
      const l = Math.max(0.01, head - tail);
      t.m.scale.set(0.012, 0.012, l);
      t.m.position.copy(t.start).addScaledVector(t.dir, tail + l / 2);
    }
  }
}

export class Dust {
  constructor(scene, size = 40) {
    this.pool = [];
    this.idx = 0;
    const mat = new THREE.MeshBasicMaterial({ color: 0x1a1a1a });
    for (let i = 0; i < size; i++) { const m = new THREE.Mesh(CUBE, mat); m.scale.setScalar(0.05); m.visible = false; scene.add(m); this.pool.push(m); }
  }
  setAllVisible(v) { for (const m of this.pool) { m.visible = v; if (v) m.position.set(0, 0.05, -3); } }
  mark(point) { const m = this.pool[this.idx++ % this.pool.length]; m.position.copy(point); m.visible = true; }
}
