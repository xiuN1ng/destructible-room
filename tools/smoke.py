"""交互冒烟测试：用真实的鼠标事件抓起花瓶拖动、松手甩出去，检查物体确实动了、碎了。
无头参数下不启动主循环，由脚本手动推进物理步（沙箱的软件渲染环境里 WebGPU 画布一呈现就销毁设备，
没法验证 requestAnimationFrame 主循环；这里验证的是抓取逻辑本身）。
用法：python3 tools/smoke.py <url>"""
import sys

from playwright.sync_api import sync_playwright

url = sys.argv[1]
flags = ['--ignore-gpu-blocklist', '--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader',
         '--use-webgpu-adapter=swiftshader', '--enable-unsafe-swiftshader', '--disable-gpu-watchdog']
with sync_playwright() as p:
    b = p.chromium.launch(headless=True, args=flags)
    pg = b.new_page(viewport={'width': 960, 'height': 540})
    logs = []
    pg.on('console', lambda m: logs.append(f'[{m.type}] {m.text[:300]}') if m.type in ('error', 'warning') else None)
    pg.on('pageerror', lambda e: logs.append(f'[pageerror] {str(e)[:300]}'))
    pg.goto(url + '?headless=1&w=960')
    pg.wait_for_function('window.__room && window.__room.ready', timeout=300000)
    pg.evaluate('window.__room.step(30)')
    pos = pg.evaluate('''() => {
      const { sim, view } = window.__room;
      const b = [...sim.bodies.values()].find((x) => x.object.def.id === 'vase');
      view.camera.updateMatrixWorld();
      view.camera.matrixWorldInverse.copy(view.camera.matrixWorld).invert();
      const v = view.camera.position.clone().set(b.pos[0], b.pos[1], b.pos[2]).project(view.camera);
      return { x: (v.x * 0.5 + 0.5) * innerWidth, y: (-v.y * 0.5 + 0.5) * innerHeight, units: sim.units.size, vaseY: b.pos[1] };
    }''')
    print('花瓶屏幕坐标', round(pos['x']), round(pos['y']), '单元数', pos['units'], flush=True)
    pg.mouse.move(pos['x'], pos['y'])
    pg.mouse.down()
    print('按下后光标:', repr(pg.evaluate('document.getElementById("view").style.cursor')), flush=True)
    lifted = False
    for i in range(1, 9):
        pg.mouse.move(pos['x'] + i * 30, pos['y'] - i * 24)
        pg.evaluate('window.__room.step(8)')
        y = pg.evaluate('''() => { const { sim } = window.__room; const b = [...sim.bodies.values()].find((x) => x.object.def.id === 'vase'); return b ? b.pos[1] : null; }''')
        if y is not None and y > pos['vaseY'] + 0.05:
            lifted = True
    print('拖动中花瓶被提起:', lifted, flush=True)
    pg.mouse.up()
    print('松手后光标:', repr(pg.evaluate('document.getElementById("view").style.cursor')), flush=True)
    pg.evaluate('window.__room.step(90)')
    after = pg.evaluate('''() => {
      const { sim } = window.__room;
      const vase = sim.objects.find((o) => o.def.id === 'vase');
      return { units: sim.units.size, vaseUnits: vase.units.size, vaseBodies: vase.bodies.size };
    }''')
    print('松手后:', after, flush=True)
    ok = lifted and (after['units'] > pos['units'] or after['vaseBodies'] > 1)
    print('抓取投掷', '生效' if ok else '未生效', flush=True)
    for l in logs[:20]:
        print(l)
    b.close()
    sys.exit(0 if ok else 2)
