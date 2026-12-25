import { BUDGETS, PLACES, type Components } from "@xenxo/protocol";
import districtsLayout from "./districts.json";
import { at, FRAME, r3, yaw, type Seeded, type Slot, type V3 } from "./places";
import { PORTAL_ZONE_DEPTH } from "@xenxo/protocol";
import { SEED_ASSETS } from "./seed-assets";
import legacyV1 from "./districts-v1-parcels.json";
import legacyV2 from "./districts-v2-parcels.json";
import cities from "./district-cities.json";
import activities from "./district-activities.json";
import lives from "./district-interiors.json";
import { climbSeed, climbsOf } from "./climbs";

/** Actividades del sistema de un distrito (district-activities.json). */
interface DistrictActivities {
  hunts?: { id: string; piece: string; radius: number; items: { p: V3; note?: Record<string, string>; piece?: string }[] }[];
  tiles?: { id: string; p: V3; cols: number; rows: number; size: number }[];
  /** Juegos de pillar (tag@1, §9 decies): el corro y su zona. Su cartel y su marcador van en `labels` y `boards`. */
  games?: { id: string; mode: "tag" | "infection"; p: V3; radius: number; area: { c?: V3; r: number }; seconds: number }[];
  boards?: { kind: "race" | "hunt" | "points" | "builds" | "height"; id: string; period?: "all" | "week" | "day"; p: V3; yaw: number; size: [number, number]; title?: { es: string; en: string }; title_y?: number; title_size?: number }[];
  /** `mesh_collider`: se choca con la forma del modelo (collider@1.from_mesh; `half` es la caja de reserva). */
  props?: { piece: string; p: V3; yaw: number; half: V3; mesh_collider?: boolean }[];
  labels?: { text: { es: string; en: string }; p: V3; yaw: number; size: number; flat?: boolean; style?: string; width?: number; max_distance?: number }[];
  /**
   * `vehicle`, `mode`, `laps`, `grid` (los cajones de la parrilla, que también pinta la forja) y
   * `lights` (el semáforo) van en la salida (checkpoint@1); `start.yaw`: hacia dónde se sale (grados,
   * como las placas de impulso). Cada punto (y la meta) puede decir hacia dónde va la pista ahí
   * (su cuarto valor, o `finish.yaw`: el giro de su `transform@1`): a quien se cae de una pista en
   * alto, su coche lo devuelve al último que pasó, mirando hacia ahí.
   */
  races?: { id: string; radius: number; start: { p: V3; radius: number; yaw?: number }; cps: (V3 | [number, number, number, number])[]; finish: { p: V3; radius: number; yaw?: number }; vehicle?: "car"; mode?: "grid"; laps?: number; grid?: V3[]; lights?: V3 }[];
  /**
   * Cajas sólidas sueltas (collider@1, sin modelo): el suelo de reserva de algo que es una malla
   * (la plataforma y la parrilla de la pista del cielo: quien llega ahí de un salto aparece antes de
   * que la malla haya cargado).
   */
  solids?: { p: V3; half: V3 }[];
  /** Puertas dentro del distrito (portal@1 al mismo lugar): se cruzan a pie y se aparece en `to`. */
  portals?: { p: V3; yaw: number; size: [number, number]; color?: string; title: { es: string; en: string }; to: { p: V3; yaw: number } }[];
  boosts?: { p: V3; yaw: number; speed?: number; seconds?: number; radius?: number }[];
  cabinets?: { p: V3; yaw: number }[];
  /** Anuncios de fachada (Distrito Cero): centro, giro y medida; los llena el Worker (syncBillboards). */
  billboards?: { p: V3; yaw: number; size: [number, number] }[];
  sandbox?: SandboxRect;
  /** Farolas propias (el Patio de Vertical): su luz (light@1, de noche); el poste lo forja la ciudad. */
  lights?: { p: V3; color: string; intensity: number; range: number }[];
}

/**
 * Distritos: chunks temáticos alrededor de la plaza, cada uno con 16 parcelas de 10×10 m.
 * Quien publica un proyecto elige distrito y parcela libre; su portal (portada, monumento y
 * rótulo) va al fondo de la parcela, mirando a su calle. En la fase 2, la parcela será también
 * el terreno donde su dueño (o su agente) puede construir.
 *
 * La disposición sale de districts.json (la misma que usan la forja y la web). Desde la v2, en el
 * centro va la ciudad del distrito (forjada en tools/forge/city.py, con sus colisiones en
 * district-cities.json) y las parcelas la rodean; `migrateParcelPose` lleva lo de la v1 a su sitio.
 */
