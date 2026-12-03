// 破碎内核：Voronoi 预碎、撞击点平面切割。全部在「材质空间」里做，
// 主线程与 Worker 共用同一套纯函数。
import type { Manifold } from 'manifold-3d';
import { manifoldFromRaw, rawFromManifold, type RawSolid } from '../geom/mesh';
import { dist, mulberry32, type Vec3 } from '../core/math';

/** 平面 n·p = d */
export interface Plane { n: Vec3; d: number }

export interface FractureRecipe {
  /** 目标碎片数 */
  count: number;
  /** 材质空间里各轴的缩放（小于 1 的轴方向碎片更细长），例如木头顺纹 [0.3, 1, 1] */
  anisotropy?: Vec3;
}

function boxRadius(box: { min: Vec3; max: Vec3 }, p: Vec3): number {
  let r = 0;
  for (let i = 0; i < 8; i++) {
    const cx = i & 1 ? box.max[0] : box.min[0], cy = i & 2 ? box.max[1] : box.min[1], cz = i & 4 ? box.max[2] : box.min[2];
    r = Math.max(r, Math.hypot(cx - p[0], cy - p[1], cz - p[2]));
  }
  return r;
}

/** Voronoi 破碎：每个种子用其它种子的中垂面裁剪，保留靠近自己的一侧 */
export function voronoi(solid: Manifold, seeds: Vec3[]): Manifold[] {
  const out: Manifold[] = [];
  for (let i = 0; i < seeds.length; i++) {
    const si = seeds[i];
    const order: { j: number; d: number }[] = [];
    for (let j = 0; j < seeds.length; j++) if (j !== i) order.push({ j, d: dist(si, seeds[j]) });
    order.sort((a, b) => a.d - b.d);
    let cell: Manifold | null = null;
    let R = boxRadius(solid.boundingBox(), si);
    for (const { j, d } of order) {
      if (d / 2 > R) break; // 更远的种子不可能再切到这一块
      const sj = seeds[j];
      const nx = si[0] - sj[0], ny = si[1] - sj[1], nz = si[2] - sj[2];
      const l = Math.hypot(nx, ny, nz);
      const n: Vec3 = [nx / l, ny / l, nz / l];
      const d0 = n[0] * (si[0] + sj[0]) / 2 + n[1] * (si[1] + sj[1]) / 2 + n[2] * (si[2] + sj[2]) / 2;
      const next: Manifold = (cell ?? solid).trimByPlane(n, d0);
      cell?.delete();
      cell = next;
      if (cell.isEmpty()) break;
      R = Math.min(R, boxRadius(cell.boundingBox(), si));
    }
    if (cell === null) { out.push(solid); continue; }
    if (cell.isEmpty()) { cell.delete(); continue; }
    const parts = cell.decompose();
    cell.delete();
    for (const p of parts) out.push(p);
  }
  return out;
}

/** 在表面上按面积加权取种子；best-candidate 采样让分布更均匀 */
export function surfaceSeeds(solid: Manifold, count: number, rnd: () => number, candidates = 8): Vec3[] {
  const mesh = solid.getMesh();
  const { vertProperties: vp, triVerts } = mesh;
  const nT = triVerts.length / 3;
  const cum = new Float64Array(nT);
  let total = 0;
  for (let t = 0; t < nT; t++) {
    const a = triVerts[t * 3] * 3, b = triVerts[t * 3 + 1] * 3, c = triVerts[t * 3 + 2] * 3;
    const ux = vp[b] - vp[a], uy = vp[b + 1] - vp[a + 1], uz = vp[b + 2] - vp[a + 2];
    const vx = vp[c] - vp[a], vy = vp[c + 1] - vp[a + 1], vz = vp[c + 2] - vp[a + 2];
    total += 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
    cum[t] = total;
  }
  const seeds: Vec3[] = [];
  for (let s = 0; s < count; s++) {
    let best: Vec3 = [0, 0, 0], bestD = -1;
    for (let c = 0; c < candidates; c++) {
      const r = rnd() * total;
      let lo = 0, hi = nT - 1;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid] < r) lo = mid + 1; else hi = mid; }
      const a = triVerts[lo * 3] * 3, b = triVerts[lo * 3 + 1] * 3, cc = triVerts[lo * 3 + 2] * 3;
      let u = rnd(), v = rnd();
      if (u + v > 1) { u = 1 - u; v = 1 - v; }
      const p: Vec3 = [
        vp[a] + u * (vp[b] - vp[a]) + v * (vp[cc] - vp[a]),
        vp[a + 1] + u * (vp[b + 1] - vp[a + 1]) + v * (vp[cc + 1] - vp[a + 1]),
        vp[a + 2] + u * (vp[b + 2] - vp[a + 2]) + v * (vp[cc + 2] - vp[a + 2]),
      ];
      let dmin = Infinity;
      for (const q of seeds) dmin = Math.min(dmin, dist(p, q));
      if (dmin > bestD) { bestD = dmin; best = p; }
    }
    seeds.push(best);
  }
  return seeds;
}

/** 预碎：返回材质空间里的碎片（体积之和 = 原料体积） */
export function prefracture(raw: RawSolid, recipe: FractureRecipe, seed: number): RawSolid[] {
  const { solid, id } = manifoldFromRaw(raw);
  const an = recipe.anisotropy ?? [1, 1, 1];
  const scaled = solid.scale(an);
  const seeds = surfaceSeeds(scaled, recipe.count, mulberry32(seed));
  const cells = voronoi(scaled, seeds);
  const inv: Vec3 = [1 / an[0], 1 / an[1], 1 / an[2]];
  const out: RawSolid[] = [];
  for (const c of cells) {
    const back = c.scale(inv);
    out.push(rawFromManifold(back, id));
    back.delete();
    c.delete();
  }
  scaled.delete();
  solid.delete();
  return out;
}

/** 运行时切割：用一组平面递归切开（平面不经过实体的部分保持原样） */
export function slice(raw: RawSolid, planes: Plane[]): RawSolid[] {
  const { solid, id } = manifoldFromRaw(raw);
  let parts: Manifold[] = [solid];
  for (const pl of planes) {
    const next: Manifold[] = [];
    for (const p of parts) {
      if (p.isEmpty()) { p.delete(); continue; }
      const [a, b] = p.splitByPlane(pl.n, pl.d);
      if (!a.isEmpty()) next.push(a); else a.delete();
      if (!b.isEmpty()) next.push(b); else b.delete();
      p.delete();
    }
    parts = next;
  }
  const out = parts.map((p) => rawFromManifold(p, id));
  for (const p of parts) p.delete();
  return out;
}
