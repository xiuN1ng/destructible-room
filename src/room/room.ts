// 房间：尺寸、壳体四边形（带光照贴图布局）、装饰构件、碰撞体、日光与天空
// 渲染、物理、Cycles 烘焙三方共用这一份定义
import { dot, type Vec3 } from '../core/math';

export const ROOM = {
  /** 室内半宽（X）、半深（Z）、净高 */
  hx: 2.1, hz: 2.5, h: 2.7, wall: 0.2,
  /** 窗洞，在 -Z 墙上 */
  window: { x0: -1.0, x1: 1.0, y0: 0.9, y1: 2.2 },
  /** 门，在 +X 墙上 */
  door: { z0: 1.05, z1: 1.95, h: 2.05 },
};

export type ShellMaterial = 'floor' | 'wall' | 'ceiling' | 'reveal';
export type TrimMaterial = 'trim' | 'door' | 'sill' | 'metal';

/** 烘焙用的平均反照率（线性 RGB） */
export const ALBEDO: Record<ShellMaterial | TrimMaterial, [number, number, number]> = {
  floor: [0.42, 0.27, 0.16],
  wall: [0.82, 0.8, 0.76],
  ceiling: [0.86, 0.85, 0.83],
  reveal: [0.8, 0.78, 0.74],
  trim: [0.8, 0.79, 0.76],
  door: [0.5, 0.36, 0.24],
  sill: [0.74, 0.72, 0.69],
  metal: [0.6, 0.55, 0.45],
};

export interface ShellQuad {
  name: string;
  material: ShellMaterial;
  /** 从室内看逆时针：左下、右下、右上、左上 */
  corners: [Vec3, Vec3, Vec3, Vec3];
  width: number;
  height: number;
  /** 光照贴图里的矩形 [x, y, w, h]（像素，y 向上） */
  lm?: [number, number, number, number];
}

export interface TrimBox { name: string; material: TrimMaterial; center: Vec3; half: Vec3 }

const { hx, hz, h, wall, window: w, door } = ROOM;

function quad(name: string, material: ShellMaterial, p0: Vec3, p1: Vec3, p2: Vec3, p3: Vec3): ShellQuad {
  return {
    name, material, corners: [p0, p1, p2, p3],
    width: Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]),
    height: Math.hypot(p3[0] - p0[0], p3[1] - p0[1], p3[2] - p0[2]),
  };
}

/** 室内壳体：地板、天花板、四面墙（含窗洞）、窗洞侧壁 */
export function buildShell(): ShellQuad[] {
  const q: ShellQuad[] = [];
  q.push(quad('floor', 'floor', [-hx, 0, hz], [hx, 0, hz], [hx, 0, -hz], [-hx, 0, -hz]));
  q.push(quad('ceiling', 'ceiling', [-hx, h, -hz], [hx, h, -hz], [hx, h, hz], [-hx, h, hz]));
  // -Z 墙（开窗）：左、右、窗下、窗上
  q.push(quad('wallN-left', 'wall', [-hx, 0, -hz], [w.x0, 0, -hz], [w.x0, h, -hz], [-hx, h, -hz]));
  q.push(quad('wallN-right', 'wall', [w.x1, 0, -hz], [hx, 0, -hz], [hx, h, -hz], [w.x1, h, -hz]));
  q.push(quad('wallN-below', 'wall', [w.x0, 0, -hz], [w.x1, 0, -hz], [w.x1, w.y0, -hz], [w.x0, w.y0, -hz]));
  q.push(quad('wallN-above', 'wall', [w.x0, w.y1, -hz], [w.x1, w.y1, -hz], [w.x1, h, -hz], [w.x0, h, -hz]));
  // +Z 墙
  q.push(quad('wallS', 'wall', [hx, 0, hz], [-hx, 0, hz], [-hx, h, hz], [hx, h, hz]));
  // +X 墙（门后仍是整面墙）
  q.push(quad('wallE', 'wall', [hx, 0, -hz], [hx, 0, hz], [hx, h, hz], [hx, h, -hz]));
  // -X 墙
  q.push(quad('wallW', 'wall', [-hx, 0, hz], [-hx, 0, -hz], [-hx, h, -hz], [-hx, h, hz]));
  // 窗洞侧壁（墙厚）
  const zo = -hz - wall;
  q.push(quad('reveal-sill', 'reveal', [w.x0, w.y0, -hz], [w.x1, w.y0, -hz], [w.x1, w.y0, zo], [w.x0, w.y0, zo]));
  q.push(quad('reveal-head', 'reveal', [w.x0, w.y1, zo], [w.x1, w.y1, zo], [w.x1, w.y1, -hz], [w.x0, w.y1, -hz]));
  q.push(quad('reveal-left', 'reveal', [w.x0, w.y0, -hz], [w.x0, w.y0, zo], [w.x0, w.y1, zo], [w.x0, w.y1, -hz]));
  q.push(quad('reveal-right', 'reveal', [w.x1, w.y0, zo], [w.x1, w.y0, -hz], [w.x1, w.y1, -hz], [w.x1, w.y1, zo]));
  return q;
}

