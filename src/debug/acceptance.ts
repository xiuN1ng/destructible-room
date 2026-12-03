// 验收用的检查与压力场景（无头浏览器里由 tools/acceptance.py 调用）
import type * as THREE from 'three/webgpu';
import type { Sim, SimBody } from '../sim/sim';
import type { Quat } from '../physics/world';
import { mulberry32, quatRotate, type Vec3 } from '../core/math';

function fnv(h: number, bytes: Uint8Array): number {
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function hashArray(h: number, a: ArrayLike<number> | null | undefined): number {
  if (!a) return h;
  const bytes = new Uint8Array(new Float32Array(Array.from(a)).buffer);
  return fnv(h, bytes);
}

/** 房间渲染网格的指纹：顶点数据、索引、世界矩阵 */
export function roomSignature(group: THREE.Object3D): string {
  let h = 2166136261;
  group.updateMatrixWorld(true);
  group.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const g = m.geometry;
    h = hashArray(h, g.attributes.position?.array);
    h = hashArray(h, g.attributes.normal?.array);
    h = hashArray(h, g.attributes.uv1?.array);
    h = hashArray(h, g.index?.array);
    h = hashArray(h, m.matrixWorld.elements);
  });
  return h.toString(16);
}

export interface ObjectReport {
  id: string;
  units: number;
  /** 仍然完整的零件数（金属件按设计不碎） */
  intact: number;
  /** 运行时切割产生的碎片数 */
  runtime: number;
  /** 运行时碎片的新断面到撞击点的最近距离（生成瞬间） */
  innerNear: number;
  volume: number;
  initialVolume: number;
  bodies: number;
  joints: number;
  jointsBroken: number;
}

export function acceptanceReport(sim: Sim, room: THREE.Object3D): Record<string, unknown> {
  const p: Vec3 = [0, 0, 0], q: Quat = [0, 0, 0, 1];
  let lowest = Infinity;
  let worstUnit: Record<string, unknown> | null = null;
  const objects: ObjectReport[] = sim.objects.map((o) => {
    let volume = 0, intact = 0, runtime = 0, innerNear = Infinity;
    for (const u of o.units) {
      volume += u.data.volume;
      if (u.data.depth === 0) intact++;
      if (u.data.runtime) { runtime++; innerNear = Math.min(innerNear, u.innerNear); }
      sim.unitTransform(u, p, q);
      const h = u.data.hull;
      let low = Infinity;
      for (let i = 0; i < h.length; i += 3) {
        low = Math.min(low, p[1] + quatRotate(q, [h[i], h[i + 1], h[i + 2]])[1]);
      }
      if (low < lowest) {
        lowest = low;
        worstUnit = {
          id: u.id, object: o.def.id, piece: u.piece.def.id, material: u.data.material, depth: u.data.depth,
          volumeCm3: +(u.data.volume * 1e6).toFixed(2), massG: +(u.data.mass * 1000).toFixed(1),
          active: u.body?.active ?? false, pos: p.map((x) => +x.toFixed(3)),
        };
      }
    }
    return {
      id: o.def.id, units: o.units.size, intact, runtime, innerNear,
      volume, initialVolume: o.prepared.totalVolume, bodies: o.bodies.size,
      joints: o.joints.length, jointsBroken: o.joints.filter((j) => j.broken).length,
    };
  });
  const roomBodies = sim.world.staticBodies.map((id) => {
    const bp: Vec3 = [0, 0, 0], bq: Quat = [0, 0, 0, 1];
    sim.world.readTransform(id, bp, bq);
    return [...bp, ...bq];
  });
  return {
    objects, lowest, worstUnit, active: sim.world.numActiveBodies(), bodies: sim.bodies.size, units: sim.units.size,
    room: roomSignature(room), roomBodies, stats: { ...sim.stats },
  };
}

export interface AbuseResult {
  restAt: number;
  sleepAt: number;
  settled: boolean;
  /** 繁忙阶段平均每步耗时（ms，含同步与等待切割结果） */
  busyStepMs: number;
}

/**
 * 压力场景：随机高速撞击 + 逐件砸碎 + 等静止。
 * 1) rounds 次：随机挑一个刚体，以 8 到 14 m/s 甩向随机方向（撞墙、撞地、撞别的物体）
 * 2) 还有完整的非金属零件就继续砸（20 m/s），直到全部碎掉
 * 3) 等所有刚体静止，记录从静止到全部休眠的时间
 */
export async function runAbuse(sim: Sim, step: (n: number) => Promise<void>, rounds: number, seed = 2026): Promise<AbuseResult> {
  const rnd = mulberry32(seed);
  const dir = (): Vec3 => {
    const u = rnd() * 2 - 1, a = rnd() * Math.PI * 2, s = Math.sqrt(1 - u * u);
    return [s * Math.cos(a), u, s * Math.sin(a)];
  };
  const spin = (): Vec3 => [rnd() * 10 - 5, rnd() * 10 - 5, rnd() * 10 - 5];
  const throwBody = (b: SimBody, speed: number): void => {
    const d = dir();
    sim.world.setVelocity(b.id, [d[0] * speed, d[1] * speed, d[2] * speed], spin());
  };
  let busy = 0, busySteps = 0;
  const timed = async (n: number): Promise<void> => {
    const t0 = performance.now();
    await step(n);
    busy += performance.now() - t0;
    busySteps += n;
  };

  for (let i = 0; i < rounds; i++) {
    const bs = [...sim.bodies.values()];
    if (!bs.length) break;
    throwBody(bs[Math.floor(rnd() * bs.length)], 8 + rnd() * 6);
    await timed(6);
  }
  for (let round = 0; round < 12; round++) {
    const intact = [...sim.units.values()].filter((u) => u.data.depth === 0 && Number.isFinite(u.data.breakImpulse));
    if (!intact.length) break;
    for (const u of intact) if (u.body) throwBody(u.body, 20);
    await timed(45);
  }

  const v: Vec3 = [0, 0, 0], w: Vec3 = [0, 0, 0];
  let restAt = -1, sleepAt = -1;
  for (let i = 0; i < 60 * 40; i++) {
    await step(1);
    if (sim.stats.pending > 0) { restAt = -1; continue; }
    if (sim.world.numActiveBodies() === 0) { sleepAt = sim.time; if (restAt < 0) restAt = sim.time; break; }
    let maxV = 0;
    for (const b of sim.bodies.values()) {
      sim.world.readVelocity(b.id, v, w);
      maxV = Math.max(maxV, Math.hypot(v[0], v[1], v[2]));
    }
    restAt = maxV < 0.05 ? (restAt < 0 ? sim.time : restAt) : -1;
  }
  return { restAt, sleepAt, settled: sleepAt >= 0, busyStepMs: busySteps ? busy / busySteps : 0 };
}
