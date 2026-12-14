// 新增可破坏物品（发泄屋的内容库）：陶瓷餐具、相框、盆栽、落地镜、办公椅、显示器、
// 键盘、饮水机、文件柜、课桌、白板。全部由水密图元程序化拼成，配预碎配方与关节。
import type { Manifold } from 'manifold-3d';
import { roundedBox, lathe, cylinder, translate, rotate } from '../geom/primitives';
import type { JointDef, ObjectDef, PieceDef } from './types';
import { piece, grainFrame, wood } from './builders';

/** 陶瓷盘 */
export function buildPlate(): ObjectDef {
  const profile: [number, number][] = [
    [0, 0], [0.07, 0], [0.112, 0.008], [0.125, 0.018], [0.124, 0.024], [0.108, 0.017], [0.07, 0.008], [0, 0.007],
  ];
  return {
    id: 'plate', name: '陶瓷盘',
    pieces: [piece('body', 'ceramic', lathe(profile, 44), { recipe: { count: 12 }, breakImpulse: 0.9 })],
    joints: [],
  };
}

/** 陶瓷碗 */
export function buildBowl(): ObjectDef {
  const profile: [number, number][] = [
    [0, 0], [0.04, 0], [0.062, 0.008], [0.082, 0.04], [0.092, 0.075], [0.09, 0.08], [0.08, 0.076], [0.071, 0.04], [0.052, 0.014], [0.034, 0.01], [0, 0.01],
  ];
  return {
    id: 'bowl', name: '陶瓷碗',
    pieces: [piece('body', 'ceramic', lathe(profile, 44), { recipe: { count: 14 }, breakImpulse: 1.0 })],
    joints: [],
  };
}

/** 马克杯 */
export function buildMug(): ObjectDef {
  const profile: [number, number][] = [
    [0, 0], [0.038, 0], [0.042, 0.006], [0.044, 0.095], [0.0405, 0.095], [0.038, 0.014], [0, 0.012],
  ];
  return {
    id: 'mug', name: '马克杯',
    pieces: [piece('body', 'ceramic', lathe(profile, 36), { recipe: { count: 10 }, breakImpulse: 0.8 })],
    joints: [],
  };
}

/** 相框：木框 + 玻璃面 + 背后的斜撑 */
export function buildFrame(): ObjectDef {
  const W = 0.24, H = 0.32;
  const pieces: PieceDef[] = [];
  const joints: JointDef[] = [];
  pieces.push(piece('frame', 'wood', translate(roundedBox(W, H, 0.02, 0.004, 3), [0, H / 2, 0]), {
    toMaterial: grainFrame('y', [0, 0, 0.01]), recipe: wood(4), breakImpulse: 6,
  }));
  pieces.push(piece('glass', 'glass', translate(roundedBox(W - 0.05, H - 0.05, 0.004, 0.0015, 2), [0, H / 2, 0.0105]), {
    recipe: { count: 8 }, breakImpulse: 0.35,
  }));
  // 斜撑：底端正好落在桌面（y=0），上端顶在木框背面
  pieces.push(piece('stand', 'wood', translate(rotate(roundedBox(0.03, 0.3, 0.012, 0.003, 2), [22, 0, 0]), [0, 0.1413, -0.072]), {
    toMaterial: grainFrame('y', [0, 0, 0.05]), recipe: wood(2), breakImpulse: 4,
  }));
  joints.push({ a: 'frame', b: 'glass', anchor: [0, H / 2, 0.0105], breakImpulse: 1.0 });
  joints.push({ a: 'frame', b: 'stand', anchor: [0, 0.26, -0.02], breakImpulse: 2.5 });
  return { id: 'frame', name: '相框', pieces, joints };
}