/** 装饰构件：窗框、窗台板、踢脚线、门与门套、门把手（长方体） */
export function buildTrim(): TrimBox[] {
  const t: TrimBox[] = [];
  const box = (name: string, material: TrimMaterial, lo: Vec3, hi: Vec3): void => {
    t.push({ name, material, center: [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2], half: [(hi[0] - lo[0]) / 2, (hi[1] - lo[1]) / 2, (hi[2] - lo[2]) / 2] });
  };
  // 窗框：截面 5×5 cm，贴在窗洞外侧
  const f = 0.05, zf0 = -hz - wall, zf1 = zf0 + f;
  box('frame-bottom', 'trim', [w.x0, w.y0, zf0], [w.x1, w.y0 + f, zf1]);
  box('frame-top', 'trim', [w.x0, w.y1 - f, zf0], [w.x1, w.y1, zf1]);
  box('frame-left', 'trim', [w.x0, w.y0 + f, zf0], [w.x0 + f, w.y1 - f, zf1]);
  box('frame-right', 'trim', [w.x1 - f, w.y0 + f, zf0], [w.x1, w.y1 - f, zf1]);
  const mx = (w.x0 + w.x1) / 2, my = w.y0 + 0.62 * (w.y1 - w.y0);
  box('frame-mullion', 'trim', [mx - 0.025, w.y0 + f, zf0 + 0.01], [mx + 0.025, w.y1 - f, zf1 - 0.01]);
  box('frame-transom', 'trim', [w.x0 + f, my - 0.025, zf0 + 0.01], [w.x1 - f, my + 0.025, zf1 - 0.01]);
  // 窗台板：向室内挑出 12 cm
  box('sill', 'sill', [w.x0 - 0.05, w.y0 - 0.03, -hz], [w.x1 + 0.05, w.y0, -hz + 0.12]);
  // 踢脚线：高 8 cm，厚 1.5 cm
  const bh = 0.08, bt = 0.015;
  box('base-N', 'trim', [-hx, 0, -hz], [hx, bh, -hz + bt]);
  box('base-S', 'trim', [-hx, 0, hz - bt], [hx, bh, hz]);
  box('base-W', 'trim', [-hx, 0, -hz + bt], [-hx + bt, bh, hz - bt]);
  box('base-E1', 'trim', [hx - bt, 0, -hz + bt], [hx, bh, door.z0 - 0.07]);
  box('base-E2', 'trim', [hx - bt, 0, door.z1 + 0.07], [hx, bh, hz - bt]);
  // 门扇、门套、把手
  box('door-slab', 'door', [hx - 0.02, 0, door.z0], [hx, door.h, door.z1]);
  box('door-casing-L', 'trim', [hx - 0.03, 0, door.z0 - 0.07], [hx, door.h + 0.07, door.z0]);
  box('door-casing-R', 'trim', [hx - 0.03, 0, door.z1], [hx, door.h + 0.07, door.z1 + 0.07]);
  box('door-casing-T', 'trim', [hx - 0.03, door.h, door.z0], [hx, door.h + 0.07, door.z1]);
  box('door-handle', 'metal', [hx - 0.07, 0.99, door.z0 + 0.07], [hx - 0.05, 1.01, door.z0 + 0.19]);
  box('door-handle-stem', 'metal', [hx - 0.05, 0.99, door.z0 + 0.07], [hx - 0.02, 1.01, door.z0 + 0.09]);
  return t;
}

