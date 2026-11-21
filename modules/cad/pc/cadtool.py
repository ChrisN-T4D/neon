"""cadtool: build a CadQuery part script and report on it as JSON (made for a text-only agent).

Usage (always prints exactly one JSON object on stdout):
  cadtool.py build   <part> [--set name=value ...] [--no-preview]
  cadtool.py params  <part>            list the param("name", default) calls the script makes
  cadtool.py list                      list part scripts and what was last built

<part> is a name (parts/<name>.py) or a path to a .py file.
A part script must leave its finished shape in a variable called `result` (Workplane, Shape or Assembly).
Inside the script, `param("width", 40)` returns the default, or the --set override, so numbers are
adjustable without editing code. `cq` is already imported.

Outputs go to out/<name>/: model.stl, model.step, preview.png (3 views), report.json.
"""
import json, math, os, re, sys, traceback, io, contextlib

ROOT = os.path.dirname(os.path.abspath(__file__))
PARTS = os.path.join(ROOT, "parts")
OUT = os.path.join(ROOT, "out")


def emit(obj, code=0):
    sys.stdout.write(json.dumps(obj, separators=(",", ":"), default=str) + "\n")
    sys.exit(code)


def resolve(part):
    if part.endswith(".py") and os.path.isfile(part):
        return os.path.abspath(part), os.path.splitext(os.path.basename(part))[0]
    if not re.fullmatch(r"[A-Za-z0-9_\-]{1,60}", part):
        emit({"ok": False, "error": "part must be a simple name (letters, digits, - _) or a path to a .py file"}, 2)
    p = os.path.join(PARTS, part + ".py")
    if not os.path.isfile(p):
        emit({"ok": False, "error": f"no part script {p}. Write it with write_file first."}, 2)
    return p, part


def coerce(v):
    for f in (int, float):
        try:
            return f(v)
        except ValueError:
            pass
    return {"true": True, "false": False}.get(v.lower(), v)


def run_script(path, overrides):
    import cadquery as cq
    seen = {}

    def param(name, default):
        val = overrides.get(name, default)
        seen[name] = {"default": default, "value": val}
        return val

    g = {"__name__": "__part__", "__file__": path, "cq": cq, "param": param, "math": math}
    src = open(path, encoding="utf-8").read()
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        exec(compile(src, path, "exec"), g)
    if "result" not in g:
        raise RuntimeError("the script did not define `result` (the finished shape)")
    return g["result"], seen, buf.getvalue()


def to_shape(res):
    import cadquery as cq
    if isinstance(res, cq.Workplane):
        vals = res.vals()
        if len(vals) == 1:
            return vals[0]
        return cq.Compound.makeCompound([v for v in vals if isinstance(v, cq.Shape)])
    if isinstance(res, cq.Assembly):
        return res.toCompound()
    if isinstance(res, cq.Shape):
        return res
    raise RuntimeError(f"`result` must be a Workplane, Shape or Assembly, not {type(res).__name__}")


def r(x, n=3):
    return round(float(x), n)


def report(shape):
    bb = shape.BoundingBox()
    solids = shape.Solids()
    # holes/bosses: full cylindrical faces, grouped by (radius, axis direction)
    cyl = {}
    for f in shape.Faces():
        if f.geomType() == "CYLINDER":
            try:
                c = f.Center()
                rad = f._geomAdaptor().Cylinder().Radius()
                ax = f._geomAdaptor().Cylinder().Axis().Direction()
                key = (r(rad, 2), tuple(abs(r(v, 1)) for v in (ax.X(), ax.Y(), ax.Z())))
                cyl.setdefault(key, []).append([r(c.x, 2), r(c.y, 2), r(c.z, 2)])
            except Exception:
                pass
    cylinders = [{"radius": k[0], "diameter": r(k[0] * 2, 2), "axis": list(k[1]), "count": len(v), "centers": v[:8]} for k, v in sorted(cyl.items())]
    com = shape.Center()
    return {
        "valid": bool(shape.isValid()),
        "solids": len(solids),
        "faces": len(shape.Faces()),
        "edges": len(shape.Edges()),
        "volume_mm3": r(shape.Volume(), 2),
        "surface_area_mm2": r(shape.Area(), 2),
        "bbox_mm": {"x": [r(bb.xmin), r(bb.xmax)], "y": [r(bb.ymin), r(bb.ymax)], "z": [r(bb.zmin), r(bb.zmax)],
                     "size": [r(bb.xlen), r(bb.ylen), r(bb.zlen)]},
        "center_of_mass": [r(com.x), r(com.y), r(com.z)],
        "cylindrical_faces": cylinders,
        "note": "volume/area in mm units; assumes the model was drawn in mm. cylindrical_faces lists holes AND round bosses.",
    }


