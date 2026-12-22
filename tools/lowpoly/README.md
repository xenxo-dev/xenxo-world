# tools/lowpoly — el reparto de «El Bloque», desde el pipeline de vídeo

Las fundas de «El Bloque» (`apps/web/src/fundas/lowpoly/`, estilo «El Bloque» del configurador de
fundas; en el código y en el protocolo siguen llamándose `lp`) son los personajes de la serie de
vídeos de xenxo: el reparto «low-poly 2» del pipeline (`bench/xen_toon/reparto_lp2.py`, con las
piezas de `bench/xen_toon/personajes.py`, y las caras de `video_pipeline/shorts/lp2_caras.py`) con su
aspecto «redondito» desde el 20/12/2026 (`video_pipeline/shorts/lp2_redondear.py`: cada pieza
biselada y lisa, las bolas subdivididas y la cabeza un 18 % más grande); en el equipo del dueño, no es
público. Cabeza grande, la cara dibujada, piezas rígidas y ropa con detalle: lo mismo, pasado de
Blender al navegador.

Se traen de nuevo con una **tarea programada semanal** (la de los domingos, junto a la de los gestos
de hablar de `tools/talk`): lee del equipo del dueño esos cuatro archivos, los compara con lo último
que se trajo y, si algo ha cambiado, lo pasa en una PR (rama `lowpoly/AAAA-MM-DD`) que aprueba el
dueño.

- `fuente.py <reparto_lp2.py> --formas <personajes.py> --caras <lp2_caras.py> --redondeo
  <lp2_redondear.py>` lee los cuatro **sin ejecutar nada de ellos** (con `ast`):
  - de `reparto_lp2.py`, los personajes (`REPARTO`: colores, pelo, ropa y medidas; los colores, de
    lineales de Blender a `#rrggbb`), una huella de cada función y de cada parte de `persona` (la
    cabeza, el pelo, las gafas, el cuerpo, los brazos y las piernas) y otra de cómo toma las piezas de
    `personajes.py` (sus `exec`);
  - de `personajes.py`, una huella de cada pieza que usa `reparto_lp2.py` (las funciones de los dos
    trozos que ejecuta, cortados como allí: `material`, `objeto`, `esfera`, `tubo`, `caja`…);
  - de `lp2_caras.py`, las tablas tal cual (`OJOS`, `BOCA`, `HUMOR`, `MIRADA`, `TINTA` y `BLANCO`)
    y una huella de cada función que dibuja (no de `archivo` ni de `muestrario`, que guardan los
    dibujos y la hoja de muestras);
  - de `lp2_redondear.py`, los números del redondeo con los nombres de `LP_ROUND` (`build.ts`): el
    ancho del bisel (`FR`, `fraction`) y su mínimo, sus tramos (`steps`, `segs`), el ángulo, la cabeza
    (`CAB`, `head`), el molde de la cara (`mould`), las bolas (`BOLAS`, `balls`) y lo que se ensancha
    (`ANCHAS`, `wide`); y una huella de cada función y del resto del archivo. Sin `--redondeo` (una
    tarea de antes), el redondeo no se mira y se queda el de antes.
  - `--diff apps/web/src/fundas/lowpoly/reparto.json`: qué ha cambiado. La primera línea dice
    `CAMBIOS: sí` o `no`; luego, cada cambio.
  - `--write apps/web/src/fundas/lowpoly/reparto.json [--leido <fecha ISO>]`: lo leído pasa a ser lo
    último que se ha traído. La web toma de ahí solo los personajes (`LP_PRESETS` en `recipe.ts`); lo
    demás es para la prueba.
- `npm run test:lowpoly -w @xenxo/web` (también en CI) comprueba que los personajes son los de
  `reparto.json`, que el redondeo es el suyo (`LP_ROUND`: la cabeza, más grande; la cara, pegada a
  ella por fuera) y que las caras de `faces.ts` son las del vídeo (las mismas tablas; las que no se
  traen, en `LEFT_FACES` con su porqué), que todo se monta sin NaN, liso y dentro del presupuesto de
  un avatar, en pose T y con sus huesos, y la boca al hablar.

## Cuando cambia algo en el pipeline