/** 盆栽：陶盆 + 木本枝干 + 五片木叶 */
export function buildPlant(): ObjectDef {
  const pieces: PieceDef[] = [];
  const joints: JointDef[] = [];
  const potH = 0.2;
  const potProfile: [number, number][] = [
    [0, 0], [0.065, 0], [0.085, 0.03], [0.095, 0.15], [0.103, 0.185], [0.1, 0.2], [0, 0.2],
  ];
  pieces.push(piece('pot', 'ceramic', lathe(potProfile, 40), { recipe: { count: 16 }, breakImpulse: 1.3 }));
  pieces.push(piece('stem', 'wood', translate(cylinder(0.011, 0.009, 0.5, 14), [0, potH + 0.25, 0]), {
    toMaterial: grainFrame('y', [0, 0.05, 0]), recipe: wood(2), breakImpulse: 2.2,
  }));
  joints.push({ a: 'pot', b: 'stem', anchor: [0, potH, 0], breakImpulse: 2.2 });
  const n = 5;
  for (let i = 0; i < n; i++) {
    const id = 'leaf' + i;
    const ang = (i / n) * Math.PI * 2 + 0.4;
    const y = potH + 0.2 + i * 0.065;
    const deg = (ang * 180) / Math.PI;
    const leaf = rotate(rotate(roundedBox(0.15, 0.004, 0.055, 0.0015, 2), [0, 0, 18]), [0, deg, 0]);
    pieces.push(piece(id, 'wood', translate(leaf, [Math.cos(ang) * 0.085, y, -Math.sin(ang) * 0.085]), {
      recipe: wood(2), breakImpulse: 1.2,
    }));
    joints.push({ a: 'stem', b: id, anchor: [Math.cos(ang) * 0.02, y, -Math.sin(ang) * 0.02], breakImpulse: 1.0 });
  }
  return { id: 'plant', name: '盆栽', pieces, joints };
}

/** 落地镜：木背板 + 镜面玻璃 + 两只脚 */
export function buildMirror(): ObjectDef {
  const W = 0.5, H = 1.5, foot = 0.05;
  const cy = foot + H / 2;
  const pieces: PieceDef[] = [];
  const joints: JointDef[] = [];
  pieces.push(piece('frame', 'wood', translate(roundedBox(W, H, 0.03, 0.008, 3), [0, cy, 0]), {
    toMaterial: grainFrame('y', [0, 0, 0.02]), recipe: wood(6), breakImpulse: 9,
  }));
  pieces.push(piece('glass', 'glass', translate(roundedBox(W - 0.07, H - 0.09, 0.005, 0.0015, 2), [0, cy, 0.019]), {
    recipe: { count: 22 }, breakImpulse: 0.8,
  }));
  for (const sx of [-1, 1]) {
    const id = 'foot' + (sx < 0 ? 'L' : 'R');
    pieces.push(piece(id, 'wood', translate(roundedBox(0.07, foot, 0.42, 0.006, 3), [sx * 0.19, foot / 2, 0]), {
      toMaterial: grainFrame('z', [0, 0, 0.05]), recipe: wood(2), breakImpulse: 4,
    }));
    joints.push({ a: 'frame', b: id, anchor: [sx * 0.19, foot, 0], breakImpulse: 5 });
  }
  joints.push({ a: 'frame', b: 'glass', anchor: [0, cy, 0.019], breakImpulse: 1.2 });
  return { id: 'mirror', name: '落地镜', pieces, joints };
}

/** 办公椅：织物坐垫与靠背 + 金属底座立柱 */
export function buildOfficeChair(): ObjectDef {
  const pieces: PieceDef[] = [];
  const joints: JointDef[] = [];
  pieces.push(piece('base', 'metal', translate(cylinder(0.27, 0.29, 0.045, 28), [0, 0.0225, 0]), { breakImpulse: Infinity }));
  pieces.push(piece('column', 'metal', translate(cylinder(0.03, 0.03, 0.33, 18), [0, 0.21, 0]), { breakImpulse: Infinity }));
  pieces.push(piece('seat', 'fabric', translate(roundedBox(0.46, 0.075, 0.46, 0.028, 5), [0, 0.435, 0]), { recipe: { count: 6 }, breakImpulse: 3 }));
  pieces.push(piece('back', 'fabric', translate(rotate(roundedBox(0.44, 0.5, 0.065, 0.026, 5), [-8, 0, 0]), [0, 0.79, -0.215]), { recipe: { count: 6 }, breakImpulse: 3 }));
  joints.push({ a: 'base', b: 'column', anchor: [0, 0.045, 0], breakImpulse: 8 });
  joints.push({ a: 'column', b: 'seat', anchor: [0, 0.395, 0], breakImpulse: 6 });
  joints.push({ a: 'seat', b: 'back', anchor: [0, 0.48, -0.2], breakImpulse: 3.5 });
  return { id: 'officechair', name: '办公椅', pieces, joints };
}

