// 物品总目录：构建器 + 中文名（不依赖几何内核，导入零成本）
import { BUILDERS } from './builders';
import { PROP_BUILDERS } from './props';
import type { ObjectDef } from './types';

export const ALL_BUILDERS: Record<string, () => ObjectDef> = { ...BUILDERS, ...PROP_BUILDERS };
