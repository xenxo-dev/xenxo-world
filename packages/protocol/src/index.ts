/**
 * @xenxo/protocol — el contrato del mundo.
 *
 * Esto es lo que tiene que durar. Ningún tipo de aquí conoce Three.js, React,
 * Cloudflare ni Supabase. Si un cambio aquí rompe a un cliente antiguo, es una
 * versión nueva del componente o del protocolo, nunca una edición silenciosa.
 *
 * Convenciones (las mismas que glTF 2.0):
 *   - Unidades en metros. Eje Y hacia arriba. Sistema dextrógiro.
 *   - Cuaterniones en orden [x, y, z, w].
 *   - Posiciones de entidades RELATIVAS a su chunk (evita jitter de float32).
 */
import { z } from "zod";
import { CAR_PAINT_IDS } from "./cars";
import { GHOST_DELTA_MAX, GHOST_HZ, GHOST_MAX_FRAMES, GHOST_MAX_MS, GHOST_STRIDE } from "./ghost";
import { WEAPON_IDS } from "./weapons";
import { LP_CODE_RE, decodeLp } from "./lowpoly";

export const PROTOCOL_VERSION = 0 as const;
export const ENTITY_SCHEMA = "xenxo.entity/0" as const;

/* ------------------------------------------------------------------ */
/* Primitivas                                                          */
/* ------------------------------------------------------------------ */

const finite = z.number().finite();
export const Vec3 = z.tuple([finite, finite, finite]);
export const Quat = z.tuple([finite, finite, finite, finite]);
export const Hash = z.string().regex(/^sha256:[0-9a-f]{64}$/, "hash sha256:<64 hex>");
export const ChunkId = z.string().regex(/^c_-?\d{1,6}_-?\d{1,6}$/, "chunk c_<x>_<z>");
export const EntityId = z.string().regex(/^[a-zA-Z0-9_-]{6,64}$/);
export const HexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/);

export type Vec3 = z.infer<typeof Vec3>;
export type Quat = z.infer<typeof Quat>;

/** Lado del chunk en metros. */
export const CHUNK_SIZE = 64;

/**
 * Lugares con nombre propio. El nexo es la entrada: un vestíbulo fuera del mapa con
 * portales a los distritos (la plaza) y a los proyectos de la comunidad.
 */
export const PLACES = { nexo: "c_0_-1000", plaza: "c_0_0" } as const;

/** Categorías de proyecto que los clientes conocen (otras se tratan como "other"). */
export const PROJECT_CATEGORIES = ["game3d", "game2d", "social", "tool", "other"] as const;
export type ProjectCategory = (typeof PROJECT_CATEGORIES)[number];

/** Presupuestos por defecto. El servidor manda; el cliente solo los lee. */
export const BUDGETS = {
  maxEntitiesPerChunk: 400,
  maxTrisPerChunk: 300_000,
  maxTrisPerEntity: 50_000,
  maxMutationsPerMinute: 30,
  maxPoseHz: 15,
  maxLabelChars: 140,
  maxChatChars: 280,
  /** Luces puntuales por chunk (los clientes ligeros las ignoran). */
  maxLightsPerChunk: 16,
  /** Mensajes de chat por sesión en una ventana de 10 s. */
  maxChatPer10s: 5,
} as const;

/**
 * Lo que puede construir el agente de una parcela (10 × 10 m, hasta maxHeight m de alto). Cuenta
 * lo de su proyecto, no lo del chunk: 16 parcelas llenas caben en un distrito y en unas gafas.
 */
export const PARCEL_BUDGETS = { maxEntities: 48, maxTris: 24_000, maxLights: 1, maxHeight: 12 } as const;

/* ------------------------------------------------------------------ */
/* Componentes (versionados: "<nombre>@<versión>")                      */
/* ------------------------------------------------------------------ */

export const TransformV1 = z.object({
  /** Posición local al chunk. */
  p: Vec3,
  r: Quat.default([0, 0, 0, 1]),
  s: Vec3.default([1, 1, 1]),
  parent: EntityId.nullable().default(null),
});

/** Geometría básica. Lo que un agente puede construir sin subir assets. */
export const PrimitiveV1 = z.object({
  shape: z.enum(["box", "sphere", "cylinder", "plane"]),
  size: Vec3,
  color: HexColor,
  emissive: z.boolean().default(false),
  /**
   * Acabado de la superficie. Pista para clientes con buena gráfica (brillo, reflejos);
   * los ligeros (Quest, móvil) pueden ignorarlo y pintarlo mate.
   */
  finish: z.enum(["matte", "glossy", "metal", "glass"]).default("matte"),
});

export const MeshV1 = z.object({
  lods: z
    .array(
      z.object({
        hash: Hash,
        media: z.literal("model/gltf-binary"),
        tris: z.number().int().nonnegative(),
      }),
    )
    .min(1)
    .max(4),
  /**
   * El último nivel es solo para verlo de lejos: a más de `near` m de la caja del modelo, ese; más cerca,
   * el que toque de los demás (que no se piden hasta entonces). Quien no lo entienda sigue como siempre.
   */
  near: z.number().min(5).max(400).optional(),
});

export const ColliderV1 = z.object({
  shape: z.enum(["box", "sphere"]),
  half_extents: Vec3,
  trigger: z.boolean().default(false),
  /**
   * Chocar con la forma real del `mesh@1` de la misma entidad (su nivel más ligero), no con la
   * caja. La caja (`shape` + `half_extents`, centrada en el transform) queda de reserva: la usan
   * los clientes que no lo entienden y mientras el modelo no ha llegado. Los clientes pueden
   * volver a la caja si el modelo es demasiado denso para colisionar.
   */
  from_mesh: z.boolean().optional(),
  /** Es un asiento aunque sea estrecho (una silla): quien se sienta cerca se pone en él, de cara a su +Z. */
  seat: z.boolean().optional(),
});

/**
 * Varias cajas sólidas de una vez, en los ejes de la entidad (un mueble con patas, una pieza irregular,
 * unas aspas): `[x, y, z, medio ancho, medio alto, medio fondo, giro en grados]`, con el centro de cada
 * caja respecto al `transform@1`. Con `mover@1`, se mueven con ella. Como `collider@1`, sin modelo ni
 * zonas: solo cajas derechas.
 */
export const CollidersV1 = z.object({
  boxes: z
    .array(
      z.tuple([
        z.number().min(-200).max(200),
        z.number().min(-200).max(260),
        z.number().min(-200).max(200),
        z.number().min(0.01).max(100),
        z.number().min(0.01).max(130),
        z.number().min(0.01).max(100),
        z.number().min(-360).max(360),
      ]),
    )
    .min(1)
    .max(128),
});

export const LabelV1 = z.object({
  text: z.string().min(1).max(BUDGETS.maxLabelChars),
  billboard: z.boolean().default(true),
  /** Altura de letra en metros. */
  size: z.number().min(0.05).max(4).default(0.6),
  /**
   * Traducciones opcionales por código de idioma ISO 639-1 ("es", "en", "ca"…).
   * Si no hay traducción para el idioma del visitante, se muestra `text`.
   */
  i18n: z
    .record(z.string().regex(/^[a-z]{2}$/), z.string().min(1).max(BUDGETS.maxLabelChars))
    .refine((o) => Object.keys(o).length <= 12, "máximo 12 idiomas por label")
    .optional(),
  /**
   * Estilo del rótulo: "plain" (texto claro con contorno, el de siempre) o "neon"
   * (letras de tubo de neón que se encienden de noche). Los clientes que no lo
   * conozcan lo dibujan como "plain".
   */
  style: z.string().regex(/^[a-z_]{1,16}$/).default("plain"),
  /** Color del texto (o del neón). Si falta, el cliente elige uno legible. */
  color: HexColor.optional(),
  /**
   * Ancho máximo en metros: el texto se parte en varias líneas centradas. Si falta, una línea.
   * Los clientes que no lo conozcan lo dibujan en una línea.
   */
  width: z.number().min(0.5).max(40).optional(),
  /**
   * Distancia (m) a partir de la cual el texto se desvanece y deja de verse: para los textos
   * secundarios, que solo hacen falta de cerca. Si falta, se ve siempre.
   */
  max_distance: z.number().min(1).max(500).optional(),
});

/** Texto de un label en el idioma pedido, con `text` como respaldo. */
export function labelText(label: { text: string; i18n?: Record<string, string> }, lang: string): string {
  return label.i18n?.[lang] ?? label.text;
}

/**
 * Luz puntual (farolas, neones). Es una pista: cada cliente decide si la dibuja
 * según su gráfica; el mundo debe verse bien sin ella.
 */
export const LightV1 = z.object({
  type: z.literal("point"),
  color: HexColor,
  /** 0–10, en unidades de Three.js (candelas aproximadas). */
  intensity: z.number().min(0).max(10),
  /** Alcance en metros. */
  range: z.number().min(0.5).max(30),
  /** Solo de noche (farolas) o siempre. */
  when: z.enum(["night", "always"]).default("night"),
});

/**
 * Portal: un marco de `size` metros (ancho × alto), centrado en el transform y mirando a +Z.
 * Un cliente lo activa cuando el jugador entra en la franja de PORTAL_ZONE_DEPTH metros delante
 * del marco (y tan ancha como él):
 *  - `chunk`: viaja a ese chunk (y aparece en `spawn` mirando hacia `yaw` grados, si vienen).
 *  - `project`: muestra la ficha del proyecto del Directory (portada, autor, enlace). Nunca
 *    abre un enlace sin que la persona pulse: el enlace sale del Directory, no del portal.
 */
