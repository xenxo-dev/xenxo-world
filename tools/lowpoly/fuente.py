#!/usr/bin/env python3
"""
El reparto low-poly del pipeline de vídeo (bench/xen_toon/reparto_lp2.py, que no es público) para las
fundas low-poly de xenxo (apps/web/src/fundas/lowpoly/): ver README.md.

    python3 -I tools/lowpoly/fuente.py <reparto_lp2.py> --diff apps/web/src/fundas/lowpoly/reparto.json
    python3 -I tools/lowpoly/fuente.py <reparto_lp2.py> --write apps/web/src/fundas/lowpoly/reparto.json [--leido <fecha ISO>]

El archivo se lee con `ast`: no se ejecuta nada de él (ni se importa). Se guardan los personajes
(`REPARTO`: colores, pelo, ropa y medidas; los colores, de lineales de Blender a #rrggbb) y una huella
de cada bloque de código de arriba del todo y de cada parte de `persona` (la cabeza, el pelo, las
gafas, el cuerpo, los brazos y las piernas): si cambia una forma, la huella lo dice, y hay que mirar
el archivo nuevo y pasarlo a mano a build.ts.

--diff dice primero «CAMBIOS: sí» o «CAMBIOS: no» y luego qué ha cambiado.
"""
import argparse
import ast
import datetime
import hashlib
import json
import sys

# Las partes de `persona` (por el comentario que las abre en el pipeline: «# --- el pelo»…).
PARTES = ("la cabeza", "el pelo", "las gafas", "el cuerpo", "brazos y piernas")
# Lo que son colores en cada personaje (lineales de Blender → sRGB).
COLORES = ("piel", "camisa", "camisa2", "pantalon", "traje", "zapato", "media", "pelo_color")


def _hash(texto, n=16):
    return hashlib.sha256(texto.encode("utf-8")).hexdigest()[:n]


def _srgb(c):
    c = max(0.0, min(1.0, float(c)))
    s = 12.92 * c if c <= 0.0031308 else 1.055 * c ** (1 / 2.4) - 0.055
    return round(s * 255)


def _hex(t):
    return "#" + "".join(f"{_srgb(c):02x}" for c in t[:3])


def leer(ruta):
    fuente = open(ruta, encoding="utf-8").read()
    arbol = ast.parse(fuente)
    reparto = None
    codigo = {}
    for node in arbol.body:
        if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == "REPARTO" for t in node.targets):
            reparto = ast.literal_eval(node.value)
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            codigo[f"def {node.name}"] = _hash(ast.unparse(node))
            if node.name == "persona":
                # Cada parte, de su comentario «# --- …» al siguiente (por líneas del archivo).
                lineas = fuente.splitlines()[node.lineno - 1:node.end_lineno]
                trozo, actual = {}, "inicio"
                for ln in lineas:
                    s = ln.strip()
                    if s.startswith("# ---"):
                        actual = next((p for p in PARTES if p in s), s[5:].strip()[:30])
                    trozo.setdefault(actual, []).append(ln)
                for k, v in trozo.items():
                    codigo[f"persona: {k}"] = _hash("\n".join(v))
    if reparto is None:
        raise SystemExit("no encuentro REPARTO en el archivo")
    cast = {}
    for nombre, c in reparto.items():
        out = {}
        for k, v in c.items():
            out[k] = _hex(v) if k in COLORES and isinstance(v, (tuple, list)) else v
        cast[nombre] = out
    return {"cast": cast, "codigo": codigo}


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("fuente")
    ap.add_argument("--diff")
    ap.add_argument("--write")
    ap.add_argument("--leido", default=datetime.date.today().isoformat())
    a = ap.parse_args()
    nuevo = leer(a.fuente)
    if a.diff:
        viejo = json.load(open(a.diff, encoding="utf-8"))
        cambios = []
        for n in sorted(set(viejo.get("cast", {})) | set(nuevo["cast"])):
            o, w = viejo.get("cast", {}).get(n), nuevo["cast"].get(n)
            if o is None:
                cambios.append(f"personaje nuevo: {n}")
            elif w is None:
                cambios.append(f"ya no está: {n}")
            elif o != w:
                for k in sorted(set(o) | set(w)):
                    if o.get(k) != w.get(k):
                        cambios.append(f"{n}.{k}: {o.get(k)!r} → {w.get(k)!r}")
        for k in sorted(set(viejo.get("codigo", {})) | set(nuevo["codigo"])):
            if viejo.get("codigo", {}).get(k) != nuevo["codigo"].get(k):
                cambios.append(f"código cambiado: {k}")
        print("CAMBIOS: sí" if cambios else "CAMBIOS: no")
        for c in cambios:
            print(" -", c)
    if a.write:
        out = {"leido": a.leido, "fuente": "bench/xen_toon/reparto_lp2.py", **nuevo}
        with open(a.write, "w", encoding="utf-8") as f:
            json.dump(out, f, ensure_ascii=False, indent=2)
            f.write("\n")
        print("escrito", a.write)
    if not a.diff and not a.write:
        json.dump(nuevo, sys.stdout, ensure_ascii=False, indent=2)
        print()


if __name__ == "__main__":
    main()