export const DISTRICT_SEED_VERSION = 2;

/** Versión de la disposición de las parcelas (la guarda cada chunk de distrito en su `meta`). */
export const PARCEL_LAYOUT_VERSION = "3";

export interface District {
  id: string;
  chunk: string;
  category: string;
  color: string;
  emblem: string;
  /** En castellano e inglés y, si lo tiene, en portugués (lo que no esté en portugués sale en inglés). */
  name: { es: string; en: string; pt?: string };
  desc: { es: string; en: string; pt?: string };
  /** Orden en el panel (1 = el más importante). Los «próximamente» van siempre detrás. */
  rank?: number;
  /** Estilo de pelea del distrito (FightStyle del protocolo); sin él, «comic». */
  fight?: string;
  /** Parkour: el personaje salta vallas, trepa y corre por las paredes (WELCOME.parkour). */
  parkour?: boolean;
  /** Armas en el modo pelea (WELCOME.weapons; §9 octies ter). */
  weapons?: boolean;
  /** Coches: aquí se puede sacar el coche y sus poses se reparten (hoy, solo Arcade, que tiene circuito). */
  cars?: boolean;
  /** Carreras con cofre al llegar a la meta: su tabla de botín (LOOT_TABLES del protocolo), por id de carrera. */
  loot?: Record<string, string>;
  /** Próximamente: su isla está en el nexo con la puerta cerrada; solo entra moderación y no se publica en él. */
  soon?: boolean;
}

export interface Parcel {
  id: string;
  /** Centro de la parcela. */
  x: number;
  z: number;
  /** Hacia dónde mira (su calle), en grados. */
  facing: number;
}

const L = districtsLayout;
export const DISTRICTS: District[] = L.districts;
export const PARCELS: Parcel[] = L.parcels;
export const DISTRICT_SPAWN: V3 = L.spawn as V3;
/**
 * Hasta dónde llega un distrito (mín. y máx. en X y en Z, metros del chunk). Puede ser más grande
 * que su chunk: entonces WELCOME lo dice en `walk` y las poses se reparten por cercanía.
 */
export const DISTRICT_BOUNDS = L.bounds as [number, number];

export function districtById(id: unknown): District | null {
  return DISTRICTS.find((d) => d.id === id) ?? null;
}
export function districtByChunk(chunk: string): District | null {
  return DISTRICTS.find((d) => d.chunk === chunk) ?? null;
}
export function parcelIndex(id: unknown): number {
  return PARCELS.findIndex((p) => p.id === id);
}

/** Rectángulo de una parcela en el chunk (metros): donde puede construir su agente. */
export function parcelRect(i: number) {
  const q = PARCELS[i]!;
  const hw = L.parcel.w / 2, hd = L.parcel.d / 2;
  // Las parcelas miran a norte o sur (0/180): el ancho va en X y el fondo en Z.
  return { x0: q.x - hw, z0: q.z - hd, x1: q.x + hw, z1: q.z + hd };
}

/** Base del marco del portal de una parcela: al fondo, mirando a la calle. */
export function parcelSlot(i: number): Slot {
  const q = PARCELS[i]!;
  const [x, , z] = at(q.x, q.z, q.facing, 0, 0, -L.parcel.frame_back);
  return { index: i, x, z, facing: q.facing };
}

/**
 * Dónde aparecer para ver una parcela: en su calle, delante, mirando a su portal. No dentro de la
 * parcela: ahí puede haber cosas construidas.
 */
export function parcelSpawn(i: number): { p: V3; yaw: number } {
  const q = PARCELS[i]!;
  const p = at(q.x, q.z, q.facing, 0, 0, L.parcel.d / 2 + PARCEL_STREET_STEP);
  // El giro del protocolo (0 = norte) que mira hacia el portal es el mismo `facing` de la parcela.
  return { p, yaw: q.facing };
}

/** Metros que se aparece fuera de la parcela, ya en la calle. */
export const PARCEL_STREET_STEP = 1.6;

/**
 * Lo que una parcela guarda para su portal (no se construye ahí): el marco, la peana y la franja
 * que abre la ficha, hasta 3,6 m de alto. En coordenadas del chunk.
 */
