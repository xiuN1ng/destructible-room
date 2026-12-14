// 第一人称手持道具：程序化模型 + 挥击动作（风车式蓄力 → 砸下 → 收招）+ 走路晃动/视角惯性
import * as THREE from 'three/webgpu';
import type { SwingStyle, ToolDef, ToolId } from '../game/tools';

interface Pose { x: number; y: number; z: number; rx: number; ry: number; rz: number }
type Delta = Partial<Pose>;

/** 休息位（相机空间：x 右、y 上、z 朝观众；相机看 -Z） */
const REST: Record<ToolId, Pose> = {
  fist: { x: 0.30, y: -0.30, z: -0.40, rx: 0.14, ry: -0.26, rz: 0.06 },
  hammer: { x: 0.27, y: -0.39, z: -0.50, rx: -0.30, ry: 0.30, rz: 0.24 },
  bat: { x: 0.29, y: -0.42, z: -0.46, rx: -0.52, ry: 0.26, rz: 0.36 },
  pan: { x: 0.28, y: -0.38, z: -0.50, rx: -0.28, ry: 0.34, rz: 0.16 },
  sledge: { x: 0.30, y: -0.54, z: -0.56, rx: -0.36, ry: 0.32, rz: 0.26 },
};

interface Key { p: number; d: Delta; ease?: 'in' | 'out' | 'io' }

function swingKeys(tool: ToolDef): Key[] {
  const h = tool.hitAt;
  const a = h * 0.6;
  const f = h + (1 - h) * 0.22;
  const style: SwingStyle = tool.style;
  switch (style) {
    case 'jab':
      return [
        { p: 0, d: {} },
        { p: a, d: { z: 0.07, x: 0.04, rx: 0.1 }, ease: 'io' },
        { p: h, d: { z: -0.34, x: -0.15, y: 0.06, rx: -0.12, ry: 0.1 }, ease: 'in' },
        { p: f, d: { z: -0.36, x: -0.16, y: 0.06, rx: -0.12, ry: 0.1 }, ease: 'out' },
        { p: 1, d: {}, ease: 'io' },
      ];
    case 'vertical':
      return [
        { p: 0, d: {} },
        { p: a, d: { y: 0.13, z: 0.07, rx: 0.62, rz: -0.18 }, ease: 'io' },
        { p: h, d: { x: -0.11, y: -0.15, z: -0.24, rx: -1.35, rz: 0.22 }, ease: 'in' },
        { p: f, d: { x: -0.13, y: -0.2, z: -0.27, rx: -1.5, rz: 0.25 }, ease: 'out' },
        { p: 1, d: {}, ease: 'io' },
      ];
    case 'overhead':
      return [
        { p: 0, d: {} },
        { p: a, d: { y: 0.2, z: 0.1, rx: 0.95, rz: -0.14 }, ease: 'io' },
        { p: h, d: { x: -0.13, y: -0.32, z: -0.28, rx: -1.9, rz: 0.26 }, ease: 'in' },
        { p: f, d: { x: -0.15, y: -0.38, z: -0.3, rx: -2.05, rz: 0.3 }, ease: 'out' },
        { p: 1, d: {}, ease: 'io' },
      ];
    case 'sweep':
      return [
        { p: 0, d: {} },
        { p: a, d: { x: 0.17, z: 0.07, ry: 0.9, rz: -0.16, y: 0.03 }, ease: 'io' },
        { p: h, d: { x: -0.25, z: -0.17, ry: -1.05, rz: 0.28, y: -0.05, rx: -0.1 }, ease: 'in' },
        { p: f, d: { x: -0.31, z: -0.13, ry: -1.28, rz: 0.32, y: -0.06, rx: -0.12 }, ease: 'out' },
        { p: 1, d: {}, ease: 'io' },
      ];
  }
}

const KEYS = new Map<ToolId, Key[]>();

function ease(u: number, kind: Key['ease']): number {
  const x = Math.max(0, Math.min(1, u));
  if (kind === 'in') return x * x * x;
  if (kind === 'out') return 1 - Math.pow(1 - x, 2.2);
  return x * x * (3 - 2 * x);
}

