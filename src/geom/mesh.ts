// 实体网格的提取与渲染网格构建（位置、法线、材质空间坐标、断面标记）
import type { Manifold } from 'manifold-3d';
import { kernel } from './kernel';
import { affineApply, type Affine, type Vec3 } from '../core/math';

/** 焊接后的实体网格（处于某个空间：物体空间或材质空间） */
export interface RawSolid {
  positions: Float32Array;
  triVerts: Uint32Array;
  /** 每个三角形：1 = 断面（破碎时新切出来的面），0 = 原表面 */
  inner: Uint8Array;
  volume: number;
  /** 质心（同一空间） */
  com: Vec3;
}

export interface RenderMesh {
  /** 物体空间，相对质心 */
  positions: Float32Array;
  normals: Float32Array;
  /** 材质空间绝对坐标：程序化材质只依赖它，碎片与完整物体因此纹理连续 */
  matPos: Float32Array;
  inner: Float32Array;
  indices: Uint32Array;
}

function measure(positions: Float32Array, triVerts: Uint32Array): { volume: number; com: Vec3 } {
  let vol = 0, cx = 0, cy = 0, cz = 0;
  for (let t = 0; t < triVerts.length; t += 3) {
    const a = triVerts[t] * 3, b = triVerts[t + 1] * 3, c = triVerts[t + 2] * 3;
    const ax = positions[a], ay = positions[a + 1], az = positions[a + 2];
    const bx = positions[b], by = positions[b + 1], bz = positions[b + 2];
    const cxp = positions[c], cyp = positions[c + 1], czp = positions[c + 2];
    const v = (ax * (by * czp - bz * cyp) - ay * (bx * czp - bz * cxp) + az * (bx * cyp - by * cxp)) / 6;
    vol += v;
    cx += v * (ax + bx + cxp) / 4;
    cy += v * (ay + by + cyp) / 4;
    cz += v * (az + bz + czp) / 4;
  }
  if (Math.abs(vol) < 1e-18) return { volume: 0, com: [0, 0, 0] };
  return { volume: vol, com: [cx / vol, cy / vol, cz / vol] };
}

/** 从 manifold 提取焊接网格；originalId 之外的面记为断面 */
export function rawFromManifold(m: Manifold, originalId: number): RawSolid {
  const mesh = m.getMesh();
  if (mesh.numProp !== 3) throw new Error('rawFromManifold: 网格必须只含位置属性');
  const positions = new Float32Array(mesh.vertProperties);
  const triVerts = new Uint32Array(mesh.triVerts);
  const inner = new Uint8Array(triVerts.length / 3);
  const { runIndex, runOriginalID } = mesh;
  for (let r = 0; r < runOriginalID.length; r++) {
    if (runOriginalID[r] === originalId) continue;
    const end = r + 1 < runIndex.length ? runIndex[r + 1] : triVerts.length;
    for (let i = runIndex[r]; i < end; i += 3) inner[i / 3] = 1;
  }
  return { positions, triVerts, inner, volume: m.volume(), com: measure(positions, triVerts).com };
}

/** 把焊接网格转回 manifold，并登记一个新的原始 ID（其后代会用它标识原表面） */
export function manifoldFromRaw(raw: RawSolid): { solid: Manifold; id: number } {
  const { Manifold: M, Mesh } = kernel();
  const mesh = new Mesh({ numProp: 3, vertProperties: raw.positions, triVerts: raw.triVerts });
  const base = M.ofMesh(mesh);
  // asOriginal: 登记为新的原始网格，其后代用它标识原表面；同时合并共面三角形
  const solid = base.asOriginal();
  base.delete();
  return { solid, id: solid.originalID() };
}

export interface RenderMeshOptions {
  /** 网格所在空间 → 物体空间 */
  toObject: Affine;
  /** 物体空间 → 材质空间 */
  toMaterial: Affine;
  /** 物体空间质心（输出位置相对它） */
  com: Vec3;
  /** 超过该二面角（度）的棱保持锐利 */
  sharpAngle: number;
}

/**
 * 构建渲染网格。法线按面积加权：平面保持绝对平整，圆角与曲面平滑，
 * 锐棱与断面边界处拆分顶点；断面标记相同的角才合并。
 */
