// 程序化音效合成：纯函数，返回单声道 Float32Array 采样。
// 不依赖 WebAudio，Node 里能测（峰值、RMS、过零率、确定性），浏览器里再包成 AudioBuffer 播放。
// 六类材质各有自己的模态/噪声配方：木质是低频撞击 + 短促裂纹，陶瓷是成片的短促高频片，
// 玻璃更高更亮、余音更长，金属是非谐和长鸣，织物是低通闷响，塑料是脆裂。
import { mulberry32 } from '../core/math';

export type SoundMaterial = 'wood' | 'ceramic' | 'glass' | 'metal' | 'fabric' | 'plastic';
export const SOUND_MATERIALS: SoundMaterial[] = ['wood', 'ceramic', 'glass', 'metal', 'fabric', 'plastic'];

export interface SynthOpts {
  sr?: number;
  rng?: () => number;
  /** 0..1：撞击强度，影响音量与尾部长度 */
  strength?: number;
}

function clamp(x: number, a: number, b: number): number { return x < a ? a : x > b ? b : x; }

/** RBJ 双二阶滤波器（原地） */
function biquad(a: Float32Array, type: 'lp' | 'hp' | 'bp', freq: number, q: number, sr: number): void {
  const w0 = (2 * Math.PI * Math.min(freq, sr * 0.45)) / sr;
  const cos = Math.cos(w0), alpha = Math.sin(w0) / (2 * Math.max(q, 0.05));
  let b0: number, b1: number, b2: number;
  if (type === 'lp') { b0 = (1 - cos) / 2; b1 = 1 - cos; b2 = (1 - cos) / 2; }
  else if (type === 'hp') { b0 = (1 + cos) / 2; b1 = -(1 + cos); b2 = (1 + cos) / 2; }
  else { b0 = alpha; b1 = 0; b2 = -alpha; }
  const a0 = 1 + alpha, a1 = -2 * cos, a2 = 1 - alpha;
  const B0 = b0 / a0, B1 = b1 / a0, B2 = b2 / a0, A1 = a1 / a0, A2 = a2 / a0;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = B0 * x + B1 * x1 + B2 * x2 - A1 * y1 - A2 * y2;
    x2 = x1; x1 = x; y2 = y1; y1 = y; a[i] = y;
  }
}

/** 叠加一段指数衰减的噪声（带 0.6 ms 起音） */
function addNoise(dst: Float32Array, sr: number, rng: () => number, start: number, tau: number, amp: number, type: 'lp' | 'hp' | 'bp', freq: number, q = 0.7): void {
  const i0 = Math.round(start * sr);
  const n = Math.min(dst.length - i0, Math.max(1, Math.round(tau * 6 * sr)));
  if (n <= 0) return;
  const buf = new Float32Array(n);
  for (let i = 0; i < n; i++) buf[i] = rng() * 2 - 1;
  biquad(buf, type, freq, q, sr);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    dst[i0 + i] += buf[i] * Math.min(1, t / 0.0006) * Math.exp(-t / tau) * amp;
  }
}

/** 叠加一个指数衰减的正弦模态 */
function addPartial(dst: Float32Array, sr: number, start: number, freq: number, tau: number, amp: number, phase = 0): void {
  const i0 = Math.round(start * sr);
  const n = Math.min(dst.length - i0, Math.max(1, Math.round(tau * 7 * sr)));
  if (n <= 0) return;
  const w = (2 * Math.PI * freq) / sr;
  const ramp = Math.max(1, Math.round(sr * 0.0012));
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    dst[i0 + i] += Math.sin(w * i + phase) * Math.exp(-t / tau) * amp * Math.min(1, i / ramp);
  }
}

/** 叠加一段频率下滑的低频重击（木头的“咚”） */
function addSweep(dst: Float32Array, sr: number, start: number, f0: number, f1: number, tau: number, amp: number): void {
  const i0 = Math.round(start * sr);
  const n = Math.min(dst.length - i0, Math.max(1, Math.round(tau * 6 * sr)));
  if (n <= 0) return;
  let phase = 0;
  const ramp = Math.max(1, Math.round(sr * 0.0008));
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const f = f0 + (f1 - f0) * Math.min(1, t / (tau * 2.5));
    phase += (2 * Math.PI * f) / sr;
    dst[i0 + i] += Math.sin(phase) * Math.exp(-t / tau) * amp * Math.min(1, i / ramp);
  }
}

