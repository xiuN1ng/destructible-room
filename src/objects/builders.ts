// 5 件样板物品：全部由参数化水密图元拼成
import type { Manifold } from 'manifold-3d';
import { roundedBox, lathe, cylinder, sphere, translate } from '../geom/primitives';
import { affineFromBasis, affineMul, affineTranslation, type Affine, type Vec3 } from '../core/math';
import { MATERIALS, type JointDef, type MaterialId, type ObjectDef, type PieceDef } from './types';
import type { FractureRecipe } from '../fracture/core';

/** 让物体空间的 axis 轴成为材质空间的 X（木纹方向），再平移 offset */
export function grainFrame(axis: 'x' | 'y' | 'z', offset: Vec3): Affine {
  const rot = axis === 'x' ? affineFromBasis([1, 0, 0], [0, 1, 0], [0, 0, 1])
    : axis === 'y' ? affineFromBasis([0, 1, 0], [-1, 0, 0], [0, 0, 1])
      : affineFromBasis([0, 0, 1], [0, 1, 0], [-1, 0, 0]);
  return affineMul(affineTranslation(offset), rot);
}

export const IDENTITY: Affine = affineFromBasis([1, 0, 0], [0, 1, 0], [0, 0, 1]);

export interface PieceOpts {
  toMaterial?: Affine;
  recipe?: FractureRecipe | null;
  breakImpulse: number;
  emissive?: boolean;
  frosted?: boolean;
}

export function piece(id: string, material: MaterialId, solid: Manifold, opts: PieceOpts): PieceDef {
  const orig = solid.asOriginal();
  solid.delete();
  return {
    id, material, solid: orig,
    toMaterial: opts.toMaterial ?? IDENTITY,
    recipe: opts.recipe === undefined ? null : opts.recipe,
    breakImpulse: opts.breakImpulse,
    sharpAngle: MATERIALS[material].sharpAngle,
    emissive: opts.emissive,
    frosted: opts.frosted,
  };
}

/** 木头预碎：顺纹方向拉长（碎片沿木纹劈裂），但不过分细长 */
export const wood = (count: number): FractureRecipe => ({ count, anisotropy: [0.45, 1, 1] });

/** 餐桌：桌面 + 4 条腿 + 4 根望板 */
export function buildTable(): ObjectDef {
  const W = 1.3, D = 0.75, H = 0.74, T = 0.04;
  const legH = H - T;
  const lx = W / 2 - 0.07, lz = D / 2 - 0.07;
  const pieces: PieceDef[] = [];
  const joints: JointDef[] = [];
  pieces.push(piece('top', 'wood', translate(roundedBox(W, T, D, 0.008, 4), [0, H - T / 2, 0]), {
    toMaterial: grainFrame('x', [0, -0.32, 0.11]), recipe: wood(18), breakImpulse: 22,
  }));
  let n = 0;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const id = 'leg' + n++;
    pieces.push(piece(id, 'wood', translate(roundedBox(0.06, legH, 0.06, 0.006, 3), [sx * lx, legH / 2, sz * lz]), {
      toMaterial: grainFrame('y', [0, 0.02, 0.015]), recipe: wood(3), breakImpulse: 14,
    }));
    joints.push({ a: 'top', b: id, anchor: [sx * lx, legH, sz * lz], breakImpulse: 12 });
  }
  n = 0;
  for (const sz of [-1, 1]) {
    const id = 'railL' + n++;
    pieces.push(piece(id, 'wood', translate(roundedBox(W - 0.2, 0.09, 0.022, 0.004, 3), [0, legH - 0.045, sz * lz]), {
      toMaterial: grainFrame('x', [0, -0.2, 0.3]), recipe: wood(3), breakImpulse: 9,
    }));
    joints.push({ a: 'top', b: id, anchor: [0, legH, sz * lz], breakImpulse: 8 });
  }
  for (const sx of [-1, 1]) {
    const id = 'railS' + n++;
    pieces.push(piece(id, 'wood', translate(roundedBox(0.022, 0.09, D - 0.2, 0.004, 3), [sx * lx, legH - 0.045, 0]), {
      toMaterial: grainFrame('z', [0, 0.25, -0.2]), recipe: wood(3), breakImpulse: 9,
    }));
    joints.push({ a: 'top', b: id, anchor: [sx * lx, legH, 0], breakImpulse: 8 });
  }
  return { id: 'table', name: '餐桌', pieces, joints };
}

