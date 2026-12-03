"""用 Cycles 烘焙房间壳体的光照：天空的直射 + 全部间接光（含太阳的一次反弹）。
不含太阳直射——太阳直射在实时渲染里用平行光与阴影贴图做。

输入：export-room.ts 导出的 room.json 与 sky.hdr
输出：gzip 压缩的半浮点 RGB（行序自下而上，与 UV 的 v 一致），以及一张预览 PNG
用法：.venv-bpy/bin/python tools/bake/bake.py <room.json> <sky.hdr> <out.bin.gz> [采样数=128] [预览.png]"""
import gzip
import json
import math
import os
import struct
import sys
import time

import bpy
import numpy as np
from mathutils import Vector

argv = sys.argv[sys.argv.index('--') + 1:]
room_path, sky_path, out_path = argv[0], argv[1], argv[2]
samples = int(argv[3]) if len(argv) > 3 else 128
preview_path = argv[4] if len(argv) > 4 else None
room = json.load(open(room_path))
size = room['size']


def to_blender(p):
    """three.js (x, y, z) → Blender (x, -z, y)，纯旋转，绕序不变"""
    return (p[0], -p[2], p[1])


t0 = time.time()
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = 'CYCLES'
scene.cycles.device = 'CPU'
scene.cycles.samples = samples
scene.cycles.use_adaptive_sampling = False
scene.cycles.use_denoising = False
scene.cycles.max_bounces = 8
scene.cycles.diffuse_bounces = 6
scene.cycles.caustics_reflective = False
scene.cycles.caustics_refractive = False

img = bpy.data.images.new('lightmap', size, size, alpha=False, float_buffer=True)
img.colorspace_settings.name = 'Non-Color'


def make_material(name, albedo, bake_target):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    out = nt.nodes.new('ShaderNodeOutputMaterial')
    diff = nt.nodes.new('ShaderNodeBsdfDiffuse')
    diff.inputs['Color'].default_value = (albedo[0], albedo[1], albedo[2], 1.0)
    nt.links.new(diff.outputs['BSDF'], out.inputs['Surface'])
    if bake_target:
        tex = nt.nodes.new('ShaderNodeTexImage')
        tex.image = img
        for n in nt.nodes:
            n.select = False
        tex.select = True
        nt.nodes.active = tex
    return m


def add_mesh(name, verts, faces, material, uvs=None):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    if uvs is not None:
        layer = mesh.uv_layers.new(name='lm')
        for i, uv in enumerate(uvs):
            layer.data[i].uv = uv
        mesh.uv_layers.active = layer
        layer.active_render = True
    mesh.materials.append(material)
    obj = bpy.data.objects.new(name, mesh)
    scene.collection.objects.link(obj)
    return obj


# 壳体：按材质分组，每组一个网格
groups = {}
for q in room['quads']:
    groups.setdefault(q['material'], []).append(q)
shell = []
for mat_name, quads in groups.items():
    verts, faces, uvs = [], [], []
    for q in quads:
        base = len(verts)
        verts.extend(to_blender(c) for c in q['corners'])
        faces.append((base, base + 1, base + 2, base + 3))
        uvs.extend(tuple(uv) for uv in q['uv'])
    shell.append(add_mesh('shell_' + mat_name, verts, faces, make_material('m_' + mat_name, quads[0]['albedo'], True), uvs))

# 装饰构件：长方体，只作遮挡与反弹，不烘焙
BOX_FACES = [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]
trim_groups = {}
for t in room['trim']:
    trim_groups.setdefault(t['material'], []).append(t)
for mat_name, boxes in trim_groups.items():
    verts, faces = [], []
    for b in boxes:
        c, h = b['center'], b['half']
        base = len(verts)
        for sx in (-1, 1):
            for sy in (-1, 1):
                for sz in (-1, 1):
                    verts.append(to_blender((c[0] + sx * h[0], c[1] + sy * h[1], c[2] + sz * h[2])))
        faces.extend(tuple(base + i for i in f) for f in BOX_FACES)
    add_mesh('trim_' + mat_name, verts, faces, make_material('m_' + mat_name, boxes[0]['albedo'], False))

