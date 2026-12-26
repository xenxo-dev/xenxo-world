"""
La Trastorre: la torre que se sube en Vertical, al fondo de la avenida del norte. Una grúa de mudanzas
de doscientos metros con una casa entera colgando: muebles, cacharros y juguetes gigantes por los que
se trepa dando vueltas a la grúa, en cinco escenarios de cuarenta metros, cada uno más difícil y con lo
suyo:

  1. El trastero (fácil): cajas, maletas, camas que botan. Saltos cortos y sitio de sobra.
  2. La cocina (media): cucharas que son puentes, platos que giran, el vapor de la tetera, cajones.
  3. El salón (difícil): cuadros por los que se corre, lámparas que se balancean, libros que ceden,
     una tirolina.
  4. El cuarto de los juguetes (difícil): bloques que suben y bajan, un tren, fichas que se caen.
  5. La azotea (tryhard): rachas de viento, chimeneas, aspas, y arriba del todo, una silla de plástico.

Al pie, colchones: quien se cae, bota. En cada rellano, un enano de jardín que guarda el sitio (el
montacargas sube a quien ya ha llegado: climb@1.stages[].at).

Todo sale de `plan()`, sin Blender: la ruta, las cajas con las que se choca, lo que bota, sopla y se
mueve (docs/PROTOCOL.md §9 undecies), los puntos de la contrarreloj, los carteles y las marcas para el
dibujo (`build`). `write_activities()` lo deja en la ficha de Vertical y `write_route()` saca la ruta
para la prueba que la sube entera (apps/web/test/climb.mts).

Coordenadas del chunk (X este, Y arriba, Z sur), como en vertigo.py. Los ángulos van en grados alrededor
de la grúa: 0 al sur (hacia la ciudad), 90 al este, 180 al norte y 270 al oeste.
"""
from __future__ import annotations

import json
import math
import os
import sys

from trastos import TRASTOS, Trasto

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
ACTIVITIES = os.path.join(ROOT, "apps", "realtime", "src", "district-activities.json")
CLIMBS = os.path.join(ROOT, "apps", "realtime", "src", "district-climbs.json")
ROUTE = os.path.join(ROOT, "apps", "web", "test", "climb-route.json")

AX, AZ = 32.0, -83.0      # el eje de la grúa
RADIUS = 13.0             # hasta dónde llega (el borde del distrito está a 13 m)
R = 9.8                   # por dónde va la ruta: las puntas de cada cosa caen en este círculo
STAGE = 40.0              # metros de cada escenario
TOP = 200.0
MAST = 1.15               # medio lado de la grúa
WIDE = (1.15, 2.2, 1.9, 1.8, 2.0)   # lo que se ensanchan los huecos en cada escenario
DECK = 5.0                # del eje al borde de los rellanos


def polar(a: float, r: float) -> tuple[float, float]:
    t = math.radians(a)
    return AX + r * math.sin(t), AZ + r * math.cos(t)


def ring(length: float) -> float:
    """A qué distancia del eje va el centro de algo de `length` m para que sus puntas caigan en el círculo de la ruta."""
    return math.sqrt(max(36.0, R * R - (length / 2) ** 2))


def rot(yaw: float, x: float, z: float) -> tuple[float, float]:
    """Un punto en los ejes de algo girado `yaw` grados, a los del lugar."""
    t = math.radians(yaw)
    c, s = math.cos(t), math.sin(t)
    return x * c + z * s, -x * s + z * c


class Plan:
    def __init__(self) -> None:
        self.pieces: list[dict] = []      # lo que se dibuja quieto
        self.movers: list[dict] = []      # lo que se dibuja aparte porque se mueve o se cae
        self.boxes: list[list[float]] = []  # cajas quietas: [cx, cy, cz, hx, hy, hz, giro]
        self.seats: list[list[float]] = []  # y las de las sillas (asientos)
        self.bounces: list[dict] = []
        self.winds: list[dict] = []
        self.zips: list[dict] = []
        self.route: list[dict] = []
        self.cps: list[dict] = []
        self.decks: list[dict] = []
        self.walls: list[dict] = []       # cuadros, chimeneas, vallas: se forjan aquí
        self.rail: dict | None = None
        self.mats: list[dict] = []        # los colchones del pie
        self.arms: list[dict] = []        # los brazos que sujetan cada cosa

    # -- lo básico -------------------------------------------------------------------

    def box(self, x, y, z, hx, hy, hz, yaw=0.0):
        self.boxes.append([round(x, 3), round(y, 3), round(z, 3), round(hx, 3), round(hy, 3), round(hz, 3), round(yaw % 360, 2)])

    def model(self, name: str, scale: float, x: float, z: float, base: float, yaw: float, solid=True, **kw) -> dict:
        """Un trasto en su sitio (su centro en planta y su base), con sus cajas."""
        t = TRASTOS[name]
        it = {"model": name, "scale": scale, "x": x, "y": base, "z": z, "yaw": yaw % 360, **kw}
        if solid:
            for b in local_boxes(t, scale):
                ox, oz = rot(yaw, b[0], b[2])
                self.box(x + ox, base + b[1], z + oz, b[3], b[4], b[5], yaw)
        self.pieces.append(it)
        return it

    def mover(self, mid: str, name: str, scale: float, x: float, z: float, top: float, yaw: float, mover: dict | None = None, crumble: dict | None = None, **kw) -> dict:
        """
        Un trasto que se mueve (o que cede): va aparte, con su modelo. Con una sola caja, el modelo tiene
        el origen en su centro y la entidad lo lleva todo; con varias (un disco, unas aspas), el origen
        está en su base y cada caja va en la suya.
        """
        t = TRASTOS[name]
        base = top - t.top * t.h * scale
        boxes = local_boxes(t, scale)
        it = {"id": mid, "model": name, "scale": scale, "yaw": round(yaw % 360, 2), "mover": mover, "crumble": crumble, **kw}
        if len(boxes) == 1:
            b = boxes[0]
            ox, oz = rot(yaw, b[0], b[2])
            it["p"] = [round(x + ox, 3), round(base + b[1], 3), round(z + oz, 3)]
            it["half"] = [round(v, 3) for v in b[3:6]]
            it["origin"] = [round(v, 4) for v in b[:3]]
            it["top"] = it["half"][1]
        else:
            it["p"] = [round(x, 3), round(base, 3), round(z, 3)]
            it["boxes"] = [[round(v, 3) for v in b] + [0] for b in boxes]
            it["top"] = round(top - base, 3)
        self.movers.append(it)
        return it

    def wind(self, x: float, y0: float, y1: float, z: float, hx: float, hz: float, v, yaw: float = 0.0, gust: dict | None = None, **kw) -> dict:
        w = {"p": [round(x, 3), round((y0 + y1) / 2, 3), round(z, 3)], "yaw": round(yaw % 360, 2), "half": [round(hx, 2), round((y1 - y0) / 2, 2), round(hz, 2)], "v": [round(c, 2) for c in v], **kw}
        if gust:
            w["gust"] = gust
        self.winds.append(w)
        return w

    def zip(self, a, b, speed: float = 10.0) -> dict:
        z = {"p": [round(c, 2) for c in a], "to": [round(b[i] - a[i], 2) for i in range(3)], "speed": speed}
        self.zips.append(z)
        return z

    def deck(self, stage: int, y: float) -> None:
        """El rellano de un escenario: un entablado de ocho lados alrededor de la grúa."""
        # Un octógono (cuatro tablas largas cruzadas): por cualquier lado, el borde queda a lo mismo.
        for k in range(4):
            self.box(AX, y - 0.16, AZ, DECK, 0.16, DECK * math.tan(math.pi / 8), 45 * k)
        self.decks.append({"stage": stage, "y": y})

    def go(self, kind: str, x: float, y: float, z: float, **kw) -> dict:
        leg = {"k": kind, "p": [round(x, 2), round(y, 2), round(z, 2)], **kw}
        self.route.append(leg)
        return leg


def local_boxes(t: Trasto, s: float) -> list[tuple]:
    """Las cajas de un trasto en sus ejes (X a la derecha, Z hacia delante), con su centro en planta en el origen y su base en 0."""
    out = []
    for x0, x1, d0, d1, h0, h1 in t.boxes:
        out.append((((x0 + x1) / 2 - 0.5) * t.w * s, (h0 + h1) / 2 * t.h * s, (0.5 - (d0 + d1) / 2) * t.d * s,
                    (x1 - x0) / 2 * t.w * s, (h1 - h0) / 2 * t.h * s, (d1 - d0) / 2 * t.d * s))
    return out


