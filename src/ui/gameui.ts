// 界面层：开始页 / HUD / 今日清单 / 道具栏 / 飘字 / 暂停页 / 完成页 / 触屏摇杆
import type { ChecklistView, Phase, ToolSlot } from '../game/game';
import type { ToolId } from '../game/tools';

export interface StartInfo {
  dateLabel: string;
  themeName: string;
  blurb: string;
  items: { label: string; total: number }[];
  tools: ToolSlot[];
  lifetime: number;
  nextUnlock: string;
  nextTheme: string;
  hintDesktop: string;
  hintTouch: string;
}

export interface HudState {
  dateLabel: string;
  themeName: string;
  damage: number;
  score: number;
  combo: number;
  comboX: number;
  comboFrac: number;
  phase: Phase;
  checklist: ChecklistView[];
  tools: ToolSlot[];
}

export interface CompleteInfo {
  time: string;
  score: number;
  maxCombo: number;
  lifetime: number;
  nextTheme: string;
  sub: string;
}

export interface UIBindings {
  onToolSelect(id: ToolId): void;
}

function need<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error('缺少界面元素 #' + id);
  return el as T;
}

const fmtInt = (n: number): string => Math.round(n).toLocaleString('zh-CN');

export class GameUI {
  private readonly hud = need('hud');
  private readonly start = need('start');
  private readonly resume = need('resume');
  private readonly complete = need('complete');
  private readonly loading = need('loading');
  private readonly status = need('status');
  private readonly ldFill = need('ld-fill');
  private readonly hudDate = need('hud-date');
  private readonly hudTheme = need('hud-theme');
  private readonly dmgFill = need('dmg-fill');
  private readonly dmgNum = need('dmg-num');
  private readonly scoreEl = need('score');
  private readonly comboEl = need('combo');
  private readonly comboX = need('combo-x');
  private readonly comboBar = need('combo-bar');
  private readonly listCount = need('list-count');
  private readonly listEl = need('list');
  private readonly toolbar = need('toolbar');
  private readonly crosshair = need('crosshair');
  private readonly toasts = need('toasts');
  private readonly btnMute = need('btn-mute');
  private readonly btnNext = need('btn-next');
  private readonly joy = need('joy');
  private readonly joyKnob = this.joy.querySelector('.joy-knob') as HTMLElement | null;
  private readonly startDate = need('start-date');
  private readonly startTheme = need('start-theme');
  private readonly startBlurb = need('start-blurb');
  private readonly startList = need('start-list');
  private readonly startTools = need('start-tool-chips');
  private readonly startLifetime = need('start-lifetime');
  private readonly startNextUnlock = need('start-nextunlock');
  private readonly startNextTheme = need('start-nexttheme');
  private readonly hintEl = need('start-hint');
  private readonly completeSub = need('complete-sub');
  private readonly cTime = need('c-time');
  private readonly cScore = need('c-score');
  private readonly cCombo = need('c-combo');
  private readonly cLifetime = need('c-lifetime');
  private readonly nextThemeName = need('next-theme-name');

  private info: StartInfo | null = null;
  private touch = false;
  private muted = false;
  private listSig = '';
  private toolSig = '';
  private lastText = new Map<HTMLElement, string>();
  private lastDmgLabel = '';
  private lastComboHidden: boolean | null = null;
  private lastComboFrac = -1;
  private lastJoy = '';
  private lastJoyCls = '';
  private pulseTimer = 0;

  constructor(private readonly cb: UIBindings) {}

  // ---------------------------------------------------------------- 加载页

  setLoading(text: string, pct?: number): void {
    this.txt(this.status, text);
    if (pct !== undefined) this.ldFill.style.width = pct.toFixed(1) + '%';
  }

  hideLoading(): void {
    this.loading.classList.add('done');
  }

  // ---------------------------------------------------------------- 覆盖页

