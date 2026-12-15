// 入口：初始化渲染 / 物理 / 破碎 / 音频，装配第一人称发泄玩法与界面，运行主循环
import './style.css';
import wasmUrl from 'manifold-3d/manifold.wasm?url';
import { initKernel } from './geom/kernel';
import { PhysicsWorld } from './physics/world';
import { Sim, SIM } from './sim/sim';
import { DirectSlicer, WorkerSlicer, type Slicer } from './sim/slicer';
import { prepareObject, type PreparedObject } from './sim/prepare';
import { ALL_BUILDERS } from './objects/catalog';
import { roomColliders } from './room/room';
import { View } from './render/view';
import { loadLightmap } from './render/lightmap';
import { buildRoomView } from './render/room';
import { ToolViewModel } from './render/viewmodel';
import { AudioEngine } from './audio/audio';
import { Game } from './game/game';
import { TOOLS, type ToolId } from './game/tools';
import { getTheme, dailyThemeId, localDateStr, nextThemeId, dateLabel, OBJECT_NAMES } from './game/themes';
import { COMBO_WINDOW, comboMultiplier } from './game/scoring';
import { Player } from './interaction/player';
import { Input } from './interaction/input';
import { Weapons } from './interaction/weapons';
import { GameUI, type HudState } from './ui/gameui';
import { objectBlockers } from './game/footprint';
import { acceptanceReport, runAbuse } from './debug/acceptance';
import { assetUrl } from './core/assets';
import type { Vec3 } from './core/math';

const params = new URLSearchParams(location.search);
/** 无头模式：不启动主循环，由外部脚本通过 window.__room 逐步推进并截图 */
const headless = params.has('headless');
const clamp = (v: number, a: number, b: number): number => (v < a ? a : v > b ? b : v);
const fmtTime = (s: number): string => {
  const t = Math.max(0, Math.floor(s));
  return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0');
};
const coarsePointer = (): boolean => !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);

const DESK_HINT = 'WASD 走动 · 鼠标看视角 · 左键 / 空格 挥击 · 1–5 或 Q/E 换道具 · R 重开 · M 静音';
const TOUCH_HINT = '左下摇杆走动 · 右半屏拖动转视角 · 右下「砸」挥击 · 「换」切换道具';