class Track:
    """
    La ruta de un escenario alrededor de la grúa: cada cosa se pone detrás de la anterior, a `gap`
    metros (de borde a borde, por la cuerda) y con lo que se pisa a la altura `top`.
    """

    def __init__(self, pl: Plan, stage: int, a: float, turn: int, y: float, r: float = R, half: float = 0.0):
        self.pl, self.stage, self.a, self.turn, self.y, self.r, self.half = pl, stage, a, turn, y, r, half
        self.wide = WIDE[stage - 1]
        self.last: dict = {}

    def yaw(self, a: float, along: str, flip: bool) -> float:
        y = a if self.turn > 0 else a + 180
        if along == "d":
            y += 90
        return (y + (180 if flip else 0)) % 360

    def step(self, length: float, gap: float, r: float) -> float:
        """El ángulo del centro de algo de `length` m de largo puesto a `gap` m del borde de lo anterior."""
        self.gap = gap * self.wide if gap < 3 else gap
        ch = self.half + self.gap + length / 2
        c = (self.r ** 2 + r ** 2 - ch ** 2) / (2 * self.r * r)
        if c < -1:
            raise ValueError("demasiado lejos")
        return self.a + self.turn * math.degrees(math.acos(min(1.0, c)))

    def put(self, name: str, scale: float, top: float, gap: float, r: float | None = None, along: str = "x", flip: bool = False,
            twist: float = 0.0, dr: float = 0.0, solid: bool = True, go: str | None = "run", up: float = 0.0, keep: float = 0.0, inset: float = 0.1,
            sound: str = "spring", push=None, hint: dict | None = None, **kw) -> dict:
        """`up`: bota (m/s). `hint`: pistas para quien la prueba (climb-bot.ts)."""
        t = TRASTOS[name]
        x0, x1, d0, d1 = t.surf
        sw, sd = (x1 - x0) * t.w * scale, (d1 - d0) * t.d * scale
        length, width = (sw, sd) if along == "x" else (sd, sw)
        r = (ring(length) + dr) if r is None else r
        a = self.step(length, gap, r)
        yaw = self.yaw(a, along, flip) + twist
        cx, cz = polar(a, r)
        ox, oz = rot(yaw, ((x0 + x1) / 2 - 0.5) * t.w * scale, (0.5 - (d0 + d1) / 2) * t.d * scale)
        base = top - t.top * t.h * scale
        it = self.pl.model(name, scale, cx - ox, cz - oz, base, yaw, solid=solid, stage=self.stage, **kw)
        info = {"it": it, "a": a, "r": r, "x": cx, "z": cz, "top": top, "len": length, "wid": width, "yaw": yaw, "sw": sw, "sd": sd, "dir": self.dir(a)}
        self.a, self.r, self.y, self.half, self.last = a, r, top, length / 2, info
        hint = hint or {}
        if up or keep:
            b = {"p": [round(cx, 3), round(top, 3), round(cz, 3)], "yaw": round(yaw % 360, 2),
                 "half": [round(sw / 2 - inset, 2), round(sd / 2 - inset, 2)], "up": up, "keep": keep, "sound": sound}
            if push:
                b["push"] = [round(v, 2) for v in push]
            self.pl.bounces.append(b)
        if go and up:
            # Se cae en ello y se sale volando hacia lo siguiente.
            self.pl.go("bounce", cx, top, cz, on=name, up=up, **hint)
        elif go:
            # Lo largo se recorre: su principio y su final.
            if length > 3.6:
                e = length / 2 - 0.7
                dx, dz = info["dir"]
                self.pl.go(go, cx - dx * e, top, cz - dz * e, on=name, **hint)
                self.pl.go("run", cx + dx * e, top, cz + dz * e, on=name)
            else:
                self.pl.go(go, cx, top, cz, on=name, **hint)
        return info

    def move(self, mid: str, name: str, scale: float, top: float, gap: float, mover: dict | None = None, crumble: dict | None = None, r: float | None = None,
             along: str = "x", flip: bool = False, twist: float = 0.0, dr: float = 0.0, hint: dict | None = None, **kw) -> dict:
        """Como `put`, con algo que se mueve o que cede. `mover.to` puede ir en los ejes de la ruta: ("up", m), ("out", m) o ("along", m)."""
        t = TRASTOS[name]
        x0, x1, d0, d1 = t.surf
        sw, sd = (x1 - x0) * t.w * scale, (d1 - d0) * t.d * scale
        length = sw if along == "x" else sd
        r = (ring(length) + dr) if r is None else r
        a = self.step(length, gap, r)
        yaw = self.yaw(a, along, flip) + twist
        cx, cz = polar(a, r)
        if mover and isinstance(mover.get("to"), tuple):
            kind, m = mover["to"]
            dx, dz = self.dir(a)
            ox, oz = math.sin(math.radians(a)), math.cos(math.radians(a))
            mover = {**mover, "to": [0, m, 0] if kind == "up" else [round(ox * m, 3), 0, round(oz * m, 3)] if kind == "out" else [round(dx * m, 3), 0, round(dz * m, 3)]}
        it = self.pl.mover(mid, name, scale, cx, cz, top, yaw, mover, crumble, stage=self.stage, **kw)
        info = {"it": it, "a": a, "r": r, "x": cx, "z": cz, "top": top, "len": length, "yaw": yaw, "sw": sw, "sd": sd, "dir": self.dir(a)}
        self.a, self.r, self.y, self.half, self.last = a, r, top, length / 2, info
        hint = dict(hint or {})
        if mover and mover["kind"] == "line":
            hint["mover"] = mid
            # Hasta dónde se le alcanza desde el borde de lo anterior.
            hint["reach"] = round(self.gap + length / 2 + 1.7, 2)
        self.pl.go("run", cx, top, cz, on=name, **hint)
        return info

    def dir(self, a: float) -> tuple[float, float]:
        t = math.radians(a)
        return self.turn * math.cos(t), -self.turn * math.sin(t)


# --------------------------------------------------------------------------------------
# Los escenarios
# --------------------------------------------------------------------------------------

def stage1(pl: Plan) -> None:
    """El trastero: todo ancho y cerca; se sube corriendo, sin pulsar casi nada, y las camas hacen el resto."""
    t = Track(pl, 1, -14, 1, 0.0, half=1.0)
    t.put("suitcase_a", 4.6, 1.05, 0.2)
    t.put("cardboard_box", 5.0, 2.1, 0.5)
    t.put("crate", 3.2, 3.2, 0.9, along="d")
    t.put("cement_bag", 5.0, 4.2, 1.2, along="d")
    t.put("daybed", 3.0, 5.0, 1.2, up=13.0)
    t.put("cabinet_white", 2.8, 10.0, 1.2)
    t.put("table_blue", 2.3, 10.9, 1.4)
    t.put("cardboard_box", 5.2, 12.0, 1.4)
    t.put("suitcase_b", 4.8, 13.1, 1.2)
    t.put("tyre", 5.8, 13.6, 1.4, up=13.4)
    t.put("hutch", 2.1, 18.9, 1.0, flip=True)
    t.put("bench", 3.2, 19.5, 1.8)
    t.put("barrel", 2.8, 20.4, 1.4)
    t.put("barrel", 2.8, 21.5, 1.4)
    t.put("barrel", 2.8, 22.6, 1.4)
    t.put("nightstand", 4.4, 23.8, 1.4)
    t.put("crate", 3.4, 25.0, 1.2, along="d")
    t.put("pillow", 7.5, 25.6, 1.5, up=13.8)
    t.put("commode", 1.3, 31.2, 1.2)
    t.put("cardboard_box", 5.0, 32.4, 1.5)
    t.put("toolchest", 4.2, 33.6, 1.5, flip=True)
    t.put("cardboard_box", 5.4, 34.9, 1.3)
    t.put("daybed", 3.0, 35.2, 1.5, up=14.4)


def to_deck(pl: Plan, stage: int, y: float, a_in: float, a_out: float) -> None:
    """Llegar al rellano por un lado y cruzarlo hasta el otro (rodeando la grúa)."""
    pl.deck(stage, y)
    x, z = polar(a_in, DECK - 1.3)
    pl.go("run", x, y, z, on="rellano", cp=stage)
    d = (a_out - a_in + 540) % 360 - 180
    n = max(1, math.ceil(abs(d) / 60))
    for k in range(1, n + 1):
        x, z = polar(a_in + d * k / n, DECK - 1.6 if k < n else DECK - 0.9)
        pl.go("run", x, y, z, on="rellano")


def stage2(pl: Plan, a0: float) -> None:
    """La cocina: equilibrio, platos que giran, el vapor de la tetera y cajones que entran y salen."""
    t = Track(pl, 2, a0, -1, 40.0, r=8.0)
    t.put("cutting_board", 9.0, 40.6, 0.0, r=8.9)
    t.put("spoon", 26.0, 41.3, 1.2, along="d", flip=True)
    t.put("microwave", 3.6, 42.9, 1.2, flip=True)
    t.put("stove", 4.2, 45.4, 1.4, up=11.0, sound="hot", flip=True)
    t.put("pan", 16.0, 49.0, 1.4, along="d", flip=True)
    # Los platos: giran cada vez más deprisa y son cada vez más pequeños.
    t.move("plato1", "plate", 8.4, 49.8, 1.8, {"kind": "spin", "period": 3.6, "turn": 1})
    t.move("plato2", "plate", 6.9, 51.1, 1.9, {"kind": "spin", "period": 3.0, "turn": -1})
    t.move("plato3", "plate", 5.7, 52.4, 2.0, {"kind": "spin", "period": 2.5, "turn": 1})
    t.put("cake", 10.5, 53.5, 1.6)
    t.put("toaster", 1.0, 54.1, 1.5, up=14.8, sound="toaster", flip=True)
    t.put("dining_table", 2.0, 60.8, 1.6, flip=True)
    # La tetera, al lado de la mesa: su vapor sube diez metros.
    a = t.step(2.2, 1.0, R)
    x, z = polar(a, R)
    pl.model("kettle", 9.0, x, z, 58.4, t.yaw(a, "x", False), stage=2)
    pl.wind(x, 60.4, 70.6, z, 1.25, 1.25, (0, 8.6, 0), look="steam")
    pl.go("wind", x, 60.8, z, on="vapor", top=70.6)
    t.a, t.half, t.y = a, 0.6, 70.0
    t.put("pot", 7.6, 69.6, 2.1)
    t.move("cajon1", "drawer", 1.0, 70.9, 1.4, {"kind": "line", "to": ("out", -2.0), "period": 3.4, "hold": 0.12}, flip=True, hint={})
    t.move("cajon2", "drawer", 1.0, 72.2, 1.3, {"kind": "line", "to": ("out", -2.0), "period": 3.4, "hold": 0.12, "phase": 0.33}, flip=True, hint={})
    t.move("cajon3", "drawer", 1.0, 73.5, 1.3, {"kind": "line", "to": ("out", -2.0), "period": 3.4, "hold": 0.12, "phase": 0.66}, flip=True, hint={})
    t.put("croissant", 18.0, 74.2, 1.6, up=15.2, sound="soft")


