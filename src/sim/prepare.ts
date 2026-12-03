// 把物体定义准备成可模拟的数据：整件单元 + 预碎单元
import { rawFromManifold, buildRenderMesh, hullPoints, boundingRadius, type RawSolid, type RenderMesh } from '../geom/mesh';
import { affineApply, affineInverse, affineToMat4, hashString, type Vec3 } from '../core/math';
import { MATERIALS, type MaterialId, type ObjectDef, type PieceDef } from '../objects/types';
import type { Slicer } from './slicer';

export interface UnitData {
  pieceId: string;
  material: MaterialId;
  emissive: boolean;
  frosted: boolean;
  /** m³ */
  volume: number;
  /** kg */
  mass: number;
  /** 物体空间质心 */
  com: Vec3;
  radius: number;
  mesh: RenderMesh;
  /** 凸包候选点（相对 com，物体空间） */
  hull: Float32Array;
  /** 继续碎裂所需的撞击冲量（N·s） */
  breakImpulse: number;
  /** 0 = 完整零件；1 = 预碎块；≥2 = 运行时切出来的块 */
  depth: number;
  runtime: boolean;
  /** 材质空间里的焊接网格，运行时切割用 */
  raw: RawSolid;
}

export interface PreparedPiece {
  def: PieceDef;
  volume: number;
  raw: RawSolid;
  unit: UnitData;
  fragments: UnitData[];
}

export interface PreparedObject {
  def: ObjectDef;
  pieces: PreparedPiece[];
  totalVolume: number;
}

/** 由材质空间网格生成一个单元的全部数据 */
export function makeUnitData(raw: RawSolid, piece: PieceDef, pieceVolume: number, depth: number, runtime: boolean): UnitData {
  const toObject = affineInverse(piece.toMaterial);
  const com = affineApply(toObject, raw.com);
  const mesh = buildRenderMesh(raw, { toObject, toMaterial: piece.toMaterial, com, sharpAngle: piece.sharpAngle });
  const op = new Float32Array(raw.positions.length);
  for (let i = 0; i < op.length; i += 3) {
    const p = affineApply(toObject, [raw.positions[i], raw.positions[i + 1], raw.positions[i + 2]]);
    op[i] = p[0]; op[i + 1] = p[1]; op[i + 2] = p[2];
  }
  const volume = raw.volume;
  // 碎片越小越难再碎
  const breakImpulse = depth === 0 ? piece.breakImpulse : Math.max(0.3, piece.breakImpulse * 1.6 * Math.cbrt(volume / pieceVolume));
  return {
    pieceId: piece.id, material: piece.material, emissive: !!piece.emissive, frosted: !!piece.frosted,
    volume, mass: volume * MATERIALS[piece.material].density,
    com, radius: boundingRadius(op, com), mesh, hull: hullPoints(op, com),
    breakImpulse, depth, runtime, raw,
  };
}

/** 逐件构建并预碎（预碎由 slicer 执行：浏览器里在 Worker 中） */
export async function prepareObject(def: ObjectDef, slicer: Slicer, seed = 1): Promise<PreparedObject> {
  const pieces: PreparedPiece[] = [];
  let totalVolume = 0;
  for (const piece of def.pieces) {
    const mat = piece.solid.transform(affineToMat4(piece.toMaterial) as never);
    const raw = rawFromManifold(mat, piece.solid.originalID());
    mat.delete();
    const unit = makeUnitData(raw, piece, raw.volume, 0, false);
    const fragments = piece.recipe
      ? (await slicer.prefracture(raw, piece.recipe, seed + hashString(piece.id))).map((f) => makeUnitData(f, piece, raw.volume, 1, false))
      : [];
    pieces.push({ def: piece, volume: raw.volume, raw, unit, fragments });
    totalVolume += raw.volume;
  }
  return { def, pieces, totalVolume };
}
