import { beforeAll, describe, expect, it } from 'vitest';
import { initKernel } from '../src/geom/kernel';
import { PhysicsWorld } from '../src/physics/world';
import { Sim } from '../src/sim/sim';
import { DirectSlicer } from '../src/sim/slicer';
import { prepareObject } from '../src/sim/prepare';
import { BUILDERS, SAMPLE_PLACEMENTS } from '../src/objects/builders';
import { roomColliders } from '../src/room/room';
import { norm, sub, type Vec3 } from '../src/core/math';

beforeAll(async () => { await initKernel(); });

async function makeSim() {
  const world = await PhysicsWorld.create();
  for (const c of roomColliders()) world.addStaticBox(c.center, c.half);
  const sim = new Sim(world, new DirectSlicer());
  const prepared: Awaited<ReturnType<typeof prepareObject>>[] = [];
  for (const p of SAMPLE_PLACEMENTS) prepared.push(await prepareObject(BUILDERS[p.objectId](), new DirectSlicer(), 7));
  const objects = SAMPLE_PLACEMENTS.map((p, i) => sim.addObject(prepared[i], p));
  return { sim, world, objects };
}

/** 推进若干秒；每个物理步后让出微任务，让同步切割的结果落地 */
async function run(sim: Sim, seconds: number): Promise<void> {
  const steps = Math.round(seconds * 60);
  for (let i = 0; i < steps; i++) {
    sim.step();
    await Promise.resolve();
    await Promise.resolve();
  }
}

function volumeOf(sim: Sim, objectId: string): number {
  let v = 0;
  for (const u of sim.units.values()) if (u.object.def.id === objectId) v += u.data.volume;
  return v;
}

function throwObject(sim: Sim, objectId: string, v: Vec3, w: Vec3 = [0, 0, 0]): void {
  for (const b of sim.bodies.values()) if (b.object.def.id === objectId) sim.world.setVelocity(b.id, v, w);
}

function minVertexY(sim: Sim): number {
  let low = Infinity;
  const p: Vec3 = [0, 0, 0], q: [number, number, number, number] = [0, 0, 0, 1];
  for (const u of sim.units.values()) {
    sim.unitTransform(u, p, q);
    const h = u.data.hull;
    for (let i = 0; i < h.length; i += 3) {
      // 凸包点的世界 y：p.y + (q · h).y
      const [x, y, z, s] = q;
      const hx = h[i], hy = h[i + 1], hz = h[i + 2];
      const tx = 2 * (y * hz - z * hy), ty = 2 * (z * hx - x * hz), tz = 2 * (x * hy - y * hx);
      low = Math.min(low, p[1] + hy + s * ty + (z * tx - x * tz));
    }
  }
  return low;
}

