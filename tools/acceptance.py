"""在无头浏览器里跑验收：先记录房间状态，再施加 100 次随机高速撞击并逐件砸碎，
最后逐条核对 5 条验收标准，输出报告与截图。
用法：python3 tools/acceptance.py <url> <输出目录>"""
import base64
import json
import sys
import time

from playwright.sync_api import sync_playwright

url, out = sys.argv[1], sys.argv[2]
flags = ['--ignore-gpu-blocklist', '--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader',
         '--use-webgpu-adapter=swiftshader', '--enable-unsafe-swiftshader',
         # 软件渲染一帧要几十秒，别让看门狗把 GPU 进程杀掉
         '--disable-gpu-watchdog']


def shot(pg, name):
    try:
        data = pg.evaluate('window.__room.capture()')
    except Exception as e:
        print(f'截图 {name} 失败: {str(e)[:200]}')
        return False
    open(f'{out}/{name}.png', 'wb').write(base64.b64decode(data.split(',', 1)[1]))
    return True


with sync_playwright() as p:
    b = p.chromium.launch(headless=True, args=flags)
    pg = b.new_page(viewport={'width': 1280, 'height': 720})
    logs = []
    pg.on('console', lambda m: logs.append(f'[{m.type}] {m.text[:300]}') if m.type in ('error', 'warning') else None)
    pg.on('pageerror', lambda e: logs.append(f'[pageerror] {str(e)[:300]}'))
    t0 = time.time()
    pg.goto(url)
    pg.wait_for_function(
        'window.__room && window.__room.ready || (document.getElementById("status") && document.getElementById("status").textContent.startsWith("启动失败"))',
        timeout=300000)
    if not pg.evaluate('!!(window.__room && window.__room.ready)'):
        print('启动失败:', pg.evaluate('document.getElementById("status").textContent'))
        for l in logs[:30]:
            print(l)
        sys.exit(1)
    print(f'就绪，用时 {time.time() - t0:.1f}s')

    pg.evaluate('window.__room.step(60)')
    before = pg.evaluate('window.__room.report()')
    shot(pg, 'acceptance-0-initial')

    t1 = time.time()
    abuse = pg.evaluate('window.__room.runAbuse(100)')
    print(f'压力场景完成，用时 {time.time() - t1:.1f}s')
    after = pg.evaluate('window.__room.report()')
    shot(pg, 'acceptance-1-after')
    info = pg.evaluate('window.__room.info()')

    checks = []

    def check(name, ok, detail):
        checks.append({'name': name, 'ok': bool(ok), 'detail': detail})
        print(('  通过  ' if ok else '  未通过 ') + name + ' — ' + detail)

    # 1 房间不可破坏
    check('1 房间不可破坏', after['room'] == before['room'] and after['roomBodies'] == before['roomBodies'],
          f"房间网格指纹 {before['room']} → {after['room']}；{len(after['roomBodies'])} 个静态刚体变换逐项一致")

    # 2 全部可破坏且体积守恒
    for o in after['objects']:
        err = abs(o['volume'] / o['initialVolume'] - 1)
        ok = err < 0.02 and o['bodies'] > 1 and o['jointsBroken'] == o['joints']
        if o['id'] != 'lamp':
            ok = ok and o['intact'] == 0
        check(f"2 {o['id']} 可破坏且体积守恒", ok,
              f"{o['units']} 个单元（完整零件 {o['intact']}，运行时切割 {o['runtime']}），{o['bodies']} 个刚体，"
              f"关节断 {o['jointsBroken']}/{o['joints']}，体积误差 {err * 100:.4f}%")

    # 3 撞击点吻合
    best = min((o['innerNear'] for o in after['objects'] if o['runtime'] > 0), default=float('inf'))
    total_runtime = sum(o['runtime'] for o in after['objects'])
    check('3 撞击点吻合', total_runtime > 0 and best < 0.15,
          f'运行时切割 {after["stats"]["slices"]} 次，产生 {total_runtime} 块；新断面离撞击点最近 {best * 100:.1f} cm')

    # 4 材质差异（由截图人工判定；这里只核对五类材质都出现过运行时碎片或关节断裂）
    mats = {o['id'] for o in after['objects'] if o['runtime'] > 0 or o['jointsBroken'] > 0}
    check('4 材质差异（截图判定）', len(mats) == 5, f"产生破坏的物品：{sorted(mats)}；见 acceptance-1-after.png 与材质特写截图")

    # 5 物理稳定
    low = after['lowest']
    dt = abuse['sleepAt'] - abuse['restAt']
    # 穿透 = 碎片最低点低于地板 10 mm。静止接触的残余嵌入（毫米级）单独报，不算穿透。
    check('5 物理稳定', abuse['settled'] and low > -0.010 and dt <= 2.0,
          f"{after['bodies']} 个刚体 / {after['units']} 个单元；没有碎片穿透地面（最低顶点 y={low * 1000:.2f} mm，穿透线 -10 mm）；"
          f"静止后 {dt:.2f}s 全部休眠；繁忙阶段物理+同步平均 {abuse['busyStepMs']:.2f} ms/步")
    print('  最差的一片:', json.dumps(after.get('worstUnit'), ensure_ascii=False))

    report = {'url': url, 'checks': checks, 'before': before, 'after': after, 'abuse': abuse, 'render': info,
              'allPassed': all(c['ok'] for c in checks)}
    json.dump(report, open(f'{out}/acceptance.json', 'w'), ensure_ascii=False, indent=1)
    print(f"渲染：{info['backend']}，绘制调用 {info['calls']}，三角形 {info['triangles']}")
    print('全部通过' if report['allPassed'] else '有未通过项')
    for l in logs[:15]:
        print(l)
    b.close()
    sys.exit(0 if report['allPassed'] else 2)
