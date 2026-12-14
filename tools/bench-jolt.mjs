// 阶段 0：Jolt 2000 碎片基准
// 指标：每帧步进耗时、读取变换耗时、穿透地面的碎片数、休眠收敛时间
import initJolt from 'jolt-physics/wasm-compat';
import { performance } from 'node:perf_hooks';

const Jolt = await initJolt();

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const LAYER_NON_MOVING = 0, LAYER_MOVING = 1;
const BP_NON_MOVING = 0, BP_MOVING = 1;

function createWorld(cfg) {
  const settings = new Jolt.JoltSettings();
  const objectFilter = new Jolt.ObjectLayerPairFilterTable(2);
  objectFilter.EnableCollision(LAYER_NON_MOVING, LAYER_MOVING);
  objectFilter.EnableCollision(LAYER_MOVING, LAYER_MOVING);
  const bpInterface = new Jolt.BroadPhaseLayerInterfaceTable(2, 2);
  bpInterface.MapObjectToBroadPhaseLayer(LAYER_NON_MOVING, new Jolt.BroadPhaseLayer(BP_NON_MOVING));
  bpInterface.MapObjectToBroadPhaseLayer(LAYER_MOVING, new Jolt.BroadPhaseLayer(BP_MOVING));
  settings.mObjectLayerPairFilter = objectFilter;
  settings.mBroadPhaseLayerInterface = bpInterface;
  settings.mObjectVsBroadPhaseLayerFilter = new Jolt.ObjectVsBroadPhaseLayerFilterTable(bpInterface, 2, objectFilter, 2);
  settings.mMaxBodies = 4096;
  settings.mMaxBodyPairs = 16384;
  settings.mMaxContactConstraints = 8192;
  const jolt = new Jolt.JoltInterface(settings);
  Jolt.destroy(settings);
  const physicsSystem = jolt.GetPhysicsSystem();
  const g = new Jolt.Vec3(0, -9.81, 0);
  physicsSystem.SetGravity(g);
  Jolt.destroy(g);
  const ps = physicsSystem.GetPhysicsSettings();
  ps.mPenetrationSlop = cfg.slop;
  ps.mSpeculativeContactDistance = cfg.spec;
  ps.mNumVelocitySteps = cfg.velSteps;
  ps.mNumPositionSteps = cfg.posSteps;
  ps.mMinVelocityForRestitution = 0.5;
  ps.mTimeBeforeSleep = 0.3;
  ps.mPointVelocitySleepThreshold = 0.02;
  ps.mUseManifoldReduction = cfg.manifoldReduction;
  if (cfg.baumgarte !== undefined) ps.mBaumgarte = cfg.baumgarte;
  physicsSystem.SetPhysicsSettings(ps);
  return { jolt, physicsSystem, bodyInterface: physicsSystem.GetBodyInterface() };
}

function addBox(bodyInterface, half, pos, isStatic) {
  const shape = new Jolt.BoxShapeSettings(new Jolt.Vec3(half[0], half[1], half[2])).Create().Get();
  const cs = new Jolt.BodyCreationSettings(shape, new Jolt.RVec3(pos[0], pos[1], pos[2]), new Jolt.Quat(0, 0, 0, 1),
    isStatic ? Jolt.EMotionType_Static : Jolt.EMotionType_Dynamic, isStatic ? LAYER_NON_MOVING : LAYER_MOVING);
  const body = bodyInterface.CreateBody(cs);
  Jolt.destroy(cs);
  bodyInterface.AddBody(body.GetID(), isStatic ? Jolt.EActivation_DontActivate : Jolt.EActivation_Activate);
  return body;
}

function randomQuat(rnd) {
  const u1 = rnd(), u2 = rnd() * Math.PI * 2, u3 = rnd() * Math.PI * 2;
  const a = Math.sqrt(1 - u1), b = Math.sqrt(u1);
  return [a * Math.sin(u2), a * Math.cos(u2), b * Math.sin(u3), b * Math.cos(u3)];
}

