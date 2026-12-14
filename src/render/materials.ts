// 程序化材质库（TSL）。可破坏物体只依赖「材质空间坐标」matPos，
// 所以完整物体与碎片共用同一个材质、纹理在断面处自然连续（立体纹理）。
import * as THREE from 'three/webgpu';
import {
  attribute, positionWorld, positionLocal, vec2, vec3, float, color, mix, smoothstep, fract, floor, sin, max, clamp, dot, normalize, length,
  mx_noise_float, bumpMap, uniform,
} from 'three/tsl';
import type { MaterialId } from '../objects/types';
import { SUN, type ShellMaterial, type TrimMaterial } from '../room/room';

/** 灯光开关（灯泡、点光源共用） */
export const lampOn = uniform(1.0);

// three 0.187 的 TSL 类型对节点转换卡得很严（Node<"float"> 不能直接传给 sin / mix 等），
// 这里把用到的节点函数包一层宽松类型；着色器图在运行时编译。
type N = any;
const attr = (name: string): N => attribute(name, 'vec3');
const attrF = (name: string): N => attribute(name, 'float');
const v2 = (x: N, y: N): N => vec2(x, y);
const v3 = (x: N, y: N, z: N): N => vec3(x, y, z);
const fl = (x: number): N => float(x);
const col = (hex: number): N => color(hex);
const mixN = (a: N, b: N, t: N): N => mix(a, b, t);
const sstep = (a: N, b: N, x: N): N => smoothstep(a, b, x);
const fractN = (x: N): N => fract(x);
const floorN = (x: N): N => floor(x);
const sinN = (x: N): N => sin(x);
const maxN = (a: N, b: N): N => max(a, b);
const clampN = (x: N, a: number, b: number): N => clamp(x, a, b);
const dotN = (a: N, b: N): N => dot(a, b);
const normN = (x: N): N => normalize(x);
const lenN = (x: N): N => length(x);
const noise = (x: N): N => mx_noise_float(x);
/** 凹凸：高度以米为单位 */
const bump = (height: N): N => bumpMap(height, float(1.0));

const hash1 = (x: N): N => fractN(sinN(x.mul(127.1)).mul(43758.5453));
const hash2 = (v: N): N => fractN(sinN(dotN(v, v2(127.1, 311.7))).mul(43758.5453));
/** 1 - smoothstep：靠近上边界时落到 0 */
const falloff = (x: N, a: number, b: number): N => fl(1.0).sub(sstep(a, b, x));

/** 立体木纹：p 的 X 为顺纹方向，(y, z) 为原木截面坐标 */
function woodPattern(p: N, light: number, dark: number) {
  const warp = noise(p.mul(v3(1.2, 5.0, 5.0))).mul(0.02).add(noise(p.mul(v3(5.0, 24.0, 24.0))).mul(0.004));
  const r = lenN(v2(p.y, p.z)).add(warp);
  const ring = fractN(r.mul(110.0));
  const late = sstep(0.45, 0.9, ring).mul(falloff(ring, 0.94, 1.0));
  const fiber = noise(p.mul(v3(5.0, 160.0, 160.0)));
  const pore = sstep(0.74, 0.92, noise(p.mul(v3(24.0, 520.0, 520.0))));
  const tone = noise(p.mul(v3(0.7, 2.5, 2.5))).mul(0.5).add(0.5);
  // 年轮、纤维、棕眼都只做轻微对比：太重会像斑马纹
  const t = clampN(late.mul(0.42).add(fiber.mul(0.1)).add(pore.mul(0.16)), 0.0, 1.0);
  const c = mixN(col(light), col(dark), t).mul(mixN(fl(0.92), fl(1.06), tone));
  return { c, late, fiber, pore };
}

function makeWood(): THREE.Material {
  const p = attr('matPos');
  const inner = attrF('inner');
  const w = woodPattern(p, 0xb9925f, 0x7a5230);
  const m = new THREE.MeshPhysicalNodeMaterial();
  // 断面：同一条立体木纹，但更浅、更糙
  m.colorNode = mixN(w.c, w.c.mul(1.15).add(0.02), inner);
  m.roughnessNode = mixN(fl(0.42).add(w.late.mul(0.1)), fl(0.88), inner);
  m.clearcoatNode = inner.oneMinus().mul(0.25);
  m.clearcoatRoughness = 0.35;
  m.normalNode = bump(w.late.mul(-0.00006).add(w.fiber.mul(0.00004)).sub(w.pore.mul(0.0001)));
  return m;
}