function finalize(a: Float32Array, sr: number, peak: number): Float32Array {
  let m = 0;
  for (let i = 0; i < a.length; i++) { const v = Math.abs(a[i]); if (v > m) m = v; }
  if (m > 1e-9) { const k = peak / m; for (let i = 0; i < a.length; i++) a[i] *= k; }
  // 结尾 6 ms 淡出，避免爆音
  const f = Math.min(a.length, Math.round(sr * 0.006));
  for (let i = 0; i < f; i++) a[a.length - 1 - i] *= i / f;
  return a;
}

const logUni = (rng: () => number, lo: number, hi: number): number => lo * Math.pow(hi / lo, rng());
const range = (rng: () => number, lo: number, hi: number): number => lo + (hi - lo) * rng();

/** 碎裂声：六类材质 */
export function synthFracture(material: SoundMaterial, opts: SynthOpts = {}): Float32Array {
  const sr = opts.sr ?? 44100;
  const rng = opts.rng ?? Math.random;
  const s = clamp(opts.strength ?? 0.8, 0.2, 1);
  const dur = material === 'glass' ? 0.62 : material === 'metal' ? 0.85 : material === 'ceramic' ? 0.46 : material === 'wood' ? 0.32 : material === 'plastic' ? 0.28 : 0.24;
  const out = new Float32Array(Math.ceil(dur * sr));

  switch (material) {
    case 'wood': {
      addSweep(out, sr, 0, range(rng, 130, 175), 65, 0.05 * (0.7 + s * 0.5), 0.95);
      addNoise(out, sr, rng, 0, 0.035, 0.55, 'bp', range(rng, 700, 1100), 0.8);
      const grains = 5 + Math.floor(rng() * 4);
      for (let i = 0; i < grains; i++) {
        addNoise(out, sr, rng, rng() * 0.075, range(rng, 0.006, 0.02), range(rng, 0.3, 0.75), 'bp', logUni(rng, 550, 2800), range(rng, 1.5, 4.5));
      }
      addNoise(out, sr, rng, 0.02, 0.06, 0.16 * s, 'lp', 1100, 0.7);
      break;
    }
    case 'ceramic': {
      addNoise(out, sr, rng, 0, 0.012, 0.95, 'hp', range(rng, 1600, 2200), 0.7);
      addNoise(out, sr, rng, 0, 0.03, 0.55, 'bp', range(rng, 800, 1150), 0.7);
      addSweep(out, sr, 0, range(rng, 240, 320), 170, 0.015, 0.3);
      const shards = 14 + Math.floor(rng() * 8);
      for (let i = 0; i < shards; i++) {
        const f = logUni(rng, 1400, 5200);
        addPartial(out, sr, rng() * 0.05, f, range(rng, 0.012, 0.07) * (0.6 + 0.4 * s), range(rng, 0.16, 0.55), rng() * Math.PI * 2);
      }
      const tinkle = 8 + Math.floor(rng() * 6);
      for (let i = 0; i < tinkle; i++) {
        addPartial(out, sr, range(rng, 0.05, 0.3), logUni(rng, 2400, 6200), range(rng, 0.015, 0.05), range(rng, 0.05, 0.2) * s, rng() * Math.PI * 2);
      }
      break;
    }
    case 'glass': {
      addNoise(out, sr, rng, 0, 0.01, 0.95, 'hp', range(rng, 2800, 3600), 0.7);
      addNoise(out, sr, rng, 0, 0.075, 0.36, 'bp', range(rng, 5200, 7000), 0.9);
      addSweep(out, sr, 0, range(rng, 300, 380), 230, 0.01, 0.22);
      const shards = 18 + Math.floor(rng() * 10);
      for (let i = 0; i < shards; i++) {
        const f = logUni(rng, 2500, 9500);
        addPartial(out, sr, rng() * 0.05, f, range(rng, 0.02, 0.11) * (0.6 + 0.4 * s), range(rng, 0.12, 0.48), rng() * Math.PI * 2);
      }
      const tinkle = 14 + Math.floor(rng() * 8);
      for (let i = 0; i < tinkle; i++) {
        addPartial(out, sr, range(rng, 0.04, 0.45), logUni(rng, 3500, 9800), range(rng, 0.02, 0.065), range(rng, 0.05, 0.2) * s, rng() * Math.PI * 2);
      }
      break;
    }
    case 'plastic': {
      addNoise(out, sr, rng, 0, 0.007, 0.9, 'bp', range(rng, 2000, 2800), 1.2);
      addSweep(out, sr, 0, range(rng, 170, 230), 110, 0.028, 0.6);
      const shards = 4 + Math.floor(rng() * 3);
      for (let i = 0; i < shards; i++) {
        const f = logUni(rng, 600, 2400);
        addPartial(out, sr, rng() * 0.035, f, range(rng, 0.01, 0.03), range(rng, 0.25, 0.6), rng() * Math.PI * 2);
      }
      for (let i = 0; i < 3; i++) addNoise(out, sr, rng, range(rng, 0.01, 0.1), range(rng, 0.005, 0.012), range(rng, 0.2, 0.5), 'bp', logUni(rng, 1400, 3600), range(rng, 1.5, 3));
      break;
    }
    case 'metal': {
      const f0 = range(rng, 190, 300);
      const ratios = [1, 2.32, 4.25, 6.63, 9.38];
      const taus = [0.5, 0.34, 0.22, 0.14, 0.09];
      const amps = [0.55, 0.36, 0.25, 0.15, 0.1];
      for (let i = 0; i < ratios.length; i++) {
        addPartial(out, sr, 0, f0 * ratios[i] * range(rng, 0.99, 1.01), taus[i] * (0.6 + 0.4 * s), amps[i], rng() * Math.PI * 2);
      }
      addNoise(out, sr, rng, 0, 0.007, 0.65, 'bp', range(rng, 3000, 4200), 1.0);
      addSweep(out, sr, 0, 125, 95, 0.03, 0.35);
      break;
    }
    case 'fabric': {
      addNoise(out, sr, rng, 0, 0.05, 0.9, 'lp', range(rng, 340, 460), 0.7);
      addNoise(out, sr, rng, 0, 0.018, 0.32, 'lp', 1000, 0.7);
      addSweep(out, sr, 0, 95, 70, 0.04, 0.55);
      break;
    }
  }
  return finalize(out, sr, material === 'fabric' ? 0.62 : 0.86);
}

