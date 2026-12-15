"""用真实挥击路径把一间主题屋的今日清单清空，验证「能完成」。
背景：大锤的溅射（冲量 62×0.45）会把桌椅其余零件打碎、只留下桌面板 / 椅座面完整，
以前按「所有零件都得碎」判定，清单永远停在 1/3（玩家反馈「无法完成的任务」）。
本脚本每轮挑一件还没算砸碎的物品、瞄准它最大的一块完整可碎件，走到合法站位（房间内 + 不卡进家具占地盒）
用大锤真挥击（raycast + 扇形溅射都走游戏里的 Weapons），直到清单清空；清不掉就失败。
用法：python3 tools/clear-room.py <url> [主题 ...]   # 默认 classroom office showroom
"""
import json
import sys
import time

from playwright.sync_api import sync_playwright

base = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:4200/index.html'
themes = sys.argv[2:] or ['classroom', 'office', 'showroom']
sep = '&' if '?' in base else '?'
flags = ['--ignore-gpu-blocklist', '--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader',
         '--use-webgpu-adapter=swiftshader', '--enable-unsafe-swiftshader', '--disable-gpu-watchdog']

CLEAR_JS = '''async (maxSwings) => {
  const R = window.__room, sim = R.sim, pl = R.player;
  const intactUnits = (o) => {
    const out = [];
    for (const u of o.units.values()) {
      if (u.data.depth !== 0 || !u.piece.def.recipe || !u.body) continue;
      const p = [0, 0, 0], q = [0, 0, 0, 1];
      sim.unitTransform(u, p, q);
      out.push({ u, p, vol: u.data.volume, r: u.data.radius, id: u.id });
    }
    out.sort((a, b) => b.vol - a.vol);
    return out;
  };
  // 站位候选：围绕目标点的一圈角度 × 几个水平距离，要求站在房间里、且不卡进家具占地盒
  const standCandidates = (t) => {
    const eye = 1.56, reach = 1.72;                 // 大锤够 1.85 m，留 13 cm 余量
    const dy = Math.abs(eye - t.p[1]);
    if (dy >= reach - 0.15) return [];
    const maxH = Math.sqrt(Math.max(0.05, reach * reach - dy * dy));
    const dists = [];
    for (const k of [0.98, 0.85, 0.7, 0.55, 0.42]) dists.push(Math.min(maxH * k, 1.35));
    dists.push(Math.max(0.3, Math.min(0.5, maxH * 0.9)));
    const out = [];
    for (let a = 0; a < 16; a++) {
      const ang = (a / 16) * Math.PI * 2;
      for (const d of dists) {
        const x = t.p[0] + Math.cos(ang) * d, z = t.p[2] + Math.sin(ang) * d;
        if (Math.abs(x) > 2.1 - 0.29 || Math.abs(z) > 2.5 - 0.29) continue;
        let bad = false;
        for (const b of pl.blockers) {
          const cx = Math.max(b.cx - b.hx, Math.min(x, b.cx + b.hx));
          const cz = Math.max(b.cz - b.hz, Math.min(z, b.cz + b.hz));
          if ((x - cx) ** 2 + (z - cz) ** 2 < 0.27 * 0.27) { bad = true; break; }
        }
        if (bad) continue;
        const score = Math.hypot(x - pl.x, z - pl.z);   // 别跑太远
        out.push({ x, z, score });
      }
    }
    out.sort((a, b) => a.score - b.score);
    return out;
  };

  const failed = new Set();     // 试过但没打动的站位，之后轮换下一个
  const log = [];
  let swings = 0, misses = 0;
  while (swings < maxSwings) {
    const st = R.state();
    if (st.game.phase === 'complete') break;
    // 还没算砸碎、且还有完整可碎件的物品
    const todo = [];
    for (let i = 0; i < sim.objects.length; i++) {
      if (R.game.objDone[i]) continue;
      const units = intactUnits(sim.objects[i]);
      if (!units.length) continue;
      todo.push({ i, o: sim.objects[i], units });
    }
    if (!todo.length) break;
    // 离玩家最近的那件先打
    todo.sort((a, b) => Math.hypot(a.units[0].p[0] - pl.x, a.units[0].p[2] - pl.z) - Math.hypot(b.units[0].p[0] - pl.x, b.units[0].p[2] - pl.z));
    const job = todo[0];
    const cands = standCandidates(job.units[0]).filter((c) => !failed.has(job.i + ':' + c.x.toFixed(2) + ',' + c.z.toFixed(2)));
    if (!cands.length) {
      // 这件物品的所有候选站位都打不动，换它身上的下一块零件再试
      log.push({ stuck: job.o.def.id, i: job.i, units: job.units.length, pieces: job.units.map((u) => u.u.piece.def.id) });
      break;
    }
    const c = cands[0];
    const t = job.units[0];
    R.setPose(c.x, c.z, 0, 0);
    R.lookAtPoint(t.p[0], t.p[1], t.p[2]);
    const before = (() => {
      let n = 0;
      for (const u of job.o.units.values()) if (u.data.depth === 0 && u.piece.def.recipe) n++;
      return n;
    })();
    const ok = R.attack();
    await R.advance(1.0);
    swings++;
    let after = 0;
    for (const u of job.o.units.values()) if (u.data.depth === 0 && u.piece.def.recipe) after++;
    const moved = R.state().pose;
    if (Math.hypot(moved.x - c.x, moved.z - c.z) > 0.05) {
      log.push({ standPushed: job.o.def.id, from: [c.x, c.z], to: [moved.x, moved.z] });
    }
    if (!ok || after >= before) {
      misses++;
      failed.add(job.i + ':' + c.x.toFixed(2) + ',' + c.z.toFixed(2));
    } else {
      failed.clear();
    }
  }
  const st = R.state();
  const damage = {};
  for (let i = 0; i < sim.objects.length; i++) {
    const o = sim.objects[i];
    if (R.game.objDone[i]) continue;
    let pieces = 0, joints = 0, jointsBroken = 0;
    for (const u of o.units.values()) if (u.data.depth === 0 && u.piece.def.recipe) pieces++;
    for (const j of o.joints) { joints++; if (j.broken) jointsBroken++; }
    damage[o.def.id + '#' + i] = { pieces, joints, jointsBroken };
  }
  return { phase: st.game.phase, swings, misses, score: st.game.score, damage: st.game.damage,
           checklist: st.game.checklist.filter((c) => c.done < c.total), left: damage, log: log.slice(0, 8) };
}'''


