// 破坏模拟：刚体、关节图、撞击判定、预碎与运行时切割
import { PhysicsWorld, GRAVITY, type JoltBodyID, type JoltShape, type Quat } from '../physics/world';
import { MATERIALS, type JointDef, type MaterialId, type ObjectDef } from '../objects/types';
import type { Placement } from '../objects/builders';
import { makeUnitData, type PreparedObject, type PreparedPiece, type UnitData } from './prepare';
import type { Slicer } from './slicer';
import { add, sub, scale, dot, cross, len, dist, norm, quatRotate, quatRotateInv, quatFromAxisAngle, mulberry32, affineApply, type Vec3 } from '../core/math';
import type { Plane } from '../fracture/core';
import { ROOM } from '../room/room';

export const SIM = {
  dt: 1 / 60,
  substeps: 2,
  /** 一步之内速度突变超过此值（m/s）才算撞击：重物落稳时的微小抖动不算 */
  minDeltaV: 0.2,
  /** 且冲量至少这么大（N·s） */
  minImpact: 0.15,
  /** 物体放入后这段时间内不判定撞击（落稳） */
  graceTime: 0.25,
  /** 撞击点之外的单元只分到这么大比例的冲量 */
  shockShare: 0.35,
  maxBodies: 1400,
  maxUnits: 3200,
  maxSliceDepth: 3,
  /** 小于 1.5 cm³ 的碎片不再切 */
  minSliceVolume: 1.5e-6,
  maxSlicesPerImpact: 4,
  /** 撞击点周围这个半径（m）内的碎片才做运行时切割 */
  sliceRadius: 0.15,
  /** 刚体睡着时若陷进房间内壁超过这个深度（m），就把它推回室内 */
  embedTolerance: 0.002,
  /** 推回后离内壁保留的距离（m），与求解器的穿透容差一致 */
  embedKeep: 0.001,
  /** 每个刚体睡着时最多推回几次（被重物压住、推不干净的碎片不再反复唤醒） */
  maxSleepCorrections: 3,
};

export type SimEventType = 'fracture' | 'slice' | 'joint' | 'hit' | 'impact';

export interface SimEvent {
  type: SimEventType;
  objectId: string;
  material: MaterialId;
  position: Vec3;
  impulse: number;
  units: number;
  /** 主目标单元（hit 事件） */
  unitId?: number;
}

/** 一次挥击砸在刚体上的结果 */
export interface StrikeResult {
  /** 命中的单元 */
  unitId: number;
  /** 直接碎裂的零件数 */
  fractured: number;
  /** 断掉的关节数 */
  joints: number;
  /** 进入了运行时切割排队的块数 */
  slicing: number;
}

export interface JointState { def: JointDef; unitA: Unit; unitB: Unit; broken: boolean }

export class Unit {
  alive = true;
  body: SimBody | null = null;
  /** 在所属刚体坐标系里相对质心的偏移 */
  offset: Vec3 = [0, 0, 0];
  joints: JointState[] = [];
  pendingSlice = false;
  /** 运行时切割生成时的撞击点（世界坐标） */
  spawnPoint: Vec3 | null = null;
  /** 生成时，新断面（内表面）顶点到撞击点的最近距离 */
  innerNear = Infinity;
  constructor(
    readonly id: number,
    readonly object: DestructibleObject,
    readonly piece: PreparedPiece,
    readonly data: UnitData,
    readonly shape: JoltShape,
  ) {}
}

export interface SimBody {
  id: JoltBodyID;
  index: number;
  object: DestructibleObject;
  units: Unit[];
  mass: number;
  radius: number;
  pos: Vec3;
  rot: Quat;
  linVel: Vec3;
  angVel: Vec3;
  prevVel: Vec3;
  prevAng: Vec3;
  hasPrev: boolean;
  active: boolean;
  grabbed: boolean;
  /** 在此模拟时刻之前不判定撞击 */
  graceUntil: number;
  /** 世界空间包围盒（由各单元凸包点算出），只在睡着时算 */
  lo: Vec3;
  hi: Vec3;
  /** 睡着时已经被推回过几次 */
  sleepCorrections: number;
  /** 上一次发出撞击声事件的模拟时刻（限流用） */
  soundAt: number;
}