function sample(keys: Key[], p: number): Delta {
  if (p <= 0) return {};
  if (p >= 1) return {};
  for (let i = 0; i < keys.length - 1; i++) {
    const k0 = keys[i], k1 = keys[i + 1];
    if (p > k1.p) continue;
    const u = ease((p - k0.p) / Math.max(1e-6, k1.p - k0.p), k1.ease ?? 'io');
    const out: Delta = {};
    const fields: (keyof Delta)[] = ['x', 'y', 'z', 'rx', 'ry', 'rz'];
    for (const f of fields) {
      const a = k0.d[f] ?? 0, b = k1.d[f] ?? 0;
      out[f] = a + (b - a) * u;
    }
    return out;
  }
  return {};
}

function std(color: number, roughness = 0.6, metalness = 0): THREE.MeshStandardNodeMaterial {
  const m = new THREE.MeshStandardNodeMaterial();
  m.color = new THREE.Color(color);
  m.roughness = roughness;
  m.metalness = metalness;
  return m;
}

function mkMesh(geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0): THREE.Mesh {
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(x, y, z);
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  return mesh;
}

export class ToolViewModel {
  readonly group = new THREE.Group();
  readonly materials: THREE.Material[] = [];
  private readonly models = new Map<ToolId, THREE.Group>();
  private readonly mats: Record<string, THREE.MeshStandardNodeMaterial>;
  private current: ToolId = 'hammer';
  private swing: { tool: ToolDef; t: number } | null = null;
  private swayX = 0;
  private swayY = 0;
  private bob = 0;
  private bobAmt = 0;
  private land = 0;

  constructor() {
    this.group.name = 'viewmodel';
    this.mats = {
      steel: std(0x8e959d, 0.34, 0.9),
      darkSteel: std(0x3c4045, 0.42, 0.85),
      handle: std(0xa9793f, 0.5, 0),
      grip: std(0x222428, 0.88, 0),
      skin: std(0xd9a97e, 0.62, 0),
      sleeve: std(0x3a505f, 0.9, 0),
      pan: std(0x26282b, 0.5, 0.65),
      panInner: std(0x3a3d41, 0.38, 0.75),
    };
    this.materials.push(...Object.values(this.mats));
    for (const id of ['fist', 'hammer', 'bat', 'pan', 'sledge'] as ToolId[]) {
      const g = this.build(id);
      g.visible = false;
      this.models.set(id, g);
      this.group.add(g);
    }
    this.setTool('hammer');
  }

  private build(id: ToolId): THREE.Group {
    const g = new THREE.Group();
    const M = this.mats;
    if (id === 'fist') {
      g.add(mkMesh(new THREE.BoxGeometry(0.085, 0.095, 0.3), M.sleeve, 0, 0, 0.13));
      g.add(mkMesh(new THREE.BoxGeometry(0.098, 0.108, 0.115), M.skin, 0, 0.005, -0.045));
      g.add(mkMesh(new THREE.BoxGeometry(0.04, 0.05, 0.06), M.skin, -0.055, 0.0, -0.03));
      // 指节棱
      for (let i = 0; i < 4; i++) g.add(mkMesh(new THREE.BoxGeometry(0.02, 0.03, 0.02), M.skin, -0.036 + i * 0.024, 0.055, -0.088));
    } else if (id === 'hammer') {
      g.add(mkMesh(new THREE.CylinderGeometry(0.013, 0.017, 0.36, 10), M.handle, 0, 0.13, 0));
      g.add(mkMesh(new THREE.CylinderGeometry(0.0185, 0.0185, 0.11, 10), M.grip, 0, 0.0, 0));
      g.add(mkMesh(new THREE.BoxGeometry(0.042, 0.05, 0.165), M.steel, 0, 0.315, 0));
      g.add(mkMesh(new THREE.CylinderGeometry(0.027, 0.03, 0.022, 12), M.darkSteel, 0, 0.315, -0.09).rotateX(Math.PI / 2));
      g.add(mkMesh(new THREE.BoxGeometry(0.016, 0.028, 0.07), M.darkSteel, 0, 0.3, 0.115));
    } else if (id === 'bat') {
      g.add(mkMesh(new THREE.CylinderGeometry(0.03, 0.021, 0.56, 14), M.handle, 0, 0.43, 0));
      g.add(mkMesh(new THREE.CylinderGeometry(0.021, 0.013, 0.16, 12), M.handle, 0, 0.07, 0));
      g.add(mkMesh(new THREE.CylinderGeometry(0.017, 0.017, 0.22, 12), M.grip, 0, 0.05, 0));
      g.add(mkMesh(new THREE.CylinderGeometry(0.028, 0.028, 0.018, 12), M.grip, 0, -0.045, 0));
    } else if (id === 'pan') {
      g.add(mkMesh(new THREE.CylinderGeometry(0.013, 0.017, 0.26, 10), M.grip, 0, 0.11, 0));
      g.add(mkMesh(new THREE.CylinderGeometry(0.011, 0.011, 0.03, 8), M.steel, 0, 0.245, 0));
      g.add(mkMesh(new THREE.CylinderGeometry(0.115, 0.098, 0.032, 28), M.pan, 0, 0.375, 0));
      g.add(mkMesh(new THREE.CylinderGeometry(0.098, 0.09, 0.006, 28), M.panInner, 0, 0.394, 0));
    } else {
      g.add(mkMesh(new THREE.CylinderGeometry(0.017, 0.022, 0.9, 10), M.handle, 0, 0.4, 0));
      g.add(mkMesh(new THREE.CylinderGeometry(0.021, 0.021, 0.14, 10), M.grip, 0, 0.03, 0));
      g.add(mkMesh(new THREE.BoxGeometry(0.09, 0.1, 0.25), M.darkSteel, 0, 0.83, 0));
      g.add(mkMesh(new THREE.BoxGeometry(0.098, 0.108, 0.03), M.steel, 0, 0.83, -0.12));
      g.add(mkMesh(new THREE.BoxGeometry(0.098, 0.108, 0.03), M.steel, 0, 0.83, 0.12));
    }
    return g;
  }

