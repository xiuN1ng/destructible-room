import { beforeAll, describe, expect, it } from 'vitest';
import { initKernel } from '../src/geom/kernel';
import { roundedBox, lathe, dispose, transform } from '../src/geom/primitives';
import { rawFromManifold, manifoldFromRaw, buildRenderMesh, hullPoints, boundingRadius, type RawSolid } from '../src/geom/mesh';
import { prefracture, slice } from '../src/fracture/core';
import { affineApply, affineInverse, affineTranslation } from '../src/core/math';

/** 指定标记的三角形总面积 */
function areaOf(raw: RawSolid, flag: number): number {
  let a = 0;
  const p = raw.positions, t = raw.triVerts;
  for (let i = 0; i < t.length; i += 3) {
    if (raw.inner[i / 3] !== flag) continue;
    const ux = p[t[i + 1] * 3] - p[t[i] * 3], uy = p[t[i + 1] * 3 + 1] - p[t[i] * 3 + 1], uz = p[t[i + 1] * 3 + 2] - p[t[i] * 3 + 2];
    const vx = p[t[i + 2] * 3] - p[t[i] * 3], vy = p[t[i + 2] * 3 + 1] - p[t[i] * 3 + 1], vz = p[t[i + 2] * 3 + 2] - p[t[i] * 3 + 2];
    a += 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
  }
  return a;
}

beforeAll(async () => { await initKernel(); });

const VASE_OUTER: [number, number][] = [[0, 0], [0.045, 0], [0.06, 0.02], [0.085, 0.1], [0.075, 0.18], [0.04, 0.24], [0.045, 0.28]];
const VASE_INNER: [number, number][] = [[0.038, 0.28], [0.033, 0.24], [0.068, 0.18], [0.078, 0.1], [0.053, 0.025], [0, 0.012]];

function sumVolume(list: RawSolid[]): number { return list.reduce((s, r) => s + r.volume, 0); }

describe('水密图元', () => {
  it('圆角长方体：流形、包围盒正确、体积介于内核与整块之间', () => {
    const t0 = performance.now();
    const box = roundedBox(1.3, 0.04, 0.75, 0.008, 6);
    const ms = performance.now() - t0;
    const bb = box.boundingBox();
    expect(box.status()).toBe('NoError');
    expect(bb.min[0]).toBeCloseTo(-0.65, 4); expect(bb.max[0]).toBeCloseTo(0.65, 4);
    expect(bb.min[1]).toBeCloseTo(-0.02, 4); expect(bb.max[1]).toBeCloseTo(0.02, 4);
    const core = (1.3 - 0.016) * (0.04 - 0.016) * (0.75 - 0.016);
    expect(box.volume()).toBeGreaterThan(core);
    expect(box.volume()).toBeLessThan(1.3 * 0.04 * 0.75);
    expect(box.genus()).toBe(0);
    console.log(`roundedBox: ${ms.toFixed(1)} ms, ${box.numTri()} 三角形, 体积 ${(box.volume() * 1e6).toFixed(1)} cm³`);
    box.delete();
  });

  it('旋转体花瓶：薄壁闭合实体，亏格 0', () => {
    const vase = lathe([...VASE_OUTER, ...VASE_INNER], 48);
    expect(vase.status()).toBe('NoError');
    expect(vase.genus()).toBe(0);
    expect(vase.volume()).toBeGreaterThan(5e-4);
    expect(vase.volume()).toBeLessThan(1.5e-3);
    const bb = vase.boundingBox();
    expect(bb.min[1]).toBeCloseTo(0, 5); expect(bb.max[1]).toBeCloseTo(0.28, 5);
    vase.delete();
  });
});

describe('网格提取与回写', () => {
  it('raw → manifold 往返：体积一致，原始 ID 生效', () => {
    const vase = lathe([...VASE_OUTER, ...VASE_INNER], 48).asOriginal();
    const id = vase.originalID();
    expect(id).toBeGreaterThanOrEqual(0);
    const raw = rawFromManifold(vase, id);
    expect(raw.inner.every((v) => v === 0)).toBe(true);
    const { solid, id: id2 } = manifoldFromRaw(raw);
    expect(id2).toBeGreaterThanOrEqual(0);
    expect(solid.originalID()).toBe(id2);
    expect(solid.status()).toBe('NoError');
    expect(solid.volume()).toBeCloseTo(vase.volume(), 9);
    // 合并共面三角形后三角形更少，但体积与表面积不变
    expect(solid.numTri()).toBeLessThanOrEqual(vase.numTri());
    expect(solid.surfaceArea()).toBeCloseTo(vase.surfaceArea(), 7);
    dispose(vase, solid);
  });
});

