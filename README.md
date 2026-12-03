# 可破坏的房间 · 样板间

three.js 渲染的房间：墙、地板、天花板、门窗不可破坏，房间里的物体都能砸碎。

这是第一版样板间：一个房间 + 5 件物品（餐桌、椅子、陶瓷花瓶、玻璃杯、落地灯），覆盖木、陶瓷、玻璃、金属、织物五类材质。

## 在线演示

https://xiuN1ng.github.io/destructible-room/

由 GitHub Actions 构建并部署到 GitHub Pages（`.github/workflows/deploy-pages.yml`）：每次推送 `main` 分支都会重新构建 `dist` 并发布。

## 运行

```
npm install
npm run dev                          # 打开 http://127.0.0.1:5173
npm run build && npm run preview     # 生产构建，http://127.0.0.1:4173
```

需要支持 WebGPU 的浏览器（新版 Chrome / Edge / Safari）。没有 WebGPU 时 three.js 会自动回退到 WebGL2。

光照贴图在仓库里是 base64 文本分片（`bake/lightmap.bin.gz.b64.part00` 起），`npm run dev` 和 `npm run build` 会先把它们拼起来还原成 `public/lightmap.bin.gz`。

操作：按住物体拖动，松手甩出去；拖空白处旋转视角；滚轮缩放。

## 技术栈

| 层 | 选型 |
|---|---|
| 渲染 | three.js r187，WebGPURenderer + TSL；AgX 色调映射；GTAO + 降噪 + 泛光 |
| 光照 | Cycles 烘焙壳体光照贴图（天空直射 + 全部间接光）+ 实时太阳平行光与阴影 + 环境探针 |
| 物理 | Jolt（WASM），1/120 秒 × 2 步/帧，LinearCast |
| 破碎 | manifold-3d（水密布尔内核）：加载时在 Worker 里按材质预碎；撞击时在撞击点附近实时切割 |
| 资产 | 全部程序化：几何、材质、天空都由代码生成，没有外部模型与贴图 |

## 目录

```
src/geom         水密图元、网格提取（法线、材质空间坐标、断面标记）
src/fracture     Voronoi 预碎、平面切割、Worker
src/objects      5 件物品的参数化定义（零件、关节、破碎配方）
src/sim          破坏模拟：刚体、关节图、撞击判定、预碎与运行时切割
src/physics      Jolt 封装
src/room         房间定义（渲染、物理、烘焙共用）
src/render       材质、房间网格、光照贴图加载、渲染管线
src/interaction  抓取投掷
src/debug        验收检查与压力场景
tools/           烘焙、基准、截图、验收
tests/           单元测试
```

## 验收

```
npm test                 # 14 项：数学、几何内核、破碎、物理、破坏逻辑
npm run bench            # 2000 片碎片基准
npm run build && npm run preview
python3 tools/acceptance.py "http://127.0.0.1:4173/?headless=1&w=1280" shots   # 需要 playwright
python3 tools/shoot.py "http://127.0.0.1:4173/?headless=1&w=1280" shots/room basic      # 截图
python3 tools/shoot.py "http://127.0.0.1:4173/?headless=1&w=1280" shots/room materials  # 五类材质特写
python3 tools/smoke.py "http://127.0.0.1:4173/"                                         # 鼠标抓取冒烟
```

最近一次结果（生产构建，无头 Chromium，WebGPU 软件渲染）：

| # | 标准 | 结果 |
|---|---|---|
| 1 | 房间不可破坏 | 通过。100 次随机高速撞击并逐件砸碎后，房间网格指纹不变，7 个静态刚体变换逐项一致 |
| 2 | 全部可破坏且体积守恒 | 通过。5 件物品全部散架（46 / 33 / 38 / 27 / 53 个单元），体积误差 0.0000% |
| 3 | 撞击点吻合 | 通过。运行时切割 38 次、产生 91 块，新断面离撞击点最近 0.2 cm |
| 4 | 材质差异 | 截图判定。截图在本地 `shots/room-mat-*.png`，没有随仓库上传 |
| 5 | 物理稳定 | 通过。188 个刚体，没有碎片穿透地面（最低顶点 −1.8 mm），静止后 0.57 s 全部休眠，繁忙阶段 6.9 ms/步 |

