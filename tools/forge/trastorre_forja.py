"""
La Trastorre en Blender: la grúa, los rellanos, los brazos que sujetan cada trasto y lo que no hay en
las bibliotecas (tostadora, ventilador, lápices, cuadros, chimenea, tren…). Los demás trastos los pone
tools/models/trastos/prepare.mjs. Todo sale del plano de trastorre.py; aquí no se decide dónde va nada.

Coordenadas: las del lugar respecto al eje de la grúa y a la altura del escenario (X este, Y arriba, Z
sur); `B()` las pasa a las de Blender (Z arriba, el frente hacia −Y).
"""
from __future__ import annotations

import math

import bmesh
from mathutils import Matrix, Vector

from kit import Part, finish, mat
from trastorre import AX, AZ, DECK, FAN_ROD, GATE, INFO, POLE, JIB, MAST, MAT_H, MAT_L, MAT_W, SIGN_H, SIGN_W, SIGN_Z, STAGE, STAGE_COLOR, Plan, plan, polar, rot, signs
from trastos import TRASTOS

_PLAN: Plan | None = None


def the_plan() -> Plan:
    global _PLAN
    if _PLAN is None:
        _PLAN = plan()
    return _PLAN


STEEL = "#e2a21d"          # el amarillo de las grúas
DARK = "#3a3f49"
WOOD = ["#c79a62", "#b48450"]


def B(x: float, y: float, z: float) -> Vector:
    return Vector((x, -z, y))


# --------------------------------------------------------------------------------------
# Piezas sueltas
# --------------------------------------------------------------------------------------

def bar(p: Part, a, b, w: float, h: float, m, up=(0.0, 0.0, 1.0), caps: bool = True) -> None:
    """Una viga de sección w × h entre dos puntos (de Blender)."""
    a, b = Vector(a), Vector(b)
    d = (b - a).normalized()
    u = Vector(up)
    if abs(d.dot(u)) > 0.95:
        u = Vector((1.0, 0.0, 0.0))
    s = d.cross(u).normalized() * (w / 2)
    t = s.cross(d).normalized() * (h / 2)
    bm, mi = p.bm, p._mi(m)
    ra = [bm.verts.new(a + q) for q in (-s - t, s - t, s + t, -s + t)]
    rb = [bm.verts.new(b + q) for q in (-s - t, s - t, s + t, -s + t)]
    for i in range(4):
        j = (i + 1) % 4
        f = bm.faces.new((ra[i], ra[j], rb[j], rb[i]))
        f.material_index = mi
    if caps:
        for vs in (list(reversed(ra)), rb):
            bm.faces.new(vs).material_index = mi


def at(p: Part, q: Part, x: float, y: float, z: float, yaw: float = 0.0) -> None:
    """Pone una pieza (modelada con su frente hacia −Y) en un sitio del lugar."""
    p.merge(q, Matrix.Translation(B(x, y, z)) @ Matrix.Rotation(math.radians(yaw), 4, "Z"))
    q.bm.free()


def box(p: Part, w: float, h: float, d: float, m, z0: float = 0.0, x: float = 0.0, y: float = 0.0, skip=()) -> None:
    """Una caja de w × h × d (ancho, alto, fondo) con su base en z0 y centrada en (x, y)."""
    p.box((x - w / 2, y - d / 2, z0), (x + w / 2, y + d / 2, z0 + h), m, skip)


def obj(p: Part, smooth: float = 32):
    ob = p.to_object()
    finish(ob, smooth_angle=smooth)
    return ob


# --------------------------------------------------------------------------------------
# La grúa
# --------------------------------------------------------------------------------------

def tramo(detail: int):
    """Cuarenta metros de mástil: cuatro montantes y la celosía. Cinco, uno encima de otro."""
    p = Part("trastorre_tramo")
    steel = mat("oxido", STEEL)
    h = MAST - 0.14
    n = 16 if detail else 8
    dh = STAGE / n
    for sx, sy in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
        bar(p, (sx * h, sy * h, 0), (sx * h, sy * h, STAGE), 0.26, 0.26, steel, up=(0, 1, 0), caps=False)
    c = [(-h, -h), (h, -h), (h, h), (-h, h)]
    for k in range(n):
        z0, z1 = k * dh, (k + 1) * dh
        for i in range(4):
            a, b = c[i], c[(i + 1) % 4]
            if (k + i) % 2:
                a, b = b, a
            bar(p, (*a, z0), (*b, z1), 0.09, 0.09, steel, caps=False)
            if detail or k % 2 == 0:
                bar(p, (*c[i], z0 + 0.05), (*c[(i + 1) % 4], z0 + 0.05), 0.11, 0.11, steel, caps=False)
    return obj(p, 20)


def pluma(detail: int):
    """La pluma y el contrapeso, la cabina y el rótulo que cuelga: lo que se ve desde la entrada del distrito. Origen: el eje, a JIB_Y."""
    p = Part("trastorre_pluma")
    steel, dark, wire = mat("oxido", STEEL), mat("metal", DARK), mat("metal", "#20242b")
    block = mat("hormigon", "#b9b6ae")
    glass = mat("ventana", "#a9c4d6")
    red = mat("neon", "#ff3b30")
    # Hacia el sur (la entrada), en triángulo; hacia el norte, el contrapeso.
    def truss(z0: float, z1: float, n: int, w: float, hh: float, w1: float, h1: float) -> None:
        def ring(t: float):
            z, a, b = z0 + (z1 - z0) * t, w + (w1 - w) * t, hh + (h1 - hh) * t
            return [B(-a, 0, z), B(a, 0, z), B(0, b, z)]
        for k in range(n):
            q0, q1 = ring(k / n), ring((k + 1) / n)
            for i in range(3):
                bar(p, q0[i], q1[i], 0.15, 0.15, steel, caps=False)
                if detail or k % 2 == 0:
                    bar(p, q0[i], q1[(i + 1) % 3], 0.07, 0.07, steel, caps=False)
                    bar(p, q0[i], q0[(i + 1) % 3], 0.07, 0.07, steel, caps=False)
    truss(MAST - 0.1, JIB, 14 if detail else 8, 0.62, 1.5, 0.34, 0.7)
    truss(-MAST + 0.1, -10.6, 5 if detail else 3, 0.62, 1.5, 0.62, 1.5)
    for k in range(3):
        box(p, 1.7, 2.3, 0.9, block, z0=-1.3, y=8.1 + 0.98 * k)
    # La cabina, colgada a un lado.
    q = Part("cabina")
    box(q, 1.5, 0.25, 2.0, dark)
    box(q, 1.5, 1.75, 2.0, glass, z0=0.25)
    box(q, 1.6, 0.2, 2.1, steel, z0=2.0)
    for sx in (-1, 1):
        for sy in (-1, 1):
            box(q, 0.1, 1.8, 0.1, steel, z0=0.22, x=sx * 0.74, y=sy * 0.99)
    at(p, q, 2.0, -2.4, 1.6)
    # Las luces rojas de altura.
    for z in (JIB - 0.2, -10.4):
        p.sphere(B(0, 0.95 if z > 0 else 1.75, z), 0.2, red, subdiv=1)
    # El rótulo: un marco colgado de la pluma (las letras las pone el lugar, label@1).
    zc = SIGN_Z
    for sx in (-1, 1):
        bar(p, B(sx * 4.6, -2.2, zc), B(sx * 0.4, 0, zc), 0.05, 0.05, wire, caps=False)
        bar(p, B(sx * SIGN_W / 2, -2.2, zc), B(sx * SIGN_W / 2, -2.2 - SIGN_H, zc), 0.16, 0.16, dark, up=(0, 1, 0))
    for y in (-2.2, -2.2 - SIGN_H):
        bar(p, B(-SIGN_W / 2 - 0.08, y, zc), B(SIGN_W / 2 + 0.08, y, zc), 0.16, 0.16, dark)
    box_sign = mat("chapa", "#1c212b")
    p.box((-SIGN_W / 2, -zc - 0.05, -2.2 - SIGN_H), (SIGN_W / 2, -zc + 0.05, -2.2), box_sign)
    return obj(p, 25)