export interface DestructibleObject {
  def: ObjectDef;
  prepared: PreparedObject;
  joints: JointState[];
  bodies: Set<SimBody>;
  units: Set<Unit>;
}

interface Frame { pos: Vec3; rot: Quat }

interface RebuildOpts {
  /** 用撞击前的速度（碎裂后碎片继续向前飞） */
  usePrev?: boolean;
  /** 碎片从撞击点向外的爆散速度 */
  burst?: { point: Vec3; speed: number };
}

export class Sim {
  readonly units = new Map<number, Unit>();
  readonly bodies = new Map<number, SimBody>();
  readonly objects: DestructibleObject[] = [];
  events: SimEvent[] = [];
  time = 0;
  readonly stats = { impacts: 0, fractures: 0, slices: 0, joints: 0, pending: 0, stepMs: 0, depenetrations: 0 };
  /** 每个物理步之前调用（抓取力等） */
  readonly preStep: ((dt: number) => void)[] = [];
  private nextUnit = 1;
  private nextBody = 1;
  private readonly rnd = mulberry32(20261202);
  private readonly tV: Vec3 = [0, 0, 0];
  private readonly tW: Vec3 = [0, 0, 0];

  constructor(readonly world: PhysicsWorld, private readonly slicer: Slicer) {}

  /** 放入一件完整物体：一个复合刚体 + 关节图 */
  addObject(prepared: PreparedObject, placement: Placement): DestructibleObject {
    const obj: DestructibleObject = { def: prepared.def, prepared, joints: [], bodies: new Set(), units: new Set() };
    const units = prepared.pieces.map((pp) => this.createUnit(obj, pp, pp.unit));
    this.createBody(obj, units, units.map((u) => u.data.com), { pos: placement.position, rot: quatFromAxisAngle([0, 1, 0], placement.rotationY) }, [0, 0, 0], [0, 0, 0]);
    const byPiece = new Map(units.map((u) => [u.piece.def.id, u]));
    for (const j of prepared.def.joints) {
      const js: JointState = { def: j, unitA: byPiece.get(j.a)!, unitB: byPiece.get(j.b)!, broken: false };
      js.unitA.joints.push(js);
      js.unitB.joints.push(js);
      obj.joints.push(js);
    }
    this.objects.push(obj);
    return obj;
  }

  /** 推进一个固定步长 */
  step(dt = SIM.dt): void {
    const t0 = performance.now();
    const world = this.world;
    for (const b of this.bodies.values()) {
      b.hasPrev = false;
      if (b.active && !b.grabbed && this.time >= b.graceUntil) {
        world.readVelocity(b.id, b.prevVel, b.prevAng);
        b.hasPrev = true;
      }
    }
    for (const h of this.preStep) h(dt);
    world.step(dt, SIM.substeps);
    this.time += dt;
    // 撞击判定：一步之内的速度突变（扣掉重力）即撞击
    const gy = -GRAVITY * dt;
    for (const b of [...this.bodies.values()]) {
      if (!b.hasPrev) continue;
      world.readVelocity(b.id, this.tV, this.tW);
      const dv: Vec3 = [this.tV[0] - b.prevVel[0], this.tV[1] - b.prevVel[1] - gy, this.tV[2] - b.prevVel[2]];
      const dw: Vec3 = [this.tW[0] - b.prevAng[0], this.tW[1] - b.prevAng[1], this.tW[2] - b.prevAng[2]];
      b.linVel = [this.tV[0], this.tV[1], this.tV[2]];
      b.angVel = [this.tW[0], this.tW[1], this.tW[2]];
      const dvLen = len(dv);
      const impulse = b.mass * dvLen;
      let broke = false;
      if (dvLen > SIM.minDeltaV && impulse > SIM.minImpact) broke = this.onImpact(b, dv, dw, impulse);
      // 没砸坏东西的磕碰、以及轻碎片落地：发出撞击事件（每个刚体限流），给声音与反馈用
      if (!broke && dvLen > 0.45 && this.time - b.soundAt > 0.1) {
        const u = b.units[0];
        if (u) {
          b.soundAt = this.time;
          this.events.push({ type: 'impact', objectId: b.object.def.id, material: u.data.material, position: [b.pos[0], b.pos[1], b.pos[2]], impulse, units: 1 });
        }
      }
    }
    for (const b of this.bodies.values()) {
      world.readTransform(b.id, b.pos, b.rot);
      const active = world.isActive(b.id);
      if (b.active && !active) {
        // 刚睡着：检查它有没有陷在房间内壁里（活动期间不干预求解器）
        this.worldBox(b);
        if (b.sleepCorrections < SIM.maxSleepCorrections) this.projectOutOfRoom(b);
        else b.active = false;
      } else {
        b.active = active;
      }
    }
    this.stats.stepMs = performance.now() - t0;
  }