describe('预碎与切割', () => {
  it('木板顺纹预碎：碎片数、总体积守恒、断面标记', () => {
    const board = roundedBox(1.3, 0.04, 0.75, 0.008, 4).asOriginal();
    const raw = rawFromManifold(board, board.originalID());
    const t0 = performance.now();
    const frags = prefracture(raw, { count: 14, anisotropy: [0.3, 1, 1] }, 42);
    const ms = performance.now() - t0;
    expect(frags.length).toBeGreaterThanOrEqual(12);
    expect(frags.length).toBeLessThanOrEqual(18);
    expect(Math.abs(sumVolume(frags) / raw.volume - 1)).toBeLessThan(1e-5);
    let innerTris = 0, outerTris = 0;
    for (const f of frags) {
      expect(f.volume).toBeGreaterThan(0);
      for (const v of f.inner) v ? innerTris++ : outerTris++;
    }
    expect(innerTris).toBeGreaterThan(0);
    expect(outerTris).toBeGreaterThan(0);
    // 原表面被完整瓜分：各碎片的原表面面积之和 = 原料表面积
    expect(frags.reduce((s, f) => s + areaOf(f, 0), 0) / areaOf(raw, 0)).toBeCloseTo(1, 4);
    // 顺纹：碎片沿 X 方向更长（长宽比中位数 > 1.5）
    const ratios = frags.map((f) => {
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
      for (let i = 0; i < f.positions.length; i += 3) { x0 = Math.min(x0, f.positions[i]); x1 = Math.max(x1, f.positions[i]); z0 = Math.min(z0, f.positions[i + 2]); z1 = Math.max(z1, f.positions[i + 2]); }
      return (x1 - x0) / Math.max(1e-6, z1 - z0);
    }).sort((a, b) => a - b);
    const median = ratios[ratios.length >> 1];
    expect(median).toBeGreaterThan(1.5);
    console.log(`木板预碎: ${ms.toFixed(0)} ms → ${frags.length} 块, 体积误差 ${((sumVolume(frags) / raw.volume - 1) * 100).toFixed(5)}%, 顺纹长宽比中位数 ${median.toFixed(2)}`);
    // 运行时切割
    const t1 = performance.now();
    const parts = slice(frags[0], [{ n: [1, 0, 0], d: frags[0].com[0] }, { n: [0, 1, 0], d: frags[0].com[1] }, { n: [0, 0, 1], d: frags[0].com[2] }]);
    const ms1 = performance.now() - t1;
    expect(parts.length).toBeGreaterThanOrEqual(2);
    expect(Math.abs(sumVolume(parts) / frags[0].volume - 1)).toBeLessThan(1e-5);
    console.log(`运行时切割: ${ms1.toFixed(1)} ms → ${parts.length} 块`);
    dispose(board);
  });

  it('花瓶预碎：体积守恒，每块都是亏格 0 的闭合实体', () => {
    const vase = lathe([...VASE_OUTER, ...VASE_INNER], 48).asOriginal();
    const raw = rawFromManifold(vase, vase.originalID());
    const frags = prefracture(raw, { count: 28 }, 7);
    expect(frags.length).toBeGreaterThanOrEqual(24);
    expect(Math.abs(sumVolume(frags) / raw.volume - 1)).toBeLessThan(1e-5);
    for (const f of frags) {
      const { solid } = manifoldFromRaw(f);
      expect(solid.status()).toBe('NoError');
      expect(solid.genus()).toBe(0);
      solid.delete();
    }
    dispose(vase);
  });
});

describe('渲染网格', () => {
  it('平面保持平整、法线为单位长度、断面的角标记一致', () => {
    const board0 = roundedBox(1.0, 0.04, 0.6, 0.008, 6).asOriginal();
    const boardId = board0.originalID();
    const toMat = affineTranslation([0.1, -0.3, 0.05]);
    const board = transform(board0, toMat);
    const raw = rawFromManifold(board, boardId);
    const toObj = affineInverse(toMat);
    const com = affineApply(toObj, raw.com);
    const rm = buildRenderMesh(raw, { toObject: toObj, toMaterial: toMat, com, sharpAngle: 35 });
    for (let i = 0; i < rm.normals.length; i += 3) {
      expect(Math.hypot(rm.normals[i], rm.normals[i + 1], rm.normals[i + 2])).toBeCloseTo(1, 5);
    }
    // 顶面顶点：法线应几乎严格朝上
    let topVerts = 0;
    for (let i = 0; i < rm.positions.length / 3; i++) {
      if (Math.abs(rm.positions[i * 3 + 1] + com[1] - 0.02) < 1e-5) { topVerts++; expect(rm.normals[i * 3 + 1]).toBeGreaterThan(0.9999); }
    }
    expect(topVerts).toBeGreaterThan(0);
    // 碎片：断面标记在三角形内一致
    const frags = prefracture(raw, { count: 10 }, 3);
    for (const f of frags) {
      const m = buildRenderMesh(f, { toObject: toObj, toMaterial: toMat, com: [0, 0, 0], sharpAngle: 35 });
      for (let t = 0; t < m.indices.length; t += 3) {
        const a = m.inner[m.indices[t]], b = m.inner[m.indices[t + 1]], c = m.inner[m.indices[t + 2]];
        expect(a).toBe(b); expect(b).toBe(c);
      }
    }
    dispose(board);
  });

  it('凸包候选点：立方体只剩 8 个角点；包围半径正确', () => {
    const cube = roundedBox(1, 1, 1, 0, 4);
    const raw = rawFromManifold(cube, -1);
    const hull = hullPoints(raw.positions, raw.com);
    expect(hull.length / 3).toBe(8);
    expect(boundingRadius(raw.positions, raw.com)).toBeCloseTo(Math.sqrt(3) / 2, 5);
    cube.delete();
  });
});
