// 游戏状态机：计分、连击、破坏度、今日清单、道具解锁、重置与完成
import type { Sim, SimEvent } from '../sim/sim';
import type { PreparedObject } from '../sim/prepare';
import type { AudioEngine } from '../audio/audio';
import { TOOLS, toolById, nextUnlock, type ToolDef, type ToolId } from './tools';
import { eventScore, comboMultiplier, COMBO_WINDOW, objectDamage, roomDamage, isBreakEvent, COMPLETE_EPS } from './scoring';
import { checklistOf, getTheme, type ThemeDef, type ChecklistEntry } from './themes';
import { loadProfile, saveProfile, type Profile } from './profile';

export type Phase = 'menu' | 'playing' | 'complete';

export interface GameHooks {
  /** 屏震强度（0..1） */
  onShake?(amount: number): void;
  /** 顶部飘字：砸碎物品 / 解锁道具 / 重置 */
  onToast?(text: string, kind?: 'item' | 'unlock' | 'info'): void;
  /** 顿帧（秒） */
  onHitstop?(seconds: number): void;
  onComplete?(): void;
  /** 给音效做左右声道与距离衰减用 */
  cameraPose?(): { pos: [number, number, number]; right: [number, number, number] };
}

export interface ToolSlot { id: ToolId; name: string; key: string; unlock: number; unlocked: boolean; selected: boolean; desc: string }
export interface ChecklistView { objectId: string; label: string; total: number; done: number }

export class Game {
  phase: Phase = 'menu';
  theme: ThemeDef;
  dateStr = '';
  prepared = new Map<string, PreparedObject>();
  profile: Profile;
  /** 当前选中的道具（默认铁锤：新玩家进来就能砸动桌子） */
  selected: ToolId = 'hammer';
  // 本局数据
  score = 0;
  combo = 0;
  comboT = 0;
  maxCombo = 0;
  elapsed = 0;
  damage = 0;
  breaks = 0;
  completed = false;
  lastUnlocked: ToolDef | null = null;

  private listDefs: ChecklistEntry[] = [];
  private checklistDone: Record<string, number> = {};
  private objDamage: number[] = [];
  private objDone: boolean[] = [];
  private dirty = false;
  private saveT = 0;

  constructor(private readonly sim: Sim, readonly audio: AudioEngine, public hooks: GameHooks = {}, profile?: Profile) {
    this.profile = profile ?? loadProfile();
    this.theme = getTheme('showroom');
    if (!this.unlocked(this.selected)) this.selected = 'hammer';
  }

  // ---------------------------------------------------------------- 主题与重置

  /** 绑定主题与预处理好的物品，生成房间（不开始计时） */
  loadTheme(theme: ThemeDef, prepared: Map<string, PreparedObject>, dateStr: string): void {
    this.theme = theme;
    this.prepared = prepared;
    this.dateStr = dateStr;
    this.spawn();
    this.resetSession();
    this.phase = 'menu';
  }

  private spawn(): void {
    for (const pl of this.theme.placements) {
      const p = this.prepared.get(pl.objectId);
      if (!p) throw new Error('缺少预处理的物品：' + pl.objectId);
      this.sim.addObject(p, pl);
    }
    this.listDefs = checklistOf(this.theme);
    this.objDamage = this.sim.objects.map((o) => objectDamage(o));
    this.objDone = this.objDamage.map((d) => d >= 1 - COMPLETE_EPS);
    this.checklistDone = {};
    for (const e of this.listDefs) this.checklistDone[e.objectId] = 0;
    for (let i = 0; i < this.sim.objects.length; i++) {
      if (this.objDone[i]) this.checklistDone[this.sim.objects[i].def.id]++;
    }
    this.damage = roomDamage(this.sim);
  }

  private resetSession(): void {
    this.score = 0;
    this.combo = 0;
    this.comboT = 0;
    this.maxCombo = 0;
    this.elapsed = 0;
    this.breaks = 0;
    this.completed = false;
    this.damage = roomDamage(this.sim);
  }

  /** 进入游戏（开始计时） */
  begin(): void {
    this.phase = 'playing';
    this.audio.play('ui.tick', { gain: 0.7 });
  }