#: Lo que empieza una pared antes del borde del que se sale (m): al lado de lo que se pisa, que su canto no quede delante.
OVER = 1.9


def wallrun(pl: Plan, t: Track, before: dict, after: dict, size: tuple[float, float, float], look: str, lift: float = 0.2, off: float = 0.56) -> dict:
    """
    Una pared por la que se cruza corriendo de `before` a `after`: a `off` m de la línea que va del
    borde de una al de la otra, por fuera de la curva: quien sale corriendo recto se la encuentra al lado
    y ella lo lleva (por dentro había que girar hacia ella justo en el borde). Y empieza antes del borde:
    así no se le ve el canto de frente. `size`: largo, alto y fondo.
    """
    dx, dz = before["dir"]
    ax, az = before["x"] + dx * before["len"] / 2, before["z"] + dz * before["len"] / 2
    dx, dz = after["dir"]
    bx, bz = after["x"] - dx * after["len"] / 2, after["z"] - dz * after["len"] / 2
    d = math.hypot(bx - ax, bz - az)
    ux, uz = (bx - ax) / d, (bz - az) / d
    mx, mz = (ax + bx) / 2, (az + bz) / 2
    nx, nz = -uz, ux
    if (AX - mx) * nx + (AZ - mz) * nz > 0:
        nx, nz = -nx, -nz
    L, H, D = size
    s = L / 2 - OVER   # del borde al medio de la pared
    x, z = ax + ux * s + nx * (off + D / 2), az + uz * s + nz * (off + D / 2)
    # Su frente (+Z) mira hacia quien corre.
    yaw = math.degrees(math.atan2(-nx, -nz)) % 360
    y0 = min(before["top"], after["top"]) + lift
    w = {"look": look, "size": [L, H, D], "x": x, "y": y0, "z": z, "yaw": yaw, "stage": t.stage}
    pl.walls.append(w)
    pl.box(x, y0 + H / 2, z, L / 2, H / 2, D / 2, yaw)
    # La ruta: por el borde de la primera, a lo largo de la pared, al principio de la segunda.
    leg = pl.route.pop()
    if len(pl.route) and pl.route[-1].get("on") == leg.get("on") and leg["k"] == "run" and after["len"] > 3.6:
        pl.route.pop()
    pl.go("run", ax - ux * 0.5, before["top"], az - uz * 0.5, on="borde", near=0.7)
    pl.go("wallrun", bx + ux * 0.8, after["top"], bz + uz * 0.8, on=look, hold=9)
    if after["len"] > 3.6:
        e = after["len"] / 2 - 0.7
        dx, dz = after["dir"]
        pl.go("run", after["x"] + dx * e, after["top"], after["z"] + dz * e, on="pared")
    return w


def lamp(pl: Plan, mid: str, x: float, y: float, z: float, yaw: float, length: float, angle: float, period: float, phase: float = 0.0, look: str = "lamp", hit: float = 0.95, stage: int = 0) -> None:
    """Un péndulo que da: `y`, el centro del bulto en lo más bajo; se balancea hacia su X."""
    pl.movers.append({"id": mid, "model": look, "scale": 1.0, "yaw": round(yaw % 360, 2), "p": [round(x, 3), round(y, 3), round(z, 3)], "stage": stage, "crumble": None,
                      "mover": {"kind": "swing", "period": period, "phase": phase, "length": length, "angle": angle, "hit": hit}})


def stage3(pl: Plan, a0: float) -> None:
    """El salón: se corre por los cuadros, se esquivan las lámparas y se va deprisa por los libros, que ceden."""
    t = Track(pl, 3, a0, 1, 80.0, r=8.2)
    t.put("coffee_table", 4.0, 80.6, 0.0, r=8.9, along="d")
    # El sofá: se entra por un brazo, se corre por los cojines y se sale saltando el otro.
    f = t.put("sofa", 3.2, 81.7, 1.5, go=None)
    dx, dz = f["dir"]
    for d, up in ((-3.85, 0.86), (0.0, 0.0), (3.85, 0.86)):
        pl.go("run", f["x"] + dx * d, 81.7 + up, f["z"] + dz * d, on="sofa")
    a = t.put("tv_wood", 5.0, 83.9, 1.5)
    b = t.put("commode", 1.25, 83.6, 7.2)
    wallrun(pl, t, a, b, (7.6, 4.5, 0.2), "painting1")
    u = t.put("ukulele", 14.0, 84.8, 1.5, along="d", flip=True, hint={"near": 1.0})
    # La lámpara cruza por encima del mástil del ukelele, que es por donde se va en equilibrio.
    dx, dz = u["dir"]
    lx, lz = u["x"] + dx * 1.6, u["z"] + dz * 1.6
    lamp(pl, "lampara1", lx, 85.95, lz, u["a"] - 90, 6.5, 40, 3.0, 0.0, stage=3)
    pl.route[-1]["clear"] = "lampara1"
    t.put("boombox", 5.5, 86.0, 1.5)
    t.put("bust", 7.2, 87.3, 1.85)
    for k in range(6):
        t.move(f"libro{k + 1}", "book", 1.0, 88.3 + 0.95 * k, 1.85 if k else 1.8, crumble={"after": 0.55, "back": 4.0}, dr=(0.9 if k % 2 else -0.8), twist=8 if k % 2 else -8, tint=k)
    t.put("tv_grey", 6.0, 94.2, 1.6)
    # El ventilador: tumbado, sopla hacia arriba y sube once metros.
    f = t.put("boxfan", 1.0, 94.4, 1.6, go=None)
    pl.wind(f["x"], 94.4, 105.6, f["z"], 1.25, 1.25, (0, 9.2, 0), look="air")
    pl.go("wind", f["x"], 94.6, f["z"], on="ventilador", top=105.6)
    t.half = 0.7
    s = t.put("bookshelf", 3.0, 105.0, 1.8)
    # La tirolina: del lomo de la estantería al otro lado de la grúa.
    dx, dz = s["dir"]
    a0 = t.a + 10
    x0, z0 = polar(a0, R)
    x1, z1 = polar(a0 + 138, R)
    pl.zip((x0, 107.9, z0), (x1, 103.9, z1), 10.0)
    pl.go("zip", x0, 107.9 - 2.2, z0, on="tirolina")
    t.a, t.half = a0 + 138, 0.2
    t.put("ottoman", 3.6, 101.0, 0.6, up=13.6, sound="soft")
    a = t.put("round_table", 2.6, 106.6, 1.5)
    b = t.put("cabinet_white", 2.8, 106.4, 7.4)
    wallrun(pl, t, a, b, (7.8, 4.6, 0.2), "painting2")
    t.put("clock", 2.9, 109.2, 1.0, hint={"wall": 1})
    t.move("reloj1", "clock_wall", 7.4, 110.6, 1.9, {"kind": "spin", "period": 3.6, "turn": 1})
    # (Con el palo corto: por debajo pasa quien sale del ventilador hacia la estantería.)
    t.move("reloj2", "clock_wall", 6.2, 111.9, 2.0, {"kind": "spin", "period": 3.0, "turn": -1}, pole=0.5)
    t.put("alarm", 19.0, 113.2, 1.7, up=16.4, sound="bell")