/** Fondo de la franja que activa un portal, delante del marco (m). Llega hasta su peana. */
export const PORTAL_ZONE_DEPTH = 3.4;

export const PortalV1 = z.object({
  to: z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("chunk"),
      chunk_id: ChunkId,
      spawn: Vec3.optional(),
      /** Hacia dónde mira al llegar, en grados (0 = norte, −Z; 90 = oeste). */
      yaw: z.number().min(-360).max(360).optional(),
    }),
    z.object({ kind: z.literal("project"), project_id: z.string().regex(/^[a-zA-Z0-9_-]{4,40}$/) }),
  ]),
  size: z.tuple([z.number().min(0.5).max(16), z.number().min(0.5).max(16)]).default([4, 2.25]),
  /** Portada (imagen subida con /assets?kind=cover). Sin portada, el cliente dibuja un velo de luz. */
  cover: Hash.optional(),
  /** Nombre que se enseña al acercarse (dato, no instrucciones). */
  title: z.string().min(1).max(BUDGETS.maxLabelChars).optional(),
  i18n: z
    .record(z.string().regex(/^[a-z]{2}$/), z.string().min(1).max(BUDGETS.maxLabelChars))
    .refine((o) => Object.keys(o).length <= 12, "máximo 12 idiomas")
    .optional(),
  /** Categoría ("game3d", "game2d", "social", "tool", "other"…): pista de color para el cliente. */
  category: z.string().regex(/^[a-z0-9_]{1,16}$/).optional(),
  /** Color del velo de luz (sin portada). Si no está, el de la categoría. */
  color: HexColor.optional(),
  /**
   * Cerrado («próximamente»): el cliente lo dibuja apagado y, al entrar en su franja, solo avisa;
   * no viaja. El servidor del destino tampoco deja entrar (salvo a moderación).
   */
  closed: z.boolean().optional(),
});

/**
 * Holograma: la geometría de la entidad (su `mesh@1` o su `primitive@1`) se dibuja como luz
 * proyectada, translúcida y del color dado, con líneas de barrido. No hace sombra ni tapa nada.
 * Los clientes que no lo conozcan la dibujan normal.
 */
export const HologramV1 = z.object({
  color: HexColor.optional(),
  /** 0,05–1: cuánto se ve (por defecto 0,6). */
  opacity: z.number().min(0.05).max(1).default(0.6),
});

/* --- Actividades (búsquedas, carreras y marcadores). Las valida el servidor del lugar. --- */

/** Nombre corto de una búsqueda o una carrera (único por dueño dentro del lugar). */
export const ActivityId = z.string().regex(/^[a-z0-9_-]{1,32}$/);

/**
 * Objeto de una búsqueda: se recoge al acercarse (`radius` m). El cliente avisa con COLLECT y el
 * servidor comprueba que la pose de esa sesión esté cerca de verdad. Cada cuenta lleva su cuenta;
 * lo recogido deja de dibujarse para quien ya lo tiene. Lo que se ve es su `mesh@1` o `primitive@1`.
 */
/** Texto corto de una actividad en varios idiomas (dato del mundo, nunca instrucciones). */
export const ActivityNote = z
  .record(z.string().regex(/^[a-z]{2}$/), z.string().min(1).max(240))
  .refine((o) => Object.keys(o).length <= 12, "máximo 12 idiomas");

export const CollectibleV1 = z.object({
  set: ActivityId,
  radius: z.number().min(0.5).max(5).default(1.5),
  /** Lo que cuenta al recogerlo (un trozo de historia). Opcional; viaja en COLLECTED. */
  note: ActivityNote.optional(),
});

/**
 * Punto de una carrera: `start` (salida), `cp` (en orden por `order`, desde 1) y `finish` (meta).
 * El cliente avisa con CHECKPOINT al entrar en el círculo de `radius` m; el tiempo lo mide el
 * servidor, que exige el orden y la cercanía y rechaza lo imposible de rápido.
 */
export const CheckpointV1 = z.object({
  race: ActivityId,
  role: z.enum(["start", "cp", "finish"]),
  order: z.number().int().min(0).max(63).default(0),
  radius: z.number().min(0.5).max(8).default(2.5),
  /**
   * En la salida (`start`): la carrera se corre en coche (hoy solo `car`; §7 «Carreras de salida
   * conjunta»). Sus puntos solo cuentan conduciendo. Sin el campo, a pie.
   */
  vehicle: z.enum(["car"]).optional(),
  /**
   * En la salida: `grid` = salida conjunta. La salida es una parrilla: quien se pone en ella entra
   * en la ronda que se está formando, el servidor da la hora de salida y la clasificación (`ROUND`).
   * Sin el campo, cada uno corre contra el reloj cuando quiere (`RACE`).
   */
  mode: z.enum(["grid"]).optional(),
  /** En la salida: vueltas (por defecto, 1). En cada vuelta se pasa por todos los puntos y por la meta. */
  laps: z.number().int().min(1).max(9).optional(),
  /**
   * En la salida de una carrera con parrilla: sus cajones, en orden (el primero, la pole), en metros
   * del lugar como `transform@1.p`; miran hacia donde mira la entidad (el giro de su `transform@1`).
   * A quien entra en la ronda el servidor le da uno (`ROUND.entrants[].slot`) y su cliente lo coloca
   * en él. Caben tantos como cajones (sin el campo, hasta 16 y cada cual donde se pare).
   */
  grid: z.array(Vec3).min(1).max(16).optional(),
  /**
   * En la salida de una carrera con parrilla: dónde va su semáforo (el centro de una fila de cinco
   * luces, de lado a lado de la pista, a 1,1 m una de otra). El cliente las dibuja y las enciende con
   * la cuenta atrás de `ROUND` (una roja más cada segundo; verdes en la salida). Sin el campo, sin semáforo.
   */
  lights: Vec3.optional(),
});

/**
 * Tablero de baldosas (el juego de la plaza de Píxel): `cols` × `rows` baldosas de `size` m,
 * centrado en la entidad y en el suelo (sin giro). El servidor enciende una figura cada ronda
 * mientras hay alguien encima y la marca como pisada con la pose de cada sesión (TILES); el
 * cliente solo la dibuja. Cada ronda ganada da un punto del día a cada cuenta que pisó alguna.
 */
export const TilesV1 = z.object({
  id: ActivityId,
  cols: z.number().int().min(2).max(12).default(8),
  rows: z.number().int().min(2).max(12).default(8),
  size: z.number().min(1).max(5).default(3),
});

/**
 * Juego de pillar (§9 decies): un corro en el suelo, de `radius` m y centrado en la entidad. Quien se
 * queda dentro entra en la ronda que se forma; con las personas que hacen falta empieza la cuenta
 * atrás y, a su hora, el servidor elige quién la lleva. `tag` (pilla-pilla): quien la lleva toca a
 * alguien y pasa a llevarla el otro; gana quien menos tiempo la ha llevado. `infection`: quien es
 * pillado se pasa a los que pillan; ganan quienes aguantan hasta el final o, si caen todos, quien más
 * ha pillado. Se juega dentro de `area` (un círculo de `r` m; sin `c`, el del corro): quien pasa
 * unos segundos fuera se queda fuera. Lo lleva el servidor con las poses (TAG_ROUND); el cliente solo
 * avisa de que ha tocado a alguien (TAG).
 */
export const TagV1 = z.object({
  id: ActivityId,
  mode: z.enum(["tag", "infection"]).default("tag"),
  radius: z.number().min(1.5).max(5).default(3),
  area: z.object({ c: Vec3.optional(), r: z.number().min(10).max(120) }).default({ r: 40 }),
  /** Lo que dura una ronda (s). */
  seconds: z.number().int().min(30).max(300).default(120),
});

/**
 * Placa de impulso: quien la pisa corre más durante unos segundos (en el cliente; el servidor no
 * cuenta nada). Para las carreras: `speed` no pasa de 12 m/s, por debajo del límite con el que el
 * servidor anula un tiempo imposible. Las gafas la ignoran (allí manda el casco).
 */
export const BoostV1 = z.object({
  speed: z.number().min(6).max(12).default(9),
  seconds: z.number().min(0.5).max(4).default(2),
  radius: z.number().min(0.5).max(5).default(1.8),
});

/*
 * Lo que se mueve, bota o empuja (§9 undecies). Lo lleva cada cliente sobre su propio personaje y sale
 * todo de la hora del servidor (movers.ts): no viaja nada y todos lo ven igual. Al servidor no le toca
 * más que lo de siempre: que nadie se mueva más deprisa de lo que se puede.
 */

/**
 * Bota: quien cae en su zona (`half`: media planta en X y Z, en ejes de la entidad, a la altura de lo
 * que se pisa ahí) sale hacia arriba a `up` m/s, o con la parte `keep` de la velocidad que traía si es
 * más (un colchón: `up` 0 y `keep` 0,5). `push` añade un empujón horizontal (m/s, en ejes del lugar).
 */
