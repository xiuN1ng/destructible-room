import { describe, expect, it } from 'vitest';
import { affineApply, affineFromBasis, affineInverse, affineMul, affineNormalMatrix, affineRotation, affineTranslation, cross, mulberry32, quatFromAxisAngle, quatMul, quatRotate, quatRotateInv } from '../src/core/math';

describe('仿射与四元数', () => {
  it('逆矩阵：M⁻¹·M = I（含旋转、平移、非均匀缩放）', () => {
    const rnd = mulberry32(5);
    for (let k = 0; k < 50; k++) {
      const m = affineMul(
        affineMul(affineTranslation([rnd() * 4 - 2, rnd() * 4 - 2, rnd() * 4 - 2]), affineRotation('y', rnd() * 6.28)),
        affineMul(affineRotation('x', rnd() * 6.28), affineFromBasis([1 + rnd(), 0, 0], [0, 1 + rnd(), 0], [0, 0, 1 + rnd()])),
      );
      const inv = affineInverse(m);
      const p: [number, number, number] = [rnd() * 3 - 1.5, rnd() * 3 - 1.5, rnd() * 3 - 1.5];
      const back = affineApply(inv, affineApply(m, p));
      expect(back[0]).toBeCloseTo(p[0], 9);
      expect(back[1]).toBeCloseTo(p[1], 9);
      expect(back[2]).toBeCloseTo(p[2], 9);
      // 法线矩阵把法线方向变换正确（非均匀缩放下）
      // 法线 n 与切向 t 垂直；变换后 (M·t)·(N·n) 仍应为 0，N 为逆转置
      const n: [number, number, number] = [rnd() - 0.5, rnd() - 0.5, rnd() - 0.5];
      const t: [number, number, number] = cross(n, [0.3, 0.5, 0.8]);
      const nm = affineNormalMatrix(m);
      const mt = [m[0] * t[0] + m[3] * t[1] + m[6] * t[2], m[1] * t[0] + m[4] * t[1] + m[7] * t[2], m[2] * t[0] + m[5] * t[1] + m[8] * t[2]];
      const tn = [nm[0] * n[0] + nm[3] * n[1] + nm[6] * n[2], nm[1] * n[0] + nm[4] * n[1] + nm[7] * n[2], nm[2] * n[0] + nm[5] * n[1] + nm[8] * n[2]];
      expect(Math.abs(mt[0] * tn[0] + mt[1] * tn[1] + mt[2] * tn[2])).toBeLessThan(1e-9);
    }
  });

  it('四元数：旋转与逆旋转、复合', () => {
    const q = quatMul(quatFromAxisAngle([0, 1, 0], 0.7), quatFromAxisAngle([1, 0, 0], -1.1));
    const v: [number, number, number] = [0.3, -1.2, 2.0];
    const r = quatRotate(q, v);
    const back = quatRotateInv(q, r);
    expect(back[0]).toBeCloseTo(v[0], 9);
    expect(back[1]).toBeCloseTo(v[1], 9);
    expect(back[2]).toBeCloseTo(v[2], 9);
    expect(Math.hypot(...r)).toBeCloseTo(Math.hypot(...v), 9);
    // 与罗德里格斯公式一致
    const a = quatFromAxisAngle([0, 0, 1], Math.PI / 2);
    const w = quatRotate(a, [1, 0, 0]);
    expect(w[0]).toBeCloseTo(0, 9); expect(w[1]).toBeCloseTo(1, 9); expect(w[2]).toBeCloseTo(0, 9);
    expect(cross([1, 0, 0], [0, 1, 0])).toEqual([0, 0, 1]);
  });
});
