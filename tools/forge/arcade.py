"""
Arcade, la ciudad-salón recreativo (diseño de detalle; ver «Propuestas: las 4 ciudades de xenxo»).

Recorrido: las torres son **máquinas recreativas gigantes** que miran a la plaza (pantalla viva,
panel de mandos con su palanca y botones, marquesina y ranuras de monedas a pie de calle). En el
centro de la plaza, **el ring** (para probar las peleas: Arcade pelea «de dibujos», con traspiés y
caídas con física), con un corro de máquinas-portal a su alrededor (los juegos del distrito:
tools/models/generated/arcade_cabinet); al noreste, la **palanca gigante**, y al norte, la
**pantalla del marcador** del Circuito Neón. El circuito sale de la plaza y da la vuelta por el
primer anillo de calles, con placas de impulso en las rectas (district-activities.json).

Código de color: azul del distrito y magenta en las pantallas; amarillo para lo que se coge
(monedas) y lo que se pulsa.

Todo en coordenadas del chunk (X este, Z sur). Las colisiones salen de aquí (`colliders`).
"""
from __future__ import annotations

import json
import math
import os

import interiors
from kit import CHUNK, Part, finish, mat

C = CHUNK / 2
CX = CZ = 32.0
BLUE, MAGENTA, YELLOW, RED = "#4fa3ff", "#ff4fd8", "#ffd54f", "#ff4f6d"
ALLEY = 2.0

# Palanca gigante, al noreste de la plaza (el centro es del ring).
JOY = (49.5, 14.5)
STICK_BASE = (2.6, 1.0)       # radio y alto de la base
STICK = (0.3, 3.6, 1.0)       # radio del palo, alto hasta la bola, radio de la bola (bajo: no tapa el marcador)
# Pantalla del marcador (el panel lo dibuja el cliente: scoreboard@1), al norte de la plaza.
BOARD = {"x0": 25.6, "x1": 38.4, "z": 21.0, "y0": 7.2, "y1": 14.8}
# Callejón del eje (manzanas del norte y del sur): una galería ancha que deja ver la plaza desde la puerta.
AXIS_GALLERY = 6.0
# El ring del centro de la plaza: la lona a `h` m, de 2·`half` de lado; los postes de las esquinas a
# `post` del centro y `post_h` sobre la lona; tres cuerdas (alturas sobre la lona) que paran a quien
# sale despedido; dos entradas (norte y sur) de 2·`gate` con su escalera de dos peldaños de `step`
# de fondo; y encima, la parrilla de focos a `truss` m sobre cuatro pilares a `pillar` del centro.
RING = {"x": CX, "z": CZ, "half": 3.6, "h": 0.9, "post": 3.15, "post_h": 1.5, "ropes": (0.45, 0.85, 1.25),
        "gate": 0.8, "step": 0.45, "truss": 5.6, "pillar": 4.4}
ACTIVITIES = os.path.join(os.path.dirname(__file__), "..", "..", "apps", "realtime", "src", "district-activities.json")


def _box(p: Part, x0, z0, x1, z1, y0, y1, m, skip=()):
    p.box((x0 - C, -(z1 - C), y0), (x1 - C, -(z0 - C), y1), m, skip=skip)


def _xz(x: float, z: float) -> tuple[float, float]:
    return (x - C, -(z - C))


def front_of(i: int, j: int) -> str:
    """Hacia dónde mira cada manzana (la cara de máquina, hacia la plaza)."""
    if j == 0:
        return "s"
    if j == 2:
        return "n"
    return "e" if i == 0 else "w"


def lots(i: int, j: int, x0: float, z0: float, x1: float, z1: float, rnd) -> list[dict]:
    """Dos máquinas por manzana, una al lado de la otra según hacia dónde miren."""
    f = front_of(i, j)
    q = 2 if j == 2 else 0
    out = []
    if f in ("e", "w"):
        mz = (z0 + z1) / 2
        rects = [[x0, z0, x1, mz - ALLEY / 2], [x0, mz + ALLEY / 2, x1, z1]]
    else:
        mx = (x0 + x1) / 2
        gap = AXIS_GALLERY if i == 1 else ALLEY
        rects = [[x0, z0, mx - gap / 2, z1], [mx + gap / 2, z0, x1, z1]]
    for r in rects:
        out.append({"style": "cabinet", "rect": r, "h": round(rnd.uniform(30, 46), 2), "q": q, "front": f})
    return out


