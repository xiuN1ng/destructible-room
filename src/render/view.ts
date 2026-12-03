// 渲染：WebGPU 渲染器、太阳与灯光、阴影、环境探针、后处理管线、截图回读
import * as THREE from 'three/webgpu';
import { clamp, luminance, mix, mrt, normalView, pass } from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import { denoise } from 'three/addons/tsl/display/DenoiseNode.js';
import { SUN } from '../room/room';
import { lampOn, makeUnitMaterials, type UnitMaterialKey } from './materials';
import { UnitsView } from './units';
import type { Sim } from '../sim/sim';
import type { Vec3 } from '../core/math';

/** 落地灯点光源强度（坎德拉）：白天室内，灯只起补光作用 */
const LAMP_INTENSITY = 0.5;

export class View {
  readonly renderer: THREE.WebGPURenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(55, 16 / 9, 0.05, 120);
  readonly pipeline: THREE.RenderPipeline;
  readonly sun: THREE.DirectionalLight;
  readonly lampLight: THREE.PointLight;
  readonly units: UnitsView;
  readonly unitMaterials: Record<UnitMaterialKey, THREE.Material>;
  readonly isWebGPU: boolean;
  /** WebGPU 设备是否已丢失（软件渲染下连续出帧可能触发） */
  deviceLost = false;
  private rt8: THREE.RenderTarget | null = null;
  private readonly envMaterials: THREE.Material[] = [];
  private lampLevel = 1;
  private readonly tmp: Vec3 = [0, 0, 0];
  private readonly tmpQ: [number, number, number, number] = [0, 0, 0, 1];

  static async create(canvas: HTMLCanvasElement, width: number, height: number, antialias = false): Promise<View> {
    const renderer = new THREE.WebGPURenderer({ canvas, antialias });
    renderer.setPixelRatio(1);
    renderer.setSize(width, height, false);
    renderer.toneMapping = THREE.AgXToneMapping;
    renderer.toneMappingExposure = 1.5;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.info.autoReset = false;
    await renderer.init();
    const view = new View(renderer);
    view.resize(width, height);
    return view;
  }

