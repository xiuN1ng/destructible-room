// 把仓库里以 base64 文本保存的二进制资产还原成原文件。
// 光照贴图 public/lightmap.bin.gz 是构建必需的二进制，仓库里存的是它的 base64 文本
// （bake/lightmap.bin.gz.b64）。npm run build / npm run dev 之前会自动执行本脚本。
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const assets = [{ src: 'bake/lightmap.bin.gz.b64', dst: 'public/lightmap.bin.gz' }];

for (const { src: relSrc, dst: relDst } of assets) {
  const src = join(root, relSrc);
  const dst = join(root, relDst);
  if (!existsSync(src)) {
    if (existsSync(dst)) {
      console.log(`跳过 ${relDst}：没有 ${relSrc}，已有原文件`);
      continue;
    }
    console.error(`缺少 ${relDst}，也没有 ${relSrc}`);
    process.exit(1);
  }
  // 重新烘焙后原文件会比文本新，这时不要用旧文本覆盖它。
  if (existsSync(dst) && statSync(dst).mtimeMs >= statSync(src).mtimeMs) {
    console.log(`跳过 ${relDst}：原文件不比 ${relSrc} 旧`);
    continue;
  }
  const buf = Buffer.from(readFileSync(src, 'utf8').replace(/\s+/g, ''), 'base64');
  writeFileSync(dst, buf);
  console.log(`已还原 ${relDst}（${buf.length} 字节）`);
}
