// 把二进制资产编码成 base64 文本分片。
// 上传工具只接受文本，单次请求还有大小上限，所以切成约 350 KB 的分片。
// 重新烘焙光照贴图后运行：node tools/encode-assets.mjs
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const assets = [{ src: 'public/lightmap.bin.gz', pattern: 'bake/lightmap.bin.gz.b64.part' }];
const linesPerPart = Number(process.env.LINES_PER_PART || 4600); // 每行 76 字符

for (const { src: relSrc, pattern } of assets) {
  const dir = join(root, dirname(pattern));
  const prefix = pattern.split('/').pop();
  const b64 = readFileSync(join(root, relSrc)).toString('base64');
  const lines = b64.match(/.{1,76}/g) ?? [];
  mkdirSync(dir, { recursive: true });
  for (const n of readdirSync(dir)) {
    if (n.startsWith(prefix)) rmSync(join(dir, n));
  }
  let count = 0;
  for (let i = 0; i < lines.length; i += linesPerPart) {
    const name = prefix + String(count).padStart(2, '0');
    writeFileSync(join(dir, name), lines.slice(i, i + linesPerPart).join('\n') + '\n');
    count++;
  }
  console.log(
    '已编码 ' + relSrc + ' → ' + pattern + '00 … ' + prefix + String(count - 1).padStart(2, '0') +
      '（' + count + ' 片，' + b64.length + ' 字符）',
  );
}
