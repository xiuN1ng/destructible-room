// 入口：初始化各子系统、摆放样板间、运行主循环
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import wasmUrl from 'manifold-3d/manifold.wasm?url';
import { initKernel } from './geom/kernel';
import { PhysicsWorld } from './physics/world';
import { Sim, SIM } from './sim/sim';
import { DirectSlicer, WorkerSlicer, type Slicer } from './sim/slicer';
import { prepareObject } from './sim/prepare';
import { BUILDERS, SAMPLE_PLACEMENTS } from './objects/builders';
import { roomColliders, ROOM } from './room/room';
import { View } from './render/view';
import { loadLightmap } from './render/lightmap';
import { buildRoomView } from './render/room';
import { Grabber } from './interaction/grab';
import { Hud } from './ui/hud';
import type { Vec3 } from './core/math';
import { acceptanceReport, runAbuse } from './debug/acceptance';

const params = new URLSearchParams(location.search);
/** 无头模式：不启动主循环，由外部脚本通过 window.__room 逐步推进并截图 */
const headless = params.has('headless');

async function boot(): Promise<void> {
  const canvas = document.getElementById('view') as HTMLCanvasElement;
  const loading = document.getElementById('loading')!;
  const status = document.getElementById('status')!;
  const say = (t: string): void => { status.textContent = t; };
  const width = headless ? Number(params.get('w') || 1280) : window.innerWidth;
  const height = headless ? Math.round((width * 9) / 16) : window.innerHeight;
  const t0 = performance.now();

  say('初始化渲染器…');
  const view = await View.create(canvas, width, height);

  say('初始化几何内核与物理引擎…');
  await initKernel(() => wasmUrl);
  const world = await PhysicsWorld.create();
  for (const c of roomColliders()) world.addStaticBox(c.center, c.half);
  let slicer: Slicer;
  try {
    slicer = await WorkerSlicer.create(wasmUrl);
  } catch (err) {
    console.warn('破碎 Worker 不可用，改为主线程切割', err);
    slicer = new DirectSlicer();
  }
  const sim = new Sim(world, slicer);

  say('加载烘焙光照…');
  const lightMap = await loadLightmap('./lightmap.bin.gz');
  const room = buildRoomView(lightMap);
  view.scene.add(room.group);

  for (let i = 0; i < SAMPLE_PLACEMENTS.length; i++) {
    const p = SAMPLE_PLACEMENTS[i];
    say(`生成并预碎 ${p.objectId}（${i + 1}/${SAMPLE_PLACEMENTS.length}）…`);
    sim.addObject(await prepareObject(BUILDERS[p.objectId](), slicer, 7), p);
    view.units.sync(sim);
  }

  say('采集环境光…');
  view.captureEnv(...room.trimMaterials);
  let roomMeshCount = 0;
  room.group.traverse((o) => { if ((o as { isMesh?: boolean }).isMesh) roomMeshCount++; });

  const controls = new OrbitControls(view.camera, canvas);
  controls.target.set(0, 0.85, -0.3);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.minDistance = 0.5;
  controls.maxDistance = 4.2;
  controls.maxPolarAngle = Math.PI * 0.52;
  controls.enablePan = false;
  controls.update();
  new Grabber(sim, view.camera, canvas, controls);
  const hud = new Hud(document.getElementById('hud')!);

  const clampCamera = (): void => {
    const p = view.camera.position;
    p.x = Math.min(ROOM.hx - 0.15, Math.max(-ROOM.hx + 0.15, p.x));
    p.y = Math.min(ROOM.h - 0.15, Math.max(0.2, p.y));
    p.z = Math.min(ROOM.hz - 0.15, Math.max(-ROOM.hz + 0.15, p.z));
  };

  const api = {
    ready: true,
    bootMs: performance.now() - t0,
    sim,
    view,
    /** 推进 n 个物理步（每个步后让 Worker 的切割结果落地） */
    step: async (n: number): Promise<void> => {
      for (let i = 0; i < n; i++) {
        sim.step(SIM.dt);
        await new Promise((r) => setTimeout(r, 0));
      }
      sim.events.length = 0;
      view.units.sync(sim);
      view.updateLamp(sim, n * SIM.dt);
    },
    render: (): void => view.render(),
    capture: (): Promise<string> => view.capture(),
    throwObject: (id: string, v: Vec3, w: Vec3 = [0, 0, 0]): void => {
      for (const b of sim.bodies.values()) if (b.object.def.id === id) world.setVelocity(b.id, v, w);
    },
    setCamera: (pos: Vec3, target: Vec3): void => {
      view.camera.position.set(pos[0], pos[1], pos[2]);
      controls.target.set(target[0], target[1], target[2]);
      controls.update();
    },
    /** 把镜头对准某件物品（取其所有单元的平均位置），offset 为镜头相对它的偏移 */
    frameObject: (id: string, offset: Vec3): void => {
      let n = 0;
      const c: Vec3 = [0, 0, 0];
      const p: Vec3 = [0, 0, 0], q: [number, number, number, number] = [0, 0, 0, 1];
      for (const u of sim.units.values()) {
        if (u.object.def.id !== id) continue;
        sim.unitTransform(u, p, q);
        c[0] += p[0]; c[1] += p[1]; c[2] += p[2];
        n++;
      }
      if (!n) return;
      view.camera.position.set(c[0] / n + offset[0], c[1] / n + offset[1], c[2] / n + offset[2]);
      controls.target.set(c[0] / n, c[1] / n, c[2] / n);
      controls.update();
    },
    /** 验收检查：各物品的碎片、体积、关节，房间网格指纹，房间刚体变换 */
    report: () => acceptanceReport(sim, room.group),
    /** 验收压力场景：随机高速撞击 + 逐件砸碎 + 等静止 */
    runAbuse: (rounds: number) => runAbuse(sim, api.step, rounds),
    info: () => ({
      backend: view.isWebGPU ? 'webgpu' : 'webgl2',
      deviceLost: view.deviceLost,
      // 每帧绘制调用估算：每个网格要画 预通道 + 主通道 + 透射通道 + 太阳阴影（+ 灯的 6 个阴影面）
      drawCallsEstimate: (sim.units.size + roomMeshCount) * (4 + (view.lampLight.visible ? 6 : 0)),
      bodies: sim.bodies.size,
      units: sim.units.size,
      active: world.numActiveBodies(),
      calls: view.renderer.info.render.calls,
      triangles: view.renderer.info.render.triangles,
      stats: { ...sim.stats },
    }),
  };
  (window as unknown as { __room: typeof api }).__room = api;

  loading.classList.add('done');
  if (headless) return;

  window.addEventListener('resize', () => view.resize(window.innerWidth, window.innerHeight));
  let last = performance.now();
  let acc = 0;
  const frame = (now: number): void => {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    acc += dt;
    let steps = 0;
    while (acc >= SIM.dt && steps < 3) {
      sim.step(SIM.dt);
      acc -= SIM.dt;
      steps++;
    }
    if (acc > SIM.dt * 3) acc = 0;
    sim.events.length = 0;
    view.units.sync(sim);
    view.updateLamp(sim, dt);
    controls.update();
    clampCamera();
    view.render();
    hud.update(dt, sim, view.renderer.info.render.calls, view.renderer.info.render.triangles);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

boot().catch((err: unknown) => {
  console.error(err);
  const status = document.getElementById('status');
  if (status) status.textContent = '启动失败：' + ((err as Error)?.message ?? String(err));
});
