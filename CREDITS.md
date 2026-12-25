# Créditos

Los recursos gráficos que no son propios son de dominio público (CC0): no hace falta atribuirlos, pero se agradece.
La excepción son las texturas generadas con IA (abajo), que tienen su propia nota.

- **Texturas y cielo**: [Poly Haven](https://polyhaven.com) y [ambientCG](https://ambientcg.com) (CC0). La lista exacta está en
  `apps/web/src/world/material-library.json` y `apps/web/src/world/sky-day.json`.
- **Personas de serie**: generadas con [MPFB / MakeHuman](https://static.makehumancommunity.org)
  y sus paquetes de recursos CC0 (pieles, pelo, ropa).
- **Configurador de fundas** (`apps/web/public/fundas/`, de `tools/avatars/kit/forge_kit.py`): la
  malla base, sus ajustes de cuerpo y cara, el esqueleto, las pieles y las piezas (pelo, cejas,
  barbas, ropa, calzado, gorros, gafas y guantes) de [MakeHuman](http://www.makehumancommunity.org)
  y sus paquetes de la comunidad, solo los publicados como CC0 (la lista está en `CATALOG`).
  Los implantes, los mapas de la piel (zonas, juntas, maquillaje) y las muestras de los acabados
  los hace la propia forja (`maps.py`, `IMPLANTS`), sin recursos de fuera.
- **Funda desde una foto**: [MediaPipe](https://ai.google.dev/edge/mediapipe) de Google (Face Landmarker y
  su motor en WebAssembly, Apache-2.0), servidos desde xenxo (`apps/web/public/fundas/vision/NOTICE.txt`).
- **Gestos desde un vídeo**: [MediaPipe](https://ai.google.dev/edge/mediapipe) de Google (Pose Landmarker
  y Hand Landmarker, con el mismo motor, Apache-2.0), servidos desde xenxo
  (`apps/web/public/gestos/vision/NOTICE.txt`).
- **Animaciones**: [Universal Animation Library](https://quaternius.com/packs/universalanimationlibrary.html) y [Universal Animation Library 2](https://quaternius.com/packs/universalanimationlibrary2.html) de Quaternius (CC0).
- **Kits de ciudad** (`tools/kits/kenney/`): packs de [Kenney](https://kenney.nl) (CC0), descargados el 27-10-2026. La lista está en `tools/kits/README.md`.
- **Armas de Distrito Cero y el cofre del botín** (`tools/models/library/weapon_*`, `loot_crate*` y las fichas de
  `apps/web/public/armas/`): [Blaster Kit](https://kenney.nl/assets/blaster-kit) de Kenney (CC0), descargado el
  03-11-2026 y preparado con `tools/models/library/blasters.mjs`.
- **Los trastos gigantes de La Trastorre** (`tools/models/library/trastos_*` y `trasto_*`): unos sesenta modelos de
  [Poly Haven](https://polyhaven.com/models) (CC0), descargados el 25-12-2026; cuáles, en
  `tools/models/trastos/catalog.mjs` y en el `meta.json` de cada uno. **Modificados**: simplificados, a otro tamaño, juntos en
  un atlas por escenario y con las letras y los logotipos tapados. Los cuadros y la valla
  (`tools/models/trastos/arte/`) y lo forjado (el tren, el tostador, el lápiz, los cubos…) son propios.
- **Coche para conducir** (`tools/models/library/vehicle_car*`): «Car Concept», de los modelos de
  muestra de glTF de Khronos ([KhronosGroup/glTF-Sample-Assets](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/CarConcept)),
  © The Khronos Group, con licencia [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/); hecho a
  partir de un modelo de dominio público de Unity Fan. **Modificado** para xenxo con
  `tools/models/library/concept-car.mjs`: sin los logotipos de Khronos (sus marcas no entran en la
  licencia; la matrícula, que lo llevaba, es ahora una de xenxo hecha aquí, y los flancos de los
  neumáticos, que llevaban sus nombres en relieve, van lisos: `car-plate.mjs`), sin piezas ocultas, simplificado, con el cristal sin transmisión y separado en carrocería, puertas y
  ruedas. No es CC0: hay que mantener esta atribución.
- **Mandos y manos en la VR** (`apps/web/public/xr/profiles/`, copiados con `tools/xr/fetch-profiles.mjs`):
  [WebXR Input Profiles](https://github.com/immersive-web/webxr-input-profiles) del grupo Immersive Web
  del W3C, © Amazon, con licencia MIT (su `LICENSE.md` va al lado). Los modelos de los mandos llevan
  las marcas de sus fabricantes solo para que se reconozca el aparato; la licencia no da permiso para
  usarlas en otra cosa.
- **Física del coche**: [Rapier](https://rapier.rs) de Dimforge (Apache-2.0), su vehículo de rayos con suspensión.
- **Reescalado de la imagen** (`apps/web/src/world/fsr.ts`): EASU y RCAS de
  [FidelityFX Super Resolution 1](https://github.com/GPUOpen-Effects/FidelityFX-FSR) de AMD, portados a WebGL
  desde `ffx_fsr1.h` (v1.20210629). © 2021 Advanced Micro Devices, Inc., con licencia MIT: su aviso va
  entero en el propio archivo y hay que mantenerlo.
- **Tipografías**: Unbounded de NORD ID (la marca, titulares, carteles y, con su peso fino, los rótulos de neón; el logo es la «x» de su Bold, en `tools/icons/make.py`, y las letras de pie del nexo son su Bold extruida, en `tools/forge/nexo.py`), Inter (texto) y JetBrains Mono de JetBrains (datos), todas con licencia SIL Open Font License y empaquetadas con la web (sin CDN). Núcleo (`games/nucleo`) lleva las suyas, las mismas, con sus licencias en `fonts/`.

## Generado con IA

Texturas en `tools/materials/generated/` (cada una con su `meta.json`: plataforma, modelo, fecha,
plan y prompt). Son de xenxo según las condiciones de cada plataforma, que dan la propiedad y el
uso comercial de lo generado, pero **no son CC0**: las condiciones de Higgsfield prohíben usar sus
resultados para entrenar modelos de IA, y esa restricción acompaña a estas imágenes.

- **Conceptos de las cuatro ciudades** (`docs/conceptos/`, con su `meta.json`): ocho imágenes de
  referencia de estilo para Distrito Cero, Arcade, Píxel y Taller. No se sirven en el mundo.
- **Panorámica de la megaciudad** (`tools/materials/generated/nexo-panorama/`): megaciudad cyberpunk
  y espacio, de noche y de día. Seis paneles generados con Higgsfield (GPT Image 2.5, plan Plus,
  26-10-2026) y unidos con `stitch.py`. Fue el fondo del nexo; ya no se sirve en el mundo (ese
  fondo es ahora una ciudad en 3D hecha en código) y se conserva como referencia de estilo.
- **Modelos 3D de la vida de las ciudades** (`tools/models/generated/`, cada uno con su
  `meta.json`): coche volador (`hover_car`), dron de reparto (`drone`) y máquina expendedora
  (`vending`) y máquina recreativa de Arcade (`arcade_cabinet`). Generados con Higgsfield (Tripo, plan Plus, 27-10-2026); `tools/forge/pack.mjs` los
  pone a su tamaño y los optimiza.
- **Escultura de Xen** en Distrito Cero (`tools/models/generated/xen_statue/`): el modelo 3D del
  personaje oficial de xenxo.io, generado por Pencho con **Tripo** a partir de su diseño. Si viene
  del plan gratuito de Tripo, su licencia es CC BY 4.0: «Modelo generado con Tripo (tripo3d.ai)».
  Retocado en Blender (noviembre de 2026): la máscara oficial de xenxo y la capucha mate.

Herramientas: Blender, VRM Add-on for Blender, glTF-Transform, meshoptimizer, three.js, @pixiv/three-vrm.
