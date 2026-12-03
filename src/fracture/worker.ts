// 破碎 Worker：预碎与运行时切割都在这里跑
import { initKernel } from '../geom/kernel';
import { prefracture, slice, type FractureRecipe, type Plane } from './core';
import type { RawSolid } from '../geom/mesh';

interface InitMsg { type: 'init'; wasmUrl: string }
interface PrefractureMsg { type: 'prefracture'; id: number; raw: RawSolid; recipe: FractureRecipe; seed: number }
interface SliceMsg { type: 'slice'; id: number; raw: RawSolid; planes: Plane[] }
type Msg = InitMsg | PrefractureMsg | SliceMsg;

// tsconfig 用的是 DOM 库，self 被当成 Window；这里按 Worker 的签名发消息
const post = (message: unknown, transfer: Transferable[] = []): void => {
  (self as unknown as { postMessage(m: unknown, t: Transferable[]): void }).postMessage(message, transfer);
};

function transferOf(parts: RawSolid[]): Transferable[] {
  return parts.flatMap((p) => [p.positions.buffer, p.triVerts.buffer, p.inner.buffer]);
}

self.onmessage = async (e: MessageEvent<Msg>) => {
  const msg = e.data;
  if (msg.type === 'init') {
    try {
      await initKernel(() => msg.wasmUrl);
      post({ type: 'ready' });
    } catch (err) {
      post({ type: 'init-error', error: String(err) });
    }
    return;
  }
  try {
    const t0 = performance.now();
    const parts = msg.type === 'prefracture' ? prefracture(msg.raw, msg.recipe, msg.seed) : slice(msg.raw, msg.planes);
    post({ type: msg.type, id: msg.id, parts, ms: performance.now() - t0 }, transferOf(parts));
  } catch (err) {
    post({ type: msg.type, id: msg.id, error: String(err) });
  }
};