function runConfig(name, cfg, N) {
  const rnd = mulberry32(2026);
  const { jolt, physicsSystem, bodyInterface } = createWorld(cfg);
  // 房间：地板、四面墙、天花板（静态）
  addBox(bodyInterface, [3, 0.5, 3], [0, -0.5, 0], true);
  addBox(bodyInterface, [3, 1.5, 0.25], [0, 1.5, -3.25], true);
  addBox(bodyInterface, [3, 1.5, 0.25], [0, 1.5, 3.25], true);
  addBox(bodyInterface, [0.25, 1.5, 3], [-3.25, 1.5, 0], true);
  addBox(bodyInterface, [0.25, 1.5, 3], [3.25, 1.5, 0], true);
  addBox(bodyInterface, [3, 0.25, 3], [0, 3.25, 0], true);

  // 碎片：薄片状凸包（长 3–8 cm，宽 2–5 cm，厚 3–6 mm），玻璃密度
  const shards = [];
  const tmp = new Jolt.Vec3(0, 0, 0);
  const perLayer = 18 * 18;
  let hullErrors = 0;
  for (let i = 0; i < N; i++) {
    const a = 0.015 + rnd() * 0.025, b = 0.01 + rnd() * 0.015, c = 0.0015 + rnd() * 0.0015;
    const hs = new Jolt.ConvexHullShapeSettings();
    const localPts = [];
    for (let k = 0; k < 10; k++) {
      const u = randomQuat(rnd);
      const d = [u[0], u[1], u[2]];
      const s = 0.6 + 0.4 * rnd();
      tmp.Set(d[0] * a * s, d[1] * b * s, d[2] * c * s);
      hs.mPoints.push_back(tmp);
      localPts.push([d[0] * a * s, d[1] * b * s, d[2] * c * s]);
    }
    hs.mMaxConvexRadius = cfg.convexRadius;
    hs.mHullTolerance = 1e-4;
    hs.mDensity = 2500;
    const res = hs.Create();
    if (res.HasError()) { hullErrors++; continue; }
    const shape = res.Get();
    const layer = Math.floor(i / perLayer), ix = i % 18, iz = Math.floor((i % perLayer) / 18);
    const pos = [(ix - 8.5) * 0.14 + (rnd() - 0.5) * 0.03, 0.5 + layer * 0.16, (iz - 8.5) * 0.14 + (rnd() - 0.5) * 0.03];
    const q = randomQuat(rnd);
    const cs = new Jolt.BodyCreationSettings(shape, new Jolt.RVec3(pos[0], pos[1], pos[2]), new Jolt.Quat(q[0], q[1], q[2], q[3]),
      Jolt.EMotionType_Dynamic, LAYER_MOVING);
    cs.mMotionQuality = cfg.ccd ? Jolt.EMotionQuality_LinearCast : Jolt.EMotionQuality_Discrete;
    cs.mFriction = 0.5; cs.mRestitution = 0.15;
    cs.mAngularDamping = 0.05;
    const body = bodyInterface.CreateBody(cs);
    Jolt.destroy(cs);
    bodyInterface.AddBody(body.GetID(), Jolt.EActivation_Activate);
    shards.push({ id: body.GetID(), body, pts: localPts });
  }
  Jolt.destroy(tmp);
  // 40 块木板（30×20×4 cm，木材密度），混在碎片里
  for (let i = 0; i < 40; i++) {
    const body = addBox(bodyInterface, [0.15, 0.02, 0.1], [(rnd() - 0.5) * 2, 1.9 + i * 0.02, (rnd() - 0.5) * 2], false);
    const q = randomQuat(rnd);
    bodyInterface.SetRotation(body.GetID(), new Jolt.Quat(q[0], q[1], q[2], q[3]), Jolt.EActivation_Activate);
    const hx = 0.15, hy = 0.02, hz = 0.1;
    const corners = [];
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) corners.push([sx * hx, sy * hy, sz * hz]);
    shards.push({ id: body.GetID(), body, pts: corners });
  }
  physicsSystem.OptimizeBroadPhase();

  const dt = 1 / 60, frames = 1200, steps = cfg.steps;
  const outPos = new Jolt.RVec3(0, 0, 0), outRot = new Jolt.Quat(0, 0, 0, 1);
  const stepMs = new Float64Array(frames), syncMs = new Float64Array(frames), active = new Int32Array(frames);
  let allAsleepAt = -1;
  let restAt = -1;
  const tv = new Jolt.Vec3(0, 0, 0), tw = new Jolt.Vec3(0, 0, 0);
  for (let f = 0; f < frames; f++) {
    const t0 = performance.now();
    jolt.Step(dt, steps);
    const t1 = performance.now();
    let act = 0, maxV = 0;
    for (const s of shards) {
      if (!bodyInterface.IsActive(s.id)) continue;
      bodyInterface.GetPositionAndRotation(s.id, outPos, outRot);
      bodyInterface.GetLinearAndAngularVelocity(s.id, tv, tw);
      maxV = Math.max(maxV, Math.hypot(tv.GetX(), tv.GetY(), tv.GetZ()));
      act++;
    }
    const t2 = performance.now();
    stepMs[f] = t1 - t0; syncMs[f] = t2 - t1; active[f] = act;
    // 静止：所有活动刚体速度都低于 0.05 m/s（之后若又超过则重新计）
    restAt = maxV < 0.05 ? (restAt < 0 ? f : restAt) : -1;
    if (act === 0 && allAsleepAt < 0) allAsleepAt = f;
    if (act === 0 && f > allAsleepAt + 30) break;
  }
  Jolt.destroy(tv); Jolt.destroy(tw);
  const last = allAsleepAt >= 0 ? Math.min(frames, allAsleepAt + 31) : frames;

  // 穿透检查：把碎片凸包顶点变换到世界坐标，找最低点
  let minY = 1e9, below2mm = 0, below10mm = 0, comBelow = 0, maxSpeed = 0, outside = 0;
  const v = new Jolt.Vec3(0, 0, 0);
  for (const s of shards) {
    bodyInterface.GetPositionAndRotation(s.id, outPos, outRot);
    const com = s.body.GetCenterOfMassPosition();
    if (com.GetY() < 0) comBelow++;
    if (Math.abs(com.GetX()) > 3 || Math.abs(com.GetZ()) > 3 || com.GetY() > 3) outside++;
    Jolt.destroy(com);
    const lv = bodyInterface.GetLinearVelocity(s.id);
    maxSpeed = Math.max(maxSpeed, Math.hypot(lv.GetX(), lv.GetY(), lv.GetZ()));
    Jolt.destroy(lv);
    let low = 1e9;
    for (const p of s.pts) {
      v.Set(p[0], p[1], p[2]);
      const w = outRot.MulVec3(v);
      low = Math.min(low, outPos.GetY() + w.GetY());
    }
    minY = Math.min(minY, low);
    if (low < -0.002) below2mm++;
    if (low < -0.01) below10mm++;
  }

  const stat = (arr, a, b) => {
    const seg = Array.from(arr.slice(a, b)).sort((x, y) => x - y);
    const mean = seg.reduce((s, x) => s + x, 0) / seg.length;
    return { mean: +mean.toFixed(3), p95: +seg[Math.floor(seg.length * 0.95)].toFixed(3), max: +seg[seg.length - 1].toFixed(3) };
  };
  const busy = stat(stepMs, 30, 300), settle = stat(stepMs, 600, 900);
  const syncBusy = stat(syncMs, 30, 300);
  const at = (sec) => active[Math.min(last - 1, Math.round(sec * 60))];
  console.log(`\n[${name}] dt=1/${Math.round(1 / (dt / steps))} × ${steps} 步/帧, ${cfg.ccd ? 'LinearCast' : 'Discrete'}, slop=${cfg.slop * 1000}mm spec=${cfg.spec * 1000}mm hullR=${cfg.convexRadius * 1000}mm, 凸包失败 ${hullErrors}`);
  console.log(`  步进 ms/帧  繁忙段(0.5–5s) mean ${busy.mean} p95 ${busy.p95} max ${busy.max} | 沉降段(10–15s) mean ${settle.mean} p95 ${settle.p95}`);
  console.log(`  读变换 ms/帧 繁忙段 mean ${syncBusy.mean} p95 ${syncBusy.p95}`);
  console.log(`  活动刚体 2s:${at(2)} 5s:${at(5)} 10s:${at(10)} 15s:${at(15)} 20s:${at(20)} | 静止于 ${restAt < 0 ? '未达成' : (restAt / 60).toFixed(2) + 's'}，全部休眠于 ${allAsleepAt < 0 ? '未达成' : (allAsleepAt / 60).toFixed(2) + 's'}`);
  console.log(`  最低顶点 y=${(minY * 1000).toFixed(2)}mm | 低于 -2mm: ${below2mm} 片, 低于 -10mm: ${below10mm} 片, 质心在地板下: ${comBelow}, 飞出房间: ${outside} | 末态最大速度 ${maxSpeed.toFixed(4)} m/s`);
  Jolt.destroy(outPos); Jolt.destroy(outRot); Jolt.destroy(v);
  // 释放这一组配置的物理世界：否则十组配置的 WASM 堆会累积，跑完整套会爆内存
  Jolt.destroy(jolt);
}