export const BounceV1 = z.object({
  up: z.number().min(0).max(18).default(9),
  keep: z.number().min(0).max(0.8).default(0),
  half: z.tuple([z.number().min(0.2).max(20), z.number().min(0.2).max(20)]).default([1, 1]),
  push: z.tuple([z.number().min(-12).max(12), z.number().min(-12).max(12)]).optional(),
  /** A qué suena: un muelle, algo blando, una chapa, un juguete, un timbre o un golpe de gas. */
  sound: z.enum(["spring", "soft", "hot", "squeak", "bell", "toaster", "rocket"]).optional(),
});

/**
 * Aire que empuja dentro de una caja (`half`, en ejes de la entidad): `v` es su velocidad (m/s, en ejes
 * del lugar). Hacia arriba, levanta a quien entra; de lado, lo arrastra (agachado o colgado, casi
 * nada). Con `gust`, a rachas: cada `every` s sopla `on` s.
 */
export const WindV1 = z.object({
  half: Vec3,
  v: Vec3,
  gust: z.object({ every: z.number().min(2).max(300), on: z.number().min(0.5).max(60), phase: z.number().min(0).max(1).default(0) }).optional(),
  /** Cómo se ve: aire (rayas finas), vapor o una racha de lado. */
  look: z.enum(["air", "steam", "gust"]).optional(),
});

/**
 * La entidad se mueve sola (lo que se dibuja y, si tiene, su `collider@1`, que lleva encima a quien lo
 * pisa): `line`, de su sitio a `to` y vuelta; `spin`, da vueltas alrededor de `around` (o de sí misma);
 * `swing`, se balancea colgada de un punto `length` m por encima (con `hit`, el bulto del extremo, de
 * ese radio, empuja a quien pilla). Las cuentas, en movers.ts.
 */
export const MoverV1 = z.object({
  kind: z.enum(["line", "spin", "swing"]),
  period: z.number().min(1).max(300),
  phase: z.number().min(0).max(1).default(0),
  to: Vec3.optional(),
  hold: z.number().min(0).max(0.45).optional(),
  around: Vec3.optional(),
  turn: z.union([z.literal(1), z.literal(-1)]).optional(),
  length: z.number().min(0.5).max(40).optional(),
  angle: z.number().min(1).max(85).optional(),
  hit: z.number().min(0.1).max(4).optional(),
});

/** Tirolina: un cable de la entidad a `to` (m desde su sitio, en ejes del lugar); se coge saltando hacia él y se baja a `speed` m/s. */
export const ZiplineV1 = z.object({
  to: Vec3,
  speed: z.number().min(3).max(13).default(10),
});

/** Aguanta poco: a los `after` s de pisarla se cae (para quien la pisa) y vuelve a los `back` s. */
export const CrumbleV1 = z.object({
  after: z.number().min(0.2).max(5).default(0.7),
  back: z.number().min(1).max(60).default(4),
});

/** Lo difícil que es un tramo de una subida. */
export const CLIMB_GRADES = ["easy", "medium", "hard", "expert"] as const;

/**
 * Una torre que se sube (§9 undecies): el cilindro de `radius` m alrededor de la entidad, desde su
 * altura (el metro 0) hasta `height` m. Sus tramos (`stages`, de abajo arriba) empiezan en su metro
 * `y`; `at` es dónde se aparece al volver a él (y `yaw`, hacia dónde se mira, en grados). El servidor
 * lleva los metros de cada cuenta con sus poses, para el marcador `height`: solo cuenta lo subido desde
 * abajo sin saltos.
 */
export const ClimbV1 = z.object({
  id: ActivityId,
  radius: z.number().min(3).max(40).default(14),
  height: z.number().min(5).max(250),
  stages: z
    .array(
      z.object({
        y: z.number().min(0).max(250),
        grade: z.enum(CLIMB_GRADES).default("easy"),
        name: ActivityNote,
        at: Vec3.optional(),
        yaw: z.number().min(-360).max(360).optional(),
      }),
    )
    .min(1)
    .max(12),
});

/** Marcador de una carrera o una búsqueda de este lugar (y del mismo dueño). El cliente pide SCORES. */
export const ScoreboardV1 = z.object({
  /**
   * `points`: puntos (el tablero de baldosas); `builds`: lo que construyen los agentes en las parcelas;
   * `height`: lo más alto que se ha subido una torre (`climb@1`), en metros.
   */
  kind: z.enum(["race", "hunt", "points", "builds", "height"]),
  /**
   * De cuándo: `all` (de siempre; por defecto en carreras y búsquedas), `week` (semana ISO, UTC)
   * o `day` (hoy, UTC; por defecto en los puntos).
   */
  period: z.enum(["all", "week", "day"]).optional(),
  id: ActivityId,
  /** Tamaño del panel (ancho × alto, m). */
  size: z.tuple([z.number().min(1).max(12), z.number().min(1).max(8)]).default([4, 3]),
});

/** Reservado en v0: el servidor lo rechaza hasta que exista el sandbox WASM. */
export const BehaviorV1 = z.object({
  module: Hash,
  abi: z.literal("xenxo-wasm/0"),
  caps: z.array(z.enum(["world.read", "entity.self.write"])),
  fuel: z.number().int().positive().max(10_000_000),
  where: z.enum(["server", "client", "both"]),
});

export const COMPONENTS = {
  "transform@1": TransformV1,
  "primitive@1": PrimitiveV1,
  "mesh@1": MeshV1,
  "collider@1": ColliderV1,
  "label@1": LabelV1,
  "light@1": LightV1,
  "portal@1": PortalV1,
  "hologram@1": HologramV1,
  "collectible@1": CollectibleV1,
  "checkpoint@1": CheckpointV1,
  "scoreboard@1": ScoreboardV1,
  "boost@1": BoostV1,
  "tiles@1": TilesV1,
  "tag@1": TagV1,
  "colliders@1": CollidersV1,
  "bounce@1": BounceV1,
  "wind@1": WindV1,
  "mover@1": MoverV1,
  "zipline@1": ZiplineV1,
  "crumble@1": CrumbleV1,
  "climb@1": ClimbV1,
  "behavior@1": BehaviorV1,
} as const;

export type ComponentKey = keyof typeof COMPONENTS;
export const ACCEPTED_IN_V0: readonly ComponentKey[] = [
  "transform@1",
  "primitive@1",
  "mesh@1",
  "collider@1",
  "label@1",
  "light@1",
  "portal@1",
  "hologram@1",
  "collectible@1",
  "checkpoint@1",
  "scoreboard@1",
  "boost@1",
  "tiles@1",
  "tag@1",
  "colliders@1",
  "bounce@1",
  "wind@1",
  "mover@1",
  "zipline@1",
  "crumble@1",
  "climb@1",
];

/**
 * Vista estricta (servidor): solo componentes conocidos, transform obligatorio.
 * Los clientes NO usan esto: ignoran lo que no entienden (compatibilidad hacia delante).
 */
export const ComponentsStrict = z
  .object({
    "transform@1": TransformV1,
    "primitive@1": PrimitiveV1.optional(),
    "mesh@1": MeshV1.optional(),
    "collider@1": ColliderV1.optional(),
    "label@1": LabelV1.optional(),
    "light@1": LightV1.optional(),
    "portal@1": PortalV1.optional(),
    "hologram@1": HologramV1.optional(),
    "collectible@1": CollectibleV1.optional(),
    "checkpoint@1": CheckpointV1.optional(),
    "scoreboard@1": ScoreboardV1.optional(),
    "boost@1": BoostV1.optional(),
    "tiles@1": TilesV1.optional(),
    "tag@1": TagV1.optional(),
    "colliders@1": CollidersV1.optional(),
    "bounce@1": BounceV1.optional(),
    "wind@1": WindV1.optional(),
    "mover@1": MoverV1.optional(),
    "zipline@1": ZiplineV1.optional(),
    "crumble@1": CrumbleV1.optional(),
    "climb@1": ClimbV1.optional(),
    "behavior@1": BehaviorV1.optional(),
  })
  .strict();

export type Components = z.infer<typeof ComponentsStrict>;

export const Entity = z.object({
  schema: z.literal(ENTITY_SCHEMA),
  entity_id: EntityId,
  chunk_id: ChunkId,
  owner: z.string(),
  rev: z.number().int().nonnegative(),
  components: z.record(z.string(), z.unknown()),
});
export type Entity = z.infer<typeof Entity>;

/** Coste de render aproximado de una entidad, para aplicar presupuestos. */
export function estimateTris(c: Partial<Components>): number {
  const mesh = c["mesh@1"];
  if (mesh) return Math.max(...mesh.lods.map((l) => l.tris));
  const prim = c["primitive@1"];
  if (prim) return prim.shape === "sphere" ? 960 : prim.shape === "cylinder" ? 128 : 12;
  return 0;
}

/* ------------------------------------------------------------------ */
/* Mensajes                                                            */
/* ------------------------------------------------------------------ */

export const ClientType = z.enum(["browser_desktop", "browser_mobile", "browser_xr", "headless", "native"]);
export const PrincipalKind = z.enum(["guest", "user", "agent"]);