export function parcelReserved(i: number) {
  const s = parcelSlot(i);
  const q = PARCELS[i]!;
  const hw = FRAME.w / 2 + 0.5;
  // Del borde del fondo de la parcela hasta un poco más allá de la franja del portal.
  const a = at(s.x, s.z, s.facing, -hw, 0, PORTAL_ZONE_DEPTH + 0.2);
  const b = at(q.x, q.z, q.facing, hw, 0, -L.parcel.d / 2);
  const bx = at(s.x, s.z, s.facing, hw, 0, 0);
  const xs = [a[0], b[0], bx[0]], zs = [a[2], b[2]];
  return { x0: Math.min(...xs), x1: Math.max(...xs), z0: Math.min(...zs), z1: Math.max(...zs), y1: 3.6 };
}

/** Zona de pruebas de un distrito (Taller): rectángulo, altura y topes por persona. */
export interface SandboxRect { x0: number; z0: number; x1: number; z1: number; max_y: number; per_person: number; lights: number }
export function sandboxOf(id: string): SandboxRect | null {
  return (activities as unknown as Record<string, DistrictActivities | undefined>)[id]?.sandbox ?? null;
}

/** Máquinas-portal de los interiores (las pone la forja: district-interiors.json). */
function interiorCabinets(id: string): { p: V3; yaw: number }[] {
  return (lives.districts as unknown as Record<string, { cabinets?: { p: V3; yaw: number }[] } | undefined>)[id]?.cabinets ?? [];
}

/**
 * La gente de las salas de un distrito (§9 nonies): los de district-interiors.json que tienen sala, en
 * su orden (el mismo que usa el cliente, world/Interiors.tsx). Para comprobar que un golpe es de cerca.
 */
export function residentsOf(id: string): readonly V3[] {
  const list = (lives.districts as unknown as Record<string, { npcs?: { x: number; y: number; z: number; room: number }[] } | undefined>)[id]?.npcs ?? [];
  return list.filter((p) => p.room >= 0).map((p) => [p.x, p.y, p.z] as V3);
}

/**
 * Huecos de las máquinas-portal de un distrito (las llena el Worker con sus juegos: syncCabinets):
 * primero los de la plaza y después los de dentro de los edificios.
 */
export function cabinetSlots(id: string): { p: V3; yaw: number }[] {
  return [...((activities as unknown as Record<string, DistrictActivities | undefined>)[id]?.cabinets ?? []), ...interiorCabinets(id)];
}

/** Anuncios de fachada de un distrito (las portadas de los proyectos más nuevos: syncBillboards). */
export function billboardSlots(id: string): { p: V3; yaw: number; size: [number, number] }[] {
  return (activities as unknown as Record<string, DistrictActivities | undefined>)[id]?.billboards ?? [];
}