function makeCeramic(): THREE.Material {
  const p = attr('matPos');
  const inner = attrF('inner');
  const glaze = col(0xdfe6dc).mul(fl(1.0).add(noise(p.mul(14.0)).mul(0.04)));
  const bisque = col(0xd8d0c0).mul(fl(1.0).add(noise(p.mul(220.0)).mul(0.06)));
  const m = new THREE.MeshPhysicalNodeMaterial();
  // 断面：没有釉的素坯
  m.colorNode = mixN(glaze, bisque, inner);
  m.roughnessNode = mixN(fl(0.16), fl(0.92), inner);
  m.clearcoatNode = inner.oneMinus();
  m.clearcoatRoughness = 0.05;
  m.normalNode = bump(noise(p.mul(260.0)).mul(0.00004).mul(inner));
  return m;
}

function makeGlass(): THREE.Material {
  const inner = attrF('inner');
  const m = new THREE.MeshPhysicalNodeMaterial();
  // 断面（玻璃的断口）更糙、更绿、更不透：碎片落在地上才看得见
  m.colorNode = mixN(col(0xf2fbf7), col(0xbfe0d2), inner);
  m.roughnessNode = mixN(fl(0.03), fl(0.42), inner);
  m.transmissionNode = mixN(fl(1.0), fl(0.55), inner);
  m.ior = 1.5;
  m.thickness = 0.006;
  m.attenuationColor = new THREE.Color(0xb8dccb);
  m.attenuationDistance = 0.12;
  m.envMapIntensity = 1.6;
  return m;
}

function makeBulb(): THREE.Material {
  const m = new THREE.MeshStandardNodeMaterial();
  m.colorNode = col(0xfff6e6);
  m.roughness = 0.3;
  m.emissiveNode = col(0xffc98a).mul(lampOn.mul(8.0));
  return m;
}

/** 磨砂玻璃灯罩：半透光的乳白，点亮时自己发亮 */
function makeFrosted(): THREE.Material {
  const inner = attrF('inner');
  const m = new THREE.MeshPhysicalNodeMaterial();
  m.colorNode = mixN(col(0xf3eee4), col(0xe6e0d2), inner);
  m.roughnessNode = mixN(fl(0.55), fl(0.85), inner);
  m.transmissionNode = mixN(fl(0.5), fl(0.15), inner);
  m.ior = 1.45;
  m.thickness = 0.012;
  m.emissiveNode = col(0xffc98a).mul(lampOn.mul(mixN(fl(1.6), fl(0.4), inner)));
  return m;
}

function makeMetal(): THREE.Material {
  const p = attr('matPos');
  const n = noise(p.mul(v3(60.0, 600.0, 60.0)));
  const m = new THREE.MeshStandardNodeMaterial();
  m.colorNode = col(0xb8935a).mul(fl(1.0).add(n.mul(0.05)));
  m.metalness = 1.0;
  m.roughnessNode = fl(0.3).add(n.mul(0.06));
  return m;
}

function makeFabric(): THREE.Material {
  const p = attr('matPos');
  const inner = attrF('inner');
  const weave = sinN(p.x.mul(800.0)).mul(sinN(p.z.mul(800.0))).mul(0.5).add(0.5);
  const cloth = col(0x4f6272).mul(fl(0.85).add(weave.mul(0.2)).add(noise(p.mul(30.0)).mul(0.08)));
  // 断面：露出的海绵
  const foam = col(0xe9dcae).mul(fl(1.0).add(noise(p.mul(300.0)).mul(0.12)));
  const m = new THREE.MeshPhysicalNodeMaterial();
  m.colorNode = mixN(cloth, foam, inner);
  m.roughnessNode = mixN(fl(0.95), fl(1.0), inner);
  m.sheenNode = inner.oneMinus().mul(0.6);
  m.sheenRoughness = 0.5;
  m.sheenColor = new THREE.Color(0x9fb2c2);
  m.normalNode = bump(weave.mul(0.00012).mul(inner.oneMinus()).add(noise(p.mul(300.0)).mul(0.0002).mul(inner)));
  return m;
}

/** 塑料：米白外壳，断面更白更糙（键盘、显示器背壳、饮水机机身） */
function makePlastic(): THREE.Material {
  const p = attr('matPos');
  const inner = attrF('inner');
  const n = noise(p.mul(36.0));
  const base = col(0xd3cdc1).mul(fl(1.0).add(n.mul(0.035)));
  const cut = col(0xeceae3).mul(fl(1.0).add(noise(p.mul(280.0)).mul(0.06)));
  const m = new THREE.MeshPhysicalNodeMaterial();
  m.colorNode = mixN(base, cut, inner);
  m.roughnessNode = mixN(fl(0.4), fl(0.86), inner);
  m.clearcoatNode = inner.oneMinus().mul(0.28);
  m.clearcoatRoughness = 0.28;
  m.normalNode = bump(n.mul(0.00004));
  return m;
}

export type UnitMaterialKey = MaterialId | 'bulb' | 'frosted';

export function makeUnitMaterials(): Record<UnitMaterialKey, THREE.Material> {
  return { wood: makeWood(), ceramic: makeCeramic(), glass: makeGlass(), metal: makeMetal(), fabric: makeFabric(), plastic: makePlastic(), bulb: makeBulb(), frosted: makeFrosted() };
}

