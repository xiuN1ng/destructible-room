// 水密实体图元（全部返回 manifold，流形保证）
import type { Manifold } from 'manifold-3d';
import { kernel } from './kernel';
import { affineToMat4, type Affine, type Vec3 } from '../core/math';

/** 圆角长方体，中心在原点。r 为圆角半径，seg 为圆角分段数 */
export function roundedBox(sx: number, sy: number, sz: number, r: number, seg = 6): Manifold {
  const { Manifold: M } = kernel();
  const rr = Math.min(r, sx / 2 - 1e-4, sy / 2 - 1e-4, sz / 2 - 1e-4);
  if (rr <= 1e-4) return M.cube([sx, sy, sz], true);
  const core = M.cube([sx - 2 * rr, sy - 2 * rr, sz - 2 * rr], true);
  const ball = M.sphere(rr, seg);
  const out = core.minkowskiSum(ball);
  core.delete();
  ball.delete();
  return out;
}

/** 旋转体，轴为 Y。profile 为 [半径, 高度] 的闭合简单多边形（首尾不必重复） */
export function lathe(profile: [number, number][], segments = 48): Manifold {
  const { Manifold: M } = kernel();
  const rev = M.revolve(profile, segments);
  const out = rev.rotate([-90, 0, 0]);
  rev.delete();
  return out;
}

/** 圆柱/圆台，中心在原点，轴为 Y（manifold 的 cylinder 轴是 Z，这里转过来） */
export function cylinder(radiusLow: number, radiusHigh: number, height: number, segments = 32): Manifold {
  const z = kernel().Manifold.cylinder(height, radiusLow, radiusHigh, segments, true);
  const out = z.rotate([-90, 0, 0]);
  z.delete();
  return out;
}

export function sphere(radius: number, segments = 24): Manifold {
  return kernel().Manifold.sphere(radius, segments);
}

export function transform(m: Manifold, a: Affine): Manifold {
  const out = m.transform(affineToMat4(a) as never);
  if (out !== m) m.delete();
  return out;
}

/** 绕 X/Y/Z 轴旋转（角度制，与 manifold 的 rotate 一致） */
export function rotate(m: Manifold, deg: Vec3): Manifold {
  const out = m.rotate(deg);
  if (out !== m) m.delete();
  return out;
}

export function translate(m: Manifold, t: Vec3): Manifold {
  const out = m.translate(t);
  if (out !== m) m.delete();
  return out;
}

export function scaleSolid(m: Manifold, s: Vec3): Manifold {
  const out = m.scale(s);
  if (out !== m) m.delete();
  return out;
}

/** 释放一组 manifold */
export function dispose(...ms: (Manifold | null | undefined)[]): void {
  for (const m of ms) m?.delete();
}