  /** 刚体的世界空间包围盒（各单元凸包点的极值），写进 body.lo / body.hi */
  private worldBox(body: SimBody): void {
    const lo = body.lo, hi = body.hi;
    lo[0] = lo[1] = lo[2] = Infinity;
    hi[0] = hi[1] = hi[2] = -Infinity;
    for (const u of body.units) {
      const h = u.data.hull;
      for (let i = 0; i < h.length; i += 3) {
        const w = quatRotate(body.rot, [u.offset[0] + h[i], u.offset[1] + h[i + 1], u.offset[2] + h[i + 2]]);
        for (let k = 0; k < 3; k++) {
          const v = body.pos[k] + w[k];
          if (v < lo[k]) lo[k] = v;
          if (v > hi[k]) hi[k] = v;
        }
      }
    }
  }

  /**
   * 刚体睡着时，若它陷在地板、墙或天花板里超过容差，就把它推回室内；
   * 压在它上面的刚体（质心更高、底面不高于它的顶面、水平方向有重叠）一起抬同样的距离。
   *
   * 求解器的位置修正按质量反比分配：重物压着薄碎片时，碎片被压进地板，重物几乎不动；
   * 而位置修正不改速度，碎片可能在被顶出来之前就睡着。所以睡着时直接挪回去，
   * 连同上面的东西一起抬，醒来后求解器只需处理几毫米的重叠。活动期间不干预，避免和求解器来回打架。
   */
  private projectOutOfRoom(body: SimBody): void {
    const { lo, hi } = body;
    const tol = SIM.embedTolerance, keep = SIM.embedKeep;
    const d: Vec3 = [0, 0, 0];
    if (lo[1] < -tol) d[1] = -lo[1] - keep;
    else if (hi[1] > ROOM.h + tol) d[1] = ROOM.h - hi[1] + keep;
    if (lo[0] < -ROOM.hx - tol) d[0] = -ROOM.hx - lo[0] - keep;
    else if (hi[0] > ROOM.hx + tol) d[0] = ROOM.hx - hi[0] + keep;
    if (lo[2] < -ROOM.hz - tol) d[2] = -ROOM.hz - lo[2] - keep;
    else if (hi[2] > ROOM.hz + tol) d[2] = ROOM.hz - hi[2] + keep;
    body.sleepCorrections++;
    if (d[0] === 0 && d[1] === 0 && d[2] === 0) return;

    const lifted: SimBody[] = [body];
    const seen = new Set<SimBody>(lifted);
    for (let i = 0; i < lifted.length; i++) {
      const cur = lifted[i];
      for (const o of this.bodies.values()) {
        if (seen.has(o)) continue;
        if (o.lo[0] > cur.hi[0] + 0.005 || o.hi[0] < cur.lo[0] - 0.005 || o.lo[2] > cur.hi[2] + 0.005 || o.hi[2] < cur.lo[2] - 0.005) continue;
        if (o.pos[1] <= cur.pos[1] || o.lo[1] > cur.hi[1] + 0.03) continue;
        this.worldBox(o);
        seen.add(o);
        lifted.push(o);
      }
    }
    for (const o of lifted) {
      this.world.shiftBody(o.id, d, o.pos, o.rot);
      for (let k = 0; k < 3; k++) {
        o.pos[k] += d[k];
        o.lo[k] += d[k];
        o.hi[k] += d[k];
      }
      o.active = true;
    }
    this.stats.depenetrations++;
  }

