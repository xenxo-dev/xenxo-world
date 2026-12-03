/**
 * El rival de la casa: en una carrera de salida conjunta que corres solo, un coche fantasma corre a
 * la vez que tú la carrera grabada con el coche de verdad (src/world/vehicle/ghosts/<carrera>.json,
 * que escriben test/race.mts y test/vertigo.mts desde el segundo cajón). Va con la hora de salida
 * del servidor y no choca con nada (world/vehicle/Ghost.tsx); en cada puerta, el HUD dice cuánto le
 * sacas o te saca. No cuenta para nada: ni sale en la clasificación.
 *
 * Si esta semana alguien con cuenta tiene el mejor tiempo de esa carrera y dejó su carrera grabada
 * (§7, «El fantasma del n.º 1 de la semana»: GHOST), el fantasma es ese, con su nombre: se pide al
 * servidor al ponerse solo en la parrilla (`wantWeekly`) y llega con GHOST (`setWeekly`).
 *
 * Sin red, sin React y sin Three.js: se prueba en Node (test/race.mts, test/ghost.mts).
 */
import { decodeGhost, type GhostWire } from "@xenxo/protocol";
import type { RoundState } from "./round";

export interface GhostLap {
  race: string;
  /** Posiciones por segundo. */
  hz: number;
  /** Lo que tardó en llegar (ms desde la salida). */
  ms: number;
  /** Cuándo pasó por cada puerta, de todas las vueltas (ms desde la salida). */
  gates: number[];
  /** x, y, z, qx, qy, qz, qw y velocidad, una tras otra. */
  frames: number[];
}

export interface GhostPose {
  x: number;
  y: number;
  z: number;
  qx: number;
  qy: number;
  qz: number;
  qw: number;
  speed: number;
}

const laps = new Map<string, GhostLap>();

/** Las carreras con rival de la casa. */
export const RIVAL_RACES = ["gp", "vertigo"] as const;

/** La vuelta grabada de una carrera (si ya ha llegado: `loadRivals`). */
export const rivalLap = (race: string): GhostLap | undefined => laps.get(race);

let loading: Promise<void> | null = null;
/** Se piden al llegar a un lugar con coches (van aparte: unos 35 KB cada una). */
export function loadRivals(): Promise<void> {
  loading ??= Promise.all([import("../world/vehicle/ghosts/gp.json"), import("../world/vehicle/ghosts/vertigo.json")])
    .then((mods) => {
      for (const m of mods) {
        const lap = (m as { default: GhostLap }).default;
        laps.set(lap.race, lap);
      }
    })
    .catch(() => {
      loading = null;
    });
  return loading;
}

/** Para las pruebas: una vuelta cualquiera. */
export function setRivalLap(lap: GhostLap) {
  laps.set(lap.race, lap);
}

/** El fantasma de la semana de una carrera: quién es y su carrera (null: esta semana aún no hay). */
export interface WeeklyGhost {
  name: string;
  player_no?: number;
  /** Su tiempo, el que midió el servidor (ms). */
  ms: number;
  lap: GhostLap;
}

/** Lo que ha dicho el servidor de cada carrera (`dueño:carrera`): su fantasma de la semana o que no hay. */
const weekly = new Map<string, WeeklyGhost | null>();
/** Cuándo se pidió el de cada carrera (performance.now): uno cada rato, como pide el servidor. */
const asked = new Map<string, number>();
/** Lo que se tarda en volver a pedirlo (ms): algo más que lo que deja el servidor (GHOST_ASK_GAP_MS). */
export const WEEKLY_ASK_GAP_MS = 25_000;

const raceKey = (owner: string, race: string) => `${owner}:${race}`;

/** Llega el fantasma de la semana de una carrera (GHOST): el suyo, o que no hay. */
export function setWeekly(p: { owner: string; race: string; name?: string; player_no?: number; ms?: number; lap?: GhostWire }) {
  if (!p.lap || p.ms === undefined || !p.name) {
    weekly.set(raceKey(p.owner, p.race), null);
    return;
  }
  const run = decodeGhost(p.lap);
  weekly.set(raceKey(p.owner, p.race), {
    name: p.name,
    ...(p.player_no !== undefined ? { player_no: p.player_no } : {}),
    ms: p.ms,
    lap: { race: p.race, hz: run.hz, ms: run.ms, gates: run.gates, frames: run.frames },
  });
}

/** El fantasma de la semana de una carrera, si se sabe (undefined: aún no se ha preguntado). */
export const weeklyOf = (owner: string, race: string): WeeklyGhost | null | undefined => weekly.get(raceKey(owner, race));

