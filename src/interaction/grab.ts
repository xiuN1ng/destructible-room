// 抓取投掷：鼠标按住物体拖动（弹簧阻尼力），松手甩出去
import * as THREE from 'three/webgpu';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { Sim, SimBody } from '../sim/sim';
import { GRAVITY } from '../physics/world';
import { len, type Vec3 } from '../core/math';

export class Grabber {
  private body: SimBody | null = null;
  private distance = 1;
  private readonly target: Vec3 = [0, 0, 0];
  private readonly origin: Vec3 = [0, 0, 0];
  private readonly dir: Vec3 = [0, 0, -1];
  private readonly ndc = new THREE.Vector2();
  private readonly tmp = new THREE.Vector3();
  private readonly tmp2 = new THREE.Vector3();

  constructor(
    private readonly sim: Sim,
    private readonly camera: THREE.PerspectiveCamera,
    private readonly dom: HTMLElement,
    private readonly controls: OrbitControls,
  ) {
    sim.preStep.push(() => this.applyForce());
    // 捕获阶段：抓到物体就截住事件，不让轨道控制器开始旋转
    dom.addEventListener('pointerdown', this.onDown, { capture: true });
    dom.addEventListener('pointermove', this.onMove);
    dom.addEventListener('pointerup', this.onUp);
    dom.addEventListener('pointercancel', this.onUp);
  }

  get active(): boolean { return this.body !== null; }

  private updateRay(e: PointerEvent): void {
    const r = this.dom.getBoundingClientRect();
    this.ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    this.camera.updateMatrixWorld();
    const o = this.camera.getWorldPosition(this.tmp2);
    this.tmp.set(this.ndc.x, this.ndc.y, 0.5).unproject(this.camera).sub(o).normalize();
    this.origin[0] = o.x; this.origin[1] = o.y; this.origin[2] = o.z;
    this.dir[0] = this.tmp.x; this.dir[1] = this.tmp.y; this.dir[2] = this.tmp.z;
  }

  private onDown = (e: PointerEvent): void => {
    if (e.button !== 0 || this.body) return;
    this.updateRay(e);
    const hit = this.sim.pick(this.origin, this.dir, 30);
    if (!hit) return;
    e.stopImmediatePropagation();
    this.body = hit.body;
    this.body.grabbed = true;
    this.distance = Math.hypot(hit.point[0] - this.origin[0], hit.point[1] - this.origin[1], hit.point[2] - this.origin[2]);
    this.target[0] = hit.point[0]; this.target[1] = hit.point[1]; this.target[2] = hit.point[2];
    this.controls.enabled = false;
    this.dom.setPointerCapture(e.pointerId);
    this.dom.style.cursor = 'grabbing';
  };

  private onMove = (e: PointerEvent): void => {
    if (!this.body) return;
    this.updateRay(e);
    for (let i = 0; i < 3; i++) this.target[i] = this.origin[i] + this.dir[i] * this.distance;
  };

  private onUp = (e: PointerEvent): void => {
    if (!this.body) return;
    const b = this.body;
    b.grabbed = false;
    this.body = null;
    this.controls.enabled = true;
    if (this.dom.hasPointerCapture(e.pointerId)) this.dom.releasePointerCapture(e.pointerId);
    this.dom.style.cursor = '';
    // 松手：沿当前速度甩出去，略微放大并限速
    const v = b.linVel;
    const sp = len(v);
    if (sp > 0.3) {
      const k = Math.min(14, sp * 1.5) / sp;
      this.sim.world.setVelocity(b.id, [v[0] * k, v[1] * k, v[2] * k], b.angVel);
    }
  };

  /** 每个物理步：把被抓的物体拉向鼠标位置（PD 控制 + 重力补偿） */
  private applyForce(): void {
    const b = this.body;
    if (!b) return;
    if (!b.units.length) { b.grabbed = false; this.body = null; this.controls.enabled = true; return; }
    const kp = 90, kd = 16;
    const f: Vec3 = [
      b.mass * (kp * (this.target[0] - b.pos[0]) - kd * b.linVel[0]),
      b.mass * (kp * (this.target[1] - b.pos[1]) - kd * b.linVel[1] + GRAVITY),
      b.mass * (kp * (this.target[2] - b.pos[2]) - kd * b.linVel[2]),
    ];
    const a = len(f) / b.mass;
    if (a > 80) { const k = 80 / a; f[0] *= k; f[1] *= k; f[2] *= k; }
    this.sim.world.addForce(b.id, f);
    this.sim.world.dampAngular(b.id, 0.9);
  }
}