  /** 单元的世界变换（渲染与拾取用） */
  unitTransform(u: Unit, outPos: Vec3, outRot: Quat): void {
    const b = u.body!;
    const o = quatRotate(b.rot, u.offset);
    outPos[0] = b.pos[0] + o[0]; outPos[1] = b.pos[1] + o[1]; outPos[2] = b.pos[2] + o[2];
    outRot[0] = b.rot[0]; outRot[1] = b.rot[1]; outRot[2] = b.rot[2]; outRot[3] = b.rot[3];
  }

  /** 射线拾取可破坏单元 */
  pick(origin: Vec3, dir: Vec3, maxDist: number): { body: SimBody; unit: Unit; point: Vec3 } | null {
    const hit = this.world.castRay(origin, dir, maxDist);
    if (!hit) return null;
    const body = this.bodies.get(hit.userData);
    if (!body) return null;
    return { body, unit: this.nearestUnit(body, hit.point), point: hit.point };
  }

  /** 两个零件之间是否仍由未断的关节连通 */
  connected(obj: DestructibleObject, pieceA: string, pieceB: string): boolean {
    const start = [...obj.units].find((u) => u.piece.def.id === pieceA && u.alive);
    if (!start) return false;
    const seen = new Set<Unit>([start]);
    const queue = [start];
    while (queue.length) {
      const u = queue.pop()!;
      if (u.piece.def.id === pieceB) return true;
      for (const j of u.joints) {
        if (j.broken) continue;
        const o = j.unitA === u ? j.unitB : j.unitA;
        if (!seen.has(o)) { seen.add(o); queue.push(o); }
      }
    }
    return false;
  }

  // ---------------------------------------------------------------- 内部

  private createUnit(obj: DestructibleObject, piece: PreparedPiece, data: UnitData): Unit {
    const u = new Unit(this.nextUnit++, obj, piece, data, this.world.convexHull(data.hull));
    this.units.set(u.id, u);
    obj.units.add(u);
    return u;
  }

  private killUnit(u: Unit): void {
    u.alive = false;
    this.world.releaseShape(u.shape);
    this.units.delete(u.id);
    u.object.units.delete(u);
  }

  /** positions：各单元质心在装配坐标系里的位置；frame：装配坐标系的世界变换 */
  private createBody(obj: DestructibleObject, units: Unit[], positions: Vec3[], frame: Frame, linVel: Vec3, angVel: Vec3): SimBody {
    let mass = 0, fr = 0, re = 0;
    const c: Vec3 = [0, 0, 0];
    for (let i = 0; i < units.length; i++) {
      const m = units[i].data.mass;
      mass += m;
      c[0] += m * positions[i][0]; c[1] += m * positions[i][1]; c[2] += m * positions[i][2];
      const mp = MATERIALS[units[i].data.material];
      fr += m * mp.friction; re += m * mp.restitution;
    }
    c[0] /= mass; c[1] /= mass; c[2] /= mass;
    let radius = 0;
    for (let i = 0; i < units.length; i++) {
      const o = sub(positions[i], c);
      units[i].offset = o;
      units[i].body = null;
      radius = Math.max(radius, len(o) + units[i].data.radius);
    }
    const lever = quatRotate(frame.rot, c);
    const pos: Vec3 = [frame.pos[0] + lever[0], frame.pos[1] + lever[1], frame.pos[2] + lever[2]];
    const index = this.nextBody++;
    const id = this.world.createBody({
      parts: units.map((u) => ({ shape: u.shape, offset: u.offset })),
      position: pos, rotation: frame.rot, linVel, angVel,
      mass, friction: fr / mass, restitution: re / mass, userData: index,
    });
    const body: SimBody = {
      id, index, object: obj, units, mass, radius, pos, rot: [frame.rot[0], frame.rot[1], frame.rot[2], frame.rot[3]],
      linVel: [linVel[0], linVel[1], linVel[2]], angVel: [angVel[0], angVel[1], angVel[2]],
      prevVel: [0, 0, 0], prevAng: [0, 0, 0], hasPrev: false, active: true, grabbed: false, graceUntil: this.time + SIM.graceTime,
      lo: [0, 0, 0], hi: [0, 0, 0], sleepCorrections: 0, soundAt: -1,
    };
    for (const u of units) u.body = body;
    this.bodies.set(index, body);
    obj.bodies.add(body);
    return body;
  }

