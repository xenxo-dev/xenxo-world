"""
El logo de xenxo como icono: la x de la marca (la «x» minúscula de Unbounded Bold, la letra de
la marca y de los títulos) en neón, de casi blanco arriba a la izquierda al cian de la marca abajo a la
derecha, con su resplandor, sobre noche. De aquí salen favicon.svg y los iconos de la app (PWA);
se generan, no se editan:

  python3 tools/icons/make.py

El mismo dibujo, a 1024 px, es el icono del servidor de Discord y la foto de perfil de las redes:

  python3 tools/icons/make.py --social <carpeta>
"""
from __future__ import annotations

import os
import sys

from PIL import Image, ImageChops, ImageDraw, ImageFilter

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
PUBLIC = os.path.join(ROOT, "apps", "web", "public")
OUT = os.path.join(PUBLIC, "icons")
SS = 4  # supermuestreo para bordes suaves

# La «x» de Unbounded Bold (OFL, la que va empaquetada con @fontsource), en unidades de la fuente
# (1000 por eme, y hacia arriba). Es un polígono: el glifo no tiene curvas. La misma x es el emblema
# del suelo de la plaza, donde se aparece (BRAND_X en tools/forge/props.py).
X = [
    (-12, 0), (228, 290), (3, 571), (230, 571), (361, 411), (492, 571),
    (716, 571), (487, 293), (732, 0), (500, 0), (357, 172), (216, 0),
]
X_BOX = (-12, 0, 732, 571)  # izquierda, abajo, derecha, arriba

# Colores de la marca (apps/web/src/index.css): neón #36d9ff y neón suave #9beaff; la noche, en
# degradado desde el centro.
NIGHT = [(0.0, (22, 32, 63)), (0.6, (10, 15, 34)), (1.0, (4, 6, 13))]
FACE = [(0.0, (233, 252, 255)), (0.45, (155, 234, 255)), (1.0, (54, 217, 255))]
NEON = (54, 217, 255)


def x_points(size: float, width: float) -> list[tuple[float, float]]:
    """La x centrada en un cuadrado de `size`, ocupando `width` (fracción) de su ancho."""
    x0, y0, x1, y1 = X_BOX
    k = size * width / (x1 - x0)
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    return [(size / 2 + (x - cx) * k, size / 2 - (y - cy) * k) for x, y in X]


def ramp(stops: list[tuple[float, tuple[int, int, int]]], channel: int) -> list[int]:
    """Tabla de 256 valores de un canal: el degradado por tramos entre las paradas."""
    out = []
    for i in range(256):
        t = i / 255
        for (t0, c0), (t1, c1) in zip(stops, stops[1:]):
            if t <= t1:
                u = (t - t0) / (t1 - t0) if t1 > t0 else 0
                out.append(round(c0[channel] + (c1[channel] - c0[channel]) * u))
                break
    return out


def paint(gray: Image.Image, stops) -> Image.Image:
    """Pinta una imagen en grises (0..255) con el degradado de `stops`."""
    return Image.merge("RGB", [gray.point(ramp(stops, c)) for c in range(3)])


