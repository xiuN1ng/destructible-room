"""第一人称玩法冒烟测试（无头浏览器）：
  一、桌面：开始页 → 点「进入房间」→ 键盘走路 → 瞄准挥击砸碎物品 → 音效与计分 → R 重开
  二、触屏：390×844 手机视口 → 点开始 → 左半屏虚拟摇杆走路 → 右半屏拖动转视角 → 点「换」切道具 → 点「砸」挥击
无头参数下不启动 requestAnimationFrame 主循环，由脚本调用 __room.advance() 逐步推进（与主循环同一个 tick）。
用法：python3 tools/smoke.py <url>"""
import json
import sys
import time

from playwright.sync_api import sync_playwright

base = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:4173/'
sep = '&' if '?' in base else '?'
flags = ['--ignore-gpu-blocklist', '--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader',
         '--use-webgpu-adapter=swiftshader', '--enable-unsafe-swiftshader', '--disable-gpu-watchdog']

results = []


def check(name, ok, detail):
    results.append((name, bool(ok), detail))
    print(('  通过  ' if ok else '  未通过 ') + name + ' — ' + detail, flush=True)


def body_of(pg, object_id):
    return pg.evaluate('''(id) => {
      for (const b of window.__room.sim.bodies.values()) if (b.object.def.id === id) return [b.pos[0], b.pos[1], b.pos[2]];
      return null;
    }''', object_id)