def stage4(pl: Plan, a0: float) -> None:
    """El cuarto de los juguetes: casi todo se mueve; hay que mirar y salir a tiempo."""
    t = Track(pl, 4, a0, -1, 120.0, r=8.2)
    t.put("duck", 11.5, 121.5, 0.0, r=8.9, along="d", up=10.5, sound="squeak")
    t.move("diana", "dartboard", 8.5, 124.6, 1.8, {"kind": "spin", "period": 5, "turn": -1})
    t.put("bat", 9.0, 125.5, 1.4, along="d", hint={"near": 0.9})
    t.move("cubo1", "block", 1.0, 125.6, 1.4, {"kind": "line", "to": ("up", 2.4), "period": 4.8, "hold": 0.08}, hint={"rise": 1.5})
    t.move("cubo2", "block", 1.0, 127.4, 1.65, {"kind": "line", "to": ("up", 2.4), "period": 4.8, "hold": 0.08, "phase": 0.5}, hint={"rise": 1.5})
    t.move("cubo3", "block", 1.0, 129.2, 1.65, {"kind": "line", "to": ("up", 2.4), "period": 4.8, "hold": 0.08, "phase": 0.0}, hint={"rise": 1.5})
    for k in range(5):
        t.move(f"ficha{k + 1}", "domino", 1.0, 131.0 + 0.55 * k, 2.1 if k else 1.5, crumble={"after": 0.5, "back": 4.0}, dr=(0.9 if k % 2 else -0.7))
    # El tren: da la vuelta entera por fuera de todo; se coge en un andén y se baja más adelante.
    c = t.put("cassette", 14.0, 133.9, 1.8)
    a0 = t.a
    ids = train(pl, 134.6, TRAIN_R, 17.5)
    pl.go("train", *polar3(a0, TRAIN_R, 134.6), on="tren", mover=ids, reach=3.3, rise=1.4, max=24, stand=[round(v, 2) for v in polar(a0, c["r"] + c["wid"] / 2 - 0.4)])
    a1 = a0 - 105
    pl.go("ride", *polar3(a1 + 6, TRAIN_R, 134.6), on="tren", mover=ids, until=round(a1 % 360, 1), max=20)
    t.a, t.half, t.r = a1, 0.0, R
    t.put("desk", 3.6, 135.4, 0.0, flip=True)
    t.put("pencil", 1.0, 136.4, 1.5, hint={"near": 0.9})
    t.put("pencil", 1.0, 137.4, 1.5, dr=0.6, hint={"near": 0.9})
    t.put("chair_school", 3.6, 138.6, 1.5, flip=True)
    t.put("desk", 3.8, 141.5, 0.9, flip=True)
    # El columpio: se coge cuando viene y se suelta al otro lado.
    seat = TRASTOS["swing_seat"].w / 2
    t.move("columpio", "swing_seat", 1.0, 141.2, 4.4, None)
    pl.movers[-1]["mover"] = {"kind": "swing", "period": 5.8, "phase": 0.0, "length": 9.0, "angle": 24}
    pl.route[-1].update(mover="columpio", reach=round(t.gap + seat + 1.6 - 3.66, 2), rise=1.7)
    t.half = seat + 3.1
    e = t.put("elephant", 40.0, 142.6, 0.9)
    pl.route[-1]["wait"] = round(t.gap + seat + e["len"] / 2 + 0.6, 2)
    b = t.put("chess", 9.4, 143.9, 1.8)
    # La pelota: cruza por mitad del tablero.
    lamp(pl, "pelota", b["x"], 145.35, b["z"], b["a"] - 90, 8.0, 42, 3.1, 0.25, look="ball", hit=1.15, stage=4)
    pl.route[-1]["clear"] = "pelota"
    t.put("cassette", 14.0, 145.0, 1.6, along="d")
    t.put("stool", 3.6, 147.6, 0.9)
    t.put("block", 1.0, 148.9, 1.6)
    t.put("pillow", 7.5, 149.9, 1.8, up=17.8, sound="soft")


def polar3(a: float, r: float, y: float) -> tuple[float, float, float]:
    x, z = polar(a, r)
    return x, y, z


TRAIN_R = 12.2   # la vía, por fuera de todo lo demás


def train(pl: Plan, top: float, r: float, period: float) -> list[str]:
    """Tres trenes de juguete, seguidos, dando la vuelta a la grúa por su vía. Devuelve sus vagones."""
    w = TRASTOS["wagon"]
    ids: list[str] = []
    for n in range(3):
        for k in range(3):
            a = 120 * n + k * math.degrees(2.75 / r)
            name = "loco" if k == 0 else "wagon"
            # El sentido de la marcha es el de la ruta (los ángulos bajan): la máquina, delante.
            x, z = polar(a, r)
            t_top = top if name == "wagon" else top + (TRASTOS["loco"].top * TRASTOS["loco"].h - w.top * w.h)
            mid = f"tren{n + 1}{k}" if (n, k) != (0, 1) else "tren"
            if k:
                ids.append(mid)
            pl.mover(mid, name, 1.0, x, z, t_top, a + (180 if k else 0), {"kind": "spin", "period": period, "around": [round(AX - x, 3), 0, round(AZ - z, 3)], "turn": -1}, None, stage=4, tint=k + 3 * n)
    pl.rail = {"y": top - w.top * w.h, "r": r}
    return ids


GUST = {"every": 6.0, "on": 2.2, "phase": 0.0}   # las rachas de las antenas


def gusty(pl: Plan, n: dict, gust: dict) -> None:
    """Rachas de lado, hacia fuera, a lo largo de una viga: se espera a que pasen o se va agachado."""
    ox, oz = math.sin(math.radians(n["a"])), math.cos(math.radians(n["a"]))
    pl.wind(n["x"], n["top"] - 0.6, n["top"] + 3.4, n["z"], n["len"] / 2, 3.0, (ox * 9, 0, oz * 9), yaw=n["yaw"], gust=gust, look="gust")
    pl.route[-1]["gust"] = pl.route[-2]["gust"] = gust


def stage5(pl: Plan, a0: float) -> None:
    """La azotea: viento, cosas pequeñas y huecos largos. Aquí ya no se perdona casi nada."""
    t = Track(pl, 5, a0, 1, 160.0, r=8.2)
    t.put("aircon", 4.0, 161.0, 0.0, r=8.8)
    # La antena: una viga con rachas de lado (cada seis segundos, dos).
    n = t.put("antenna", 1.0, 161.6, 1.6, hint={"near": 0.8})
    gusty(pl, n, GUST)
    for k in range(5):
        t.move(f"teja{k + 1}", "tile", 1.0, 162.4 + 0.9 * k, 2.15 if k else 1.7, crumble={"after": 0.38, "back": 4.0}, dr=(0.9 if k % 2 else -0.7))
    # La chimenea: dos tiros a metro y medio; de uno a otro rebotando, y arriba.
    t.put("utility", 2.7, 167.0, 2.2)
    chimney(pl, t, 1.7)
    # Las aspas del ventilador de techo, como un tiovivo.
    fan(pl, t, "aspas", 173.0, 4.8, 6.6)
    t.put("aircon", 3.6, 173.8, 1.0, hint={"blades": "aspas"})
    t.put("propane", 5.4, 174.6, 3.5, up=16.4, sound="rocket")
    t.put("stool", 3.0, 182.6, 2.2, hint={"near": 0.8})
    t.move("cubo_a", "bucket", 1.0, 183.4, 1.2, {"kind": "line", "to": ("along", 3.6), "period": 4.0, "hold": 0.06}, hint={})
    t.half += 3.6
    t.move("cubo_b", "bucket", 1.0, 184.6, 1.6, {"kind": "line", "to": ("up", 3.0), "period": 4.0, "hold": 0.06, "phase": 0.5}, hint={"rise": 1.4})
    a = t.put("utility", 2.7, 186.6, 1.8)
    b = t.put("aircon", 3.4, 186.2, 8.8)
    wallrun(pl, t, a, b, (8.2, 4.6, 0.3), "billboard")
    n = t.put("antenna", 1.0, 187.2, 1.8, hint={"near": 0.8})
    gusty(pl, n, {**GUST, "phase": 0.4})
    t.put("stool", 3.0, 187.8, 1.7, hint={"near": 0.8})
    f = t.put("boxfan", 1.0, 188.0, 1.6, go=None)
    pl.wind(f["x"], 188.0, 201.6, f["z"], 1.25, 1.25, (0, 9.4, 0), look="air")
    pl.go("wind", f["x"], 188.2, f["z"], on="corriente", top=201.0)


def chimney(pl: Plan, t: Track, gap: float) -> None:
    """Dos tiros de ladrillo, uno a cada lado del camino: por medio se sube rebotando; se sale por lo alto del de fuera."""
    H = 5.4
    depth, thick = 2.6, 1.7
    a = t.step(depth, 0.5, t.r)
    y0 = t.y
    yaw = t.yaw(a, "x", False)
    ends = []
    for side in (-1, 1):
        r = t.r + side * (gap / 2 + thick / 2)
        x, z = polar(a, r)
        pl.box(x, y0 - 1.5 + (H + 1.5) / 2, z, depth / 2, (H + 1.5) / 2, thick / 2, yaw)
        pl.walls.append({"look": "chimney", "size": [depth, H + 1.5, thick], "x": x, "y": y0 - 1.5, "z": z, "yaw": yaw, "stage": 5})
        ends.append((x, z))
    # Y otro cerrando el fondo: quien entra corriendo no se sale por el otro lado.
    back = 1.1
    bx, bz = polar(a + t.turn * math.degrees(math.atan2(depth / 2 + back / 2, t.r)), t.r)
    pl.box(bx, y0 - 1.5 + (H + 1.5) / 2, bz, back / 2, (H + 1.5) / 2, gap / 2, yaw)
    pl.walls.append({"look": "chimney", "size": [back, H + 1.5, gap], "x": bx, "y": y0 - 1.5, "z": bz, "yaw": yaw, "stage": 5})
    # El suelo de en medio (donde se empieza a rebotar).
    x, z = polar(a, t.r)
    pl.box(x, y0 - 0.15, z, depth / 2, 0.15, gap / 2, yaw)
    pl.walls.append({"look": "plank", "size": [depth, 0.3, gap], "x": x, "y": y0 - 0.3, "z": z, "yaw": yaw, "stage": 5})
    pl.go("run", x, y0, z, on="chimenea", near=0.6)
    pl.go("chimney", ends[1][0], y0 + H, ends[1][1], on="chimenea", yaw=round(yaw, 1), c=[round(x, 2), round(z, 2)], near=1.0)
    t.a, t.half, t.y = a, depth / 2, y0 + H
    t.r = t.r + gap / 2 + thick / 2
    t.last = {"a": a, "r": t.r, "x": ends[1][0], "z": ends[1][1], "top": y0 + H, "len": depth, "dir": t.dir(a), "yaw": yaw}


