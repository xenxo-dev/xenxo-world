#!/usr/bin/env python3
"""
El reparto de «El Bloque» del pipeline de vídeo (en el equipo del dueño, no es público) para las fundas
de «El Bloque» de xenxo (apps/web/src/fundas/lowpoly/): ver README.md. Cuatro archivos:

  - bench/xen_toon/reparto_lp2.py: los personajes (`REPARTO`) y sus formas (`persona`);
  - bench/xen_toon/personajes.py: las piezas que usa (`esfera`, `tubo`, `caja`…), solo lo que
    reparto_lp2.py toma de él;
  - video_pipeline/shorts/lp2_caras.py: los ojos y las bocas (las tablas `OJOS`, `BOCA`, `HUMOR`,
    `MIRADA`, la tinta y el blanco, y cómo se dibujan);
  - video_pipeline/shorts/lp2_redondear.py: el aspecto «redondito» (el bisel, las bolas, lo que se
    ensancha, la cabeza más grande y el molde de la cara).

    python3 -I tools/lowpoly/fuente.py <reparto_lp2.py> --formas <personajes.py> --caras <lp2_caras.py> \\
        --redondeo <lp2_redondear.py> --diff apps/web/src/fundas/lowpoly/reparto.json
    python3 -I tools/lowpoly/fuente.py <reparto_lp2.py> --formas <personajes.py> --caras <lp2_caras.py> \\
        --redondeo <lp2_redondear.py> --write apps/web/src/fundas/lowpoly/reparto.json [--leido <fecha ISO>]

Los archivos se leen con `ast`: no se ejecuta nada de ellos (ni se importan). Se guardan los
personajes (los colores, de lineales de Blender a #rrggbb), las tablas de las caras tal cual, los
números del redondeo y una huella de cada bloque de código que importa (cada función y cada parte de
`persona`): si cambia una forma o un dibujo, la huella lo dice, y hay que mirar el archivo nuevo y
pasarlo a mano a build.ts o a faces.ts. Las tablas de las caras y los números del redondeo los compara
también `npm run test:lowpoly -w @xenxo/web` con los de faces.ts y build.ts (`LP_ROUND`).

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
    "redondeo": "video_pipeline/shorts/lp2_redondear.py",
}
# Los números del redondeo, con los nombres de `LP_ROUND` (build.ts).
REDONDEO = ("fraction", "minWidth", "steps", "segs", "angle", "head", "mould", "balls", "wide")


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


def _numeros(node):
    return [n.value for n in ast.walk(node) if isinstance(n, ast.Constant) and isinstance(n.value, (int, float)) and not isinstance(n.value, bool)]


def leer_redondeo(ruta):
    """Los números del aspecto «redondito» y una huella de cada función y del resto del archivo."""
    _, arbol = _parse(ruta)
    datos, codigo, resto = {}, {}, []
    for node in arbol.body:
        if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
            n = node.targets[0].id
            if n in ("BOLAS", "ANCHAS"):
                datos["balls" if n == "BOLAS" else "wide"] = _dato(node.value)
                continue
            # FR y CAB: lo que valen si no se dicen al llamarlo (`float(A[1]) if len(A) > 1 else 0.45`).
            if n in ("FR", "CAB") and isinstance(node.value, ast.IfExp):
                datos["fraction" if n == "FR" else "head"] = ast.literal_eval(node.value.orelse)
                continue
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            codigo[f"def {node.name}"] = _hash(ast.unparse(node))
        else:
            resto.append(ast.unparse(node))
    codigo["el resto"] = _hash("\n".join(resto))
    # Los números que van dentro del código: el ancho mínimo del bisel, sus tramos, el ángulo y el molde.
    for node in ast.walk(arbol):
        if not isinstance(node, ast.Assign):
            continue
        for t in node.targets:
            if isinstance(t, ast.Attribute) and t.attr == "width" and "minWidth" not in datos:
                datos["minWidth"] = _numeros(node.value)[0]
            elif isinstance(t, ast.Attribute) and t.attr == "segments" and "steps" not in datos:
                e, steps, segs = node.value, [], []
                while isinstance(e, ast.IfExp) and isinstance(e.test, ast.Compare):
                    steps.append(ast.literal_eval(e.test.comparators[0]))
                    segs.append(ast.literal_eval(e.body))
                    e = e.orelse
                datos["steps"], datos["segs"] = steps, segs + [ast.literal_eval(e)]
            elif isinstance(t, ast.Tuple) and isinstance(node.value, ast.Tuple):
                for el, val in zip(t.elts, node.value.elts):
                    if isinstance(el, ast.Attribute) and el.attr == "angle_limit":
                        datos["angle"] = _numeros(val)[0]
                    elif isinstance(el, ast.Attribute) and el.attr == "offset":
                        datos["mould"] = ast.literal_eval(val)
    falta = [k for k in REDONDEO if k not in datos]
    if falta:
        raise SystemExit(f"no sé leer {ruta}: no encuentro {', '.join(falta)}")
    return {k: datos[k] for k in REDONDEO}, codigo


def leer(reparto, formas, caras, redondeo=None):
    """Sin `redondeo` (una tarea de antes de que se trajera), el redondeo no se mira: queda el de antes."""
    cast, c_reparto = leer_reparto(reparto)
    tablas, c_caras = leer_caras(caras)
    numeros, c_redondeo = leer_redondeo(redondeo) if redondeo else (None, None)
    return {
        "cast": cast,
        "caras": tablas,
        "redondeo": numeros,
        "codigo": {"reparto": c_reparto, "formas": leer_formas(formas), "caras": c_caras, "redondeo": c_redondeo},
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
    vr, nr = viejo.get("redondeo", {}), nuevo["redondeo"] or viejo.get("redondeo", {})
    for k in REDONDEO:
        o, w = vr.get(k), nr.get(k)
        if isinstance(o, dict) and isinstance(w, dict):
            for b in list(o) + [b for b in w if b not in o]:
                if o.get(b) != w.get(b):
                    cambios.append(f"redondeo.{k}.{b}: {_corto(o.get(b)) if b in o else '(no estaba)'} → {_corto(w.get(b)) if b in w else '(ya no está)'}")
        elif o != w:
            cambios.append(f"redondeo.{k}: {_corto(o) if k in vr else '(no estaba)'} → {_corto(w)}")
    vc = viejo.get("codigo", {})
    if vc and all(isinstance(v, str) for v in vc.values()):
        vc = {"reparto": vc}  # el formato de antes: solo reparto_lp2.py
    for parte, nombre in (("reparto", "reparto_lp2.py"), ("formas", "personajes.py"), ("caras", "lp2_caras.py"), ("redondeo", "lp2_redondear.py")):
        if nuevo["codigo"][parte] is None:
            continue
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
    ap.add_argument("--redondeo", help="lp2_redondear.py (sin él, el redondeo no se mira y queda el de antes)")
    ap.add_argument("--diff")
    ap.add_argument("--write")
    ap.add_argument("--leido", default=datetime.date.today().isoformat())
    a = ap.parse_args()
    nuevo = leer(a.reparto, a.formas, a.caras, a.redondeo)
    if a.diff:
        cambios = comparar(json.load(open(a.diff, encoding="utf-8")), nuevo)
        print("CAMBIOS: sí" if cambios else "CAMBIOS: no")
        for c in cambios:
            print(" -", c)
        if not a.redondeo:
            print("(sin --redondeo: lp2_redondear.py no se ha mirado)")
        if cambios:
            print("Qué hacer con cada cosa: tools/lowpoly/README.md («Cuando cambia algo en el pipeline»).")
    if a.write:
        if nuevo["redondeo"] is None:
            # Sin lp2_redondear.py, el redondeo de lo último que se trajo.
            try:
                antes = json.load(open(a.write, encoding="utf-8"))
            except (OSError, ValueError):
                antes = {}
            nuevo["redondeo"] = antes.get("redondeo")
            nuevo["codigo"]["redondeo"] = antes.get("codigo", {}).get("redondeo")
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