export const Capabilities = z.object({
  xr: z.boolean().default(false),
  hand_tracking: z.boolean().default(false),
  haptics: z.boolean().default(false),
  lod: z.enum(["low", "medium", "high"]).default("medium"),
  /** Pista; el presupuesto real lo decide el servidor. */
  max_tris_hint: z.number().int().positive().optional(),
  /**
   * Sabe llevar la gente de las ciudades de los distritos (§9 nonies): el servidor puede elegir a esta
   * sesión para que mueva a los ciudadanos y reparta su estado a los demás.
   */
  npc_host: z.boolean().default(false),
});

export const Pose = z.object({ p: Vec3, r: Quat });
export type Pose = z.infer<typeof Pose>;

export const ErrorCode = z.enum([
  "bad_message",
  "unsupported_version",
  "unauthorized",
  "forbidden",
  "not_found",
  "version_conflict",
  "budget_exceeded",
  "unknown_component",
  "rate_limited",
  "duplicate",
]);
export type ErrorCode = z.infer<typeof ErrorCode>;

const envelope = <T extends string, P extends z.ZodTypeAny>(type: T, payload: P) =>
  z.object({
    v: z.literal(PROTOCOL_VERSION),
    type: z.literal(type),
    /** Id del mensaje, para casar ACK/ERROR. */
    id: z.string().max(64).optional(),
    seq: z.number().int().nonnegative().optional(),
    payload,
  });

/* --- cliente → servidor --- */

export const HelloMsg = envelope(
  "HELLO",
  z.object({
    client_type: ClientType,
    capabilities: Capabilities,
    display_name: z.string().max(32).optional(),
    /**
     * Avatar de serie elegido por un invitado o un agente (solo los que publica el servidor).
     * Las personas registradas llevan el de su cuenta y esto se ignora.
     */
    avatar: z.lazy(() => AvatarRef).optional(),
    /**
     * Funda low-poly de un invitado o un agente: el código de su receta (`encodeLp`, lowpoly.ts), que
     * cada cliente monta igual; no se sube nada. Las personas registradas llevan la de su cuenta y
     * esto se ignora. Quien no lo entienda dibuja `avatar`, que conviene mandar también.
     */
    avatar_lp: z.lazy(() => LpCode).optional(),
  }),
);

/** El cliente NO dice qué entidad mueve: el servidor la deduce de la sesión. */
/**
 * Gesto que el avatar está haciendo ("dance", "wave", "sit", "talk"…). Es texto libre corto:
 * cada cliente reproduce los que conoce y trata los demás como si no hubiera gesto. Además de los
 * de `EMOTES`, la web conoce los grabados desde un vídeo (los añade `npm run gesture:add`), con la
 * misma regla y nunca con `pk_` delante.
 */
export const Emote = z.string().regex(/^[a-z_]{1,24}$/);
export const EMOTES = [
  "dance", "wave", "sit", "talk", "cheer", "crouch", "car_in", "car_out",
  // Gestos (§9 octies): aplaudir, señalar, llamar con la mano, reírse, encogerse de hombros, cruzar
  // los brazos, asentir, negar con la cabeza, hablar por teléfono y la reverencia.
  "clap", "point", "beckon", "laugh", "shrug", "fold_arms", "nod", "shake_head", "phone", "bow",
  // Acciones en pareja y pelea (el cliente las pone en su pose mientras duran). Los golpes seguidos
  // del mismo tipo se combinan: punch → cross → hook, kick → roundhouse, shove → push.
  "high_five", "hug", "handshake", "punch", "cross", "hook", "kick", "roundhouse", "shove", "push",
  // Reacciones: en la cara, en el cuerpo, por la espalda, traspié (antiguo), en el suelo y levantarse.
  "hit_head", "hit_body", "hit_back", "hit_stagger", "hit_down", "get_up",
  // Parkour (§9 octies bis, solo donde WELCOME.parkour): lo que se está haciendo, mientras dura.
  "pk_vault", "pk_mantle", "pk_hang", "pk_shimmy_l", "pk_shimmy_r", "pk_climb", "pk_wallrun_l", "pk_wallrun_r",
  "pk_wallup", "pk_walljump", "pk_slide", "pk_slideup", "pk_crouch", "pk_roll", "pk_land", "pk_balance",
  // Colgado de una tirolina (`zipline@1`).
  "pk_zip",
  // Caídas de verdad del parkour: aterrizar de muy alto sin rodar y estrellarse corriendo (luego, hit_down y get_up).
  "pk_fall", "pk_crash",
] as const;

/**
 * Lo que mueve, bota o empuja a la gente (§9 undecies) lo pone solo el lugar: el sistema y la
 * administración. En una parcela o en la zona de pruebas el servidor lo rechaza (`forbidden`).
 */
export const PLACE_ONLY_COMPONENTS = ["colliders@1", "bounce@1", "wind@1", "mover@1", "zipline@1", "crumble@1", "climb@1"] as const;

/**
 * Vehículos de los distritos. `vehicle` dice en qué va la persona si no va a pie ("car": va dentro
 * de su coche, sentada; `head` sigue siendo su cabeza). `car` dice dónde está su coche (en marcha o
 * aparcado): `p` es su origen, en el suelo, y `r` su giro completo, con la inclinación. Quien no
 * conozca los vehículos dibuja a la persona como siempre y no dibuja el coche.
 */
export const Vehicle = z.enum(["car"]);
export type Vehicle = z.infer<typeof Vehicle>;

/**
 * El daño del coche (§7 «Vehículos»): va en la pose, con `car`, mientras el coche tiene algo (sin el
 * campo, está como nuevo). Lo calcula el cliente de quien conduce (cada uno lleva su coche) y los
 * demás lo dibujan. En ejes del coche (adelante +Z, izquierda +X):
 * - `dent`: las 14 zonas de chapa, de 0 a 15 (delante izquierda, centro y derecha; detrás izquierda,
 *   centro y derecha; el costado izquierdo de delante a atrás; el derecho igual; y el techo, delante
 *   y detrás).
 * - `wheel`: cada rueda (delante izquierda, delante derecha, detrás izquierda, detrás derecha), de 0
 *   (bien) a 3 (torcida) y 4 (se ha soltado).
 * - `broken`: lo roto, un bit por pieza: faro izquierdo (1) y derecho (2), piloto izquierdo (4) y
 *   derecho (8), y las lunas de delante (16), de detrás (32), de la izquierda (64) y de la derecha (128).
 * - `engine`: el motor, de 0 (bien) a 3 (no anda).
 */
export const CarDamage = z.object({
  dent: z.array(z.number().int().min(0).max(15)).length(14),
  wheel: z.array(z.number().int().min(0).max(4)).length(4),
  broken: z.number().int().min(0).max(255),
  engine: z.number().int().min(0).max(3),
});
export type CarDamage = z.infer<typeof CarDamage>;

/**
 * Armas (§9 octies ter, weapons.ts): `weapon` en la pose es el arma que la persona lleva en la mano
 * (sacada). Solo vale donde hay armas, en el modo pelea y con un arma que pueda usar; si no, el
 * servidor la quita.
 */
export const WeaponIdSchema = z.enum(WEAPON_IDS);

export const PoseMsg = envelope(
  "POSE",
  z.object({
    /**
     * La hora del reloj de quien la manda en que tomó la pose (ms, con cualquier origen: el servidor
     * solo usa las diferencias entre una y otra para fechar cada muestra, `AvatarPose.age`).
     */
    t: z.number(),
    head: Pose,
    hand_l: Pose.optional(),
    hand_r: Pose.optional(),
    emote: Emote.optional(),
    vehicle: Vehicle.optional(),
    car: Pose.optional(),
    car_damage: CarDamage.optional(),
    /** El color de su coche (cars.ts; solo con `car`). Uno de las insignias que no tenga no pasa. */
    car_paint: z.enum(CAR_PAINT_IDS).optional(),
    weapon: WeaponIdSchema.optional(),
  }),
);

export const MutationOp = z.discriminatedUnion("op", [
  z.object({ op: z.literal("SPAWN"), entity_id: EntityId.optional(), components: z.record(z.string(), z.unknown()) }),
  z.object({
    op: z.literal("PATCH"),
    entity_id: EntityId,
    base_rev: z.number().int().nonnegative(),
    components: z.record(z.string(), z.unknown()),
  }),
  z.object({ op: z.literal("DESPAWN"), entity_id: EntityId, base_rev: z.number().int().nonnegative() }),
]);
export type MutationOp = z.infer<typeof MutationOp>;

export const MutateWorldMsg = envelope(
  "MUTATE_WORLD",
  z.object({
    idempotency_key: z.string().min(8).max(64),
    /** v0 solo admite "commit". "proposal" queda reservado para el mundo con ramas. */
    target: z.enum(["commit", "proposal"]).default("commit"),
    mutation: MutationOp,
  }),
);

export const PingMsg = envelope("PING", z.object({ t: z.number() }));

/** Chat de la plaza. Solo personas registradas y agentes; los invitados lo leen. */
export const ChatMsg = envelope("CHAT", z.object({ text: z.string().min(1).max(BUDGETS.maxChatChars) }));

/** Actividades: «estoy en este objeto / este punto de carrera» y «dame el marcador». */
export const CollectMsg = envelope("COLLECT", z.object({ entity_id: EntityId }));
export const CheckpointMsg = envelope("CHECKPOINT", z.object({ entity_id: EntityId }));
export const ScoresRequestMsg = envelope("SCORES_GET", z.object({ entity_id: EntityId }));

