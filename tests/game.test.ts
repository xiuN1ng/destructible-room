import { beforeAll, describe, expect, it } from 'vitest';
import { initKernel } from '../src/geom/kernel';
import { PhysicsWorld } from '../src/physics/world';
import { Sim } from '../src/sim/sim';
import { DirectSlicer } from '../src/sim/slicer';
import { prepareObject, type PreparedObject } from '../src/sim/prepare';
import { ALL_BUILDERS } from '../src/objects/catalog';
import { roomColliders } from '../src/room/room';
import { THEMES } from '../src/game/themes';
import { AudioEngine } from '../src/audio/audio';
import { Game } from '../src/game/game';
import { TOOLS, nextUnlock } from '../src/game/tools';
import { objectDamage, objectDestroyed, isDismantled, intactPieceCount } from '../src/game/scoring';
import type { Vec3 } from '../src/core/math';

beforeAll(async () => { await initKernel(); });

const slicer = new DirectSlicer();
const cache = new Map<string, PreparedObject>();

async function prep(id: string): Promise<PreparedObject> {
  let p = cache.get(id);
  if (!p) { p = await prepareObject(ALL_BUILDERS[id](), slicer, 7); cache.set(id, p); }
  return p;
}

async function makeGame(themeId: string, lifetime = 0) {
  const world = await PhysicsWorld.create();
  for (const c of roomColliders()) world.addStaticBox(c.center, c.half);
  const sim = new Sim(world, slicer);
  const theme = THEMES[themeId];
  const prepared = new Map<string, PreparedObject>();
  for (const pl of theme.placements) if (!prepared.has(pl.objectId)) prepared.set(pl.objectId, await prep(pl.objectId));
  const audio = new AudioEngine();
  const toasts: string[] = [];
  const hooks = { onToast: (t: string) => { toasts.push(t); }, onShake: () => {}, onHitstop: () => {}, onComplete: () => {} };
  const game = new Game(sim, audio, hooks, { lifetime, muted: false });
  game.loadTheme(theme, prepared, '2026-12-15');
  return { sim, game, audio, toasts, world };
}

async function settle(sim: Sim, steps: number): Promise<void> {
  for (let i = 0; i < steps; i++) { sim.step(); await Promise.resolve(); await Promise.resolve(); }
  sim.events.length = 0;
}

/** 把一件物品砸到全碎：对其余完整零件逐个用大冲量挥击 */
async function smashObject(sim: Sim, game: Game, objId: string): Promise<void> {
  for (let round = 0; round < 40; round++) {
    const obj = sim.objects.find((o) => o.def.id === objId && objectDamage(o) < 0.995);
    if (!obj) return;
    const intact = [...obj.units].filter((u) => u.data.depth === 0 && u.piece.def.recipe && u.body);
    if (!intact.length) return;
    const u = intact[0];
    const b = u.body!;
    const p: Vec3 = [b.pos[0], b.pos[1], b.pos[2]];
    for (let i = 0; i < 3; i++) {
      sim.strike(b, p, [0, -1, 0], 120);
      sim.step(); await Promise.resolve(); await Promise.resolve();
      game.consumeEvents(sim.events); sim.events = [];
    }
    for (let i = 0; i < 20; i++) { sim.step(); await Promise.resolve(); await Promise.resolve(); game.consumeEvents(sim.events); sim.events = []; }
  }
}