  /** 一键重开：清空碎片、按主题重新摆放、清零本局数据（累计破坏值保留） */
  reset(): void {
    this.sim.clearObjects();
    this.sim.events.length = 0;
    this.spawn();
    this.resetSession();
    this.phase = 'playing';
    this.flush();
    this.audio.play('ui.tick', { gain: 0.7 });
    this.hooks.onToast?.('房间已复原，再来一遍', 'info');
  }

  // ---------------------------------------------------------------- 道具

  unlocked(id: ToolId): boolean {
    return toolById(id).unlock <= this.profile.lifetime;
  }

  selectedTool(): ToolDef {
    return toolById(this.selected);
  }

  selectTool(id: ToolId): boolean {
    if (!this.unlocked(id)) {
      this.audio.play('ui.deny', { gain: 0.7 });
      return false;
    }
    if (this.selected !== id) {
      this.selected = id;
      this.audio.play('ui.pick', { gain: 0.6 });
    }
    return true;
  }

  cycleTool(dir: number): void {
    const list = TOOLS.filter((t) => this.unlocked(t.id));
    if (!list.length) return;
    const i = Math.max(0, list.findIndex((t) => t.id === this.selected));
    this.selectTool(list[(i + dir + list.length) % list.length].id);
  }

  toolList(): ToolSlot[] {
    return TOOLS.map((t) => ({ id: t.id, name: t.name, key: t.key, unlock: t.unlock, unlocked: t.unlock <= this.profile.lifetime, selected: t.id === this.selected, desc: t.desc }));
  }

  // ---------------------------------------------------------------- 事件消费

  /** 每个物理步之后把 sim.events 喂进来：计分、连击、音效、清单进度、完成判定 */
  consumeEvents(events: SimEvent[]): void {
    if (this.phase !== 'playing') return;
    const affected = new Set<number>();
    for (const e of events) {
      if (isBreakEvent(e)) {
        this.breaks++;
        this.combo++;
        this.comboT = COMBO_WINDOW;
        if (this.combo > this.maxCombo) this.maxCombo = this.combo;
        this.addScore(Math.round(eventScore(e) * comboMultiplier(this.combo)));
        if (e.type === 'fracture') {
          if (e.units >= 12) this.hooks.onHitstop?.(0.055);
          if (e.units >= 16) this.hooks.onShake?.(0.3);
        }
        for (let i = 0; i < this.sim.objects.length; i++) {
          if (this.sim.objects[i].def.id === e.objectId) affected.add(i);
        }
      }
      this.feedback(e);
    }
    if (affected.size) this.refreshObjects(affected);
  }

  private addScore(pts: number): void {
    if (pts <= 0) return;
    this.score += pts;
    const before = this.profile.lifetime;
    this.profile.lifetime = before + pts;
    this.dirty = true;
    for (const t of TOOLS) {
      if (t.unlock > before && t.unlock <= this.profile.lifetime) {
        this.lastUnlocked = t;
        this.audio.play('ui.unlock', { gain: 0.9 });
        this.hooks.onToast?.(`解锁新道具：${t.name}（按 ${t.key}）`, 'unlock');
      }
    }
  }

  private refreshObjects(indices: Set<number>): void {
    let newlyDone = false;
    for (const i of indices) {
      const o = this.sim.objects[i];
      if (!o) continue;
      const d = objectDamage(o);
      this.objDamage[i] = d;
      if (!this.objDone[i] && d >= 1 - COMPLETE_EPS) {
        this.objDone[i] = true;
        newlyDone = true;
        const label = this.listDefs.find((e) => e.objectId === o.def.id)?.label ?? o.def.name;
        this.audio.play('ui.tick', { gain: 0.85 });
        this.hooks.onToast?.(`${label} · 已砸碎`, 'item');
      }
    }
    if (newlyDone) {
      for (const e of this.listDefs) {
        let done = 0;
        for (let i = 0; i < this.sim.objects.length; i++) {
          if (this.sim.objects[i].def.id === e.objectId && this.objDone[i]) done++;
        }
        this.checklistDone[e.objectId] = done;
      }
      this.checkComplete();
    }
    this.damage = roomDamage(this.sim);
  }

  private checkComplete(): void {
    if (this.completed || this.phase !== 'playing') return;
    if (!this.listDefs.every((e) => (this.checklistDone[e.objectId] ?? 0) >= e.total)) return;
    this.completed = true;
    this.phase = 'complete';
    this.flush();
    this.audio.play('ui.complete', { gain: 0.95 });
    this.hooks.onShake?.(0.3);
    this.hooks.onComplete?.();
  }