def sign_plate(p: Part, g: dict, y0: float, color: str) -> None:
    """La placa de un cartel (trastorre.py → signs): oscura, con su filo, detrás del texto; y con qué se sujeta."""
    w, h = g["plate"]
    back, edge, steel = mat("metal", "#2b2f38"), mat("neon", color), mat("metal", DARK)
    x, y, z = g["p"][0] - AX, g["p"][1] - y0, g["p"][2] - AZ
    q = Part("placa")
    q.box((-w / 2, 0.05, -h / 2), (w / 2, 0.11, h / 2), back)
    for s in (-1, 1):
        q.box((-w / 2 - 0.04, 0.04, s * h / 2 - 0.03), (w / 2 + 0.04, 0.12, s * h / 2 + 0.03), edge)
    if g["mount"] == "post":
        # De pie en el suelo del rellano.
        q.box((-0.05, 0.11, -(g["p"][1] - STAGE * g["stage"])), (0.05, 0.19, h / 2 - 0.1), steel)
    at(p, q, x, y, z, g["yaw"])
    if g["mount"] == "arm":
        # En la punta de una barra que sale de la grúa.
        a, r = polar_of(g["p"][0], g["p"][2])
        s, c = math.sin(math.radians(a)), math.cos(math.radians(a))
        bar(p, B(s * (MAST - 0.1), y - 0.12, c * (MAST - 0.1)), B(s * (r + 0.05), y - 0.12, c * (r + 0.05)), 0.07, 0.07, steel)


def info_board(p: Part) -> None:
    """El tablón de abajo: qué es esto y cómo va el montacargas (los textos los pone el cliente delante)."""
    w, h, y0 = INFO["w"], INFO["h"], INFO["y0"]
    back, edge, steel = mat("metal", "#2b2f38"), mat("neon", STAGE_COLOR[2]), mat("metal", DARK)
    q = Part("tablon")
    q.box((-w / 2, 0.06, y0), (w / 2, 0.18, y0 + h), back)
    q.box((-w / 2 - 0.05, 0.04, y0 + h - 0.02), (w / 2 + 0.05, 0.2, y0 + h + 0.07), edge)
    q.box((-w / 2 - 0.05, 0.04, y0 - 0.07), (w / 2 + 0.05, 0.2, y0 + 0.02), edge)
    q.box((-w / 2 + 0.4, 0.045, 2.32), (w / 2 - 0.4, 0.065, 2.35), edge)
    for s in (-1, 0, 1):
        q.box((s * (w / 2 - 0.5) - 0.08, 0.18, 0.0), (s * (w / 2 - 0.5) + 0.08, 0.3, y0 + h - 0.4), steel)
    at(p, q, INFO["p"][0] - AX, 0.0, INFO["p"][1] - AZ, INFO["yaw"])


def base(detail: int):
    """Al pie: la zapata de la grúa, los colchones, el tablón y la mudanza esparcida."""
    p = Part("trastorre_base")
    pl = the_plan()
    con, steel = mat("hormigon", "#aaa79f"), mat("oxido", STEEL)
    box(p, 4.6, 0.5, 4.6, con)
    box(p, 3.2, 0.35, 3.2, con, z0=0.5)
    for sx in (-1, 1):
        for sy in (-1, 1):
            box(p, 0.55, 0.12, 0.55, steel, z0=0.85, x=sx * (MAST - 0.14), y=sy * (MAST - 0.14))
    fabric = [mat("tela", "#e9e4d8"), mat("tela", "#f0ebe0")]
    stripes = [mat("tela", c) for c in ("#5b86c7", "#c75b6a", "#5bb08a")]
    pallet = mat("madera", "#a98456")
    for k, m in enumerate(pl.mats):
        q = Part("colchon")
        mattress(q, fabric[k % 2], stripes[k % 3], detail)
        at(p, q, m["x"] - AX, 0.0, m["z"] - AZ, m["yaw"])
    # Palés apilados junto a la zapata.
    for a, r, n in ((166, 5.2, 4), (262, 5.4, 2)):
        x, z = polar(a, r)
        for j in range(n):
            q = Part("pale")
            for i in range(5):
                box(q, 1.2, 0.03, 0.16, pallet, z0=0.12, y=-0.46 + 0.23 * i)
            for i in (-1, 0, 1):
                box(q, 0.1, 0.12, 1.0, pallet, x=i * 0.5)
            at(p, q, x - AX, 0.16 * j, z - AZ, a + 7 * j)
    info_board(p)
    return obj(p)


def puerta(detail: int):
    """
    La puerta de la entrada del distrito (trastorre.py → GATE): un marco de grúa con su placa alrededor del
    velo y, al lado, un cubo y un libro enormes, para que se vea de qué va. Su frente mira a −Y.
    """
    p = Part("trastorre_puerta")
    steel, dark, back, edge = mat("oxido", STEEL), mat("metal", DARK), mat("metal", "#2b2f38"), mat("neon", STAGE_COLOR[2])
    (w, h), yc, x0, d = GATE["plate"], GATE["plate_y"], GATE["post"], 0.3
    top = yc - h / 2 + 0.04
    # Los postes, de celosía como la grúa, hasta la placa.
    n = 9 if detail else 5
    for s in (-1, 1):
        c = [(s * x0 + a, d + b) for a, b in ((-0.16, -0.16), (0.16, -0.16), (0.16, 0.16), (-0.16, 0.16))]
        for q in c:
            bar(p, (*q, 0.08), (*q, top), 0.07, 0.07, steel, up=(0, 1, 0))
        for k in range(n):
            z0, z1 = 0.1 + (top - 0.2) * k / n, 0.1 + (top - 0.2) * (k + 1) / n
            for i in range(4):
                a, b = c[i], c[(i + 1) % 4]
                if (k + i) % 2:
                    a, b = b, a
                bar(p, (*a, z0), (*b, z1), 0.035, 0.035, steel, caps=False)
        box(p, 0.6, 0.08, 0.6, dark, x=s * x0, y=d)
        # Un filo de luz por dentro, hasta la placa.
        x1 = s * (x0 - 0.22)
        p.box((min(x1, x1 - s * 0.035), d - 0.2, 0.08), (max(x1, x1 - s * 0.035), d - 0.13, yc - h / 2), edge)
    # El dintel y la placa del rótulo, por delante.
    for z in (2.94, 3.2):
        bar(p, (-x0, d, z), (x0, d, z), 0.09, 0.09, steel)
    p.box((-w / 2, 0.16, yc - h / 2), (w / 2, 0.24, yc + h / 2), back)
    for z in (yc - h / 2, yc + h / 2):
        p.box((-w / 2 - 0.04, 0.14, z - 0.03), (w / 2 + 0.04, 0.26, z + 0.03), edge)
    # Los trastos, donde dice el plano (que es también lo que se pisa).
    (cube, _, turn), (tome, _, twist) = GATE["boxes"][3:]
    q = Part("cubo")
    shape_block(q, detail, 0)
    at(p, q, cube[0], 0.0, cube[2], turn)
    q = Part("libro")
    book_part(q, 1)
    at(p, q, *tome, twist)
    return obj(p, 25)