describe('游戏状态机', () => {
  it('道具表：1 号拳头与 2 号铁锤初始解锁，其余按累计破坏值门槛递增', () => {
    expect(TOOLS.map((t) => t.id)).toEqual(['fist', 'hammer', 'bat', 'pan', 'sledge']);
    expect(TOOLS.filter((t) => t.unlock === 0).map((t) => t.id)).toEqual(['fist', 'hammer']);
    const unlocks = TOOLS.map((t) => t.unlock);
    expect([...unlocks].sort((a, b) => a - b)).toEqual(unlocks);
    expect(nextUnlock(0)!.tool.id).toBe('bat');
    expect(nextUnlock(0)!.remaining).toBe(400);
    expect(nextUnlock(10000)).toBeNull();
  });

  it('挥击 → 计分、连击、清单进度、音效日志与飘字', async () => {
    const { sim, game, audio, toasts } = await makeGame('sample');
    expect(game.phase).toBe('menu');
    game.begin();
    await settle(sim, 60);
    // 用铁锤砸花瓶
    const vase = [...sim.bodies.values()].find((b) => b.object.def.id === 'vase')!;
    const dir: Vec3 = [0, -0.3, -1];
    const len = Math.hypot(...dir);
    const r = sim.strike(vase, [vase.pos[0], vase.pos[1], vase.pos[2] + 0.05], [dir[0] / len, dir[1] / len, dir[2] / len], 26);
    expect(r.fractured).toBeGreaterThan(0);
    game.consumeEvents(sim.events); sim.events = [];
    expect(game.breaks).toBeGreaterThan(0);
    expect(game.score).toBeGreaterThan(0);
    expect(game.combo).toBeGreaterThan(0);
    expect(game.checklistView().find((c) => c.objectId === 'vase')!.done).toBe(1);
    expect(game.damage).toBeGreaterThan(0);
    expect(audio.log.some((l) => l.name === 'fracture.ceramic')).toBe(true);
    // 运行时切割是异步的：推进若干步并把新事件喂给 game
    for (let i = 0; i < 20; i++) { sim.step(); await Promise.resolve(); await Promise.resolve(); game.consumeEvents(sim.events); sim.events = []; }
    expect(audio.log.some((l) => l.name.startsWith('slice.'))).toBe(true);
    expect(toasts.some((t) => t.includes('陶瓷花瓶'))).toBe(true);
    // 连击窗口内继续破坏会累加，窗口过后清零
    const comboAfter = game.combo;
    game.update(1.0);
    expect(game.combo).toBe(comboAfter);
    game.update(2.0);
    expect(game.combo).toBe(0);
    // 选中未解锁的道具会被拒绝并放否定音
    expect(game.selectTool('sledge')).toBe(false);
    expect(game.selected).toBe('hammer');
    expect(audio.log.some((l) => l.name === 'ui.deny')).toBe(true);
    expect(game.selectTool('fist')).toBe(true);
    expect(game.selected).toBe('fist');
    game.cycleTool(1);
    expect(game.selected).toBe('hammer');
    sim.dispose();
  }, 120000);

  it('清空今日清单 → 进入完成态；reset() 恢复初始单元并清零本局数据', async () => {
    const { sim, game, audio } = await makeGame('sample');
    game.begin();
    await settle(sim, 60);
    const units0 = sim.units.size;
    for (const id of ['vase', 'glass', 'chair', 'table', 'lamp']) await smashObject(sim, game, id);
    expect(game.phase).toBe('complete');
    expect(game.completed).toBe(true);
    expect(game.checklistView().every((c) => c.done === c.total)).toBe(true);
    expect(game.damage).toBeGreaterThan(0.99);
    expect(audio.log.some((l) => l.name === 'ui.complete')).toBe(true);
    expect(game.score).toBeGreaterThan(800);
    const scoreBefore = game.score;
    const lifetimeBefore = game.profile.lifetime;
    game.reset();
    expect(game.phase).toBe('playing');
    expect(game.score).toBe(0);
    expect(game.completed).toBe(false);
    expect(game.damage).toBeLessThan(0.01);
    expect(sim.units.size).toBe(units0);
    expect(sim.objects.length).toBe(5);
    expect(game.profile.lifetime).toBe(lifetimeBefore); // 累计破坏值不因重开而清零
    expect(game.checklistView().every((c) => c.done === 0)).toBe(true);
    // 复位后还能继续砸
    await settle(sim, 60);
    const vase = [...sim.bodies.values()].find((b) => b.object.def.id === 'vase')!;
    sim.strike(vase, vase.pos, [0, 0, -1], 26);
    game.consumeEvents(sim.events); sim.events = [];
    expect(game.score).toBeGreaterThan(0);
    expect(game.score).toBeLessThan(scoreBefore);
    sim.dispose();
  }, 240000);

  it('累计破坏值跨过门槛时解锁道具并飘字', async () => {
    const { sim, game, audio, toasts } = await makeGame('sample', 380);
    game.begin();
    await settle(sim, 60);
    expect(game.unlocked('bat')).toBe(false);
    const vase = [...sim.bodies.values()].find((b) => b.object.def.id === 'vase')!;
    sim.strike(vase, vase.pos, [0, 0, -1], 26);
    game.consumeEvents(sim.events); sim.events = [];
    expect(game.profile.lifetime).toBeGreaterThanOrEqual(400);
    expect(game.unlocked('bat')).toBe(true);
    expect(toasts.some((t) => t.includes('棒球棍'))).toBe(true);
    expect(audio.log.some((l) => l.name === 'ui.unlock')).toBe(true);
    expect(game.selectTool('bat')).toBe(true);
    expect(game.unlocked('sledge')).toBe(false);
    sim.dispose();
  }, 120000);

  it('桌椅被溅射打散架、只剩一块大件完整时也算砸碎；光断关节没碎够不算', async () => {
    const { sim, game } = await makeGame('classroom');
    game.begin();
    await settle(sim, 60);
    const desks = sim.objects.filter((o) => o.def.id === 'desk');
    const chairs = sim.objects.filter((o) => o.def.id === 'chair');
    const desk = desks[0], chair = chairs[0], chair2 = chairs[1];
    expect(objectDestroyed(desk)).toBe(false);
    const strikeAt = (o: typeof desk, pieceId: string, impulse: number): void => {
      const p: Vec3 = [0, 0, 0];
      const q: [number, number, number, number] = [0, 0, 0, 1];
      for (const u of o.units) {
        if (u.piece.def.id !== pieceId || !u.body) continue;
        sim.unitTransform(u, p, q);
        sim.strike(u.body, [p[0], p[1], p[2]], [0, -1, 0], impulse);
        return;
      }
      throw new Error('没找到零件 ' + pieceId);
    };

    // 大锤的溅射冲量 = 62 × 0.45 = 27.9：打中桌腿 → 腿和桌斗碎、关节全断，
    // 只有桌面板（breakImpulse 16）扛过了其余零件分到的 27.9 × 0.35 ≈ 9.8
    strikeAt(desk, 'leg0', 62 * 0.45);
    game.consumeEvents(sim.events); sim.events = [];
    expect(intactPieceCount(desk)).toBe(1);
    expect(isDismantled(desk)).toBe(true);
    expect(objectDamage(desk)).toBeLessThan(0.75);
    expect(objectDestroyed(desk)).toBe(true);
    expect(game.checklistView().find((c) => c.objectId === 'desk')!.done).toBe(1);

    // 同一发溅射打到椅子上（横档）：座面（breakImpulse 10）同样过不了线 → 也算砸碎
    strikeAt(chair, 'slat0', 62 * 0.45);
    game.consumeEvents(sim.events); sim.events = [];
    expect(intactPieceCount(chair)).toBe(1);
    expect(objectDestroyed(chair)).toBe(true);
    expect(game.checklistView().find((c) => c.objectId === 'chair')!.done).toBe(1);

    // 铁锤的溅射（26 × 0.45 = 11.7）只碎了一块、关节也没全断：不能算砸碎
    strikeAt(chair2, 'slat0', 26 * 0.45);
    game.consumeEvents(sim.events); sim.events = [];
    expect(isDismantled(chair2)).toBe(false);
    expect(objectDestroyed(chair2)).toBe(false);
    expect(game.checklistView().find((c) => c.objectId === 'chair')!.done).toBe(1);
    sim.dispose();
  }, 240000);
});