/** 窗玻璃（仅渲染与物理，不参与烘焙） */
export function windowPane(): { center: Vec3; half: Vec3 } {
  const z = -hz - wall + 0.025;
  return { center: [(w.x0 + w.x1) / 2, (w.y0 + w.y1) / 2, z], half: [(w.x1 - w.x0) / 2, (w.y1 - w.y0) / 2, 0.003] };
}

/**
 * 物理碰撞体：地板、天花板、四面墙、窗台板。窗洞由墙体碰撞体封住（窗不可破坏）。
 * 墙和地板在房间外侧做得很厚（2 m）：碎片被重物压进墙里时，穿透修正总是把它推回室内，
 * 不会从薄墙的另一侧挤出去。
 */
export function roomColliders(): { name: string; center: Vec3; half: Vec3 }[] {
  const T = 2.0, H = h;
  return [
    { name: 'floor', center: [0, -0.5, 0], half: [hx + T, 0.5, hz + T] },
    { name: 'ceiling', center: [0, H + 0.5, 0], half: [hx + T, 0.5, hz + T] },
    { name: 'wallN', center: [0, H / 2, -hz - T / 2], half: [hx + T, H / 2, T / 2] },
    { name: 'wallS', center: [0, H / 2, hz + T / 2], half: [hx + T, H / 2, T / 2] },
    { name: 'wallE', center: [hx + T / 2, H / 2, 0], half: [T / 2, H / 2, hz + T] },
    { name: 'wallW', center: [-hx - T / 2, H / 2, 0], half: [T / 2, H / 2, hz + T] },
    { name: 'sill', center: [(w.x0 + w.x1) / 2, w.y0 - 0.015, -hz + 0.06], half: [(w.x1 - w.x0) / 2 + 0.05, 0.015, 0.06] },
  ];
}

/** 货架式装箱：返回实际使用的像素密度（px/m） */
export function packLightmap(quads: ShellQuad[], size: number, pad: number, startDensity = 220): number {
  for (let density = startDensity; density > 8; density *= 0.97) {
    const rects = quads.map((q, i) => ({
      i, x: 0, y: 0,
      w: Math.max(2, Math.ceil(q.width * density)) + 2 * pad,
      h: Math.max(2, Math.ceil(q.height * density)) + 2 * pad,
    }));
    rects.sort((a, b) => b.h - a.h);
    let x = 0, y = 0, shelf = 0, ok = true;
    for (const r of rects) {
      if (x + r.w > size) { x = 0; y += shelf; shelf = 0; }
      if (y + r.h > size) { ok = false; break; }
      r.x = x; r.y = y; x += r.w; shelf = Math.max(shelf, r.h);
    }
    if (ok) {
      for (const r of rects) quads[r.i].lm = [r.x + pad, r.y + pad, r.w - 2 * pad, r.h - 2 * pad];
      return density;
    }
  }
  throw new Error('光照贴图装不下');
}

/** 四边形四角的光照贴图 UV（左下、右下、右上、左上） */
export function quadUV(q: ShellQuad, size: number): [number, number][] {
  const [x, y, w, h] = q.lm!;
  return [[x / size, y / size], [(x + w) / size, y / size], [(x + w) / size, (y + h) / size], [x / size, (y + h) / size]];
}

/** 日光：direction 为光线传播方向；irradiance 为垂直入射时的辐照度（线性 RGB） */
export const SUN = {
  direction: [0.301, -0.622, 0.722] as Vec3,
  irradiance: [20, 18.2, 15.4] as [number, number, number],
};

const TO_SUN: Vec3 = [-SUN.direction[0], -SUN.direction[1], -SUN.direction[2]];

/** 程序化天空的辐亮度（与 three.js 的 equirect 约定一致；渲染与烘焙共用） */
export function skyRadiance(d: Vec3): [number, number, number] {
  const y = d[1];
  const t = Math.pow(Math.max(y, 0), 0.45);
  let r = 1.25 + (0.35 - 1.25) * t;
  let g = 1.55 + (0.6 - 1.55) * t;
  let b = 2.0 + (1.2 - 2.0) * t;
  const c = Math.max(dot(d, TO_SUN), 0);
  const glow = Math.pow(c, 12) * 2.2 + Math.pow(c, 180) * 14;
  r += glow; g += glow * 0.93; b += glow * 0.8;
  if (y < 0) {
    const k = Math.min(1, -y * 5);
    r += (0.32 - r) * k; g += (0.3 - g) * k; b += (0.27 - b) * k;
  }
  return [r, g, b];
}