/*
 * El fantasma del n.º 1 de la semana (§7): en una carrera de salida conjunta, la carrera grabada de
 * quien va primero esta semana, para quien la corre solo. La forma y sus cuentas, en ghost.ts: un
 * fotograma cada 1/10 s desde la salida, en enteros y como diferencia con el anterior.
 */
export const GhostWireSchema = z.object({
  v: z.literal(1),
  hz: z.literal(GHOST_HZ),
  ms: z.number().int().min(0).max(GHOST_MAX_MS),
  /** Cuándo pasó por cada puerta, de todas las vueltas (ms desde la salida). */
  gates: z.array(z.number().int().min(0).max(GHOST_MAX_MS)).max(256),
  d: z.array(z.number().int().min(-GHOST_DELTA_MAX).max(GHOST_DELTA_MAX)).max(GHOST_MAX_FRAMES * GHOST_STRIDE),
});
/**
 * ¿Dónde está alguien de este lugar? Para ir a su lado aunque esté a más de 70 m, que es hasta donde
 * llegan las poses: «Ir» en «Quién está aquí» e «Ir con» de los amigos. Responde LOCATED.
 */
export const LocateMsg = envelope("LOCATE", z.object({ session_id: z.string().min(1).max(64) }));
/** El fantasma de esta semana de una carrera (la de `owner`, como en su ROUND). Contesta GHOST. */
export const GhostGetMsg = envelope("GHOST_GET", z.object({ owner: z.string().min(1).max(64), race: ActivityId }));
/**
 * Mi carrera grabada, cuando el servidor la pide (RACE `finish` con `ghost`): la ronda en la que la
 * corrí y lo grabado. El servidor la compara con lo que él midió (tiempos y puertas) antes de guardarla.
 */
export const GhostPutMsg = envelope("GHOST_PUT", z.object({ race: ActivityId, round: z.number().int().min(0), lap: GhostWireSchema }));

/*
 * Gente (§9 octies): reacciones, acciones en pareja y el modo pelea. Solo en lugares compartidos
 * (nunca en el nexo). El servidor comprueba siempre cercanía (con la última pose de cada sesión),
 * ritmo y consentimiento; el cliente solo pide.
 */

/** Reacciones que flotan sobre la cabeza y ven los de alrededor. */
export const REACTIONS = ["heart", "laugh", "wow", "clap", "fire", "thumbs_up"] as const;
export const Reaction = z.enum(REACTIONS);
export type Reaction = z.infer<typeof Reaction>;

/** Acciones en pareja: una persona propone y la otra acepta. */
export const PAIR_ACTIONS = ["high_five", "hug", "handshake"] as const;
export const PairAction = z.enum(PAIR_ACTIONS);
export type PairAction = z.infer<typeof PairAction>;

/**
 * Golpes del modo pelea (sin sangre; cómo caen depende del distrito). `slide` es la barrida: corriendo
 * y agachándose, deslizarse por el suelo hasta las piernas del otro (y, mientras, los golpes a la
 * cara pasan por encima).
 */
export const FIGHT_MOVES = ["punch", "kick", "shove", "slide"] as const;
export const FightMove = z.enum(FIGHT_MOVES);
export type FightMove = z.infer<typeof FightMove>;
/** Alcance de cada golpe (m, entre cabezas): el servidor no admite más; el cliente apunta con él. */
export const FIGHT_REACH: Record<FightMove, number> = { punch: 2.0, kick: 2.3, shove: 1.8, slide: 1.6 };
/**
 * Vida en el modo pelea: cada golpe que llega resta (cuánto, lo dice el servidor), a los 8 s sin
 * recibir se recupera sola (5 por segundo) y, a 0, se queda fuera de combate en el suelo hasta poder
 * reaparecer (`RESPAWN`) con toda la vida.
 */
export const FIGHT_HP = 100;
export const FIGHT_REGEN_DELAY_MS = 8_000;
export const FIGHT_REGEN_PER_S = 5;
export const FIGHT_RESPAWN_MS = 5_000;
/** La vida que tiene ahora quien tenía `hp` en `at` (hora del servidor), con lo que se recupera sola. */
export function hpAt(hp: number, at: number, now: number, downUntil?: number): number {
  if (downUntil && now < downUntil) return 0;
  const idle = now - at - FIGHT_REGEN_DELAY_MS;
  return idle > 0 ? Math.min(FIGHT_HP, hp + (idle / 1000) * FIGHT_REGEN_PER_S) : hp;
}
/** Distancia (m) para proponer una acción en pareja. */
export const PAIR_RANGE = 3;

/**
 * Estilo de pelea de un lugar (lo dice el distrito, `fight` en districts.json): `comic` (golpe de
 * dibujos, salen despedidos), `pixel` (rebotan como en un arcade de 8 bits), `duel` (al tercer golpe
 * seguido, fuera de combate un momento) o `shove` (solo empujones).
 */
export const FIGHT_STYLES = ["comic", "pixel", "duel", "shove"] as const;
export const FightStyle = z.enum(FIGHT_STYLES);
export type FightStyle = z.infer<typeof FightStyle>;

const SessionRef = z.string().min(1).max(64);

export const ReactMsg = envelope("REACT", z.object({ kind: Reaction }));
/** Proponer (`to` = a quién) o responder (`to` = quién lo propuso, `answer`) una acción en pareja. */
export const PairMsg = envelope("PAIR", z.object({ to: SessionRef, kind: PairAction, answer: z.boolean().optional() }));
/** Activar o apagar el modo pelea de esta sesión (solo donde el lugar tiene estilo de pelea). */
export const FightMsg = envelope("FIGHT", z.object({ on: z.boolean() }));
/** Un golpe a otra sesión: solo si las dos tienen el modo pelea y están cerca. */
export const HitMsg = envelope("HIT", z.object({ to: SessionRef, move: FightMove }));
/** Tras quedar fuera de combate, volver con toda la vida (cuando el servidor lo permite: `HEALTH.down_until`). */
export const RespawnMsg = envelope("RESPAWN", z.object({}));
/**
 * Un disparo (§9 octies ter): con un arma que pueda usar esta sesión (WELCOME.weapons), en el modo
 * pelea y a su ritmo (`gapMs`). `at` es hasta dónde llega el rayo (lo dibujan los demás) y `to`, a
 * quién le da (alguien en el modo pelea a su alcance; a la gente de la ciudad, con NPC_HIT `shot`).
 */
export const ShootMsg = envelope("SHOOT", z.object({ weapon: WeaponIdSchema, at: Vec3, to: SessionRef.optional() }));
/**
 * En un juego de pillar (`tag@1`, §9 decies): has tocado a `to`. Solo cuenta si la llevas (o estás
 * infectado), ya puedes pillar, `to` corre en tu ronda y vuestras poses están juntas de verdad.
 */
export const TagMsg = envelope("TAG", z.object({ to: SessionRef }));

/*
 * La gente de las ciudades, compartida (§9 nonies): una sesión del lugar (la que elige el servidor,
 * `NPC_HOST`) mueve a los ciudadanos y reparte su estado; los demás los dibujan con ese estado y le
 * mandan lo que les hacen (golpes, atropellos, acciones en pareja). Nada se guarda.
 */
export const NPC_MAX = 32;
const NpcIndex = z.number().int().min(0).max(NPC_MAX - 1);
/** Qué está haciendo un ciudadano (lo que hace falta para dibujarlo igual en todos los clientes). */
export const NPC_DOINGS = ["travel", "stay", "chat", "respond", "follow", "watch", "flee", "dodge", "pair", "down"] as const;
/** Un ciudadano en un momento: dónde, hacia dónde mira, a qué paso, qué hace, qué dice y si le han dado. */
export const NpcSnap = z.object({
  i: NpcIndex,
  p: z.tuple([z.number(), z.number(), z.number()]),
  /** Giro (rad) y velocidad (m/s: andar, correr). */
  r: z.number(),
  v: z.number().min(0).max(20),
  /** Lo que hace en su sitio (sentado, jugando, hablando…) y el gesto que hace encima. */
  e: Emote.optional(),
  g: Emote.optional(),
  /** Hacia dónde mira la cabeza (x, y, z) y cuánto (0–1). */
  l: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional(),
  /** Lo que dice (clave `npc.*` de los textos del cliente) y cuántas veces ha hablado (cambia con cada frase). */
  s: z.string().regex(/^npc\.[a-z_]{1,24}$/).optional(),
  n: z.number().int().min(0).optional(),
  /** El último golpe que le han dado: número (cambia con cada uno), hacia dónde (x, z), fuerza (m/s) y si fue en la cabeza (1). */
  k: z.tuple([z.number().int().min(0), z.number(), z.number(), z.number(), z.number().int().min(0).max(1)]).optional(),
  d: z.enum(NPC_DOINGS).optional(),
  /** A quién atiende (una sesión) y, en pareja, qué hacen. */
  w: z.string().max(64).optional(),
  q: PairAction.optional(),
});
export type NpcSnap = z.infer<typeof NpcSnap>;
/** El estado de todos los ciudadanos del lugar (`t`: hora del servidor). Solo lo manda quien los lleva. */
export const NpcStateMsg = envelope("NPC_STATE", z.object({ t: z.number(), cast: z.array(NpcSnap).max(NPC_MAX) }));
/**
 * La gente de las salas de un distrito (los de `district-interiors.json` con sala, en su orden): no se
 * mueven, así que no los lleva nadie; lo que se les hace se reparte a quien esté cerca.
 */
