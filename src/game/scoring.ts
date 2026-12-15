// 计分与破坏度：纯函数，方便测试
import type { SimEvent, DestructibleObject, Sim } from '../sim/sim';
import type { MaterialId } from '../objects/types';

/** 材质分值系数 */
export const MATERIAL_SCORE: Record<MaterialId, number> = {
  wood: 1.0, ceramic: 1.15, glass: 1.3, metal: 1.2, fabric: 0.85, plastic: 1.05,
};

/** 单个破坏事件的原始分值（未乘连击） */
export function eventScore(e: SimEvent): number {
  switch (e.type) {
    case 'fracture': return Math.round((14 + 4 * e.units) * MATERIAL_SCORE[e.material]);
    case 'slice': return Math.round(7 * MATERIAL_SCORE[e.material]);
    case 'joint': return 9;
    default: return 0;
  }
}

/** 连击窗口（秒）：最后一次破坏之后这么久没有新的破坏，连击清零 */
export const COMBO_WINDOW = 2.6;

/** 连击倍率：第 1 次破坏 ×1.00，之后每次 +0.04，封顶 ×2.2 */
export function comboMultiplier(combo: number): number {
  return 1 + Math.min(Math.max(combo - 1, 0), 30) * 0.04;
}

/** 事件是否算「破坏」（推进连击与计分） */
export function isBreakEvent(e: SimEvent): boolean {
  return e.type === 'fracture' || e.type === 'slice' || e.type === 'joint';
}

/**
 * 物品的破坏度 0..1：只统计可碎零件（recipe 非空），按剩余「完整零件」的体积占比算。
 * 金属这类按设计不碎的零件不计入分母，所以破坏度能到 100%。
 */
export function objectDamage(obj: DestructibleObject): number {
  let total = 0;
  for (const pp of obj.prepared.pieces) if (pp.def.recipe) total += pp.unit.volume;
  if (total <= 0) return 1;
  let intact = 0;
  for (const u of obj.units) {
    if (u.data.depth === 0 && u.piece.def.recipe) intact += u.data.volume;
  }
  return Math.max(0, Math.min(1, 1 - intact / total));
}

export const COMPLETE_EPS = 0.005;

/** 还剩几块「完整可碎零件」（depth 0 且有破碎配方；金属这类不碎的零件不计入） */
export function intactPieceCount(obj: DestructibleObject): number {
  let n = 0;
  for (const u of obj.units) if (u.data.depth === 0 && u.piece.def.recipe) n++;
  return n;
}

/** 结构是否已经散架：有零件之间的关节，而且全部断了 */
export function isDismantled(obj: DestructibleObject): boolean {
  return obj.joints.length > 0 && obj.joints.every((j) => j.broken);
}

/**
 * 物品是否算「砸碎」：
 *  - 可碎零件全碎了（体积误差 ≤ COMPLETE_EPS）；或
 *  - 只剩最后一块完整零件、且结构已经散架（关节全断）。
 * 第二种是针对「家具被砸塌」的情况：大锤的溅射（冲量 62×0.45）把桌椅其余零件全打碎、关节全打断，
 * 只留桌面板 / 椅座面（breakImpulse 16 / 10，比其余零件分到的 9.8 高）完整掉在地上。
 * 这时若还要求把那一块板也砸碎，玩家得在几百片碎块里找它，今日清单基本清不掉。
 * 单件物品（杯、瓶、盘）没有关节，仍然必须真正打碎。
 */
export function objectDestroyed(obj: DestructibleObject): boolean {
  if (objectDamage(obj) >= 1 - COMPLETE_EPS) return true;
  return intactPieceCount(obj) <= 1 && isDismantled(obj);
}

/** 整间屋子的破坏度 0..1（按可碎体积加权） */
export function roomDamage(sim: Sim): number {
  let total = 0, intact = 0;
  for (const o of sim.objects) {
    for (const pp of o.prepared.pieces) if (pp.def.recipe) total += pp.unit.volume;
    for (const u of o.units) if (u.data.depth === 0 && u.piece.def.recipe) intact += u.data.volume;
  }
  return total > 0 ? Math.max(0, Math.min(1, 1 - intact / total)) : 0;
}
