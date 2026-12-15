# 今日宜拆家 · 每日发泄屋

第一人称发泄游戏：每天一间主题屋（样板间 / 加班办公室 / 放学后的教室），五种道具、六类材质真实破碎，房间里的东西都能砸。
渲染、几何、材质、音效全部由代码生成——没有外部模型、贴图与音频文件。

## 在线演示

固定入口：https://xiuN1ng.github.io/destructible-room/ —— GitHub Pages 上只放一个几 KB 的跳转页（`docs/index.html`），自动跳到最新部署版。`website_deploy` 每次发新域名、不能更新旧域名；而 GitHub 连接器单次请求体上限约 1 MB（`connector_payload_too_large`），10 MB 的游戏本体推不上 GitHub，所以固定地址用跳转入口实现。开启一次：仓库 Settings → Pages → Source 选 **Deploy from a branch** → 分支 `main`、目录 `/docs` → 保存。之后发新版只更新 `docs/index.html`。

最新版直达：https://poxyq6x3i2ah3.space.mcode.cn

线上部署的是**单文件版**（`dist-single/index.html`，见下文「单文件部署版」）：CSS、JS、wasm、光照贴图、破碎 Worker 全部内联，不发任何外部资源请求。手机浏览器直接打开，或在 App 内预览（把 HTML 文本注入没有地址基准的文档）都能正常加载。旧链接 `8yor9reqnlike` / `xe0b60cezoyww` 是早先的多文件版，只适合浏览器直接打开。

发新版后更新固定入口：`node tools/build-pages.mjs https://<新域名>/` 重新生成 `docs/index.html`，再推 `main`。

## 怎么玩

- **今日主题屋**：按本地日历日 0 点轮换——样板间 → 加班办公室 → 放学后的教室，三天一轮。今天没拆完，明天就换屋。
- **今日清单**：每件物品砸碎即算完成（同类物品合并计数，如「椅子 0/2」），全部清空弹出结算页，可「再拆一遍」。砸碎 = 可碎零件全碎（体积误差 ≤ 0.5%）；或者家具**已经散架**（关节全断）且只剩最后一块完整零件——比如大锤的溅射把桌椅其余零件全打碎、只留桌面板 / 椅座面完整掉在地上，这时也算砸碎（以前要求把那一块板也砸碎，玩家得在几百片碎块里找它，清单会永远停 1/3）。杯子、花瓶这类单件物品没有关节，仍然必须真正打碎。
- **破坏值与连击**：每次碎裂 / 运行时切割 / 断关节都计分；2.6 秒内连续破坏叠连击倍率（每次 +0.04，最高 ×2.2）。累计破坏值存在 `localStorage`（key: `jinri-yi-chaijia/v1`），跨局保留，用来解锁道具。
- **五种道具**：拳头、铁锤（默认）——棒球棍（累计 400）、平底锅（900）、大锤（1800）。冲量、够得着的距离、挥击节奏、扇形范围（棒球棍 / 平底锅能一次扫到一片）与屏震各不相同。
- **十八种物品**：餐桌、椅子、陶瓷花瓶、玻璃杯、落地灯、陶瓷盘、陶瓷碗、马克杯、相框、盆栽、落地镜、办公椅、显示器、键盘、饮水机、文件柜、课桌、白板。材质六类：木、陶瓷、玻璃、金属、织物、塑料。
- **房间外壳不可破坏**：墙、地板、天花板、门窗都是静态刚体与烘焙壳体，物品全碎也不会动。

### 操作

| 场景 | 操作 |
|---|---|
| 桌面 | WASD / 方向键走动，鼠标看视角，左键或空格挥击，1–5 选道具，Q / E 切换，R 重开，M 静音；Esc 释放鼠标并暂停，点「点击继续」回到房间 |
| 指针锁定不可用时 | 自动降级：按住左键拖动看视角，轻点挥击 |
| 触屏 | 左下虚拟摇杆走动，右半屏拖动转视角，右下「砸」按钮挥击，「换」按钮切换道具（按钮上显示当前道具名） |

### 音效

全部是代码合成的 PCM（44.1 kHz 单声道），首次点击 / 触摸时才创建 AudioContext：

- 六类材质的碎裂声 `fracture.<材质>`、切割声 `slice.<材质>`、碰撞声 `thud.<材质>`（每类 3–4 个变体）
- 挥击风声 `whoosh.light|medium|heavy`、断关节声 `joint.<类>`
- 界面音 `ui.tick|pick|unlock|complete|deny`

音效按事件发生的世界坐标做左右声道与距离衰减；没有音频环境（无头浏览器、测试）时只记录日志不报错。

## 运行

```
npm install
npm run dev                          # 打开 http://127.0.0.1:5173
npm run build && npm run preview     # 生产构建，http://127.0.0.1:4173
```

需要支持 WebGPU 的浏览器（新版 Chrome / Edge / Safari）。没有 WebGPU 时 three.js 会自动回退到 WebGL2。

光照贴图在仓库里是 base64 文本分片（`bake/lightmap.bin.gz.b64.part00` 起），`npm run dev` 和 `npm run build` 会先把它们拼起来还原成 `public/lightmap.bin.gz`。

### 单文件部署版

```
npm run build:single                 # 先 build，再把 dist 打成一个自包含 HTML → dist-single/index.html
```

`dist-single/index.html`（约 10 MB）**不发任何资源请求**：CSS 与 JS 内联；manifold 的 wasm 与烘焙光照贴图转成 `data:` URL；破碎 Worker 的源码内联、用 Blob URL 启动（`src/core/assets.ts` 读构建脚本注入的 `globalThis.__ASSET_DATA__`，Worker 见 `src/sim/slicer.ts`）。

