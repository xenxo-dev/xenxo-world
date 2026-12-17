# tools/lowpoly — el reparto low-poly, desde el pipeline de vídeo

Las fundas low-poly (`apps/web/src/fundas/lowpoly/`, estilo «Low-poly» del configurador de fundas) son
los personajes de «El Bloque», la serie de vídeos de xenxo: el reparto «low-poly 2» del pipeline
(`bench/xen_toon/reparto_lp2.py`, con las formas de `personajes.py`, y las caras de
`video_pipeline/shorts/lp2_caras.py`; en el equipo del dueño, no es público). Cabeza grande facetada,
la cara dibujada, piezas rígidas y ropa con detalle: lo mismo, pasado de Blender al navegador.

- `fuente.py <reparto_lp2.py>` lee el archivo **sin ejecutar nada de él** (con `ast`): los personajes
  (`REPARTO`: colores, pelo, ropa y medidas; los colores, de lineales de Blender a `#rrggbb`) y una
  huella de cada bloque de código de arriba del todo y de cada parte de `persona` (la cabeza, el pelo,
  las gafas, el cuerpo, los brazos y las piernas).
  - `--diff apps/web/src/fundas/lowpoly/reparto.json`: qué ha cambiado. La primera línea dice
    `CAMBIOS: sí` o `no`. Un personaje nuevo o un color distinto se trae solo; si cambia una forma
    (`código cambiado: persona: el pelo`…), hay que mirar el archivo nuevo y pasarlo a mano a `build.ts`.
  - `--write apps/web/src/fundas/lowpoly/reparto.json [--leido <fecha ISO>]`: lo leído pasa a ser lo
    último que se ha traído. Los personajes de la serie del configurador salen de ahí
    (`LP_PRESETS` en `recipe.ts`); un personaje nuevo necesita su nombre en `i18n.ts`
    (`funda.lp.preset.<id>`; sin él, sale su id).
- `npm run test:lowpoly -w @xenxo/web` (también en CI) comprueba que los personajes son los de
  `reparto.json`, que todo se monta sin NaN y dentro del presupuesto de un avatar, en pose T y con sus
  huesos, y la boca al hablar.

## Cómo se pasa

| pipeline | xenxo |
|---|---|
| `esfera`, `tubo`, `caja` (con bisel), los aros (gafas y pendientes), `gira`, `bisect_plane` | `sphere`, `tube`, `box`, `torus`, `turn`, `clip` en `build.ts`, con los mismos segmentos y medidas |
| `persona(nombre, x0, c)` y `REPARTO` | `buildLp(receta)`; los personajes, en `LP_PRESETS` (con los ajustes de −1…1 de `BODY_RANGE`) |
| `pegar(pieza, hueso)`: cada pieza, rígida con su hueso | igual (un hueso por vértice); el tronco, por alturas (cadera, columna y pecho) |
| Blender (Z arriba, mirando a −Y) | VRM (Y arriba, mirando a +Z): `(x, y, z) → (x, z, −y)` |
| la plantilla de la cara (`<quien>_plantilla`) y `lp2_caras.ojos` / `boca` | dos capas de la plantilla con sus hojas de dibujos (`faces.ts`, con el lienzo del navegador) y las expresiones de VRM |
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
- **Xen no está**: es el personaje de xenxo (el jugador n.º 0); el low-poly es de los vecinos.