def mattress(q: Part, cloth, stripe, detail: int) -> None:
    """Un colchón a rayas, con los cantos gordos: MAT_L × MAT_W × MAT_H."""
    prof = [(0.0, 0.05), (0.05, 0.0)] if not detail else [(0.0, 0.14), (0.04, 0.05), (0.14, 0.0)]
    L, W, H = MAT_L / 2, MAT_W / 2, MAT_H
    rings = []
    for d, z in prof:
        rings.append((L - d, W - d, z))
    for d, z in reversed(prof):
        rings.append((L - d, W - d, H - z))
    n = 9
    bm = q.bm
    ms = [q._mi(cloth), q._mi(stripe)]
    # Por franjas a lo largo: tela y raya.
    xs = [-1 + 2 * i / n for i in range(n + 1)]
    for i in range(n):
        x0, x1 = xs[i], xs[i + 1]
        mi = ms[i % 2]
        for (l0, w0, z0), (l1, w1, z1) in zip(rings, rings[1:]):
            for s in (-1, 1):
                vs = [(x0 * l0, s * w0, z0), (x1 * l0, s * w0, z0), (x1 * l1, s * w1, z1), (x0 * l1, s * w1, z1)]
                f = bm.faces.new([bm.verts.new(v) for v in (vs if s < 0 else reversed(vs))])
                f.material_index = mi
        l, w, z = rings[-1]
        bm.faces.new([bm.verts.new(v) for v in ((x0 * l, -w, z), (x1 * l, -w, z), (x1 * l, w, z), (x0 * l, w, z))]).material_index = mi
    for s, mi in ((-1, ms[0]), (1, ms[(n - 1) % 2])):
        for (l0, w0, z0), (l1, w1, z1) in zip(rings, rings[1:]):
            vs = [(s * l0, w0, z0), (s * l0, -w0, z0), (s * l1, -w1, z1), (s * l1, w1, z1)]
            f = bm.faces.new([bm.verts.new(v) for v in (vs if s < 0 else reversed(vs))])
            f.material_index = mi


# --------------------------------------------------------------------------------------
# Un escenario: su rellano, los brazos y lo que se forja
# --------------------------------------------------------------------------------------

def octagon(p: Part, r: float, z0: float, z1: float, m, top=True) -> None:
    """Un octógono de `r` del centro al borde, entre dos alturas."""
    c = r / math.cos(math.pi / 8)
    pts = [(c * math.cos(math.pi / 8 + k * math.pi / 4), c * math.sin(math.pi / 8 + k * math.pi / 4)) for k in range(8)]
    bm, mi = p.bm, p._mi(m)
    lo = [bm.verts.new((x, y, z0)) for x, y in pts]
    hi = [bm.verts.new((x, y, z1)) for x, y in pts]
    for i in range(8):
        j = (i + 1) % 8
        bm.faces.new((lo[i], lo[j], hi[j], hi[i])).material_index = mi
    if top:
        bm.faces.new(hi).material_index = mi
        bm.faces.new(list(reversed(lo))).material_index = mi


def deck(p: Part, y: float, color: str, detail: int) -> None:
    """Un rellano: entablado de ocho lados con su canto de acero y un filo de neón del color del escenario."""
    steel, dark = mat("oxido", STEEL), mat("metal", DARK)
    neon = mat("neon", color)
    top = Part("rellano")
    # Las tablas, a lo largo de X, recortadas al octógono; tres tonos.
    n = 14 if detail else 7
    w = 2 * DECK / n
    t = DECK * math.tan(math.pi / 8)
    def half(v: float) -> float:
        """Medio ancho del octógono a la distancia v del centro."""
        return DECK if abs(v) <= t else DECK - (abs(v) - t)
    for i in range(n):
        a, b = -DECK + i * w + 0.012, -DECK + (i + 1) * w - 0.012
        m = mat("madera", WOOD[i % 2])
        ha, hb = half(a) - 0.06, half(b) - 0.06
        bm, mi = top.bm, top._mi(m)
        lo = [bm.verts.new(v) for v in ((-ha, a, -0.09), (ha, a, -0.09), (hb, b, -0.09), (-hb, b, -0.09))]
        hi = [bm.verts.new(v) for v in ((-ha, a, 0.0), (ha, a, 0.0), (hb, b, 0.0), (-hb, b, 0.0))]
        bm.faces.new(hi).material_index = mi
        bm.faces.new(list(reversed(lo))).material_index = mi
        if detail:
            for k in range(4):
                j = (k + 1) % 4
                bm.faces.new((lo[k], lo[j], hi[j], hi[k])).material_index = mi
    # El canto y las vigas de debajo.
    c = DECK / math.cos(math.pi / 8)
    ring = [Vector((c * math.cos(math.pi / 8 + k * math.pi / 4), c * math.sin(math.pi / 8 + k * math.pi / 4), 0)) for k in range(8)]
    for k in range(8):
        a, b = ring[k], ring[(k + 1) % 8]
        dn = Vector((0, 0, -0.2))
        bar(top, a + dn, b + dn, 0.12, 0.34, steel, caps=False)
        out = (a + b).normalized() * 0.09
        bar(top, a + dn + out, b + dn + out, 0.05, 0.05, neon, caps=False)
        bar(top, (a * 0.24) + dn, a + dn, 0.1, 0.16, dark, caps=False)
        bar(top, (a * 0.24) + Vector((0, 0, -2.0)), a * 0.72 + dn, 0.08, 0.08, dark, caps=False)
    at(p, top, 0, y, 0)


def draw_arm(p: Part, k: dict, y0: float) -> None:
    """Un brazo del plano (trastorre.py → brackets): la viga, su tornapunta y, si aguanta algo ancho, el travesaño."""
    steel, dark = mat("oxido", STEEL), mat("metal", DARK)
    a, r, y, width = k["a"], k["r"], k["y"] - y0, k["width"]
    s, c = math.sin(math.radians(a)), math.cos(math.radians(a))
    P = lambda q, h: B(s * q, h, c * q)
    bar(p, P(MAST - 0.2, y - 0.12), P(r + 0.12, y - 0.12), 0.18, 0.24, steel)
    if k["drop"]:
        bar(p, P(MAST - 0.2, y - 0.2 - k["drop"]), P(MAST + (r - MAST) * 0.58, y - 0.2), 0.1, 0.1, dark, caps=False)
    if width:
        yw = math.radians(k["yaw"])
        ux, uz = math.cos(yw) * width / 2, -math.sin(yw) * width / 2
        bar(p, B(s * r - ux, y - 0.07, c * r - uz), B(s * r + ux, y - 0.07, c * r + uz), 0.2, 0.14, steel)


def garland(p: Part, detail: int) -> None:
    """Una guirnalda de bombillas que sube dando vueltas a la grúa."""
    wire, bulb = mat("metal", DARK), mat("farol", "#ffd9a0")
    turns, r = 4, 1.95
    n = 12 * turns if detail else 8 * turns
    prev = None
    for k in range(n + 1):
        a = 2 * math.pi * turns * k / n
        sag = 0.12 if k % 2 else 0.0
        q = Vector((r * math.cos(a), r * math.sin(a), STAGE * k / n - sag))
        if prev is not None:
            bar(p, prev, q, 0.025, 0.025, wire, caps=False)
        prev = q
        if k % 2 or not detail:
            p.sphere(q - Vector((0, 0, 0.14)), 0.11, bulb, subdiv=1 if detail else 0)