/** 显示器：玻璃屏幕 + 塑料背壳 + 金属底座支架 */
export function buildMonitor(): ObjectDef {
  const pieces: PieceDef[] = [];
  const joints: JointDef[] = [];
  pieces.push(piece('base', 'metal', translate(roundedBox(0.22, 0.016, 0.16, 0.005, 3), [0, 0.008, 0]), { breakImpulse: Infinity }));
  pieces.push(piece('neck', 'metal', translate(roundedBox(0.045, 0.17, 0.03, 0.005, 3), [0, 0.1, -0.01]), { breakImpulse: Infinity }));
  pieces.push(piece('shell', 'plastic', translate(roundedBox(0.56, 0.34, 0.035, 0.01, 3), [0, 0.315, -0.028]), { recipe: { count: 12 }, breakImpulse: 5 }));
  pieces.push(piece('screen', 'glass', translate(roundedBox(0.53, 0.31, 0.008, 0.002, 2), [0, 0.315, -0.006]), { recipe: { count: 20 }, breakImpulse: 0.9 }));
  joints.push({ a: 'base', b: 'neck', anchor: [0, 0.016, 0], breakImpulse: 8 });
  joints.push({ a: 'neck', b: 'shell', anchor: [0, 0.185, -0.02], breakImpulse: 6 });
  joints.push({ a: 'shell', b: 'screen', anchor: [0, 0.315, -0.006], breakImpulse: 1.5 });
  return { id: 'monitor', name: '显示器', pieces, joints };
}

/** 键盘 */
export function buildKeyboard(): ObjectDef {
  return {
    id: 'keyboard', name: '键盘',
    pieces: [piece('body', 'plastic', translate(roundedBox(0.42, 0.02, 0.145, 0.006, 3), [0, 0.011, 0]), { recipe: { count: 12 }, breakImpulse: 1.6 })],
    joints: [],
  };
}

/** 饮水机：塑料机身 + 玻璃水桶 */
export function buildWaterCooler(): ObjectDef {
  const pieces: PieceDef[] = [];
  pieces.push(piece('body', 'plastic', translate(roundedBox(0.32, 0.92, 0.3, 0.02, 4), [0, 0.46, 0]), { recipe: { count: 10 }, breakImpulse: 6 }));
  const bottle: [number, number][] = [
    [0, 0], [0.1, 0], [0.13, 0.03], [0.134, 0.27], [0.105, 0.32], [0.04, 0.345], [0.036, 0.385], [0, 0.385],
  ];
  pieces.push(piece('bottle', 'glass', translate(lathe(bottle, 40), [0, 0.93, 0]), { recipe: { count: 26 }, breakImpulse: 1.0 }));
  const joints: JointDef[] = [{ a: 'body', b: 'bottle', anchor: [0, 0.92, 0], breakImpulse: 4 }];
  return { id: 'watercooler', name: '饮水机', pieces, joints };
}

/** 文件柜：木柜体 + 三层抽屉 + 金属拉手 */
export function buildCabinet(): ObjectDef {
  const pieces: PieceDef[] = [];
  const joints: JointDef[] = [];
  const H = 1.15;
  pieces.push(piece('body', 'wood', translate(roundedBox(0.5, H, 0.42, 0.01, 3), [0, H / 2, 0]), {
    toMaterial: grainFrame('y', [0, 0.02, 0.03]), recipe: wood(10), breakImpulse: 15,
  }));
  for (let i = 0; i < 3; i++) {
    const y = 0.25 + i * 0.33;
    const d = 'drawer' + i;
    pieces.push(piece(d, 'wood', translate(roundedBox(0.44, 0.29, 0.022, 0.005, 3), [0, y, 0.222]), {
      toMaterial: grainFrame('x', [0, y, 0.2]), recipe: wood(2), breakImpulse: 5,
    }));
    const h = 'handle' + i;
    pieces.push(piece(h, 'metal', translate(roundedBox(0.14, 0.02, 0.022, 0.004, 2), [0, y + 0.085, 0.244]), { breakImpulse: Infinity }));
    joints.push({ a: 'body', b: d, anchor: [0, y, 0.2], breakImpulse: 3.5 });
    joints.push({ a: d, b: h, anchor: [0, y + 0.085, 0.235], breakImpulse: 2 });
  }
  return { id: 'cabinet', name: '文件柜', pieces, joints };
}