# --------------------------------------------------------------------------------------
# Cara de máquina: cajas en coordenadas de la fachada (u a lo ancho, w hacia fuera)
# --------------------------------------------------------------------------------------

def _face(p: Part, b: dict, u0, u1, w0, w1, y0, y1, m):
    x0, z0, x1, z1 = b["rect"]
    f = b["front"]
    if f == "s":
        _box(p, x0 + u0, z1 + w0, x0 + u1, z1 + w1, y0, y1, m)
    elif f == "n":
        _box(p, x0 + u0, z0 - w1, x0 + u1, z0 - w0, y0, y1, m)
    elif f == "e":
        _box(p, x1 + w0, z0 + u0, x1 + w1, z0 + u1, y0, y1, m)
    else:
        _box(p, x0 - w1, z0 + u0, x0 - w0, z0 + u1, y0, y1, m)


def _face_point(b: dict, u: float, w: float) -> tuple[float, float]:
    x0, z0, x1, z1 = b["rect"]
    f = b["front"]
    if f == "s":
        return x0 + u, z1 + w
    if f == "n":
        return x0 + u, z0 - w
    if f == "e":
        return x1 + w, z0 + u
    return x0 - w, z0 + u


def cabinet_tower(p: Part, b: dict, rnd, detail: int) -> None:
    """Torre-máquina: cuerpo con ventanas, y en la cara de la plaza pantalla, mandos y marquesina."""
    x0, z0, x1, z1 = b["rect"]
    h = b["h"]
    width = (x1 - x0) if b["front"] in ("s", "n") else (z1 - z0)
    body = mat("fachada", rnd.choice(["#2a3050", "#252b45", "#30365a"]))
    dark = mat("metal", "#151a28")
    blue = mat("neon", BLUE)
    screen_tint = rnd.choice([BLUE, MAGENTA, "#36d9ff"])
    marquee_tint = MAGENTA if screen_tint != MAGENTA else BLUE
    # Cuerpo y remate. Si es visitable, la planta baja es la sala recreativa (interiors.py).
    if b.get("open"):
        s = interiors.spec(b, "arcade")
        interiors.room(p, b, "arcade", detail)
        _box(p, x0, z0, x1, z1, s["y1"], h, body)
    else:
        _box(p, x0, z0, x1, z1, 0, h, body)
    _box(p, x0 - 0.05, z0 - 0.05, x1 + 0.05, z1 + 0.05, h - 0.5, h, blue, skip=("+z", "-z"))  # solo los lados: la tapa coincidiría con la azotea
    # Pie: mueble oscuro con dos ranuras de monedas y la puerta de luz.
    if b.get("open"):
        # El mueble con el hueco de la puerta (centrada donde dice interiors.spec).
        s = interiors.spec(b, "arcade")
        du = s["door_c"] - (x0 if b["front"] in ("s", "n") else z0)
        a, c = du - s["door_w"] / 2, du + s["door_w"] / 2
        _face(p, b, 0.03, a, -0.05, 0.25, 0, 6, dark)
        _face(p, b, c, width - 0.03, -0.05, 0.25, 0, 6, dark)
        _face(p, b, a, c, -0.05, 0.25, s["door_h"], 6, dark)
    else:
        _face(p, b, 0.03, width - 0.03, -0.05, 0.25, 0, 6, dark)  # un poco más estrecho: sus lados no coinciden con los de la torre
    for k, u in enumerate((width * 0.3, width * 0.7)):
        _face(p, b, u - 0.35, u + 0.35, 0.25, 0.32, 3.2, 4.4, mat("neon", YELLOW if k == 0 else RED))
    if not b.get("open"):
        _face(p, b, width / 2 - 1.4, width / 2 + 1.4, 0.25, 0.3, 0, 2.6, mat("pantalla", BLUE))
    # Panel de mandos: una repisa que sale 2,4 m, con la palanca y cuatro botones.
    yd = round(h * 0.3, 2)
    _face(p, b, 0.4, width - 0.4, -0.05, 2.4, yd - 1.2, yd, dark)
    _face(p, b, 0.35, width - 0.35, 2.4, 2.48, yd - 0.25, yd - 0.05, blue)
    sx, sz = _face_point(b, width * 0.28, 1.2)
    cx, cy = _xz(sx, sz)
    p.cylinder((cx, cy, yd), 0.12, 1.6, mat("metal", "#c8cfdc"), segments=10 if detail else 6)
    p.sphere((cx, cy, yd + 1.75), 0.38, mat("neon", RED), subdiv=2 if detail else 1)
    for k, c in enumerate((YELLOW, "#6dff8a", MAGENTA, "#36d9ff")):
        bx, bz = _face_point(b, width * (0.52 + 0.1 * k), 1.0 + 0.4 * (k % 2))
        bxx, byy = _xz(bx, bz)
        p.cylinder((bxx, byy, yd), 0.32, 0.14, mat("neon", c), segments=12 if detail else 8)
    # Pantalla: hundida en su marco, viva (xenxo:pantalla).
    ys0, ys1 = round(h * 0.38, 2), round(h * 0.78, 2)
    _face(p, b, 0.6, width - 0.6, -0.05, 0.45, ys0 - 0.5, ys1 + 0.5, dark)
    _face(p, b, 1.0, width - 1.0, 0.45, 0.5, ys0, ys1, mat("pantalla", screen_tint))
    # Marquesina arriba, saliente.
    _face(p, b, 0.2, width - 0.2, -0.05, 1.0, h * 0.83, h * 0.95, dark)
    _face(p, b, 0.4, width - 0.4, 1.0, 1.05, h * 0.84, h * 0.94, mat("pantalla", marquee_tint))
    # Espalda: una valla viva vertical (lo que se ve al llegar y desde el anillo de calles).
    depth = (z1 - z0) if b["front"] in ("s", "n") else (x1 - x0)
    _face(p, b, width * 0.2, width * 0.8, -depth - 0.4, -depth + 0.05, h * 0.42, h * 0.86, dark)
    _face(p, b, width * 0.24, width * 0.76, -depth - 0.45, -depth - 0.4, h * 0.44, h * 0.84, mat("pantalla", marquee_tint))
    # Filos de luz en las dos aristas de la cara.
    for u in (0.0, width):
        _face(p, b, u - 0.12, u + 0.12, 0.0, 0.2, 6, h - 0.5, blue)


