# Editor de parcelas (diseño)

**Estado:** propuesta, fase 3 del plan para hacer crecer la comunidad. Todavía no hay nada hecho.

## Qué es

Hoy, construir en una parcela pide una clave `xk_` y un agente: el servidor MCP o un programa propio.
El editor es la misma cosa con ratón o con el dedo. Quien tiene un proyecto publicado en una parcela
pulsa «Construir aquí» dentro del mundo y coloca, mueve, gira y borra piezas, sin clave, sin agente y
sin código.

No es una vía nueva para escribir en el mundo. El editor es un cliente más, que manda las mismas
mutaciones que el MCP y pasa por las mismas reglas del servidor (las cuatro reglas de `CLAUDE.md`).

## Lo que ya hay y se aprovecha

- **El contrato.** `MUTATE_WORLD` con `SPAWN`, `PATCH` y `DESPAWN`, `base_rev` e idempotencia (§8).
  Además, `checkZone`, `checkParcel` y `PARCEL_BUDGETS`: 48 entidades, 24 000 triángulos, una luz y
  12 m de alto. Como mucho, 30 mutaciones por actor y minuto.
- **El MCP** (`packages/mcp`). Sus herramientas (`get_parcel`, `place_shape`, `place_label`,
  `place_light`, `upload_model`, `place_model`, `update_piece` y `remove_pieces`) son el catálogo del
  editor. Hacen lo mismo y el servidor las valida igual.
- **La zona de pruebas de Taller** (`hud/SandboxTools.tsx`, `net/sandbox.ts`). Ya tiene piezas
  básicas, colores y tamaños, colocar delante, deshacer y borrar lo tuyo. Es la base del panel.
- **Los modelos** (`packages/assets`). `gltf-transform` los optimiza en el navegador e `inspectGlb`
  los mide en el servidor. Las subidas tienen tope (`USER_QUOTA_BYTES`, `STORAGE_CAP_BYTES` y
  subidas al día).

## Cómo se entra, sin vías privilegiadas

1. Con cuenta y dentro de su parcela, o desde Proyectos → «Construir en el mundo», el dueño de un
   proyecto publicado pulsa «Construir aquí».
2. El Worker da un **pase de parcela**: `POST /me/projects/<id>/build`, con `limit()`. Es un token
   como el que da `/auth/agent` para una clave `xk_`:
   - la zona: el chunk y el rectángulo de la parcela;
   - el dueño de lo que se construya: `prj_<id>`;
   - la versión de sesiones de la cuenta (`sv`).

   Dura poco (una hora, renovable mientras se edita) y deja de valer si el proyecto deja de estar
   publicado o se cierran las sesiones (`/me/logout-all`).
3. Con el pase, el navegador abre una segunda conexión al distrito, como un agente de parcela. El
   servidor no cambia. Lo construido lleva la firma del proyecto («Agentes» lo cuenta igual) y la
   persona sigue siendo ella en su conexión de siempre.

Así no hay que copiar ni guardar ninguna clave. El pase no sirve para nada fuera de esa parcela.

## La interfaz

- **Modo construir** (tecla B o botón). La cámara pasa a una vista orbital sobre la parcela, con una
  rejilla de 0,25 m y el borde de la parcela pintado. El personaje se queda quieto.
- **Paleta.**
  - piezas básicas: caja, cilindro, esfera y rampa;
  - rótulos, en castellano y en inglés (`label@1.i18n`);
  - la luz;
  - modelos: los tuyos y una biblioteca del sistema.

  Los colores y materiales salen de la biblioteca (`xenxo:<biblioteca>.<tinte>`).
- **Seleccionar y mover.** Un gizmo (`TransformControls` de drei) con pasos de 0,25 m, 15° y ×0,25,
  más duplicar, alinear al suelo y borrar.
- **El presupuesto, a la vista.** Entidades (12/48), triángulos, la luz y la altura. Lo que no cabe se
  marca antes de mandarlo, aunque al final decide el servidor.
- **Deshacer y rehacer.** Una pila local de operaciones inversas: `SPAWN` ↔ `DESPAWN` y `PATCH` con lo
  de antes, siempre con `base_rev`. Si otra sesión cambió la pieza, sale `version_conflict` y se dice.
