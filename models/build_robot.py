# Builds the .glb robot models used by the site's animations.
#
# Sources are MuJoCo Menagerie models (an .xml description plus meshes under
# assets/): https://github.com/google-deepmind/mujoco_menagerie
#   unitree_g1  -> g1.glb    (license: LICENSE-unitree-g1.txt)
#   unitree_go2 -> go2.glb   (license: LICENSE-unitree-go2.txt)
#   skydio_x2   -> x2.glb    (license: LICENSE-skydio-x2.txt)
#   franka_emika_panda -> panda.glb (license: LICENSE-franka-panda.txt)
#
# Run with Blender 4.x, once per model:
#   blender -b --python models/build_robot.py -- <model dir> <file.xml> <out.glb> <ratio> [mesh names to skip]
# e.g.
#   blender -b --python models/build_robot.py -- unitree_g1 g1.xml models/g1.glb 0.22 logo_link
# The exact settings used (the skipped mesh is the chest lettering):
#   unitree_g1  g1.xml    0.22  logo_link
#   unitree_go2 go2.xml   0.12
#   skydio_x2   x2.xml    1
#   franka_emika_panda panda.xml 0.1
#
# The result has one node per robot link, each tagged with its joint name, axis
# and type (hinge or slide), so the page scripts can pose the joints directly.
# Meshes are decimated to <ratio> of their triangles, merged per link and
# material, and Draco-compressed.
import bpy, bmesh, sys, os, math
import xml.etree.ElementTree as ET
from mathutils import Vector, Quaternion

args = sys.argv[sys.argv.index('--') + 1:]
src, xml, out, ratio = args[0], args[1], args[2], float(args[3])
SKIP = set(args[4:])
bpy.ops.wm.read_factory_settings(use_empty=True)
root = ET.parse(os.path.join(src, xml)).getroot()
comp = root.find('compiler')
meshdir = os.path.join(src, comp.get('meshdir') or comp.get('assetdir') or '.')
texdir = os.path.join(src, comp.get('texturedir') or comp.get('assetdir') or comp.get('meshdir') or '.')

# ---- <default> classes: what a joint or mesh inherits from its class ----
defaults = {}
def read_defaults(node, inherited):
    cur = {k: dict(v) for k, v in inherited.items()}
    for kind in ('joint', 'mesh', 'geom'):
        el = node.find(kind)
        if el is not None:
            cur.setdefault(kind, {}).update(el.attrib)
    if node.get('class'):
        defaults[node.get('class')] = cur
    for child in node.findall('default'):
        read_defaults(child, cur)
    return cur
top = root.find('default')
base_defaults = read_defaults(top, {}) if top is not None else {}
def default_for(cls, kind):
    return defaults.get(cls, base_defaults).get(kind, {})

# ---- assets ----
asset = root.find('asset')
textures = {}
for t in asset.findall('texture'):
    if t.get('file'):
        textures[t.get('name') or os.path.splitext(t.get('file'))[0]] = os.path.join(texdir, t.get('file'))
meshes = {}
for m in asset.findall('mesh'):
    f = m.get('file')
    scale = m.get('scale') or default_for(m.get('class'), 'mesh').get('scale') or '1 1 1'
    meshes[m.get('name') or os.path.splitext(f)[0]] = (f, [float(x) for x in scale.split()])

materials = {}
def material(name):
    if name in materials:
        return materials[name]
    el = next((m for m in asset.findall('material') if m.get('name') == name), None)
    mat = bpy.data.materials.new(name); mat.use_nodes = True
    bsdf = mat.node_tree.nodes['Principled BSDF']
    rgba = [float(x) for x in (el.get('rgba') if el is not None and el.get('rgba') else '0.6 0.6 0.6 1').split()]
    bsdf.inputs['Base Color'].default_value = rgba
    bsdf.inputs['Metallic'].default_value = 0.3
    bsdf.inputs['Roughness'].default_value = 0.5
    if el is not None and el.get('texture'):
        tex = mat.node_tree.nodes.new('ShaderNodeTexImage')
        tex.image = bpy.data.images.load(textures[el.get('texture')])
        mat.node_tree.links.new(tex.outputs['Color'], bsdf.inputs['Base Color'])
        if tex.image.depth == 32:      # has an alpha channel
            mat.node_tree.links.new(tex.outputs['Alpha'], bsdf.inputs['Alpha'])
            mat.blend_method = 'BLEND'
    materials[name] = mat
    return mat