  private removeBody(body: SimBody): void {
    this.world.destroyBody(body.id, body.index);
    this.bodies.delete(body.index);
    body.object.bodies.delete(body);
    for (const u of body.units) u.body = null;
  }

  /** 按未断关节把刚体内的单元分成连通分量 */
  private components(body: SimBody): Unit[][] {
    const idx = new Map<Unit, number>();
    body.units.forEach((u, i) => idx.set(u, i));
    const parent = body.units.map((_, i) => i);
    const find = (x: number): number => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
    for (const u of body.units) {
      for (const j of u.joints) {
        if (j.broken) continue;
        const a = idx.get(j.unitA), b = idx.get(j.unitB);
        if (a === undefined || b === undefined) continue;
        const ra = find(a), rb = find(b);
        if (ra !== rb) parent[ra] = rb;
      }
    }
    const groups = new Map<number, Unit[]>();
    body.units.forEach((u, i) => {
      const r = find(i);
      let g = groups.get(r);
      if (!g) groups.set(r, (g = []));
      g.push(u);
    });
    return [...groups.values()];
  }

  /** 单元集合变了之后重建刚体：按连通分量拆开，各自带自己的质心与速度 */
  private rebuild(body: SimBody, opts: RebuildOpts = {}): void {
    const comps = this.components(body);
    const frame: Frame = { pos: body.pos, rot: body.rot };
    const baseLin = opts.usePrev ? body.prevVel : body.linVel;
    const baseAng = opts.usePrev ? body.prevAng : body.angVel;
    const obj = body.object;
    this.removeBody(body);
    for (const comp of comps) {
      const positions = comp.map((u) => u.offset);
      let mass = 0;
      const c: Vec3 = [0, 0, 0];
      for (let i = 0; i < comp.length; i++) {
        const m = comp[i].data.mass;
        mass += m;
        c[0] += m * positions[i][0]; c[1] += m * positions[i][1]; c[2] += m * positions[i][2];
      }
      c[0] /= mass; c[1] /= mass; c[2] /= mass;
      const lever = quatRotate(frame.rot, c);
      let v = add(baseLin, cross(baseAng, lever));
      let w: Vec3 = [baseAng[0], baseAng[1], baseAng[2]];
      if (opts.burst) {
        const dir = norm(add(lever, sub(frame.pos, opts.burst.point)));
        const s = opts.burst.speed * (0.35 + 0.65 * this.rnd());
        v = add(v, [dir[0] * s + (this.rnd() - 0.5) * 0.3, dir[1] * s + (this.rnd() - 0.5) * 0.3, dir[2] * s + (this.rnd() - 0.5) * 0.3]);
        w = [(this.rnd() - 0.5) * 8, (this.rnd() - 0.5) * 8, (this.rnd() - 0.5) * 8];
      }
      this.createBody(obj, comp, positions, frame, v, w);
    }
  }

  /** 撞击点估计：冲量方向上最低的凸包顶点，再用角速度变化修正力臂 */
  private contactPoint(body: SimBody, dv: Vec3, dw: Vec3): Vec3 {
    const J = scale(dv, body.mass);
    const J2 = dot(J, J);
    const dir = norm(J);
    const inertia = 0.4 * body.mass * body.radius * body.radius;
    let rPerp = scale(cross(scale(dw, inertia), J), -1 / J2);
    const rl = len(rPerp);
    if (rl > 0.9 * body.radius) rPerp = scale(rPerp, (0.9 * body.radius) / rl);
    let bestD = Infinity, best: Vec3 = body.pos;
    for (const u of body.units) {
      const h = u.data.hull;
      for (let i = 0; i < h.length; i += 3) {
        const w = quatRotate(body.rot, [u.offset[0] + h[i], u.offset[1] + h[i + 1], u.offset[2] + h[i + 2]]);
        const d = w[0] * dir[0] + w[1] * dir[1] + w[2] * dir[2];
        if (d < bestD) { bestD = d; best = [body.pos[0] + w[0], body.pos[1] + w[1], body.pos[2] + w[2]]; }
      }
    }
    return [best[0] + rPerp[0], best[1] + rPerp[1], best[2] + rPerp[2]];
  }