| lo que dice `--diff` | qué hacer |
|---|---|
| `personaje nuevo: <id>` o `<id>.<campo>: … → …` | se trae solo con `--write`. Un valor que el configurador no conoce (un pelo, unas gafas, una prenda: `HAIR_OF`, `GLASSES_OF` y `fromCast` en `recipe.ts`) se añade a `recipe.ts` y a `build.ts` como lo hace el pipeline, con sus textos en `i18n.ts`. Un personaje nuevo, con su nombre (`funda.lp.preset.<id>`) y su cara de siempre (`FACE_OF`) |
| `código cambiado (reparto_lp2.py): persona: el pelo`… | leer esa parte en el archivo nuevo, compararla con `build.ts` y pasar lo que cambie (ver «Cómo se pasa») |
| `código cambiado (personajes.py): def tubo`… | lo mismo con las piezas de `build.ts` (`sphere`, `tube`, `box`…), con los mismos segmentos y medidas |
| `caras.OJOS.<cara>`, `caras.BOCA.<cara>`, `caras.HUMOR.<cara>`… | `test:lowpoly` dice qué no cuadra con `faces.ts`: se copia allí igual. Una cara nueva entra si se va a poder elegir o hace falta para una expresión de VRM (con su nombre en `LpFace`, `FACE` e `i18n.ts`); si no, va a `LEFT_FACES` (`test/lowpoly.mts`) y a la lista de abajo con su porqué |
| `código cambiado (lp2_caras.py): def ojos`, `def boca`… | pasar el dibujo nuevo a `drawEyes` / `drawMouth` de `faces.ts` (PIL → lienzo: los mismos números, con `INK` en el grosor) |
| `código cambiado (lp2_caras.py): def bocas_palabra` | pasarlo a `mouthsOf` (`world/people/mouth.ts`) y a sus casos en `test/lowpoly.mts` |
| `redondeo.<número>: … → …` (`redondeo.balls._pelo`, `redondeo.wide._puno.`…) | el mismo número en `LP_ROUND` de `build.ts` (`test:lowpoly` dice cuál no cuadra). Una bola o algo que se ensancha nuevos: a la pieza de `build.ts` que se llame así en el vídeo (`ball("…")` o `wide`) |
| `código cambiado (lp2_redondear.py): def bola`, `def ensancha` o `el resto` | leerlo en el archivo nuevo y pasarlo a las formas de `build.ts` (ver «Cómo se pasa»: el bisel, las bolas, lo que se ensancha, la cabeza y el molde) |
| `ya no está en el archivo` o `no sé leer …` | no buscarlo en otros archivos del equipo: dejar lo de antes y contarlo (habrá que adaptar este `fuente.py`) |

## Cómo se pasa