def fan(pl: Plan, t: Track, mid: str, top: float, scale: float, period: float) -> None:
    """Un ventilador de techo del revés no: colgado, con sus cuatro aspas girando despacio; se cruza por ellas y por el centro."""
    f = TRASTOS["fan"]
    reach = f.w * scale / 2
    a = t.step(reach * 2, 0.7, R - 0.6)
    x, z = polar(a, R - 0.6)
    base = top - 0.285 * f.h * scale
    mv = {"kind": "spin", "period": period, "turn": 1}
    up = top - base
    it = {"id": mid, "model": "fan", "scale": scale, "yaw": 0.0, "mover": mv, "crumble": None, "p": [round(x, 3), round(base, 3), round(z, 3)], "stage": 5, "boxes": [], "top": round(up, 3)}
    # Cada aspa, con dos cajas (es curva): del buje a la punta.
    for q in range(4):
        th = math.radians(90 * q)
        for r0, r1, off, half in ((0.10, 0.32, 0.03, 0.062), (0.32, 0.5, 0.055, 0.055)):
            rc, hl = (r0 + r1) / 2 * f.w * scale, (r1 - r0) / 2 * f.w * scale
            # En su reposo, el aspa va hacia +Z (sur) y se curva hacia +X.
            lx, lz = off * f.w * scale, rc
            wx, wz = lx * math.cos(th) + lz * math.sin(th), -lx * math.sin(th) + lz * math.cos(th)
            it["boxes"].append([round(wx, 3), round(up - 0.09, 3), round(wz, 3), round(half * f.w * scale, 3), 0.09, round(hl, 3), 90 * q])
    hub = 0.10 * f.w * scale
    it["boxes"].append([0, round(up - 0.05, 3), 0, round(hub, 3), 0.25, round(hub, 3), 0])
    pl.movers.append(it)
    pl.go("run", x, top + 0.2, z, on="aspas", near=1.2)
    t.a, t.half, t.y, t.r = a, reach, top, R - 0.6


MAT_L, MAT_W, MAT_H = 5.4, 3.6, 0.7   # los colchones del pie
AWAY = 48.0   # a cuántos grados del final de un escenario empieza el siguiente
SALON_AT = 54.50974397887913   # dónde empieza el salón (fijo: así la cocina se cambia sin mover nada de lo de arriba)


def plan() -> Plan:
    pl = Plan()
    pl.box(AX, TOP / 2, AZ, MAST, TOP / 2, MAST)
    stage1(pl)
    # Al rellano se entra derecho; el escenario siguiente da la vuelta al revés y empieza apartado: encima
    # de lo que lanza hasta el rellano no puede haber nada (se daba con la cabeza en lo de arriba).
    for n, (stage, turn) in enumerate(((stage2, -1), (stage3, 1), (stage4, -1), (stage5, 1)), 1):
        a = ang(pl.route[-1]["p"])
        out = SALON_AT if n == 2 else a + turn * AWAY
        to_deck(pl, n, STAGE * n, a, out)
        stage(pl, out)
    a = ang(pl.route[-1]["p"])
    to_deck(pl, 5, TOP, a, a + 60)
    clutter(pl)
    dress(pl)
    brackets(pl)
    crane(pl)
    return pl


# La pluma: a qué altura, hasta dónde llega y dónde cuelga el rótulo (lo dibuja trastorre_forja.py).
JIB_Y, JIB = 193.4, 29.0
SIGN_Z, SIGN_W, SIGN_H = 20.0, 15.5, 3.4


def crane(pl: Plan) -> None:
    """Lo sólido de la pluma, el contrapeso, la cabina y el rótulo: a la pluma se puede bajar desde arriba y pasear hasta la punta."""
    for k in range(4):
        z0, z1 = MAST + (JIB - MAST) * k / 4, MAST + (JIB - MAST) * (k + 1) / 4
        t = (k + 0.5) / 4
        w, h = 0.62 + (0.34 - 0.62) * t, 1.5 + (0.7 - 1.5) * t
        pl.box(AX, JIB_Y + h / 2, AZ + (z0 + z1) / 2, w * 0.8, h / 2, (z1 - z0) / 2)
    pl.box(AX, JIB_Y + 0.75, AZ - 5.9, 0.5, 0.75, 4.7)
    pl.box(AX, JIB_Y - 0.15, AZ - 9.1, 0.85, 1.15, 1.45)
    pl.box(AX + 2.0, JIB_Y - 1.3, AZ + 1.6, 0.8, 1.1, 1.05)
    pl.box(AX, JIB_Y - 2.2 - SIGN_H / 2, AZ + SIGN_Z, SIGN_W / 2, SIGN_H / 2, 0.1)
    # Y el tablón de abajo.
    ox, oz = rot(INFO["yaw"], 0.0, -0.1)
    top = INFO["y0"] + INFO["h"]
    pl.box(INFO["p"][0] + ox, top / 2, INFO["p"][1] + oz, INFO["w"] / 2, top / 2, 0.1, INFO["yaw"])


def ang(p) -> float:
    return math.degrees(math.atan2(p[0] - AX, p[2] - AZ))


#: Lo que cuelga cerca de la grúa en cada escenario, sin ser de la ruta: hace bulto y, a veces, salva una caída.
CLUTTER = {
    1: [("hutch", 1.5), ("barrel", 2.4), ("suitcase_b", 4.2), ("crate", 2.4), ("cardboard_box", 4.6), ("bench", 2.6), ("tyre", 4.4)],
    2: [("stove", 2.8), ("pot", 7.5), ("microwave", 2.8), ("cake", 11.0), ("kettle", 7.0), ("cardboard_box", 3.6), ("dining_table", 1.5)],
    3: [("ottoman", 3.0), ("tv_wood", 4.6), ("clock", 1.7), ("boombox", 4.4), ("bookshelf", 1.9), ("tv_grey", 5.4), ("cabinet_white", 2.2)],
    4: [("stool", 4.0), ("elephant", 20.0), ("cassette", 11.0), ("desk", 2.8), ("duck", 8.0), ("chair_school", 2.8), ("block", 1.0)],
    5: [("utility", 2.3), ("aircon", 3.2), ("stool", 3.4), ("propane", 4.2), ("aircon", 3.4), ("utility", 2.0), ("cardboard_box", 3.4)],
}


#: Lo que cuelga por debajo de donde se apoya de verdad (el tubo del aire acondicionado), en partes de su escala.
FOOT = {"aircon": 0.185}


def brackets(pl: Plan) -> None:
    """
    Lo que lo sujeta todo: un brazo de la grúa por debajo de cada cosa (o por encima, si cuelga), con su
    travesaño a lo largo de lo que aguanta. Son vigas de verdad: quien cae en una, se queda.
    """
    def arm(stage: int, x: float, z: float, y: float, width: float = 0.0, yaw: float | None = None, drop: float = 2.6, r: float | None = None) -> None:
        a, rr = ang((x, y, z)), math.hypot(x - AX, z - AZ)
        r = rr if r is None else r
        pl.arms.append({"stage": stage, "a": round(a, 2), "r": round(r, 3), "y": round(y, 3), "width": round(width, 3), "yaw": round(a if yaw is None else yaw, 2), "drop": drop})
        inner = MAST + 0.05
        cx, cz = polar(a, (inner + r + 0.12) / 2)
        pl.box(cx, y - 0.12, cz, 0.09, 0.12, (r + 0.12 - inner) / 2, a)

    for it in pl.pieces:
        if it.get("deco"):
            continue
        t = TRASTOS[it["model"]]
        w, d = t.w * it["scale"], t.d * it["scale"]
        y = it["y"] + FOOT.get(it["model"], 0.0) * it["scale"]
        if y < 0.4:
            continue  # apoyado en el suelo
        arm(it["stage"], it["x"], it["z"], y, 0.72 * max(w, d), it["yaw"] + (0 if w >= d else 90))
    for w in pl.walls:
        L, H, _ = w["size"]
        r = math.hypot(w["x"] - AX, w["z"] - AZ)
        if w["look"] == "plank":
            continue
        if w["look"].startswith("painting") and r < R - 0.3:
            arm(w["stage"], w["x"], w["z"], w["y"] + H / 2, 1.2, w["yaw"])  # por detrás
        else:
            arm(w["stage"], w["x"], w["z"], w["y"], L * 0.6, w["yaw"], r=r - (0.0 if w["look"] == "chimney" else 0.1))
    for m in pl.movers:
        x, y, z = m["p"]
        name, mv, n = m["model"], m.get("mover") or {}, m["stage"]
        if name in ("plate", "clock_wall", "dartboard"):
            arm(n, x, z, y - m.get("pole", POLE))                   # encima de un palo, como los malabaristas
        elif name in ("lamp", "ball"):
            arm(n, x, z, y + mv["length"] + 0.3)                    # colgado
        elif name == "swing_seat":
            arm(n, x, z, y + mv["length"] + 0.3, 2.4, m["yaw"])
        elif name == "fan":
            arm(n, x, z, y + m["top"] + FAN_ROD, drop=0)
        elif name == "drawer":
            arm(n, x, z, y - m["half"][1] - 0.18, 2.2, r=math.hypot(x - AX, z - AZ) + 1.0)
        elif name == "block" or m["id"] == "cubo_b":
            arm(n, x, z, y - m["half"][1] - 0.12)                   # un émbolo
        elif m["id"] == "cubo_a":
            for t in (0.12, 0.88):                                  # un carril
                arm(n, x + mv["to"][0] * t, z + mv["to"][2] * t, y - m["half"][1] - 0.22)
        elif name in ("book", "domino", "tile"):
            arm(n, x, z, y - m["half"][1] - 0.02, 1.24 * m["half"][0], m["yaw"])
    # La vía del tren: por donde, a esa altura, no se pisa.
    for a in RAIL_ARMS:
        x, z = polar(a, pl.rail["r"])
        arm(4, x, z, pl.rail["y"] - 0.6, drop=4.2)