  private nearestUnit(body: SimBody, point: Vec3): Unit {
    let best = body.units[0], bd = Infinity;
    for (const u of body.units) {
      const o = quatRotate(body.rot, u.offset);
      const d = Math.hypot(body.pos[0] + o[0] - point[0], body.pos[1] + o[1] - point[1], body.pos[2] + o[2] - point[2]) - u.data.radius;
      if (d < bd) { bd = d; best = u; }
    }
    return best;
  }

  private onImpact(body: SimBody, dv: Vec3, dw: Vec3, impulse: number): boolean {
    this.stats.impacts++;
    const point = this.contactPoint(body, dv, dw);
    const r = this.damage(body, point, impulse);
    return r.fractured > 0 || r.joints > 0 || r.slicing > 0;
  }

  /**
   * 道具挥击：在撞击点施加冲量（线速度 + 角速度），再做破坏判定。
   * 与物理碰撞不同，这里知道确切的撞击点，断面就切在道具真正砸到的地方。
   */
  strike(body: SimBody, point: Vec3, dir: Vec3, impulse: number): StrikeResult {
    const d = norm(dir);
    const v0: Vec3 = [0, 0, 0], w0: Vec3 = [0, 0, 0];
    this.world.readVelocity(body.id, v0, w0);
    const jx = d[0] * impulse, jy = d[1] * impulse, jz = d[2] * impulse;
    const inv = 1 / Math.max(body.mass, 1e-4);
    const v: Vec3 = [v0[0] + jx * inv, v0[1] + jy * inv, v0[2] + jz * inv];
    // 角冲量 r × J / I（转动惯量用 0.4·m·r² 的球近似，与 contactPoint 一致）
    const rx = point[0] - body.pos[0], ry = point[1] - body.pos[1], rz = point[2] - body.pos[2];
    const I = Math.max(0.4 * body.mass * body.radius * body.radius, 1e-5);
    const w: Vec3 = [
      w0[0] + (ry * jz - rz * jy) / I,
      w0[1] + (rz * jx - rx * jz) / I,
      w0[2] + (rx * jy - ry * jx) / I,
    ];
    // 限速（与刚体的最大线速度 20 m/s 留一点余量）
    const sp = len(v);
    if (sp > 18) { const k = 18 / sp; v[0] *= k; v[1] *= k; v[2] *= k; }
    this.world.setVelocity(body.id, v, w);
    // 本步的“前速度”同步成受击后的速度：碎片带着受击后的速度飞出去，下一步也不会被当成一次新的碰撞
    body.linVel = [v[0], v[1], v[2]];
    body.angVel = [w[0], w[1], w[2]];
    body.prevVel = [v[0], v[1], v[2]];
    body.prevAng = [w[0], w[1], w[2]];
    body.hasPrev = false;
    body.active = true;
    const target = this.nearestUnit(body, point);
    this.events.push({ type: 'hit', objectId: body.object.def.id, material: target.data.material, position: [point[0], point[1], point[2]], impulse, units: 1, unitId: target.id });
    const r = this.damage(body, point, impulse);
    return { unitId: target.id, ...r };
  }

  /** 清空所有可破坏物体（重开一局用：房间与物理世界保留） */
  clearObjects(): void {
    for (const b of [...this.bodies.values()]) this.removeBody(b);
    for (const u of [...this.units.values()]) this.killUnit(u);
    this.objects.length = 0;
    this.events.length = 0;
  }

