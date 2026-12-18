# tools/lowpoly — el reparto low-poly, desde el pipeline de vídeo

Las fundas low-poly (`apps/web/src/fundas/lowpoly/`, estilo «Low-poly» del configurador de fundas) son
los personajes de «El Bloque», la serie de vídeos de xenxo: el reparto «low-poly 2» del pipeline
(`bench/xen_toon/reparto_lp2.py`, con las piezas de `bench/xen_toon/personajes.py`, y las caras de
`video_pipeline/shorts/lp2_caras.py`; en el equipo del dueño, no es público). Cabeza grande facetada,
la cara dibujada, piezas rígidas y ropa con detalle: lo mismo, pasado de Blender al navegador.

Se traen de nuevo con una **tarea programada semanal** (la de los domingos, junto a la de los gestos
de hablar de `tools/talk`): lee del equipo del dueño esos tres archivos, los compara con lo último que
se trajo y, si algo ha cambiado, lo pasa en una PR (rama `lowpoly/AAAA-MM-DD`) que aprueba el dueño.

- `fuente.py <reparto_lp2.py> --formas <personajes.py> --caras <lp2_caras.py>` lee los tres **sin
  ejecutar nada de ellos** (con `ast`):
  - de `reparto_lp2.py`, los personajes (`REPARTO`: colores, pelo, ropa y medidas; los colores, de
    lineales de Blender a `#rrggbb`), una huella de cada función y de cada parte de `persona` (la
    cabeza, el pelo, las gafas, el cuerpo, los brazos y las piernas) y otra de cómo toma las piezas de
    `personajes.py` (sus `exec`);
  - de `personajes.py`, una huella de cada pieza que usa `reparto_lp2.py` (las funciones de los dos
    trozos que ejecuta, cortados como allí: `material`, `objeto`, `esfera`, `tubo`, `caja`…);
  - de `lp2_caras.py`, las tablas tal cual (`OJOS`, `BOCA`, `HUMOR`, `MIRADA`, `TINTA` y `BLANCO`)
    y una huella de cada función que dibuja (no de `archivo` ni de `muestrario`, que guardan los
    dibujos y la hoja de muestras).
  - `--diff apps/web/src/fundas/lowpoly/reparto.json`: qué ha cambiado. La primera línea dice
    `CAMBIOS: sí` o `no`; luego, cada cambio.
  - `--write apps/web/src/fundas/lowpoly/reparto.json [--leido <fecha ISO>]`: lo leído pasa a ser lo
    último que se ha traído. La web toma de ahí solo los personajes (`LP_PRESETS` en `recipe.ts`); lo
    demás es para la prueba.
- `npm run test:lowpoly -w @xenxo/web` (también en CI) comprueba que los personajes son los de
  `reparto.json` y que las caras de `faces.ts` son las del vídeo (las mismas tablas; las que no se
  traen, en `LEFT_FACES` con su porqué), que todo se monta sin NaN y dentro del presupuesto de un
  avatar, en pose T y con sus huesos, y la boca al hablar.

## Cuando cambia algo en el pipeline

| lo que dice `--diff` | qué hacer |
|---|---|
| `personaje nuevo: <id>` o `<id>.<campo>: … → …` | se trae solo con `--write`. Un valor que el configurador no conoce (un pelo, unas gafas, una prenda: `HAIR_OF`, `GLASSES_OF` y `fromCast` en `recipe.ts`) se añade a `recipe.ts` y a `build.ts` como lo hace el pipeline, con sus textos en `i18n.ts`. Un personaje nuevo, con su nombre (`funda.lp.preset.<id>`) y su cara de siempre (`FACE_OF`) |
| `código cambiado (reparto_lp2.py): persona: el pelo`… | leer esa parte en el archivo nuevo, compararla con `build.ts` y pasar lo que cambie (ver «Cómo se pasa») |
| `código cambiado (personajes.py): def tubo`… | lo mismo con las piezas de `build.ts` (`sphere`, `tube`, `box`…), con los mismos segmentos y medidas |
| `caras.OJOS.<cara>`, `caras.BOCA.<cara>`, `caras.HUMOR.<cara>`… | `test:lowpoly` dice qué no cuadra con `faces.ts`: se copia allí igual. Una cara nueva entra si se va a poder elegir o hace falta para una expresión de VRM (con su nombre en `LpFace`, `FACE` e `i18n.ts`); si no, va a `LEFT_FACES` (`test/lowpoly.mts`) y a la lista de abajo con su porqué |
| `código cambiado (lp2_caras.py): def ojos`, `def boca`… | pasar el dibujo nuevo a `drawEyes` / `drawMouth` de `faces.ts` (PIL → lienzo: los mismos números, con `INK` en el grosor) |
| `código cambiado (lp2_caras.py): def bocas_palabra` | pasarlo a `mouthsOf` (`world/people/mouth.ts`) y a sus casos en `test/lowpoly.mts` |
| `ya no está en el archivo` o `no sé leer …` | no buscarlo en otros archivos del equipo: dejar lo de antes y contarlo (habrá que adaptar este `fuente.py`) |

