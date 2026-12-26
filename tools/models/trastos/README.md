# Los trastos de La Trastorre

Los trastos gigantes por los que se trepa en La Trastorre (Vertical): muebles, cacharros y juguetes de
[Poly Haven](https://polyhaven.com/models) (CC0), a entre cinco y treinta veces su tamaño.

| Archivo | Qué es |
|---|---|
| `catalog.mjs` | De qué modelo sale cada trasto, qué piezas se usan y cuántos triángulos lleva en cada nivel |
| `fetch.py` | Los baja a una carpeta fuera del repo (`python3 -I tools/models/trastos/fetch.py <carpeta>`) |
| `prepare.mjs` | Los monta donde dice el plano (`tools/forge/trastorre.py`) y escribe `tools/models/library/trastos_e1..e5` (lo quieto de cada escenario) y `trasto_*` (lo que se mueve) |
| `arte/` | Los dibujos de los dos cuadros y de la valla, propios de xenxo |

```bash
python3 -I tools/models/trastos/fetch.py ~/trastos
node tools/models/trastos/prepare.mjs --src ~/trastos          # todos; --only e3 (o e3,e5), solo esos; -v, cuánto se simplifica
python3 tools/forge/forge.py --only=trastorre_e3               # sus brazos y lo forjado, si ha cambiado el plano
npx tsx tools/forge/pack.mjs --keep
```

- **Las medidas** de cada trasto están en `tools/forge/trastos.py` (con ellas se calculan la ruta y lo
  sólido); `prepare.mjs` avisa si un modelo no mide lo que dice.
- **Tres niveles por escenario** (`files` en su `meta.json`): el detallado, el ligero (gafas y móviles) y el
  de lejos, que es el que se ve siempre salvo de cerca (`mesh@1.near`).
- **Un atlas por escenario**, con la oclusión ya multiplicada: dos llamadas de dibujo cada uno. Como de cerca
  un atlas de 2048 se ve borroso a esos tamaños, el segundo canal UV va en metros y el cliente pone ahí un
  grano fino (materiales `xenxo-trastos` y `xenxo-trastos-metal`, `junkMaterial` en `materials.ts`). Por
  eso `pack.mjs` no toca ese canal ni los vuelve a simplificar.
- **Sin marcas**: las letras y los logotipos que traen algunos modelos se tapan (`patch`), y las piezas con
  marca se dejan fuera (`only`, `drop`). Si añades uno, míralo de cerca antes.
