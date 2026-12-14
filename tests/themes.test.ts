import { beforeAll, describe, expect, it } from 'vitest';
import { initKernel } from '../src/geom/kernel';
import { PhysicsWorld } from '../src/physics/world';
import { Sim } from '../src/sim/sim';
import { DirectSlicer } from '../src/sim/slicer';
import { prepareObject, type PreparedObject } from '../src/sim/prepare';
import { ALL_BUILDERS } from '../src/objects/catalog';
import { roomColliders, ROOM } from '../src/room/room';
import {
  THEMES, DAILY_THEMES, checklistOf, dailyThemeId, nextThemeId, localDateStr, addDays, dayIndex, OBJECT_NAMES, dateLabel,
} from '../src/game/themes';

beforeAll(async () => { await initKernel(); });

describe('主题屋与物品目录', () => {
  it('每个主题引用的物品都有构建器与中文名；每个构建器的 id 与目录一致', () => {
    for (const [id, build] of Object.entries(ALL_BUILDERS)) {
      expect(OBJECT_NAMES[id]).toBeTruthy();
      const def = build();
      expect(def.id).toBe(id);
      expect(def.name).toBe(OBJECT_NAMES[id]);
    }
    for (const t of Object.values(THEMES)) {
      for (const p of t.placements) expect(ALL_BUILDERS[p.objectId], `${t.id} 引用了不存在的 ${p.objectId}`).toBeTruthy();
    }
    expect(THEMES.showroom.placements.length).toBeGreaterThanOrEqual(14);
    expect(THEMES.office.placements.length).toBeGreaterThanOrEqual(12);
    expect(THEMES.classroom.placements.length).toBeGreaterThanOrEqual(14);
  });

  it('摆放都在房间内、物品之间不重叠（按占地圆近似）', () => {
    for (const t of Object.values(THEMES)) {
      const spheres = t.placements.map((p, i) => {
        const xs = p.position[0], zs = p.position[2];
        expect(Math.abs(xs)).toBeLessThan(ROOM.hx);
        expect(Math.abs(zs)).toBeLessThan(ROOM.hz);
        expect(p.position[1]).toBeGreaterThanOrEqual(0);
        expect(p.position[1]).toBeLessThan(ROOM.h);
        return { i, id: p.objectId, x: xs, z: zs, y: p.position[1] };
      });
      // 同一高度层（都在地板或都在桌面）才需要做水平不重叠检查；这里只查地板层上大型物件
      const floors = spheres.filter((s) => s.y === 0);
      for (let a = 0; a < floors.length; a++) for (let b = a + 1; b < floors.length; b++) {
        const A = floors[a], B = floors[b];
        const d = Math.hypot(A.x - B.x, A.z - B.z);
        expect(d, `${t.id}: ${A.id}#${A.i} 与 ${B.id}#${B.i} 太近（${d.toFixed(2)} m）`).toBeGreaterThan(0.3);
      }
    }
  });

  it('每日轮换：确定、连续两天不同、三天一轮', () => {
    const d0 = '2026-12-15';
    const ids = [0, 1, 2, 3, 4].map((k) => dailyThemeId(addDays(d0, k)));
    expect(ids[0]).toBe(dailyThemeId(d0));
    expect(ids[0]).not.toBe(ids[1]);
    expect(ids[1]).not.toBe(ids[2]);
    expect(ids[3]).toBe(ids[0]);
    expect(DAILY_THEMES).toContain(ids[0]);
    expect(nextThemeId(d0)).toBe(ids[1]);
    expect(dayIndex('2026-12-16') - dayIndex('2026-12-15')).toBe(1);
    expect(localDateStr(new Date(2026, 11, 15))).toBe('2026-12-15');
    expect(dateLabel('2026-12-15')).toBe('12月15日 · 周二');
  });

  it('清单按物品合并计数，总数等于摆放数', () => {
    for (const t of Object.values(THEMES)) {
      const list = checklistOf(t);
      expect(list.reduce((s, e) => s + e.total, 0)).toBe(t.placements.length);
      expect(new Set(list.map((e) => e.objectId)).size).toBe(list.length);
    }
    const office = checklistOf(THEMES.office);
    expect(office.find((e) => e.objectId === 'monitor')!.total).toBe(2);
  });

  it('所有主题的物品都能预处理、摆好后能静止、没有穿地或飞出去', async () => {
    const slicer = new DirectSlicer();
    const cache = new Map<string, PreparedObject>();
    const prep = async (id: string): Promise<PreparedObject> => {
      let p = cache.get(id);
      if (!p) { p = await prepareObject(ALL_BUILDERS[id](), slicer, 7); cache.set(id, p); }
      return p;
    };
    for (const theme of Object.values(THEMES)) {
      const world = await PhysicsWorld.create();
      for (const c of roomColliders()) world.addStaticBox(c.center, c.half);
      const sim = new Sim(world, slicer);
      const t0 = Date.now();
      for (const pl of theme.placements) sim.addObject(await prep(pl.objectId), pl);
      for (let i = 0; i < 150; i++) { sim.step(); await Promise.resolve(); }
      const info = sim.objects.map((o) => {
        let low = Infinity;
        const p: [number, number, number] = [0, 0, 0], q: [number, number, number, number] = [0, 0, 0, 1];
        for (const u of o.units) {
          sim.unitTransform(u, p, q);
          const [x, y, z, w] = q;
          const h = u.data.hull;
          for (let k = 0; k < h.length; k += 3) {
            // 凸包点的世界 y（四元数旋转，与 sim.test 的 minVertexY 一致）
            const hx = h[k], hy = h[k + 1], hz = h[k + 2];
            const tx = 2 * (y * hz - z * hy), ty = 2 * (z * hx - x * hz), tz = 2 * (x * hy - y * hx);
            low = Math.min(low, p[1] + hy + w * ty + (z * tx - x * tz));
          }
        }
        return { id: o.def.id, pos: o.bodies.size ? [...o.bodies][0].pos : null, low };
      });
      for (const o of info) {
        expect(o.low, `${theme.id}:${o.id} 顶点低于地面`).toBeGreaterThan(-0.08);
        expect(Math.abs(o.pos![0])).toBeLessThan(ROOM.hx + 0.1);
        expect(Math.abs(o.pos![2])).toBeLessThan(ROOM.hz + 0.1);
      }
      // 2.5 秒后应该基本都安静下来
      let active = world.numActiveBodies();
      if (active > 0) {
        for (let i = 0; i < 240 && active > 0; i++) { sim.step(); active = world.numActiveBodies(); }
      }
      console.log(`${theme.id}: ${sim.objects.length} 件, ${sim.units.size} 单元, ${sim.bodies.size} 刚体, 预处理+落稳 ${Date.now() - t0}ms, 剩余活动刚体 ${active}`);
      expect(active, `${theme.id} 摆放后 6 秒仍有 ${active} 个刚体在动（可能互相穿插）`).toBeLessThanOrEqual(2);
      sim.dispose();
    }
  }, 240000);
});