## Cómo se pasa

| pipeline | xenxo |
|---|---|
| `esfera`, `tubo`, `caja` (con bisel), los aros (gafas y pendientes), `gira`, `bisect_plane` | `sphere`, `tube`, `box`, `torus`, `turn`, `clip` en `build.ts`, con los mismos segmentos y medidas |
| `persona(nombre, x0, c)` y `REPARTO` | `buildLp(receta)`; los personajes, en `LP_PRESETS` (con los ajustes de −1…1 de `BODY_RANGE`) |
| `pegar(pieza, hueso)`: cada pieza, rígida con su hueso | igual (un hueso por vértice); el tronco, por alturas (cadera, columna y pecho) |
| Blender (Z arriba, mirando a −Y) | VRM (Y arriba, mirando a +Z): `(x, y, z) → (x, z, −y)` |
| la plantilla de la cara (`<quien>_plantilla`) y `lp2_caras.ojos` / `boca` | dos capas de la plantilla con sus hojas de dibujos (`faces.ts`, con el lienzo del navegador) y las expresiones de VRM |
| `OJOS`, `BOCA`, `HUMOR`, `MIRADA`, `TINTA`, `BLANCO` | las mismas tablas en `faces.ts` (solo las caras que se usan) |
| `bocas_palabra` | `mouthsOf` en `world/people/mouth.ts` (la boca al hablar en el chat) |

## Lo que es de xenxo (se respeta al traer cambios)

- **Pose T** (VRM): los brazos en horizontal, las palmas hacia abajo y el pulgar hacia delante (en el
  vídeo cuelgan); los pies con su hueso (los zapatos van con él), las clavículas y un hueso por dedo.
- **Colores por vértice y sin normales** (facetado con `flatShading`): una malla y un material por
  personaje (dos: lo mate y lo que brilla), un archivo de unos 100 KB.
- **La cara en el mundo**: las rayas, un 30 % más gruesas (`INK`: se ve a unos metros) y las capas
  mezcladas, no recortadas (con las mipmaps, un recorte se comía las cejas).
- **Lo que se puede elegir**: los pendientes, las gafas, el bigote y la perilla, para cualquiera (en el
  vídeo van con su personaje); y de más: rapado, calvo, media melena y coleta; camiseta, pantalón
  corto y falda. Las caras de siempre son nueve de las del vídeo, con los ojos abiertos de serie.
- **Xen no está**: es el personaje de xenxo (el jugador n.º 0); el low-poly es de los vecinos. Un
  personaje nuevo que sea una persona real o lleve una marca tampoco entra.

## Lo que no se trae

Las caras del vídeo que son de un momento, para actuar en una escena (`LEFT_FACES` en
`test/lowpoly.mts`):

- `rabia`: como cara de siempre ya está `enfado`.
- `boquiabierto`: como cara de siempre ya está `sorpresa`.
- `suplica`: suplicar, con los ojos brillantes.
- `esceptica`: casi igual que `duda`, que sí está.
- `malvada`: el malo de la escena.
- `verguenza`: con colorete.
- `agotado`: con ojeras.
