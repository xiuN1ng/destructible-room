// 基础数学：向量、仿射变换、可复现随机数
export type Vec3 = [number, number, number];

/** 列主序 3x4 仿射矩阵：[m00 m10 m20 | m01 m11 m21 | m02 m12 m22 | tx ty tz] */
export type Affine = number[];

export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const len = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
export const dist = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
export const norm = (a: Vec3): Vec3 => {
  const l = len(a);
  return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0];
};
export const lerp = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** 绕单位轴旋转（弧度） */
export function rotateAround(v: Vec3, axis: Vec3, angle: number): Vec3 {
  const c = Math.cos(angle), s = Math.sin(angle), k = (1 - c) * dot(v, axis);
  const x = cross(axis, v);
  return [v[0] * c + x[0] * s + axis[0] * k, v[1] * c + x[1] * s + axis[1] * k, v[2] * c + x[2] * s + axis[2] * k];
}

/** 四元数 [x, y, z, w] 旋转向量 */
export function quatRotate(q: readonly number[], v: Vec3): Vec3 {
  const [x, y, z, w] = q;
  const tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + (y * tz - z * ty), v[1] + w * ty + (z * tx - x * tz), v[2] + w * tz + (x * ty - y * tx)];
}

/** 用四元数的逆旋转向量 */
export function quatRotateInv(q: readonly number[], v: Vec3): Vec3 {
  return quatRotate([-q[0], -q[1], -q[2], q[3]], v);
}

export function quatFromAxisAngle(axis: Vec3, angle: number): [number, number, number, number] {
  const h = angle / 2, s = Math.sin(h);
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(h)];
}

export function quatMul(a: readonly number[], b: readonly number[]): [number, number, number, number] {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}

export function affineIdentity(): Affine {
  return [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];
}

export function affineTranslation(t: Vec3): Affine {
  return [1, 0, 0, 0, 1, 0, 0, 0, 1, t[0], t[1], t[2]];
}

export function affineScale(s: Vec3): Affine {
  return [s[0], 0, 0, 0, s[1], 0, 0, 0, s[2], 0, 0, 0];
}

/** 由三根基向量（列）和平移构造 */
export function affineFromBasis(x: Vec3, y: Vec3, z: Vec3, t: Vec3 = [0, 0, 0]): Affine {
  return [x[0], x[1], x[2], y[0], y[1], y[2], z[0], z[1], z[2], t[0], t[1], t[2]];
}

/** 绕 X/Y/Z 轴旋转（弧度） */
export function affineRotation(axis: 'x' | 'y' | 'z', angle: number): Affine {
  const c = Math.cos(angle), s = Math.sin(angle);
  if (axis === 'x') return [1, 0, 0, 0, c, s, 0, -s, c, 0, 0, 0];
  if (axis === 'y') return [c, 0, -s, 0, 1, 0, s, 0, c, 0, 0, 0];
  return [c, s, 0, -s, c, 0, 0, 0, 1, 0, 0, 0];
}

/** a∘b：先应用 b，再应用 a */
export function affineMul(a: Affine, b: Affine): Affine {
  const r = new Array<number>(12);
  for (let c = 0; c < 3; c++) {
    for (let row = 0; row < 3; row++) {
      r[c * 3 + row] = a[row] * b[c * 3] + a[3 + row] * b[c * 3 + 1] + a[6 + row] * b[c * 3 + 2];
    }
  }
  r[9] = a[0] * b[9] + a[3] * b[10] + a[6] * b[11] + a[9];
  r[10] = a[1] * b[9] + a[4] * b[10] + a[7] * b[11] + a[10];
  r[11] = a[2] * b[9] + a[5] * b[10] + a[8] * b[11] + a[11];
  return r;
}

export function affineApply(m: Affine, p: Vec3): Vec3 {
  return [
    m[0] * p[0] + m[3] * p[1] + m[6] * p[2] + m[9],
    m[1] * p[0] + m[4] * p[1] + m[7] * p[2] + m[10],
    m[2] * p[0] + m[5] * p[1] + m[8] * p[2] + m[11],
  ];
}

/** 通用仿射逆（3x3 线性部分求逆） */
export function affineInverse(m: Affine): Affine {
  const a = m[0], b = m[1], c = m[2], d = m[3], e = m[4], f = m[5], g = m[6], h = m[7], i = m[8];
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-18) throw new Error('affineInverse: singular matrix');
  const id = 1 / det;
  // 逆矩阵的三列（列主序）
  const r0 = A * id, r1 = -(b * i - c * h) * id, r2 = (b * f - c * e) * id;
  const r3 = B * id, r4 = (a * i - c * g) * id, r5 = -(a * f - c * d) * id;
  const r6 = C * id, r7 = -(a * h - b * g) * id, r8 = (a * e - b * d) * id;
  const tx = m[9], ty = m[10], tz = m[11];
  return [r0, r1, r2, r3, r4, r5, r6, r7, r8,
    -(r0 * tx + r3 * ty + r6 * tz), -(r1 * tx + r4 * ty + r7 * tz), -(r2 * tx + r5 * ty + r8 * tz)];
}

/** 线性部分（3x3，列主序）的逆转置，用于法线变换 */
export function affineNormalMatrix(m: Affine): number[] {
  const a = m[0], b = m[1], c = m[2], d = m[3], e = m[4], f = m[5], g = m[6], h = m[7], i = m[8];
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  const id = 1 / det;
  // 逆的转置 = 余子式矩阵 / det（列主序）
  return [A * id, B * id, C * id, -(b * i - c * h) * id, (a * i - c * g) * id, -(a * h - b * g) * id, (b * f - c * e) * id, -(a * f - c * d) * id, (a * e - b * d) * id];
}

/** 转为 manifold 的列主序 4x4 */
export function affineToMat4(m: Affine): number[] {
  return [m[0], m[1], m[2], 0, m[3], m[4], m[5], 0, m[6], m[7], m[8], 0, m[9], m[10], m[11], 1];
}

/** 可复现伪随机数（mulberry32） */
export function mulberry32(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
