// 把 dist/ 里的多文件站点打成一个完全自包含的单文件 HTML（dist-single/index.html）。
//
// 为什么需要：有些 App 内预览会把 HTML 文本直接塞进一个没有地址基准的文档（srcdoc / loadHTMLString /
// setContent），这时 ./assets/... 这类相对路径全都解析不到，页面只剩没样式的原始 HTML。
// 单文件版不发任何资源请求：CSS、JS 内联；wasm 与光照贴图转成 data: URL；破碎 Worker 的源码内联、
// 用 Blob URL 启动（见 src/sim/slicer.ts、src/core/assets.ts）。
//
// 用法：npm run build && node tools/build-single.mjs（或 npm run build:single）
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const outDir = join(root, 'dist-single');

function fail(msg) {
  console.error('单文件构建失败：' + msg);
  process.exit(1);
}
function kb(n) {
  return (n / 1024).toFixed(0) + ' KB';
}
/** dist/assets 下唯一匹配某个前缀的文件 */
function asset(prefix, ext) {
  const dir = join(dist, 'assets');
  const hits = readdirSync(dir).filter((n) => n.startsWith(prefix) && n.endsWith(ext));
  if (hits.length !== 1) fail('dist/assets 里 ' + prefix + '*' + ext + ' 匹配到 ' + hits.length + ' 个文件');
  return join(dir, hits[0]);
}

if (!existsSync(join(dist, 'index.html'))) fail('没有 dist/index.html，先跑 npm run build');

// ---------- 1. 读多文件产物 ----------
let html = readFileSync(join(dist, 'index.html'), 'utf8');

const scriptTag = (html.match(/<script type="module"[^>]*\ssrc="[^"]+"[^>]*><\/script>/) ?? [])[0];
const linkTag = (html.match(/<link rel="stylesheet"[^>]*\shref="[^"]+"[^>]*>/) ?? [])[0];
if (!scriptTag || !linkTag) fail('dist/index.html 里没找到 Vite 注入的 script / stylesheet 标签');

const rel = (tag) => join(dist, tag.match(/(?:src|href)="([^"]+)"/)[1].replace(/^\.\//, ''));
const jsPath = rel(scriptTag);
const cssPath = rel(linkTag);
const js = readFileSync(jsPath, 'utf8');
const css = readFileSync(cssPath, 'utf8');
const workerPath = asset('worker-', '.js');
const worker = readFileSync(workerPath, 'utf8');
const wasmPath = asset('manifold-', '.wasm');
const wasm = readFileSync(wasmPath);
const lightmapPath = join(dist, 'lightmap.bin.gz');
if (!existsSync(lightmapPath)) fail('dist/lightmap.bin.gz 不存在（prebuild 没跑？）');
const lightmap = readFileSync(lightmapPath);

// ---------- 2. 改写 JS 里的资源地址 ----------
// 打包产物里资源是 "new URL(`manifold-xxx.wasm`, import.meta.url)"（以及 worker-xxx.js 的同款），
// 在 data: / about:blank 文档里 import.meta.url 无法解析相对路径，会直接抛错，所以这些回退地址
// 改成空串——运行时一律从 globalThis.__ASSET_DATA__ 取内嵌数据（src/core/assets.ts）。
let jsOut = js;
let replaced = 0;
jsOut = jsOut.replace(
  /new URL\(\s*(`|"|')(?:\.\/)?(?:manifold-|worker-)[\w-]+\.(?:wasm|js)\1\s*,\s*(?:``\s*\+\s*)?import\.meta\.url\s*\)/g,
  () => {
    replaced++;
    return '""';
  },
);
if (replaced !== 3) fail('期望替换 3 处资源地址（wasm×2 + worker×1），实际 ' + replaced + ' 处 —— 打包产物变了，请检查正则');
if (/["'`]\.?\/?assets\//.test(jsOut)) fail('产物里还有指向 assets/ 的引用');
if (jsOut.includes('import.meta.env')) fail('产物里还残留 import.meta.env');
// 内联进 <script> 时，源码里出现 </script 会提前结束脚本；<!-- 会让解析器进入转义状态
const escapeForScript = (s) => s.replace(/<\/script/gi, '<\\/script');
if (jsOut.includes('<!--')) fail('JS 里有 <!--，内联不安全');
if (css.includes('</style')) fail('CSS 里有 </style');
jsOut = escapeForScript(jsOut);
if (worker.includes('<!--')) fail('Worker 源码里有 <!--');
const workerSafe = escapeForScript(worker);

// ---------- 3. 组装内嵌数据 ----------
const b64 = (buf) => buf.toString('base64');
const dataScript =
  'globalThis.__ASSET_DATA__=' +
  escapeForScript(
    JSON.stringify({
      wasm: 'data:application/wasm;base64,' + b64(wasm),
      lightmap: 'data:application/gzip;base64,' + b64(lightmap),
      worker: workerSafe,
    }),
  ) +
  ';';

// ---------- 4. 写单文件 ----------
let out = html.replace(scriptTag, '').replace(linkTag, '');
if (!out.includes('</head>') || !out.includes('</body>')) fail('index.html 结构异常');
// 必须用函数替换：被插入的 CSS/JS 里含有 $& $' 之类的序列，字符串替换会把它们当模式展开
out = out.replace('</head>', () =>
  ['  <style>', css, '  </style>', '  <script>' + dataScript + '</script>', '</head>'].join('\n'),
);
out = out.replace('</body>', () => '  <script type="module">\n' + jsOut + '\n  </script>\n</body>');
if (/<script[^>]*\ssrc=/.test(out) || /<link[^>]*stylesheet/.test(out)) fail('单文件里还残留外链 script / stylesheet');
if (!out.includes('<canvas id="view">')) fail('单文件里没有 canvas#view');

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });
const dst = join(outDir, 'index.html');
writeFileSync(dst, out);
const bytes = statSync(dst).size;
console.log('单文件已生成 ' + dst.replace(root + '/', ''));
console.log(
  '  总大小 ' + kb(bytes) +
    ' ＝ HTML ' + kb(html.length) +
    ' + CSS ' + kb(css.length) +
    ' + JS ' + kb(jsOut.length) +
    ' + wasm(base64) ' + kb(b64(wasm).length) +
    ' + 光照图(base64) ' + kb(b64(lightmap).length) +
    ' + Worker ' + kb(worker.length),
);
console.log('  改写资源地址 ' + replaced + ' 处；无任何外部请求依赖');
