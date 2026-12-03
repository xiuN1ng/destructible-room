"""光照贴图降噪：把烘焙结果送进 Blender 合成器的 OIDN 降噪节点。
可单独运行：.venv-bpy/bin/python tools/bake/denoise.py <in.bin.gz> <out.bin.gz> [预览.png]"""
import gzip
import os
import struct
import sys

import bpy
import numpy as np


def read_lmap(path):
    with gzip.open(path, 'rb') as f:
        magic, w, h = struct.unpack('<4sII', f.read(12))
        assert magic == b'LMAP'
        data = np.frombuffer(f.read(), dtype=np.float16).reshape(h, w, 3)
    return data.astype(np.float32)


def write_lmap(path, rgb):
    h, w, _ = rgb.shape
    with gzip.open(path, 'wb', compresslevel=6) as f:
        f.write(struct.pack('<4sII', b'LMAP', w, h))
        f.write(np.ascontiguousarray(rgb.astype(np.float16)).tobytes())


def save_preview(path, rgb, exposure=3.0):
    h, w, _ = rgb.shape
    x = np.clip(rgb * exposure, 0, None)
    x = x / (1 + x)
    x = np.power(x, 1 / 2.2)
    img = bpy.data.images.new('preview', w, h, alpha=False)
    rgba = np.ones((h, w, 4), dtype=np.float32)
    rgba[:, :, :3] = x
    img.pixels.foreach_set(rgba.ravel())
    img.filepath_raw = path
    img.file_format = 'PNG'
    img.save()


def denoise(rgb):
    """rgb: (h, w, 3) float32，自下而上。返回降噪后的同形状数组"""
    h, w, _ = rgb.shape
    scene = bpy.context.scene
    src = bpy.data.images.new('lm_src', w, h, alpha=False, float_buffer=True)
    src.colorspace_settings.name = 'Non-Color'
    rgba = np.ones((h, w, 4), dtype=np.float32)
    rgba[:, :, :3] = rgb
    src.pixels.foreach_set(rgba.ravel())

    cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
    scene.collection.objects.link(cam)
    scene.camera = cam
    scene.use_nodes = True
    tree = scene.node_tree
    tree.nodes.clear()
    n_img = tree.nodes.new('CompositorNodeImage')
    n_img.image = src
    n_den = tree.nodes.new('CompositorNodeDenoise')
    n_den.use_hdr = True
    n_den.prefilter = 'NONE'
    n_out = tree.nodes.new('CompositorNodeComposite')
    tree.links.new(n_img.outputs['Image'], n_den.inputs['Image'])
    tree.links.new(n_den.outputs['Image'], n_out.inputs['Image'])
    scene.render.resolution_x = w
    scene.render.resolution_y = h
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = 'OPEN_EXR'
    scene.render.image_settings.color_depth = '32'
    scene.render.image_settings.color_mode = 'RGB'
    tmp = os.path.abspath('bake/_denoise_tmp.exr')
    scene.render.filepath = tmp
    bpy.ops.render.render(write_still=True)
    res = bpy.data.images.load(tmp)
    res.colorspace_settings.name = 'Non-Color'
    px = np.empty(w * h * 4, dtype=np.float32)
    res.pixels.foreach_get(px)
    out = px.reshape(h, w, 4)[:, :, :3].copy()
    os.remove(tmp)
    return out


if __name__ == '__main__':
    argv = sys.argv[sys.argv.index('--') + 1:]
    rgb = read_lmap(argv[0])
    out = denoise(rgb)
    diff = np.abs(out - rgb)
    print('降噪完成: 输入平均 %.4f 输出平均 %.4f 平均绝对改动 %.4f' % (rgb.mean(), out.mean(), diff.mean()))
    write_lmap(argv[1], out)
    if len(argv) > 2:
        save_preview(argv[2], out)
        print('预览: ' + argv[2])