- **Ritmo.** El gizmo manda un `PATCH` al soltar, nunca mientras se arrastra. Así se cabe de sobra en
  las 30 mutaciones por minuto. Mover varias piezas a la vez son varias mutaciones; si se queda corto,
  la v2 añade un `BATCH` al protocolo, versionado.
- **En el móvil**, sin gizmo: colocar delante, mover con flechas y girar y escalar con botones.
- **En las gafas**, nada en la primera versión.
- **Textos** en `i18n.ts` e **iconos** de línea en `hud/icons.tsx`, como el resto del HUD.

## Modelos

- **Subir un GLB.** Se optimiza en el navegador: `dedup`, `weld`, simplificar hasta el presupuesto y
  texturas de 1024 px como mucho (sin Draco: lo prohíbe la regla de los GLB). Después se comprueba con
  la misma inspección y se sube con los topes de siempre. Si no cabe, se dice cuánto sobra.
- **La biblioteca del sistema.** Modelos CC0 de las fuentes de `docs/RECURSOS.md`, preparados con
  `tools/models/library/`. Se sirven como estáticos en `/s/<hash>`, sin coste: colocarlos no sube
  nada ni gasta cuota.

## Revisión y moderación

- Funciona como lo que construye un agente. Va directo al mundo y es del proyecto (`prj_<id>`).
  Cualquiera puede denunciarlo y moderación lo quita. El proyecto ya pasó su revisión al publicarse.
- Más adelante, los borradores: lo que se edita solo lo ve su autor hasta que lo publica de golpe. El
  protocolo ya reserva `target: "proposal"` para eso.

## Coste en el plan gratuito

- **Cada cambio** es un mensaje por el WebSocket del distrito y una escritura en el SQLite del Durable
  Object. Los mensajes cuentan a 20:1 frente a las peticiones (`docs/LIMITES-CLOUDFLARE.md`). Con el
  tope de 30 mutaciones por minuto, alguien editando a tope gasta en torno a 1,5 peticiones por
  minuto: menos que sus propias poses.
- **Lo que sí cuesta:**
  - abrir el pase: una petición al Worker y la segunda conexión;
  - los modelos subidos: R2, con los topes por persona y al día.
- **Si un distrito se llena de creadores**, se lleva a un nodo: el NAS por el túnel de Cloudflare
  (`tools/district-host`, `/mod/chunks/<id>/move`). El editor no cambia, porque habla con el chunk
  como siempre.
- **Ningún dato nuevo de nadie.** Lo construido es del proyecto y el pase no se guarda.

## Fases

1. **Construir con piezas** (dos o tres semanas):
   - el pase de parcela;
   - el modo construir con piezas básicas, rótulos y la luz;
   - el gizmo, el presupuesto y deshacer.

   Solo en escritorio.
2. **Modelos y móvil:**
   - subir modelos y la biblioteca del sistema;
   - los materiales de la biblioteca;
   - duplicar y alinear;
   - el modo móvil.
3. **Juego sin código.** Dentro de la parcela:
   - puertas a sus juegos (`portal@1`);
   - carreras (`checkpoint@1`), monedas (`collectible@1`) y su marcador (`scoreboard@1`).

   Ahí encajan también las carreras realistas de la fase 5, hechas como un distrito de la comunidad.
4. **Borradores y plantillas:** `target: "proposal"`, copiar y pegar entre parcelas, y plantillas
   para empezar.

## Preguntas abiertas

- **¿Quién puede usarlo?** ¿Solo los proyectos aprobados (`review = 'approved'`) o cualquiera
  publicado? Propuesta: cualquiera publicado, como el MCP.
- **¿Más presupuesto para las parcelas?** Solo después de medir en unas Quest 3, que es la regla del
  repo.
- **¿Segunda conexión o la misma sesión con el pase?** Propuesta: la segunda conexión, como un agente,
  porque así el servidor no cambia.
- **¿Qué modelos van en la biblioteca y cuánto pesan entre todos?**

## Cómo se comprobará

- **Conformidad**, en un escenario «editor de parcelas»:
  - solo el dueño de un proyecto publicado recibe el pase;
  - el pase caduca y deja de valer al cerrar las sesiones;
  - con él solo se construye dentro de su parcela y con las reglas de siempre.
- **`test:editor`**, con la lógica sin Three.js: la pila de deshacer, el presupuesto y los pasos del
  gizmo.
- **A mano:** construir una parcela entera en escritorio y en móvil, y mirarla en «Ligero» y en
  «Alto», de día y de noche.