describe('破坏模拟', () => {
  it('摆放后静止：物体各自停在原位并休眠', async () => {
    const { sim } = await makeSim();
    await run(sim, 3);
    const active = sim.world.numActiveBodies();
    expect(active).toBe(0);
    const table = [...sim.bodies.values()].find((b) => b.object.def.id === 'table')!;
    expect(table.pos[1]).toBeGreaterThan(0.55);
    expect(table.pos[1]).toBeLessThan(0.75);
    const vase = [...sim.bodies.values()].find((b) => b.object.def.id === 'vase')!;
    expect(vase.pos[1]).toBeGreaterThan(0.8);
    console.log(`静止: ${sim.bodies.size} 个刚体, ${sim.units.size} 个单元, 全部休眠`);
    sim.dispose();
  });

  it('射线拾取：指向花瓶的射线命中花瓶，指向地板的射线不命中', async () => {
    const { sim } = await makeSim();
    await run(sim, 0.5);
    const vase = [...sim.bodies.values()].find((b) => b.object.def.id === 'vase')!;
    const origin: Vec3 = [vase.pos[0], vase.pos[1] + 0.3, vase.pos[2] + 2.0];
    const hit = sim.pick(origin, norm(sub(vase.pos, origin)), 10);
    expect(hit).not.toBeNull();
    expect(hit!.body.object.def.id).toBe('vase');
    expect(Math.hypot(...sub(hit!.point, vase.pos))).toBeLessThan(0.2);
    expect(sim.pick([1.8, 1.0, 2.0], [0, -1, 0], 5)).toBeNull();
    sim.dispose();
  });

  it('花瓶砸地：碎裂、体积守恒、撞击点处有运行时切出的断面', async () => {
    const { sim } = await makeSim();
    await run(sim, 1);
    const v0 = volumeOf(sim, 'vase');
    sim.events = [];
    throwObject(sim, 'vase', [1.5, 1.0, 2.5], [3, 1, 2]);
    await run(sim, 1.5);
    const intact = [...sim.units.values()].filter((u) => u.object.def.id === 'vase' && u.data.depth === 0);
    expect(intact.length).toBe(0);
    const pieces = [...sim.units.values()].filter((u) => u.object.def.id === 'vase');
    const v1 = volumeOf(sim, 'vase');
    expect(Math.abs(v1 / v0 - 1)).toBeLessThan(0.02);
    const frac = sim.events.find((e) => e.type === 'fracture' && e.objectId === 'vase');
    expect(frac).toBeDefined();
    const runtime = pieces.filter((u) => u.data.runtime);
    expect(runtime.length).toBeGreaterThan(0);
    // 撞击点 15 cm 内存在运行时新切出的断面
    const near = runtime.filter((u) => u.spawnPoint && Math.hypot(u.spawnPoint[0] - frac!.position[0], u.spawnPoint[1] - frac!.position[1], u.spawnPoint[2] - frac!.position[2]) < 0.15);
    expect(near.length).toBeGreaterThan(0);
    const innerNear = Math.min(...near.map((u) => u.innerNear));
    expect(innerNear).toBeLessThan(0.15);
    console.log(`花瓶: 体积 ${(v0 * 1e6).toFixed(1)} → ${(v1 * 1e6).toFixed(1)} cm³, 碎片 ${pieces.length} 块（其中运行时切割 ${runtime.length} 块）, 断面离撞击点最近 ${(innerNear * 100).toFixed(1)} cm, 撞击点 (${frac!.position.map((x) => x.toFixed(2)).join(', ')})`);
    sim.dispose();
  });

  it('桌子摔出去：关节断裂、零件分离', async () => {
    const { sim } = await makeSim();
    await run(sim, 1);
    throwObject(sim, 'table', [3.5, 3.0, 0.5], [2, 0, 3]);
    await run(sim, 3);
    const table = sim.objects.find((o) => o.def.id === 'table')!;
    const broken = table.joints.filter((j) => j.broken).length;
    expect(broken).toBeGreaterThan(0);
    expect(table.bodies.size).toBeGreaterThan(1);
    console.log(`桌子: 关节断 ${broken}/${table.joints.length}, 刚体 ${table.bodies.size} 个, 单元 ${table.units.size} 个`);
    sim.dispose();
  });

  it('全部砸碎后：体积守恒、没有碎片穿透地面、静止后 2 秒内全部休眠、房间刚体不变', async () => {
    const { sim, world } = await makeSim();
    await run(sim, 1);
    const staticBefore = world.staticBodies.length;
    const roomState = world.staticBodies.map((id) => {
      const p: Vec3 = [0, 0, 0], q: [number, number, number, number] = [0, 0, 0, 1];
      world.readTransform(id, p, q);
      return [...p, ...q];
    });
    // 先各自甩一次，再把还完整的非金属零件逐轮砸碎（金属件按设计不碎，只断关节）
    throwObject(sim, 'vase', [-3, 2, -2], [4, 2, 1]);
    throwObject(sim, 'glass', [2, 3, -3], [0, 5, 2]);
    throwObject(sim, 'chair', [-3, 4, 2], [3, 1, 4]);
    throwObject(sim, 'table', [4, 4, -1], [1, 2, 3]);
    throwObject(sim, 'lamp', [-4, 3, 3], [2, 3, 1]);
    await run(sim, 1.5);
    let seed = 99;
    const rnd = (): number => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    for (let round = 0; round < 12; round++) {
      const intact = [...sim.units.values()].filter((u) => u.data.depth === 0 && Number.isFinite(u.data.breakImpulse));
      if (!intact.length) break;
      for (const u of intact) {
        if (!u.body) continue;
        const a = rnd() * Math.PI * 2, up = rnd() * 2 - 1, s = Math.sqrt(1 - up * up);
        world.setVelocity(u.body.id, [s * Math.cos(a) * 20, up * 20, s * Math.sin(a) * 20], [rnd() * 10 - 5, rnd() * 10 - 5, rnd() * 10 - 5]);
      }
      await run(sim, 0.75);
    }
    // 等静止，记录「静止」到「全部休眠」的时间
    const v: Vec3 = [0, 0, 0], w: Vec3 = [0, 0, 0];
    let restAt = -1, sleepAt = -1;
    for (let i = 0; i < 60 * 40; i++) {
      await run(sim, 1 / 60);
      if (sim.stats.pending > 0) { restAt = -1; continue; }
      if (world.numActiveBodies() === 0) { sleepAt = sim.time; if (restAt < 0) restAt = sim.time; break; }
      let maxV = 0;
      for (const b of sim.bodies.values()) {
        world.readVelocity(b.id, v, w);
        maxV = Math.max(maxV, Math.hypot(v[0], v[1], v[2]));
      }
      restAt = maxV < 0.05 ? (restAt < 0 ? sim.time : restAt) : -1;
    }
    expect(sim.stats.pending).toBe(0);
    expect(sleepAt).toBeGreaterThan(0);
    expect(sleepAt - restAt).toBeLessThanOrEqual(2);
    const low = minVertexY(sim);
    expect(low).toBeGreaterThan(-0.005);
    // 每件物品：体积守恒、已经散成多个刚体、关节全断；非金属零件全部碎掉
    for (const o of sim.objects) {
      const units = [...o.units];
      const vol = units.reduce((s, u) => s + u.data.volume, 0);
      expect(Math.abs(vol / o.prepared.totalVolume - 1)).toBeLessThan(0.02);
      expect(o.bodies.size).toBeGreaterThan(1);
      expect(o.joints.every((j) => j.broken)).toBe(true);
      if (o.def.id !== 'lamp') expect(units.every((u) => u.data.depth > 0)).toBe(true);
    }
    // 房间：静态刚体数量与变换逐项不变
    expect(world.staticBodies.length).toBe(staticBefore);
    world.staticBodies.forEach((id, i) => {
      const p: Vec3 = [0, 0, 0], q: [number, number, number, number] = [0, 0, 0, 1];
      world.readTransform(id, p, q);
      expect([...p, ...q]).toEqual(roomState[i]);
      expect(world.isActive(id)).toBe(false);
    });
    console.log(`全碎: ${sim.bodies.size} 个刚体, ${sim.units.size} 个单元, 预碎 ${sim.stats.fractures} 次, 运行时切割 ${sim.stats.slices} 次, 关节断 ${sim.stats.joints} 个, 最低碎片顶点 y=${(low * 1000).toFixed(2)} mm, 静止后 ${(sleepAt - restAt).toFixed(2)}s 全部休眠`);
    sim.dispose();
  }, 300000);

  it('道具挥击：铁锤砸中花瓶，在挥击点碎裂、发出 hit 与 fracture 事件、体积守恒', async () => {
    const { sim } = await makeSim();
    await run(sim, 1.5);
    expect(sim.world.numActiveBodies()).toBe(0); // 受击前是睡眠状态
    const vase = [...sim.bodies.values()].find((b) => b.object.def.id === 'vase')!;
    const origin: Vec3 = [vase.pos[0], vase.pos[1] + 0.25, vase.pos[2] + 2.0];
    const dir = norm(sub([vase.pos[0], vase.pos[1], vase.pos[2]], origin));
    const hit = sim.pick(origin, dir, 10)!;
    expect(hit.body.object.def.id).toBe('vase');
    sim.events = [];
    const v0 = volumeOf(sim, 'vase');
    const r = sim.strike(hit.body, hit.point, dir, 26);
    expect(r.fractured).toBeGreaterThanOrEqual(1);
    const hitEv = sim.events.find((e) => e.type === 'hit');
    const fracEv = sim.events.find((e) => e.type === 'fracture');
    expect(hitEv).toBeDefined();
    expect(fracEv).toBeDefined();
    expect(hitEv!.position).toEqual(hit.point);
    // 断面切在挥击点：fracture 事件的位置就是挥击点
    expect(fracEv!.position[0]).toBeCloseTo(hit.point[0], 5);
    expect(fracEv!.position[1]).toBeCloseTo(hit.point[1], 5);
    const intact = [...sim.units.values()].filter((u) => u.object.def.id === 'vase' && u.data.depth === 0);
    expect(intact.length).toBe(0);
    await run(sim, 1.5);
    expect(sim.stats.pending).toBe(0);
    expect(Math.abs(volumeOf(sim, 'vase') / v0 - 1)).toBeLessThan(0.02);
    // 碎片带着受击方向的速度飞出去
    const moved = [...sim.units.values()].filter((u) => u.object.def.id === 'vase' && u.body).reduce((m, u) => Math.max(m, Math.hypot(...u.body!.pos.map((x, i) => x - vase.pos[i]))), 0);
    expect(moved).toBeGreaterThan(0.05);
    console.log(`挥击: 碎裂 ${r.fractured} 件, 切割排队 ${r.slicing}, 碎片最远飞 ${(moved * 100).toFixed(1)} cm`);
    sim.dispose();
  });

  it('挥击不破：冲量不够只推一下，不产生碎裂事件；撞击事件仍会发出', async () => {
    const { sim } = await makeSim();
    await run(sim, 1.5);
    const table = [...sim.bodies.values()].find((b) => b.object.def.id === 'table')!;
    const origin: Vec3 = [table.pos[0], 0.74, table.pos[2] + 1.5];
    const dir: Vec3 = [0, -1, 0];
    const hit = sim.pick([table.pos[0], 0.74, table.pos[2] + 0.3], dir, 1)!;
    expect(hit.body.object.def.id).toBe('table');
    sim.events = [];
    const r = sim.strike(hit.body, hit.point, dir, 2); // 远小于桌面的 22
    expect(r.fractured).toBe(0);
    expect(sim.events.filter((e) => e.type === 'fracture')).toHaveLength(0);
    expect(sim.events.some((e) => e.type === 'hit')).toBe(true);
    await run(sim, 1);
    expect([...sim.units.values()].every((u) => u.object.def.id !== 'table' || u.data.depth === 0)).toBe(true);
    void origin;
    sim.dispose();
  });

  it('clearObjects 后重新摆放：恢复初始单元数，能再次静止休眠', async () => {
    const { sim } = await makeSim();
    await run(sim, 1);
    const units0 = sim.units.size;
    const bodies0 = sim.bodies.size;
    throwObject(sim, 'vase', [-3, 2, -2], [4, 2, 1]);
    throwObject(sim, 'glass', [2, 3, -3], [0, 5, 2]);
    await run(sim, 1.5);
    expect(sim.units.size).toBeGreaterThan(units0);
    const prepared = sim.objects.map((o) => o.prepared);
    sim.clearObjects();
    expect(sim.units.size).toBe(0);
    expect(sim.bodies.size).toBe(0);
    expect(sim.objects.length).toBe(0);
    for (let i = 0; i < SAMPLE_PLACEMENTS.length; i++) sim.addObject(prepared[i], SAMPLE_PLACEMENTS[i]);
    expect(sim.units.size).toBe(units0);
    expect(sim.bodies.size).toBe(bodies0);
    await run(sim, 3);
    expect(sim.world.numActiveBodies()).toBe(0);
    // 复位后挥击依然生效（形状与刚体都是新建的）
    const vase = [...sim.bodies.values()].find((b) => b.object.def.id === 'vase')!;
    const hit = sim.pick([vase.pos[0], vase.pos[1] + 0.2, vase.pos[2] + 2], [0, -0.05, -1] as Vec3, 10) ?? sim.pick([vase.pos[0], vase.pos[1], vase.pos[2] + 2], [0, 0, -1], 10)!;
    expect(hit).not.toBeNull();
    const r = sim.strike(hit.body, hit.point, [0, 0, -1], 26);
    expect(r.fractured).toBeGreaterThanOrEqual(1);
    sim.dispose();
  });
});