export function buildRenderMesh(raw: RawSolid, opts: RenderMeshOptions): RenderMesh {
  const { positions: rp, triVerts, inner: triInner } = raw;
  const nV = rp.length / 3, nT = triVerts.length / 3;
  const op = new Float64Array(nV * 3);
  for (let i = 0; i < nV; i++) {
    const p = affineApply(opts.toObject, [rp[i * 3], rp[i * 3 + 1], rp[i * 3 + 2]]);
    op[i * 3] = p[0]; op[i * 3 + 1] = p[1]; op[i * 3 + 2] = p[2];
  }
  // 面法线（未归一化，长度 = 2×面积）
  const fn = new Float64Array(nT * 3);
  for (let t = 0; t < nT; t++) {
    const a = triVerts[t * 3] * 3, b = triVerts[t * 3 + 1] * 3, c = triVerts[t * 3 + 2] * 3;
    const ux = op[b] - op[a], uy = op[b + 1] - op[a + 1], uz = op[b + 2] - op[a + 2];
    const vx = op[c] - op[a], vy = op[c + 1] - op[a + 1], vz = op[c + 2] - op[a + 2];
    fn[t * 3] = uy * vz - uz * vy; fn[t * 3 + 1] = uz * vx - ux * vz; fn[t * 3 + 2] = ux * vy - uy * vx;
  }
  // 棱 → 相邻面及它们在最小/最大顶点处的角
  const edgeMap = new Map<number, number[]>();
  for (let t = 0; t < nT; t++) {
    for (let k = 0; k < 3; k++) {
      const i = triVerts[t * 3 + k], j = triVerts[t * 3 + ((k + 1) % 3)];
      const key = i < j ? i * nV + j : j * nV + i;
      const cMin = i < j ? t * 3 + k : t * 3 + ((k + 1) % 3);
      const cMax = i < j ? t * 3 + ((k + 1) % 3) : t * 3 + k;
      let e = edgeMap.get(key);
      if (!e) edgeMap.set(key, (e = []));
      e.push(t, cMin, cMax);
    }
  }
  // 角的并查集：非锐棱两侧的角合并
  const parent = new Int32Array(nT * 3);
  for (let i = 0; i < parent.length; i++) parent[i] = i;
  const find = (x: number): number => {
    while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; }
    return x;
  };
  const union = (a: number, b: number): void => { const ra = find(a), rb = find(b); if (ra !== rb) parent[ra] = rb; };
  const cosSharp = Math.cos((opts.sharpAngle * Math.PI) / 180);
  for (const e of edgeMap.values()) {
    if (e.length !== 6) continue;
    const t1 = e[0], t2 = e[3];
    if (triInner[t1] !== triInner[t2]) continue;
    const d = fn[t1 * 3] * fn[t2 * 3] + fn[t1 * 3 + 1] * fn[t2 * 3 + 1] + fn[t1 * 3 + 2] * fn[t2 * 3 + 2];
    const l1 = Math.hypot(fn[t1 * 3], fn[t1 * 3 + 1], fn[t1 * 3 + 2]);
    const l2 = Math.hypot(fn[t2 * 3], fn[t2 * 3 + 1], fn[t2 * 3 + 2]);
    if (l1 < 1e-20 || l2 < 1e-20 || d / (l1 * l2) >= cosSharp) { union(e[1], e[4]); union(e[2], e[5]); }
  }
  // 每组角的法线：面积加权
  const gN = new Map<number, Float64Array>();
  for (let t = 0; t < nT; t++) {
    for (let k = 0; k < 3; k++) {
      const root = find(t * 3 + k);
      let n = gN.get(root);
      if (!n) gN.set(root, (n = new Float64Array(3)));
      n[0] += fn[t * 3]; n[1] += fn[t * 3 + 1]; n[2] += fn[t * 3 + 2];
    }
  }
  for (const n of gN.values()) {
    const l = Math.hypot(n[0], n[1], n[2]);
    if (l > 1e-20) { n[0] /= l; n[1] /= l; n[2] /= l; }
  }
  // 输出
  const outPos: number[] = [], outNor: number[] = [], outMat: number[] = [], outInner: number[] = [];
  const indices = new Uint32Array(nT * 3);
  const vmap = new Map<number, number>();
  const { com } = opts;
  for (let t = 0; t < nT; t++) {
    for (let k = 0; k < 3; k++) {
      const corner = t * 3 + k;
      const root = find(corner);
      let vi = vmap.get(root);
      if (vi === undefined) {
        vi = outPos.length / 3;
        vmap.set(root, vi);
        const v = triVerts[corner] * 3;
        outPos.push(op[v] - com[0], op[v + 1] - com[1], op[v + 2] - com[2]);
        const n = gN.get(root)!;
        outNor.push(n[0], n[1], n[2]);
        const mp = affineApply(opts.toMaterial, [op[v], op[v + 1], op[v + 2]]);
        outMat.push(mp[0], mp[1], mp[2]);
        outInner.push(triInner[t]);
      }
      indices[corner] = vi;
    }
  }
  return {
    positions: new Float32Array(outPos), normals: new Float32Array(outNor),
    matPos: new Float32Array(outMat), inner: new Float32Array(outInner), indices,
  };
}

// 支撑方向：轴、面对角、体对角、二十面体与十二面体顶点方向
const PHI = (1 + Math.sqrt(5)) / 2;
const DIRS: Vec3[] = [];
for (const x of [-1, 0, 1]) for (const y of [-1, 0, 1]) for (const z of [-1, 0, 1]) if (x || y || z) DIRS.push([x, y, z]);
for (const s1 of [-1, 1]) for (const s2 of [-1, 1]) {
  DIRS.push([0, s1, s2 * PHI], [s1, s2 * PHI, 0], [s1 * PHI, 0, s2]);
  DIRS.push([0, s1 * PHI, s2 / PHI], [s1 * PHI, s2 / PHI, 0], [s2 / PHI, 0, s1 * PHI]);
}

/**
 * 凸包候选点：在各支撑方向上取最远顶点（相对 com）。
 * 物理碰撞体用它们建凸包；顶点数少，建包快。
 */
export function hullPoints(positions: Float32Array, com: Vec3): Float32Array {
  const nV = positions.length / 3;
  const picked = new Set<number>();
  for (const d of DIRS) {
    let best = -1, bestD = -Infinity;
    for (let i = 0; i < nV; i++) {
      const v = positions[i * 3] * d[0] + positions[i * 3 + 1] * d[1] + positions[i * 3 + 2] * d[2];
      if (v > bestD) { bestD = v; best = i; }
    }
    if (best >= 0) picked.add(best);
  }
  const out = new Float32Array(picked.size * 3);
  let k = 0;
  for (const i of picked) {
    out[k++] = positions[i * 3] - com[0]; out[k++] = positions[i * 3 + 1] - com[1]; out[k++] = positions[i * 3 + 2] - com[2];
  }
  return out;
}

/** 包围半径（相对 com） */
export function boundingRadius(positions: Float32Array, com: Vec3): number {
  let r2 = 0;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i] - com[0], y = positions[i + 1] - com[1], z = positions[i + 2] - com[2];
    r2 = Math.max(r2, x * x + y * y + z * z);
  }
  return Math.sqrt(r2);
}