def run(b, theme):
    ctx = b.new_context(viewport={'width': 960, 'height': 540})
    pg = ctx.new_page()
    logs = []
    # 只收 JS 异常与真正失败的请求；浏览器给网络失败打的 "Failed to load resource" 汇总省略 URL，改由 requestfailed 按地址过滤
    pg.on('pageerror', lambda e: logs.append('[pageerror] ' + str(e)[:200]))
    pg.on('requestfailed', lambda r: None if 'agent.minimax.cn' in r.url else logs.append('[failed] ' + r.url[:140]))
    t0 = time.time()
    pg.goto(f'{base}{sep}headless=1&w=960&theme={theme}', wait_until='domcontentloaded')
    pg.wait_for_function('!!(window.__room && window.__room.ready)', timeout=300000)
    boot = round(time.time() - t0, 1)
    pg.evaluate('window.__room.start(); window.__room.game.profile.lifetime = 99999; window.__room.selectTool("sledge")')
    res = pg.evaluate(CLEAR_JS, 140)
    ok = res['phase'] == 'complete' and not res['checklist'] and not res['left']
    print(('  通过  ' if ok else '  未通过 ') + f'{theme} — 启动 {boot}s，大锤 {res["swings"]} 次挥击（{res["misses"]} 次没打动），' +
          f'破坏值 {res["score"]}，破坏度 {res["damage"]}', flush=True)
    if not ok:
        print('      未清空：' + json.dumps({'checklist': res['checklist'], 'left': res['left'], 'log': res['log']}, ensure_ascii=False), flush=True)
    if logs:
        print('      控制台错误：' + ' | '.join(logs[:4]), flush=True)
    ctx.close()
    return ok and not logs


with sync_playwright() as p:
    b = p.chromium.launch(headless=True, args=flags)
    all_ok = True
    for t in themes:
        all_ok = run(b, t) and all_ok
    b.close()
print('全部通过' if all_ok else '有主题屋清不掉', flush=True)
sys.exit(0 if all_ok else 1)
