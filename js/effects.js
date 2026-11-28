// Pooled visual effects: ground dust marks. (Tracers are drawn by the projectiles themselves: js/ballistics.js.)
import * as THREE from 'three';
import { CUBE } from './models.js';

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