export function districtSeed(d: District, toNexo: { p: V3; yaw: number }): Seeded[] {
  const out: Seeded[] = [];
  const ground = SEED_ASSETS[`district_${d.id}`];
  if (!ground) throw new Error(`falta el modelo de la forja: district_${d.id}`);
  const lods = ground.lods.map((l) => ({ hash: l.hash, media: "model/gltf-binary" as const, tris: l.tris }));
  // Se pisa su forma real (las capas del suelo están unos centímetros por encima de 0): los pies no se hunden.
  out.push({
    id: `${d.id}_ground`,
    components: {
      "transform@1": { p: [32, 0, 32], r: [0, 0, 0, 1], s: [1, 1, 1], parent: null },
      "mesh@1": { lods },
      "collider@1": { shape: "box", half_extents: [0.5, 0.01, 0.5], trigger: false, from_mesh: true },
    },
  });

  const solid = (id: string, p: V3, half: V3, r: [number, number, number, number] = [0, 0, 0, 1]) =>
    out.push({
      id,
      components: {
        "transform@1": { p, r, s: [1, 1, 1], parent: null },
        "collider@1": { shape: "box", half_extents: half, trigger: false },
      },
    });
  const label = (id: string, p: V3, r: [number, number, number, number], text: string, i18n: Record<string, string> | undefined, size: number) =>
    out.push({
      id,
      components: {
        "transform@1": { p, r, s: [1, 1, 1], parent: null },
        "label@1": { text, ...(i18n ? { i18n } : {}), billboard: false, size, style: "neon", color: d.color },
      },
    });
  const FLAT: [number, number, number, number] = [-0.707107, 0, 0, 0.707107];

  /* --- Puerta de vuelta al nexo, al sur --- */
  const g = L.gate;
  const half = g.span / 2;
  for (const sx of [-1, 1]) solid(`${d.id}_gate_${sx < 0 ? "w" : "e"}`, [r3(32 + sx * (half + 0.45)), 3.1, g.z], [0.45, 3.1, 0.45]);
  label(`${d.id}_gate_label`, [32, 6.6, r3(g.z - 0.52)], yaw(180), d.name.en.toUpperCase(), { es: d.name.es.toUpperCase(), en: d.name.en.toUpperCase(), ...(d.name.pt ? { pt: d.name.pt.toUpperCase() } : {}) }, 0.7);
  out.push({
    id: `${d.id}_gate_portal`,
    components: {
      "transform@1": { p: [32, 2.9, g.z], r: yaw(180), s: [1, 1, 1], parent: null },
      "portal@1": {
        to: { kind: "chunk", chunk_id: PLACES.nexo, spawn: toNexo.p, yaw: toNexo.yaw },
        size: [g.span, 5.8],
        title: "Nexus",
        i18n: { es: "Nexo", en: "Nexus" },
        category: "district",
      },
    } as Components,
  });

  /* --- La ciudad del centro: un modelo y las cajas de sus edificios --- */
  const city = SEED_ASSETS[`district_city_${d.id}`];
  if (city) {
    const clods = city.lods.map((l) => ({ hash: l.hash, media: "model/gltf-binary" as const, tris: l.tris }));
    out.push({ id: `${d.id}_city`, components: { "transform@1": { p: [32, 0, 32], r: [0, 0, 0, 1], s: [1, 1, 1], parent: null }, "mesh@1": { lods: clods } } });
  }
  // Cajas de los edificios; las que llevan giro (séptimo valor, en grados) son asientos.
  const boxes = (cities.cities as Record<string, number[][]>)[d.id] ?? [];
  boxes.forEach(([x, y, z, hx, hy, hz, deg], n) => solid(`${d.id}_city_${n}`, [x!, y!, z!], [hx!, hy!, hz!], deg ? yaw(deg) : undefined));

  const lodsOf = (piece: string) => {
    const a = SEED_ASSETS[piece];
    if (!a) throw new Error(`falta el modelo de la forja: ${piece}`);
    return a.lods.map((l) => ({ hash: l.hash, media: "model/gltf-binary" as const, tris: l.tris }));
  };
  /* --- Actividades del sistema (district-activities.json): búsquedas y sus marcadores --- */
  const acts = (activities as unknown as Record<string, DistrictActivities | undefined>)[d.id];
  for (const h of acts?.hunts ?? []) {
    const piece = SEED_ASSETS[h.piece];
    if (!piece) throw new Error(`falta el modelo de la forja: ${h.piece}`);
    const plods = piece.lods.map((l) => ({ hash: l.hash, media: "model/gltf-binary" as const, tris: l.tris }));
    h.items.forEach((it, n) =>
      out.push({
        id: `${d.id}_${h.id}_${n + 1}`,
        components: {
          "transform@1": { p: it.p, r: [0, 0, 0, 1], s: [1, 1, 1], parent: null },
          "mesh@1": { lods: it.piece ? lodsOf(it.piece) : plods },
          "collectible@1": { set: h.id, radius: h.radius, ...(it.note ? { note: it.note } : {}) },
        } as Components,
      }),
    );
  }
  for (const b of acts?.boards ?? []) {
    // Un marcador por actividad y periodo (el de siempre conserva el id de antes).
    const bid = `${d.id}_board_${b.id}${b.kind === "height" ? "_height" : ""}${b.period && b.period !== "all" && !(b.kind === "points" && b.period === "day") ? `_${b.period}` : ""}`;
    out.push({
      id: bid,
      components: {
        "transform@1": { p: b.p, r: yaw(b.yaw), s: [1, 1, 1], parent: null },
        "scoreboard@1": { kind: b.kind, id: b.id, size: b.size, ...(b.period ? { period: b.period } : {}) },
      } as Components,
    });
    if (b.title) label(`${bid}_title`, [b.p[0], r3(b.p[1] + (b.title_y ?? b.size[1] / 2 + 0.7)), b.p[2]], yaw(b.yaw), b.title.en, b.title, b.title_size ?? 0.55);
  }

  /* --- Atrezo modelado (los modelos generados de seed-assets), con su caja --- */
  (acts?.props ?? []).forEach((pr, n) => {
    const piece = SEED_ASSETS[pr.piece];
    if (!piece) throw new Error(`falta el modelo: ${pr.piece}`);
    const plods = piece.lods.map((l) => ({ hash: l.hash, media: "model/gltf-binary" as const, tris: l.tris }));
    out.push({
      id: `${d.id}_prop_${n + 1}`,
      components: {
        "transform@1": { p: pr.p, r: yaw(pr.yaw), s: [1, 1, 1], parent: null },
        "mesh@1": { lods: plods },
        ...(pr.mesh_collider ? { "collider@1": { shape: "box", half_extents: pr.half, trigger: false, from_mesh: true } } : {}),
      } as Components,
    });
    // La caja va aparte, centrada en su altura (el modelo está apoyado en el suelo). Sin caja (0):
    // la colisión ya la pone la ciudad (la peana de la escultura de Xen).
    if (pr.half[1] > 0 && !pr.mesh_collider) solid(`${d.id}_prop_${n + 1}_box`, [pr.p[0], r3(pr.p[1] + pr.half[1]), pr.p[2]], pr.half);
  });
  // Las máquinas-portal de los interiores: el modelo y su caja (la pantalla la pone syncCabinets).
  const cab = SEED_ASSETS["arcade_cabinet"];
  if (cab)
    interiorCabinets(d.id).forEach((c, n) => {
      out.push({
        id: `${d.id}_icab_${n + 1}`,
        components: {
          "transform@1": { p: c.p, r: yaw(c.yaw), s: [1, 1, 1], parent: null },
          "mesh@1": { lods: cab.lods.map((l) => ({ hash: l.hash, media: "model/gltf-binary" as const, tris: l.tris })) },
        } as Components,
      });
      solid(`${d.id}_icab_${n + 1}_box`, [c.p[0], r3(c.p[1] + 0.95), c.p[2]], [0.45, 0.95, 0.45], yaw(c.yaw));
    });
  (acts?.labels ?? []).forEach((lb, n) => {
    label(`${d.id}_sign_${n + 1}`, lb.p, lb.flat ? multiply(yaw(lb.yaw), FLAT) : yaw(lb.yaw), lb.text.en, lb.text, lb.size);
    // Estilo, ancho (texto en varias líneas) y distancia a la que se apaga, si los pide.
    const e = out[out.length - 1]!;
    const l = e.components["label@1"]!;
    if (lb.style) l.style = lb.style;
    if (lb.width) l.width = lb.width;
    if (lb.max_distance) l.max_distance = lb.max_distance;
  });
  /* --- Carreras: salida, puntos en orden y meta (checkpoint@1); placas de impulso (boost@1) --- */
  for (const rc of acts?.races ?? []) {
    const cp = (id: string, p: V3, role: "start" | "cp" | "finish", order: number, radius: number, extra: Record<string, unknown> = {}, r: number[] = [0, 0, 0, 1]) =>
      out.push({ id, components: { "transform@1": { p, r, s: [1, 1, 1], parent: null }, "checkpoint@1": { race: rc.id, role, order, radius, ...extra } } as Components });
    // En la salida va cómo es la carrera: en coche, con parrilla (salida conjunta), a cuántas vueltas
    // y sus cajones, que miran hacia donde mira la salida.
    cp(
      `${d.id}_${rc.id}_start`, rc.start.p, "start", 0, rc.start.radius,
      { ...(rc.vehicle ? { vehicle: rc.vehicle } : {}), ...(rc.mode ? { mode: rc.mode } : {}), ...(rc.laps ? { laps: rc.laps } : {}), ...(rc.grid?.length ? { grid: rc.grid } : {}), ...(rc.lights ? { lights: rc.lights } : {}) },
      yaw(rc.start.yaw ?? 0),
    );
    rc.cps.forEach((p, n) => cp(`${d.id}_${rc.id}_cp${n + 1}`, [p[0], p[1], p[2]], "cp", n + 1, rc.radius, {}, p.length > 3 ? yaw(p[3]!) : undefined));
    cp(`${d.id}_${rc.id}_finish`, rc.finish.p, "finish", 0, rc.finish.radius, {}, rc.finish.yaw === undefined ? undefined : yaw(rc.finish.yaw));
  }
  (acts?.solids ?? []).forEach((b, n) => solid(`${d.id}_solid_${n + 1}`, b.p, b.half));
  /* --- Puertas dentro del distrito (a pie): del suelo a la pista del cielo y vuelta --- */
  (acts?.portals ?? []).forEach((pt, n) =>
    out.push({
      id: `${d.id}_door_${n + 1}`,
      components: {
        "transform@1": { p: pt.p, r: yaw(pt.yaw), s: [1, 1, 1], parent: null },
        "portal@1": { to: { kind: "chunk", chunk_id: d.chunk, spawn: pt.to.p, yaw: pt.to.yaw }, size: pt.size, title: pt.title.en, i18n: pt.title, ...(pt.color ? { color: pt.color } : {}) },
      } as Components,
    }),
  );
  for (const tb of acts?.tiles ?? []) {
    out.push({
      id: `${d.id}_tiles_${tb.id}`,
      components: {
        "transform@1": { p: tb.p, r: [0, 0, 0, 1], s: [1, 1, 1], parent: null },
        "tiles@1": { id: tb.id, cols: tb.cols, rows: tb.rows, size: tb.size },
      } as Components,
    });
  }
  for (const gm of acts?.games ?? []) {
    out.push({
      id: `${d.id}_tag_${gm.id}`,
      components: {
        "transform@1": { p: gm.p, r: [0, 0, 0, 1], s: [1, 1, 1], parent: null },
        "tag@1": { id: gm.id, mode: gm.mode, radius: gm.radius, area: gm.area, seconds: gm.seconds },
      } as Components,
    });
  }
  (acts?.boosts ?? []).forEach((b, n) =>
    out.push({
      id: `${d.id}_boost_${n + 1}`,
      components: {
        "transform@1": { p: b.p, r: yaw(b.yaw), s: [1, 1, 1], parent: null },
        "boost@1": { speed: b.speed ?? 9, seconds: b.seconds ?? 2, radius: b.radius ?? 1.8 },
      } as Components,
    }),
  );

  /* --- Las torres que se suben (climb@1): La Trastorre de Vertical --- */
  for (const c of climbsOf(d.id)) out.push(...climbSeed(d.id, c, lodsOf));

  /* --- Nombre del distrito en luz, en el suelo de la avenida del sur, al llegar --- */
  label(`${d.id}_floor_name`, [32, 0.03, 140], FLAT, d.name.en.toLowerCase(), { es: d.name.es.toLowerCase(), en: d.name.en.toLowerCase(), ...(d.name.pt ? { pt: d.name.pt.toLowerCase() } : {}) }, 1.5);

  /* --- Número de cada parcela, en el borde que da a su calle --- */
  PARCELS.forEach((q, i) => {
    const [x, , z] = at(q.x, q.z, q.facing, 0, 0, 4.2);
    label(`${d.id}_parcel_${q.id}`, [x, 0.03, z], multiply(yaw(q.facing), FLAT), q.id, undefined, 0.6);
    void i;
  });

  /* --- Luces: la plaza del centro y las esquinas de la calle en anillo --- */
  const [a, b] = L.roads.ring1 as [number, number];
  const m1 = (a + b) / 2, m2 = 64 - m1; // esquinas del anillo 1
  const lights: [number, number][] = [[32, 32], [m1, m1], [m2, m1], [m1, m2], [m2, m2], [32, 140]];
  for (const [lx, lz] of lights) {
    out.push({
      id: `${d.id}_light_${lx}_${lz}`,
      components: {
        "transform@1": { p: [lx, 3, lz], r: [0, 0, 0, 1], s: [1, 1, 1], parent: null },
        "light@1": { type: "point", color: d.color, intensity: 2, range: 12, when: "always" },
      },
    });
  }
  // Las farolas del distrito (district-activities.json), de noche; sin pasarse de las luces de un chunk.
  (acts?.lights ?? []).slice(0, Math.max(0, BUDGETS.maxLightsPerChunk - lights.length)).forEach((lt, n) => {
    out.push({
      id: `${d.id}_lamp_${n + 1}`,
      components: {
        "transform@1": { p: lt.p, r: [0, 0, 0, 1], s: [1, 1, 1], parent: null },
        "light@1": { type: "point", color: lt.color, intensity: lt.intensity, range: lt.range, when: "night" },
      },
    });
  });
  return out;
}