def vec(s, d): return Vector([float(x) for x in s.split()]) if s else Vector(d)
def quat(s):
    q = Quaternion([float(x) for x in s.split()]) if s else Quaternion((1, 0, 0, 0))
    q.normalize(); return q

tris = 0
def add_geom(g, parent):
    global tris
    f, scale = meshes[g.get('mesh')]
    path = os.path.join(meshdir, f)
    if f.lower().endswith('.stl'):
        bpy.ops.wm.stl_import(filepath=path)
    else:   # keep the file's own axes: the model description is written against them
        bpy.ops.wm.obj_import(filepath=path, forward_axis='Y', up_axis='Z')
    objs = list(bpy.context.selected_objects)
    bpy.context.view_layer.objects.active = objs[0]
    if len(objs) > 1:
        bpy.ops.object.join()
    o = bpy.context.view_layer.objects.active
    o.name = parent.name + '.' + g.get('mesh')
    n = len(o.data.polygons)
    r = max(ratio, min(1.0, 700 / max(n, 1)))   # never crush small parts
    if r < 1:
        bm = bmesh.new(); bm.from_mesh(o.data)
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
        bm.to_mesh(o.data); bm.free()
        mod = o.modifiers.new('dec', 'DECIMATE'); mod.ratio = r
        dg = bpy.context.evaluated_depsgraph_get()
        new_mesh = bpy.data.meshes.new_from_object(o.evaluated_get(dg))
        o.modifiers.clear(); o.data = new_mesh
    # Smooth shading, but keep hard edges hard.
    bm = bmesh.new(); bm.from_mesh(o.data)
    for face in bm.faces: face.smooth = True
    for e in bm.edges:
        e.smooth = not (len(e.link_faces) == 2 and e.calc_face_angle(0) > math.radians(38))
    bm.to_mesh(o.data); bm.free()
    tris += len(o.data.polygons)
    o.data.materials.clear()
    o.data.materials.append(material(g.get('material') or default_for(g.get('class'), 'geom').get('material') or 'metal'))
    o.parent = parent
    o.matrix_parent_inverse.identity()
    o.location = vec(g.get('pos'), (0, 0, 0))
    o.rotation_mode = 'QUATERNION'; o.rotation_quaternion = quat(g.get('quat'))
    o.scale = scale
    return o

def add_body(b, parent, childclass):
    childclass = b.get('childclass') or childclass
    e = bpy.data.objects.new(b.get('name'), None)
    bpy.context.scene.collection.objects.link(e)
    e.parent = parent
    e.location = vec(b.get('pos'), (0, 0, 0))
    e.rotation_mode = 'QUATERNION'; e.rotation_quaternion = quat(b.get('quat'))
    j = b.find('joint')
    if j is not None:
        inherited = default_for(j.get('class') or childclass, 'joint')
        e['joint'] = j.get('name')
        e['axis'] = [float(x) for x in (j.get('axis') or inherited.get('axis') or '0 0 1').split()]
        e['slide'] = (j.get('type') or inherited.get('type') or 'hinge') == 'slide'
    parts = {}
    for g in b.findall('geom'):
        if g.get('mesh') and g.get('class') != 'collision' and g.get('mesh') not in SKIP \
           and (g.get('class') == 'visual' or default_for(g.get('class'), 'geom').get('group') == '2'):
            o = add_geom(g, e)
            parts.setdefault(o.data.materials[0].name, []).append(o)
    # One mesh per material on each link: far fewer things for the page to draw.
    for same in parts.values():
        if len(same) > 1:
            bpy.ops.object.select_all(action='DESELECT')
            for o in same: o.select_set(True)
            bpy.context.view_layer.objects.active = same[0]
            bpy.ops.object.join()
    for c in b.findall('body'):
        add_body(c, e, childclass)

for b in root.find('worldbody').findall('body'):
    add_body(b, None, None)
print('TRIANGLES', tris)
bpy.ops.export_scene.gltf(filepath=out, export_format='GLB', export_extras=True, export_yup=True,
    export_apply=True, export_animations=False, export_cameras=False, export_lights=False,
    export_image_format='AUTO',
    export_draco_mesh_compression_enable=True, export_draco_mesh_compression_level=7,
    export_draco_position_quantization=14, export_draco_normal_quantization=10)