  /** 在指定点做一次冲量为 impulse 的破坏判定（物理碰撞与道具挥击共用） */
  private damage(body: SimBody, point: Vec3, impulse: number): { fractured: number; joints: number; slicing: number } {
    const target = this.nearestUnit(body, point);
    const toFracture: Unit[] = [], toSlice: Unit[] = [], joints: JointState[] = [];
    for (const u of body.units) {
      const I = impulse * (u === target ? 1 : SIM.shockShare);
      if (u.data.depth === 0) {
        if (I > u.data.breakImpulse) toFracture.push(u);
      } else if (I > u.data.breakImpulse && u.data.volume > SIM.minSliceVolume && u.data.depth < SIM.maxSliceDepth) {
        toSlice.push(u);
      }
      for (const j of u.joints) if (!j.broken && I > j.def.breakImpulse) joints.push(j);
    }
    const uniqueJoints = new Set(joints);
    for (const j of uniqueJoints) this.breakJoint(j, point, impulse);
    // 预碎：整件换成预碎块；撞击点附近的预碎块随后再实时切开
    const candidates = toSlice.slice();
    let fractured = 0;
    for (const u of toFracture) {
      if (!u.alive || !u.body) continue;
      fractured++;
      for (const nu of this.fractureUnit(u, point, impulse)) candidates.push(nu);
    }
    // 运行时切割：只切撞击点附近（15 cm 内）的块，按距离排序取前几个
    const near = candidates
      .filter((u) => u.alive && u.body && u.data.volume > SIM.minSliceVolume && u.data.depth < SIM.maxSliceDepth)
      .map((u) => ({ u, d: this.distanceToPoint(u, point) - u.data.radius }))
      .filter((c) => c.d < SIM.sliceRadius)
      .sort((a, b) => a.d - b.d);
    let slicing = 0;
    for (const { u } of near.slice(0, SIM.maxSlicesPerImpact)) {
      if (u.alive && u.body && this.canSlice()) { this.requestSlice(u, point); slicing++; }
    }
    return { fractured, joints: uniqueJoints.size, slicing };
  }

  /** 单元质心到某世界坐标点的距离 */
  private distanceToPoint(u: Unit, p: Vec3): number {
    const b = u.body!;
    const o = quatRotate(b.rot, u.offset);
    return Math.hypot(b.pos[0] + o[0] - p[0], b.pos[1] + o[1] - p[1], b.pos[2] + o[2] - p[2]);
  }

  private canSlice(): boolean {
    return this.bodies.size < SIM.maxBodies && this.units.size < SIM.maxUnits;
  }

  private breakJoint(j: JointState, point: Vec3, impulse: number): void {
    j.broken = true;
    this.stats.joints++;
    this.events.push({ type: 'joint', objectId: j.unitA.object.def.id, material: j.unitA.data.material, position: point, impulse, units: 2 });
    const body = j.unitA.body;
    if (body && body === j.unitB.body) this.rebuild(body);
  }

  /** 把单元换成它的预碎块，返回新建的单元 */
  private fractureUnit(u: Unit, point: Vec3, impulse: number): Unit[] {
    const body = u.body!;
    const piece = u.piece;
    const created = piece.fragments.map((fd) => this.createUnit(u.object, piece, fd));
    this.replaceUnit(u, created, point);
    this.stats.fractures++;
    this.events.push({ type: 'fracture', objectId: u.object.def.id, material: u.data.material, position: point, impulse, units: created.length });
    this.rebuild(body, { usePrev: true, burst: { point, speed: Math.min(1.6, 0.3 * len(body.prevVel) + 0.25 * Math.sqrt(impulse / body.mass)) } });
    return created.filter((nu) => nu.alive);
  }