POLE = 2.4       # el palo de lo que da vueltas encima de uno (si no se dice otra cosa, `pole`)
FAN_ROD = 5.4    # el ventilador de techo cuelga de un tubo largo: por debajo del brazo se pasa de pie
RAIL_ARMS = (150, 175, 200, 225, 250)


def hint_at(pl: Plan, on: str, dy: float) -> tuple[tuple, tuple]:
    """El cartel de una pista: desde dónde se lee (el sitio de antes) y dónde va."""
    k = next(i for i, leg in enumerate(pl.route) if leg.get("on") == on)
    p, q = pl.route[k - 1]["p"], pl.route[k]["p"]
    sx, sz = polar(ang(p) + ((ang(q) - ang(p) + 540) % 360 - 180) * 0.75, R - 3.4)
    return tuple(p), (sx, p[1] + dy, sz)


def clutter(pl: Plan) -> None:
    """Trastos al otro lado de por donde va la ruta a esa altura, entre ella y la grúa."""
    def at_height(y: float) -> float:
        """Por qué ángulo va la ruta a la altura y."""
        prev = None
        for leg in pl.route:
            if leg.get("on") == "rellano":
                continue
            if leg["p"][1] >= y:
                return ang(leg["p"])
            prev = leg
        return ang(prev["p"])

    riders = [tuple(w["p"][c] + w["to"][c] * k / 40 for c in range(3)) for w in pl.zips for k in range(41)]
    # De los ojos de quien va a leer una pista a su cartel.
    views = []
    for on, dy, _ in HINTS:
        (x0, y0, z0), (x1, y1, z1) = hint_at(pl, on, dy)
        views += [(x0 + (x1 - x0) * k / 12, y0 + 1.9 + (y1 - y0 - 1.9) * k / 12, z0 + (z1 - z0) * k / 12) for k in range(13)]
    for n, items in CLUTTER.items():
        for i, (name, scale) in enumerate(items):
            top = STAGE * (n - 1) + 7.5 + 4.3 * i
            t = TRASTOS[name]
            a = at_height(top) + 180 + (28 if i % 2 else -28)
            r = 5.2 + 0.35 * (i % 3)
            size = 0.55 * math.hypot(t.w, t.d) * scale
            low = top - t.top * t.h * scale
            # Fuera de por donde pasa quien va en la tirolina (cuelga dos metros por debajo del cable) y sin tapar una pista.
            for k in range(14):
                x, z = polar(a, r)
                if all(math.hypot(x - q[0], z - q[2]) > size + 0.9 or q[1] + 0.4 < low or q[1] - 2.6 > top + 0.8 for q in riders) and all(
                    math.hypot(x - q[0], z - q[2]) > size + 0.4 or q[1] < low - 0.5 or q[1] > low + t.h * scale + 0.5 for q in views
                ):
                    break
                a += 25
            pl.model(name, scale, x, z, low, a + (20 if i % 2 else -15), stage=n, clutter=True)


def dress(pl: Plan) -> None:
    """
    Lo que no es de la ruta: los colchones del pie, y en cada rellano, al otro lado de la grúa, el enano
    que guarda el sitio y algún trasto de su escenario. Arriba del todo, una farola y una silla de plástico.
    """
    def put(name: str, scale: float, a: float, r: float, y: float, yaw: float, stage: int) -> None:
        x, z = polar(a, r)
        pl.model(name, scale, x, z, y, yaw, stage=stage, deco=True)

    # Al pie: el suelo de la mudanza y un aro de colchones por donde caen casi todos.
    for k in range(9):
        a = 40 + 35 * k
        x, z = polar(a, 9.6)
        pl.box(x, MAT_H / 2, z, MAT_L / 2, MAT_H / 2, MAT_W / 2, a)
        pl.bounces.append({"p": [round(x, 3), MAT_H, round(z, 3)], "yaw": round(a % 360, 2), "half": [MAT_L / 2 - 0.1, MAT_W / 2 - 0.1], "up": 6.5, "keep": 0.5, "sound": "soft"})
        pl.mats.append({"x": x, "z": z, "yaw": a})
    put("cardboard_box", 3.4, 200, 5.4, 0.0, 30, 1)
    put("cardboard_box", 2.6, 224, 5.0, 0.0, 65, 1)
    put("wet_sign", 2.6, 24, 6.2, 0.0, 190, 1)
    # Las llegadas a cada rellano: por dónde se entra (cp) y hacia dónde gira el escenario siguiente.
    extras = {1: ("lifebuoy", 2.2), 2: ("lemon", 12.0), 3: ("lamp_desk", 1.6), 4: ("elephant", 12.0)}
    for d in pl.decks:
        n, y = d["stage"], d["y"]
        a = next(ang(leg["p"]) for leg in pl.route if leg.get("cp") == n)
        away = a + 180 + (24 if n % 2 else -24)
        if n < 5:
            put("gnome", 2.4, away, 3.4, y, away, n)
            put(extras[n][0], extras[n][1], away + 52, 3.5, y, away + 52, n)
            put("cardboard_box", 1.6, away - 48, 3.6, y, away - 20, n)
        else:
            # La broma: después de doscientos metros de trastos gigantes, una silla de verdad.
            put("street_lamp", 1.0, away, 3.9, y, away + 180, n)
            put("monobloc", 1.0, away - 16, 2.9, y, away - 16, n)
            # Su asiento va en su propia caja, marcada: así hay donde sentarse.
            pl.seats.append(pl.boxes.pop(-2))
            put("cat", 1.0, away - 36, 3.0, y, away - 30, n)
            put("watering_can", 1.0, away + 26, 3.1, y, away + 70, n)


def headroom(pl: Plan) -> list[str]:
    """Dónde se daría con la cabeza: lo que cuelga demasiado bajo encima de cada sitio y de cada salto de la ruta."""
    solid = [tuple(b) for b in pl.boxes]
    for m in pl.movers:
        if m.get("half"):
            solid.append((*m["p"], *m["half"], m["yaw"]))
        for b in m.get("boxes", []):
            ox, oz = rot(m["yaw"], b[0], b[2])
            solid.append((m["p"][0] + ox, m["p"][1] + b[1], m["p"][2] + oz, *b[3:6], m["yaw"] + b[6]))

    def above(x: float, y: float, z: float) -> float:
        low = math.inf
        for cx, cy, cz, hx, hy, hz, yaw in solid:
            if cy - hy < y + 0.5 or cy - hy > low:
                continue
            lx, lz = rot(-yaw, x - cx, z - cz)
            if abs(lx) < hx + 0.3 and abs(lz) < hz + 0.3:
                low = cy - hy
        return low - y

    out = []
    for w in pl.winds:
        # Un chorro que sube: nada por medio, de abajo a donde se queda uno flotando (y su cabeza).
        x, y, z = w["p"]
        if w["v"][1] < 4:
            continue
        y0, y1 = y - w["half"][1] + 1.0, y + w["half"][1] + 1.8
        for cx, cy, cz, hx, hy, hz, yaw in solid:
            lx, lz = rot(-yaw, x - cx, z - cz)
            if cy + hy > y0 and cy - hy < y1 and abs(lx) < hx + 1.1 and abs(lz) < hz + 1.1:
                out.append(f"el chorro de y={y - w['half'][1]:.1f} se da con algo a los {cy - hy:.1f} m")
                break
    for i, leg in enumerate(pl.route):
        x, y, z = leg["p"]
        q = pl.route[i + 1]["p"] if i + 1 < len(pl.route) else None
        if leg["k"] == "wind" and q and q[1] < leg["top"] + 0.5:
            # Del chorro se sale lanzado: de lo alto a lo siguiente, con dos metros más por encima.
            for t in (0.0, 0.25, 0.5, 0.75):
                room = above(x + (q[0] - x) * t, leg["top"], z + (q[2] - z) * t)
                if room < 4.2:
                    out.append(f"{i} saliendo de {leg.get('on', '')} hacia {pl.route[i + 1].get('on', '')}: hay {room:.1f} m por encima y hacen falta 4,2")
                    break
        # Un salto (1,7 m) con el cuerpo de pie, o lo que suba lo que bota.
        need = leg["up"] ** 2 / 30 + 1.9 if leg.get("up") else 3.5
        room = above(x, y, z)
        if room < need and not (leg["k"] in ("wind", "chimney") or leg.get("on") == "rellano"):
            out.append(f"{i} {leg['k']} {leg.get('on', '')} y={y:.1f}: hay {room:.1f} m y hacen falta {need:.1f}")
        if i and leg["k"] == "run" and pl.route[i - 1]["k"] == "run":
            px, py, pz = pl.route[i - 1]["p"]
            if (px, pz) != (x, z) and pl.route[i - 1].get("on") != leg.get("on"):
                room = above((x + px) / 2, max(y, py) - 0.2, (z + pz) / 2) + 0.2
                if room < 3.4:
                    out.append(f"{i} salto a {leg.get('on', '')} y={y:.1f}: a mitad hay {room:.1f} m")
    return out


def look(p, q) -> float:
    """El giro del protocolo (0 = norte) de quien está en `p` mirando a `q`."""
    return round(math.degrees(math.atan2(-(q[0] - p[0]), -(q[2] - p[2]))), 1)