# --------------------------------------------------------------------------------------
# Plaza: el ring, la palanca gigante y la pantalla del marcador
# --------------------------------------------------------------------------------------

def ring(p: Part, detail: int) -> None:
    """El ring del centro de la plaza (ver RING). Sus colisiones, en `colliders`."""
    R = RING
    x, z, H, h, P, G = R["x"], R["z"], R["half"], R["h"], R["post"], R["gate"]
    seg = 16 if detail else 8
    dark = mat("metal", "#151a28")
    steel = mat("metal", "#c8cfdc")
    blue, magenta, yellow, cyan = mat("neon", BLUE), mat("neon", MAGENTA), mat("neon", YELLOW), mat("neon", "#36d9ff")
    # La plataforma: el faldón oscuro, su franja de luz (solo los lados, algo por fuera) y la lona.
    _box(p, x - H, z - H, x + H, z + H, 0, h - 0.08, dark, skip=("-z", "+z"))
    _box(p, x - H, z - H, x + H, z + H, h - 0.08, h, mat("tela", "#2b3552"), skip=("-z",))
    _box(p, x - H - 0.03, z - H - 0.03, x + H + 0.03, z + H + 0.03, 0.5, 0.58, blue, skip=("-z", "+z"))
    # Un aro de luz en la lona.
    cx, cy = _xz(x, z)
    n = 48 if detail else 24
    p.tube([(cx + 1.4 * math.cos(2 * math.pi * k / n), cy + 1.4 * math.sin(2 * math.pi * k / n), h + 0.012) for k in range(n)],
           0.025, magenta, segments=6 if detail else 4, closed=True)
    # Los postes de las esquinas, con su protector (rojo y azul en las esquinas de cada uno) y su luz.
    pads = {(-1, -1): RED, (1, 1): BLUE, (1, -1): "#e8ecf4", (-1, 1): "#e8ecf4"}
    for (sx, sz), c in pads.items():
        px, pz = x + sx * P, z + sz * P
        qx, qy = _xz(px, pz)
        p.cylinder((qx, qy, h), 0.09, R["post_h"], steel, segments=seg)
        _box(p, px - 0.14, pz - 0.14, px + 0.14, pz + 0.14, h + 0.3, h + 1.4, mat("tela", c))
        p.sphere((qx, qy, h + R["post_h"] + 0.06), 0.11, yellow, subdiv=2 if detail else 1)
    # Las entradas: dos postes bajos a cada lado de cada una (norte y sur).
    top = h + R["ropes"][-1] + 0.1
    for gz in (z - P, z + P):
        for gx in (x - G, x + G):
            qx, qy = _xz(gx, gz)
            p.cylinder((qx, qy, h), 0.06, top - h, steel, segments=seg // 2)
            p.sphere((qx, qy, top + 0.04), 0.08, yellow, subdiv=1)
    # Las cuerdas: abajo azul, en medio cian y arriba magenta; norte y sur, partidas por su entrada.
    sides = [((x - P, z - P), (x - P, z + P)), ((x + P, z - P), (x + P, z + P))]
    for gz in (z - P, z + P):
        sides += [((x - P, gz), (x - G, gz)), ((x + G, gz), (x + P, gz))]
    for rh, m in zip(R["ropes"], (blue, cyan, magenta)):
        for (ax, az), (bx, bz) in sides:
            (a0, a1), (b0, b1) = _xz(ax, az), _xz(bx, bz)
            p.tube([(a0, a1, h + rh), (b0, b1, h + rh)], 0.03, m, segments=8 if detail else 5)
    # Las escaleras (dos peldaños de 0,3 m) hasta cada entrada, con el borde de cada peldaño en amarillo.
    st = R["step"]
    for s in (1, -1):
        e = z + s * H
        # El peldaño de abajo, entero; el de arriba, encima de su mitad de dentro. Sin las caras que tocan
        # el faldón ni las que quedan dentro del otro.
        za, zb = sorted((e, e + s * 2 * st))
        _box(p, x - G, za, x + G, zb, 0, 0.3, dark, skip=("-z", "+y" if s > 0 else "-y"))
        za, zb = sorted((e, e + s * st))
        _box(p, x - G, za, x + G, zb, 0.3, 0.6, dark, skip=("-z", "+y" if s > 0 else "-y"))
        for (d, y1) in ((2 * st, 0.3), (st, 0.6)):
            za, zb = sorted((e + s * (d - 0.06), e + s * d))
            _box(p, x - G + 0.03, za, x + G - 0.03, zb, y1, y1 + 0.02, yellow, skip=("-z",))
    # La parrilla de focos: cuatro pilares, el marco arriba (con luz por debajo), un foco en medio de
    # cada lado y, al este y al oeste, la marquesina: un panel oscuro con su marco de luz por fuera,
    # donde va su cartel (district-activities.json: sobre una pantalla viva no se leía). Al norte y al
    # sur no: desde la plaza tapaban la pantalla del marcador.
    Q, T = R["pillar"], R["truss"]
    for sx in (-1, 1):
        for sz in (-1, 1):
            _box(p, x + sx * Q - 0.12, z + sz * Q - 0.12, x + sx * Q + 0.12, z + sz * Q + 0.12, 0, T, dark, skip=("-z", "+z"))
    w = 0.14
    _box(p, x - Q - w, z - Q - w, x + Q + w, z - Q + w, T, T + 0.3, dark)
    _box(p, x - Q - w, z + Q - w, x + Q + w, z + Q + w, T, T + 0.3, dark)
    _box(p, x - Q - w, z - Q + w, x - Q + w, z + Q - w, T, T + 0.3, dark, skip=("+y", "-y"))
    _box(p, x + Q - w, z - Q + w, x + Q + w, z + Q - w, T, T + 0.3, dark, skip=("+y", "-y"))
    for (a0, b0, a1, b1) in ((x - Q, z - Q - 0.05, x + Q, z - Q + 0.05), (x - Q, z + Q - 0.05, x + Q, z + Q + 0.05),
                             (x - Q - 0.05, z - Q + w, x - Q + 0.05, z + Q - w), (x + Q - 0.05, z - Q + w, x + Q + 0.05, z + Q - w)):
        _box(p, a0, b0, a1, b1, T - 0.03, T, magenta, skip=("+z",))
    for (fx, fz) in ((x, z - Q), (x, z + Q), (x - Q, z), (x + Q, z)):
        _box(p, fx - 0.22, fz - 0.22, fx + 0.22, fz + 0.22, T - 0.42, T, dark)
        _box(p, fx - 0.16, fz - 0.16, fx + 0.16, fz + 0.16, T - 0.45, T - 0.42, mat("farol", "#fff1d6"), skip=("+z",))
    for s in (1, -1):
        mx = x + s * Q
        _box(p, mx - 0.1, z - 1.9, mx + 0.1, z + 1.9, T + 0.3, T + 1.4, dark, skip=("-z",))
        xa, xb = sorted((mx + s * 0.1, mx + s * 0.13))
        for (a0, a1, y0, y1) in ((-1.85, 1.85, 0.35, 0.4), (-1.85, 1.85, 1.3, 1.35), (-1.85, -1.8, 0.4, 1.3), (1.8, 1.85, 0.4, 1.3)):
            _box(p, xa, z + a0, xb, z + a1, T + y0, T + y1, magenta, skip=("-x" if s > 0 else "+x",))


def plaza(p: Part, detail: int) -> None:
    ring(p, detail)
    cx, cy = _xz(*JOY)
    seg = 32 if detail else 16
    r, hb = STICK_BASE
    p.cylinder((cx, cy, 0), r, hb, mat("metal", "#1b1f2e"), segments=seg)
    p.lathe((cx, cy, 0), [(r + 0.03, hb - 0.2), (r + 0.03, hb - 0.05)], mat("neon", BLUE), segments=seg, smooth=False)
    p.cylinder((cx, cy, hb), r * 0.55, 0.3, mat("metal", "#2c3348"), segments=seg)
    rs, hs, rb = STICK
    p.cylinder((cx, cy, hb + 0.3), rs, hs - hb, mat("metal", "#c8cfdc"), segments=16 if detail else 8)
    p.sphere((cx, cy, hs + rb * 0.8), rb, mat("neon", RED), subdiv=3 if detail else 2)
    # Cuatro botones gigantes alrededor de la base (se pisan: son losas de luz).
    for k, c in enumerate((YELLOW, "#6dff8a", MAGENTA, "#36d9ff")):
        a = math.pi / 4 + k * math.pi / 2
        bx, by = cx + math.cos(a) * (r + 1.6), cy + math.sin(a) * (r + 1.6)
        p.cylinder((bx, by, 0), 0.75, 0.12, mat("neon", c), segments=24 if detail else 12)
    # Pantalla del marcador: dos postes, marco y marquesina viva (el panel lo pone el cliente).
    B = BOARD
    dark = mat("metal", "#151a28")
    for x in (B["x0"], B["x1"]):
        _box(p, x - 0.35, B["z"] - 0.35, x + 0.35, B["z"] + 0.35, 0, B["y1"] + 1.4, dark)
        _box(p, x - 0.37, B["z"] - 0.37, x + 0.37, B["z"] + 0.37, 0.3, 0.45, mat("neon", BLUE))
    _box(p, B["x0"], B["z"] - 0.3, B["x1"], B["z"] - 0.1, B["y0"] - 0.3, B["y1"] + 0.3, dark)
    _box(p, B["x0"] - 0.4, B["z"] - 0.35, B["x1"] + 0.4, B["z"] + 0.35, B["y1"] + 0.3, B["y1"] + 1.4, dark)
    _box(p, B["x0"] - 0.2, B["z"] + 0.35, B["x1"] + 0.2, B["z"] + 0.4, B["y1"] + 0.45, B["y1"] + 1.25, mat("pantalla", MAGENTA))


def colliders() -> list[list[float]]:
    boxes: list[list[float]] = []

    def add(x0, z0, x1, z1, y0, y1):
        boxes.append([round((x0 + x1) / 2, 3), round((y0 + y1) / 2, 3), round((z0 + z1) / 2, 3),
                      round((x1 - x0) / 2, 3), round((y1 - y0) / 2, 3), round((z1 - z0) / 2, 3)])

    jx, jz = JOY
    r, hb = STICK_BASE
    a = r * 0.88
    add(jx - a, jz - a, jx + a, jz + a, 0, hb)
    rs, hs, rb = STICK
    add(jx - rs, jz - rs, jx + rs, jz + rs, hb, hs)
    # El ring: la plataforma, las escaleras, las cuerdas (20 cm de grueso: paran también a quien sale
    # despedido; las entradas, libres) y los pilares de la parrilla de focos.
    R = RING
    x, z, H, h, P, G, st = R["x"], R["z"], R["half"], R["h"], R["post"], R["gate"], R["step"]
    add(x - H, z - H, x + H, z + H, 0, h)
    for s in (1, -1):
        e = z + s * H
        za, zb = sorted((e, e + s * 2 * st))
        add(x - G, za, x + G, zb, 0, 0.3)
        za, zb = sorted((e, e + s * st))
        add(x - G, za, x + G, zb, 0.3, 0.6)
    y0, y1, t = h + R["ropes"][0] - 0.2, h + R["ropes"][-1] + 0.12, 0.1
    add(x - P - t, z - P, x - P + t, z + P, y0, y1)
    add(x + P - t, z - P, x + P + t, z + P, y0, y1)
    for gz in (z - P, z + P):
        add(x - P, gz - t, x - G, gz + t, y0, y1)
        add(x + G, gz - t, x + P, gz + t, y0, y1)
    Q = R["pillar"]
    for sx in (-1, 1):
        for sz in (-1, 1):
            add(x + sx * Q - 0.12, z + sz * Q - 0.12, x + sx * Q + 0.12, z + sz * Q + 0.12, 0, R["truss"] + 0.3)
    B = BOARD
    for x in (B["x0"], B["x1"]):
        add(x - 0.35, B["z"] - 0.35, x + 0.35, B["z"] + 0.35, 0, B["y1"] + 1.4)
    return boxes


def write_ring(path: str = ACTIVITIES) -> None:
    """
    Deja en la ficha de Arcade lo del ring: dónde está (`rings`: la web pone ahí a la gente de la
    ciudad que se acerca a mirar, avisa de que hace falta el modo pelea y devuelve al pie de la
    escalera a quien cae fuera de combate) y sus carteles, en la marquesina del este y en la del
    oeste. Lo suyo lleva `ring: true` (no lo toques a mano).
    """
    R = RING
    x, z, Q, T = R["x"], R["z"], R["pillar"], R["truss"]
    data = json.load(open(path, encoding="utf-8"))
    a = data["arcade"]
    own = lambda e: e.get("ring")  # noqa: E731
    a["rings"] = [{"p": [x, 0, z], "half": R["half"], "h": R["h"], "post": R["post"], "gate": R["gate"]}]
    labels = []
    for s, yaw in ((1, 90), (-1, 270)):
        mx = round(x + s * (Q + 0.16), 3)
        labels.append({"text": {"es": "EL RING", "en": "THE RING"}, "p": [mx, round(T + 1.0, 3), z], "yaw": yaw, "size": 0.5, "ring": True})
        labels.append({"text": {"es": "Modo pelea en la rueda de acciones (G)", "en": "Fight mode in the action wheel (G)"},
                       "p": [mx, round(T + 0.6, 3), z], "yaw": yaw, "size": 0.15, "width": 3.4, "max_distance": 30, "ring": True})
    a["labels"] = [e for e in a.get("labels", []) if not own(e)] + labels
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(json.dumps(data, indent=2, ensure_ascii=False) + "\n")


def build(p: Part, buildings: list[dict], rnd, detail: int) -> None:
    for b in buildings:
        cabinet_tower(p, b, rnd, detail)
    plaza(p, detail)


def coin(detail: int) -> Part:
    """Moneda del Arcade: disco dorado de canto con su anillo de luz (gira y flota en el cliente)."""
    p = Part("arcade_coin")
    seg = 24 if detail else 12
    p.cylinder((0, -0.05, 0), 0.42, 0.1, mat("metal", "#ffc94f"), segments=seg, axis="y")
    p.cylinder((0, -0.06, 0), 0.3, 0.12, mat("neon", "#ffe28a"), segments=seg, axis="y")
    return p


def coin_object(detail: int):
    ob = coin(detail).to_object()
    ob.name = "arcade_coin"
    finish(ob)
    return ob