/** 房间壳体材质（带光照贴图）：木地板、墙面、天花板、窗洞侧壁 */
export function makeShellMaterial(kind: ShellMaterial, lightMap: THREE.Texture): THREE.Material {
  const wp: N = positionWorld;
  const m = new THREE.MeshStandardNodeMaterial();
  if (kind === 'floor') {
    // 木地板：板条沿 Z，每块板有自己的木纹与色差，板缝压暗并下凹
    const pw = 0.125, pl = 1.3;
    const ix = floorN(wp.x.div(pw));
    const fx = fractN(wp.x.div(pw));
    const zc = wp.z.add(hash1(ix).mul(7.31));
    const iz = floorN(zc.div(pl));
    const fz = fractN(zc.div(pl));
    const seed = hash2(v2(ix, iz));
    const gap = sstep(0.0, 0.012, fx).mul(falloff(fx, 0.988, 1.0)).mul(sstep(0.0, 0.0025, fz)).mul(falloff(fz, 0.9975, 1.0));
    const q = v3(wp.z.add(seed.mul(13.0)), wp.x.sub(ix.add(0.5).mul(pw)).add(seed.mul(0.4)).add(0.3), seed.mul(5.0));
    const w = woodPattern(q, 0xad8759, 0x7b5634);
    m.colorNode = w.c.mul(fl(0.9).add(seed.mul(0.18))).mul(mixN(fl(0.25), fl(1.0), gap));
    m.roughnessNode = fl(0.38).add(w.late.mul(0.1)).add(gap.oneMinus().mul(0.4));
    m.normalNode = bump(w.late.mul(-0.0001).add(w.fiber.mul(0.00005)).sub(gap.oneMinus().mul(0.0006)));
  } else {
    const base = kind === 'wall' ? 0xe6e1d6 : kind === 'ceiling' ? 0xdedbd3 : 0xe2ded4;
    const n1 = noise(wp.mul(1.1));
    const n2 = noise(wp.mul(38.0));
    m.colorNode = col(base).mul(fl(1.0).add(n1.mul(0.035)).add(n2.mul(0.012)));
    m.roughnessNode = fl(0.9);
    m.normalNode = bump(n2.mul(0.00012).add(n1.mul(0.0003)));
  }
  m.lightMap = lightMap;
  // Cycles 烘出的漫反射（不含反照率）是 E/π，乘 π 还原成辐照度
  m.lightMapIntensity = Math.PI;
  return m;
}

/** 装饰构件材质（不烘焙，由环境探针照亮） */
export function makeTrimMaterial(kind: TrimMaterial): THREE.Material {
  const wp: N = positionWorld;
  const m = new THREE.MeshStandardNodeMaterial();
  if (kind === 'door') {
    const w = woodPattern(v3(wp.y, wp.z, wp.x), 0x9a7650, 0x5f3f24);
    m.colorNode = w.c;
    m.roughnessNode = fl(0.5);
  } else if (kind === 'metal') {
    m.colorNode = col(0xb8935a);
    m.metalness = 1.0;
    m.roughness = 0.3;
  } else if (kind === 'sill') {
    m.colorNode = col(0xd9d5cc).mul(fl(1.0).add(noise(wp.mul(9.0)).mul(0.03)));
    m.roughness = 0.35;
  } else {
    m.colorNode = col(0xeceae4);
    m.roughness = 0.45;
  }
  return m;
}

/** 窗玻璃 */
export function makePaneMaterial(): THREE.Material {
  const m = new THREE.MeshPhysicalNodeMaterial();
  m.colorNode = col(0xf4fbf8);
  m.roughness = 0.02;
  m.transmission = 1.0;
  m.ior = 1.5;
  m.thickness = 0.006;
  return m;
}

/** 程序化天空（与 room.ts 的 skyRadiance 同一公式；窗外与烘焙用的是同一片天） */
export function makeSkyMaterial(): THREE.Material {
  const d = normN(positionLocal);
  const y = d.y;
  const t = maxN(y, 0.0).pow(0.45);
  const base = mixN(v3(1.25, 1.55, 2.0), v3(0.35, 0.6, 1.2), t);
  const c = maxN(dotN(d, v3(-SUN.direction[0], -SUN.direction[1], -SUN.direction[2])), 0.0);
  const glow = c.pow(12.0).mul(2.2).add(c.pow(180.0).mul(14.0));
  const sky = base.add(glow.mul(v3(1.0, 0.93, 0.8)));
  const m = new THREE.MeshBasicNodeMaterial();
  m.colorNode = mixN(sky, v3(0.32, 0.3, 0.27), clampN(y.mul(-5.0), 0.0, 1.0));
  m.side = THREE.BackSide;
  m.depthWrite = false;
  return m;
}