/** 二次碎裂 / 运行时切割：更短更轻的碎裂声 */
export function synthSlice(material: SoundMaterial, opts: SynthOpts = {}): Float32Array {
  const sr = opts.sr ?? 44100;
  const rng = opts.rng ?? Math.random;
  const s = clamp(opts.strength ?? 0.6, 0.2, 1);
  const dur = material === 'glass' ? 0.3 : material === 'metal' ? 0.4 : 0.2;
  const out = new Float32Array(Math.ceil(dur * sr));
  const hi = material === 'glass' ? [2600, 8500] : material === 'ceramic' ? [1500, 5000] : material === 'wood' ? [700, 2600] : material === 'metal' ? [600, 2400] : [900, 3200];
  addNoise(out, sr, rng, 0, 0.006, 0.8, 'bp', hi[1] * 0.55, 1.3);
  const n = 5 + Math.floor(rng() * 5);
  for (let i = 0; i < n; i++) {
    addPartial(out, sr, rng() * 0.035, logUni(rng, hi[0], hi[1]), range(rng, 0.008, 0.04), range(rng, 0.18, 0.5) * s, rng() * Math.PI * 2);
  }
  if (material === 'wood' || material === 'plastic') addSweep(out, sr, 0, range(rng, 180, 260), 110, 0.02, 0.4);
  if (material === 'fabric') { const b = new Float32Array(Math.ceil(0.16 * sr)); addNoise(b, sr, rng, 0, 0.04, 0.8, 'lp', 420, 0.7); return finalize(b, sr, 0.5); }
  return finalize(out, sr, 0.58);
}

/** 碎片落地/磕碰声：短、闷、带一点材质特征 */
export function synthThud(material: SoundMaterial, opts: SynthOpts = {}): Float32Array {
  const sr = opts.sr ?? 44100;
  const rng = opts.rng ?? Math.random;
  const s = clamp(opts.strength ?? 0.7, 0.2, 1);
  const dur = material === 'metal' ? 0.3 : material === 'glass' ? 0.16 : 0.12;
  const out = new Float32Array(Math.ceil(dur * sr));
  switch (material) {
    case 'wood':
      addSweep(out, sr, 0, range(rng, 105, 140), 80, 0.028, 0.8);
      addNoise(out, sr, rng, 0, 0.014, 0.5, 'bp', range(rng, 600, 900), 0.9);
      break;
    case 'ceramic':
      addPartial(out, sr, 0, logUni(rng, 2000, 3600), range(rng, 0.025, 0.05), 0.5, rng() * 6.28);
      addNoise(out, sr, rng, 0, 0.007, 0.4, 'bp', 2400, 1.2);
      addSweep(out, sr, 0, 150, 105, 0.018, 0.45);
      break;
    case 'glass':
      addPartial(out, sr, 0, logUni(rng, 3200, 6200), range(rng, 0.035, 0.06), 0.45, rng() * 6.28);
      addNoise(out, sr, rng, 0, 0.005, 0.4, 'hp', 3200, 0.7);
      break;
    case 'metal':
      addPartial(out, sr, 0, logUni(rng, 620, 1150), 0.16 * (0.5 + 0.5 * s), 0.5, rng() * 6.28);
      addPartial(out, sr, 0, logUni(rng, 620, 1150) * 2.76, 0.09, 0.24, rng() * 6.28);
      addNoise(out, sr, rng, 0, 0.005, 0.35, 'bp', 3000, 1.2);
      break;
    case 'fabric':
      addNoise(out, sr, rng, 0, 0.045, 0.85, 'lp', range(rng, 260, 340), 0.7);
      addSweep(out, sr, 0, 88, 68, 0.03, 0.45);
      break;
    case 'plastic':
      addNoise(out, sr, rng, 0, 0.009, 0.7, 'bp', range(rng, 1500, 2300), 1.5);
      addSweep(out, sr, 0, range(rng, 180, 240), 120, 0.02, 0.55);
      break;
  }
  return finalize(out, sr, (material === 'fabric' ? 0.5 : 0.62) * (0.55 + 0.45 * s));
}