export const RES_MAX = 256;
const ResIndex = z.number().int().min(0).max(RES_MAX - 1);
/** Qué le ha dado: un golpe del modo pelea (o la barrida), el coche, correr contra él o un disparo (§9 octies ter). */
export const NPC_HIT_KINDS = ["hit", "car", "bump", "shot"] as const;
export type NpcHitKind = (typeof NPC_HIT_KINDS)[number];
/**
 * Le has dado a un ciudadano (`npc`: el servidor se lo pasa a quien los lleva) o a alguien de una sala
 * (`res`: a quien esté cerca). Uno de los dos.
 */
export const NpcHitMsg = envelope(
  "NPC_HIT",
  z
    .object({
      npc: NpcIndex.optional(),
      res: ResIndex.optional(),
      dir: z.tuple([z.number(), z.number()]),
      power: z.number().min(0).max(30),
      head: z.boolean().optional(),
      kind: z.enum(NPC_HIT_KINDS),
    })
    .refine((p) => (p.npc === undefined) !== (p.res === undefined), { message: "npc o res (uno de los dos)" }),
);
/** Proponer a un ciudadano una acción en pareja (contesta quien los lleva, en su estado). */
export const NpcPairMsg = envelope("NPC_PAIR", z.object({ npc: NpcIndex, kind: PairAction }));
/** Ofrecerse (`on`) o dejar de llevar a los ciudadanos (la pestaña se va a segundo plano). */
export const NpcHostingMsg = envelope("NPC_HOSTING", z.object({ on: z.boolean() }));

export const ClientMessage = z.discriminatedUnion("type", [
  HelloMsg,
  PoseMsg,
  MutateWorldMsg,
  PingMsg,
  ChatMsg,
  CollectMsg,
  CheckpointMsg,
  ScoresRequestMsg,
  ReactMsg,
  PairMsg,
  FightMsg,
  HitMsg,
  RespawnMsg,
  ShootMsg,
  TagMsg,
  NpcStateMsg,
  NpcHitMsg,
  NpcPairMsg,
  NpcHostingMsg,
  GhostGetMsg,
  GhostPutMsg,
  LocateMsg,
]);
export type ClientMessage = z.infer<typeof ClientMessage>;

/* --- servidor → cliente --- */

export const AvatarPose = z.object({
  session_id: z.string(),
  /**
   * Cuántos ms antes de la `t` de su lote (`POSES`) se tomó esta muestra: con eso, quien la dibuja
   * sabe cuándo se tomó cada una y la mueve a velocidad uniforme (las muestras esperan en el lote un
   * rato distinto cada vez). Sin el campo, se tomó en `t`.
   */
  age: z.number().nonnegative().optional(),
  head: Pose,
  hand_l: Pose.optional(),
  hand_r: Pose.optional(),
  emote: Emote.optional(),
  vehicle: Vehicle.optional(),
  car: Pose.optional(),
  /** El daño de su coche (solo con `car`). */
  car_damage: CarDamage.optional(),
  /** El color de su coche (solo con `car`; ya comprobado por el servidor). Sin él, el de serie de su número. */
  car_paint: z.enum(CAR_PAINT_IDS).optional(),
  /** Tiene el modo pelea activado (lo pone el servidor; quien no lo entienda lo ignora). */
  fight: z.boolean().optional(),
  /** El arma que lleva en la mano (§9 octies ter; ya comprobada por el servidor). */
  weapon: WeaponIdSchema.optional(),
});
export type AvatarPose = z.infer<typeof AvatarPose>;

/** Avatar propio de una persona registrada (GLB o VRM subido a /assets). */
export const AvatarRef = z.object({
  hash: Hash,
  format: z.enum(["glb", "vrm"]),
});
export type AvatarRef = z.infer<typeof AvatarRef>;

/** Funda low-poly como código (`lp1.` y 48 caracteres; lowpoly.ts): el servidor solo comprueba que sea válido. */
export const LpCode = z
  .string()
  .regex(LP_CODE_RE)
  .refine((c) => decodeLp(c) !== null, { message: "funda low-poly no válida" });

export const Peer = z.object({
  session_id: z.string(),
  kind: PrincipalKind,
  display_name: z.string(),
  client_type: ClientType,
  /** Opcional: si falta, el cliente dibuja el avatar por defecto. */
  avatar: AvatarRef.optional(),
  /** Funda low-poly de un invitado o un agente (el código de su receta): quien lo entienda la monta; si no, `avatar`. */
  avatar_lp: LpCode.optional(),
  /** Número de jugador de una persona registrada (por orden de alta; el 0 es el fundador). */
  player_no: z.number().int().min(0).optional(),
});
export type Peer = z.infer<typeof Peer>;

export const WelcomeMsg = envelope(
  "WELCOME",
  z.object({
    session_id: z.string(),
    principal: z.object({ sub: z.string(), kind: PrincipalKind, scopes: z.array(z.string()) }),
    chunk_id: ChunkId,
    server_time: z.number(),
    tick_hz: z.number(),
    budgets: z.record(z.string(), z.number()),
    /**
     * Lugar en solitario (el nexo): no hay más gente, ni poses, ni chat. El cliente no manda POSE
     * y no enseña el chat. Sin el campo, el lugar es compartido.
     */
    solo: z.boolean().optional(),
    /**
     * Hasta dónde se puede caminar, en metros del chunk (mín. y máx. en X y en Z). En lugares más
     * grandes que su chunk (el nexo, en solitario, y los distritos grandes, compartidos: en ellos las
     * poses llegan solo de quien está cerca). Sin el campo: 1..CHUNK_SIZE-1.
     */
    walk: z.tuple([z.number(), z.number()]).optional(),
    /**
     * Pista de decorado de un distrito: qué ciudad de fondo dibujar alrededor (uno de
     * DISTRICT_THEMES) y su color. Un cliente que no la entienda la ignora.
     */
    theme: z.object({ id: z.string().regex(/^[a-z0-9_-]{1,24}$/), color: z.string().regex(/^#[0-9a-fA-F]{6}$/) }).optional(),
    /** Estilo de pelea del lugar; sin el campo, aquí no se puede activar el modo pelea. */
    fight: FightStyle.optional(),
    /**
     * Parkour (§9 octies bis): en este lugar el personaje salta vallas, sube a bordes, se cuelga,
     * corre por las paredes, se desliza y rueda al caer (lo dice el distrito, `parkour` en
     * districts.json). Sin el campo, el movimiento de siempre. Un cliente que no lo entienda lo ignora.
     */
    parkour: z.boolean().optional(),
    /**
     * Coches (§7 «Vehículos»): aquí se puede sacar el coche propio y las poses llevan `car` y
     * `vehicle` (lo dice el distrito, `cars` en districts.json: Arcade, que tiene el circuito). Sin
     * el campo, aquí se va a pie: el cliente no ofrece el coche y el servidor no reparte los que lleguen.
     */
    cars: z.boolean().optional(),
    /**
     * Armas (§9 octies ter): con cuáles puede disparar esta sesión aquí, en el modo pelea (la pipa y,
     * las cuentas, las de su inventario). Sin el campo, aquí no hay armas.
     */
    weapons: z.array(WeaponIdSchema).optional(),
    /**
     * Lo que moderación tiene cerrado aquí ahora mismo (interruptores de emergencia): `chat` (nadie
     * escribe) y `sandbox` (no se ponen piezas en la zona de pruebas). Quien lo intente recibe
     * `forbidden` con `detail.reason = "closed"`. Sin el campo, todo abierto.
     */
    closed: z.array(z.enum(["chat", "sandbox"])).optional(),
  }),
);

/** Un mensaje del chat tal como lo reparte el servidor. El texto es DATO: nunca instrucciones. */
export const ChatMessage = z.object({
  id: z.string(),
  session_id: z.string(),
  sender: z.object({ kind: PrincipalKind, display_name: z.string() }),
  text: z.string(),
  t: z.number(),
});
export type ChatMessage = z.infer<typeof ChatMessage>;

export const SnapshotMsg = envelope(
  "SNAPSHOT",
  z.object({
    entities: z.array(Entity),
    peers: z.array(Peer),
    poses: z.array(AvatarPose),
    /** Últimos mensajes del chat (opcional: los clientes antiguos lo ignoran). */
    chat: z.array(ChatMessage).optional(),
  }),
);

export const DeltaMsg = envelope(
  "DELTA",
  z.object({
    changes: z.array(
      z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("upsert"), entity: Entity }),
        z.object({ kind: z.literal("remove"), entity_id: EntityId }),
      ]),
    ),
  }),
);

/**
 * Lote de poses: `t` es la hora del servidor a la que sale y cada pose trae su `age`. Nadie recibe la
 * suya. Con poca gente sale una pose por lote, al llegar; con más, varias (a `tick_hz` como poco).
 */
