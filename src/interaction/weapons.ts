// 挥击逻辑：按下 → 起手（前端播放动画）→ 命中时刻做射线拾取 + 扇形扫击 → 调用 sim.strike
import * as THREE from 'three/webgpu';
import type { Sim, SimBody } from '../sim/sim';
import type { AudioEngine } from '../audio/audio';
import type { ToolDef } from '../game/tools';
import type { ToolViewModel } from '../render/viewmodel';
import { len, norm, type Vec3 } from '../core/math';

export interface StrikeSummary {
  tool: ToolDef;
  /** 命中的刚体数（主目标 + 副目标） */
  hits: number;
  /** 是否造成了破坏（碎裂 / 断关节 / 排队切割） */
  broke: boolean;
  maxFractured: number;
}

export class Weapons {
  private t = -1;
  private swingTool: ToolDef | null = null;
  private hitDone = false;
  private queued = false;
  /** 最近一次挥击汇总（测试与调试用） */
  lastStrike: StrikeSummary | null = null;
  swings = 0;

  constructor(
    private readonly sim: Sim,
    private readonly camera: THREE.PerspectiveCamera,
    private readonly audio: AudioEngine,
    private readonly vm: ToolViewModel | null,
    private readonly getTool: () => ToolDef,
    private readonly onStrike: (s: StrikeSummary) => void,
  ) {}

  get busy(): boolean { return this.t >= 0; }

  /** 按下挥击；还在收招时返回 false（最后 0.14 秒内会缓冲下一击） */
  attack(): boolean {
    if (this.t >= 0) {
      if (this.t >= (this.swingTool?.swingTime ?? 0) - 0.14) this.queued = true;
      return false;
    }
    this.start();
    return true;
  }

  private start(): void {
    const tool = this.getTool();
    this.swingTool = tool;
    this.t = 0;
    this.hitDone = false;
    this.swings++;
    this.audio.play(tool.whoosh, { gain: 0.5, rate: 0.9 + Math.random() * 0.2, pan: 0.12 });
    this.vm?.startSwing(tool);
  }

  cancel(): void {
    this.t = -1;
    this.swingTool = null;
    this.hitDone = false;
    this.queued = false;
  }

  update(dt: number): void {
    if (this.t < 0) return;
    const tool = this.swingTool!;
    this.t += dt;
    if (!this.hitDone && this.t >= tool.hitAt * tool.swingTime) {
      this.hitDone = true;
      this.deliver(tool);
    }
    if (this.t >= tool.swingTime) {
      this.t = -1;
      this.swingTool = null;
      this.hitDone = false;
      if (this.queued) {
        this.queued = false;
        this.start();
      }
    }
  }

  private deliver(tool: ToolDef): void {
    const cam = this.camera;
    cam.updateMatrixWorld();
    const o = cam.getWorldPosition(new THREE.Vector3());
    const d = cam.getWorldDirection(new THREE.Vector3());
    const origin: Vec3 = [o.x, o.y, o.z];
    const dir: Vec3 = [d.x, d.y, d.z];
    const main = this.sim.pick(origin, dir, tool.reach);
    let hits = 0, broke = false, maxFractured = 0;
    if (main) {
      const res = this.sim.strike(main.body, main.point, dir, tool.impulse);
      hits++;
      broke = broke || res.fractured > 0 || res.joints > 0 || res.slicing > 0;
      maxFractured = Math.max(maxFractured, res.fractured);
    }
    // 扇形副目标：主目标之外、在距离与角度范围内的其他刚体
    const slots = tool.maxTargets - (main ? 1 : 0);
    if (slots > 0) {
      const arc = (tool.arc * Math.PI) / 180;
      const cands: { b: SimBody; dist: number; pt: Vec3 }[] = [];
      for (const b of this.sim.bodies.values()) {
        if (main && b === main.body) continue;
        const v: Vec3 = [b.pos[0] - origin[0], b.pos[1] - origin[1], b.pos[2] - origin[2]];
        const dist = len(v);
        if (dist <= 1e-4) continue;
        if (dist - b.radius > tool.reach + tool.radius) continue;
        const cos = (v[0] * dir[0] + v[1] * dir[1] + v[2] * dir[2]) / dist;
        const slack = Math.asin(Math.min(1, b.radius / dist));
        if (cos < Math.cos(Math.min(Math.PI, arc + slack))) continue;
        const p = this.sim.pick(origin, norm(v), dist + 1);
        const pt: Vec3 = p && p.body === b ? p.point : [b.pos[0], b.pos[1], b.pos[2]];
        cands.push({ b, dist, pt });
      }
      cands.sort((a, b) => a.dist - b.dist);
      for (const c of cands.slice(0, slots)) {
        const res = this.sim.strike(c.b, c.pt, dir, tool.impulse * tool.splash);
        hits++;
        broke = broke || res.fractured > 0 || res.joints > 0 || res.slicing > 0;
        maxFractured = Math.max(maxFractured, res.fractured);
      }
    }
    const summary: StrikeSummary = { tool, hits, broke, maxFractured };
    this.lastStrike = summary;
    if (hits > 0) this.onStrike(summary);
  }
}
