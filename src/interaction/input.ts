// 输入：键鼠（指针锁定）与触屏（左半屏虚拟摇杆 + 右半屏拖动视角）
export interface InputCallbacks {
  /** 视角增量（像素，已按设备灵敏度折算前的原始量） */
  onLook(dx: number, dy: number): void;
  onAttack(): void;
  onTool(index: number): void;
  onCycleTool(dir: number): void;
  onReset(): void;
  onMute(): void;
  /** 任意用户手势（解锁音频） */
  onGesture(): void;
  /** 第一次看到触屏事件 */
  onTouch(): void;
  onLockChange(locked: boolean): void;
  onLockError(): void;
}

export const JOY_RADIUS = 56;

export class Input {
  readonly keys = new Set<string>();
  /** 触屏摇杆：原点与当前触点（屏幕坐标），半径 JOY_RADIUS */
  readonly joy = { active: false, ox: 0, oy: 0, kx: 0, ky: 0 };
  enabled = false;
  locked = false;
  touchSeen = false;
  /** 指针锁定不可用时的降级：按住左键拖动看，轻点一下算挥击 */
  lockFailed = false;
  private dragLook = false;
  private downT = 0; private dragMoved = 0;
  /** 刚锁定指针的时间：拿到锁的最初几十毫秒里浏览器会送来一次异常大的位移，丢掉 */
  private lockAt = 0;
  private pointers = new Map<number, { role: 'joy' | 'look'; lx: number; ly: number }>();

  constructor(private readonly canvas: HTMLCanvasElement, private readonly cb: InputCallbacks) {
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
    document.addEventListener('mousemove', this.onMouseMove);
    document.addEventListener('mouseup', this.onMouseUp);
    document.addEventListener('pointerlockchange', this.onLockChange);
    document.addEventListener('pointerlockerror', this.onLockError);
    canvas.addEventListener('mousedown', this.onMouseDown);
    canvas.addEventListener('pointerdown', this.onPointerDown);
    canvas.addEventListener('pointermove', this.onPointerMove);
    canvas.addEventListener('pointerup', this.onPointerUp);
    canvas.addEventListener('pointercancel', this.onPointerUp);
    canvas.addEventListener('contextmenu', this.onCtx);
  }

  private onCtx = (e: Event): void => { e.preventDefault(); };

  private onKeyDown = (e: KeyboardEvent): void => {
    const c = e.code;
    const control = c === 'KeyW' || c === 'KeyA' || c === 'KeyS' || c === 'KeyD' || c === 'ArrowUp' || c === 'ArrowDown' || c === 'ArrowLeft' || c === 'ArrowRight' || c === 'Space';
    if (control && this.enabled) e.preventDefault();
    this.keys.add(c);
    if (e.repeat) return;
    if (c === 'KeyR') { this.cb.onReset(); return; }
    if (c === 'KeyM') { this.cb.onMute(); return; }
    if (!this.enabled) return;
    if (c === 'Space') { this.cb.onGesture(); this.cb.onAttack(); }
    else if (c === 'KeyQ') this.cb.onCycleTool(-1);
    else if (c === 'KeyE') this.cb.onCycleTool(1);
    else if (c.startsWith('Digit')) {
      const n = Number(c.slice(5));
      if (n >= 1 && n <= 5) this.cb.onTool(n - 1);
    }
  };

  private onKeyUp = (e: KeyboardEvent): void => { this.keys.delete(e.code); };
  private onBlur = (): void => { this.keys.clear(); this.joy.active = false; this.pointers.clear(); };

  private onMouseMove = (e: MouseEvent): void => {
    if (!this.enabled) return;
    if (this.locked) {
      if (performance.now() - this.lockAt < 100) return;
      this.cb.onLook(e.movementX || 0, e.movementY || 0);
    } else if (this.dragLook) {
      this.dragMoved += Math.abs(e.movementX || 0) + Math.abs(e.movementY || 0);
      this.cb.onLook(e.movementX || 0, e.movementY || 0);
    }
  };