async function boot(): Promise<void> {
  const canvas = document.getElementById('view') as HTMLCanvasElement;
  let game: Game | null = null;
  let vmRef: ToolViewModel | null = null;
  const ui = new GameUI({
    onToolSelect: (id: ToolId): void => {
      if (!game) return;
      game.selectTool(id);
      vmRef?.setTool(game.selected);
    },
  });

  const width = headless ? Number(params.get('w') || 1280) : window.innerWidth;
  const height = headless ? Math.round((width * 9) / 16) : window.innerHeight;
  const t0 = performance.now();

  ui.setLoading('初始化渲染器…', 6);
  const view = await View.create(canvas, width, height);

  ui.setLoading('初始化几何内核与物理引擎…', 16);
  const wasm = assetUrl('wasm', wasmUrl);
  await initKernel(() => wasm);
  const world = await PhysicsWorld.create();
  for (const c of roomColliders()) world.addStaticBox(c.center, c.half);
  let slicer: Slicer;
  try {
    slicer = await WorkerSlicer.create(wasm);
  } catch (err) {
    console.warn('破碎 Worker 不可用，改为主线程切割', err);
    slicer = new DirectSlicer();
  }
  const sim = new Sim(world, slicer);

  ui.setLoading('加载烘焙光照…', 22);
  const lightMap = await loadLightmap(assetUrl('lightmap', import.meta.env.BASE_URL + 'lightmap.bin.gz'));
  const room = buildRoomView(lightMap);
  view.scene.add(room.group);

  const dateStr = params.get('date') || localDateStr(new Date());
  const theme = getTheme(params.get('theme') || (headless ? 'sample' : dailyThemeId(dateStr)));

  const prepared = new Map<string, PreparedObject>();
  const need = [...new Set(theme.placements.map((p) => p.objectId))];
  for (let i = 0; i < need.length; i++) {
    const id = need[i];
    ui.setLoading(`生成并预碎${OBJECT_NAMES[id] ?? id}（${i + 1}/${need.length}）…`, 26 + (i / need.length) * 44);
    prepared.set(id, await prepareObject(ALL_BUILDERS[id](), slicer, 7));
  }

  ui.setLoading('采集环境光…', 74);
  const vm = new ToolViewModel();
  vmRef = vm;
  view.camera.add(vm.group);
  view.scene.add(view.camera);
  vm.group.visible = false;
  view.captureEnv(...room.trimMaterials, ...vm.materials);
  vm.group.visible = true;

  let roomMeshCount = 0;
  room.group.traverse((o) => { if ((o as { isMesh?: boolean }).isMesh) roomMeshCount++; });

  ui.setLoading('布置今日主题屋…', 84);
  const audio = new AudioEngine();
  const player = new Player();
  player.respawn();
  let hitstop = 0;
  let paused = true;
  let freeCam = false;
  let acc = 0;
  let lookDX = 0;
  let lookDY = 0;
  let blockerKey = -1;
  let selectedDate = dateStr;

  const refreshBlockers = (): void => {
    player.setBlockers(objectBlockers(sim, theme.placements));
  };
  const syncBlockers = (): void => {
    const k = sim.stats.fractures + sim.stats.slices + sim.stats.joints;
    if (k === blockerKey) return;
    blockerKey = k;
    refreshBlockers();
  };

  const g = new Game(sim, audio, {
    onShake: (a) => player.addShake(a),
    onToast: (t, k) => ui.toast(t, k),
    onHitstop: (s) => { hitstop = Math.max(hitstop, s); },
    onComplete: () => finish(),
    cameraPose: () => ({
      pos: [view.camera.position.x, view.camera.position.y, view.camera.position.z],
      right: player.basis().right,
    }),
  });
  game = g;
  g.loadTheme(theme, prepared, dateStr);
  refreshBlockers();
  ui.setMuted(g.profile.muted);

  const weapons = new Weapons(sim, view.camera, audio, vm, () => g.selectedTool(), (s) => {
    player.addShake(s.tool.shake * (s.broke ? 1 : 0.55));
    ui.hitPulse();
    if (s.broke) hitstop = Math.max(hitstop, 0.018);
  });

  const selectTool = (id: ToolId): void => {
    g.selectTool(id);
    vm.setTool(g.selected);
  };

  function startGame(): void {
    if (g.phase !== 'menu') return;
    void audio.unlock();
    ui.hideStart();
    g.begin();
    paused = false;
    input.enabled = true;
    if (!input.touchSeen && !coarsePointer()) input.requestLock();
  }

  function resetGame(lockIt: boolean): void {
    ui.showHud();
    ui.showPause(false);
    weapons.cancel();
    g.reset();
    player.respawn();
    paused = false;
    input.enabled = true;
    hitstop = 0;
    acc = 0;
    blockerKey = -1;
    refreshBlockers();
    if (lockIt && !input.locked && !input.lockFailed && !input.touchSeen) input.requestLock();
  }

  function finish(): void {
    input.enabled = false;
    input.exitLock();
    weapons.cancel();
    const next = getTheme(nextThemeId(g.dateStr));
    ui.showComplete({
      time: fmtTime(g.elapsed),
      score: g.score,
      maxCombo: g.maxCombo,
      lifetime: g.profile.lifetime,
      nextTheme: next.name,
      sub: `${g.theme.name} · ${g.theme.placements.length} 件物品全部粉碎`,
    });
  }

  const input = new Input(canvas, {
    onLook: (dx, dy) => {
      if (g.phase !== 'playing' || paused || freeCam) return;
      const x = clamp(dx, -220, 220);
      const y = clamp(dy, -220, 220);
      player.look(x, y);
      lookDX += x;
      lookDY += y;
    },
    onAttack: () => {
      void audio.unlock();
      if (g.phase !== 'playing' || paused) return;
      weapons.attack();
    },
    onTool: (i) => {
      const t = TOOLS[i];
      if (t && g.phase !== 'menu') selectTool(t.id);
    },
    onCycleTool: (dir) => {
      if (g.phase === 'menu') return;
      g.cycleTool(dir);
      vm.setTool(g.selected);
    },
    onReset: () => {
      if (g.phase === 'playing') resetGame(false);
    },
    onMute: () => {
      ui.setMuted(g.toggleMute());
    },
    onGesture: () => {
      void audio.unlock();
    },
    onTouch: () => {
      ui.setTouch(true);
    },
    onLockChange: (locked) => {
      if (locked) {
        ui.showPause(false);
        if (g.phase === 'playing') {
          paused = false;
          input.enabled = true;
        }
      } else if (g.phase === 'playing' && input.enabled && !input.lockFailed && !input.touchSeen) {
        paused = true;
        input.enabled = false;
        weapons.cancel();
        ui.showPause(true);
      }
    },
    onLockError: () => {
      ui.toast('指针锁定不可用：按住拖动看视角，轻点挥击', 'info');
      if (paused && g.phase === 'playing') {
        paused = false;
        input.enabled = true;
        ui.showPause(false);
      }
    },
  });

  // ---------------------------------------------------------------- 按钮绑定
  document.getElementById('btn-start')?.addEventListener('click', () => startGame());
  document.getElementById('btn-resume')?.addEventListener('click', () => {
    if (g.phase !== 'playing') return;
    input.requestLock();
    window.setTimeout(() => {
      if (g.phase === 'playing' && paused && !input.locked) {
        input.lockFailed = true;
        paused = false;
        input.enabled = true;
        ui.showPause(false);
      }
    }, 450);
  });
  document.getElementById('btn-reset')?.addEventListener('click', () => {
    if (g.phase === 'playing') resetGame(false);
  });
  document.getElementById('btn-mute')?.addEventListener('click', () => ui.setMuted(g.toggleMute()));
  document.getElementById('btn-again')?.addEventListener('click', () => resetGame(true));
  document.getElementById('btn-smash')?.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    void audio.unlock();
    if (g.phase === 'playing' && !paused) weapons.attack();
  });
  document.getElementById('btn-next')?.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    if (g.phase !== 'playing' || paused) return;
    g.cycleTool(1);
    vm.setTool(g.selected);
  });
  canvas.addEventListener('click', () => { void audio.unlock(); });

  // ---------------------------------------------------------------- 开始页
  const touch0 = coarsePointer();
  if (touch0) ui.setTouch(true);
  const nu = g.nextUnlockInfo();
  const nextTheme = getTheme(nextThemeId(dateStr));
  ui.showStart({
    dateLabel: dateLabel(dateStr),
    themeName: theme.name,
    blurb: theme.blurb,
    items: g.checklistView().map((c) => ({ label: c.label, total: c.total })),
    tools: g.toolList(),
    lifetime: g.profile.lifetime,
    nextUnlock: nu ? `下一件道具：${nu.tool.name}（还差 ${Math.ceil(nu.remaining)}）` : '五件道具已全部解锁',
    nextTheme: `明日：${nextTheme.name}`,
    hintDesktop: DESK_HINT,
    hintTouch: TOUCH_HINT,
  });

  // ---------------------------------------------------------------- 每帧逻辑
  const hudState = (): HudState => ({
    dateLabel: dateLabel(selectedDate),
    themeName: g.theme.name,
    damage: g.damage,
    score: g.score,
    combo: g.combo,
    comboX: comboMultiplier(g.combo),
    comboFrac: g.comboT > 0 ? g.comboT / COMBO_WINDOW : 0,
    phase: g.phase,
    checklist: g.checklistView(),
    tools: g.toolList(),
  });

  const tick = (rawDt: number): void => {
    let dt = rawDt;
    if (hitstop > 0) {
      hitstop = Math.max(0, hitstop - rawDt);
      dt = 0;
    }
    const live = g.phase === 'playing' && !paused;
    if (live && dt > 0) {
      player.update(dt, input.enabled ? input.moveVector() : [0, 0]);
      g.update(dt);
    }
    if (!freeCam) player.applyToCamera(view.camera);
    if (live && dt > 0) weapons.update(dt);
    if (!freeCam) vm.update(dt, { speed: player.speed, lookDX, lookDY, active: g.phase !== 'menu' });
    lookDX = 0;
    lookDY = 0;
    if (dt > 0) {
      acc += dt;
      let steps = 0;
      while (acc >= SIM.dt && steps < 3) {
        sim.step(SIM.dt);
        acc -= SIM.dt;
        steps++;
        if (g.phase === 'playing') g.consumeEvents(sim.events);
        sim.events.length = 0;
      }
      if (acc > SIM.dt * 3) acc = 0;
      view.units.sync(sim);
      view.updateLamp(sim, dt);
      syncBlockers();
    }
    ui.render(hudState());
    ui.setJoy(input.joy);
  };

  // ---------------------------------------------------------------- 无头 API
  const api = {
    ready: true,
    bootMs: performance.now() - t0,
    sim,
    view,
    audio,
    game: g,
    player,
    weapons,
    vm,
    input,
    ui,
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
      freeCam = true;
      view.camera.position.set(pos[0], pos[1], pos[2]);
      view.camera.lookAt(target[0], target[1], target[2]);
      view.camera.updateMatrixWorld();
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
      freeCam = true;
      view.camera.position.set(c[0] / n + offset[0], c[1] / n + offset[1], c[2] / n + offset[2]);
      view.camera.lookAt(c[0] / n, c[1] / n, c[2] / n);
      view.camera.updateMatrixWorld();
    },
    report: () => acceptanceReport(sim, room.group),
    runAbuse: (rounds: number) => runAbuse(sim, api.step, rounds),
    info: () => ({
      backend: view.isWebGPU ? 'webgpu' : 'webgl2',
      deviceLost: view.deviceLost,
      drawCallsEstimate: (sim.units.size + roomMeshCount) * (4 + (view.lampLight.visible ? 6 : 0)),
      bodies: sim.bodies.size,
      units: sim.units.size,
      active: world.numActiveBodies(),
      calls: view.renderer.info.render.calls,
      triangles: view.renderer.info.render.triangles,
      stats: { ...sim.stats },
      phase: g.phase,
      theme: g.theme.id,
      audio: { state: audio.state, names: audio.names().length, log: audio.log.length },
    }),
    // 第一人称玩法接口（冒烟 / 触屏测试用）
    start: (): void => startGame(),
    reset: (): void => resetGame(false),
    advance: async (seconds: number): Promise<void> => {
      const n = Math.max(1, Math.round(seconds / SIM.dt));
      for (let i = 0; i < n; i++) {
        tick(SIM.dt);
        if (i % 6 === 5) await new Promise((r) => setTimeout(r, 0));
      }
    },
    setPose: (x: number, z: number, yaw: number, pitch: number): void => {
      freeCam = false;
      player.setPose(x, z, yaw, pitch);
      player.applyToCamera(view.camera);
      view.camera.updateMatrixWorld();
    },
    lookAtPoint: (x: number, y: number, z: number): void => {
      freeCam = false;
      const dx = x - player.x, dy = y - player.eye, dz = z - player.z;
      player.setPose(player.x, player.z, Math.atan2(-dx, -dz), Math.atan2(dy, Math.hypot(dx, dz)));
      player.applyToCamera(view.camera);
      view.camera.updateMatrixWorld();
    },
    selectTool: (id: ToolId): void => selectTool(id),
    attack: (): boolean => weapons.attack(),
    state: () => ({
      game: g.snapshot(),
      pose: {
        x: +player.x.toFixed(3), z: +player.z.toFixed(3),
        yaw: +player.yaw.toFixed(3), pitch: +player.pitch.toFixed(3), speed: +player.speed.toFixed(2),
      },
      input: {
        enabled: input.enabled, locked: input.locked, lockFailed: input.lockFailed,
        touchSeen: input.touchSeen, joy: { ...input.joy },
      },
      weapons: { swings: weapons.swings, lastStrike: weapons.lastStrike },
      audio: {
        state: audio.state,
        played: audio.log.filter((e) => e.played).length,
        names: [...new Set(audio.log.map((e) => e.name))],
      },
    }),
    /** 调试：直接跳到某一天（不重建场景，仅刷新日期标签） */
    setDate: (d: string): void => { selectedDate = d; },
  };
  (window as unknown as { __room: typeof api }).__room = api;

  ui.hideLoading();
  if (headless) return;

  window.addEventListener('resize', () => {
    view.resize(window.innerWidth, window.innerHeight);
  });
  let last = performance.now();
  const frame = (now: number): void => {
    const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
    last = now;
    tick(dt);
    view.render();
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

boot().catch((err: unknown) => {
  console.error(err);
  const status = document.getElementById('status');
  if (status) status.textContent = '启动失败：' + ((err as Error)?.message ?? String(err));
});