def polar_of(x: float, z: float) -> tuple[float, float]:
    return math.degrees(math.atan2(x - AX, z - AZ)), math.hypot(x - AX, z - AZ)


def escenario(n: int, detail: int):
    """Todo lo forjado de un escenario, quieto. Origen: el eje, a la altura en que empieza."""
    pl = the_plan()
    y0 = STAGE * (n - 1)
    p = Part(f"trastorre_e{n}")
    color = STAGE_COLOR[n - 1]
    for d in pl.decks:
        if d["stage"] == n:
            deck(p, d["y"] - y0, color, detail)
    garland(p, detail)

    for k in pl.arms:
        if k["stage"] == n:
            draw_arm(p, k, y0)
    for it in pl.pieces:
        if it["stage"] == n and it["model"] in FORGED:
            q = Part(it["model"])
            FORGED[it["model"]](q, detail)
            at(p, q, it["x"] - AX, it["y"] - y0, it["z"] - AZ, it["yaw"])

    for w in pl.walls:
        if w["stage"] != n:
            continue
        wall(p, w, y0, detail)

    for m in pl.movers:
        if m["stage"] == n:
            support(p, m, y0, detail)

    for g in signs(pl):
        if g["stage"] == n:
            sign_plate(p, g, y0, color)

    if n == 2:
        # La tortilla que llena la sartén.
        for it in pl.pieces:
            if it["model"] == "pan":
                s = it["scale"]
                egg, crust = mat("cal", "#f2c84b"), mat("cal", "#c98a2e")
                q = Part("tortilla")
                k = 20 if detail else 12
                q.lathe((0, 0, 0), [(0.0001, 0.030), (0.06, 0.031), (0.082, 0.0265), (0.087, 0.018)], egg, segments=k)
                q.lathe((0, 0, 0), [(0.0001, 0.0312), (0.028, 0.0318), (0.05, 0.0312)], crust, segments=k)
                bmesh.ops.scale(q.bm, vec=(s, s, s), verts=q.bm.verts)
                ox, oz = rot(it["yaw"], 0.0, 0.133 * s)
                at(p, q, it["x"] - AX + ox, it["y"] - y0 + 0.018 * s, it["z"] - AZ + oz, it["yaw"])
    if n == 4 and pl.rail:
        rail(p, pl.rail["y"] - y0, pl.rail["r"], detail)
    return obj(p)


def rail(p: Part, y: float, r: float, detail: int) -> None:
    """La vía del tren: dos carriles y sus traviesas, sobre brazos que salen por donde no se pisa."""
    metal, steel = mat("metal", "#9aa3ad"), mat("oxido", STEEL)
    n = 72 if detail else 40
    for d in (-0.55, 0.55):
        p.lathe((0, 0, 0), [(r + d - 0.06, y - 0.02), (r + d - 0.06, y - 0.16), (r + d + 0.06, y - 0.16), (r + d + 0.06, y - 0.02), (r + d - 0.06, y - 0.02)], metal, segments=n, smooth=False)
    m = 72 if detail else 36
    for k in range(m):
        a = 360 * k / m
        s, c = math.sin(math.radians(a)), math.cos(math.radians(a))
        bar(p, B(s * (r - 0.85), y - 0.22, c * (r - 0.85)), B(s * (r + 0.85), y - 0.22, c * (r + 0.85)), 0.24, 0.12, mat("madera", WOOD[k % 2]))
    p.lathe((0, 0, 0), [(r - 0.12, y - 0.28), (r - 0.12, y - 0.6), (r + 0.12, y - 0.6), (r + 0.12, y - 0.28)], steel, segments=n, smooth=False)


def wall(p: Part, w: dict, y0: float, detail: int) -> None:
    """Un cuadro, una valla, un tiro de chimenea o un tablón (sus brazos, en el plano)."""
    L, H, D = w["size"]
    q = Part(w["look"])
    x, y, z = w["x"] - AX, w["y"] - y0, w["z"] - AZ
    look = w["look"]
    if look.startswith("painting"):
        frame_picture(q, L, H, D)
    elif look == "billboard":
        billboard(q, L, H, D, detail)
    elif look == "chimney":
        chimney(q, L, H, D, detail)
    else:
        box(q, L, H, D, mat("madera", WOOD[0]))
    at(p, q, x, y, z, w["yaw"])


def flat(q: Part, pts, y: float, m) -> None:
    """Un polígono en el frente de un cuadro (x, z), mirando a −Y, a la profundidad `y`."""
    area = sum(pts[i][0] * pts[(i + 1) % len(pts)][1] - pts[(i + 1) % len(pts)][0] * pts[i][1] for i in range(len(pts)))
    pts = list(pts) if area > 0 else list(reversed(pts))
    f = q.bm.faces.new([q.bm.verts.new((x, y, z)) for x, z in pts])
    f.material_index = q._mi(m)


def frame_picture(q: Part, L: float, H: float, D: float) -> None:
    """El marco dorado de un cuadro enorme; el dibujo lo pone tools/models/trastos (arte/)."""
    gold, gold2 = mat("oxido", "#d9a637"), mat("oxido", "#a87a22")
    w = 0.42
    f = -D / 2
    # El marco, en dos escalones.
    for d, t, m in ((0.0, w, gold2), (0.14, w - 0.16, gold)):
        o = 0.02 if d else 0.0
        for z0, z1 in ((o, t), (H - t, H - o)):
            q.box((-L / 2 + o, f - 0.02 - d * 0.6, z0), (L / 2 - o, D / 2 if not d else f, z1), m)
        for x0, x1 in ((-L / 2 + o, -L / 2 + t), (L / 2 - t, L / 2 - o)):
            q.box((x0, f - 0.02 - d * 0.6, t), (x1, D / 2 if not d else f, H - t), m)
    q.box((-L / 2 + w - 0.02, f + 0.05, w - 0.02), (L / 2 - w + 0.02, D / 2, H - w + 0.02), mat("madera", "#6b4a2c"))


def billboard(q: Part, L: float, H: float, D: float, detail: int) -> None:
    """La valla de la azotea, con su tubo de luz; el dibujo, en arte/."""
    dark, back = mat("metal", DARK), mat("chapa", "#c9ccd1")
    pink = mat("neon", STAGE_COLOR[4])
    q.box((-L / 2, -D / 2, 0), (L / 2, D / 2, H), back)
    for z0, z1 in ((0, 0.16), (H - 0.16, H)):
        q.box((-L / 2, -D / 2 - 0.06, z0), (L / 2, -D / 2, z1), dark)
    f = -D / 2 - 0.02
    bar(q, (-L / 2 + 0.2, f - 0.06, H - 0.3), (L / 2 - 0.2, f - 0.06, H - 0.3), 0.06, 0.06, pink)


def chimney(q: Part, L: float, H: float, D: float, detail: int) -> None:
    """
    Un tiro de ladrillo con su remate. Por dentro, hueco del todo: subiendo de pared en pared la cámara se
    mete en él, y una tapa a media altura taparía a quien sube.
    """
    brick, cap = mat("azulejo", "#b4553a"), mat("hormigon", "#b9b3a6")
    box(q, L, H - 0.18, D, brick, skip=("+z",))
    # Hiladas que asoman un poco.
    for z in ([0.6, 1.9, 3.2, 4.5] if detail else [1.9, 4.5]):
        course(q, L / 2, D / 2, 0.025, z, z + 0.14, brick)
    box(q, L, 0.18, D, cap, z0=H - 0.18, skip=("-z",))


