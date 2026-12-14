import { describe, expect, it } from 'vitest';
import {
  SOUND_MATERIALS, synthFracture, synthSlice, synthThud, synthWhoosh, synthBlip, synthChime, synthDeny, audioStats, seeded,
} from '../src/audio/synth';
import { AudioEngine } from '../src/audio/audio';

describe('程序化音效合成', () => {
  it('六类材质碎裂声：非静音、有限、峰值不超 1、同种子可复现、不同种子有差异', () => {
    const stats: Record<string, { zcr: number; rms: number }> = {};
    for (const m of SOUND_MATERIALS) {
      const a = synthFracture(m, { rng: seeded(11), strength: 0.85 });
      const b = synthFracture(m, { rng: seeded(11), strength: 0.85 });
      const c = synthFracture(m, { rng: seeded(12), strength: 0.85 });
      const sa = audioStats(a);
      expect(sa.finite).toBe(true);
      expect(sa.peak).toBeGreaterThan(0.3);
      expect(sa.peak).toBeLessThanOrEqual(1.0001);
      expect(sa.rms).toBeGreaterThan(0.015);
      expect(a.length).toBeGreaterThan(44100 * 0.2);
      expect(a.length).toBeLessThan(44100 * 1.0);
      expect(Array.from(a.slice(0, 2000))).toEqual(Array.from(b.slice(0, 2000)));
      let diff = 0;
      for (let i = 0; i < 4000; i++) diff += Math.abs(a[i] - c[i]);
      expect(diff).toBeGreaterThan(0.5);
      stats[m] = sa;
    }
    console.log('过零率（越高越亮）:', Object.fromEntries(Object.entries(stats).map(([k, v]) => [k, +(v.zcr * 1000).toFixed(1)])));
    // 材质亮度排序：玻璃 > 陶瓷 > 木头；织物最闷
    expect(stats.glass.zcr).toBeGreaterThan(stats.ceramic.zcr);
    expect(stats.ceramic.zcr).toBeGreaterThan(stats.wood.zcr);
    expect(stats.fabric.zcr).toBeLessThan(stats.wood.zcr);
    expect(stats.glass.rms).toBeGreaterThan(0.01);
  });

  it('二次碎裂 / 落地 / 挥空 / UI 提示音：都有效且长度合理', () => {
    for (const m of SOUND_MATERIALS) {
      const s = audioStats(synthSlice(m, { rng: seeded(3) }));
      expect(s.finite && s.peak > 0.2 && s.rms > 0.008).toBe(true);
      const t = audioStats(synthThud(m, { rng: seeded(5), strength: 0.7 }));
      expect(t.finite && t.peak > 0.15 && t.peak <= 1.0001).toBe(true);
    }
    const w = synthWhoosh({ rng: seeded(9), dur: 0.2 });
    const ws = audioStats(w);
    expect(w.length).toBe(Math.ceil(0.2 * 44100));
    expect(ws.finite && ws.peak > 0.2 && ws.rms > 0.02).toBe(true);
    for (const a of [synthBlip(880), synthChime([523.25, 659.25, 783.99]), synthDeny({ rng: seeded(1) })]) {
      const s = audioStats(a);
      expect(s.finite && s.peak > 0.2 && s.peak <= 1.0001).toBe(true);
    }
  });

  it('AudioEngine：注册了全部音效名、变体可生成且有差异、播放写日志、静音不报错', () => {
    const eng = new AudioEngine();
    const names = eng.names();
    expect(names.length).toBe(SOUND_MATERIALS.length * 3 + 11);
    for (const m of SOUND_MATERIALS) {
      for (const k of ['fracture', 'slice', 'thud']) expect(eng.has(`${k}.${m}`)).toBe(true);
      const vs = eng.getVariants(`fracture.${m}`);
      expect(vs.length).toBe(3);
      expect(audioStats(vs[0]).finite && audioStats(vs[0]).peak > 0.3).toBe(true);
      expect(Array.from(vs[0].slice(0, 3000))).not.toEqual(Array.from(vs[1].slice(0, 3000)));
    }
    eng.play('fracture.glass', { gain: 0.5, pan: 0.3, rate: 1.1 });
    eng.play('unknown.sound');
    expect(eng.log.length).toBe(2);
    expect(eng.log[0].name).toBe('fracture.glass');
    expect(eng.log[0].gain).toBe(0.5);
    expect(eng.log[0].played).toBe(false); // 没有 AudioContext 时只记日志
    eng.setMuted(true);
    eng.play('ui.unlock');
    expect(eng.log.length).toBe(3);
  });
});
