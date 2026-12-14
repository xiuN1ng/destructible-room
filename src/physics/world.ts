// Jolt 物理世界的薄封装：分层、容差、刚体与凸包形状、状态读写
import initJolt from 'jolt-physics/wasm-compat';
import type { Vec3 } from '../core/math';

export type Quat = [number, number, number, number];
export type JoltModule = Awaited<ReturnType<typeof initJolt>>;
export type JoltShape = InstanceType<JoltModule['Shape']>;
export type JoltBodyID = InstanceType<JoltModule['BodyID']>;

export const LAYER_STATIC = 0;
export const LAYER_MOVING = 1;
export const GRAVITY = 9.81;

export interface BodyInit {
  /** 子形状及其在刚体坐标系里的偏移（相对质心） */
  parts: { shape: JoltShape; offset: Vec3 }[];
  position: Vec3;
  rotation: Quat;
  linVel: Vec3;
  angVel: Vec3;
  mass: number;
  friction: number;
  restitution: number;
  /** 写入刚体 userData 的索引（0 = 房间） */
  userData: number;
}

export interface RayHit { userData: number; fraction: number; point: Vec3 }

/**
 * 物理参数来自阶段 0 的 2000 碎片基准：
 * 1/120 秒 × 2 步/帧 + LinearCast + 穿透容差 1 mm，是唯一让全部碎片既不陷地又能休眠的配置。
 */
export class PhysicsWorld {
  readonly J: JoltModule;
  private readonly jolt: InstanceType<JoltModule['JoltInterface']>;
  private readonly system: InstanceType<JoltModule['PhysicsSystem']>;
  private readonly bi: InstanceType<JoltModule['BodyInterface']>;
  private readonly tV: InstanceType<JoltModule['Vec3']>;
  private readonly tW: InstanceType<JoltModule['Vec3']>;
  private readonly tS: InstanceType<JoltModule['Vec3']>;
  private readonly tP: InstanceType<JoltModule['RVec3']>;
  private readonly tQ: InstanceType<JoltModule['Quat']>;
  private readonly identity: InstanceType<JoltModule['Quat']>;
  private readonly compounds = new Map<number, JoltShape>();
  /** 房间静态刚体的索引集合（验收：房间不可破坏） */
  readonly staticBodies: JoltBodyID[] = [];

  static async create(): Promise<PhysicsWorld> {
    return new PhysicsWorld(await initJolt());
  }

  private constructor(J: JoltModule) {
    this.J = J;
    const settings = new J.JoltSettings();
    const objectFilter = new J.ObjectLayerPairFilterTable(2);
    objectFilter.EnableCollision(LAYER_STATIC, LAYER_MOVING);
    objectFilter.EnableCollision(LAYER_MOVING, LAYER_MOVING);
    const bp = new J.BroadPhaseLayerInterfaceTable(2, 2);
    bp.MapObjectToBroadPhaseLayer(LAYER_STATIC, new J.BroadPhaseLayer(0));
    bp.MapObjectToBroadPhaseLayer(LAYER_MOVING, new J.BroadPhaseLayer(1));
    settings.mObjectLayerPairFilter = objectFilter;
    settings.mBroadPhaseLayerInterface = bp;
    settings.mObjectVsBroadPhaseLayerFilter = new J.ObjectVsBroadPhaseLayerFilterTable(bp, 2, objectFilter, 2);
    settings.mMaxBodies = 4096;
    settings.mMaxBodyPairs = 16384;
    settings.mMaxContactConstraints = 8192;
    this.jolt = new J.JoltInterface(settings);
    J.destroy(settings);
    this.system = this.jolt.GetPhysicsSystem();
    this.bi = this.system.GetBodyInterface();
    const g = new J.Vec3(0, -GRAVITY, 0);
    this.system.SetGravity(g);
    J.destroy(g);
    const ps = this.system.GetPhysicsSettings();
    ps.mPenetrationSlop = 0.001;
    ps.mSpeculativeContactDistance = 0.005;
    ps.mNumVelocitySteps = 10;
    // 位置迭代 4 步：重物压在薄碎片上时，残余穿透更小（基准里低于 -2 mm 的碎片 51 → 39 片）
    ps.mNumPositionSteps = 4;
    ps.mMinVelocityForRestitution = 0.5;
    ps.mTimeBeforeSleep = 0.3;
    ps.mPointVelocitySleepThreshold = 0.02;
    this.system.SetPhysicsSettings(ps);
    this.tV = new J.Vec3(0, 0, 0);
    this.tW = new J.Vec3(0, 0, 0);
    this.tS = new J.Vec3(0, 0, 0);
    this.tP = new J.RVec3(0, 0, 0);
    this.tQ = new J.Quat(0, 0, 0, 1);
    this.identity = new J.Quat(0, 0, 0, 1);
  }

  step(dt: number, substeps: number): void {
    this.jolt.Step(dt, substeps);
  }

