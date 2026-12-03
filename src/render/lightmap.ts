// 加载烘焙好的光照贴图（gzip 的半浮点 RGB，行序自下而上）
import * as THREE from 'three/webgpu';

export async function loadLightmap(url: string): Promise<THREE.DataTexture> {
  const res = await fetch(url);
  if (!res.ok) throw new Error('光照贴图加载失败: ' + res.status);
  let buf = await res.arrayBuffer();
  // 有的服务器会把 .gz 当作 Content-Encoding: gzip 发过来（浏览器已自动解压），
  // 有的只当普通文件发。这里看魔数决定要不要自己再解压一次。
  if (buf.byteLength >= 2 && new Uint8Array(buf)[0] === 0x1f && new Uint8Array(buf)[1] === 0x8b) {
    const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
    buf = await new Response(stream).arrayBuffer();
  }
  const dv = new DataView(buf);
  const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
  if (magic !== 'LMAP') throw new Error('光照贴图格式不对');
  const size = dv.getUint32(4, true);
  const src = new Uint16Array(buf, 12, size * size * 3);
  const rgba = new Uint16Array(size * size * 4);
  for (let i = 0, j = 0; i < src.length; i += 3, j += 4) {
    rgba[j] = src[i]; rgba[j + 1] = src[i + 1]; rgba[j + 2] = src[i + 2]; rgba[j + 3] = 0x3c00; // 1.0
  }
  const tex = new THREE.DataTexture(rgba, size, size, THREE.RGBAFormat, THREE.HalfFloatType);
  tex.colorSpace = THREE.LinearSRGBColorSpace;
  tex.channel = 1;
  tex.flipY = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}
