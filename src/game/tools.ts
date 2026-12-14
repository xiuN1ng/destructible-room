// 五种道具（武器）定义：冲量、范围、节奏、解锁门槛与挥击风格
export type ToolId = 'fist' | 'hammer' | 'bat' | 'pan' | 'sledge';
export type SwingStyle = 'jab' | 'vertical' | 'sweep' | 'overhead';

export interface ToolDef {
  id: ToolId;
  name: string;
  /** 键盘数字键 */
  key: string;
  /** 累计破坏值达到多少解锁（0 = 初始就有） */
  unlock: number;
  /** 砸中主目标的冲量（N·s） */
  impulse: number;
  /** 射线够得到的距离（m） */
  reach: number;
  /** 一次挥击的完整时长（s） */
  swingTime: number;
  /** 命中时刻（占 swingTime 的比例） */
  hitAt: number;
  /** 副目标的扇形半角（度） */
  arc: number;
  /** 副目标的距离上限（m） */
  radius: number;
  /** 副目标拿到的冲量系数 */
  splash: number;
  /** 一次最多带几个副目标 */
  maxTargets: number;
  /** 屏震强度 0..1 */
  shake: number;
  style: SwingStyle;
  whoosh: string;
  desc: string;
}

export const TOOLS: ToolDef[] = [
  { id: 'fist', name: '拳头', key: '1', unlock: 0, impulse: 4.5, reach: 1.25, swingTime: 0.3, hitAt: 0.42, arc: 22, radius: 0.28, splash: 0.3, maxTargets: 2, shake: 0.12, style: 'jab', whoosh: 'whoosh.light', desc: '快，但只够对付杯子和小摆件' },
  { id: 'hammer', name: '铁锤', key: '2', unlock: 0, impulse: 26, reach: 1.65, swingTime: 0.56, hitAt: 0.5, arc: 18, radius: 0.32, splash: 0.35, maxTargets: 2, shake: 0.42, style: 'vertical', whoosh: 'whoosh.medium', desc: '一把趁手的羊角锤，桌椅餐具通吃' },
  { id: 'bat', name: '棒球棍', key: '3', unlock: 400, impulse: 13, reach: 1.75, swingTime: 0.44, hitAt: 0.45, arc: 55, radius: 1.0, splash: 0.5, maxTargets: 6, shake: 0.34, style: 'sweep', whoosh: 'whoosh.medium', desc: '抡圆了扫一片，专治一排瓶瓶罐罐' },
  { id: 'pan', name: '平底锅', key: '4', unlock: 900, impulse: 18, reach: 1.55, swingTime: 0.48, hitAt: 0.45, arc: 58, radius: 1.05, splash: 0.55, maxTargets: 6, shake: 0.44, style: 'sweep', whoosh: 'whoosh.medium', desc: '又宽又响，敲什么都带一声金属回音' },
  { id: 'sledge', name: '大锤', key: '5', unlock: 1800, impulse: 62, reach: 1.85, swingTime: 0.95, hitAt: 0.56, arc: 24, radius: 0.75, splash: 0.45, maxTargets: 4, shake: 0.9, style: 'overhead', whoosh: 'whoosh.heavy', desc: '慢，但一下就能把餐桌砸塌' },
];

export function toolById(id: ToolId): ToolDef {
  return TOOLS.find((t) => t.id === id) ?? TOOLS[1];
}

/** 按累计破坏值算出的已解锁道具 */
export function unlockedIds(lifetime: number): ToolId[] {
  return TOOLS.filter((t) => t.unlock <= lifetime).map((t) => t.id);
}

/** 下一件待解锁的道具（全部解锁返回 null） */
export function nextUnlock(lifetime: number): { tool: ToolDef; remaining: number } | null {
  let best: ToolDef | null = null;
  for (const t of TOOLS) {
    if (t.unlock > lifetime && (!best || t.unlock < best.unlock)) best = t;
  }
  return best ? { tool: best, remaining: best.unlock - lifetime } : null;
}