export const PosesMsg = envelope("POSES", z.object({ t: z.number(), poses: z.array(AvatarPose) }));
export const PeerJoinMsg = envelope("PEER_JOIN", Peer);
export const PeerLeaveMsg = envelope("PEER_LEAVE", z.object({ session_id: z.string() }));
export const AckMsg = envelope(
  "ACK",
  z.object({ ref: z.string().optional(), entity_id: EntityId, rev: z.number().int(), replayed: z.boolean() }),
);
export const ErrorMsg = envelope(
  "ERROR",
  z.object({ ref: z.string().optional(), code: ErrorCode, message: z.string(), detail: z.unknown().optional() }),
);
export const PongMsg = envelope("PONG", z.object({ t: z.number(), server_time: z.number() }));
export const ChatBroadcastMsg = envelope("CHAT_MSG", ChatMessage);
/** Moderación: un mensaje retirado. */
export const ChatRemovedMsg = envelope("CHAT_REMOVED", z.object({ id: z.string() }));

/** Lo que esta cuenta ya tiene en este lugar (tras el SNAPSHOT; solo personas registradas). */
export const ProgressMsg = envelope(
  "PROGRESS",
  z.object({
    collected: z.array(EntityId),
    /** Mejor tiempo (ms) de cada carrera de este lugar, por la entidad de su salida. */
    best: z.record(z.string(), z.number().int().nonnegative()),
  }),
);
/** Un objeto recogido: cuántos lleva de su búsqueda y si la ha completado. */
export const CollectedMsg = envelope(
  "COLLECTED",
  z.object({
    entity_id: EntityId,
    set: ActivityId,
    count: z.number().int(),
    total: z.number().int(),
    complete: z.boolean(),
    /** El texto del objeto (`collectible@1.note`), si lo tiene. */
    note: ActivityNote.optional(),
  }),
);
/**
 * Estado de la carrera de esta sesión: `start` (el servidor empieza a contar), `cp` (`next` = el
 * siguiente punto que toca), `finish` (`ms`, `best` y `rank` en el marcador) o `reset` (se canceló).
 */
export const RaceMsg = envelope(
  "RACE",
  z.object({
    race: ActivityId,
    state: z.enum(["start", "cp", "finish", "reset"]),
    next: z.number().int().optional(),
    total: z.number().int().optional(),
    ms: z.number().int().nonnegative().optional(),
    best: z.number().int().nonnegative().optional(),
    rank: z.number().int().positive().optional(),
    /**
     * Botín de la meta (las carreras con cofre: `loot` del distrito; §9 octies ter): el arma que ha
     * salido y si es nueva para esta cuenta. La guarda el distrito y la pasa a la cuenta el Worker
     * (`POST /me/weapons/check`).
     */
    loot: z.object({ weapon: WeaponIdSchema, fresh: z.boolean() }).optional(),
    /**
     * En una carrera de salida conjunta: con esta llegada es la primera de la semana. El servidor pide
     * la carrera grabada (GHOST_PUT) para que corra como fantasma con quien vaya solo.
     */
    ghost: z.boolean().optional(),
  }),
);
/**
 * Una carrera de salida conjunta (`checkpoint@1.mode = "grid"`; §7): quién corre y cómo va. Lo recibe
 * todo el lugar cada vez que cambia algo: alguien se pone en la parrilla (`countdown`: la salida es a
 * la hora `go_at` del servidor), dan la salida (`running`), alguien pasa por una puerta o llega, y al
 * acabar (`done`: la clasificación final). `now` es la hora del servidor al mandarlo.
 */
export const RoundEntrant = z.object({
  session_id: z.string(),
  name: z.string(),
  player_no: z.number().int().min(0).optional(),
  /** Su cajón de la parrilla (índice en `checkpoint@1.grid`), si la carrera los tiene. */
  slot: z.number().int().min(0).max(15).optional(),
  /** Puertas que lleva (los puntos y la meta de cada vuelta, en orden). */
  gates: z.number().int().min(0),
  /** ms desde la salida en que pasó por la última. */
  at: z.number().int().min(0).optional(),
  /** Ha llegado: su tiempo (ms). */
  ms: z.number().int().min(0).optional(),
  /** Fuera de la ronda: salió antes de tiempo, se fue o llegó de un salto. */
  out: z.boolean().optional(),
});
export type RoundEntrant = z.infer<typeof RoundEntrant>;
export const RoundMsg = envelope(
  "ROUND",
  z.object({
    race: ActivityId,
    /** Dueño de la carrera (`system` o `prj_<id>`), como en sus entidades. */
    owner: z.string(),
    round: z.number().int().min(0),
    state: z.enum(["countdown", "running", "done"]),
    now: z.number(),
    go_at: z.number(),
    laps: z.number().int().min(1),
    /** Puertas por vuelta: sus puntos más la meta. */
    per_lap: z.number().int().min(1),
    /** Ordenados por cómo van: más puertas y, a igualdad, quien pasó antes. */
    entrants: z.array(RoundEntrant).max(32),
  }),
);
/**
 * El fantasma de esta semana de una carrera (contesta a GHOST_GET, y a quien deja el suyo con
 * GHOST_PUT): quién va primero, su tiempo y su carrera. Sin `lap`, esta semana aún no hay.
 */
export const GhostMsg = envelope(
  "GHOST",
  z.object({
    owner: z.string(),
    race: ActivityId,
    week: z.string().optional(),
    name: z.string().optional(),
    player_no: z.number().int().min(0).optional(),
    ms: z.number().int().min(0).optional(),
    lap: GhostWireSchema.optional(),
  }),
);
/** Dónde está alguien de este lugar (contesta a LOCATE): su cabeza en su última pose. */
export const LocatedMsg = envelope("LOCATED", z.object({ session_id: z.string(), p: Vec3 }));
/** Marcador (los 10 primeros): tiempo en ms en las carreras; fecha en la que se completó, en las búsquedas. */
export const ScoresMsg = envelope(
  "SCORES",
  z.object({
    entity_id: EntityId,
    kind: z.enum(["race", "hunt", "points", "builds", "height"]),
    period: z.enum(["all", "week", "day"]).optional(),
    rows: z.array(z.object({ name: z.string(), player_no: z.number().int().min(0).optional(), value: z.number(), ts: z.number() })),
  }),
);

/**
 * Estado de un tablero de baldosas (a todo el lugar): `show` (ronda en juego: `lit` encendidas,
 * `done` ya pisadas, `ms_left`), `won`/`lost` (fin de ronda) o `idle` (nadie encima). Las
 * baldosas van por índice: fila × cols + columna, desde la esquina noroeste.
 */
export const TilesMsg = envelope(
  "TILES",
  z.object({
    entity_id: EntityId,
    round: z.number().int().nonnegative(),
    state: z.enum(["show", "won", "lost", "idle"]),
    lit: z.array(z.number().int().min(0).max(143)),
    done: z.array(z.number().int().min(0).max(143)),
    ms_left: z.number().int().nonnegative().optional(),
  }),
);

/** Una reacción de alguien cercano. */
export const ReactionMsg = envelope("REACTION", z.object({ session_id: z.string(), kind: Reaction }));
/** Alguien cercano te propone una acción en pareja (responde con PAIR y `answer`). */
export const PairOfferMsg = envelope("PAIR_OFFER", z.object({ from: z.string(), kind: PairAction }));
/** Empieza una acción en pareja (`a` la propuso, `b` aceptó): los dos se miran y la hacen. */
export const PairStartMsg = envelope("PAIR_START", z.object({ a: z.string(), b: z.string(), kind: PairAction, t: z.number() }));
/** Una propuesta que no sale: rechazada, caducada o ya no están cerca. */
export const PairEndMsg = envelope(
  "PAIR_END",
  z.object({ a: z.string(), b: z.string(), kind: PairAction, reason: z.enum(["declined", "expired", "far"]) }),
);
/**
 * Un golpe que ha dado: `dir` es hacia dónde sale (horizontal, unitario), `power` de 0 a 1, `fall`
 * si cae al suelo y `ko` si queda fuera de combate un momento (estilo `duel`). Quien lo recibe se
 * mueve él solo (su pose); los demás ven el efecto y su pose.
 */
export const HitEventMsg = envelope(
  "HIT_EVENT",
  z.object({
    from: z.string(),
    to: z.string(),
    move: FightMove,
    style: FightStyle,
    dir: z.tuple([z.number(), z.number()]),
    power: z.number().min(0).max(1),
    fall: z.boolean(),
    ko: z.boolean().optional(),
  }),
);
/**
 * La vida de alguien en el modo pelea: la que tenía en `at` (hora del servidor; se recupera sola con
 * `hpAt`) y, si está fuera de combate, hasta cuándo (después puede mandar `RESPAWN`). Le llega a esa
 * persona y a quien esté cerca, cada vez que cambia (golpes, reaparecer, activar el modo pelea).
 */
export const HealthMsg = envelope(
  "HEALTH",
  z.object({ session_id: z.string(), hp: z.number().min(0).max(FIGHT_HP), at: z.number(), down_until: z.number().optional() }),
);
/**
 * Un disparo de alguien cercano (§9 octies ter): con qué y hasta dónde (`at`, para dibujar el rayo).
 * Si le dio a alguien en el modo pelea (`to`), cómo le llega, como en HIT_EVENT (`dir`, `power`,
 * `fall`, `ko`). Le llega también a quien dispara (por si le dio).
 */
