// 把仓库里以 base64 文本分片保存的二进制资产还原成原文件。
// 光照贴图 public/lightmap.bin.gz 是构建必需的二进制，仓库里存的是它的 base64 文本分片
// （bake/lightmap.bin.gz.b64.part00 起）。npm run build / npm run dev 之前会自动执行本脚本。
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const assets = [{ pattern: 'bake/lightmap.bin.gz.b64.part', dst: 'public/lightmap.bin.gz' }];

for (const { pattern, dst: relDst } of assets) {
  const dir = join(root, dirname(pattern));
  const prefix = pattern.split('/').pop();
  const parts = existsSync(dir) ? readdirSync(dir).filter((n) => n.startsWith(prefix)).sort() : [];
  const dst = join(root, relDst);
  if (parts.length === 0) {
    if (existsSync(dst)) {
      console.log('跳过 ' + relDst + '：没有 ' + pattern + '*，已有原文件');
      continue;
    }
    console.error('缺少 ' + relDst + '，也没有 ' + pattern + '*');
    process.exit(1);
  }
  // 重新烘焙后原文件会比文本分片新，这时不要用旧文本覆盖它。
  if (existsSync(dst) && statSync(dst).mtimeMs >= statSync(join(dir, parts[0])).mtimeMs) {
    console.log('跳过 ' + relDst + '：原文件不比 ' + pattern + '* 旧');
    continue;
  }
  const text = parts.map((n) => readFileSync(join(dir, n), 'utf8')).join('');
  const buf = Buffer.from(text.replace(/\s+/g, ''), 'base64');
  writeFileSync(dst, buf);
  console.log('已还原 ' + relDst + '（' + parts.length + ' 个分片，' + buf.length + ' 字节）');
}
