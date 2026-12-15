"""单文件部署版（dist-single/index.html）的三种加载方式实测，确保 App 内预览也能跑起来：
  A 直接 http 打开            —— 手机 / 桌面浏览器访问部署地址
  B file:// 直接打开          —— 本地文件，同样没有 http 地址
  C 把 HTML 文本注入文档      —— 重放 App 内预览（srcdoc / loadHTMLString / setContent）：文档有自己的来源
                                但没有指向部署站的地址基准，相对路径 ./assets/... 会失效
每种场景都要求：__room.ready 就绪、样式生效（有样式表 + body 有背景色）、不发任何 assets/lightmap 请求、
破碎 Worker 没有退化成主线程切割。
用法：python3 tools/single-file-check.py [dist-single 目录] [A,B,C]"""
import functools
import http.server
import socketserver
import sys
import threading
import time
import urllib.request
from pathlib import Path

from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parent.parent
site = (root / sys.argv[1]).resolve() if len(sys.argv) > 1 else root / 'dist-single'
modes = (sys.argv[2] if len(sys.argv) > 2 else 'A,B,C').split(',')
page_file = site / 'index.html'
html_text = page_file.read_text('utf-8')
sep = '&'
QUERY = 'headless=1&w=480&theme=sample'

flags = ['--ignore-gpu-blocklist', '--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader',
         '--use-webgpu-adapter=swiftshader', '--enable-unsafe-swiftshader', '--disable-gpu-watchdog']
UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'


class Handler(http.server.SimpleHTTPRequestHandler):
    def do_GET(self):
        if self.path.startswith('/__blank.html'):
            body = b'<!doctype html><meta charset="utf-8"><title>blank</title><body>blank</body>'
            self.send_response(200)
            self.send_header('Content-Type', 'text/html; charset=utf-8')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        super().do_GET()

    def log_message(self, *args):
        pass


class Server(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


srv = Server(('127.0.0.1', 0), functools.partial(Handler, directory=str(site)))
port = srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()

results = []


def check(mode, name, ok, detail):
    results.append((mode, name, bool(ok), detail))
    print(('  ' + mode + ' 通过  ' if ok else '  ' + mode + ' 未通过 ') + name + ' — ' + detail, flush=True)


def run(b, mode):
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, has_touch=True, is_mobile=True,
                        device_scale_factor=2, user_agent=UA)
    pg = ctx.new_page()
    logs, reqs, failed = [], [], []
    pg.on('console', lambda m: logs.append('[' + m.type + '] ' + m.text[:200]) if m.type in ('error', 'warning') else None)
    pg.on('pageerror', lambda e: logs.append('[pageerror] ' + str(e)[:200]))
    pg.on('requestfailed', lambda r: failed.append(r.url[:120] + ' ' + str(r.failure)[:60]))
    pg.on('request', lambda r: reqs.append(r.url))
    t0 = time.time()
    if mode == 'A':
        pg.goto(f'http://127.0.0.1:{port}/index.html?{QUERY}', wait_until='domcontentloaded', timeout=120000)
    elif mode == 'B':
        pg.goto(f'file://{page_file}?{QUERY}', wait_until='domcontentloaded', timeout=120000)
    else:
        # 先到一个别的来源（本地 http 服务上的空页面，带同样的查询串），再把 HTML 文本整篇写进去
        pg.goto(f'http://127.0.0.1:{port}/__blank.html?{QUERY}', wait_until='domcontentloaded')
        pg.set_content(html_text, wait_until='domcontentloaded')
    ok = True
    try:
        pg.wait_for_function(
            '!!(window.__room && window.__room.ready) || '
            '(document.getElementById("status") && document.getElementById("status").textContent.indexOf("启动失败") === 0)',
            timeout=300000)
    except Exception:
        ok = False
    elapsed = round(time.time() - t0, 1)
    ready = pg.evaluate('!!(window.__room && window.__room.ready)')
    status = pg.evaluate('document.getElementById("status") ? document.getElementById("status").textContent : ""')
    sheets = pg.evaluate('document.styleSheets.length')
    bg = pg.evaluate('getComputedStyle(document.body).backgroundColor')
    theme = pg.evaluate('document.getElementById("start-theme").textContent')
    has_data = pg.evaluate('!!globalThis.__ASSET_DATA__')
    info = pg.evaluate('window.__room && window.__room.ready ? window.__room.info() : null')
    asset_reqs = [u for u in reqs if not u.startswith(('blob:', 'data:')) and not u.split('?')[0].endswith(('/index.html', '/__blank.html'))]
    asset_reqs += [u for u in failed if '/assets/' in u or 'lightmap' in u or 'worker-']
    degraded = any('Worker 不可用' in l for l in logs)
    check(mode, '就绪', ready, f'{elapsed}s，status={status!r}，内嵌数据={has_data}，渲染后端={(info or {}).get("backend")}，物品单元={(info or {}).get("units")}')
    check(mode, '样式生效', sheets >= 1 and bg not in ('rgba(0, 0, 0, 0)', 'transparent') and theme.strip() != '',
          f'styleSheets={sheets}，body 背景={bg}，今日主题={theme!r}')
    check(mode, '零外部资源请求', len(asset_reqs) == 0, f'总请求 {len(reqs)} 个（仅文档本身），assets/lightmap/worker 请求 {len(asset_reqs)} 个 {asset_reqs[:3]}')
    # file:// 下浏览器不允许从 blob: 起模块 Worker（opaque origin），会自动退化为同线程切割：
    # 功能不受影响，只是预碎和切割会卡一下主线程。部署路径（http/https、HTML 文本注入）都要求 Worker 正常。
    if mode == 'B':
        print('  B 说明  破碎 Worker — ' + ('Worker 正常（Blob 启动）' if not degraded else 'file:// 不允许 blob 模块 Worker，自动退化为同线程切割（可接受，仅本地打开时）'), flush=True)
    else:
        check(mode, '破碎 Worker 内联可用', not degraded, ('Worker 正常（Blob 启动）' if not degraded else '已退化为主线程切割'))
    if logs:
        print('    ' + mode + ' 控制台：', flush=True)
        for l in logs[:6]:
            print('      ' + l, flush=True)
    pg.screenshot(path=str(root / 'shots' / ('single-' + mode + '-injected.png' if mode == 'C' else 'single-' + mode + '.png')))
    ctx.close()


with sync_playwright() as p:
    b = p.chromium.launch(headless=True, args=flags)
    for m in modes:
        run(b, m)
    b.close()
srv.shutdown()

bad = [r for r in results if not r[2]]
print('—— 单文件检查：%d 项，%d 项未通过' % (len(results), len(bad)), flush=True)
sys.exit(1 if bad else 0)