with sync_playwright() as p:
    b = p.chromium.launch(headless=True, args=flags)

    # ------------------------------------------------------------------ 一、桌面
    pg = b.new_page(viewport={'width': 960, 'height': 540})
    logs = []
    pg.on('console', lambda m: logs.append(f'[{m.type}] {m.text[:300]}') if m.type in ('error', 'warning') else None)
    pg.on('pageerror', lambda e: logs.append(f'[pageerror] {str(e)[:300]}'))
    pg.goto(base + sep + 'headless=1&w=960&theme=sample')
    pg.wait_for_function('window.__room && window.__room.ready', timeout=300000)
    print('桌面：就绪', flush=True)

    check('1 开始页可见', pg.evaluate('!document.getElementById("start").classList.contains("hidden")') and pg.evaluate('document.getElementById("hud").classList.contains("hidden")'),
          '开始页显示、HUD 隐藏；今日主题=' + pg.evaluate('document.getElementById("start-theme").textContent') + '，清单=' + str(pg.evaluate('[...document.querySelectorAll("#start-list .chip")].length')) + ' 项')
    pg.click('#btn-start')
    pg.evaluate('window.__room.advance(0.2)')
    st = pg.evaluate('window.__room.state()')
    check('2 进入房间', st['game']['phase'] == 'playing' and pg.evaluate('document.getElementById("start").classList.contains("hidden")') and not pg.evaluate('document.getElementById("hud").classList.contains("hidden")'),
          '阶段=playing，HUD 显示；指针锁定 locked=%s lockFailed=%s' % (st['input']['locked'], st['input']['lockFailed']))

    # 键盘走路：按住 W 前进
    x0, z0 = st['pose']['x'], st['pose']['z']
    pg.keyboard.down('KeyW')
    pg.evaluate('window.__room.advance(0.5)')
    pg.keyboard.up('KeyW')
    st2 = pg.evaluate('window.__room.state()')
    moved = abs(st2['pose']['x'] - x0) + abs(st2['pose']['z'] - z0)
    check('3 WASD 走动', moved > 0.3, f'从 ({x0:.2f},{z0:.2f}) 走到 ({st2["pose"]["x"]:.2f},{st2["pose"]["z"]:.2f})，位移 {moved:.2f} m')

    # 道具切换：数字键 1 换拳头，E 换回下一件
    pg.keyboard.press('Digit1')
    pg.evaluate('window.__room.advance(0.05)')
    sel1 = pg.evaluate('window.__room.state().game.selected')
    pg.keyboard.press('KeyE')
    pg.evaluate('window.__room.advance(0.05)')
    sel2 = pg.evaluate('window.__room.state().game.selected')
    check('4 多种道具切换', sel1 == 'fist' and sel2 == 'hammer',
          f'按 1 → {sel1}，按 E → {sel2}；已解锁：' + ','.join(t['id'] for t in pg.evaluate('window.__room.state().game.tools') if t['unlocked']))

    # 走到花瓶前，瞄准，用真实鼠标点击挥击
    pg.evaluate('window.__room.setPose(-0.45, 1.05, 0, 0)')
    pos = body_of(pg, 'vase')
    pg.evaluate(f'window.__room.lookAtPoint({pos[0]}, {pos[1]}, {pos[2]})')
    pg.evaluate('window.__room.advance(0.1)')
    for attempt in range(3):
        before = pg.evaluate('window.__room.state().weapons.swings')
        # 指针已锁定：原地按下松开就是挥击（Playwright 注入鼠标事件时会附带一次位移，所以按完重新瞄准）
        pg.mouse.down()
        pg.mouse.up()
        pg.evaluate(f'window.__room.lookAtPoint({pos[0]}, {pos[1]}, {pos[2]})')
        pg.evaluate('window.__room.advance(0.75)')
        after = pg.evaluate('window.__room.state().weapons.swings')
        if after > before:
            break
    st3 = pg.evaluate('window.__room.state()')
    strike = st3['weapons']['lastStrike'] or {}
    check('5 鼠标挥击砸碎物品', st3['weapons']['swings'] > 0 and bool(strike.get('broke')) and st3['game']['score'] > 0,
          f'挥击 {st3["weapons"]["swings"]} 次，命中 {strike.get("hits")} 个刚体、破碎={strike.get("broke")}；破坏值 {st3["game"]["score"]}，连击 {st3["game"]["maxCombo"]}，清单完成 ' +
          ','.join(f'{c["label"]}{c["done"]}/{c["total"]}' for c in st3['game']['checklist'] if c['done']))

    # 音效：程序化 PCM 播放记录
    audio = st3['audio']
    check('6 音效播放与静音', audio['state'] == 'running' and audio['played'] > 0 and any(n.startswith('fracture.') for n in audio['names']),
          f'AudioContext={audio["state"]}，播放 {audio["played"]} 次，涉及：{",".join(audio["names"][:8])}')
    pg.keyboard.press('KeyM')
    pg.evaluate('window.__room.advance(0.05)')
    muted = pg.evaluate('window.__room.state().game.muted')
    pg.keyboard.press('KeyM')

    # R 重开
    pg.keyboard.press('KeyR')
    pg.evaluate('window.__room.advance(0.3)')
    st4 = pg.evaluate('window.__room.state()')
    intact = pg.evaluate('window.__room.sim.objects.find((o) => o.def.id === "vase").units.size')
    check('7 R 一键重开', st4['game']['score'] == 0 and st4['game']['damage'] < 0.005 and intact <= 2 and st4['game']['lifetime'] >= st3['game']['lifetime'],
          f'本局破坏值={st4["game"]["score"]}，破坏度={st4["game"]["damage"]:.4f}，花瓶单元数回到 {intact}，累计破坏值保留 {st4["game"]["lifetime"]}；静音切换={muted}')
    for l in logs[:12]:
        print(l)
    pg.close()

    # ------------------------------------------------------------------ 二、触屏
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, has_touch=True, is_mobile=True, device_scale_factor=2,
                        user_agent='Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1')
    tp = ctx.new_page()
    tlogs = []
    tp.on('console', lambda m: tlogs.append(f'[{m.type}] {m.text[:300]}') if m.type in ('error', 'warning') else None)
    tp.on('pageerror', lambda e: tlogs.append(f'[pageerror] {str(e)[:300]}'))
    tp.goto(base + sep + 'headless=1&w=640&theme=sample')
    tp.wait_for_function('window.__room && window.__room.ready', timeout=300000)
    print('触屏：就绪', flush=True)
    check('8 触屏识别与开始页', tp.evaluate('document.body.classList.contains("touch")'),
          'body.touch 已置位，开始提示：' + tp.evaluate('document.getElementById("start-hint").textContent')[:40])
    tp.tap('#btn-start')
    tp.evaluate('window.__room.advance(0.2)')
    st = tp.evaluate('window.__room.state()')
    smash_display = tp.evaluate("getComputedStyle(document.getElementById('btn-smash')).display")
    check('9 触屏进入房间', st['game']['phase'] == 'playing' and st['input']['enabled'],
          '阶段=%s，砸按钮 display=%s' % (st['game']['phase'], smash_display))

    # 左半屏摇杆：CDP 真实触摸事件
    cdp = ctx.new_cdp_session(tp)
    x0, z0 = st['pose']['x'], st['pose']['z']

    def touch(kind, points):
        cdp.send('Input.dispatchTouchEvent', {'type': kind, 'touchPoints': points})

    touch('touchStart', [{'x': 90, 'y': 700, 'id': 1}])
    tp.evaluate('window.__room.advance(0.1)')
    joy1 = tp.evaluate('window.__room.state().input.joy')
    touch('touchMove', [{'x': 90, 'y': 640, 'id': 1}])
    tp.evaluate('window.__room.advance(0.5)')
    joy2 = tp.evaluate('window.__room.state().input.joy')
    touch('touchEnd', [])
    tp.evaluate('window.__room.advance(0.2)')
    st2 = tp.evaluate('window.__room.state()')
    moved = abs(st2['pose']['x'] - x0) + abs(st2['pose']['z'] - z0)
    check('10 左半屏虚拟摇杆', joy1['active'] and moved > 0.25,
          f'摇杆激活={joy1["active"]} → 推前 60px → 位移 {moved:.2f} m；摇杆圆心 ({joy2["ox"]:.0f},{joy2["oy"]:.0f}) 当前 ({joy2["kx"]:.0f},{joy2["ky"]:.0f})')

    # 右半屏拖动看视角
    yaw0 = st2['pose']['yaw']
    touch('touchStart', [{'x': 300, 'y': 420, 'id': 2}])
    touch('touchMove', [{'x': 350, 'y': 420, 'id': 2}])
    touch('touchMove', [{'x': 380, 'y': 420, 'id': 2}])
    tp.evaluate('window.__room.advance(0.2)')
    touch('touchEnd', [])
    tp.evaluate('window.__room.advance(0.1)')
    yaw1 = tp.evaluate('window.__room.state().pose.yaw')
    check('11 右半屏拖动转视角', abs(yaw1 - yaw0) > 0.05, f'yaw {yaw0:.3f} → {yaw1:.3f}')

    # 点「砸」按钮：真实触摸点按按钮中心
    tp.evaluate('window.__room.setPose(-0.45, 1.05, 0, 0)')
    pos = body_of(tp, 'vase')
    tp.evaluate(f'window.__room.lookAtPoint({pos[0]}, {pos[1]}, {pos[2]})')
    tp.evaluate('window.__room.advance(0.1)')
    box = tp.evaluate('''() => { const r = document.getElementById('btn-smash').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, top: document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2).id }; }''')
    sw0 = tp.evaluate('window.__room.state().weapons.swings')
    touch('touchStart', [{'x': box['x'], 'y': box['y'], 'id': 3}])
    touch('touchEnd', [])
    tp.evaluate('window.__room.advance(0.75)')
    st3 = tp.evaluate('window.__room.state()')
    check('12 触屏「砸」按钮挥击', box['top'] == 'btn-smash' and st3['weapons']['swings'] > sw0,
          f'按钮中心命中元素=#{box["top"]}，挥击 {sw0} → {st3["weapons"]["swings"]}，破坏值 {st3["game"]["score"]}，砸碎：' + ','.join(f'{c["label"]}{c["done"]}/{c["total"]}' for c in st3['game']['checklist'] if c['done']))

    # 点「换」按钮切道具
    sel0 = st3['game']['selected']
    box2 = tp.evaluate('''() => { const r = document.getElementById('btn-next').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, top: document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2).id }; }''')
    touch('touchStart', [{'x': box2['x'], 'y': box2['y'], 'id': 4}])
    touch('touchEnd', [])
    tp.evaluate('window.__room.advance(0.1)')
    sel1 = tp.evaluate('window.__room.state().game.selected')
    check('13 触屏「换」按钮切道具', box2['top'] == 'btn-next' and sel1 != sel0, f'按钮中心命中元素=#{box2["top"]}，道具 {sel0} → {sel1}')
    for l in tlogs[:12]:
        print(l)
    ctx.close()
    b.close()

ok = all(r[1] for r in results)
print('全部通过' if ok else '有未通过项', flush=True)
sys.exit(0 if ok else 2)
