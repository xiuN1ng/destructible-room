// 可破坏物体的定义：零件、关节、材质
import type { Manifold } from 'manifold-3d';
import type { Affine, Vec3 } from '../core/math';
import type { FractureRecipe } from '../fracture/core';

export type MaterialId = 'wood' | 'ceramic' | 'glass' | 'metal' | 'fabric' | 'plastic';

export interface MaterialProps {
  /** 密度 kg/m³ */
  density: number;
  friction: number;
  restitution: number;
  /** 法线计算的锐棱角（度） */
  sharpAngle: number;
}

export const MATERIALS: Record<MaterialId, MaterialProps> = {
  wood: { density: 650, friction: 0.55, restitution: 0.15, sharpAngle: 35 },
  ceramic: { density: 2300, friction: 0.5, restitution: 0.1, sharpAngle: 40 },
  glass: { density: 2500, friction: 0.4, restitution: 0.1, sharpAngle: 40 },
  metal: { density: 7800, friction: 0.45, restitution: 0.2, sharpAngle: 40 },
  fabric: { density: 160, friction: 0.8, restitution: 0.02, sharpAngle: 50 },
  plastic: { density: 1080, friction: 0.42, restitution: 0.22, sharpAngle: 38 },
};

export interface PieceDef {
  id: string;
  material: MaterialId;
  /** 物体空间里的水密实体（已登记原始 ID） */
  solid: Manifold;
  /** 物体空间 → 材质空间。木头：X 为顺纹方向 */
  toMaterial: Affine;
  /** 预碎配方；null = 不碎（金属杆） */
  recipe: FractureRecipe | null;
  /** 碎裂所需的撞击冲量（N·s） */
  breakImpulse: number;
  sharpAngle: number;
  /** 自发光（灯泡） */
  emissive?: boolean;
  /** 磨砂玻璃（灯罩）：按材质是玻璃，但渲染成半透光的乳白 */
  frosted?: boolean;
}

export interface JointDef {
  a: string;
  b: string;
  /** 物体空间里的连接点 */
  anchor: Vec3;
  breakImpulse: number;
}

export interface ObjectDef {
  id: string;
  name: string;
  pieces: PieceDef[];
  joints: JointDef[];
}