/** 挥空/起手：扫频带通噪声 */
export function synthWhoosh(opts: SynthOpts & { dur?: number; f0?: number; f1?: number; q?: number } = {}): Float32Array {
  const sr = opts.sr ?? 44100;
  const rng = opts.rng ?? Math.random;
  const dur = opts.dur ?? 0.22;
  const f0 = opts.f0 ?? 280, f1 = opts.f1 ?? 1100, q = opts.q ?? 1.2;
  const n = Math.ceil(dur * sr);
  const out = new Float32Array(n);
  let low = 0, band = 0;
  for (let i = 0; i < n; i++) {
    const t = i / n;
    const fc = t < 0.42 ? f0 + (f1 - f0) * (t / 0.42) : f1 + (f0 * 0.75 - f1) * ((t - 0.42) / 0.58);
    const f = 2 * Math.sin((Math.PI * Math.min(fc, sr * 0.4)) / sr);
    const high = rng() * 2 - 1 - low - band / q;
    band += f * high;
    low += f * band;
    out[i] = band * Math.sin(Math.PI * t) ** 2;
  }
  return finalize(out, sr, 0.42);
}

/** 短促 UI 提示音 */
export function synthBlip(freq = 880, dur = 0.08, opts: SynthOpts = {}): Float32Array {
  const sr = opts.sr ?? 44100;
  const out = new Float32Array(Math.ceil(dur * sr));
  addPartial(out, sr, 0, freq, dur * 0.28, 0.8);
  addPartial(out, sr, 0, freq * 2, dur * 0.14, 0.25);
  return finalize(out, sr, 0.42);
}

/** 琶音提示（解锁道具、清空房间） */
export function synthChime(notes: number[] = [523.25, 659.25, 783.99], opts: SynthOpts & { gap?: number; tail?: number } = {}): Float32Array {
  const sr = opts.sr ?? 44100;
  const gap = opts.gap ?? 0.085;
  const tail = opts.tail ?? 0.55;
  const out = new Float32Array(Math.ceil((gap * notes.length + tail + 0.05) * sr));
  notes.forEach((f, i) => {
    const st = i * gap;
    addPartial(out, sr, st, f, 0.3, 0.55);
    addPartial(out, sr, st, f * 2, 0.16, 0.18);
    addPartial(out, sr, st, f * 3, 0.08, 0.08);
  });
  return finalize(out, sr, 0.55);
}

/** 工具摔倒/未解锁的否定音 */
export function synthDeny(opts: SynthOpts = {}): Float32Array {
  const sr = opts.sr ?? 44100;
  const out = new Float32Array(Math.ceil(0.16 * sr));
  addPartial(out, sr, 0, 196, 0.05, 0.7);
  addPartial(out, sr, 0.08, 147, 0.05, 0.7);
  return finalize(out, sr, 0.42);
}

// 给测试与调试用：固定种子生成
export function seeded(seed: number): () => number { return mulberry32(seed); }

/** 采样统计（测试用）：峰值、RMS、过零率 */
export function audioStats(a: Float32Array): { peak: number; rms: number; zcr: number; finite: boolean } {
  let peak = 0, sum = 0, zc = 0, finite = true;
  let prev = 0;
  for (let i = 0; i < a.length; i++) {
    const v = a[i];
    if (!Number.isFinite(v)) finite = false;
    const av = Math.abs(v);
    if (av > peak) peak = av;
    sum += v * v;
    if (i > 0 && ((v >= 0) !== (prev >= 0))) zc++;
    prev = v;
  }
  return { peak, rms: Math.sqrt(sum / Math.max(1, a.length)), zcr: zc / Math.max(1, a.length), finite };
}