  update(dt: number): void {
    if (this.phase === 'playing') this.elapsed += dt;
    if (this.comboT > 0) {
      this.comboT -= dt;
      if (this.comboT <= 0) {
        this.comboT = 0;
        if (this.combo > 0) this.combo = 0;
      }
    }
    if (this.dirty) {
      this.saveT += dt;
      if (this.saveT > 0.4) this.flush();
    }
  }

  flush(): void {
    this.dirty = false;
    this.saveT = 0;
    saveProfile(this.profile);
  }

  setMuted(m: boolean): void {
    this.profile.muted = m;
    this.audio.setMuted(m);
    this.dirty = true;
    this.flush();
  }

  toggleMute(): boolean {
    this.setMuted(!this.profile.muted);
    return this.profile.muted;
  }

  // ---------------------------------------------------------------- 音效

  private spatial(p: [number, number, number]): { pan: number; dg: number } {
    const pose = this.hooks.cameraPose?.();
    if (!pose) return { pan: 0, dg: 1 };
    const dx = p[0] - pose.pos[0], dy = p[1] - pose.pos[1], dz = p[2] - pose.pos[2];
    const dist = Math.hypot(dx, dy, dz);
    const dot = dx * pose.right[0] + dy * pose.right[1] + dz * pose.right[2];
    const pan = Math.max(-0.75, Math.min(0.75, dot / Math.max(0.6, dist)));
    const dg = Math.max(0.2, Math.min(1, 1 / (0.7 + 0.32 * dist)));
    return { pan, dg };
  }

  private feedback(e: SimEvent): void {
    const a = this.audio;
    const { pan, dg } = this.spatial(e.position);
    const jitter = 0.92 + Math.random() * 0.16;
    switch (e.type) {
      case 'fracture': {
        const gain = Math.min(1, 0.5 + 0.02 * e.units + 0.006 * e.impulse) * dg;
        const rate = Math.min(1.18, Math.max(0.72, 1.12 - 0.006 * e.impulse)) * jitter;
        a.play(`fracture.${e.material}`, { gain, rate, pan });
        break;
      }
      case 'slice':
        a.play(`slice.${e.material}`, { gain: 0.42 * dg, rate: jitter, pan });
        break;
      case 'joint': {
        const name = e.material === 'metal' ? 'joint.metal' : e.material === 'wood' ? 'joint.wood' : 'joint.other';
        a.play(name, { gain: 0.6 * dg, rate: jitter, pan });
        break;
      }
      case 'hit':
        a.play(`thud.${e.material}`, { gain: 0.55 * dg, rate: 0.9 + Math.random() * 0.1, pan });
        break;
      case 'impact': {
        const gain = Math.min(0.5, 0.1 + e.impulse * 0.2) * dg;
        a.play(`thud.${e.material}`, { gain, rate: 0.85 + Math.random() * 0.3, pan });
        break;
      }
    }
  }

  // ---------------------------------------------------------------- 视图数据

  checklistView(): ChecklistView[] {
    return this.listDefs.map((e) => ({ objectId: e.objectId, label: e.label, total: e.total, done: this.checklistDone[e.objectId] ?? 0 }));
  }

  nextUnlockInfo(): { tool: ToolDef; remaining: number } | null {
    return nextUnlock(this.profile.lifetime);
  }

  snapshot(): Record<string, unknown> {
    const nu = this.nextUnlockInfo();
    return {
      phase: this.phase,
      theme: this.theme.id,
      date: this.dateStr,
      score: this.score,
      lifetime: Math.round(this.profile.lifetime),
      combo: this.combo,
      maxCombo: this.maxCombo,
      comboT: +this.comboT.toFixed(2),
      elapsed: +this.elapsed.toFixed(2),
      damage: +this.damage.toFixed(4),
      completed: this.completed,
      breaks: this.breaks,
      checklist: this.checklistView(),
      tools: this.toolList().map((t) => ({ id: t.id, unlocked: t.unlocked, selected: t.selected })),
      selected: this.selected,
      nextUnlock: nu ? { id: nu.tool.id, remaining: nu.remaining } : null,
      muted: this.profile.muted,
    };
  }
}