/** Producto de cuaterniones [x, y, z, w]: primero b, luego a. */
function multiply(a: [number, number, number, number], b: [number, number, number, number]): [number, number, number, number] {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  const r = (v: number) => Math.round(v * 1e6) / 1e6;
  return [
    r(aw * bx + ax * bw + ay * bz - az * by),
    r(aw * by - ax * bz + ay * bw + az * bx),
    r(aw * bz + ax * by - ay * bx + az * bw),
    r(aw * bw - ax * bx - ay * by - az * bz),
  ];
}

/* ------------------------------------------------------------------ */
/* Migración de disposiciones anteriores de las parcelas                */
/* ------------------------------------------------------------------ */
/*
 * v1: avenida y 4 filas de 10 × 10 m (A1–D4). v2: ciudad pequeña en el centro y 16 parcelas de
 * 10 × 10 m en anillo (A1–A6, B1–B3, C1–C3, D1–D4). v3: distrito de 256 m con 64 parcelas de
 * 15 × 15 m (N, S, E, W). Cada chunk guarda en su `meta` la versión que tiene (sin nada = v1).
 */

/** Parcelas de la v1 y la v2 (siempre de 10 × 10 m), para encontrar lo que había en cada una. */
export const PARCELS_V1: Parcel[] = legacyV1;
export const PARCELS_V2: Parcel[] = legacyV2;