/** 课桌：小号书桌 + 桌斗 */
export function buildDesk(): ObjectDef {
  const W = 0.9, D = 0.5, H = 0.75, T = 0.03;
  const legH = H - T;
  const lx = W / 2 - 0.06, lz = D / 2 - 0.06;
  const pieces: PieceDef[] = [];
  const joints: JointDef[] = [];
  pieces.push(piece('top', 'wood', translate(roundedBox(W, T, D, 0.006, 3), [0, H - T / 2, 0]), {
    toMaterial: grainFrame('x', [0, -0.2, 0.05]), recipe: wood(10), breakImpulse: 16,
  }));
  let n = 0;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const id = 'leg' + n++;
    pieces.push(piece(id, 'wood', translate(roundedBox(0.05, legH, 0.05, 0.005, 3), [sx * lx, legH / 2, sz * lz]), {
      toMaterial: grainFrame('y', [0, 0.01, 0.01]), recipe: wood(3), breakImpulse: 8,
    }));
    joints.push({ a: 'top', b: id, anchor: [sx * lx, legH, sz * lz], breakImpulse: 8 });
  }
  pieces.push(piece('bookbox', 'wood', translate(roundedBox(0.5, 0.1, 0.3, 0.008, 3), [0, legH - 0.08, 0]), {
    toMaterial: grainFrame('x', [0, 0.3, -0.1]), recipe: wood(4), breakImpulse: 9,
  }));
  joints.push({ a: 'top', b: 'bookbox', anchor: [0, legH - 0.03, 0], breakImpulse: 8 });
  return { id: 'desk', name: '课桌', pieces, joints };
}

/** 白板：玻璃板面 + 木横梁与笔槽 + 两条木腿与两只脚 */
export function buildWhiteboard(): ObjectDef {
  const pieces: PieceDef[] = [];
  const joints: JointDef[] = [];
  const BW = 1.2, BH = 0.8, yc = 1.07;
  const legX = BW / 2 + 0.01;
  pieces.push(piece('board', 'glass', translate(roundedBox(BW, BH, 0.016, 0.004, 3), [0, yc, 0]), { recipe: { count: 26 }, breakImpulse: 1.1 }));
  pieces.push(piece('topbar', 'wood', translate(roundedBox(BW + 0.06, 0.04, 0.04, 0.006, 2), [0, yc + BH / 2 + 0.025, 0]), {
    toMaterial: grainFrame('x', [0, 0.1, 0.1]), recipe: wood(2), breakImpulse: 6,
  }));
  pieces.push(piece('tray', 'wood', translate(roundedBox(BW + 0.06, 0.03, 0.09, 0.006, 2), [0, yc - BH / 2 - 0.02, 0.04]), {
    toMaterial: grainFrame('x', [0, 0.3, -0.2]), recipe: wood(2), breakImpulse: 6,
  }));
  for (const sx of [-1, 1]) {
    const s = sx < 0 ? 'L' : 'R';
    const legTop = yc + BH / 2;
    const legH = legTop - 0.05;
    pieces.push(piece('leg' + s, 'wood', translate(roundedBox(0.05, legH, 0.05, 0.005, 3), [sx * legX, 0.05 + legH / 2, -0.035]), {
      toMaterial: grainFrame('y', [0, 0.01, 0.02]), recipe: wood(3), breakImpulse: 8,
    }));
    pieces.push(piece('foot' + s, 'wood', translate(roundedBox(0.07, 0.05, 0.5, 0.006, 3), [sx * legX, 0.025, -0.03]), {
      toMaterial: grainFrame('z', [0, 0.05, 0]), recipe: wood(2), breakImpulse: 5,
    }));
    joints.push({ a: 'topbar', b: 'leg' + s, anchor: [sx * legX, legTop, -0.03], breakImpulse: 5 });
    joints.push({ a: 'tray', b: 'leg' + s, anchor: [sx * legX, yc - BH / 2, -0.01], breakImpulse: 5 });
    joints.push({ a: 'leg' + s, b: 'foot' + s, anchor: [sx * legX, 0.05, -0.03], breakImpulse: 6 });
    joints.push({ a: 'board', b: 'leg' + s, anchor: [sx * legX, yc, -0.02], breakImpulse: 1.5 });
  }
  return { id: 'whiteboard', name: '白板', pieces, joints };
}

export const PROP_BUILDERS: Record<string, () => ObjectDef> = {
  plate: buildPlate, bowl: buildBowl, mug: buildMug, frame: buildFrame, plant: buildPlant, mirror: buildMirror,
  officechair: buildOfficeChair, monitor: buildMonitor, keyboard: buildKeyboard, watercooler: buildWaterCooler,
  cabinet: buildCabinet, desk: buildDesk, whiteboard: buildWhiteboard,
};

export type { Manifold };
