# L-bracket with mounting holes. Everything adjustable via param().
width = param("width", 40)          # along X
depth = param("depth", 30)          # base plate, along Y
height = param("height", 35)        # wall height, along Z
thick = param("thick", 4)
hole_d = param("hole_d", 5)
fillet_r = param("fillet_r", 3)

base = cq.Workplane("XY").box(width, depth, thick, centered=(True, False, False))
wall = cq.Workplane("XY").box(width, thick, height, centered=(True, False, False))
result = base.union(wall)
result = result.edges("|X").edges(cq.selectors.BoxSelector((-width, thick - 0.1, thick - 0.1), (width, thick + 0.1, thick + 0.1))).fillet(min(fillet_r, thick - 0.5))

# two holes in the base plate, two in the wall
result = (result.cut(cq.Workplane("XY").pushPoints([(-width / 4, depth * 0.65), (width / 4, depth * 0.65)]).circle(hole_d / 2).extrude(thick)))
result = (result.cut(cq.Workplane("XZ").workplane(offset=-thick).pushPoints([(-width / 4, height * 0.65), (width / 4, height * 0.65)]).circle(hole_d / 2).extrude(thick)))
