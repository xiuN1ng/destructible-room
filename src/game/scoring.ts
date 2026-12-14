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

/** 整间屋子的破坏度 0..1（按可碎体积加权） */
export function roomDamage(sim: Sim): number {
  let total = 0, intact = 0;
  for (const o of sim.objects) {
    for (const pp of o.prepared.pieces) if (pp.def.recipe) total += pp.unit.volume;
    for (const u of o.units) if (u.data.depth === 0 && u.piece.def.recipe) intact += u.data.volume;
  }
  return total > 0 ? Math.max(0, Math.min(1, 1 - intact / total)) : 0;
}