def course(q: Part, x: float, y: float, out: float, z0: float, z1: float, m) -> None:
    """Una hilada que asoma `out` alrededor de una caja de medio lado (x, y): solo lo que se ve por fuera."""
    a, b = x + out, y + out
    outer, inner = [(-a, -b), (a, -b), (a, b), (-a, b)], [(-x, -y), (x, -y), (x, y), (-x, y)]
    for i in range(4):
        j = (i + 1) % 4
        q.poly([(*outer[i], z0), (*outer[j], z0), (*outer[j], z1), (*outer[i], z1)], m)
        q.poly([(*outer[i], z1), (*outer[j], z1), (*inner[j], z1), (*inner[i], z1)], m)
        q.poly([(*inner[i], z0), (*inner[j], z0), (*outer[j], z0), (*outer[i], z0)], m)


def support(p: Part, m: dict, y0: float, detail: int) -> None:
    """Lo que hay entre su brazo y algo que se mueve: un palo de malabarista, un tubo, unas guías, un émbolo o un carril."""
    metal, dark = mat("metal", "#8f98a3"), mat("metal", DARK)
    name = m["model"]
    x, y, z = m["p"][0] - AX, m["p"][1] - y0, m["p"][2] - AZ
    a, r = polar_of(m["p"][0], m["p"][2])
    mv = m.get("mover") or {}
    if name in ("plate", "clock_wall", "dartboard"):
        bar(p, B(x, y - m.get("pole", POLE), z), B(x, y + 0.02, z), 0.13, 0.13, metal, up=(0, 1, 0), caps=False)
    elif name == "fan":
        bar(p, B(x, y + TRASTOS["fan"].h * m["scale"] - 0.05, z), B(x, y + m["top"] + FAN_ROD, z), 0.16, 0.16, metal, up=(0, 1, 0), caps=False)
    elif name == "drawer":
        for s in (-0.9, 0.9):
            q = Part("guia")
            bar(q, (s, -1.4, 0), (s, r - MAST, 0), 0.14, 0.16, metal)
            at(p, q, x, y - m["half"][1] - 0.1, z, a)
    elif name == "block" or m["id"] == "cubo_b":
        up = mv["to"][1]
        q = Part("camisa")
        q.cylinder((0, 0, -up - 0.3), 0.2, up + 0.2, dark, segments=10 if detail else 6)
        at(p, q, x, y - m["half"][1] - 0.12, z, 0)
    elif m["id"] == "cubo_a":
        to = mv["to"]
        d = math.hypot(to[0], to[2])
        ux, uz = to[0] / d, to[2] / d
        yb = y - m["half"][1] - 0.14
        bar(p, B(x - ux * 0.9, yb, z - uz * 0.9), B(x + to[0] + ux * 0.9, yb, z + to[2] + uz * 0.9), 0.22, 0.16, metal)


# --------------------------------------------------------------------------------------
# Trastos forjados (origen: su centro en planta, en la base; frente hacia −Y)
# --------------------------------------------------------------------------------------

def toaster(q: Part, detail: int) -> None:
    t = TRASTOS["toaster"]
    chrome, black, bread, crust = mat("metal", "#cfd6dd"), mat("pintado", "#2a2d33"), mat("cal", "#e8b873"), mat("cal", "#b8722f")
    red = mat("oxido", "#c0392b")
    w, d, h = t.w, t.d, t.h * 0.86
    # El cuerpo, con los hombros redondos.
    seg = 5 if detail else 3
    r = 0.42
    prof = [(-d / 2, 0.14), (-d / 2, h - r)]
    prof += [(-d / 2 + r - r * math.cos(math.pi / 2 * k / seg), h - r + r * math.sin(math.pi / 2 * k / seg)) for k in range(1, seg + 1)]
    prof += [(d / 2 - r + r * math.sin(math.pi / 2 * k / seg), h - r + r * math.cos(math.pi / 2 * k / seg)) for k in range(0, seg)]
    prof += [(d / 2, h - r), (d / 2, 0.14)]
    q.prism(prof, -w / 2 + 0.12, w / 2 - 0.12, red)
    for s in (-1, 1):
        q.prism([(y * 1.03, z * 1.02 + 0.01) for y, z in prof], s * (w / 2 - 0.12), s * w / 2, chrome)
    box(q, w * 0.94, 0.14, d * 0.9, black)
    # Las ranuras y las tostadas, que son por donde se sale volando.
    for y in (-0.33, 0.33):
        box(q, w * 0.72, 0.03, 0.34, black, z0=h - 0.005, y=y)
        box(q, w * 0.6, t.h - h - 0.02, 0.2, bread, z0=h, y=y)
        box(q, w * 0.6 + 0.04, 0.05, 0.24, crust, z0=t.h - 0.05, y=y)
    # La palanca y el mando.
    box(q, 0.08, 0.5, 0.05, black, z0=0.55, x=w / 2 + 0.02)
    box(q, 0.26, 0.1, 0.34, black, z0=0.98, x=w / 2 + 0.12)
    q.cylinder((w * 0.28, -d / 2 - 0.1, 0.46), 0.17, 0.12, chrome, segments=14 if detail else 8, axis="y")


def boxfan(q: Part, detail: int) -> None:
    """Un ventilador de caja tumbado: sopla hacia arriba."""
    t = TRASTOS["boxfan"]
    white, dark, blade = mat("chapa", "#dfe3e6"), mat("metal", "#39404a"), mat("pintado", "#6fb7d8")
    w, h = t.w, t.h * 0.9
    e = 0.2
    for x0, y0, x1, y1 in ((-w / 2, -w / 2, w / 2, -w / 2 + e), (-w / 2, w / 2 - e, w / 2, w / 2), (-w / 2, -w / 2 + e, -w / 2 + e, w / 2 - e), (w / 2 - e, -w / 2 + e, w / 2, w / 2 - e)):
        q.box((x0, y0, 0), (x1, y1, h), white)
    q.cylinder((0, 0, 0.1), 0.24, h - 0.2, dark, segments=12 if detail else 8)
    for k in range(5):
        a = 2 * math.pi * k / 5
        b = Part("aspa")
        bm = b.bm
        vs = [bm.verts.new(v) for v in ((0.2, -0.14, 0.16), (1.06, -0.32, 0.1), (1.06, 0.3, 0.36), (0.2, 0.14, 0.32))]
        for f in (vs, list(reversed([bm.verts.new(v.co - Vector((0, 0, 0.015))) for v in vs]))):
            bm.faces.new(f).material_index = b._mi(blade)
        q.merge(b, Matrix.Rotation(a, 4, "Z"))
        b.bm.free()
    # La rejilla: aros y radios.
    for r in ((0.4, 0.7, 1.0) if detail else (0.55, 1.0)):
        q.tube([(r * math.cos(2 * math.pi * i / 20), r * math.sin(2 * math.pi * i / 20), h - 0.05) for i in range(20)], 0.018, dark, segments=3, closed=True)
    for k in range(8 if detail else 4):
        a = math.pi * k / (8 if detail else 4)
        c, s = math.cos(a) * 1.22, math.sin(a) * 1.22
        bar(q, (-c, -s, h - 0.03), (c, s, h - 0.03), 0.03, 0.03, dark, caps=False)


