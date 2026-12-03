// 导出烘焙输入：房间壳体（带光照贴图布局）、装饰构件、天空 HDR
// 用法：npx tsx tools/export-room.ts [贴图边长=1024] [输出目录=bake]
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ALBEDO, SUN, buildShell, buildTrim, packLightmap, quadUV, skyRadiance, type ShellMaterial, type TrimMaterial } from '../src/room/room';

const size = Number(process.argv[2] || 1024);
const outDir = process.argv[3] || 'bake';
mkdirSync(outDir, { recursive: true });

const quads = buildShell();
const pad = 4;
const density = packLightmap(quads, size, pad);
const trim = buildTrim();

const room = {
  size, density, pad,
  quads: quads.map((q) => ({
    name: q.name, material: q.material, albedo: ALBEDO[q.material as ShellMaterial],
    corners: q.corners, uv: quadUV(q, size),
  })),
  trim: trim.map((t) => ({ name: t.name, material: t.material, albedo: ALBEDO[t.material as TrimMaterial], center: t.center, half: t.half })),
  sun: { direction: SUN.direction, irradiance: SUN.irradiance },
};
writeFileSync(join(outDir, 'room.json'), JSON.stringify(room, null, 1));

// 天空：equirect，three.js 约定（u = atan2(z, x)/2π + 0.5，v = asin(y)/π + 0.5），RGBE 编码
const W = 512, H = 256;
const hdr = Buffer.alloc(W * H * 4);
const toRgbe = (v: number, out: Buffer, o: number): void => {
  const m = Math.max(v, 0);
  if (m < 1e-32) { out[o] = out[o + 1] = out[o + 2] = out[o + 3] = 0; return; }
  const e = Math.ceil(Math.log2(m));
  const s = 256 / Math.pow(2, e);
  out[o] = Math.min(255, Math.floor(v * s));
  out[o + 1] = Math.min(255, Math.floor(v * s));
  out[o + 2] = Math.min(255, Math.floor(v * s));
  out[o + 3] = e + 128;
};
for (let j = 0; j < H; j++) {
  const lat = (0.5 - (j + 0.5) / H) * Math.PI;
  for (let i = 0; i < W; i++) {
    const lon = ((i + 0.5) / W - 0.5) * 2 * Math.PI;
    const d: [number, number, number] = [Math.cos(lat) * Math.cos(lon), Math.sin(lat), Math.cos(lat) * Math.sin(lon)];
    const c = skyRadiance(d);
    const o = (j * W + i) * 4;
    // RGBE 逐通道独立取指数会偏色，这里用统一指数
    const m = Math.max(c[0], c[1], c[2], 1e-32);
    const e = Math.ceil(Math.log2(m)), s = 256 / Math.pow(2, e);
    hdr[o] = Math.min(255, Math.floor(c[0] * s)); hdr[o + 1] = Math.min(255, Math.floor(c[1] * s)); hdr[o + 2] = Math.min(255, Math.floor(c[2] * s)); hdr[o + 3] = e + 128;
    void toRgbe;
  }
}
const header = Buffer.from(`#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${H} +X ${W}\n`, 'ascii');
writeFileSync(join(outDir, 'sky.hdr'), Buffer.concat([header, hdr]));

const used = quads.reduce((s, q) => s + q.lm![2] * q.lm![3], 0) / (size * size);
console.log(`房间已导出: ${quads.length} 个壳体四边形, ${trim.length} 个装饰构件, 光照贴图 ${size}px, 密度 ${density.toFixed(1)} px/m, 占用 ${(used * 100).toFixed(1)}%`);
console.log(`  输出: ${join(outDir, 'room.json')}, ${join(outDir, 'sky.hdr')}`);
