/**
 * El coche de cada cual (Arcade, §7 «Coches»): su color y su matrícula. La matrícula lleva el número
 * de jugador de su dueño (lo sabe todo el mundo por `Peer.player_no`: no viaja). El color, el que
 * elija cada uno: los ocho de serie son de todos y los demás se ganan con una insignia. Viaja en la
 * pose (`car_paint`) y el servidor solo deja pasar los que tiene la cuenta (`Principal.cp`). Sin
 * elegir, el de siempre: uno de los de serie, fijo para cada número de jugador (`paintSeedOf`).
 *
 * Este archivo no importa nada del resto del protocolo.
 */

export interface CarPaint {
  id: string;
  /** El color de la chapa (sRGB, como en el editor). */
  color: string;
  /** La insignia que lo da (sin ella, es de todos). */
  badge?: string;
}

export const CAR_PAINTS = [
  // De todos: los colores de serie (los de antes, en el mismo orden: el de cada número no cambia).
  { id: "rojo", color: "#a3121b" },
  { id: "negro", color: "#16181d" },
  { id: "blanco", color: "#e6e7ea" },
  { id: "gris", color: "#59616d" },
  { id: "azul", color: "#1c3d78" },
  { id: "verde", color: "#0e5a49" },
  { id: "ocre", color: "#c99a1f" },
  { id: "uva", color: "#5e1b52" },
  // De las insignias: más vivos, para que se vea de lejos quién los tiene.
  { id: "neon", color: "#19e6ff", badge: "arcade_gp" },
  { id: "campeon", color: "#ffcf2e", badge: "arcade_as" },
  { id: "lima", color: "#7dff3a", badge: "arcade_vertigo" },
  { id: "violeta", color: "#9b4dff", badge: "arcade_sinred" },
  { id: "naranja", color: "#ff6a1f", badge: "arcade_monedas" },
  { id: "rastro", color: "#28e0d0", badge: "cero_rastro" },
  { id: "chicle", color: "#ff7ad9", badge: "pixel_tablero" },
  { id: "oxido", color: "#b0532b", badge: "vertical_aguja" },
] as const satisfies readonly CarPaint[];

export type CarPaintId = (typeof CAR_PAINTS)[number]["id"];
export const CAR_PAINT_IDS = CAR_PAINTS.map((p) => p.id) as unknown as readonly [CarPaintId, ...CarPaintId[]];

/** Los de serie (de todos), en su orden. */
export const SERIES_PAINTS: readonly CarPaint[] = CAR_PAINTS.filter((p) => !("badge" in p));

export const carPaintOf = (id: string | null | undefined): CarPaint | null => CAR_PAINTS.find((p) => p.id === id) ?? null;

/** Los colores que dan las insignias de una cuenta (ids): lo que va en `Principal.cp`. */
export function paintsFromBadges(badges: Iterable<string>): CarPaintId[] {
  const has = new Set(badges);
  return CAR_PAINTS.filter((p): p is Extract<(typeof CAR_PAINTS)[number], { badge: string }> => "badge" in p && has.has(p.badge)).map((p) => p.id);
}

/** ¿Puede llevar ese color quien tiene esos colores de insignias? Los de serie, siempre. */
export function paintAllowed(id: string, unlocked: readonly string[] | undefined): boolean {
  const p = carPaintOf(id);
  if (!p) return false;
  return !("badge" in p) || !!unlocked?.includes(p.id);
}

/**
 * El color de serie de quien no ha elegido: uno fijo por número de jugador (o por sesión, sin
 * cuenta), el mismo para todos los que lo ven.
 */
export function paintSeedOf(seed: string): CarPaint {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  return SERIES_PAINTS[(h >>> 0) % SERIES_PAINTS.length]!;
}

/** Lo que pone la matrícula: «XENXO» y, si tiene cuenta, su número. */
export const plateText = (playerNo: number | null | undefined): string => (playerNo != null ? `XENXO ${playerNo}` : "XENXO");