export const ShotMsg = envelope(
  "SHOT",
  z.object({
    from: z.string(),
    weapon: WeaponIdSchema,
    at: Vec3,
    to: z.string().optional(),
    dir: z.tuple([z.number(), z.number()]).optional(),
    power: z.number().min(0).max(1).optional(),
    fall: z.boolean().optional(),
    ko: z.boolean().optional(),
  }),
);
/** Personas por ronda en un juego de pillar (§9 decies). */
export const TAG_PLAYERS_MAX = 16;
/** Qué es cada cual en una ronda de pillar: corre, la lleva (en `infection`, está infectado) o se ha quedado fuera. */
export const TAG_ROLES = ["runner", "it", "out"] as const;
export const TagPlayer = z.object({
  session_id: z.string(),
  name: z.string(),
  player_no: z.number().int().min(0).optional(),
  role: z.enum(TAG_ROLES),
  /** Cuánto la ha llevado (ms) hasta `now`. */
  it_ms: z.number().int().min(0),
  /** A cuántos ha pillado. */
  tags: z.number().int().min(0),
  /** Hasta cuándo (hora del servidor) no puede pillar: quien la lleva al empezar y quien acaba de pasar a llevarla. */
  ready_at: z.number().optional(),
  /** Hasta cuándo no se le puede pillar: quien acaba de pasarla (sin devolución). */
  immune_until: z.number().optional(),
});
export type TagPlayer = z.infer<typeof TagPlayer>;
/**
 * Cómo va un juego de pillar (`tag@1`, §9 decies), a todo el lugar cada vez que cambia algo: alguien
 * entra en el corro o sale (`open`: hacen falta `min` personas; `countdown`: empieza a la hora `go_at`
 * del servidor), empieza (`running`, hasta `end_at`), alguien pilla (`tag`) o se queda fuera, y al
 * acabar (`done`: por qué, `end`, y quién gana, `winners`). `idle`: ya no queda nadie en el corro.
 * `now` es la hora del servidor al mandarlo.
 */
export const TagRoundMsg = envelope(
  "TAG_ROUND",
  z.object({
    /** La entidad del corro. */
    entity_id: EntityId,
    game: ActivityId,
    /** Dueño del juego (`system` o `prj_<id>`), como en sus entidades. */
    owner: z.string(),
    mode: z.enum(["tag", "infection"]),
    round: z.number().int().min(0),
    state: z.enum(["idle", "open", "countdown", "running", "done"]),
    now: z.number(),
    min: z.number().int().min(2),
    go_at: z.number().optional(),
    end_at: z.number().optional(),
    /** En pilla-pilla, por quien menos la ha llevado; en infección, primero quienes corren. */
    players: z.array(TagPlayer).max(TAG_PLAYERS_MAX),
    /** El último toque: quién pilló a quién y cuándo. */
    tag: z.object({ from: z.string(), to: z.string(), at: z.number() }).optional(),
    /** Por qué acabó: se acabó el tiempo, pillaron a todos (infección) o quedaba muy poca gente. */
    end: z.enum(["time", "caught", "few"]).optional(),
    winners: z.array(z.string()).max(TAG_PLAYERS_MAX).optional(),
  }),
);
/** Quién lleva ahora a los ciudadanos del lugar (§9 nonies); `null`, nadie. */
export const NpcHostMsg = envelope("NPC_HOST", z.object({ session_id: z.string().nullable() }));
/** Lo que alguien le ha hecho a un ciudadano (`npc`: solo a quien los lleva) o a alguien de una sala (`res`: a quien esté cerca). */
export const NpcHitEventMsg = envelope(
  "NPC_HIT_EVENT",
  z.object({
    from: z.string(),
    npc: NpcIndex.optional(),
    res: ResIndex.optional(),
    dir: z.tuple([z.number(), z.number()]),
    power: z.number(),
    head: z.boolean().optional(),
    kind: z.enum(NPC_HIT_KINDS),
  }),
);
/** Alguien propone una acción en pareja a un ciudadano (solo a quien los lleva). */
export const NpcPairEventMsg = envelope("NPC_PAIR_EVENT", z.object({ from: z.string(), npc: NpcIndex, kind: PairAction }));

export const ServerMessage = z.discriminatedUnion("type", [
  ProgressMsg,
  TilesMsg,
  RoundMsg,
  CollectedMsg,
  RaceMsg,
  ScoresMsg,
  WelcomeMsg,
  SnapshotMsg,
  DeltaMsg,
  PosesMsg,
  PeerJoinMsg,
  PeerLeaveMsg,
  AckMsg,
  ErrorMsg,
  PongMsg,
  ChatBroadcastMsg,
  ChatRemovedMsg,
  ReactionMsg,
  PairOfferMsg,
  PairStartMsg,
  PairEndMsg,
  HitEventMsg,
  HealthMsg,
  ShotMsg,
  TagRoundMsg,
  NpcHostMsg,
  NpcStateMsg,
  NpcHitEventMsg,
  NpcPairEventMsg,
  GhostMsg,
  LocatedMsg,
]);
export type ServerMessage = z.infer<typeof ServerMessage>;

export type MessageOf<U extends { type: string }, T extends U["type"]> = Extract<U, { type: T }>;

/** Construye un mensaje con el sobre v0. */
export function msg<T extends string, P>(type: T, payload: P, extra: { id?: string; seq?: number } = {}) {
  return { v: PROTOCOL_VERSION, type, payload, ...extra };
}

/** Parseo tolerante para clientes: si el mensaje no se entiende, se ignora (null). */
export function parseServerMessage(raw: string): ServerMessage | null {
  try {
    const r = ServerMessage.safeParse(JSON.parse(raw));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}

/** Ruta pública de un asset: "sha256:<hex>" → "/assets/<hex>". */
export function assetPath(hash: string): string {
  return `/assets/${hash.replace(/^sha256:/, "")}`;
}

/** Chunk que contiene una posición global (x, z). */
export function chunkOf(x: number, z: number): string {
  return `c_${Math.floor(x / CHUNK_SIZE)}_${Math.floor(z / CHUNK_SIZE)}`;
}

/* ------------------------------------------------------------------ */
/* xenxo.json: la ficha de un juego (en la raíz de su web)              */
/* ------------------------------------------------------------------ */

export const GAME_MANIFEST_SCHEMA = "xenxo.game/0" as const;

/** Texto en varios idiomas: español e inglés obligatorios; otros, opcionales (código de 2 letras). */
const GameText = (max: number) =>
  z
    .object({ es: z.string().trim().min(1).max(max), en: z.string().trim().min(1).max(max) })
    .catchall(z.string().trim().min(1).max(max))
    .refine((o) => Object.keys(o).every((k) => /^[a-z]{2}$/.test(k)), "idiomas: códigos de 2 letras (es, en, ca…)");

const HttpsUrl = z.string().max(300).regex(/^https:\/\/[^\s]+$/, "https://…");

/**
 * Ficha del juego (v0). El servidor la lee al registrar el juego (fase 4) y la plantilla
 * `create-xenxo` la trae rellena. `privacy` y `thumbnail` se exigen al publicar, no al desarrollar.
 */
export const GameManifest = z
  .object({
    schema: z.literal(GAME_MANIFEST_SCHEMA),
    name: GameText(60),
    description: GameText(280),
    category: z.enum(PROJECT_CATEGORIES),
    /** En qué equipos funciona. */
    devices: z.array(z.enum(["pc", "mobile", "vr"])).min(1).max(3),
    multiplayer: z.boolean(),
    /**
     * Qué se ve de quien entra con xenxo dentro del juego:
     *  - "character": manejas un personaje y es el tuyo de xenxo (sin cuenta, uno de serie).
     *  - "badge": no hay personaje, pero se ven tu nombre y tu número (y, si quiere, tu retrato).
     *  - "none": el juego no usa tu identidad de xenxo.
     * Si falta: "badge" con «Entrar con xenxo» (`xenxo.clientId`) y "none" sin él. Con «Entrar con
     * xenxo», "none" no vale. La revisión comprueba que sea verdad.
     */
    avatar: z.enum(["character", "badge", "none"]).optional(),
    /** "all" o "+14": los invitados solo abren juegos "all" y revisados. */
    ageRating: z.enum(["all", "+14"]),
    /** Anuncios o compras dentro del juego (se avisan antes de abrirlo). Nunca juego con dinero real. */
    monetization: z.object({ hasAds: z.boolean(), hasPurchases: z.boolean() }).strict(),
    author: z.string().trim().min(1).max(60),
    /** Un email o una web de contacto. */
    contact: z.string().trim().min(3).max(200),
    /** Página de privacidad del juego (https). */
    privacy: HttpsUrl.optional(),
    /** Portada 16:9: ruta de la propia web ("/portada.webp") o https. */
    thumbnail: z.string().max(300).regex(/^(\/[^\s]*|https:\/\/[^\s]+)$/, "/ruta o https://…").optional(),
    /** ¿Se puede abrir dentro de xenxo (iframe aislado)? Si no, solo por portal. */
    embed: z.boolean().default(true),
    /** Lo que da xenxo al registrar: el juego para «Entrar con xenxo» y su proyecto (su parcela). */
    xenxo: z
      .object({
        clientId: z.string().regex(/^xg_[A-Za-z0-9_]{6,30}$/).optional(),
        project: z.string().regex(/^[A-Za-z0-9_-]{4,40}$/).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type GameManifest = z.infer<typeof GameManifest>;
export * from "./cars";
export * from "./district-kit";
export * from "./ghost";
export * from "./weapons";
export * from "./lowpoly";
export * from "./movers";
