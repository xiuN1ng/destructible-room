// 性能面板
import type { Sim } from '../sim/sim';

export class Hud {
  private frames = 0;
  private acc = 0;
  private fps = 0;

  constructor(private readonly el: HTMLElement) {}

  update(dt: number, sim: Sim, calls: number, triangles: number): void {
    this.frames++;
    this.acc += dt;
    if (this.acc < 0.25) return;
    this.fps = this.frames / this.acc;
    this.frames = 0;
    this.acc = 0;
    this.el.textContent =
      `${this.fps.toFixed(0)} fps · 物理 ${sim.stats.stepMs.toFixed(2)} ms · 刚体 ${sim.world.numActiveBodies()}/${sim.bodies.size} · 碎片 ${sim.units.size} · 绘制 ${calls} · 三角形 ${(triangles / 1000).toFixed(0)}k`;
  }
}