  /** 静态长方体（房间的墙、地板、天花板） */
  addStaticBox(center: Vec3, half: Vec3): JoltBodyID {
    const J = this.J;
    const shape = new J.BoxShapeSettings(new J.Vec3(half[0], half[1], half[2])).Create().Get();
    this.tP.Set(center[0], center[1], center[2]);
    const cs = new J.BodyCreationSettings(shape, this.tP, this.identity, J.EMotionType_Static, LAYER_STATIC);
    const body = this.bi.CreateBody(cs);
    J.destroy(cs);
    this.bi.AddBody(body.GetID(), J.EActivation_DontActivate);
    this.staticBodies.push(body.GetID());
    return body.GetID();
  }

  /** 凸包形状（碎片碰撞体）。点太少或太小建不出来时退化为包围盒 */
  convexHull(points: Float32Array): JoltShape {
    const J = this.J;
    const hs = new J.ConvexHullShapeSettings();
    let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < points.length; i += 3) {
      this.tS.Set(points[i], points[i + 1], points[i + 2]);
      hs.mPoints.push_back(this.tS);
      minX = Math.min(minX, points[i]); maxX = Math.max(maxX, points[i]);
      minY = Math.min(minY, points[i + 1]); maxY = Math.max(maxY, points[i + 1]);
      minZ = Math.min(minZ, points[i + 2]); maxZ = Math.max(maxZ, points[i + 2]);
    }
    hs.mMaxConvexRadius = 0.001;
    hs.mHullTolerance = 1e-4;
    const res = hs.Create();
    let shape: JoltShape;
    if (res.HasError()) {
      J.destroy(res);
      this.tS.Set(Math.max(0.001, (maxX - minX) / 2), Math.max(0.001, (maxY - minY) / 2), Math.max(0.001, (maxZ - minZ) / 2));
      shape = new J.BoxShapeSettings(this.tS, 0.0005).Create().Get();
    } else {
      shape = res.Get();
    }
    shape.AddRef();
    J.destroy(res);
    J.destroy(hs);
    return shape;
  }

  releaseShape(shape: JoltShape): void {
    shape.Release();
  }

  createBody(init: BodyInit): JoltBodyID {
    const J = this.J;
    let shape: JoltShape;
    let owned: JoltShape | null = null;
    if (init.parts.length === 1) {
      shape = init.parts[0].shape;
    } else {
      const cs = new J.StaticCompoundShapeSettings();
      for (const p of init.parts) {
        this.tS.Set(p.offset[0], p.offset[1], p.offset[2]);
        cs.AddShapeShape(this.tS, this.identity, p.shape, 0);
      }
      const res = cs.Create();
      if (res.HasError()) throw new Error('复合形状创建失败');
      owned = res.Get();
      owned.AddRef();
      J.destroy(res);
      J.destroy(cs);
      shape = owned;
    }
    this.tP.Set(init.position[0], init.position[1], init.position[2]);
    this.tQ.Set(init.rotation[0], init.rotation[1], init.rotation[2], init.rotation[3]);
    const cs = new J.BodyCreationSettings(shape, this.tP, this.tQ, J.EMotionType_Dynamic, LAYER_MOVING);
    // 质量与惯性：取形状按密度算出的惯性，缩放到我们的质量。
    // 不用 CalculateInertia——这个版本里它读的是 mMassPropertiesOverride.mMass，只设 mMass 会得到 NaN。
    cs.mOverrideMassProperties = J.EOverrideMassProperties_MassAndInertiaProvided;
    const mp = shape.GetMassProperties();
    mp.ScaleToMass(init.mass);
    cs.mMassPropertiesOverride = mp;
    J.destroy(mp);
    cs.mFriction = init.friction;
    cs.mRestitution = init.restitution;
    cs.mMotionQuality = J.EMotionQuality_LinearCast;
    cs.mLinearDamping = 0.02;
    cs.mAngularDamping = 0.08;
    cs.mMaxLinearVelocity = 20;
    cs.mUserData = init.userData;
    const body = this.bi.CreateBody(cs);
    J.destroy(cs);
    this.bi.AddBody(body.GetID(), J.EActivation_Activate);
    if (owned) this.compounds.set(init.userData, owned);
    return body.GetID();
  }

  destroyBody(id: JoltBodyID, userData: number): void {
    this.bi.RemoveBody(id);
    this.bi.DestroyBody(id);
    const s = this.compounds.get(userData);
    if (s) { s.Release(); this.compounds.delete(userData); }
  }

  isActive(id: JoltBodyID): boolean { return this.bi.IsActive(id); }
  numActiveBodies(): number { return this.system.GetNumActiveBodies(this.J.EBodyType_RigidBody); }

  readTransform(id: JoltBodyID, pos: Vec3, rot: Quat): void {
    this.bi.GetPositionAndRotation(id, this.tP, this.tQ);
    pos[0] = this.tP.GetX(); pos[1] = this.tP.GetY(); pos[2] = this.tP.GetZ();
    rot[0] = this.tQ.GetX(); rot[1] = this.tQ.GetY(); rot[2] = this.tQ.GetZ(); rot[3] = this.tQ.GetW();
  }

  readVelocity(id: JoltBodyID, v: Vec3, w: Vec3): void {
    this.bi.GetLinearAndAngularVelocity(id, this.tV, this.tW);
    v[0] = this.tV.GetX(); v[1] = this.tV.GetY(); v[2] = this.tV.GetZ();
    w[0] = this.tW.GetX(); w[1] = this.tW.GetY(); w[2] = this.tW.GetZ();
  }

  setVelocity(id: JoltBodyID, v: Vec3, w: Vec3): void {
    this.tV.Set(v[0], v[1], v[2]);
    this.tW.Set(w[0], w[1], w[2]);
    this.bi.SetLinearAndAngularVelocity(id, this.tV, this.tW);
    this.bi.ActivateBody(id);
  }

  /** 唤醒刚体（受击时用：睡眠中的刚体设了速度也要显式唤醒） */
  activateBody(id: JoltBodyID): void {
    this.bi.ActivateBody(id);
  }

  /** 把刚体平移 delta 并唤醒（把陷进房间内壁的刚体推回室内） */
  shiftBody(id: JoltBodyID, delta: Vec3, pos: Vec3, rot: Quat): void {
    this.tP.Set(pos[0] + delta[0], pos[1] + delta[1], pos[2] + delta[2]);
    this.tQ.Set(rot[0], rot[1], rot[2], rot[3]);
    this.bi.SetPositionAndRotation(id, this.tP, this.tQ, this.J.EActivation_Activate);
  }

  /** 唤醒某个盒子范围内的所有可破坏刚体（被推回的碎片上方可能压着别的刚体） */
  activateInBox(min: Vec3, max: Vec3): void {
    const J = this.J;
    const lo = new J.Vec3(min[0], min[1], min[2]), hi = new J.Vec3(max[0], max[1], max[2]);
    const box = new J.AABox(lo, hi);
    const pairFilter = this.jolt.GetObjectLayerPairFilter();
    const bpFilter = new J.DefaultBroadPhaseLayerFilter(pairFilter, LAYER_MOVING);
    const objFilter = new J.DefaultObjectLayerFilter(pairFilter, LAYER_MOVING);
    this.bi.ActivateBodiesInAABox(box, bpFilter, objFilter);
    J.destroy(bpFilter); J.destroy(objFilter); J.destroy(box); J.destroy(lo); J.destroy(hi);
  }

  /** 角速度乘以系数（抓取时抑制摆动） */
  dampAngular(id: JoltBodyID, k: number): void {
    this.bi.GetLinearAndAngularVelocity(id, this.tV, this.tW);
    this.tW.Set(this.tW.GetX() * k, this.tW.GetY() * k, this.tW.GetZ() * k);
    this.bi.SetLinearAndAngularVelocity(id, this.tV, this.tW);
  }

  addForce(id: JoltBodyID, f: Vec3): void {
    this.tV.Set(f[0], f[1], f[2]);
    this.bi.AddForce(id, this.tV, this.J.EActivation_Activate);
  }

  /** 射线拾取：返回最近命中的刚体 userData 与命中点 */
  castRay(origin: Vec3, dir: Vec3, maxDist: number): RayHit | null {
    const J = this.J;
    // Jolt 的射线是 origin + direction × t，t ∈ [0, 1]；方向乘上最大距离，fraction 即距离占比
    const ray = new J.RRayCast(new J.RVec3(origin[0], origin[1], origin[2]), new J.Vec3(dir[0] * maxDist, dir[1] * maxDist, dir[2] * maxDist));
    const settings = new J.RayCastSettings();
    const collector = new J.CastRayClosestHitCollisionCollector();
    const query = this.system.GetNarrowPhaseQuery();
    const pairFilter = this.jolt.GetObjectLayerPairFilter();
    const bpFilter = new J.DefaultBroadPhaseLayerFilter(pairFilter, LAYER_MOVING);
    const objFilter = new J.DefaultObjectLayerFilter(pairFilter, LAYER_MOVING);
    const bodyFilter = new J.BodyFilter();
    const shapeFilter = new J.ShapeFilter();
    query.CastRay(ray, settings, collector, bpFilter, objFilter, bodyFilter, shapeFilter);
    J.destroy(bpFilter); J.destroy(objFilter); J.destroy(bodyFilter); J.destroy(shapeFilter);
    let hit: RayHit | null = null;
    if (collector.HadHit()) {
      const f = collector.mHit.mFraction;
      hit = {
        userData: this.bi.GetUserData(collector.mHit.mBodyID),
        fraction: f,
        point: [origin[0] + dir[0] * f * maxDist, origin[1] + dir[1] * f * maxDist, origin[2] + dir[2] * f * maxDist],
      };
    }
    J.destroy(collector); J.destroy(settings); J.destroy(ray);
    return hit;
  }

  dispose(): void {
    const J = this.J;
    J.destroy(this.tV); J.destroy(this.tW); J.destroy(this.tS); J.destroy(this.tP); J.destroy(this.tQ); J.destroy(this.identity);
  }
}