/** ¿Estoy solo en la ronda (esperando o corriendo)? Entonces corre conmigo un fantasma. */
const alone = (r: RoundState | null): r is RoundState => !!r && r.mine && r.live && r.state !== "done" && r.entrants.length === 1;

/**
 * ¿Hay que pedir el fantasma de la semana? Al ponerse solo en la parrilla, una vez cada rato por
 * carrera. Devuelve lo que va en GHOST_GET (y lo apunta como pedido) o null.
 */
export function wantWeekly(r: RoundState | null, now: number): { owner: string; race: string } | null {
  if (!alone(r) || r.state !== "countdown") return null;
  const k = raceKey(r.owner, r.race);
  if (now - (asked.get(k) ?? -Infinity) < WEEKLY_ASK_GAP_MS) return null;
  asked.set(k, now);
  return { owner: r.owner, race: r.race };
}

/** Contra quién se corre: su carrera y quién es (el n.º 1 de la semana o el rival de la casa). */
export interface Raced {
  lap: GhostLap;
  who: WeeklyGhost | "house";
}

/**
 * El rival de la ronda que corro, fijo desde la salida: si mientras tanto cambia el fantasma de la
 * semana (por ejemplo, porque lo acabo de batir yo), la diferencia y el resultado siguen siendo
 * contra quien corrí.
 */
let frozen: (Raced & { key: string }) | null = null;
const roundKey = (r: RoundState) => `${r.owner}:${r.race}:${r.round}`;

function current(r: RoundState): Raced | null {
  const w = weekly.get(raceKey(r.owner, r.race));
  if (w) return { lap: w.lap, who: w };
  const lap = laps.get(r.race);
  return lap ? { lap, who: "house" } : null;
}

/**
 * Contra quién corro (o corrí) solo en esta ronda: el fantasma de la semana o, si no hay, el de la
 * casa. Desde la salida, el mismo hasta el final; null si no voy solo.
 */
export function racedRival(r: RoundState | null): Raced | null {
  if (!r) return null;
  if (frozen?.key === roundKey(r)) return frozen;
  if (!alone(r)) return null;
  const c = current(r);
  if (!c || r.state !== "running") return c;
  frozen = { ...c, key: roundKey(r) };
  return frozen;
}

/** ¿Corre conmigo un fantasma? Solo si estoy en la ronda (esperando o corriendo) y nadie más. */
export function soloRival(r: RoundState | null): GhostLap | null {
  return alone(r) ? (racedRival(r)?.lap ?? null) : null;
}

/**
 * Dónde va el fantasma `ms` después de la salida (antes de ella, en su cajón; después de su último
 * fotograma, se queda en él). Entre dos fotogramas, en línea recta y girando por el camino corto.
 */
export function ghostPose(lap: GhostLap, ms: number, out: GhostPose): GhostPose {
  const n = lap.frames.length / 8;
  const f = Math.max(0, Math.min(n - 1, (ms / 1000) * lap.hz));
  const i = Math.min(n - 2, Math.floor(f)), k = f - i;
  const a = i * 8, b = a + 8, F = lap.frames;
  out.x = F[a]! + (F[b]! - F[a]!) * k;
  out.y = F[a + 1]! + (F[b + 1]! - F[a + 1]!) * k;
  out.z = F[a + 2]! + (F[b + 2]! - F[a + 2]!) * k;
  const sign = F[a + 3]! * F[b + 3]! + F[a + 4]! * F[b + 4]! + F[a + 5]! * F[b + 5]! + F[a + 6]! * F[b + 6]! < 0 ? -1 : 1;
  const qx = F[a + 3]! + (F[b + 3]! * sign - F[a + 3]!) * k;
  const qy = F[a + 4]! + (F[b + 4]! * sign - F[a + 4]!) * k;
  const qz = F[a + 5]! + (F[b + 5]! * sign - F[a + 5]!) * k;
  const qw = F[a + 6]! + (F[b + 6]! * sign - F[a + 6]!) * k;
  const l = Math.hypot(qx, qy, qz, qw) || 1;
  out.qx = qx / l;
  out.qy = qy / l;
  out.qz = qz / l;
  out.qw = qw / l;
  out.speed = F[a + 7]! + (F[b + 7]! - F[a + 7]!) * k;
  return out;
}

/**
 * Lo que le saco (negativo) o me saca (positivo) al pasar mi puerta número `gates` (1 = la
 * primera) cuando llevo `ms` desde la salida. null si no hay con qué comparar.
 */
export function rivalGap(lap: GhostLap, gates: number, ms: number): number | null {
  const his = gates > 0 ? lap.gates[gates - 1] : undefined;
  return his === undefined ? null : ms - his;
}