  private constructor(renderer: THREE.WebGPURenderer) {
    this.renderer = renderer;
    this.isWebGPU = !!(renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend;
    const device = (renderer.backend as { device?: GPUDevice }).device;
    device?.lost.then(() => { this.deviceLost = true; });
    this.camera.position.set(1.75, 1.55, 2.2);
    this.camera.lookAt(0, 0.85, -0.3);

    // 太阳：平行光 + 阴影贴图。强度即垂直入射辐照度，与烘焙用的同一个数
    const peak = Math.max(...SUN.irradiance);
    const tint = new THREE.Color().setRGB(SUN.irradiance[0] / peak, SUN.irradiance[1] / peak, SUN.irradiance[2] / peak);
    this.sun = new THREE.DirectionalLight(tint, peak);
    this.sun.position.set(-SUN.direction[0] * 9, 1.35 - SUN.direction[1] * 9, -SUN.direction[2] * 9);
    this.sun.target.position.set(0, 1.35, 0);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(4096, 4096);
    const sc = this.sun.shadow.camera;
    sc.left = -3.7; sc.right = 3.7; sc.top = 3.7; sc.bottom = -3.7; sc.near = 1; sc.far = 20;
    this.sun.shadow.bias = -0.0002;
    this.sun.shadow.normalBias = 0.012;
    this.scene.add(this.sun, this.sun.target);

    // 落地灯：暖色点光源。灯泡碎了或灯杆断了就熄灭
    this.lampLight = new THREE.PointLight(0xffd2a0, LAMP_INTENSITY, 7, 2);
    this.lampLight.castShadow = true;
    this.lampLight.shadow.mapSize.set(1024, 1024);
    this.lampLight.shadow.bias = -0.002;
    this.lampLight.position.set(1.6, 1.4, -1.95);
    this.scene.add(this.lampLight);

    this.unitMaterials = makeUnitMaterials();
    this.units = new UnitsView(this.unitMaterials);
    this.scene.add(this.units.group);

    // 后处理：预通道（法线 + 深度）→ GTAO → 场景（线性 HDR）× AO → 泛光 → AgX 色调映射。
    // AO 给家具和碎片补上烘焙光照里没有的接触阴影。降噪节点是内联计算的，所以 AO 放在最终合成里乘：
    // 亮部（直射光下）少压一些，暗部全额压。
    const prePass = pass(this.scene, this.camera);
    prePass.setMRT(mrt({ output: normalView }) as never);
    const preDepth = prePass.getTextureNode('depth');
    const preNormal = prePass.getTextureNode();
    const aoPass = ao(preDepth, preNormal, this.camera);
    aoPass.radius.value = 0.25;
    aoPass.scale.value = 1.0;
    aoPass.samples.value = 12;
    aoPass.resolutionScale = 0.5;
    // 类型里没有给 DenoiseNode 声明分量访问（运行时可用），这里放宽
    const aoClean: any = (denoise(aoPass.getTextureNode(), preDepth, preNormal, this.camera) as any).r;
    const scenePass = pass(this.scene, this.camera, { samples: 4 });
    const color = scenePass.getTextureNode('output');
    const lit = color.mul(mix(aoClean, 1.0, clamp(luminance(color).mul(0.6), 0.0, 1.0)));
    this.pipeline = new THREE.RenderPipeline(renderer);
    this.pipeline.outputNode = lit.add(bloom(lit, 0.08, 0.4, 1.6));
  }

  resize(width: number, height: number): void {
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }

  render(): void {
    this.renderer.info.reset();
    this.pipeline.render();
  }

  /** 灯光跟随灯泡；灯泡碎掉或与底座断开则熄灭 */
  updateLamp(sim: Sim, dt: number): void {
    let on = 0;
    for (const u of sim.units.values()) {
      if (!u.data.emissive) continue;
      sim.unitTransform(u, this.tmp, this.tmpQ);
      this.lampLight.position.set(this.tmp[0], this.tmp[1], this.tmp[2]);
      if (u.data.depth === 0 && sim.connected(u.object, 'bulb', 'base')) on = 1;
    }
    this.lampLevel += (on - this.lampLevel) * Math.min(1, dt * 25);
    if (this.lampLevel < 0.002) this.lampLevel = 0;
    lampOn.value = this.lampLevel;
    this.lampLight.intensity = LAMP_INTENSITY * this.lampLevel;
    // 灯灭了就不画它的立方体阴影（6 个面 × 所有网格）
    this.lampLight.visible = this.lampLevel > 0;
  }

  /**
   * 环境探针：在房间中央拍一张立方体贴图并预滤波，供家具、碎片、装饰构件取环境光与反射。
   * 壳体已有烘焙光照，不参与。
   */
  captureEnv(...materials: THREE.Material[]): void {
    const rt = new THREE.CubeRenderTarget(256, { type: THREE.HalfFloatType });
    const cam = new THREE.CubeCamera(0.05, 100, rt);
    cam.position.set(0.1, 1.25, 0.1);
    this.units.group.visible = false;
    cam.update(this.renderer, this.scene);
    this.units.group.visible = true;
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const env = pmrem.fromCubemap(rt.texture).texture;
    this.envMaterials.push(...materials, ...Object.values(this.unitMaterials));
    for (const m of this.envMaterials) {
      (m as THREE.MeshStandardNodeMaterial).envMap = env;
      m.needsUpdate = true;
    }
    rt.dispose();
  }

  /**
   * 截图：把后处理结果画进 8 位渲染目标再回读像素。
   * 无头软件渲染下直接读画布得到的是黑图，所以不走 canvas.toDataURL。
   */
  async capture(): Promise<string> {
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    const w = size.x, h = size.y;
    if (!this.rt8 || this.rt8.width !== w || this.rt8.height !== h) {
      this.rt8?.dispose();
      this.rt8 = new THREE.RenderTarget(w, h, { type: THREE.UnsignedByteType, depthBuffer: false });
    }
    this.renderer.setRenderTarget(this.rt8);
    this.render();
    this.renderer.setRenderTarget(null);
    const buf = (await this.renderer.readRenderTargetPixelsAsync(this.rt8, 0, 0, w, h)) as Uint8Array;
    const stride = buf.length / (w * h);
    const c2 = document.createElement('canvas');
    c2.width = w; c2.height = h;
    const ctx = c2.getContext('2d')!;
    const img = ctx.createImageData(w, h);
    for (let y = 0; y < h; y++) {
      const src = this.isWebGPU ? y : h - 1 - y;
      for (let x = 0; x < w; x++) {
        const s = (src * w + x) * stride, d = (y * w + x) * 4;
        img.data[d] = buf[s]; img.data[d + 1] = buf[s + 1]; img.data[d + 2] = buf[s + 2]; img.data[d + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    return c2.toDataURL('image/png');
  }
}
