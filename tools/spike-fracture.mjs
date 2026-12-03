// 阶段 0：manifold-3d 破碎内核验证
// 验证：水密性、体积守恒、外表面/断面区分、法线输出、耗时
import Module from 'manifold-3d';
import { performance } from 'node:perf_hooks';

try {
  const wasm = await Module();
  wasm.setup();
  const { Manifold } = wasm;

  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dist2 = (a, b) => dot(sub(a, b), sub(a, b));
  function boxRadius(box, p) {
    let r = 0;
    for (let i = 0; i < 8; i++) {
      const c = [i & 1 ? box.max[0] : box.min[0], i & 2 ? box.max[1] : box.min[1], i & 4 ? box.max[2] : box.min[2]];
      r = Math.max(r, dist2(c, p));
    }
    return Math.sqrt(r);
  }

  // ---- 旋转体花瓶（外壁 + 内壁，闭合实体）。revolve 的轴是 Z，转成 Y 轴朝上 ----
  const outer = [[0, 0], [0.045, 0], [0.06, 0.02], [0.085, 0.1], [0.075, 0.18], [0.04, 0.24], [0.045, 0.28]];
  const inner = [[0.038, 0.28], [0.033, 0.24], [0.068, 0.18], [0.078, 0.1], [0.053, 0.025], [0, 0.012]];
  const raw = Manifold.revolve([...outer, ...inner], 48).rotate([-90, 0, 0]);
  const vase = raw.asOriginal();
  raw.delete();
  console.log('vase:', {
    status: vase.status(), volume_cm3: +(vase.volume() * 1e6).toFixed(2), area_cm2: +(vase.surfaceArea() * 1e4).toFixed(1),
    tris: vase.numTri(), verts: vase.numVert(), genus: vase.genus(), originalID: vase.originalID(),
  });

  // ---- Voronoi 破碎：每个种子用其它种子的中垂面裁剪（保留靠近自己的一侧）----
  function fractureVoronoi(solid, seeds) {
    const out = [];
    let trims = 0;
    for (let i = 0; i < seeds.length; i++) {
      const si = seeds[i];
      const order = [];
      for (let j = 0; j < seeds.length; j++) if (j !== i) order.push({ j, d: dist2(si, seeds[j]) });
      order.sort((a, b) => a.d - b.d);
      let cell = null;
      let R = boxRadius(solid.boundingBox(), si);
      for (const { j, d } of order) {
        if (Math.sqrt(d) / 2 > R) break; // 更远的种子不可能再切到这一块
        const sj = seeds[j];
        const n = sub(si, sj);
        const len = Math.hypot(n[0], n[1], n[2]);
        n[0] /= len; n[1] /= len; n[2] /= len;
        const offset = dot(n, [(si[0] + sj[0]) / 2, (si[1] + sj[1]) / 2, (si[2] + sj[2]) / 2]);
        const next = cell === null ? solid.trimByPlane(n, offset) : cell.trimByPlane(n, offset);
        if (cell !== null) cell.delete();
        cell = next; trims++;
        if (cell.isEmpty()) break;
        R = Math.min(R, boxRadius(cell.boundingBox(), si));
      }
      if (cell === null) { out.push(solid); continue; }
      if (cell.isEmpty()) { cell.delete(); continue; }
      const parts = cell.decompose();
      cell.delete();
      for (const p of parts) out.push(p);
    }
    return { frags: out, trims };
  }

  function shellSeeds(count, rnd) {
    const rAt = (poly, y) => {
      for (let i = 0; i + 1 < poly.length; i++) {
        const [x0, y0] = poly[i], [x1, y1] = poly[i + 1];
        if ((y >= y0 && y <= y1) || (y >= y1 && y <= y0)) {
          const t = y1 === y0 ? 0 : (y - y0) / (y1 - y0);
          return x0 + (x1 - x0) * t;
        }
      }
      return 0;
    };
    const seeds = [];
    while (seeds.length < count) {
      const y = 0.015 + rnd() * 0.25;
      const ro = rAt(outer, y), ri = rAt(inner, y);
      if (ro <= ri) continue;
      const r = ri + (ro - ri) * (0.2 + 0.6 * rnd());
      const a = rnd() * Math.PI * 2;
      seeds.push([Math.cos(a) * r, y, Math.sin(a) * r]);
    }
    return seeds;
  }

  const v0 = vase.volume();
  console.log('\n== Voronoi 预碎（' + vase.numTri() + ' 三角形）==');
  let lastFrags = null;
  for (const n of [20, 40, 80, 160]) {
    const rnd = mulberry32(1234 + n);
    const seeds = shellSeeds(n, rnd);
    const t0 = performance.now();
    const { frags, trims } = fractureVoronoi(vase, seeds);
    const ms = performance.now() - t0;
    let vol = 0, bad = 0, nonZeroGenus = 0, tris = 0, minTris = 1e9, maxTris = 0;
    for (const f of frags) {
      vol += f.volume(); tris += f.numTri();
      if (f.status() !== 'NoError') bad++;
      if (f.genus() !== 0) nonZeroGenus++;
      minTris = Math.min(minTris, f.numTri()); maxTris = Math.max(maxTris, f.numTri());
    }
    console.log(`N=${n}: ${ms.toFixed(1)} ms, 裁剪 ${trims} 次 (${(ms / trims).toFixed(2)} ms/次), 碎片 ${frags.length}, 体积误差 ${((vol / v0 - 1) * 100).toFixed(4)}%, 状态异常 ${bad}, 非零亏格 ${nonZeroGenus}, 三角形 ${tris} (min ${minTris} / max ${maxTris})`);
    if (n === 40) lastFrags = frags; else for (const f of frags) f.delete();
  }

  // ---- 外表面 / 断面区分 ----
  console.log('\n== runOriginalID 区分外表面与断面 ==');
  const f0 = lastFrags[0];
  const m0 = f0.getMesh();
  let outerTris = 0;
  for (let r = 0; r + 1 < m0.runIndex.length; r++) if (m0.runOriginalID[r] === vase.originalID()) outerTris += (m0.runIndex[r + 1] - m0.runIndex[r]) / 3;
  console.log('fragment: tris', m0.numTri, 'runs', m0.numRun, 'numProp', m0.numProp, '| 原表面三角形', outerTris, '断面三角形', m0.numTri - outerTris, '| vase originalID', vase.originalID(), 'runOriginalID', Array.from(m0.runOriginalID).join(','));

  // ---- 法线：单位长度、朝外、断面为平面 ----
  console.log('\n== calculateNormals ==');
  const fn = f0.calculateNormals(0, 35);
  const mn = fn.getMesh();
  let badNormals = 0, flatCap = 0, capVerts = 0;
  const triRun = new Int32Array(mn.numTri);
  for (let r = 0; r + 1 < mn.runIndex.length; r++) for (let t = mn.runIndex[r] / 3; t < mn.runIndex[r + 1] / 3; t++) triRun[t] = r;
  for (let i = 0; i < mn.numVert; i++) {
    const ex = mn.extras(i);
    const len = Math.hypot(ex[0], ex[1], ex[2]);
    let bestCos = -2, bestArea = 0, bestRun = -1;
    for (let t = 0; t < mn.numTri; t++) {
      const v = mn.verts(t);
      if (v[0] !== i && v[1] !== i && v[2] !== i) continue;
      const f = cross(sub(mn.position(v[1]), mn.position(v[0])), sub(mn.position(v[2]), mn.position(v[0])));
      const fl = Math.hypot(...f);
      if (fl > bestArea) { bestArea = fl; bestCos = dot(f, ex) / (fl * len); bestRun = triRun[t]; }
    }
    if (!(Math.abs(len - 1) < 1e-3) || bestCos < 0.3) badNormals++;
    if (bestRun > 0 && mn.runOriginalID[bestRun] !== vase.originalID()) { capVerts++; if (bestCos > 0.999) flatCap++; }
  }
  console.log('numProp', mn.numProp, 'numVert', mn.numVert, 'hasNormals', Array.from(mn.runFlags).every((f) => f & 2), '| 异常法线', badNormals, 'of', mn.numVert, '| 断面顶点中平面法线', flatCap, 'of', capVerts);
  fn.delete();

  // ---- 运行时二次切割：撞击点附近用 3 个平面递归切 ----
  console.log('\n== 运行时二次切割（撞击点附近 3 刀）==');
  for (const idx of [1, 5, 9]) {
    const rnd = mulberry32(99 + idx);
    const src = lastFrags[idx];
    const vsrc = src.volume();
    const srcTris = src.numTri();
    const box = src.boundingBox();
    const impact = [(box.min[0] + box.max[0]) / 2 + (rnd() - 0.5) * 0.01, (box.min[1] + box.max[1]) / 2 + (rnd() - 0.5) * 0.01, (box.min[2] + box.max[2]) / 2 + (rnd() - 0.5) * 0.01];
    const t1 = performance.now();
    let pieces = [src];
    for (let k = 0; k < 3; k++) {
      const next = [];
      for (const p of pieces) {
        const bb = p.boundingBox();
        const c = [(bb.min[0] + bb.max[0]) / 2, (bb.min[1] + bb.max[1]) / 2, (bb.min[2] + bb.max[2]) / 2];
        const dir = sub(c, impact);
        const dl = Math.hypot(...dir) || 1;
        const n = [dir[0] / dl + (rnd() - 0.5) * 0.8, dir[1] / dl + (rnd() - 0.5) * 0.8, dir[2] / dl + (rnd() - 0.5) * 0.8];
        const [a, b] = p.splitByPlane(n, dot(n, impact));
        next.push(a, b);
        if (p !== src) p.delete();
      }
      pieces = next;
    }
    const ms1 = performance.now() - t1;
    let v1 = 0, empty = 0;
    for (const p of pieces) { v1 += p.volume(); if (p.isEmpty()) empty++; }
    const nonEmpty = pieces.filter((p) => !p.isEmpty());
    console.log(`源碎片 ${srcTris} 三角形 -> ${ms1.toFixed(2)} ms -> ${nonEmpty.length} 块 (空块 ${empty}), 体积误差 ${((v1 / vsrc - 1) * 100).toFixed(5)}%, 三角形 ${nonEmpty.map((p) => p.numTri()).join(',')}`);
    for (const p of nonEmpty) p.delete();
  }

  // ---- 简化 ----
  console.log('\n== simplify（断面三角形精简）==');
  const s = f0.simplify(0.0002);
  console.log('before', f0.numTri(), 'after', s.numTri(), 'volume diff %', ((s.volume() / f0.volume() - 1) * 100).toFixed(4), 'status', s.status());
  s.delete();
  for (const f of lastFrags) f.delete();
  vase.delete();
  console.log('\nOK');
} catch (e) {
  console.log('ERROR', e && e.message);
  console.log((e && e.stack || '').split('\n').slice(1, 4).map((l) => l.slice(0, 200)).join('\n'));
}
