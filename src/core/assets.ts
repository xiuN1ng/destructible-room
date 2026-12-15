// 内嵌资源：单文件部署时由构建脚本注入 data: URL 与内联源码；常规部署走文件路径
interface AssetData {
  wasm?: string;
  lightmap?: string;
  worker?: string;
}

function data(): AssetData | undefined {
  return (globalThis as unknown as { __ASSET_DATA__?: AssetData }).__ASSET_DATA__;
}

/** 资源地址（单文件部署时是 data: URL） */
export function assetUrl(name: keyof AssetData, fallback: string): string {
  return data()?.[name] ?? fallback;
}

/** 资源内联源码（单文件部署时是 Worker 的源码文本） */
export function assetText(name: keyof AssetData): string | null {
  return data()?.[name] ?? null;
}
