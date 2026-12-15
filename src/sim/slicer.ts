// 破碎任务的执行者：浏览器里走 Worker，Node 测试里直接同步执行
import { prefracture, slice, type FractureRecipe, type Plane } from '../fracture/core';
import type { RawSolid } from '../geom/mesh';
import { assetText } from '../core/assets';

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
    // 单文件部署时 Worker 源码内嵌在页面里，用 Blob 起；否则按打包后的文件地址起
    // （两条分支分开写：Vite 只会静态识别 new Worker(new URL('...'), …) 这种形状并打出 worker 文件）
    const inlined = assetText('worker');
    let blobUrl: string | null = null;
    let worker: Worker;
    if (inlined) {
      blobUrl = URL.createObjectURL(new Blob([inlined], { type: 'text/javascript' }));
      worker = new Worker(blobUrl, { type: 'module' });
    } else {
      worker = new Worker(new URL('../fracture/worker.ts', import.meta.url), { type: 'module' });
    }
    const slicer = new WorkerSlicer(worker);
    try {
      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const finish = (err?: Error): void => {
          if (settled) return;
          settled = true;
          worker.removeEventListener('message', onMsg);
          worker.removeEventListener('error', onErr);
          clearTimeout(timer);
          if (err) reject(err); else resolve();
        };
        const onMsg = (e: MessageEvent): void => {
          if (e.data?.type === 'ready') finish();
          else if (e.data?.type === 'init-error') finish(new Error(String(e.data.error)));
        };
        const onErr = (): void => finish(new Error('破碎 Worker 加载失败'));
        const timer = setTimeout(() => finish(new Error('破碎 Worker 初始化超时')), 15000);
        worker.addEventListener('message', onMsg);
        worker.addEventListener('error', onErr);
        worker.postMessage({ type: 'init', wasmUrl });
      });
    } catch (err) {
      worker.terminate();
      throw err;
    } finally {
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    }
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
