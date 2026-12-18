#!/usr/bin/env python3
"""
El reparto low-poly del pipeline de vídeo (en el equipo del dueño, no es público) para las fundas
low-poly de xenxo (apps/web/src/fundas/lowpoly/): ver README.md. Tres archivos:

  - bench/xen_toon/reparto_lp2.py: los personajes (`REPARTO`) y sus formas (`persona`);
  - bench/xen_toon/personajes.py: las piezas que usa (`esfera`, `tubo`, `caja`…), solo lo que
    reparto_lp2.py toma de él;
  - video_pipeline/shorts/lp2_caras.py: los ojos y las bocas (las tablas `OJOS`, `BOCA`, `HUMOR`,
    `MIRADA`, la tinta y el blanco, y cómo se dibujan).

    python3 -I tools/lowpoly/fuente.py <reparto_lp2.py> --formas <personajes.py> --caras <lp2_caras.py> \\
        --diff apps/web/src/fundas/lowpoly/reparto.json
    python3 -I tools/lowpoly/fuente.py <reparto_lp2.py> --formas <personajes.py> --caras <lp2_caras.py> \\
        --write apps/web/src/fundas/lowpoly/reparto.json [--leido <fecha ISO>]

Los archivos se leen con `ast`: no se ejecuta nada de ellos (ni se importan). Se guardan los
personajes (los colores, de lineales de Blender a #rrggbb), las tablas de las caras tal cual y una
huella de cada bloque de código que importa (cada función y cada parte de `persona`): si cambia una
forma o un dibujo, la huella lo dice, y hay que mirar el archivo nuevo y pasarlo a mano a build.ts o
a faces.ts. Las tablas de las caras las compara también `npm run test:lowpoly -w @xenxo/web` con las
de faces.ts.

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
# Las tablas de las caras que se traen como datos.
TABLAS = ("TINTA", "BLANCO", "OJOS", "BOCA", "HUMOR", "MIRADA")
# De lp2_caras.py no importan: dónde guarda los dibujos y la hoja de muestras.
CARAS_FUERA = ("archivo", "muestrario")
# Dónde corta reparto_lp2.py el archivo personajes.py para quedarse con sus piezas
# (`exec(compile(_src.split("COL = [None]")[0].split("def mat_cara")[0], …))` y lo de después).
CORTES = ("COL = [None]", "def mat_cara", "def persona(")
RUTAS = {
    "reparto": "bench/xen_toon/reparto_lp2.py",
    "formas": "bench/xen_toon/personajes.py",
    "caras": "video_pipeline/shorts/lp2_caras.py",
}


def _hash(texto, n=16):
    return hashlib.sha256(texto.encode("utf-8")).hexdigest()[:n]


def _srgb(c):
    c = max(0.0, min(1.0, float(c)))
    s = 12.92 * c if c <= 0.0031308 else 1.055 * c ** (1 / 2.4) - 0.055
    return round(s * 255)


def _hex(t):
    return "#" + "".join(f"{_srgb(c):02x}" for c in t[:3])


def _parse(ruta):
    fuente = open(ruta, encoding="utf-8").read()
    try:
        return fuente, ast.parse(fuente)
    except SyntaxError as e:
        raise SystemExit(f"no sé leer {ruta}: {e}")


def _dato(node):
    """Un valor literal, también con `dict(a=1, …)` (como las expresiones de OJOS); las tuplas, listas."""
    if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == "dict" and not node.args:
        return {k.arg: _dato(k.value) for k in node.keywords}
    if isinstance(node, ast.Dict):
        return {ast.literal_eval(k): _dato(v) for k, v in zip(node.keys, node.values)}
    if isinstance(node, (ast.Tuple, ast.List)):
        return [_dato(e) for e in node.elts]
    return ast.literal_eval(node)


def leer_reparto(ruta):
    fuente, arbol = _parse(ruta)
    reparto = None
    codigo = {}
    usa = []
    for node in arbol.body:
        if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == "REPARTO" for t in node.targets):
            reparto = ast.literal_eval(node.value)
        elif isinstance(node, ast.Expr) and isinstance(node.value, ast.Call) and getattr(node.value.func, "id", "") == "exec":
            usa.append(ast.unparse(node))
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
        raise SystemExit(f"no encuentro REPARTO en {ruta}")
    # Cómo toma las piezas de personajes.py: si cambia, cambia lo que hay que mirar allí.
    codigo["cómo usa personajes.py"] = _hash("\n".join(usa))
    cast = {}
    for nombre, c in reparto.items():
        out = {}
        for k, v in c.items():
            out[k] = _hex(v) if k in COLORES and isinstance(v, (tuple, list)) else v
        cast[nombre] = out
    return cast, codigo


def leer_formas(ruta):
    fuente, _ = _parse(ruta)
    falta = [c for c in CORTES if c not in fuente]
    if falta:
        raise SystemExit(f"no sé leer {ruta} como lo lee reparto_lp2.py: no encuentro {', '.join(falta)}")
    # Los dos trozos que ejecuta reparto_lp2.py, cortados como allí.
    a = fuente.split(CORTES[0])[0].split(CORTES[1])[0]
    b = CORTES[0] + fuente.split(CORTES[0])[1].split(CORTES[2])[0]
    codigo = {}
    for trozo in (a, b):
        for node in ast.parse(trozo).body:
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                codigo[f"def {node.name}"] = _hash(ast.unparse(node))
    if not codigo:
        raise SystemExit(f"no encuentro piezas en {ruta}")
    return codigo


def leer_caras(ruta):
    _, arbol = _parse(ruta)
    tablas, codigo = {}, {}
    for node in arbol.body:
        if isinstance(node, ast.Assign):
            for t in node.targets:
                if isinstance(t, ast.Name) and t.id in TABLAS:
                    try:
                        tablas[t.id] = _dato(node.value)
                    except (ValueError, TypeError, SyntaxError):
                        raise SystemExit(f"no sé leer la tabla {t.id} de {ruta} (ya no es un dato)")
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name not in CARAS_FUERA:
            codigo[f"def {node.name}"] = _hash(ast.unparse(node))
    return {k: tablas[k] for k in TABLAS if k in tablas}, codigo


def leer(reparto, formas, caras):
    cast, c_reparto = leer_reparto(reparto)
    tablas, c_caras = leer_caras(caras)
    return {
        "cast": cast,
        "caras": tablas,
        "codigo": {"reparto": c_reparto, "formas": leer_formas(formas), "caras": c_caras},
    }


def _corto(v):
    s = json.dumps(v, ensure_ascii=False)
    return s if len(s) <= 140 else s[:137] + "…"


def comparar(viejo, nuevo):
    cambios = []
    for n in sorted(set(viejo.get("cast", {})) | set(nuevo["cast"])):
        o, w = viejo.get("cast", {}).get(n), nuevo["cast"].get(n)
        if o is None:
            cambios.append(f"personaje nuevo: {n}")
        elif w is None:
            cambios.append(f"ya no está en el reparto: {n}")
        elif o != w:
            for k in sorted(set(o) | set(w)):
                if o.get(k) != w.get(k):
                    cambios.append(f"{n}.{k}: {o.get(k)!r} → {w.get(k)!r}")
    vt, nt = viejo.get("caras", {}), nuevo["caras"]
    for t in TABLAS:
        o, w = vt.get(t), nt.get(t)
        if w is None and o is not None:
            cambios.append(f"ya no está en el archivo (lp2_caras.py): {t}")
        elif isinstance(o, dict) and isinstance(w, dict):
            for k in list(o) + [k for k in w if k not in o]:
                if o.get(k) != w.get(k):
                    cambios.append(f"caras.{t}.{k}: {_corto(o.get(k)) if k in o else '(no estaba)'} → {_corto(w.get(k)) if k in w else '(ya no está)'}")
        elif o != w:
            cambios.append(f"caras.{t}: {_corto(o)} → {_corto(w)}")
    vc = viejo.get("codigo", {})
    if vc and all(isinstance(v, str) for v in vc.values()):
        vc = {"reparto": vc}  # el formato de antes: solo reparto_lp2.py
    for parte, nombre in (("reparto", "reparto_lp2.py"), ("formas", "personajes.py"), ("caras", "lp2_caras.py")):
        o, w = vc.get(parte, {}), nuevo["codigo"][parte]
        for k in list(o) + [k for k in w if k not in o]:
            if k not in w:
                cambios.append(f"ya no está en el archivo ({nombre}): {k}")
            elif k not in o:
                cambios.append(f"código nuevo ({nombre}): {k}")
            elif o[k] != w[k]:
                cambios.append(f"código cambiado ({nombre}): {k}")
    return cambios


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("reparto", help="reparto_lp2.py")
    ap.add_argument("--formas", required=True, help="personajes.py")
    ap.add_argument("--caras", required=True, help="lp2_caras.py")
    ap.add_argument("--diff")
    ap.add_argument("--write")
    ap.add_argument("--leido", default=datetime.date.today().isoformat())
    a = ap.parse_args()
    nuevo = leer(a.reparto, a.formas, a.caras)
    if a.diff:
        cambios = comparar(json.load(open(a.diff, encoding="utf-8")), nuevo)
        print("CAMBIOS: sí" if cambios else "CAMBIOS: no")
        for c in cambios:
            print(" -", c)
        if cambios:
            print("Qué hacer con cada cosa: tools/lowpoly/README.md («Cuando cambia algo en el pipeline»).")
    if a.write:
        out = {"leido": a.leido, "fuente": RUTAS, **nuevo}
        with open(a.write, "w", encoding="utf-8") as f:
            json.dump(out, f, ensure_ascii=False, indent=2)
            f.write("\n")
        print("escrito", a.write)
    if not a.diff and not a.write:
        json.dump(nuevo, sys.stdout, ensure_ascii=False, indent=2)
        print()


if __name__ == "__main__":
    main()