  showStart(info: StartInfo): void {
    this.info = info;
    this.txt(this.startDate, info.dateLabel);
    this.txt(this.startTheme, info.themeName);
    this.txt(this.startBlurb, info.blurb);
    this.txt(this.startLifetime, fmtInt(info.lifetime));
    this.txt(this.startNextUnlock, info.nextUnlock);
    this.txt(this.startNextTheme, info.nextTheme);
    this.txt(this.hintEl, this.touch ? info.hintTouch : info.hintDesktop);
    this.startList.textContent = '';
    for (const it of info.items) {
      const c = document.createElement('span');
      c.className = 'chip';
      c.textContent = it.total > 1 ? `${it.label} ×${it.total}` : it.label;
      this.startList.append(c);
    }
    this.renderStartTools(info.tools);
    this.start.classList.remove('hidden');
    this.complete.classList.add('hidden');
    this.resume.classList.add('hidden');
    this.hud.classList.add('hidden');
  }

  private renderStartTools(tools: ToolSlot[]): void {
    this.startTools.textContent = '';
    for (const t of tools) {
      const c = document.createElement('span');
      c.className = 'chip' + (t.unlocked ? ' sel' : ' locked');
      c.textContent = t.unlocked ? t.name : `${t.name} · ${t.unlock}`;
      this.startTools.append(c);
    }
  }

  hideStart(): void {
    this.start.classList.add('hidden');
    this.hud.classList.remove('hidden');
  }

  showPause(v: boolean): void {
    this.resume.classList.toggle('hidden', !v);
  }

  showComplete(info: CompleteInfo): void {
    this.txt(this.completeSub, info.sub);
    this.txt(this.cTime, info.time);
    this.txt(this.cScore, fmtInt(info.score));
    this.txt(this.cCombo, fmtInt(info.maxCombo));
    this.txt(this.cLifetime, fmtInt(info.lifetime));
    this.txt(this.nextThemeName, info.nextTheme);
    this.complete.classList.remove('hidden');
    this.resume.classList.add('hidden');
    this.hud.classList.add('hidden');
  }

  showHud(): void {
    this.complete.classList.add('hidden');
    this.resume.classList.add('hidden');
    this.hud.classList.remove('hidden');
  }

  // ---------------------------------------------------------------- 小反馈

  toast(text: string, kind: 'item' | 'unlock' | 'info' = 'info'): void {
    const d = document.createElement('div');
    d.className = 'toast ' + kind;
    d.textContent = text;
    this.toasts.append(d);
    while (this.toasts.children.length > 4) this.toasts.firstElementChild?.remove();
    window.setTimeout(() => d.classList.add('out'), 1900);
    window.setTimeout(() => d.remove(), 2260);
  }

  hitPulse(): void {
    this.crosshair.classList.add('hit');
    window.clearTimeout(this.pulseTimer);
    this.pulseTimer = window.setTimeout(() => this.crosshair.classList.remove('hit'), 130);
  }

  setMuted(m: boolean): void {
    this.muted = m;
    this.txt(this.btnMute, m ? '静音' : '声音');
    this.btnMute.classList.toggle('off', m);
  }

  isMuted(): boolean { return this.muted; }

  setTouch(on: boolean): void {
    if (this.touch === on) return;
    this.touch = on;
    document.body.classList.toggle('touch', on);
    if (this.info) this.txt(this.hintEl, on ? this.info.hintTouch : this.info.hintDesktop);
    this.lastJoy = '';
    this.lastJoyCls = '';
  }

  // ---------------------------------------------------------------- 每帧刷新

  render(s: HudState): void {
    this.txt(this.hudDate, s.dateLabel);
    this.txt(this.hudTheme, s.themeName);
    const raw = Math.max(0, Math.min(100, s.damage * 100));
    const dmgLabel = raw <= 0 ? '0%' : raw < 9.95 ? raw.toFixed(1) + '%' : Math.round(raw) + '%';
    if (dmgLabel !== this.lastDmgLabel) {
      this.lastDmgLabel = dmgLabel;
      this.dmgFill.style.width = raw.toFixed(1) + '%';
      this.txt(this.dmgNum, dmgLabel);
    }
    this.txt(this.scoreEl, fmtInt(s.score));
    const hideCombo = s.combo < 2 || s.comboFrac <= 0;
    if (hideCombo !== this.lastComboHidden) {
      this.lastComboHidden = hideCombo;
      this.comboEl.classList.toggle('hidden', hideCombo);
    }
    if (!hideCombo) {
      this.txt(this.comboX, '×' + s.comboX.toFixed(1));
      const frac = Math.round(Math.max(0, Math.min(1, s.comboFrac)) * 100);
      if (frac !== this.lastComboFrac) {
        this.lastComboFrac = frac;
        this.comboBar.style.width = frac + '%';
      }
    }
    this.renderChecklist(s.checklist);
    this.renderToolbar(s.tools);
  }

