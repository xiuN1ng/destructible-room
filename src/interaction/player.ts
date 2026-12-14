// 第一人称玩家：位置与朝向、移动碰撞（房间边界 + 未碎物品的占地盒）、头部晃动、屏震
import * as THREE from 'three/webgpu';
import { ROOM } from '../room/room';

export interface Blocker { cx: number; cz: number; hx: number; hz: number }

const clamp = (x: number, a: number, b: number): number => (x < a ? a : x > b ? b : x);
const BOUND = 0.27;

export class Player {
  x = 1.45;
  z = 1.4;
  yaw = 0.72;
  pitch = -0.1;
  vx = 0;
  vz = 0;
  speed = 0;
  readonly eye = 1.56;
  readonly radius = 0.25;
  private blockers: Blocker[] = [];
  private bob = 0;
  private bobAmt = 0;
  private trauma = 0;
  private shakeT = 0;
  walkSpeed = 2.35;

  setPose(x: number, z: number, yaw: number, pitch: number): void {
    this.x = x; this.z = z; this.yaw = yaw; this.pitch = pitch;
    this.vx = 0; this.vz = 0; this.speed = 0;
  }

  /** 回到出生点（门口，面向房间） */
  respawn(): void {
    this.setPose(1.45, 1.4, 0.72, -0.1);
    this.trauma = 0;
  }

  look(dxPx: number, dyPx: number, sens = 0.0022): void {
    this.yaw -= dxPx * sens;
    this.pitch -= dyPx * sens;
    this.pitch = clamp(this.pitch, -1.25, 1.2);
  }

  setBlockers(b: Blocker[]): void { this.blockers = b; }

  addShake(amount: number): void { this.trauma = Math.min(1, this.trauma + amount); }

  update(dt: number, move: [number, number]): void {
    const fwd = move[1], str = move[0];
    const sin = Math.sin(this.yaw), cos = Math.cos(this.yaw);
    // 前 = (-sin, -cos)，右 = (cos, -sin)
    let wx = cos * str - sin * fwd;
    let wz = -sin * str - cos * fwd;
    const wl = Math.hypot(wx, wz);
    if (wl > 1) { wx /= wl; wz /= wl; }
    const k = 1 - Math.exp(-dt * 11);
    this.vx += (wx * this.walkSpeed - this.vx) * k;
    this.vz += (wz * this.walkSpeed - this.vz) * k;
    let nx = clamp(this.x + this.vx * dt, -ROOM.hx + BOUND, ROOM.hx - BOUND);
    let nz = clamp(this.z + this.vz * dt, -ROOM.hz + BOUND, ROOM.hz - BOUND);
    [nx, nz] = this.collide(nx, nz);
    if (dt > 1e-5) {
      this.vx = (nx - this.x) / dt;
      this.vz = (nz - this.z) / dt;
    }
    this.x = nx; this.z = nz;
    this.speed = Math.hypot(this.vx, this.vz);
    // 走路晃动幅度
    this.bobAmt += (Math.min(1, this.speed / 1.8) - this.bobAmt) * Math.min(1, dt * 8);
    this.bob += dt * (5.2 + this.speed * 2.3);
    // 屏震衰减
    if (this.trauma > 0) this.trauma = Math.max(0, this.trauma - dt * (1.7 + this.trauma * 1.3));
    this.shakeT += dt;
  }

  private collide(x: number, z: number): [number, number] {
    const r = this.radius;
    for (const b of this.blockers) {
      const cx = Math.max(b.cx - b.hx, Math.min(x, b.cx + b.hx));
      const cz = Math.max(b.cz - b.hz, Math.min(z, b.cz + b.hz));
      const dx = x - cx, dz = z - cz;
      const d2 = dx * dx + dz * dz;
      if (d2 >= r * r) continue;
      if (d2 < 1e-9) {
        // 圆心在盒内：往最近的边推
        const left = x - (b.cx - b.hx), right = (b.cx + b.hx) - x, near = z - (b.cz - b.hz), far = (b.cz + b.hz) - z;
        const m = Math.min(left, right, near, far);
        if (m === left) x = b.cx - b.hx - r;
        else if (m === right) x = b.cx + b.hx + r;
        else if (m === near) z = b.cz - b.hz - r;
        else z = b.cz + b.hz + r;
      } else {
        const d = Math.sqrt(d2), push = (r - d) / d;
        x += dx * push;
        z += dz * push;
      }
    }
    return [clamp(x, -ROOM.hx + BOUND, ROOM.hx - BOUND), clamp(z, -ROOM.hz + BOUND, ROOM.hz - BOUND)];
  }

  /** 把位置、朝向、晃动与屏震写进相机 */
  applyToCamera(cam: THREE.PerspectiveCamera): void {
    const t = this.shakeT;
    const tr = this.trauma * this.trauma;
    const sx = tr * 0.032 * Math.sin(t * 61.3) * Math.sin(t * 17.7 + 1.3);
    const sy = tr * 0.028 * Math.sin(t * 71.1 + 0.7);
    const sr = tr * 0.05 * Math.sin(t * 53.7 + 2.1);
    const bobY = Math.sin(this.bob * 2) * 0.018 * this.bobAmt;
    const bobX = Math.cos(this.bob) * 0.012 * this.bobAmt;
    const sin = Math.sin(this.yaw), cos = Math.cos(this.yaw);
    cam.rotation.order = 'YXZ';
    cam.position.set(this.x + cos * bobX + sx, this.eye + bobY + sy, this.z - sin * bobX);
    cam.rotation.set(this.pitch + sy * 0.3, this.yaw + sx * 0.45, sr + Math.sin(this.bob) * 0.004 * this.bobAmt);
  }

  /** 相机前向与右向（单位向量，用于挥击射线与音效声道） */
  basis(): { forward: [number, number, number]; right: [number, number, number] } {
    const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
    const sy = Math.sin(this.yaw), cy = Math.cos(this.yaw);
    return {
      forward: [-sy * cp, sp, -cy * cp],
      right: [cy, 0, -sy],
    };
  }
}