/** 椅子：座面、布艺坐垫、两条前腿、两条后立柱、两根靠背横档 */
export function buildChair(): ObjectDef {
  const seatH = 0.45, seatT = 0.035, under = seatH - seatT;
  const pieces: PieceDef[] = [];
  const joints: JointDef[] = [];
  pieces.push(piece('seat', 'wood', translate(roundedBox(0.42, seatT, 0.42, 0.012, 4), [0, seatH - seatT / 2, 0]), {
    toMaterial: grainFrame('z', [0, -0.18, 0.06]), recipe: wood(8), breakImpulse: 10,
  }));
  pieces.push(piece('cushion', 'fabric', translate(roundedBox(0.37, 0.05, 0.37, 0.022, 5), [0, seatH + 0.025, 0]), {
    recipe: { count: 6 }, breakImpulse: 3,
  }));
  joints.push({ a: 'seat', b: 'cushion', anchor: [0, seatH, 0], breakImpulse: 2.5 });
  for (const sx of [-1, 1]) {
    const side = sx < 0 ? 'L' : 'R';
    const leg = 'fleg' + side;
    pieces.push(piece(leg, 'wood', translate(roundedBox(0.04, under, 0.04, 0.005, 3), [sx * 0.18, under / 2, 0.18]), {
      toMaterial: grainFrame('y', [0, 0.01, 0.02]), recipe: wood(2), breakImpulse: 7,
    }));
    joints.push({ a: 'seat', b: leg, anchor: [sx * 0.18, under, 0.18], breakImpulse: 7 });
    const post = 'bpost' + side;
    pieces.push(piece(post, 'wood', translate(roundedBox(0.04, 0.95, 0.04, 0.005, 3), [sx * 0.18, 0.475, -0.18]), {
      toMaterial: grainFrame('y', [0, -0.015, 0.01]), recipe: wood(3), breakImpulse: 7,
    }));
    joints.push({ a: 'seat', b: post, anchor: [sx * 0.18, under, -0.18], breakImpulse: 7 });
  }
  let n = 0;
  for (const y of [0.7, 0.86]) {
    const slat = 'slat' + n++;
    pieces.push(piece(slat, 'wood', translate(roundedBox(0.32, 0.075, 0.02, 0.005, 3), [0, y, -0.18]), {
      toMaterial: grainFrame('x', [0, 0.1, 0.2]), recipe: wood(2), breakImpulse: 5,
    }));
    joints.push({ a: 'bpostL', b: slat, anchor: [-0.16, y, -0.18], breakImpulse: 5 });
    joints.push({ a: 'bpostR', b: slat, anchor: [0.16, y, -0.18], breakImpulse: 5 });
  }
  return { id: 'chair', name: '椅子', pieces, joints };
}

/** 陶瓷花瓶：薄壁旋转体 */
export function buildVase(): ObjectDef {
  const outer: [number, number][] = [[0, 0], [0.045, 0], [0.06, 0.02], [0.085, 0.1], [0.075, 0.18], [0.04, 0.24], [0.045, 0.28]];
  const inner: [number, number][] = [[0.038, 0.28], [0.033, 0.24], [0.068, 0.18], [0.078, 0.1], [0.053, 0.025], [0, 0.012]];
  return {
    id: 'vase', name: '陶瓷花瓶',
    pieces: [piece('body', 'ceramic', lathe([...outer, ...inner], 48), { recipe: { count: 28 }, breakImpulse: 2.2 })],
    joints: [],
  };
}

/** 玻璃杯：厚底薄壁旋转体 */
export function buildGlass(): ObjectDef {
  const profile: [number, number][] = [[0, 0], [0.034, 0], [0.036, 0.003], [0.041, 0.105], [0.0385, 0.105], [0.0335, 0.012], [0, 0.011]];
  return {
    id: 'glass', name: '玻璃杯',
    pieces: [piece('body', 'glass', lathe(profile, 40), { recipe: { count: 22 }, breakImpulse: 0.55 })],
    joints: [],
  };
}

/** 落地灯：金属底座、两节灯杆、玻璃灯罩、灯泡。金属不碎，只断关节 */
export function buildLamp(): ObjectDef {
  const pieces: PieceDef[] = [];
  const y0 = 0.026, y1 = 0.806, y2 = 1.406;
  pieces.push(piece('base', 'metal', lathe([[0, 0], [0.14, 0], [0.14, 0.016], [0.128, 0.026], [0, 0.026]], 48), { breakImpulse: Infinity }));
  pieces.push(piece('pole1', 'metal', translate(cylinder(0.011, 0.011, y1 - y0, 20), [0, (y0 + y1) / 2, 0]), { breakImpulse: Infinity }));
  pieces.push(piece('pole2', 'metal', translate(cylinder(0.009, 0.009, y2 - y1, 20), [0, (y1 + y2) / 2, 0]), { breakImpulse: Infinity }));
  pieces.push(piece('shade', 'glass', lathe([[0.19, 1.28], [0.125, 1.52], [0.122, 1.52], [0.187, 1.28]], 48), { recipe: { count: 12 }, breakImpulse: 0.7, frosted: true }));
  pieces.push(piece('bulb', 'glass', translate(sphere(0.032, 20), [0, 1.4, 0]), { recipe: { count: 4 }, breakImpulse: 0.25, emissive: true }));
  const joints: JointDef[] = [
    { a: 'base', b: 'pole1', anchor: [0, y0, 0], breakImpulse: 5 },
    { a: 'pole1', b: 'pole2', anchor: [0, y1, 0], breakImpulse: 4 },
    { a: 'pole2', b: 'shade', anchor: [0, 1.3, 0], breakImpulse: 3 },
    { a: 'shade', b: 'bulb', anchor: [0, 1.4, 0], breakImpulse: 1 },
  ];
  return { id: 'lamp', name: '落地灯', pieces, joints };
}

export const BUILDERS: Record<string, () => ObjectDef> = {
  table: buildTable, chair: buildChair, vase: buildVase, glass: buildGlass, lamp: buildLamp,
};

export interface Placement { objectId: string; position: Vec3; rotationY: number }

/** 样板间里的摆放（房间坐标：地板 y=0，窗在 -Z 墙） */
export const SAMPLE_PLACEMENTS: Placement[] = [
  { objectId: 'table', position: [-0.35, 0, -0.25], rotationY: 0.1 },
  { objectId: 'chair', position: [0.62, 0, 0.45], rotationY: -2.25 },
  { objectId: 'vase', position: [-0.62, 0.74, -0.4], rotationY: 0.4 },
  { objectId: 'glass', position: [-0.05, 0.74, -0.05], rotationY: 0 },
  { objectId: 'lamp', position: [1.35, 0, -1.75], rotationY: 0 },
];