这么做是因为有些 App 内预览会把 HTML 文本直接塞进一个**没有地址基准**的文档（`srcdoc` / `loadHTMLString` / `setContent`），这时 `./assets/...` 这类相对路径全都解析不到，页面只剩没样式的原始 HTML（样式表、JS、wasm 全部 404）。单文件版在“直接 http 打开 / `file://` 打开 / HTML 文本注入”三种场景下都能正常启动；`file://` 下浏览器不允许从 `blob:` 起模块 Worker，会自动退化为同线程切割（功能正常，仅本地双击打开时如此）。

`python3 tools/single-file-check.py dist-single A,B,C` 就是这三种场景的回归检查（就绪、样式生效、零外部资源请求、Worker 未退化）。

### 调试参数

| 参数 | 作用 |
|---|---|
| `?theme=showroom|office|classroom|sample` | 强制某间主题屋（`sample` 是最初 5 件套，验收脚本用） |
| `?date=YYYY-MM-DD` | 伪造本地日期，看别的日子的每日主题 |
| `?headless=1&w=1280` | 无头模式：不跑 requestAnimationFrame，由脚本通过 `window.__room` 推进并截图 |

## 技术栈

| 层 | 选型 |
|---|---|
| 渲染 | three.js r187，WebGPURenderer + TSL；AgX 色调映射；GTAO + 降噪 + 泛光 |
| 光照 | Cycles 烘焙壳体光照贴图（天空直射 + 全部间接光）+ 实时太阳平行光与阴影 + 环境探针 |
| 物理 | Jolt（WASM），1/60 秒 × 2 子步，LinearCast |
| 破碎 | manifold-3d（水密布尔内核）：加载时在 Worker 里按材质预碎；撞击时在撞击点附近实时切割 |
| 第一人称 | 自写 `Player`（房间边界 + 家具占地盒碰撞、头部晃动、屏震）、程序化手持道具 `ToolViewModel`、`Weapons` 射线 + 扇形扫击 |
| 音效 | 自写合成器（噪声 / 模态共振 / 包络），无外部音频 |
| 资产 | 全部程序化：几何、材质、天空、音效都由代码生成，没有外部模型、贴图与音频 |

## 目录

```
src/geom         水密图元、网格提取（法线、材质空间坐标、断面标记）
src/fracture     Voronoi 预碎、平面切割、Worker
src/objects      物品的参数化定义（零件、关节、破碎配方）
src/sim          破坏模拟：刚体、关节图、撞击判定、预碎与运行时切割、挥击击打 strike()
src/physics      Jolt 封装
src/room         房间定义（渲染、物理、烘焙共用）
src/render       材质、房间网格、光照贴图加载、渲染管线、第一人称手持道具
src/audio        程序化音效合成与播放引擎
src/game         每日主题、道具、计分、存档、游戏状态机、家具占地
src/interaction  第一人称玩家、键鼠与触屏输入、挥击武器
src/ui           游戏界面（开始 / HUD / 清单 / 道具栏 / 完成 / 触屏摇杆）
src/debug        验收检查与压力场景
tools/           基准、截图、验收、冒烟、界面截图
tests/           单元测试
```

## 验收

```
npm test                 # 29 项：数学、几何内核、破碎、物理、破坏逻辑、音效合成、每日主题、游戏状态机
npm run build            # tsc --noEmit && vite build
node tools/bench-jolt.mjs 2000      # 2000 片碎片基准
npm run build && npx vite preview   # http://127.0.0.1:4173
python3 tools/acceptance.py "http://127.0.0.1:4173/?headless=1&w=1280" shots   # 原有 5 条物理验收（sample 主题）
python3 tools/shoot.py "http://127.0.0.1:4173/?headless=1&w=1280" shots/room materials
python3 tools/smoke.py "http://127.0.0.1:4173/"        # 第一人称 + 触屏冒烟（13 项）
python3 tools/clear-room.py "http://127.0.0.1:4173/"    # 用真实大锤挥击把 classroom / office / showroom 的今日清单清空
python3 tools/ui-shot.py "http://127.0.0.1:4173/" shots # 桌面 / 手机横竖屏界面截图

npm run build:single                                   # 单文件部署版 → dist-single/index.html
python3 tools/single-file-check.py dist-single A,B,C   # 单文件版：http / file:// / HTML 文本注入 三场景
```

`acceptance.py` 检查的 5 条原有标准不变：房间不可破坏（网格指纹与刚体变换）、每件物品可破坏且体积守恒（误差 < 2%、非灯物品无完整零件残留）、运行时切割断面离撞击点 < 15 cm、五类材质都有破坏、物理稳定（无碎片穿透地面、静止后 ≤ 2 s 全部休眠）。

`smoke.py` 检查：开始页 → 进入房间 → WASD 走动 → 道具切换 → 鼠标挥击砸碎物品 → 音效播放与静音 → R 重开；以及手机视口下触屏识别 → 左半屏摇杆 → 右半屏拖视角 → 「砸」按钮 → 「换」按钮。

`clear-room.py` 检查「今日清单能不能打完」：每轮挑一件还没算砸碎的物品、瞄准它最大的一块完整可碎件，走到合法站位（房间内 + 不卡进家具占地盒）用大锤真挥击（射线 + 扇形溅射都走游戏里的 `Weapons`），直到结算页弹出；三个每日主题屋都必须清空。

无头模式下的 `window.__room` API：

```
ready, bootMs, sim, view, audio, game, player, weapons, vm, input, ui
step(n), render(), capture(), throwObject(id, v, w), setCamera(pos, target), frameObject(id, offset)
report(), runAbuse(rounds), info()
start(), reset(), advance(seconds), setPose(x, z, yaw, pitch), lookAtPoint(x, y, z)
selectTool(id), attack(), state(), setDate(str)
```