  setTool(id: ToolId): void {
    if (this.current === id) return;
    this.current = id;
    this.swing = null;
    for (const [k, g] of this.models) g.visible = k === id;
  }

  startSwing(tool: ToolDef): void {
    this.swing = { tool, t: 0 };
    if (!KEYS.has(tool.id)) KEYS.set(tool.id, swingKeys(tool));
  }

  /** 当前挥击进度 0..1（没在挥返回 -1） */
  get phase(): number {
    if (!this.swing) return -1;
    return Math.min(1, this.swing.t / this.swing.tool.swingTime);
  }

  update(dt: number, o: { speed: number; lookDX: number; lookDY: number; active: boolean }): void {
    const g = this.models.get(this.current)!;
    g.visible = o.active;
    if (!o.active) return;
    const rest = REST[this.current];
    const pose: Pose = { ...rest };
    if (this.swing) {
      const tool = this.swing.tool;
      this.swing.t += dt;
      if (this.swing.tool.id !== this.current) {
        this.swing = null;
      } else {
        const p = Math.min(1, this.swing.t / tool.swingTime);
        const d = sample(KEYS.get(tool.id) ?? swingKeys(tool), p);
        pose.x += d.x ?? 0; pose.y += d.y ?? 0; pose.z += d.z ?? 0;
        pose.rx += d.rx ?? 0; pose.ry += d.ry ?? 0; pose.rz += d.rz ?? 0;
        if (this.swing.t >= tool.swingTime) this.swing = null;
      }
    }
    // 走路晃动 + 甩视角时的惯性
    this.bobAmt += (Math.min(1, o.speed / 2.0) - this.bobAmt) * Math.min(1, dt * 8);
    this.bob += dt * (5 + o.speed * 2.4) * Math.max(0.15, this.bobAmt);
    const sx = Math.max(-0.055, Math.min(0.055, -o.lookDX * 0.0009));
    const sy = Math.max(-0.045, Math.min(0.045, o.lookDY * 0.0009));
    this.swayX += (sx - this.swayX) * Math.min(1, dt * 9);
    this.swayY += (sy - this.swayY) * Math.min(1, dt * 9);
    this.land = Math.max(0, this.land - dt * 5);
    pose.x += Math.cos(this.bob) * 0.008 * this.bobAmt + this.swayX;
    pose.y += Math.sin(this.bob * 2) * 0.009 * this.bobAmt + this.swayY - Math.sin(this.land * Math.PI) * 0.02;
    g.position.set(pose.x, pose.y, pose.z);
    g.rotation.set(pose.rx, pose.ry, pose.rz);
  }
}
