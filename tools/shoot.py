"""无头浏览器里打开应用，按脚本推进模拟并截图。
用法：python3 tools/shoot.py <url> <输出前缀> [场景名]
截图走「渲染目标回读」，不读画布（无头软件渲染下画布是黑图）。"""
import base64
import json
import sys
import time

from playwright.sync_api import sync_playwright

url, out = sys.argv[1], sys.argv[2]
scene = sys.argv[3] if len(sys.argv) > 3 else 'basic'
flags = ['--ignore-gpu-blocklist', '--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader',
         '--use-webgpu-adapter=swiftshader', '--enable-unsafe-swiftshader', '--disable-gpu-watchdog']

SCENES = {
    'basic': [
        ('step', 60), ('capture', 'initial'),
        # 花瓶抛向地板上的光斑，镜头跟过去看碎片
        ('camera', [[1.9, 1.25, 1.5], [1.0, 0.15, -0.2]]),
        ('throw', ['vase', [2.4, 2.2, 0.4], [3, 1, 2]]), ('step', 28), ('capture', 'vase-flight'),
        ('step', 70), ('capture', 'vase-broken'),
        ('camera', [[1.75, 1.55, 2.2], [0, 0.85, -0.3]]),
        ('throw', ['glass', [-2.5, 3.0, 1.5], [0, 5, 2]]), ('throw', ['chair', [-3.0, 4.0, 1.5], [3, 1, 4]]),
        ('step', 70), ('capture', 'chaos'),
        ('throw', ['table', [4.0, 4.0, -1.0], [1, 2, 3]]), ('throw', ['lamp', [-3.5, 3.0, 3.5], [2, 3, 1]]),
        ('step', 150), ('capture', 'aftermath'),
        ('info', None),
    ],
    # 五类材质各砸一次，镜头拉近看碎片形态与断面
    'materials': [
        ('step', 30), ('capture', 'initial'),
        ('throw', ['vase', [2.4, 2.2, 0.4], [3, 1, 2]]), ('step', 90), ('frame', ['vase', [0.45, 0.45, 0.6]]), ('capture', 'mat-ceramic'),
        ('throw', ['glass', [-0.8, 1.0, 1.2], [0, 5, 2]]), ('step', 90), ('frame', ['glass', [0.35, 0.3, 0.45]]), ('capture', 'mat-glass'),
        ('throw', ['lamp', [-2.5, 2.0, 2.0], [2, 3, 1]]), ('step', 90), ('frame', ['lamp', [0.9, 0.7, 1.0]]), ('capture', 'mat-metal'),
        ('throw', ['chair', [-3.5, 3.0, -1.5], [5, 2, 6]]), ('step', 130), ('frame', ['chair', [0.9, 0.8, 1.0]]), ('capture', 'mat-fabric'),
        ('throw', ['table', [2.0, 3.5, 0.5], [1, 2, 3]]), ('step', 120), ('frame', ['table', [1.1, 1.0, 1.3]]), ('capture', 'mat-wood'),
        ('info', None),
    ],
    'views': [
        ('step', 30),
        ('camera', [[1.75, 1.55, 2.2], [0, 0.85, -0.3]]), ('capture', 'view-a'),
        ('camera', [[-1.6, 1.7, 1.9], [0.3, 0.7, -0.6]]), ('capture', 'view-b'),
        ('camera', [[0.2, 0.5, 1.9], [-0.2, 0.75, -0.4]]), ('capture', 'view-c'),
        ('camera', [[1.2, 1.3, -0.9], [1.9, 1.2, -2.5]]), ('capture', 'view-window'),
        ('info', None),
    ],
}

with sync_playwright() as p:
    b = p.chromium.launch(headless=True, args=flags)
    pg = b.new_page(viewport={'width': 1280, 'height': 720})
    logs = []
    pg.on('console', lambda m: logs.append(f'[{m.type}] {m.text[:300]}') if m.type in ('error', 'warning') else None)
    pg.on('pageerror', lambda e: logs.append(f'[pageerror] {str(e)[:300]}'))
    t0 = time.time()
    pg.goto(url)
    try:
        # 就绪，或页面自己报启动失败（立刻退出，不必等满超时）
        pg.wait_for_function(
            'window.__room && window.__room.ready || (document.getElementById("status") && document.getElementById("status").textContent.startsWith("启动失败"))',
            timeout=300000)
    except Exception as e:
        print('启动超时', str(e)[:200])
    status = pg.evaluate('document.getElementById("status") && document.getElementById("status").textContent')
    if not pg.evaluate('!!(window.__room && window.__room.ready)'):
        print('页面状态:', status)
        for l in logs[:30]:
            print(l)
        b.close()
        sys.exit(1)
    print(f'就绪，用时 {time.time() - t0:.1f}s，启动耗时 {pg.evaluate("window.__room.bootMs") / 1000:.1f}s')
    for action, arg in SCENES[scene]:
        t1 = time.time()
        if action == 'step':
            pg.evaluate(f'window.__room.step({arg})')
        elif action == 'throw':
            pg.evaluate(f'window.__room.throwObject({json.dumps(arg[0])}, {json.dumps(arg[1])}, {json.dumps(arg[2])})')
        elif action == 'frame':
            pg.evaluate(f'window.__room.frameObject({json.dumps(arg[0])}, {json.dumps(arg[1])})')
        elif action == 'camera':
            pg.evaluate(f'window.__room.setCamera({json.dumps(arg[0])}, {json.dumps(arg[1])})')
        elif action == 'capture':
            data = pg.evaluate('window.__room.capture()')
            path = f'{out}-{arg}.png'
            open(path, 'wb').write(base64.b64decode(data.split(',', 1)[1]))
            print(f'截图 {path} ({time.time() - t1:.1f}s)')
        elif action == 'info':
            print('状态:', json.dumps(pg.evaluate('window.__room.info()'), ensure_ascii=False))
    for l in logs[:25]:
        print(l)
    b.close()