#: Los escenarios: su nombre y lo difíciles que son.
STAGES = [
    ("easy", {"es": "El trastero", "en": "The storage room", "pt": "O depósito"}),
    ("medium", {"es": "La cocina", "en": "The kitchen", "pt": "A cozinha"}),
    ("hard", {"es": "El salón", "en": "The living room", "pt": "A sala"}),
    ("hard", {"es": "El cuarto de los juguetes", "en": "The toy room", "pt": "O quarto dos brinquedos"}),
    ("expert", {"es": "La azotea", "en": "The rooftop", "pt": "O terraço"}),
]
GRADE = {"easy": ("FÁCIL", "EASY"), "medium": ("MEDIO", "MEDIUM"), "hard": ("DIFÍCIL", "HARD"), "expert": ("TRYHARD", "TRYHARD")}
STAGE_COLOR = ["#38d39f", "#2fd6ff", "#ffc83d", "#ff8a3d", "#ff3d81"]
START = (AX, 0.0, AZ + 13.6)

#: Cómo se nombra el modelo de algo que se mueve (lo forjado, con sus variantes; lo demás, de tools/models/trastos).
def mover_piece(m: dict) -> str:
    name = m["model"]
    if name in ("book", "wagon"):
        return f"trasto_{name}_{m.get('tint', 0) % 3}"
    if name == "block":
        return f"trasto_block_{int(m['id'][-1]) - 1}"
    if m["id"] == "cubo_b":
        return "trasto_bucket_up"
    return f"trasto_{name}"


HANG = {"lamp": 3.1, "ball": 10.4}   # a qué escala van los bultos de los péndulos


def lift_stop(pl: Plan, i: int) -> tuple[tuple[float, float, float], list[float]]:
    """
    Dónde deja el montacargas en el rellano `i` y qué es lo siguiente: mirándolo, con la cámara (que va unos
    metros por detrás) también sobre el rellano y no dentro de la grúa, y sin nada delante.
    """
    k = next(k for k, leg in enumerate(pl.route) if leg.get("cp") == i)
    q = next(leg for leg in pl.route[k:] if leg.get("on") != "rellano")["p"]
    stuff = [(it["x"], it["z"]) for it in pl.pieces if abs(it["y"] - STAGE * i) < 0.5 and not it.get("clutter")]

    def away(px, pz, ux, uz, long, cx, cz) -> float:
        """Lo cerca que pasa de (cx, cz) un tramo recto de `long` m."""
        t = max(0.0, min(long, (cx - px) * ux + (cz - pz) * uz))
        return math.hypot(px + ux * t - cx, pz + uz * t - cz)

    best = None
    for da in range(-120, 121, 4):
        for r in (3.4, 3.8, 4.1):
            x, z = polar(ang(q) + da, r)
            d = math.hypot(q[0] - x, q[2] - z)
            ux, uz = (q[0] - x) / d, (q[2] - z) / d
            back, front = away(x, z, -ux, -uz, 4.6, AX, AZ), away(x, z, ux, uz, d, AX, AZ)
            if front < 2.1 or any(away(x, z, ux, uz, 3.0, *s) < 1.0 for s in stuff):
                continue
            score = min(back, 3.2) - abs(da) * 0.004 - (0.6 if any(away(x, z, -ux, -uz, 4.0, *s) < 0.8 for s in stuff) else 0)
            if best is None or score > best[0]:
                best = (score, (x, STAGE * i, z))
    return best[1], q


def climb(pl: Plan) -> dict:
    """La torre como la siembra el servidor (climbs.ts), con todo respecto a su pie."""
    rel = lambda p: [round(p[0] - AX, 3), round(p[1], 3), round(p[2] - AZ, 3)]
    stages = []
    for i, (grade, name) in enumerate(STAGES):
        if i:
            at, nxt = lift_stop(pl, i)
            stages.append({"y": STAGE * i, "grade": grade, "name": name, "at": rel(at), "yaw": look(at, nxt)})
        else:
            stages.append({"y": 0, "grade": grade, "name": name, "at": rel(START), "yaw": 0})
    props = [{"piece": "trastorre_base", "p": [0, 0, 0], "yaw": 0}]
    for n in range(1, 6):
        y = STAGE * (n - 1)
        props += [{"piece": "trastorre_tramo", "p": [0, y, 0], "yaw": 0}, {"piece": f"trastorre_e{n}", "p": [0, y, 0], "yaw": 0},
                  {"piece": f"trastos_e{n}", "p": [0, y, 0], "yaw": 0, "near": 26}]
    props.append({"piece": "trastorre_pluma", "p": [0, JIB_Y, 0], "yaw": 0})
    props.append({"piece": "trastorre_puerta", "p": rel((GATE["p"][0], 0, GATE["p"][1])), "yaw": GATE["yaw"], "boxes": [[*p, *half, yaw] for p, half, yaw in GATE["boxes"]]})
    movers = []
    for m in pl.movers:
        e = {"id": m["id"], "piece": mover_piece(m), "p": rel(m["p"]), "yaw": m["yaw"]}
        scale = HANG.get(m["model"], m["scale"])
        if scale != 1:
            e["scale"] = scale
        if m.get("half"):
            e["half"] = m["half"]
        if m.get("boxes"):
            e["boxes"] = m["boxes"]
        if m.get("mover"):
            e["mover"] = m["mover"]
        if m.get("crumble"):
            e["crumble"] = m["crumble"]
        movers.append(e)
        if m["model"] in HANG:
            # Su cable, aparte (a su tamaño): el mismo vaivén, sin dar golpes.
            movers.append({"id": f"{m['id']}_cable", "piece": f"trasto_{m['model']}_cable", "p": rel(m["p"]), "yaw": m["yaw"], "mover": {k: v for k, v in m["mover"].items() if k != "hit"}})
    return {
        "id": "trastorre", "p": [AX, 0, AZ], "radius": RADIUS, "height": TOP, "stages": stages, "props": props,
        "solids": [rel(b[:3]) + b[3:] for b in pl.boxes],
        "seats": [rel(b[:3]) + b[3:] for b in pl.seats],
        "bounces": [{**b, "p": rel(b["p"])} for b in pl.bounces],
        "winds": [{**w, "p": rel(w["p"])} for w in pl.winds],
        "zips": [{**z, "p": rel(z["p"])} for z in pl.zips],
        "movers": movers,
    }


def write_climb(pl: Plan | None = None, path: str = CLIMBS) -> None:
    data = {"$comment": "Las torres que se suben (climb@1). Lo escribe la forja (tools/forge/trastorre.py): no lo edites a mano.", "vertical": [climb(pl or plan())]}
    with open(path, "w", encoding="utf-8") as f:
        f.write(pretty(data) + "\n")


def pretty(v, ind: int = 0) -> str:
    """JSON con una línea por elemento de las listas largas (para que los cambios se lean)."""
    pad = " " * (ind + 1)
    if isinstance(v, dict) and ind < 3:
        return "{\n" + ",\n".join(f"{pad}{json.dumps(k)}: {pretty(x, ind + 1)}" for k, x in v.items()) + "\n" + " " * ind + "}"
    if isinstance(v, list) and ind < 4 and v and isinstance(v[0], (dict, list)):
        return "[\n" + ",\n".join(pad + pretty(x, ind + 1) for x in v) + "\n" + " " * ind + "]"
    return json.dumps(v, ensure_ascii=False)


#: El tablón de abajo: dónde está, su giro, lo que mide y a qué altura empieza. Él y los marcadores van a los
#: lados de la salida, detrás de las últimas parcelas (que acaban en Z = −70): nada del sistema pisa una.
INFO = {"p": (AX - 17.5, AZ + 9.0), "yaw": 50.0, "w": 8.2, "h": 4.3, "y0": 0.55}
BOARDS = {"p": (AX + 17.5, AZ + 9.0), "yaw": 310.0, "size": (4.4, 3.4), "gap": 0.45}


#: La puerta que ahorra el paseo (portal@1): nada más entrar en el distrito, a la derecha de la avenida y
#: mirando a quien llega. Su marco de grúa y los trastos de al lado los forja trastorre_forja.py → puerta;
#: aquí, lo que abulta cada cosa (centro, medio tamaño y giro, respecto a la puerta).
GATE = {
    "p": (AX + 4.2, 135.5), "yaw": 344.0, "size": (3.2, 2.8), "plate": (4.7, 1.3), "plate_y": 3.95, "post": 1.86,
    "boxes": [((-1.86, 1.55, -0.3), (0.2, 1.55, 0.2), 0.0), ((1.86, 1.55, -0.3), (0.2, 1.55, 0.2), 0.0), ((0.0, 3.8, -0.3), (2.35, 0.8, 0.2), 0.0),
              ((3.35, 0.9, -0.75), (0.9, 0.9, 0.9), 14.0), ((3.3, 2.01, -0.7), (1.15, 0.21, 0.85), 52.0)],
}


