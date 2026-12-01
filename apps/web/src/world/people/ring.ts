/**
 * El ring de Arcade (lo pone la forja: tools/forge/arcade.py → `write_ring`, `rings` en
 * district-activities.json). En el ring se pelea como en el resto del distrito, con el modo pelea
 * de consentimiento. Lo suyo: quien sube a la lona sin él activado lee cómo se activa (una vez por
 * subida), y quien cae fuera de combate en él vuelve al pie de su escalera, no a la entrada del
 * distrito (para volver a subir sin cruzar medio distrito). Sin objetos por frame.
 */
import activities from "../../../../realtime/src/district-activities.json";
import districts from "../../../../realtime/src/districts.json";
import { people } from "../../net/people-store";
import { world } from "../../net/world-store";

export interface Ring {
  p: [number, number, number];
  /** Medio lado de la plataforma (m). */
  half: number;
  /** Alto de la lona (m). */
  h: number;
  /** Los postes de las esquinas, a esto del centro: dentro de las cuerdas. */
  post: number;
}

const BY_CHUNK = new Map((districts.districts as { id: string; chunk: string }[]).map((d) => [d.chunk, d.id]));
const RINGS = activities as unknown as Record<string, { rings?: Ring[] } | undefined>;
/** Cuánto se queda el aviso a la vista (ms): es una frase entera. */
export const RING_HINT_MS = 5000;
/** Lo que cuenta como «en el ring» alrededor de la plataforma (m): las escaleras y algo más. */
const RING_NEAR = 1.5;
/** Dónde se vuelve tras quedar fuera de combate: a esto del borde (m), pasado el pie de la escalera. */
const RESPAWN_OUT = 1.9;

const NONE: Ring[] = [];

/** Los rings de un lugar (id del chunk). */
export function ringsOf(chunkId: string): Ring[] {
  const id = BY_CHUNK.get(chunkId);
  return (id && RINGS[id]?.rings) || NONE;
}

/** El ring sobre cuya lona (dentro de las cuerdas) está (x, y, z) en el lugar actual, o null. */
export function ringUnder(x: number, y: number, z: number): Ring | null {
  for (const r of ringsOf(world.chunkId))
    if (Math.abs(x - r.p[0]) < r.post && Math.abs(z - r.p[2]) < r.post && y > r.h - 0.15 && y < r.h + 2) return r;
  return null;
}

/**
 * Quien queda fuera de combate en un ring (o al pie de él) vuelve al pie de su escalera más cercana
 * (norte o sur), mirando al ring; fuera de un ring, null (a la entrada del distrito).
 */
export function ringRespawn(x: number, y: number, z: number, rings: Ring[] = ringsOf(world.chunkId)): { p: [number, number, number]; yaw: number } | null {
  for (const r of rings) {
    const dz = z - r.p[2];
    if (Math.abs(x - r.p[0]) > r.half + RING_NEAR || Math.abs(dz) > r.half + RING_NEAR || y > r.h + 2) continue;
    const s = dz >= 0 ? 1 : -1;
    return { p: [r.p[0], r.p[1], r.p[2] + s * (r.half + RESPAWN_OUT)], yaw: s > 0 ? 0 : 180 };
  }
  return null;
}

let inside = false;

/**
 * Cada frame, con la posición propia: al subir a la lona con el modo pelea apagado donde se puede
 * pelear (`fights`), el aviso. Otra vez solo al bajar y volver a subir.
 */
export function ringHint(x: number, y: number, z: number, fights: boolean) {
  const now = ringUnder(x, y, z) !== null;
  if (now && !inside && fights && !people.fightOn) people.setNotice("people.ringHint", RING_HINT_MS);
  inside = now;
}