  /** 在刚体里用新单元替换旧单元，并把旧单元上的关节改挂到最近的新单元上 */
  private replaceUnit(u: Unit, created: Unit[], point: Vec3): void {
    const body = u.body!;
    for (const nu of created) {
      nu.offset = add(u.offset, sub(nu.data.com, u.data.com));
      nu.body = body;
      body.units.push(nu);
      this.measureInner(nu, point);
    }
    body.units.splice(body.units.indexOf(u), 1);
    for (const j of u.joints) {
      let best = created[0], bd = Infinity;
      for (const nu of created) {
        const d = dist(nu.data.com, j.def.anchor) - 0.5 * nu.data.radius;
        if (d < bd) { bd = d; best = nu; }
      }
      if (j.unitA === u) j.unitA = best; else j.unitB = best;
      best.joints.push(j);
    }
    this.killUnit(u);
  }

  /** 新单元的断面顶点到撞击点的最近距离（生成瞬间） */
  private measureInner(nu: Unit, point: Vec3): void {
    const body = nu.body!;
    const { positions, inner } = nu.data.mesh;
    for (let i = 0; i < positions.length; i += 3) {
      if (inner[i / 3] < 0.5) continue;
      const w = quatRotate(body.rot, [nu.offset[0] + positions[i], nu.offset[1] + positions[i + 1], nu.offset[2] + positions[i + 2]]);
      const d = Math.hypot(body.pos[0] + w[0] - point[0], body.pos[1] + w[1] - point[1], body.pos[2] + w[2] - point[2]);
      if (d < nu.innerNear) nu.innerNear = d;
    }
  }

  private requestSlice(u: Unit, point: Vec3): void {
    u.pendingSlice = true;
    this.stats.pending++;
    const body = u.body!;
    // 世界坐标 → 单元局部 → 物体空间 → 材质空间
    const rel = quatRotateInv(body.rot, sub(point, body.pos));
    const obj = add(u.data.com, sub(rel, u.offset));
    const local = affineApply(u.piece.def.toMaterial, obj);
    const planes = slicePlanes(u.data.material, local, u.data.raw.com, this.rnd);
    const raw = u.data.raw;
    this.slicer.slice(raw, planes).then((parts) => {
      this.stats.pending--;
      if (!u.alive || !u.body) return;
      this.applySlice(u, parts, point);
    }).catch((err) => {
      this.stats.pending--;
      u.pendingSlice = false;
      console.error('切割失败', err);
    });
  }

  private applySlice(u: Unit, parts: { positions: Float32Array; triVerts: Uint32Array; inner: Uint8Array; volume: number; com: Vec3 }[], point: Vec3): void {
    const body = u.body!;
    const piece = u.piece;
    const created = parts.map((raw) => this.createUnit(u.object, piece, makeUnitData(raw, piece.def, piece.volume, u.data.depth + 1, true)));
    for (const nu of created) nu.spawnPoint = point;
    this.replaceUnit(u, created, point);
    this.stats.slices++;
    this.events.push({ type: 'slice', objectId: u.object.def.id, material: u.data.material, position: point, impulse: 0, units: created.length });
    this.rebuild(body, { burst: { point, speed: 0.5 } });
  }

  dispose(): void {
    for (const u of [...this.units.values()]) this.killUnit(u);
    this.bodies.clear();
    this.world.dispose();
  }
}

/** 撞击点附近的切割平面（材质空间）。木头顺纹劈裂 + 横断；其余为过撞击点的随机面 */
export function slicePlanes(material: MaterialId, p: Vec3, c: Vec3, rnd: () => number): Plane[] {
  const jitter = (s: number): Vec3 => [(rnd() - 0.5) * s, (rnd() - 0.5) * s, (rnd() - 0.5) * s];
  const away = norm(sub(c, p));
  const planes: Plane[] = [];
  const through = (n: Vec3): Plane => {
    const nn = norm(n);
    const q = add(p, jitter(0.006));
    return { n: nn, d: dot(nn, q) };
  };
  if (material === 'wood') {
    const g: Vec3 = [1, 0, 0];
    const perp = sub(away, scale(g, dot(away, g)));
    if (len(perp) > 1e-3) planes.push(through(add(norm(perp), jitter(0.5))));
    planes.push(through(add(g, jitter(0.35))));
  } else {
    const count = material === 'fabric' ? 1 : 3;
    for (let i = 0; i < count; i++) planes.push(through(add(away, jitter(1.6))));
  }
  return planes;
}
