// 音频引擎：把合成好的采样包成 AudioBuffer，按事件播放（增益 / 音高 / 左右声道）。
// AudioContext 在第一次用户手势时创建；没有音频环境（无头浏览器、测试）时只记日志不报错。
import { mulberry32, hashString } from '../core/math';
import {
  SOUND_MATERIALS, synthFracture, synthSlice, synthThud, synthWhoosh, synthBlip, synthChime, synthDeny,
} from './synth';

export interface PlayOpts { gain?: number; rate?: number; pan?: number }
export interface PlayLogEntry { name: string; gain: number; rate: number; pan: number; t: number; played: boolean }

const SR = 44100;
const nowMs = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export class AudioEngine {
  muted = false;
  /** 最近播放记录（测试与验收用；改静音不影响记录） */
  readonly log: PlayLogEntry[] = [];
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private readonly gens = new Map<string, { gen: (rng: () => number) => Float32Array; count: number }>();
  private readonly variantCache = new Map<string, Float32Array[]>();
  private readonly buffers = new Map<string, AudioBuffer[]>();
  private readonly lastAt = new Map<string, number>();
  private ctxFailed = false;

  constructor() {
    this.register();
  }

  private register(): void {
    const reg = (name: string, gen: (rng: () => number) => Float32Array, count = 3): void => { this.gens.set(name, { gen, count }); };
    for (const m of SOUND_MATERIALS) {
      reg(`fracture.${m}`, (r) => synthFracture(m, { rng: r, strength: 0.85 }), 3);
      reg(`slice.${m}`, (r) => synthSlice(m, { rng: r }), 3);
      reg(`thud.${m}`, (r) => synthThud(m, { rng: r }), 4);
    }
    reg('whoosh.light', (r) => synthWhoosh({ rng: r, dur: 0.18, f0: 340, f1: 1300, q: 1.4 }), 3);
    reg('whoosh.medium', (r) => synthWhoosh({ rng: r, dur: 0.24, f0: 240, f1: 950, q: 1.2 }), 3);
    reg('whoosh.heavy', (r) => synthWhoosh({ rng: r, dur: 0.34, f0: 150, f1: 620, q: 1.0 }), 3);
    reg('joint.wood', (r) => synthFracture('wood', { rng: r, strength: 0.45 }), 3);
    reg('joint.metal', (r) => synthThud('metal', { rng: r, strength: 1 }), 3);
    reg('joint.other', (r) => synthSlice('ceramic', { rng: r }), 3);
    reg('ui.tick', () => synthBlip(880, 0.06), 1);
    reg('ui.pick', () => synthBlip(660, 0.05), 1);
    reg('ui.unlock', () => synthChime([523.25, 659.25, 783.99], { gap: 0.08, tail: 0.45 }), 1);
    reg('ui.complete', () => synthChime([523.25, 659.25, 783.99, 1046.5, 1318.51], { gap: 0.09, tail: 0.8 }), 1);
    reg('ui.deny', (r) => synthDeny({ rng: r }), 1);
  }

  names(): string[] { return [...this.gens.keys()]; }
  has(name: string): boolean { return this.gens.has(name); }

  /** 某音效的全部变体（固定种子；不依赖 AudioContext） */
  getVariants(name: string): Float32Array[] {
    let v = this.variantCache.get(name);
    if (!v) {
      const g = this.gens.get(name);
      if (!g) return [];
      const base = hashString(name);
      v = [];
      for (let i = 0; i < g.count; i++) v.push(g.gen(mulberry32((base + i * 7919) >>> 0)));
      this.variantCache.set(name, v);
    }
    return v;
  }

  /** 第一次用户手势时调用：创建并恢复 AudioContext */
  async unlock(): Promise<void> {
    if (this.ctxFailed) return;
    if (!this.ctx) {
      try {
        const AC = (globalThis as { AudioContext?: typeof AudioContext }).AudioContext
          ?? (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AC) { this.ctxFailed = true; return; }
        const ctx = new AC();
        const master = ctx.createGain();
        master.gain.value = this.muted ? 0 : 0.9;
        const comp = ctx.createDynamicsCompressor();
        comp.threshold.value = -14;
        comp.knee.value = 16;
        comp.ratio.value = 6;
        comp.attack.value = 0.003;
        comp.release.value = 0.12;
        master.connect(comp);
        comp.connect(ctx.destination);
        this.ctx = ctx;
        this.master = master;
      } catch (err) {
        console.warn('音频初始化失败，游戏静音运行', err);
        this.ctxFailed = true;
        return;
      }
    }
    if (this.ctx.state !== 'running') {
      try { await this.ctx.resume(); } catch { /* 无用户手势时保持挂起，不报错 */ }
    }
  }

  get state(): string { return this.ctx ? this.ctx.state : 'none'; }

  play(name: string, opts: PlayOpts = {}): void {
    const gain = opts.gain ?? 1, rate = opts.rate ?? 1, pan = opts.pan ?? 0;
    const now = nowMs();
    const last = this.lastAt.get(name) ?? -1e9;
    const ok = now - last >= 20;
    const entry: PlayLogEntry = { name, gain, rate, pan, t: now, played: false };
    this.log.push(entry);
    if (this.log.length > 400) this.log.splice(0, this.log.length - 400);
    if (!ok || !this.ctx || !this.master) return;
    this.lastAt.set(name, now);
    const vs = this.getVariants(name);
    if (!vs.length) return;
    const ctx = this.ctx;
    let bufs = this.buffers.get(name);
    if (!bufs) {
      bufs = vs.map((a) => {
        const b = ctx.createBuffer(1, a.length, SR);
        b.copyToChannel(a as unknown as Float32Array<ArrayBuffer>, 0);
        return b;
      });
      this.buffers.set(name, bufs);
    }
    try {
      const src = ctx.createBufferSource();
      src.buffer = bufs[Math.floor(Math.random() * bufs.length)];
      src.playbackRate.value = Math.max(0.5, Math.min(2, rate));
      const g = ctx.createGain();
      g.gain.value = Math.max(0, gain);
      const p = ctx.createStereoPanner();
      p.pan.value = Math.max(-1, Math.min(1, pan));
      src.connect(g);
      g.connect(p);
      p.connect(this.master);
      src.start();
      entry.played = true;
    } catch (err) {
      // 播放失败不影响游戏
      console.warn('播放失败', name, err);
    }
  }

  setMuted(m: boolean): void {
    this.muted = m;
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(m ? 0 : 0.9, this.ctx.currentTime, 0.02);
  }

  clearLog(): void { this.log.length = 0; }
}

export { nowMs as audioNow };