def pencil(q: Part, detail: int) -> None:
    """Un lápiz de seis caras: goma, virola, madera y mina."""
    t = TRASTOS["pencil"]
    L, r = t.w, t.h / 2
    paint = [mat("pintado", "#f0b429"), mat("pintado", "#e09a1c")]
    wood, lead, ferr, rub = mat("madera", "#d9b07a"), mat("metal", "#33363c"), mat("metal", "#b9c0c8"), mat("cal", "#e58a94")
    x0 = -L / 2
    c = r
    def hexa(xa: float, xb: float, ra: float, rb: float, ms, cap=False) -> None:
        bm = q.bm
        pa = [bm.verts.new((xa, ra * math.sin(math.pi / 3 * k + math.pi / 6), c + ra * math.cos(math.pi / 3 * k + math.pi / 6))) for k in range(6)]
        pb = [bm.verts.new((xb, rb * math.sin(math.pi / 3 * k + math.pi / 6), c + rb * math.cos(math.pi / 3 * k + math.pi / 6))) for k in range(6)] if rb else None
        tip = bm.verts.new((xb, 0, c)) if not rb else None
        for k in range(6):
            j = (k + 1) % 6
            f = bm.faces.new((pa[j], pa[k], pb[k], pb[j]) if pb else (pa[j], pa[k], tip))
            f.material_index = q._mi(ms[k % len(ms)])
        if cap:
            bm.faces.new(pa).material_index = q._mi(ms[0])
    q.cylinder((x0, 0, c), r * 0.92, 0.38, rub, segments=10 if detail else 6, axis="x")
    q.cylinder((x0 + 0.36, 0, c), r * 0.98, 0.4, ferr, segments=10 if detail else 6, axis="x")
    hexa(x0 + 0.74, L * 0.4 - 0.05, r, r, paint)
    hexa(L * 0.4 - 0.05, L / 2 - 0.16, r, r * 0.28, [wood])
    hexa(L / 2 - 0.16, L / 2, r * 0.28, 0, [lead])


def antenna(q: Part, detail: int) -> None:
    """Una antena de tejado tumbada: un tubo gordo por el que se camina y sus varillas."""
    t = TRASTOS["antenna"]
    L, W, H = t.w, t.d, t.h
    metal, red, dark = mat("metal", "#c3cad2"), mat("oxido", "#d64533"), mat("metal", DARK)
    n = 8
    for k in range(n):
        x0, x1 = -L / 2 + L * k / n, -L / 2 + L * (k + 1) / n
        q.box((x0, -W / 2, 0.02), (x1, W / 2, H), red if k % 2 else metal)
    for k in range(9 if detail else 5):
        m = 9 if detail else 5
        x = -L / 2 + 0.35 + (L - 0.7) * k / (m - 1)
        half = 1.05 - 0.6 * k / (m - 1)
        bar(q, (x, -half, H * 0.4), (x, half, H * 0.4), 0.05, 0.05, metal)
    box(q, 0.5, 0.2, 0.5, dark, z0=-0.18)


def shape_block(q: Part, detail: int, which: int = 3, pole: float = 0.0) -> None:
    """Un cubo de madera de los de construir, con una figura en cada cara. Base en 0."""
    t = TRASTOS["block"]
    s = t.w / 2
    tints = ["#e5533d", "#3d8fe5", "#3dbb7a", "#f2b632"]
    wood, ink = mat("madera", "#e2bd84"), mat("pintado", tints[which % 4])
    b = 0.1
    # La caja, con los cantos matados.
    from mathutils import Euler
    pts = []
    for z, d in ((0, b), (b, 0), (2 * s - b, 0), (2 * s, b)):
        pts.append([(sx * (s - d), sy * (s - d), z) for sx, sy in ((-1, -1), (1, -1), (1, 1), (-1, 1))])
    bm, mi = q.bm, q._mi(wood)
    rings = [[bm.verts.new(v) for v in r] for r in pts]
    for r0, r1 in zip(rings, rings[1:]):
        for i in range(4):
            j = (i + 1) % 4
            bm.faces.new((r0[i], r0[j], r1[j], r1[i])).material_index = mi
    bm.faces.new(rings[-1]).material_index = mi
    bm.faces.new(list(reversed(rings[0]))).material_index = mi
    # Un filo de color en cada cara y su figura en relieve.
    r = s * 0.52
    n = [3, 4, 24 if detail else 12, 10][which % 4]
    if which % 4 == 3:
        fig = [((r if k % 2 == 0 else r * 0.45) * math.sin(2 * math.pi * k / 10), (r if k % 2 == 0 else r * 0.45) * math.cos(2 * math.pi * k / 10)) for k in range(10)]
    else:
        off = math.pi / 4 if n == 4 else 0
        fig = [(r * math.sin(2 * math.pi * k / n + off), r * math.cos(2 * math.pi * k / n + off)) for k in range(n)]
    for face in range(6):
        f = Part("cara")
        w0, w1 = s * 0.86, s * 0.76
        y = -s - 0.012
        for (ax, az, bx, bz) in ((-w0, -w0, w0, -w1), (-w0, w1, w0, w0), (-w0, -w1, -w1, w1), (w1, -w1, w0, w1)):
            flat(f, [(ax, az), (bx, az), (bx, bz), (ax, bz)], y, ink)
        m = f._mi(ink)
        lo = [f.bm.verts.new((x, y, z)) for x, z in fig]
        hi = [f.bm.verts.new((x, y - 0.05, z)) for x, z in fig]
        order = sum(fig[i][0] * fig[(i + 1) % len(fig)][1] - fig[(i + 1) % len(fig)][0] * fig[i][1] for i in range(len(fig))) > 0
        f.bm.faces.new(hi if order else list(reversed(hi))).material_index = m
        for i in range(len(fig)):
            j = (i + 1) % len(fig)
            vs = (lo[i], lo[j], hi[j], hi[i])
            f.bm.faces.new(vs if order else tuple(reversed(vs))).material_index = m
        turn = Euler((0, 0, math.pi / 2 * face)) if face < 4 else Euler((math.pi / 2 * (1 if face == 4 else -1), 0, 0))
        q.merge(f, Matrix.Translation((0, 0, s)) @ turn.to_matrix().to_4x4())
        f.bm.free()
    if pole:
        q.cylinder((0, 0, -pole), 0.12, pole + 0.02, mat("metal", "#c3cad2"), segments=10 if detail else 6)


FORGED = {"toaster": toaster, "boxfan": boxfan, "pencil": pencil, "antenna": antenna, "block": lambda q, d: shape_block(q, d, 3)}


# --------------------------------------------------------------------------------------
# Lo que se mueve (un modelo cada uno; el origen, donde dice trastorre.py)
# --------------------------------------------------------------------------------------

