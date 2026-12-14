// 主题屋：每日轮换的「今日主题」+ 物品摆放 + 今日清单
import type { Placement } from '../objects/builders';
import { SAMPLE_PLACEMENTS } from '../objects/builders';

export interface ThemeDef {
  id: string;
  /** 主题名，例如「样板间」 */
  name: string;
  /** 开始页的一句话描述 */
  blurb: string;
  /** HUD 上的一句短签 */
  tag: string;
  placements: Placement[];
}

/** 每日轮换顺序（sample 只用于验收/调试，不进轮换） */
export const DAILY_THEMES = ['showroom', 'office', 'classroom'] as const;

/** 物品中文名（清单用；也用于物体定义缺省名） */
export const OBJECT_NAMES: Record<string, string> = {
  table: '餐桌', chair: '椅子', vase: '陶瓷花瓶', glass: '玻璃杯', lamp: '落地灯',
  plate: '陶瓷盘', bowl: '陶瓷碗', mug: '马克杯', frame: '相框', plant: '盆栽', mirror: '落地镜',
  officechair: '办公椅', monitor: '显示器', keyboard: '键盘', watercooler: '饮水机', cabinet: '文件柜',
  desk: '课桌', whiteboard: '白板',
};

const V = (objectId: string, x: number, y: number, z: number, rotationY = 0): Placement => ({ objectId, position: [x, y, z], rotationY });

/** 样板间 · 初版（5 件，验收脚本用） */
const sample: ThemeDef = {
  id: 'sample', name: '样板间', tag: '五件套', blurb: '最初的五件物品。', placements: SAMPLE_PLACEMENTS,
};

/** 样板间 · 完整 14 件 */
const showroom: ThemeDef = {
  id: 'showroom', name: '样板间', tag: '请勿触摸',
  blurb: '窗明几净，一尘不染，每样东西旁边都像立着一块「请勿触摸」的牌子。今天偏要。',
  placements: [
    V('table', -0.35, 0, -0.25, 0.1),
    V('chair', 0.62, 0, 0.45, -2.25),
    V('chair', -0.95, 0, 0.78, 2.0),
    V('vase', -0.62, 0.74, -0.4, 0.4),
    V('plate', -0.36, 0.74, -0.42, 0.3),
    V('plate', -0.42, 0.74, -0.12, -0.2),
    V('bowl', -0.12, 0.74, -0.3, 0.1),
    V('frame', 0.1, 0.74, -0.4, -0.25),
    V('glass', 0.02, 0.74, -0.02, 0),
    V('glass', -0.22, 0.74, 0.0, 0.6),
    V('mug', 0.14, 0.74, 0.0, 0.5),
    V('lamp', 1.35, 0, -1.75, 0),
    V('plant', -1.7, 0, -2.1, 0.4),
    V('mirror', -1.82, 0, -1.25, Math.PI / 2),
  ],
};

/** 加班办公室 · 13 件 */
const office: ThemeDef = {
  id: 'office', name: '加班办公室', tag: '凌晨一点',
  blurb: '凌晨一点，灯还亮着，办公室只剩你和十几件碍眼的东西。',
  placements: [
    V('table', -0.4, 0, -1.1, 0.04),
    V('officechair', -0.4, 0, -0.3, Math.PI + 0.08),
    V('monitor', -0.82, 0.74, -1.33, 0.06),
    V('monitor', -0.26, 0.74, -1.33, -0.05),
    V('keyboard', -0.52, 0.74, -0.94, 0.03),
    V('mug', -0.92, 0.74, -0.88, 0.2),
    V('mug', 0.13, 0.74, -0.82, 1.1),
    V('frame', 0.1, 0.74, -1.06, -0.3),
    V('glass', 0.17, 0.74, -1.3, 0.2),
    V('watercooler', 1.55, 0, -2.08, 0),
    V('cabinet', -1.85, 0, 0.4, Math.PI / 2),
    V('plant', -1.75, 0, -2.1, 0.9),
    V('lamp', 1.4, 0, -1.35, 0),
  ],
};

/** 放学后的教室 · 14 件 */
const classroom: ThemeDef = {
  id: 'classroom', name: '放学后的教室', tag: '值日生已走',
  blurb: '黑板擦干净了，值日生走了，整间教室归你。',
  placements: [
    V('desk', 0.0, 0, -1.5, Math.PI / 2),
    V('desk', 0.0, 0, -0.45, Math.PI / 2),
    V('desk', 0.0, 0, 0.6, Math.PI / 2),
    V('chair', 0.64, 0, -1.5, -Math.PI / 2),
    V('chair', 0.64, 0, -0.45, -Math.PI / 2),
    V('chair', 0.64, 0, 0.6, -Math.PI / 2),
    V('whiteboard', -1.72, 0, 0.1, Math.PI / 2),
    V('mug', 0.0, 0.75, -1.32, 0.3),
    V('glass', 0.05, 0.75, -0.34, 0),
    V('mug', -0.04, 0.75, 0.76, 1.0),
    V('frame', 0.02, 0.75, -0.62, Math.PI / 2),
    V('vase', -1.55, 0, 1.0, 0),
    V('plant', 1.72, 0, -2.05, 0.2),
    V('lamp', 1.5, 0, -1.3, 0),
  ],
};

export const THEMES: Record<string, ThemeDef> = { sample, showroom, office, classroom };

export function getTheme(id: string): ThemeDef {
  return THEMES[id] ?? showroom;
}

/** YYYY-MM-DD（本地日期） */
export function localDateStr(d: Date): string {
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 自 1970-01-01 起的日序号（按日历日，与时区无关） */
export function dayIndex(dateStr: string): number {
  const [y, m, d] = dateStr.split('-').map(Number);
  return Math.floor(Date.UTC(y, (m || 1) - 1, d || 1) / 86400000);
}

export function dailyThemeId(dateStr: string): string {
  const n = dayIndex(dateStr);
  const len = DAILY_THEMES.length;
  return DAILY_THEMES[((n % len) + len) % len];
}

export function addDays(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const t = new Date(Date.UTC(y, (m || 1) - 1, d || 1) + days * 86400000);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${t.getUTCFullYear()}-${p(t.getUTCMonth() + 1)}-${p(t.getUTCDate())}`;
}

export function nextThemeId(dateStr: string): string {
  return dailyThemeId(addDays(dateStr, 1));
}

export interface ChecklistEntry { objectId: string; label: string; total: number }

/** 今日清单：按摆放顺序把同种物品合并计数 */
export function checklistOf(theme: ThemeDef): ChecklistEntry[] {
  const out: ChecklistEntry[] = [];
  const idx = new Map<string, number>();
  for (const p of theme.placements) {
    const i = idx.get(p.objectId);
    if (i === undefined) {
      idx.set(p.objectId, out.length);
      out.push({ objectId: p.objectId, label: OBJECT_NAMES[p.objectId] ?? p.objectId, total: 1 });
    } else {
      out[i].total++;
    }
  }
  return out;
}

/** 日期 → 「12月15日 · 周一」 */
export function dateLabel(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${m}月${d}日 · 周${'日一二三四五六'[wd]}`;
}

export { OBJECT_NAMES as NAMES };