def draw(size: int, *, rounded: bool, width: float) -> Image.Image:
    s = size * SS
    # noche: degradado radial, algo por encima del centro
    radial = Image.radial_gradient("L").resize((s * 2, s * 2), Image.BICUBIC)
    radial = radial.crop((s // 2, int(s * 0.58), s // 2 + s, int(s * 0.58) + s))
    img = paint(radial, NIGHT).convert("RGBA")
    # halo suave de neón detrás de la letra
    halo = Image.new("L", (s, s), 0)
    ImageDraw.Draw(halo).ellipse((s * 0.18, s * 0.2, s * 0.82, s * 0.8), fill=40)
    halo = halo.filter(ImageFilter.GaussianBlur(s * 0.1))
    img = Image.composite(Image.new("RGBA", (s, s), NEON + (255,)), img, halo)
    pts = x_points(s, width)
    # resplandor de la x
    glow = Image.new("L", (s, s), 0)
    ImageDraw.Draw(glow).polygon(pts, fill=165)
    glow = glow.filter(ImageFilter.GaussianBlur(s * 0.03))
    img = Image.composite(Image.new("RGBA", (s, s), NEON + (255,)), img, glow)
    # la x: degradado en diagonal, de arriba a la izquierda a abajo a la derecha
    v = Image.linear_gradient("L").resize((s, s))
    diagonal = ImageChops.add(v, v.transpose(Image.Transpose.ROTATE_90), scale=2.0)
    face = paint(diagonal, FACE).convert("RGBA")
    mask = Image.new("L", (s, s), 0)
    ImageDraw.Draw(mask).polygon(pts, fill=255)
    img = Image.composite(face, img, mask)
    if rounded:  # esquinas redondeadas: lo de fuera, transparente
        corners = Image.new("L", (s, s), 0)
        ImageDraw.Draw(corners).rounded_rectangle((0, 0, s - 1, s - 1), radius=int(s * 0.25), fill=255)
        img.putalpha(corners)
    return img.resize((size, size), Image.LANCZOS)


def favicon() -> str:
    """El mismo dibujo en SVG, a 32 x 32: la x algo más grande, que en una pestaña se ve a 16 px."""
    path = "M" + " ".join(f"{x:.2f} {y:.2f}" for x, y in x_points(32, 0.7)) + "Z"
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">'
        "<defs>"
        '<radialGradient id="n" cx="50%" cy="42%" r="75%">'
        '<stop offset="0" stop-color="#16203f"/><stop offset=".6" stop-color="#0a0f22"/>'
        '<stop offset="1" stop-color="#04060d"/></radialGradient>'
        '<linearGradient id="x" x1="0" y1="0" x2="1" y2="1">'
        '<stop offset="0" stop-color="#e9fcff"/><stop offset=".45" stop-color="#9beaff"/>'
        '<stop offset="1" stop-color="#36d9ff"/></linearGradient>'
        '<filter id="g" x="-50%" y="-50%" width="200%" height="200%">'
        '<feGaussianBlur stdDeviation=".9"/></filter>'
        "</defs>"
        '<rect width="32" height="32" rx="8" fill="url(#n)"/>'
        f'<path d="{path}" fill="#36d9ff" opacity=".6" filter="url(#g)"/>'
        f'<path d="{path}" fill="url(#x)"/>'
        "</svg>\n"
    )


def social(folder: str) -> None:
    """Foto de perfil para Discord y las redes (1024 px, a sangre: cada red recorta su forma)."""
    os.makedirs(folder, exist_ok=True)
    path = os.path.join(folder, "xenxo-perfil-1024.png")
    draw(1024, rounded=False, width=0.5).convert("RGB").save(path, optimize=True)
    print(path)


def main() -> None:
    if "--social" in sys.argv:
        social(sys.argv[sys.argv.index("--social") + 1])
        return
    os.makedirs(OUT, exist_ok=True)
    out = {
        # La x de Unbounded es ancha y baja: algo más ancha que la de antes para que pese lo mismo.
        "icon-192.png": draw(192, rounded=True, width=0.62),
        "icon-512.png": draw(512, rounded=True, width=0.62),
        # Maskable: a sangre, con la x dentro de la zona segura (el sistema recorta la forma).
        "icon-maskable-512.png": draw(512, rounded=False, width=0.48),
        # iOS redondea solo y no admite transparencia.
        "apple-touch-icon.png": draw(180, rounded=False, width=0.58).convert("RGB"),
    }
    for name, im in out.items():
        path = os.path.join(OUT, name)
        im.save(path, optimize=True)
        print(path, os.path.getsize(path) // 1024, "KB")
    path = os.path.join(PUBLIC, "favicon.svg")
    with open(path, "w") as f:
        f.write(favicon())
    print(path)


if __name__ == "__main__":
    main()