| pipeline | xenxo |
|---|---|
| `esfera`, `tubo`, `caja` (con bisel), los aros (gafas y pendientes), `gira`, `bisect_plane` | `sphere`, `tube`, `box`, `torus`, `turn`, `clip` en `build.ts`, con los mismos segmentos y medidas |
| el bisel de `lp2_redondear.py` (`FR` de la medida mediana, sus tramos, 25°, `use_clamp_overlap`) | cada forma sale ya biselada (`bevelOf`): en los tubos, las aristas y el canto de las tapas en curva con el mismo ancho en toda la pieza (el recorte para que no se pise: media arista del anillo más corto y lo que hay hasta el anillo de al lado); las cajas, la caja de dentro más una esfera; los aros, su sección; la nariz (`roundedHull`), sus cantos. El perfil es el de Blender (0,5: un cuarto de círculo en una esquina recta) |
| `BOLAS` (subdivisión por los vértices de antes, con su tamaño y las aristas que se respetan) | `sphere(…, { tam })`: la misma superficie, más fina (unos 3 cm de arista, `EDGE`), escalada desde su centro; las aristas que se respetan, vivas al sombrear (el borde del pelo) |
| `ANCHAS` (`ensancha`: alrededor del eje de su hueso) | `tube(…, { wide })` (el puño y el cinturón van a lo largo de su hueso) |
| `use_smooth` en todas las caras | normales lisas por pieza (`Builder.put`: vivas solo donde dobla más de 60°) |
| `CAB`: la cabeza y lo que va con su hueso, más grande desde el arranque del hueso | `head(…)` en `buildLp` (`big`) |
| el molde de la cara: subdividido y pegado a la cabeza nueva, 2,5 mm por fuera | las dos capas de la cara sobre la rejilla de la cabeza lisa, a `mould` (los ojos) y 0,7 mm más (la boca) por fuera, antes de agrandarla |
| `persona(nombre, x0, c)` y `REPARTO` | `buildLp(receta)`; los personajes, en `LP_PRESETS` (con los ajustes de −1…1 de `BODY_RANGE`) |
| `pegar(pieza, hueso)`: cada pieza, rígida con su hueso | igual (un hueso por vértice); el tronco, por alturas (cadera, columna y pecho) |
| Blender (Z arriba, mirando a −Y) | VRM (Y arriba, mirando a +Z): `(x, y, z) → (x, z, −y)` |
| la plantilla de la cara (`<quien>_plantilla`) y `lp2_caras.ojos` / `boca` | dos capas de la plantilla con sus hojas de dibujos (`faces.ts`, con el lienzo del navegador) y las expresiones de VRM |
| `OJOS`, `BOCA`, `HUMOR`, `MIRADA`, `TINTA`, `BLANCO` | las mismas tablas en `faces.ts` (solo las caras que se usan) |
| `bocas_palabra` | `mouthsOf` en `world/people/mouth.ts` (la boca al hablar en el chat) |

## Lo que es de xenxo (se respeta al traer cambios)

- **Pose T** (VRM): los brazos en horizontal, las palmas hacia abajo y el pulgar hacia delante (en el
  vídeo cuelgan); los pies con su hueso (los zapatos van con él), las clavículas y un hueso por dedo.
- **Colores por vértice y normales lisas**: una malla por personaje y dos materiales (lo mate y lo que
  brilla). Unos 12 000 a 15 000 triángulos y un VRM de unos 400 KB (las facetadas de antes, unos 3 000
  y 100 KB): como los avatares de serie ligeros, menos de la mitad del presupuesto de un avatar.
- **Las juntas** (los hombros, los codos y las rodillas): en el vídeo los brazos cuelgan y sus esferas
  ya van a lo largo del brazo, y el codo y la rodilla son octógonos biselados como los tubos («así no
  se nota la junta»). Aquí (`joint`), bolas de revolución alrededor del tubo y, en cada mitad, con la
  sección del tubo que entra por ese lado: se juntan por un anillo plano, sin dientes. Lo que queda
  dentro de un tubo no se hace.
- **Las bocas de tubo que quedan dentro de otra pieza**, abiertas (`open`): los brazos en el hombro y
  el codo, las piernas, el cuello, los dedos y el pulgar en la mano, las puntas del pelo en el pelo, la
  cadera y la falda en el tronco. La manga larga acaba dentro del puño, no en la muñeca.
- **Las bolas, por su tamaño** (unos 3 cm de arista) y no por sus tramos de subdivisión; las esferas
  pequeñas (botones, puntos), al menos 8 × 6. Las esferas biseladas (no bolas), algo por dentro de sus
  vértices, como queda el bisel.
- **La cara en el mundo**: las rayas, un 30 % más gruesas (`INK`: se ve a unos metros) y las capas
  mezcladas, no recortadas (con las mipmaps, un recorte se comía las cejas); de cada capa, solo la
  parte donde su hoja dibuja algo (`EYES_AT`, `MOUTH_AT`).
- **Con traje**, el tronco es la camisa por delante (entre la americana abierta, como en el vídeo) y la
  americana por detrás: la americana está cortada por un plano también por la espalda.
- **Lo que se puede elegir**: los pendientes, las gafas, el bigote y la perilla, para cualquiera (en el
  vídeo van con su personaje); y de más: rapado, calvo, media melena y coleta; camiseta, pantalón
  corto y falda. Las caras de siempre son nueve de las del vídeo, con los ojos abiertos de serie.
- **Xen no está**: es el personaje de xenxo (el jugador n.º 0); «El Bloque» es de los vecinos. Un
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