def preview(shape, path):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from mpl_toolkits.mplot3d.art3d import Poly3DCollection
    verts, tris = shape.tessellate(0.2, 0.3)
    pts = [(v.x, v.y, v.z) for v in verts]
    polys = [[pts[i] for i in t] for t in tris]
    import numpy as np
    P = np.array([[pts[i] for i in t] for t in tris], dtype=float)
    nrm = np.cross(P[:, 1] - P[:, 0], P[:, 2] - P[:, 0]); ln = np.linalg.norm(nrm, axis=1, keepdims=True); nrm = nrm / np.where(ln == 0, 1, ln)
    light = np.array([0.4, -0.5, 0.75]); light /= np.linalg.norm(light)
    shade = 0.3 + 0.7 * np.abs(nrm @ light)
    cols = [(0.45 * s + 0.1, 0.6 * s + 0.1, 0.9 * s) for s in shade]
    bb = shape.BoundingBox()
    mid = ((bb.xmin + bb.xmax) / 2, (bb.ymin + bb.ymax) / 2, (bb.zmin + bb.zmax) / 2)
    half = max(bb.xlen, bb.ylen, bb.zlen) / 2 or 1
    fig = plt.figure(figsize=(11, 3.7), dpi=90)
    for i, (el, az, title) in enumerate([(25, -60, "iso"), (90, -90, "top"), (0, -90, "front")]):
        ax = fig.add_subplot(1, 3, i + 1, projection="3d")
        pc = Poly3DCollection(polys, facecolors=cols, edgecolor="none", linewidths=0)
        ax.add_collection3d(pc)
        ax.set_xlim(mid[0] - half, mid[0] + half); ax.set_ylim(mid[1] - half, mid[1] + half); ax.set_zlim(mid[2] - half, mid[2] + half)
        ax.set_box_aspect((1, 1, 1)); ax.view_init(elev=el, azim=az); ax.set_title(title, fontsize=9)
        ax.tick_params(labelsize=6)
    fig.tight_layout(); fig.savefig(path); plt.close(fig)


def cmd_build(args):
    import cadquery as cq
    part = args[0] if args else emit({"ok": False, "error": "usage: build <part> [--set k=v ...]"}, 2)
    overrides, want_preview, i = {}, True, 1
    while i < len(args):
        if args[i] == "--set" and i + 1 < len(args) and "=" in args[i + 1]:
            k, v = args[i + 1].split("=", 1); overrides[k] = coerce(v); i += 2
        elif args[i] == "--no-preview":
            want_preview = False; i += 1
        else:
            emit({"ok": False, "error": f"unknown argument {args[i]!r}"}, 2)
    path, name = resolve(part)
    out = os.path.join(OUT, name); os.makedirs(out, exist_ok=True)
    try:
        res, seen, printed = run_script(path, overrides)
        shape = to_shape(res)
        rep = report(shape)
    except Exception as e:
        tb = traceback.format_exc().splitlines()
        # keep only the frames inside the part script plus the final error line
        keep = [l for l in tb if "__part__" in l or path in l][-6:] + [tb[-1]]
        emit({"ok": False, "stage": "build", "error": str(e)[:400], "traceback_tail": keep}, 1)
    files = {}
    try:
        cq.exporters.export(shape, os.path.join(out, "model.stl"), tolerance=0.05, angularTolerance=0.1); files["stl"] = os.path.join(out, "model.stl")
        cq.exporters.export(shape, os.path.join(out, "model.step")); files["step"] = os.path.join(out, "model.step")
    except Exception as e:
        files["export_error"] = str(e)[:200]
    if want_preview:
        try:
            preview(shape, os.path.join(out, "preview.png")); files["preview_png"] = os.path.join(out, "preview.png")
        except Exception as e:
            files["preview_error"] = str(e)[:200]
    full = {"ok": True, "part": name, "script": path, "params_used": seen, "report": rep, "files": files, "script_output": printed[-1500:]}
    json.dump(full, open(os.path.join(out, "report.json"), "w"), indent=1, default=str)
    warnings = []
    if not rep["valid"]: warnings.append("shape failed validity check")
    if rep["solids"] > 1: warnings.append(f"{rep['solids']} separate solids (parts not joined?)")
    if rep["volume_mm3"] <= 0: warnings.append("zero or negative volume")
    full["warnings"] = warnings
    emit(full)


def cmd_params(args):
    path, name = resolve(args[0] if args else emit({"ok": False, "error": "usage: params <part>"}, 2))
    try:
        _, seen, _ = run_script(path, {})
    except Exception as e:
        emit({"ok": False, "error": str(e)[:400]}, 1)
    emit({"ok": True, "part": name, "params": seen})


def cmd_list(_):
    os.makedirs(PARTS, exist_ok=True)
    rows = []
    for f in sorted(os.listdir(PARTS)):
        if f.endswith(".py"):
            n = f[:-3]; rp = os.path.join(OUT, n, "report.json"); last = None
            if os.path.isfile(rp):
                try:
                    d = json.load(open(rp)); last = {"bbox_size": d["report"]["bbox_mm"]["size"], "volume_mm3": d["report"]["volume_mm3"], "valid": d["report"]["valid"]}
                except Exception:
                    pass
            rows.append({"part": n, "last_build": last})
    emit({"ok": True, "parts": rows, "parts_dir": PARTS})


if __name__ == "__main__":
    a = sys.argv[1:]
    cmds = {"build": cmd_build, "params": cmd_params, "list": cmd_list}
    if not a or a[0] not in cmds:
        emit({"ok": False, "error": "commands: build | params | list", "doc": __doc__}, 2)
    cmds[a[0]](a[1:])
