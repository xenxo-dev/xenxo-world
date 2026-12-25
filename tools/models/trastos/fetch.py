#!/usr/bin/env python3
"""
Baja de Poly Haven (CC0) los modelos de los trastos de La Trastorre (catalog.mjs): glTF con texturas de 1k.

  python3 -I tools/models/trastos/fetch.py <carpeta>

Fuera del repo (son unos 600 MB): de ahí los toma prepare.mjs, que guarda lo preparado en tools/models/library.
Lo ya bajado no se vuelve a pedir.
"""
import json
import os
import re
import sys
import urllib.request
from concurrent.futures import ThreadPoolExecutor

UA = {"User-Agent": "xenxo-forge/1.0 (contact@xenxo.io)"}
HERE = os.path.dirname(os.path.abspath(__file__))


def get(url: str) -> bytes:
    err = None
    for _ in range(4):
        try:
            return urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=90).read()
        except Exception as e:  # un corte de un momento: otra vez
            err = e
    raise err


def one(root: str, i: str, res: str = "1k") -> tuple[str, int]:
    out = os.path.join(root, i)
    if os.path.exists(os.path.join(out, "ok")):
        return i, 0
    files = json.loads(get(f"https://api.polyhaven.com/files/{i}"))["gltf"]
    g = (files.get(res) or files[sorted(files)[0]])["gltf"]
    os.makedirs(out, exist_ok=True)
    with open(os.path.join(out, i + ".gltf"), "wb") as f:
        f.write(get(g["url"]))
    n = g["size"]
    for rel, inc in g["include"].items():
        p = os.path.normpath(os.path.join(out, rel))
        if not p.startswith(os.path.normpath(out) + os.sep):
            raise ValueError(f"{i}: ruta fuera de su carpeta: {rel}")
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, "wb") as f:
            f.write(get(inc["url"]))
        n += inc["size"]
    with open(os.path.join(out, "ok"), "w") as f:
        f.write("1")
    return i, n


def main() -> None:
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    ids = sorted(set(re.findall(r'\bid: "([^"]+)"', open(os.path.join(HERE, "catalog.mjs"), encoding="utf-8").read())))
    with ThreadPoolExecutor(6) as ex:
        for i, n in ex.map(lambda i: one(sys.argv[1], i), ids):
            print(i, f"{n / 1024:.0f} KB" if n else "ya estaba", flush=True)


if __name__ == "__main__":
    main()
