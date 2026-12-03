// 把模拟里的单元画出来：每个单元一个网格，每帧同步世界变换
import * as THREE from 'three/webgpu';
import type { Sim, Unit } from '../sim/sim';
import type { Quat } from '../physics/world';
import type { Vec3 } from '../core/math';
import type { UnitMaterialKey } from './materials';

export class UnitsView {
  readonly group = new THREE.Group();
  private readonly meshes = new Map<number, THREE.Mesh>();
  private readonly p: Vec3 = [0, 0, 0];
  private readonly q: Quat = [0, 0, 0, 1];

  constructor(private readonly materials: Record<UnitMaterialKey, THREE.Material>) {
    this.group.name = 'units';
  }

  sync(sim: Sim): void {
    for (const [id, mesh] of this.meshes) {
      if (!sim.units.has(id)) {
        this.group.remove(mesh);
        mesh.geometry.dispose();
        this.meshes.delete(id);
      }
    }
    for (const u of sim.units.values()) {
      let mesh = this.meshes.get(u.id);
      if (!mesh) {
        mesh = this.makeMesh(u);
        this.meshes.set(u.id, mesh);
        this.group.add(mesh);
      }
      sim.unitTransform(u, this.p, this.q);
      mesh.position.set(this.p[0], this.p[1], this.p[2]);
      mesh.quaternion.set(this.q[0], this.q[1], this.q[2], this.q[3]);
    }
  }

  private makeMesh(u: Unit): THREE.Mesh {
    const d = u.data.mesh;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(d.positions, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(d.normals, 3));
    g.setAttribute('matPos', new THREE.BufferAttribute(d.matPos, 3));
    g.setAttribute('inner', new THREE.BufferAttribute(d.inner, 1));
    g.setIndex(new THREE.BufferAttribute(d.indices, 1));
    g.computeBoundingSphere();
    const key: UnitMaterialKey = u.data.emissive ? 'bulb' : u.data.frosted ? 'frosted' : u.data.material;
    const mesh = new THREE.Mesh(g, this.materials[key]);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
  }
}