  private renderChecklist(list: ChecklistView[]): void {
    const sig = list.map((c) => c.objectId + ':' + c.done + '/' + c.total).join('|');
    if (sig === this.listSig) return;
    this.listSig = sig;
    this.listEl.textContent = '';
    let doneAll = 0, totalAll = 0;
    for (const c of list) {
      const li = document.createElement('li');
      const done = c.done >= c.total;
      if (done) li.className = 'done';
      const tick = document.createElement('i'); tick.className = 'tick';
      const nm = document.createElement('span'); nm.className = 'nm'; nm.textContent = c.label;
      const ct = document.createElement('span'); ct.className = 'ct num'; ct.textContent = c.done + '/' + c.total;
      li.append(tick, nm, ct);
      this.listEl.append(li);
      doneAll += Math.min(c.done, c.total);
      totalAll += c.total;
    }
    this.txt(this.listCount, doneAll + '/' + totalAll);
  }

  private renderToolbar(tools: ToolSlot[]): void {
    const sig = tools.map((t) => t.id + (t.unlocked ? '1' : '0') + (t.selected ? '1' : '0')).join('|');
    if (sig === this.toolSig) return;
    this.toolSig = sig;
    this.toolbar.textContent = '';
    for (const t of tools) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'tool' + (t.selected ? ' sel' : '') + (t.unlocked ? '' : ' locked');
      b.title = t.unlocked ? t.desc : `累计破坏值达到 ${t.unlock} 解锁`;
      const k = document.createElement('kbd'); k.textContent = t.key;
      const nm = document.createElement('b'); nm.textContent = t.name;
      b.append(k, nm);
      if (!t.unlocked) {
        const em = document.createElement('em'); em.className = 'num'; em.textContent = String(t.unlock);
        b.append(em);
      }
      b.addEventListener('click', () => { b.blur(); this.cb.onToolSelect(t.id); });
      this.toolbar.append(b);
    }
    const sel = tools.find((t) => t.selected);
    this.txt(this.btnNext, sel ? `${sel.name} ⇄` : '换道具');
  }

  /** 触屏虚拟摇杆的位置（屏幕坐标）；没在拖时在左下角显示提示位 */
  setJoy(j: { active: boolean; ox: number; oy: number; kx: number; ky: number }): void {
    if (j.active) {
      if (this.lastJoyCls !== 'on') {
        this.lastJoyCls = 'on';
        this.joy.classList.add('on');
        this.joy.classList.remove('hint');
      }
      this.placeJoy(j.ox, j.oy, j.kx - j.ox, j.ky - j.oy);
    } else if (this.touch) {
      if (this.lastJoyCls !== 'hint') {
        this.lastJoyCls = 'hint';
        this.joy.classList.remove('on');
        this.joy.classList.add('hint');
      }
      this.placeJoy(92, window.innerHeight - 124, 0, 0);
    } else if (this.lastJoyCls !== '') {
      this.lastJoyCls = '';
      this.joy.classList.remove('on', 'hint');
    }
  }

  private placeJoy(x: number, y: number, kx: number, ky: number): void {
    const key = x.toFixed(1) + ',' + y.toFixed(1) + ',' + kx.toFixed(1) + ',' + ky.toFixed(1);
    if (key === this.lastJoy) return;
    this.lastJoy = key;
    this.joy.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
    if (this.joyKnob) this.joyKnob.style.transform = `translate(${kx.toFixed(1)}px, ${ky.toFixed(1)}px)`;
  }

  private txt(el: HTMLElement, s: string): void {
    if (this.lastText.get(el) === s) return;
    this.lastText.set(el, s);
    el.textContent = s;
  }
}
