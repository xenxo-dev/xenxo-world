/**
 * Lo que se mueve o empuja en un lugar (docs/PROTOCOL.md §9 undecies): las cuentas de `mover@1` y
 * `wind@1`. Todo sale de la hora del servidor: no viaja nada, y todos ven cada cosa en el mismo sitio
 * a la vez. Los esquemas están en index.ts; este archivo no importa nada del resto del protocolo.
 */

export type MoverKind = "line" | "spin" | "swing";

export interface MoverDef {
  kind: MoverKind;
  /** Lo que tarda en volver a empezar (s): ida y vuelta, una vuelta entera o un vaivén. */
  period: number;
  /** En qué parte del recorrido va a la hora 0 (0–1). */
  phase: number;
  /** `line`: hasta dónde va, desde su sitio (m, en ejes del lugar), y qué parte del periodo espera en cada punta. */
  to?: readonly [number, number, number] | undefined;
  hold?: number | undefined;
  /** `spin`: el centro de giro, desde su sitio (m, en ejes del lugar; sin él, gira sobre sí mismo) y hacia dónde (1: contrario al reloj visto desde arriba). */
  around?: readonly [number, number, number] | undefined;
  turn?: 1 | -1 | undefined;
  /** `swing`: cuelga de un punto que está `length` m por encima y se balancea `angle` grados a cada lado, hacia su X. */
  length?: number | undefined;
  angle?: number | undefined;
}

/** Cuánto se ha apartado de su sitio (m), cuánto ha girado (rad, alrededor de Y) y cuánto se inclina (rad, en su plano). */
export interface MoverAt {
  dx: number;
  dy: number;
  dz: number;
  yaw: number;
  roll: number;
}
export const moverRest = (): MoverAt => ({ dx: 0, dy: 0, dz: 0, yaw: 0, roll: 0 });

const TAU = Math.PI * 2;
const frac = (v: number) => v - Math.floor(v);

/**
 * Dónde está a la hora `ms` del servidor. `yaw0`: el giro de la entidad (rad). Deja el resultado en
 * `out` (sin objetos nuevos: se llama en cada frame).
 */
export function moverAt(d: MoverDef, ms: number, yaw0: number, out: MoverAt): MoverAt {
  const f = frac(ms / 1000 / d.period + d.phase);
  out.dx = out.dy = out.dz = out.yaw = out.roll = 0;
  if (d.kind === "line") {
    const to = d.to;
    if (!to) return out;
    const h = Math.min(0.45, Math.max(0, d.hold ?? 0));
    // Quieta en su sitio, ida, quieta en la otra punta y vuelta; sale y llega suave.
    const go = f < h ? 0 : f < 0.5 ? (f - h) / (0.5 - h) : f < 0.5 + h ? 1 : 1 - (f - 0.5 - h) / (0.5 - h);
    const s = 0.5 - 0.5 * Math.cos(Math.PI * go);
    out.dx = to[0] * s;
    out.dy = to[1] * s;
    out.dz = to[2] * s;
  } else if (d.kind === "spin") {
    const a = TAU * f * (d.turn ?? 1);
    out.yaw = a;
    const c = d.around;
    if (c) {
      // Del centro a su sitio, girado: su +X va a (cos, −sin) y su +Z a (sin, cos), como cualquier giro.
      const cs = Math.cos(a), sn = Math.sin(a);
      const x = -c[0], z = -c[2];
      out.dx = c[0] + x * cs + z * sn;
      out.dz = c[2] - x * sn + z * cs;
    }
  } else {
    const L = d.length ?? 1;
    const a = (((d.angle ?? 0) * Math.PI) / 180) * Math.sin(TAU * f);
    const s = L * Math.sin(a);
    out.dx = s * Math.cos(yaw0);
    out.dz = -s * Math.sin(yaw0);
    out.dy = L * (1 - Math.cos(a));
    out.roll = a;
  }
  return out;
}

export interface GustDef {
  /** Cada cuánto sopla (s), cuánto dura (s) y en qué parte va a la hora 0 (0–1). */
  every: number;
  on: number;
  phase: number;
}
/** Lo que tarda una racha en coger fuerza y en perderla (s). */
export const GUST_RAMP_S = 0.5;

/** Cuánto sopla ahora un viento (0–1): siempre, o a rachas. */
export function gustAt(g: GustDef | undefined, ms: number): number {
  if (!g) return 1;
  const t = frac(ms / 1000 / g.every + g.phase) * g.every;
  if (t >= g.on) return 0;
  return Math.min(1, t / GUST_RAMP_S, (g.on - t) / GUST_RAMP_S);
}
/** Cuánto falta para la próxima racha (s); 0 si ya sopla. */
export function gustIn(g: GustDef, ms: number): number {
  const t = frac(ms / 1000 / g.every + g.phase) * g.every;
  return t < g.on ? 0 : g.every - t;
}
