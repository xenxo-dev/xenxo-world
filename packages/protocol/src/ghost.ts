/**
 * El fantasma de una carrera (§7, «El fantasma del n.º 1 de la semana»): dónde iba un coche cada
 * décima de segundo desde la salida, y cuándo pasó por cada puerta. Viaja y se guarda en enteros y
 * como diferencia con el fotograma anterior (posición en cm, giro en milésimas, velocidad en dm/s):
 * una carrera de un minuto y pico ocupa unos 17 KB y cabe de sobra en un mensaje.
 *
 * Sin dependencias: lo usan la web (graba la carrera y dibuja el fantasma) y el servidor (comprueba
 * que es creíble con lo que él sabe de esa carrera antes de guardarla).
 */

/** Fotogramas por segundo. */
export const GHOST_HZ = 10;
/** Lo más que dura una carrera con fantasma (ms): las de xenxo van de uno a dos minutos. */
export const GHOST_MAX_MS = 120_000;
/** Fotogramas como mucho (y algo de margen tras la meta). */
export const GHOST_MAX_FRAMES = (GHOST_MAX_MS / 1000) * GHOST_HZ + 40;
/** Valores por fotograma: x, y, z, qx, qy, qz, qw y velocidad. */
export const GHOST_STRIDE = 8;
/** Lo que vale cada canal en la forma que viaja: cm, milésimas y dm/s. */
const SCALE = [100, 100, 100, 1000, 1000, 1000, 1000, 10] as const;
/** Lo más que puede cambiar un canal de un fotograma al siguiente en la forma que viaja (y el primero, desde 0). */
export const GHOST_DELTA_MAX = 100_000;
/** Lo que se le permite a quien graba frente a lo que midió el servidor: tiempos (ms) y camino (m). */
export const GHOST_SLACK_MS = 2500;
export const GHOST_SLACK_M = 25;

/** Una carrera grabada, en la forma que viaja (`d`: las diferencias, fotograma a fotograma). */
export interface GhostWire {
  v: 1;
  hz: typeof GHOST_HZ;
  /** Lo que tardó en llegar (ms desde la salida). */
  ms: number;
  /** Cuándo pasó por cada puerta, de todas las vueltas (ms desde la salida). */
  gates: number[];
  d: number[];
}

/** La misma carrera, para dibujarla: `frames` son los valores de verdad, ocho por fotograma. */
export interface GhostRun {
  hz: number;
  ms: number;
  gates: number[];
  frames: number[];
}

/** De la carrera grabada a la forma que viaja. */
export function encodeGhost(run: GhostRun): GhostWire {
  const n = Math.floor(run.frames.length / GHOST_STRIDE);
  const d = new Array<number>(n * GHOST_STRIDE);
  const prev = [0, 0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < n * GHOST_STRIDE; i++) {
    const c = i % GHOST_STRIDE;
    const q = Math.round((run.frames[i] ?? 0) * SCALE[c]!);
    d[i] = Math.max(-GHOST_DELTA_MAX, Math.min(GHOST_DELTA_MAX, q - prev[c]!));
    prev[c] = prev[c]! + d[i]!;
  }
  return { v: 1, hz: GHOST_HZ, ms: Math.round(run.ms), gates: run.gates.map((g) => Math.round(g)), d };
}

/** De la forma que viaja a la carrera, para dibujarla. */
export function decodeGhost(w: GhostWire): GhostRun {
  const n = Math.floor(w.d.length / GHOST_STRIDE) * GHOST_STRIDE;
  const frames = new Array<number>(n);
  const acc = [0, 0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < n; i++) {
    const c = i % GHOST_STRIDE;
    acc[c] = acc[c]! + w.d[i]!;
    frames[i] = acc[c]! / SCALE[c]!;
  }
  return { hz: w.hz, ms: w.ms, gates: w.gates.slice(), frames };
}

/** Dónde iba (x, y, z) a `ms` de la salida: entre los dos fotogramas de alrededor (antes del primero o tras el último, en ellos). */
export function ghostPositionAt(run: GhostRun, ms: number, out: number[] = [0, 0, 0]): number[] {
  const n = Math.floor(run.frames.length / GHOST_STRIDE);
  if (!n) return out;
  const f = Math.max(0, Math.min(n - 1, (ms / 1000) * run.hz));
  const i = Math.min(Math.max(0, n - 2), Math.floor(f)), k = n > 1 ? f - i : 0;
  const a = i * GHOST_STRIDE, b = Math.min(n - 1, i + 1) * GHOST_STRIDE, F = run.frames;
  for (let c = 0; c < 3; c++) out[c] = F[a + c]! + (F[b + c]! - F[a + c]!) * k;
  return out;
}

/**
 * ¿Es creíble esta carrera? Con lo que sabe el servidor de la suya: lo que tardó (`ms`), cuándo
 * pasó por cada puerta (`times`, ms desde la salida) y dónde está cada una (`points`, en el mismo
 * orden). Devuelve null si vale; si no, el porqué (corto, para el error).
 */
export function checkGhost(w: GhostWire, server: { ms: number; times: number[]; points: number[][] }): string | null {
  if (w.v !== 1 || w.hz !== GHOST_HZ) return "format";
  if (w.d.length % GHOST_STRIDE !== 0 || w.d.length < 2 * GHOST_STRIDE || w.d.length > GHOST_MAX_FRAMES * GHOST_STRIDE) return "frames";
  if (!w.d.every((x) => Number.isInteger(x) && Math.abs(x) <= GHOST_DELTA_MAX)) return "frames";
  if (Math.abs(w.ms - server.ms) > GHOST_SLACK_MS) return "time";
  const run = decodeGhost(w);
  const n = run.frames.length / GHOST_STRIDE;
  // Los fotogramas cubren la carrera: ni le faltan ni le sobran (más de unos pocos tras la meta).
  const want = (server.ms / 1000) * GHOST_HZ;
  if (n < want - GHOST_HZ * 2 || n > want + GHOST_HZ * 4) return "length";
  if (w.gates.length !== server.times.length || server.points.length !== server.times.length) return "gates";
  for (let i = 0; i < w.gates.length; i++) if (Math.abs(w.gates[i]! - server.times[i]!) > GHOST_SLACK_MS) return "gates";
  // Dentro de un distrito, de pie sobre algo y con un giro de verdad.
  const F = run.frames;
  for (let i = 0; i < F.length; i += GHOST_STRIDE) {
    if (Math.abs(F[i]!) > 500 || Math.abs(F[i + 2]!) > 500 || F[i + 1]! < -50 || F[i + 1]! > 150) return "bounds";
    const l = Math.hypot(F[i + 3]!, F[i + 4]!, F[i + 5]!, F[i + 6]!);
    if (l < 0.9 || l > 1.1 || Math.abs(F[i + 7]!) > 120) return "bounds";
  }
  // Y por cada puerta pasa cuando el servidor dice que pasó: el camino es el suyo.
  const p = [0, 0, 0];
  for (let i = 0; i < server.times.length; i++) {
    ghostPositionAt(run, server.times[i]!, p);
    const g = server.points[i]!;
    if (Math.hypot(p[0]! - g[0]!, p[1]! - (g[1] ?? p[1]!), p[2]! - g[2]!) > GHOST_SLACK_M) return "path";
  }
  return null;
}