每次运行的碎片数、最差嵌入会有波动。最近 7 次（5 次开发服务器、2 次解压后的生产构建）全部通过：最差嵌入在 −1.2 到 −7.3 mm 之间，静止到休眠 0.5 到 0.9 s。

### 一个已修的缺陷

第一次对解压包做验收时，有一次运行出现了一片嵌进地板 13.2 mm 的碎片，验收未通过。原因是重物压着薄碎片时，求解器的位置修正几乎只移动轻的那片，而位置修正不改速度，碎片可能在被顶出来之前就睡着。

现在的做法：刚体睡着时检查它有没有陷在地板、墙或天花板里超过 2 mm，有就把它和压在它上面的刚体一起挪回室内。修完后 7 次运行没有再出现超过 10 mm 的嵌入。试过每一步都挪，结果有一片碎片和求解器来回打架、永远不休眠，所以只在睡着时挪。

2000 片基准（`npm run bench`，当前配置）：没有碎片低于 −10 mm，最低顶点 −4.5 mm，39 片在 −2 mm 以下；静止于 5.20 s，全部休眠于 5.25 s；繁忙段 28.6 ms/帧，沉降后 0 ms。跑基准的机器是 2 核沙箱，数字偏慢。

## 已知限制

- **预碎在加载阶段完成**，由 Worker 执行，不是构建期生成的离线文件。你选的是"离线预碎"；我按"在撞击之前完成、撞击时不卡顿"来理解。如果你要的是构建期产物，这是个改动点。
- **金属不碎，只断关节**。落地灯的底座和灯杆会散成几截，不会碎裂或弯折。
- **织物是降级版**。坐垫按刚体碎成块、露出海绵，没有布料模拟。
- **没有做**：软体、布料、液体、声音、粉尘、裂纹贴花。
- **残余嵌入**。重物压在薄碎片上时，最差的一片会陷进地板 1 到 7 mm（修正前出现过 13 mm）。睡着时会把陷进内壁超过 2 mm 的刚体连同压在它上面的刚体一起挪回室内；被重物压住推不干净的，最多推 3 次。验收把"穿透"定在低于地板 10 mm。
- **帧率没有在真实显卡上测过**。每帧绘制调用估算约 600 到 700。物理每步 6 ms 是 2 核沙箱的数字。
- **交互主循环没有在沙箱里验证**。这里的无头浏览器一呈现 WebGPU 画布就销毁设备，最小 three.js 页面也复现。抓取逻辑本身用真实鼠标事件验证过（`tools/smoke.py`）。
- **画面**。没有屏幕空间反射和动态全局光照；环境光遮蔽是后处理相乘，会让已有烘焙遮蔽的墙角再暗一点；光照贴图 1024 px。观感够不够"真实"要在本机判断。

## 重新烘焙光照

```
python3 -m venv .venv-bpy
.venv-bpy/bin/pip install --index-url https://pypi.tuna.tsinghua.edu.cn/simple bpy==4.5.17   # 需要 Python 3.11
npx tsx tools/export-room.ts 1024 bake
.venv-bpy/bin/python tools/bake/bake.py -- bake/room.json bake/sky.hdr public/lightmap.bin.gz 128 bake/preview.png
node tools/encode-assets.mjs   # 把新贴图重新编码成入库用的文本分片
```

烘焙在 2 核沙箱上约 25 分钟。改房间尺寸、窗洞或太阳方向后需要重新烘焙。

## 仓库里的二进制文件

上传工具只接受文本，所以二进制文件没有直接入库：

- **光照贴图**：仓库里是 base64 文本分片 `bake/lightmap.bin.gz.b64.part00` 起（每片约 350 KB，因为上传工具只接受文本、单次请求还有大小上限），构建前由 `tools/decode-assets.mjs` 拼起来还原成 `public/lightmap.bin.gz`（`.gitignore` 忽略了还原出来的文件）。重新烘焙后原文件比文本分片新，脚本不会用旧文本覆盖它；要把新贴图入库，运行 `node tools/encode-assets.mjs` 重新分片。
- **`bake/sky.hdr`**：由 `npx tsx tools/export-room.ts 1024 bake` 生成。
- **`bake/preview.png`**：烘焙脚本的预览输出。
- **`shots/*.png`**：验收与材质截图。

## 下一阶段（完整房间）

15 到 18 件物品、软体与布料的降级版、粉尘与声音、碎片合批与碎屑预算、屏幕空间反射。
