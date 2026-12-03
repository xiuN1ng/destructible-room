// 破碎任务的执行者：浏览器里走 Worker，Node 测试里直接同步执行
import { prefracture, slice, type FractureRecipe, type Plane } from '../fracture/core';
import type { RawSolid } from '../geom/mesh';

export interface Slicer {
  prefracture(raw: RawSolid, recipe: FractureRecipe, seed: number): Promise<RawSolid[]>;
  slice(raw: RawSolid, planes: Plane[]): Promise<RawSolid[]>;
}

/** 直接在当前线程执行（测试用；也作 Worker 不可用时的回退） */
export class DirectSlicer implements Slicer {
  prefracture(raw: RawSolid, recipe: FractureRecipe, seed: number): Promise<RawSolid[]> {
    return Promise.resolve(prefracture(raw, recipe, seed));
  }
  slice(raw: RawSolid, planes: Plane[]): Promise<RawSolid[]> {
    return Promise.resolve(slice(raw, planes));
  }
}

interface Pending { resolve: (parts: RawSolid[]) => void; reject: (e: unknown) => void }

/** 把破碎计算放进 Web Worker，主线程不卡顿 */
export class WorkerSlicer implements Slicer {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private constructor(private readonly worker: Worker) {
    worker.onmessage = (e: MessageEvent) => {
      const msg = e.data;
      if (msg.type === 'ready') return;
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error)); else p.resolve(msg.parts);
    };
    worker.onerror = (e) => { for (const p of this.pending.values()) p.reject(e); this.pending.clear(); };
  }

  static async create(wasmUrl: string): Promise<WorkerSlicer> {
    const worker = new Worker(new URL('../fracture/worker.ts', import.meta.url), { type: 'module' });
    const slicer = new WorkerSlicer(worker);
    await new Promise<void>((resolve, reject) => {
      const onMsg = (e: MessageEvent) => {
        if (e.data?.type === 'ready') { worker.removeEventListener('message', onMsg); resolve(); }
        else if (e.data?.type === 'init-error') { worker.removeEventListener('message', onMsg); reject(new Error(e.data.error)); }
      };
      worker.addEventListener('message', onMsg);
      worker.postMessage({ type: 'init', wasmUrl });
    });
    return slicer;
  }

  private run(msg: Record<string, unknown>, transfer: Transferable[]): Promise<RawSolid[]> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ ...msg, id }, transfer);
    });
  }

  // 输入不转移：主线程还要保留原网格（同一单元可能被再次查询）；只把结果转移回来
  prefracture(raw: RawSolid, recipe: FractureRecipe, seed: number): Promise<RawSolid[]> {
    return this.run({ type: 'prefracture', raw, recipe, seed }, []);
  }

  slice(raw: RawSolid, planes: Plane[]): Promise<RawSolid[]> {
    return this.run({ type: 'slice', raw, planes }, []);
  }
}