/** De la v1 a la v2: B4 y C4 desaparecieron y su proyecto pasó a A5 y A6. */
const V1_TO_V2: Record<string, string> = { B4: "A5", C4: "A6" };
/** De la v2 a la v3: cada lado a su lado y lo de junto a la puerta, junto a la avenida del sur. */
const V2_TO_V3: Record<string, string> = {
  A1: "N1", A2: "N2", A3: "N3", A4: "N4", A5: "N5", A6: "N6",
  B1: "W1", B2: "W2", B3: "W3", C1: "E1", C2: "E2", C3: "E3",
  D1: "S2", D2: "S3", D3: "S4", D4: "S5",
};

/** Id de hoy de una parcela de una versión anterior. */
export function currentParcelId(oldId: string, from: 1 | 2): string {
  const v2 = from === 1 ? V1_TO_V2[oldId] ?? oldId : oldId;
  return V2_TO_V3[v2] ?? v2;
}

/** Renombres que el Directory aplica a los proyectos (en orden: v1→v2 y luego v2→v3). */
export const RENAMED_PARCELS: [string, string][] = [...Object.entries(V1_TO_V2), ...Object.entries(V2_TO_V3)];

const OLD_HALF = 5 + 0.5; // las parcelas de la v1 y la v2 medían 10 m (más medio metro de margen)

