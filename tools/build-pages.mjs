// 生成 GitHub Pages 固定入口页（docs/index.html + docs/.nojekyll）。
//
// 背景：website_deploy 每次都生成新域名、不能更新旧域名；想给一个永远指向最新版的固定链接，
// 就把固定地址放在 GitHub Pages 上，入口页自动跳转到当前最新部署。
// 为什么页面这么小：GitHub 连接器单次请求体上限约 1 MB（connector_payload_too_large），
// 9.8 MB 的单文件游戏本体推不上去；入口页只有几 KB，每次发新版只要改里面的跳转地址再推一次。
//
// 用法：node tools/build-pages.mjs https://<最新部署域名>/
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'docs');

let target = process.argv[2];
if (!target) {
  console.error('用法：node tools/build-pages.mjs https://<最新部署域名>/');
  process.exit(1);
}
if (!/^https:\/\/[\w.-]+\/?(?:[\w./-]*)$/.test(target)) {
  console.error('跳转地址格式不对：' + target);
  process.exit(1);
}
if (!target.endsWith('/')) target += '/';
if (!target.endsWith('/index.html')) target += 'index.html';
const attr = target.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
const jsStr = JSON.stringify(target);

const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>今日宜拆家 · 每日发泄屋</title>
<meta http-equiv="refresh" content="0; url=${attr}">
<style>
  :root { color-scheme: dark; }
  html, body { height: 100%; margin: 0; }
  body {
    display: grid; place-items: center; padding: 24px; box-sizing: border-box;
    background: radial-gradient(circle at 50% 35%, #1e1610 0%, #100c09 70%);
    color: #f2e9d8; font-family: "PingFang SC", "Noto Sans SC", "Microsoft YaHei", system-ui, sans-serif;
    text-align: center;
  }
  main { max-width: 26rem; }
  h1 { margin: 0 0 10px; font-size: 1.6rem; letter-spacing: 0.12em; font-weight: 600; }
  p { margin: 8px 0; color: #bfae92; font-size: 0.95rem; line-height: 1.7; }
  .alt { margin-top: 26px; font-size: 0.85rem; }
  a {
    display: inline-block; padding: 10px 22px; border-radius: 999px;
    color: #1a120b; background: #e3b25b; text-decoration: none; font-weight: 600;
  }
  a:active { background: #c9963f; }
</style>
</head>
<body>
<main>
  <h1>今日宜拆家</h1>
  <p>每日发泄屋 · 正在前往最新版…</p>
  <p class="alt"><a href="${attr}">没有自动跳转？点这里进入</a></p>
</main>
<script>location.replace(${jsStr});</script>
</body>
</html>
`;

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'index.html'), html);
writeFileSync(join(outDir, '.nojekyll'), '');
console.log('GitHub Pages 入口页已生成 docs/index.html →', target);