  private onMouseDown = (e: MouseEvent): void => {
    if (e.button !== 0 || !this.enabled) return;
    this.cb.onGesture();
    if (this.locked) { this.cb.onAttack(); return; }
    if (this.lockFailed) {
      // 降级模式：按住拖动看，轻点算挥击
      this.dragLook = true;
      this.dragMoved = 0;
      this.downT = performance.now();
      return;
    }
    this.requestLock();
  };

  private onMouseUp = (e: MouseEvent): void => {
    if (e.button !== 0 || !this.dragLook) return;
    this.dragLook = false;
    const dt = performance.now() - this.downT;
    if (this.dragMoved < 8 && dt < 300) this.cb.onAttack();
  };

  requestLock(): void {
    if (this.lockFailed) return;
    if (this.touchSeen && !(window.matchMedia && window.matchMedia('(pointer: fine)').matches)) return;
    try {
      const p = this.canvas.requestPointerLock() as unknown as Promise<void> | undefined;
      if (p && typeof p.catch === 'function') p.catch(() => { this.lockFailed = true; this.cb.onLockError(); });
    } catch {
      this.lockFailed = true;
      this.cb.onLockError();
    }
    // 有些浏览器不返回 Promise 也不抛错，而是异步派发 pointerlockerror —— 在 onLockError 里同样处理
  }

  exitLock(): void {
    if (document.pointerLockElement === this.canvas) document.exitPointerLock();
  }

  private onLockChange = (): void => {
    const locked = document.pointerLockElement === this.canvas;
    const changed = locked !== this.locked;
    this.locked = locked;
    if (locked) this.lockAt = performance.now();
    if (!locked) this.keys.clear();
    if (changed) this.cb.onLockChange(locked);
  };

  private onLockError = (): void => {
    this.lockFailed = true;
    this.cb.onLockError();
  };

  // ---------------------------------------------------------------- 触屏

  private onPointerDown = (e: PointerEvent): void => {
    if (e.pointerType === 'mouse') return;
    this.touchSeen = true;
    this.cb.onTouch();
    this.cb.onGesture();
    if (!this.enabled) return;
    if (e.clientX < window.innerWidth * 0.5) {
      if (!this.joy.active) {
        this.joy.active = true;
        this.joy.ox = e.clientX; this.joy.oy = e.clientY;
        this.joy.kx = e.clientX; this.joy.ky = e.clientY;
        this.pointers.set(e.pointerId, { role: 'joy', lx: e.clientX, ly: e.clientY });
      }
    } else {
      this.pointers.set(e.pointerId, { role: 'look', lx: e.clientX, ly: e.clientY });
    }
    try { this.canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    e.preventDefault();
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (e.pointerType === 'mouse') return;
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    if (p.role === 'joy') {
      let dx = e.clientX - this.joy.ox, dy = e.clientY - this.joy.oy;
      const d = Math.hypot(dx, dy);
      if (d > JOY_RADIUS) { dx = (dx / d) * JOY_RADIUS; dy = (dy / d) * JOY_RADIUS; }
      this.joy.kx = this.joy.ox + dx; this.joy.ky = this.joy.oy + dy;
    } else {
      const dx = e.clientX - p.lx, dy = e.clientY - p.ly;
      p.lx = e.clientX; p.ly = e.clientY;
      this.cb.onLook(dx * 2.15, dy * 2.15);
    }
  };

  private onPointerUp = (e: PointerEvent): void => {
    if (e.pointerType === 'mouse') return;
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    this.pointers.delete(e.pointerId);
    if (p.role === 'joy') this.joy.active = false;
  };

  /** 移动输入：x 右为正，y 前为正，长度 ≤ 1 */
  moveVector(): [number, number] {
    let x = 0, y = 0;
    const k = this.keys;
    if (k.has('KeyA') || k.has('ArrowLeft')) x -= 1;
    if (k.has('KeyD') || k.has('ArrowRight')) x += 1;
    if (k.has('KeyW') || k.has('ArrowUp')) y += 1;
    if (k.has('KeyS') || k.has('ArrowDown')) y -= 1;
    if (this.joy.active) {
      x += (this.joy.kx - this.joy.ox) / JOY_RADIUS;
      y += -(this.joy.ky - this.joy.oy) / JOY_RADIUS;
    }
    const l = Math.hypot(x, y);
    if (l > 1) { x /= l; y /= l; }
    return [x, y];
  }
}
