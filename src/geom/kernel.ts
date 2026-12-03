// manifold-3d 几何内核：浏览器与 Node 共用
import Module from 'manifold-3d';
import type { Manifold, ManifoldToplevel } from 'manifold-3d';

let wasm: ManifoldToplevel | null = null;

/** 初始化（幂等）。浏览器里由主线程或 Worker 各自调用一次 */
export async function initKernel(locateFile?: () => string): Promise<ManifoldToplevel> {
  if (!wasm) {
    wasm = await Module(locateFile ? { locateFile } : undefined);
    wasm.setup();
  }
  return wasm;
}

export function kernel(): ManifoldToplevel {
  if (!wasm) throw new Error('几何内核尚未初始化，请先 await initKernel()');
  return wasm;
}

export type { Manifold, ManifoldToplevel };