def signs(pl: Plan) -> list[dict]:
    """
    Los carteles de la torre: su texto (label@1) y su placa (`plate`: ancho y alto), que forja
    trastorre_forja.py detrás. `mount`: en el tablón de abajo, atornillada a la grúa, en la punta de una
    barra o en un poste.
    """
    x, z = (round(v, 2) for v in INFO["p"])
    out = [
        {"text": {"es": "LA TRASTORRE\nDoscientos metros de trastos. Cinco escenarios, cada uno más difícil. Arriba del todo, una silla.",
                  "en": "THE JUNKSPIRE\nTwo hundred metres of junk. Five stages, each one harder. At the very top, a chair."},
         "p": [x, 3.55, z], "yaw": INFO["yaw"], "size": 0.42, "width": 7.4, "max_distance": 70, "mount": "board", "stage": 0},
        {"text": {"es": "EL MONTACARGAS\nTe sube al último escenario al que hayas llegado. Para el marcador solo cuenta subir desde abajo.",
                  "en": "THE HOIST\nIt takes you up to the last stage you reached. For the board, only climbs from the bottom count."},
         "p": [x, 1.55, z], "yaw": INFO["yaw"], "size": 0.26, "width": 7.2, "max_distance": 34, "mount": "board", "stage": 0},
    ]
    # El nombre de cada escenario, en la cara de la grúa que ve quien llega al rellano.
    for i, (grade, name) in enumerate(STAGES):
        es, en = GRADE[grade]
        text = {"es": f"{i + 1} · {name['es'].upper()}\n{es}", "en": f"{i + 1} · {name['en'].upper()}\n{en}"}
        side = 90 * round(ang(next(leg for leg in pl.route if leg.get("cp") == i)["p"]) / 90) if i else 0
        sx, sz = polar(side, MAST + 0.3)
        out.append({"text": text, "p": [round(sx, 2), round(STAGE * i + (2.5 if i else 3.3), 2), round(sz, 2)], "yaw": side % 360, "size": 0.28, "width": 2.8,
                    "max_distance": 26 if i else 40, "mount": "mast", "stage": i + 1, "plate": [3.0, 1.45]})
    # Lo nuevo de cada escenario, justo antes de hacerlo.
    for on, dy, text in HINTS:
        p, (sx, sy, sz) = hint_at(pl, on, dy)
        out.append({"text": text, "p": [round(sx, 2), round(sy, 2), round(sz, 2)], "yaw": round(look(p, (sx, 0, sz)) % 360, 1), "size": 0.2, "width": 2.6,
                    "max_distance": 17, "mount": "arm", "stage": int(p[1] // STAGE) + 1, "plate": [2.9, 0.75]})
    # Arriba del todo, junto a la silla.
    sx, sz = polar(-140, 3.4)
    out.append({"text": {"es": "TANTO PARA ESTO\nUna silla. Pero menudas vistas.", "en": "ALL THAT FOR THIS\nA chair. But what a view."},
                "p": [round(sx, 2), TOP + 1.55, round(sz, 2)], "yaw": 40, "size": 0.17, "width": 2.3, "max_distance": 16, "mount": "post", "stage": 5, "plate": [2.6, 0.85]})
    return out


def gate_label(dy: float, text: dict, size: float, style: str | None, **extra) -> dict:
    """Un rótulo de la puerta de la entrada, delante de su placa."""
    ox, oz = rot(GATE["yaw"], 0.0, -0.1)
    out = {"text": text, "p": [round(GATE["p"][0] + ox, 3), round(GATE["plate_y"] + dy, 2), round(GATE["p"][1] + oz, 3)], "yaw": GATE["yaw"], "size": size, "width": GATE["plate"][0] - 0.3, **extra}
    return {**out, "style": style} if style else out


def write_activities(path: str = ACTIVITIES, pl: Plan | None = None) -> None:
    """La contrarreloj, los marcadores, los carteles, la puerta y las luces de la torre en la ficha de Vertical (lo suyo lleva `trastorre: true`)."""
    pl = pl or plan()
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    a = data["vertical"]
    own = lambda e: e.get("trastorre")  # noqa: E731

    a["races"] = [r for r in a["races"] if not own(r)] + [{
        "id": "trastorre", "radius": 5.0,
        "start": {"p": [START[0], 0, START[2]], "radius": 2.2},
        "cps": [[AX, STAGE * n, AZ] for n in range(1, 5)],
        "finish": {"p": [AX, TOP, AZ], "radius": 5.0}, "trastorre": True,
    }]

    # Los dos marcadores, uno al lado del otro (de pie: su respaldo lo forja vertical.py con la ciudad).
    half = (BOARDS["size"][0] + BOARDS["gap"]) / 2
    boards = []
    for side, kind, title in ((-1, "height", {"es": "METROS · SEMANA", "en": "METRES · WEEK"}), (1, "race", {"es": "HASTA ARRIBA · SEMANA", "en": "TO THE TOP · WEEK"})):
        ox, oz = rot(BOARDS["yaw"], side * half, 0.0)
        boards.append({"kind": kind, "id": "trastorre", "period": "week", "p": [round(BOARDS["p"][0] + ox, 2), 2.7, round(BOARDS["p"][1] + oz, 2)], "yaw": BOARDS["yaw"],
                       "size": list(BOARDS["size"]), "title": title, "title_size": 0.36, "title_y": 2.0, "stand": True})
    a["boards"] = [b for b in a["boards"] if not own(b)] + [{**b, "trastorre": True} for b in boards]

    labels = [
        # El rótulo que cuelga de la pluma, por los dos lados: se lee desde la puerta del distrito.
        {"text": {"es": "LA TRASTORRE", "en": "THE JUNKSPIRE"}, "p": [AX, round(JIB_Y - 2.2 - SIGN_H / 2, 2), AZ + SIGN_Z + 0.14], "yaw": 0, "size": 2.1},
        {"text": {"es": "LA TRASTORRE", "en": "THE JUNKSPIRE"}, "p": [AX, round(JIB_Y - 2.2 - SIGN_H / 2, 2), AZ + SIGN_Z - 0.14], "yaw": 180, "size": 2.1},
        # El de la puerta de la entrada, en su placa.
        gate_label(0.24, {"es": "LA TRASTORRE", "en": "THE JUNKSPIRE"}, 0.42, "sign"),
        gate_label(-0.3, {"es": "200 metros de trastos hasta una silla", "en": "200 metres of junk up to a chair"}, 0.2, None, max_distance=45),
    ] + [{**{k: v for k, v in g.items() if k not in ("plate", "mount", "stage")}, "style": "sign"} for g in signs(pl)]
    a["labels"] = [b for b in a["labels"] if not own(b)] + [{**b, "trastorre": True} for b in labels]

    a["portals"] = [b for b in a.get("portals", []) if not own(b)] + [{
        "p": [round(GATE["p"][0], 2), GATE["size"][1] / 2, GATE["p"][1]], "yaw": GATE["yaw"], "size": list(GATE["size"]), "color": STAGE_COLOR[2],
        "title": {"es": "La Trastorre", "en": "The Junkspire"},
        "to": {"p": [AX, 0, AZ + 24.0], "yaw": 0}, "trastorre": True,
    }]
    lights = [{"p": [AX - 1.7, 3.2, round(AZ + 6.0, 2)], "color": "#ffd9a0", "intensity": 2.4, "range": 16}]
    lights += [{"p": [round(v, 2) for v in (polar(ang(next(leg for leg in pl.route if leg.get("cp") == n)["p"]) + 20, 2.6)[0], STAGE * n + 3.0, polar(ang(next(leg for leg in pl.route if leg.get("cp") == n)["p"]) + 20, 2.6)[1])], "color": ("#ffe2b0" if n == 5 else STAGE_COLOR[n]), "intensity": 2.6, "range": 14} for n in range(1, 6)]
    a["lights"] = [b for b in a.get("lights", []) if not own(b)] + [{**b, "trastorre": True} for b in lights]
    with open(path, "w", encoding="utf-8") as f:
        f.write(json.dumps(data, indent=2, ensure_ascii=False) + "\n")


#: Una pista la primera vez que sale cada cosa: (en qué tramo, a qué altura del cartel —que no tape lo que hay que mirar—, texto).
HINTS = [
    ("daybed", 1.7, {"es": "Las camas botan.", "en": "Beds bounce."}),
    ("vapor", 1.9, {"es": "El vapor te sube.", "en": "The steam lifts you."}),
    ("painting1", 1.9, {"es": "Salta junto al cuadro y corre por él.", "en": "Jump next to the painting and run along it."}),
    ("tirolina", 3.1, {"es": "Salta hacia el cable.", "en": "Jump for the cable."}),
    ("tren", 1.9, {"es": "Al tren, en marcha.", "en": "Hop on the moving train."}),
    ("antenna", 3.4, {"es": "Si sopla, agáchate o espera.", "en": "When it blows, crouch or wait."}),
    ("chimenea", 2.0, {"es": "De pared en pared.", "en": "Wall to wall."}),
]


def write_route(pl: Plan | None = None, path: str = ROUTE) -> None:
    """La ruta para el que la sube en las pruebas (apps/web/test/climb-bot.ts)."""
    with open(path, "w", encoding="utf-8") as f:
        f.write("[\n" + ",\n".join(json.dumps(leg, separators=(",", ":")) for leg in (pl or plan()).route) + "\n]\n")


def write_plan(pl: Plan, path: str) -> None:
    """Todo lo que hay que dibujar, para tools/models/trastos/prepare.mjs."""
    names = {it["model"] for it in pl.pieces} | {it["model"] for it in pl.movers}
    sizes = {n: {"w": t.w, "d": t.d, "h": t.h, "lay": t.lay} for n, t in TRASTOS.items() if n in names}
    data = {"axis": [AX, AZ], "stage": STAGE, "sizes": sizes, "pieces": pl.pieces, "movers": pl.movers, "walls": pl.walls, "hang": HANG}
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f)


if __name__ == "__main__":
    pl = plan()
    if len(sys.argv) > 2 and sys.argv[1] == "--plan":
        write_plan(pl, sys.argv[2])
        sys.exit()
    write_climb(pl)
    write_activities(pl=pl)
    write_route(pl)
    print("\n".join(headroom(pl)))
    for leg in pl.route if "-v" in sys.argv else []:
        x, y, z = leg["p"]
        a = math.degrees(math.atan2(x - AX, z - AZ))
        print(f"{leg['k']:7s} {leg.get('on',''):14s} y={y:6.2f} a={a:7.1f} r={math.hypot(x-AX, z-AZ):5.2f}")