const N = Number(process.argv[2] || 2000);
console.log(`Jolt 碎片基准：${N} 片 + 40 块木板，房间 6×6×3 m，60 fps × 20 s（本机 2 核，数值偏慢）`);
const base = { slop: 0.001, spec: 0.005, velSteps: 10, posSteps: 2, convexRadius: 0.001, manifoldReduction: true };
// BENCH_ONLY=C,C2 只跑指定配置
const only = (process.env.BENCH_ONLY || '').split(',').filter(Boolean);
const run = (key, name, cfg) => { if (!only.length || only.includes(key)) runConfig(name, cfg, N); };
run('A', 'A 1/60 离散', { ...base, steps: 1, ccd: false });
run('B', 'B 1/120 离散', { ...base, steps: 2, ccd: false });
run('C', 'C 1/120 CCD', { ...base, steps: 2, ccd: true });
run('C2', 'C2 1/120 CCD 容差 0.5mm', { ...base, steps: 2, ccd: true, slop: 0.0005, convexRadius: 0.0005 });
run('C3', 'C3 1/120 CCD 位置步 4', { ...base, steps: 2, ccd: true, posSteps: 4 });
run('C4', 'C4 1/120 CCD 容差 0.5mm 位置步 4', { ...base, steps: 2, ccd: true, slop: 0.0005, convexRadius: 0.0005, posSteps: 4 });
run('C5', 'C5 1/120 CCD 位置步 8', { ...base, steps: 2, ccd: true, posSteps: 8 });
run('C6', 'C6 1/120 CCD 位置步 4 Baumgarte 0.4', { ...base, steps: 2, ccd: true, posSteps: 4, baumgarte: 0.4 });
run('D', 'D 1/240 CCD', { ...base, steps: 4, ccd: true, slop: 0.0002, posSteps: 4 });
run('E', 'E 1/60 默认容差', { ...base, steps: 1, ccd: false, slop: 0.02, spec: 0.02 });
