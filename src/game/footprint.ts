// 家具占地：玩家走位的碰撞盒（物品碎掉后不再挡路）
import type { Placement } from '../objects/builders';
import type { Sim } from '../sim/sim';
import type { Blocker } from '../interaction/player';

/** 每件家具的占地半宽/半深（物体空间，米） */
const FOOTPRINT: Record<string, { hx: number; hz: number }> = {
  table: { hx: 0.67, hz: 0.39 },
  desk: { hx: 0.47, hz: 0.27 },
  chair: { hx: 0.24, hz: 0.24 },
  officechair: { hx: 0.3, hz: 0.3 },
  cabinet: { hx: 0.26, hz: 0.23 },
  watercooler: { hx: 0.17, hz: 0.16 },
  whiteboard: { hx: 0.64, hz: 0.27 },
  mirror: { hx: 0.27, hz: 0.23 },
  lamp: { hx: 0.2, hz: 0.2 },
  plant: { hx: 0.18, hz: 0.18 },
};

/** 物品是否还完整（没碎、没切、关节没断） */
export function isIntact(o: Sim['objects'][number]): boolean {
  if (o.joints.some((j) => j.broken)) return false;
  return o.units.size === o.prepared.pieces.length;
}

/** 由主题摆放算出当前还在挡路的家具盒 */
export function objectBlockers(sim: Sim, placements: Placement[]): Blocker[] {
  const out: Blocker[] = [];
  for (let i = 0; i < sim.objects.length; i++) {
    const o = sim.objects[i];
    const fp = FOOTPRINT[o.def.id];
    if (!fp || !isIntact(o)) continue;
    const pl = placements[i];
    if (!pl) continue;
    const c = Math.abs(Math.cos(pl.rotationY));
    const s = Math.abs(Math.sin(pl.rotationY));
    out.push({ cx: pl.position[0], cz: pl.position[2], hx: fp.hx * c + fp.hz * s, hz: fp.hx * s + fp.hz * c });
  }
  return out;
}