def drawer(detail: int):
    """Un cajón lleno de ropa doblada: por eso se puede pisar."""
    t = TRASTOS["drawer"]
    p = Part("trasto_drawer")
    front, body, knob = mat("persiana", "#7fb0a4"), mat("madera", "#c79a62"), mat("metal", "#d8b25a")
    w, d, h = t.w / 2, t.d / 2, t.h
    z = -h / 2
    p.box((-w, -d, z), (w, -d + 0.16, z + h), front)
    p.box((-w + 0.05, -d + 0.16, z), (-w + 0.17, d, z + h * 0.94), body)
    p.box((w - 0.17, -d + 0.16, z), (w - 0.05, d, z + h * 0.94), body)
    p.box((-w + 0.05, d - 0.12, z), (w - 0.05, d, z + h * 0.94), body)
    p.box((-w + 0.05, -d + 0.16, z), (w - 0.05, d, z + 0.08), body)
    p.box((-w + 0.16, -d - 0.02, z + 0.14), (w - 0.16, -d, z + h - 0.14), front)
    p.sphere((0, -d - 0.13, 0.02), 0.13, knob, subdiv=2 if detail else 1)
    # La ropa: seis montones, a dos alturas.
    cloth = ["#e9e2d0", "#c75b6a", "#5b86c7", "#c75b6a", "#5b86c7", "#e9e2d0"]
    for i in range(3):
        for j in range(2):
            x0, y0 = -w + 0.2 + i * (2 * w - 0.4) / 3, -d + 0.2 + j * (2 * d - 0.36) / 2
            top = h / 2 - (0.02 if (i + j) % 2 else 0.05)
            m = mat("tela", cloth[i * 2 + j])
            p.box((x0 + 0.02, y0 + 0.02, z + 0.08), (x0 + (2 * w - 0.4) / 3 - 0.02, y0 + (2 * d - 0.36) / 2 - 0.02, top), m, skip=("-z",))
    return obj(p)


def book_part(p: Part, k: int) -> None:
    """Un libro cerrado, tumbado y centrado en su origen."""
    t = TRASTOS["book"]
    cover = mat("tela", ["#a63d40", "#2f5d8a", "#3f7d57"][k % 3])
    page, gold = mat("cal", "#efe6cf"), mat("metal", "#d8b25a")
    w, d, h = t.w / 2, t.d / 2, t.h / 2
    p.box((-w, -d, h - 0.045), (w, d, h), cover)
    p.box((-w, -d, -h), (w, d, -h + 0.045), cover)
    p.box((-w, d - 0.06, -h + 0.045), (w, d, h - 0.045), cover, skip=("+z", "-z"))
    p.box((-w + 0.07, -d + 0.07, -h + 0.045), (w - 0.07, d - 0.06, h - 0.045), page, skip=("+z", "-z"))
    # El dibujo de la tapa: un marco y un rombo.
    z = h + 0.004
    for x0, y0, x1, y1 in ((-w + 0.14, -d + 0.14, w - 0.14, -d + 0.18), (-w + 0.14, d - 0.18, w - 0.14, d - 0.14), (-w + 0.14, -d + 0.18, -w + 0.18, d - 0.18), (w - 0.18, -d + 0.18, w - 0.14, d - 0.18)):
        p.poly([(x0, y0, z), (x1, y0, z), (x1, y1, z), (x0, y1, z)], gold)
    p.poly([(-0.34, 0, z), (0, -0.34, z), (0.34, 0, z), (0, 0.34, z)], gold)
    for x in (-w + 0.4, w - 0.4):
        p.box((x - 0.05, d, -h + 0.02), (x + 0.05, d + 0.012, h - 0.02), gold)


def book(detail: int, k: int):
    p = Part(f"trasto_book_{k}")
    book_part(p, k)
    return obj(p)


def block_mover(detail: int, k: int):
    p = Part(f"trasto_block_{k}")
    q = Part("b")
    shape_block(q, detail, k, pole=3.1)
    p.merge(q, Matrix.Translation((0, 0, -TRASTOS["block"].h / 2)))
    q.bm.free()
    return obj(p)


def domino(detail: int):
    """Una ficha de dominó tumbada: el cinco y el cuatro."""
    t = TRASTOS["domino"]
    p = Part("trasto_domino")
    ivory, ink, brass = mat("azulejo", "#f3ecd9"), mat("pintado", "#23262d"), mat("metal", "#d8b25a")
    w, d, h = t.w / 2, t.d / 2, t.h / 2
    p.box((-w + 0.03, -d + 0.03, 0.02), (w - 0.03, d - 0.03, h), ivory)
    p.box((-w, -d, -h), (w, d, 0.02), mat("azulejo", "#2b2f38"))
    z = h + 0.004
    p.poly([(-0.02, -d + 0.1, z), (0.02, -d + 0.1, z), (0.02, d - 0.1, z), (-0.02, d - 0.1, z)], ink)
    p.cylinder((0, 0, h), 0.055, 0.02, brass, segments=8, caps=(False, True))
    pips = [(-w / 2 + a * 0.24, b * 0.27) for a, b in ((-1, -1), (1, -1), (0, 0), (-1, 1), (1, 1))] + [(w / 2 + a * 0.24, b * 0.27) for a, b in ((-1, -1), (1, -1), (-1, 1), (1, 1))]
    n = 12 if detail else 7
    for x, y in pips:
        p.poly([(x + 0.085 * math.cos(2 * math.pi * i / n), y + 0.085 * math.sin(2 * math.pi * i / n), z) for i in range(n)], ink)
    return obj(p)


def wheels(p: Part, xs, y: float, r: float, z: float, detail: int) -> None:
    wood, hub = mat("pintado", "#23262d"), mat("madera", "#e2c490")
    n = 16 if detail else 9
    for x in xs:
        for s in (-1, 1):
            p.cylinder((x, y * s - (0.09 if s < 0 else 0.0), z), r, 0.09, wood, segments=n, axis="y")
            p.cylinder((x, (y + 0.09) * s - (0.02 if s < 0 else 0.0), z), r * 0.35, 0.02, hub, segments=8, axis="y")


def wagon(detail: int, k: int):
    """Un vagón de juguete, con su carga."""
    t = TRASTOS["wagon"]
    p = Part(f"trasto_wagon_{k}")
    paint = mat("persiana", ["#3d8fe5", "#3dbb7a", "#f2b632"][k % 3])
    trim = wood = mat("madera", "#e2c490")
    # El origen es el centro de su caja: la de arriba (del 25 % al 100 % de su altura).
    z0 = -(0.25 + 1.0) / 2 * t.h
    w, d = t.w / 2, t.d / 2
    top = z0 + t.h
    p.box((-w, -d, z0 + 0.26), (w, d, top - 0.06), paint)
    p.box((-w + 0.06, -d + 0.06, top - 0.06), (w - 0.06, d - 0.06, top), wood)
    p.box((-w - 0.01, -d - 0.015, z0 + 0.42), (w + 0.01, d + 0.015, z0 + 0.5), trim)
    p.box((-w - 0.16, -0.1, z0 + 0.3), (-w, 0.1, z0 + 0.4), mat("pintado", "#23262d"))
    wheels(p, (-w * 0.56, w * 0.56), d * 0.86, 0.3, z0 + 0.14, detail)
    return obj(p)


