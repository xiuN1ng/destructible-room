// 房间的渲染网格：壳体（带光照贴图 UV）、装饰构件、窗玻璃、天空
import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { buildShell, buildTrim, packLightmap, quadUV, windowPane, ROOM, type ShellMaterial } from '../room/room';
import { makePaneMaterial, makeShellMaterial, makeSkyMaterial, makeTrimMaterial } from './materials';

export interface RoomView {
  group: THREE.Group;
  /** 需要环境探针照亮的材质（装饰构件） */
  trimMaterials: THREE.Material[];
}

export function buildRoomView(lightMap: THREE.Texture): RoomView {
  const group = new THREE.Group();
  const size = (lightMap.image as { width: number }).width;
  const quads = buildShell();
  packLightmap(quads, size, 4);

  const byMaterial = new Map<ShellMaterial, typeof quads>();
  for (const q of quads) {
    const list = byMaterial.get(q.material) ?? [];
    list.push(q);
    byMaterial.set(q.material, list);
  }
  for (const [kind, list] of byMaterial) {
    const pos: number[] = [], nor: number[] = [], uv: number[] = [], idx: number[] = [];
    list.forEach((q, i) => {
      const [a, b, c] = q.corners;
      const e1 = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      const e2 = new THREE.Vector3(c[0] - a[0], c[1] - a[1], c[2] - a[2]);
      const n = e1.cross(e2).normalize();
      const uvs = quadUV(q, size);
      q.corners.forEach((p, k) => { pos.push(p[0], p[1], p[2]); nor.push(n.x, n.y, n.z); uv.push(uvs[k][0], uvs[k][1]); });
      idx.push(i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3);
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute('uv1', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    const mesh = new THREE.Mesh(g, makeShellMaterial(kind, lightMap));
    mesh.name = 'shell-' + kind;
    // 壳体是单面的薄片，直接投影会在墙角漏光；投影交给下面有厚度的遮挡体
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    group.add(mesh);
  }

  // 阴影遮挡体：有厚度的墙和天花板，主画面里不可见，只写阴影贴图。
  // 用外表面（迎光面）投影：受光面在室内，离遮挡面隔着墙厚，墙角不会漏光。
  const blockerMat = new THREE.MeshBasicNodeMaterial();
  blockerMat.colorWrite = false;
  blockerMat.depthWrite = false;
  blockerMat.depthTest = false;
  blockerMat.shadowSide = THREE.FrontSide;
  const { hx, hz, h: H, wall: T, window: w } = ROOM;
  const m = 0.3;
  const blockers: [number[], number[]][] = [
    [[-hx - m, H, -hz - m], [hx + m, H + 0.4, hz + m]], // 天花板
    [[-hx - T, -m, -hz - m], [-hx, H + m, hz + m]], // 西墙
    [[-hx - m, -m, -hz - T], [w.x0, H + m, -hz]], // 北墙：窗左
    [[w.x1, -m, -hz - T], [hx + m, H + m, -hz]], // 北墙：窗右
    [[w.x0, -m, -hz - T], [w.x1, w.y0, -hz]], // 北墙：窗下
    [[w.x0, w.y1, -hz - T], [w.x1, H + m, -hz]], // 北墙：窗上
  ];
  for (const [lo, hi] of blockers) {
    const g = new THREE.BoxGeometry(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
    g.translate((lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2);
    const mesh = new THREE.Mesh(g, blockerMat);
    mesh.name = 'shadow-blocker';
    mesh.castShadow = true;
    mesh.receiveShadow = false;
    group.add(mesh);
  }

  // 装饰构件：按材质合并
  const trimMaterials: THREE.Material[] = [];
  const trimBy = new Map<string, THREE.BufferGeometry[]>();
  for (const t of buildTrim()) {
    const g = new THREE.BoxGeometry(t.half[0] * 2, t.half[1] * 2, t.half[2] * 2);
    g.translate(t.center[0], t.center[1], t.center[2]);
    const list = trimBy.get(t.material) ?? [];
    list.push(g);
    trimBy.set(t.material, list);
  }
  for (const [kind, list] of trimBy) {
    const mat = makeTrimMaterial(kind as Parameters<typeof makeTrimMaterial>[0]);
    trimMaterials.push(mat);
    const mesh = new THREE.Mesh(mergeGeometries(list), mat);
    mesh.name = 'trim-' + kind;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  }

  // 窗玻璃（不投影）
  const pane = windowPane();
  const paneMesh = new THREE.Mesh(new THREE.BoxGeometry(pane.half[0] * 2, pane.half[1] * 2, 0.006), makePaneMaterial());
  paneMesh.position.set(pane.center[0], pane.center[1], pane.center[2]);
  paneMesh.name = 'pane';
  group.add(paneMesh);

  // 天空
  const sky = new THREE.Mesh(new THREE.SphereGeometry(45, 48, 24), makeSkyMaterial());
  sky.name = 'sky';
  sky.frustumCulled = false;
  group.add(sky);

  return { group, trimMaterials };
}