function oldParcelAt(list: Parcel[], x: number, z: number): Parcel | null {
  return list.find((q) => Math.abs(x - q.x) <= OLD_HALF && Math.abs(z - q.z) <= OLD_HALF) ?? null;
}

/** Parcela de hoy a la que va un slot (índice) de una versión anterior, o -1. */
export function migrateSlot(slot: number, from: 1 | 2): number {
  const old = (from === 1 ? PARCELS_V1 : PARCELS_V2)[slot];
  return old ? parcelIndex(currentParcelId(old.id, from)) : -1;
}

/**
 * Lleva una pieza de su parcela de una versión anterior a la misma parcela hoy: la gira lo que haya
 * girado la parcela (alrededor de su centro) y la traslada. null si la pieza no estaba en una parcela.
 */
export function migrateParcelPose(p: V3, r: [number, number, number, number], from: 1 | 2): { p: V3; r: [number, number, number, number] } | null {
  const old = oldParcelAt(from === 1 ? PARCELS_V1 : PARCELS_V2, p[0], p[2]);
  if (!old) return null;
  const now = PARCELS[parcelIndex(currentParcelId(old.id, from))];
  if (!now) return null;
  const delta = now.facing - old.facing;
  const np = at(now.x, now.z, delta, p[0] - old.x, p[1], p[2] - old.z);
  return { p: np, r: multiply(yaw(delta), r) };
}