def loco(detail: int):
    """La locomotora: la cabina detrás (+X es hacia atrás en su modelo: va hacia −X)."""
    t = TRASTOS["loco"]
    p = Part("trasto_loco")
    red, green, brass, black = mat("persiana", "#e5533d"), mat("persiana", "#2f7d5b"), mat("metal", "#d8b25a"), mat("pintado", "#23262d")
    roof, glass = mat("madera", "#e2c490"), mat("ventana", "#a9c4d6")
    w, d, h = t.w, t.d, t.h
    X = lambda f: -w / 2 + f * w
    n = 16 if detail else 10
    p.box((X(0.02), -d * 0.45, 0.2), (X(1.0), d * 0.45, 0.42), black)
    # La caldera: por arriba, plana (se pisa a 0,55 de su altura).
    p.cylinder((X(0.04), 0, 0.42 + 0.42), 0.42, X(0.62) - X(0.04), red, segments=n, axis="x")
    p.box((X(0.04), -d * 0.42, 0.42 + 0.42), (X(0.62), d * 0.42, 0.55 * h), green)
    for f in (0.12, 0.36, 0.56):
        p.cylinder((X(f), 0, 0.84), 0.44, 0.07, brass, segments=n, axis="x")
    p.cylinder((X(0.035) - 0.05, 0, 0.84), 0.2, 0.08, brass, segments=n, axis="x")
    # La chimenea, baja, a un lado: no estorba para subirse.
    p.cylinder((X(0.16), -d * 0.3, 0.55 * h), 0.12, 0.3, black, segments=10, radius_top=0.2)
    # La cabina.
    p.box((X(0.62), -d / 2, 0.42), (X(1.0), d / 2, 0.88 * h), red)
    p.box((X(0.68), -d / 2 - 0.01, 0.56 * h), (X(0.94), d / 2 + 0.01, 0.8 * h), glass)
    p.box((X(0.59), -d / 2 - 0.08, 0.88 * h), (X(1.03), d / 2 + 0.08, 0.96 * h), roof)
    wheels(p, (X(0.2), X(0.5)), d * 0.43, 0.32, 0.3, detail)
    wheels(p, (X(0.82),), d * 0.45, 0.42, 0.42, detail)
    return obj(p)


def swing_seat(detail: int):
    """El columpio: la tabla y sus cuerdas, hasta donde cuelga."""
    t = TRASTOS["swing_seat"]
    L = next(m for m in the_plan().movers if m["model"] == "swing_seat")["mover"]["length"]
    p = Part("trasto_swing_seat")
    wood, rope, dark = mat("madera", "#c4643c"), mat("tela", "#d9c7a0"), mat("metal", DARK)
    w, d, h = t.w / 2, t.d / 2, t.h / 2
    p.box((-w, -d, -h), (w, d, h), wood)
    for s in (-1, 1):
        # Dos cabos por lado que se juntan a la altura de los ojos.
        for y in (-d + 0.12, d - 0.12):
            p.tube([(s * (w - 0.1), y, h), (s * (w - 0.1), 0, 2.6)], 0.035, rope, segments=4)
        p.tube([(s * (w - 0.1), 0, 2.6), (s * (w - 0.1), 0, L)], 0.035, rope, segments=4)
        p.box((s * (w - 0.1) - 0.08, -0.08, L - 0.1), (s * (w - 0.1) + 0.08, 0.08, L + 0.08), dark)
    return obj(p)


def tile(detail: int):
    """Un trozo de tejado: una tabla con tejas."""
    t = TRASTOS["tile"]
    p = Part("trasto_tile")
    clay, clay2, wood = mat("teja", "#b5583a"), mat("teja", "#c56a45"), mat("madera", "#8a5f38")
    w, d, h = t.w / 2, t.d / 2, t.h / 2
    p.box((-w, -d, -h), (w, d, -h + 0.08), wood)
    n = 6 if detail else 4
    cols = 3
    r = w / cols
    for c in range(cols):
        cx = -w + r + 2 * r * c
        for j in range(2):
            y0, y1 = -d + j * d, -d + (j + 1) * d + (0.06 if j == 0 else 0)
            lift = 0.0 if j else 0.03
            prof = [(cx + r * math.cos(math.pi * i / n), -h + 0.08 + lift + (2 * h - 0.11) * math.sin(math.pi * i / n)) for i in range(n + 1)]
            m = (clay, clay2)[(c + j) % 2]
            mi = p._mi(m)
            a = [p.bm.verts.new((x, y0, z)) for x, z in prof]
            b = [p.bm.verts.new((x, y1, z)) for x, z in prof]
            for i in range(n):
                f = p.bm.faces.new((a[i + 1], a[i], b[i], b[i + 1]))
                f.material_index = mi
                f.smooth = True
            p.bm.faces.new(a).material_index = mi
            p.bm.faces.new(list(reversed(b))).material_index = mi
    return obj(p)


def bucket(detail: int, pole: bool):
    """La batea de la obra: una plataforma con su zócalo; con `pole`, el émbolo que la sube."""
    t = TRASTOS["bucket"]
    p = Part("trasto_bucket_up" if pole else "trasto_bucket")
    steel, wood, dark = mat("oxido", STEEL), mat("madera", "#b98a55"), mat("metal", "#c3cad2")
    w, h = t.w / 2, t.h / 2
    p.box((-w + 0.06, -w + 0.06, h - 0.1), (w - 0.06, w - 0.06, h - 0.02), wood)
    for x0, y0, x1, y1 in ((-w, -w, w, -w + 0.07), (-w, w - 0.07, w, w), (-w, -w + 0.07, -w + 0.07, w - 0.07), (w - 0.07, -w + 0.07, w, w - 0.07)):
        p.box((x0, y0, -h), (x1, y1, h), steel)
    p.box((-w + 0.07, -0.1, -h), (w - 0.07, 0.1, h - 0.1), steel)
    if pole:
        p.cylinder((0, 0, -h - 3.4), 0.12, 3.4, dark, segments=10 if detail else 6)
    else:
        for s in (-1, 1):
            p.box((-0.5, s * 0.5 - 0.08, -h - 0.1), (0.5, s * 0.5 + 0.08, -h), dark)
    return obj(p)


def cable(name: str, detail: int):
    """El cable de un péndulo, desde su bulto hasta donde cuelga (el bulto es de prepare.mjs)."""
    m = next(m for m in the_plan().movers if m["model"] == name)
    p = Part(f"trasto_{name}_cable")
    wire, dark = mat("metal", "#20242b"), mat("metal", DARK)
    p.tube([(0, 0, CABLE_FROM[name]), (0, 0, m["mover"]["length"])], 0.045, wire, segments=5 if detail else 4)
    p.cylinder((0, 0, m["mover"]["length"] - 0.1), 0.14, 0.24, dark, segments=8)
    return obj(p)


CABLE_FROM = {"lamp": 3.35, "ball": 1.0}

#: nombre → cómo se hace (detail) → objeto
MOVERS = {
    "trasto_drawer": drawer,
    **{f"trasto_book_{k}": (lambda d, k=k: book(d, k)) for k in range(3)},
    **{f"trasto_block_{k}": (lambda d, k=k: block_mover(d, k)) for k in range(3)},
    "trasto_domino": domino,
    **{f"trasto_wagon_{k}": (lambda d, k=k: wagon(d, k)) for k in range(3)},
    "trasto_loco": loco,
    "trasto_swing_seat": swing_seat,
    "trasto_tile": tile,
    "trasto_bucket": lambda d: bucket(d, False),
    "trasto_bucket_up": lambda d: bucket(d, True),
    "trasto_lamp_cable": lambda d: cable("lamp", d),
    "trasto_ball_cable": lambda d: cable("ball", d),
}


def pieces():
    """Todo lo que forja la torre: (nombre, tipo, cómo se hace)."""
    out = [("trastorre_tramo", "prop", tramo), ("trastorre_pluma", "prop", pluma), ("trastorre_puerta", "prop", puerta), ("trastorre_base", "climb", base)]
    out += [(f"trastorre_e{n}", "climb", lambda d, n=n: escenario(n, d)) for n in range(1, 6)]
    out += [(k, "prop", v) for k, v in MOVERS.items()]
    return out