# 天空
world = bpy.data.worlds.new('world')
scene.world = world
world.use_nodes = True
nt = world.node_tree
nt.nodes.clear()
out = nt.nodes.new('ShaderNodeOutputWorld')
bg = nt.nodes.new('ShaderNodeBackground')
env = nt.nodes.new('ShaderNodeTexEnvironment')
env.image = bpy.data.images.load(sky_path)
nt.links.new(env.outputs['Color'], bg.inputs['Color'])
bg.inputs['Strength'].default_value = 1.0
nt.links.new(bg.outputs['Background'], out.inputs['Surface'])

# 太阳。标定（tools/bake/calib.py）：强度 S 的日光在垂直白面上得到 S/π，
# 即 three.js 约定下辐照度 E = S，所以强度直接取辐照度的峰值。
irr = room['sun']['irradiance']
peak = max(irr)
d = Vector(to_blender(room['sun']['direction'])).normalized()
sun = bpy.data.lights.new('sun', 'SUN')
sun.energy = peak
sun.color = (irr[0] / peak, irr[1] / peak, irr[2] / peak)
sun.angle = math.radians(0.53)
sun_obj = bpy.data.objects.new('sun', sun)
sun_obj.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()
scene.collection.objects.link(sun_obj)


# 烘焙分两遍，结果相加（比「全量减太阳直射」干净，没有相减噪声）：
#   1) 只有天空：直射 + 间接
#   2) 只有太阳：只取间接（太阳的直射留给实时渲染的平行光与阴影贴图）
def bake(passes):
    bpy.ops.object.select_all(action='DESELECT')
    for obj in shell:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = shell[0]
    bpy.ops.object.bake(type='DIFFUSE', pass_filter=passes, margin=room['pad'], margin_type='EXTEND', use_clear=True, target='IMAGE_TEXTURES', uv_layer='lm')
    px = np.empty(size * size * 4, dtype=np.float32)
    img.pixels.foreach_get(px)
    return px.reshape(size, size, 4)[:, :, :3].copy()


print('开始烘焙 %dpx, %d 采样, 太阳强度 %.3f ...' % (size, samples, sun.energy), flush=True)
t1 = time.time()
sun_obj.hide_render = True
sky_part = bake({'DIRECT', 'INDIRECT'})
print('  天空（直射+间接）完成，用时 %.1fs' % (time.time() - t1), flush=True)
t2 = time.time()
sun_obj.hide_render = False
bg.inputs['Strength'].default_value = 0.0
sun_part = bake({'INDIRECT'})
print('  太阳（仅间接）完成，用时 %.1fs' % (time.time() - t2), flush=True)
print('烘焙完成，用时 %.1fs' % (time.time() - t0), flush=True)
rgb = np.nan_to_num(sky_part + sun_part, nan=0.0, posinf=0.0, neginf=0.0)
print('光照贴图统计: 平均 %.4f, 最大 %.4f, 99 分位 %.4f' % (rgb.mean(), rgb.max(), np.percentile(rgb, 99)))

# OIDN 降噪（合成器节点）
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from denoise import denoise  # noqa: E402

t3 = time.time()
rgb = denoise(rgb)
print('降噪完成，用时 %.1fs' % (time.time() - t3), flush=True)

with gzip.open(out_path, 'wb', compresslevel=6) as f:
    f.write(struct.pack('<4sII', b'LMAP', size, size))
    f.write(np.ascontiguousarray(rgb.astype(np.float16)).tobytes())
print('已写出 ' + out_path)

if preview_path:
    # 预览：曝光后做 sRGB 近似
    x = np.clip(rgb * 3.0, 0, None)
    x = x / (1 + x)
    x = np.power(x, 1 / 2.2)
    prev = bpy.data.images.new('preview', size, size, alpha=False)
    rgba = np.ones((size, size, 4), dtype=np.float32)
    rgba[:, :, :3] = x
    prev.pixels.foreach_set(rgba.ravel())
    prev.filepath_raw = preview_path
    prev.file_format = 'PNG'
    prev.save()
    print('预览: ' + preview_path)
