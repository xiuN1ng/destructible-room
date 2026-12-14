"""界面截图：用 Playwright 截 DOM（开始页 / HUD / 完成页），检查桌面与手机横竖屏布局。
用法：python3 tools/ui-shot.py <url> <输出目录>"""
import sys
import time

from playwright.sync_api import sync_playwright

base = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:4173/'
out = sys.argv[2] if len(sys.argv) > 2 else 'shots'
sep = '&' if '?' in base else '?'
flags = ['--ignore-gpu-blocklist', '--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader',
         '--use-webgpu-adapter=swiftshader', '--enable-unsafe-swiftshader', '--disable-gpu-watchdog']
MOBILE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'


def shot(pg, name):
    pg.screenshot(path=f'{out}/{name}.png')
    print('截图', f'{out}/{name}.png', flush=True)


def try_render(pg):
    try:
        pg.evaluate('window.__room.render()')
    except Exception as e:
        print('渲染一帧失败（不影响 DOM 截图）:', str(e)[:120])


with sync_playwright() as p:
    b = p.chromium.launch(headless=True, args=flags)

    # 桌面 1440×900 · 样板间
    pg = b.new_page(viewport={'width': 1440, 'height': 900})
    pg.goto(base + sep + 'headless=1&w=1280&theme=showroom')
    pg.wait_for_function('window.__room && window.__room.ready', timeout=300000)
    time.sleep(0.8)  # 等加载页淡出
    shot(pg, 'ui-desktop-start')
    pg.click('#btn-start')
    pg.evaluate('window.__room.advance(0.3)')
    try_render(pg)
    shot(pg, 'ui-desktop-hud')
    # 砸一个花瓶，看连击 / 飘字 / 清单打勾
    pg.evaluate('window.__room.setPose(-0.45, 1.0, 0, 0)')
    pos = pg.evaluate('''() => { for (const b of window.__room.sim.bodies.values()) if (b.object.def.id === 'vase') return [b.pos[0], b.pos[1], b.pos[2]]; }''')
    pg.evaluate(f'window.__room.lookAtPoint({pos[0]}, {pos[1]}, {pos[2]})')
    for i in range(2):
        pg.evaluate('window.__room.attack()')
        pg.evaluate('window.__room.advance(0.7)')
    try_render(pg)
    shot(pg, 'ui-desktop-play')
    # 暂停页（指针锁定丢失时的卡片）与完成结算页
    pg.evaluate('window.__room.ui.showPause(true)')
    shot(pg, 'ui-desktop-pause')
    pg.evaluate('window.__room.ui.showPause(false)')
    pg.evaluate('window.__room.game.hooks.onComplete()')
    shot(pg, 'ui-desktop-complete')
    pg.close()

    # 手机竖屏 390×844 · 办公室
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, has_touch=True, is_mobile=True, device_scale_factor=2, user_agent=MOBILE_UA)
    pg = ctx.new_page()
    pg.goto(base + sep + 'headless=1&w=640&theme=office')
    pg.wait_for_function('window.__room && window.__room.ready', timeout=300000)
    time.sleep(0.8)
    shot(pg, 'ui-mobile-start')
    pg.tap('#btn-start')
    pg.evaluate('window.__room.advance(0.3)')
    try_render(pg)
    shot(pg, 'ui-mobile-hud')
    pg.evaluate('window.__room.game.hooks.onComplete()')
    shot(pg, 'ui-mobile-complete')
    ctx.close()

    # 手机横屏 844×390 · 教室
    ctx = b.new_context(viewport={'width': 844, 'height': 390}, has_touch=True, is_mobile=True, device_scale_factor=2, user_agent=MOBILE_UA)
    pg = ctx.new_page()
    pg.goto(base + sep + 'headless=1&w=960&theme=classroom')
    pg.wait_for_function('window.__room && window.__room.ready', timeout=300000)
    time.sleep(0.8)
    pg.tap('#btn-start')
    pg.evaluate('window.__room.advance(0.3)')
    try_render(pg)
    shot(pg, 'ui-mobile-landscape')
    ctx.close()

    b.close()
