"""标定 Cycles 日光灯强度与 three.js 辐照度的换算，并验证「只参与一次反弹」的光程节点技巧。
用法：.venv-bpy/bin/python tools/bake/calib.py"""
import math
import bpy
import numpy as np


def setup():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'
    scene.cycles.samples = 64
    scene.cycles.use_denoising = False
    world = bpy.data.worlds.new('w')
    scene.world = world
    world.use_nodes = True
    world.node_tree.nodes['Background'].inputs['Strength'].default_value = 0.0
    return scene


def plane(name, loc, rot):
    bpy.ops.mesh.primitive_plane_add(size=1.0, location=loc, rotation=rot)
    obj = bpy.context.active_object
    obj.name = name
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    mat.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (1, 1, 1, 1)
    mat.node_tree.nodes['Principled BSDF'].inputs['Roughness'].default_value = 1.0
    img = bpy.data.images.new(name + '_img', 32, 32, alpha=False, float_buffer=True)
    tex = mat.node_tree.nodes.new('ShaderNodeTexImage')
    tex.image = img
    mat.node_tree.nodes.active = tex
    obj.data.materials.append(mat)
    return obj, img


def bake(scene, obj, passes):
    bpy.ops.object.select_all(action='DESELECT')
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.bake(type='DIFFUSE', pass_filter=passes, margin=0, use_clear=True)
    img = obj.data.materials[0].node_tree.nodes.active.image
    px = np.empty(32 * 32 * 4, dtype=np.float32)
    img.pixels.foreach_get(px)
    return float(px.reshape(-1, 4)[:, :3].mean())


def run(trick):
    scene = setup()
    a, _ = plane('A', (0, 0, 0), (0, 0, 0))            # 水平白面，法线 +Z
    b, _ = plane('B', (0.6, 0, 0.5), (0, math.pi / 2, 0))  # 竖直白面，接住 A 的反弹光
    sun = bpy.data.lights.new('sun', 'SUN')
    sun.energy = 1.0
    sun.angle = 0.0
    obj = bpy.data.objects.new('sun', sun)
    scene.collection.objects.link(obj)                  # 默认朝 -Z 照射
    if trick:
        sun.use_nodes = True
        nt = sun.node_tree
        nt.nodes.clear()
        out = nt.nodes.new('ShaderNodeOutputLight')
        em = nt.nodes.new('ShaderNodeEmission')
        lp = nt.nodes.new('ShaderNodeLightPath')
        gt = nt.nodes.new('ShaderNodeMath')
        gt.operation = 'GREATER_THAN'
        gt.inputs[1].default_value = 0.0
        nt.links.new(lp.outputs['Ray Depth'], gt.inputs[0])
        nt.links.new(gt.outputs[0], em.inputs['Strength'])
        nt.links.new(em.outputs['Emission'], out.inputs['Surface'])
    a_direct = bake(scene, a, {'DIRECT'})
    a_indirect = bake(scene, a, {'INDIRECT'})
    b_direct = bake(scene, b, {'DIRECT'})
    b_indirect = bake(scene, b, {'INDIRECT'})
    print(f'trick={trick}: A direct={a_direct:.5f} indirect={a_indirect:.5f} | B direct={b_direct:.5f} indirect={b_indirect:.5f}')
    return a_direct, b_indirect


k, b_ind = run(False)
k2, b_ind2 = run(True)
print(f'换算：强度 1 的日光在垂直白面上得到 {k:.5f}（= E/π，故 E = π·k·S = {math.pi * k:.5f}·S）')
print(f'光程技巧：直射 {k2:.5f}（应为 0），反弹 {b_ind2:.5f}（无技巧时 {b_ind:.5f}）')
