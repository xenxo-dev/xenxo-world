/**
 * Un traspié de verdad (lo que en GTA hace Euphoria): quien recibe un golpe o un empujón que no lo
 * tira no se desliza por el suelo con los pies quietos. Gira algo el cuerpo hacia el empujón, da los
 * pasos que hacen falta (de espaldas si le empujan de frente o de lado, hacia delante si es por
 * detrás), abre los brazos para no perder el equilibrio (en molinete, cada uno a su ritmo) y, si hay
 * algo sólido a mano hacia donde va, se apoya en ello con una mano y se para antes.
 *
 * Lo usan el propio jugador (selfPeople.ts: su cuerpo da los pasos), quien se ve desde fuera
 * (remotePeople.ts: los brazos; los pasos los trae su pose) y la gente de decorado (knock.ts). Lo
 * recorrido sale de una curva (no de sumar velocidades): lo mismo a cualquier tasa de imágenes. Sin
 * Three.js de escena ni objetos nuevos por frame; se prueba en Node (test/gestures.mts).
 */
import { probeWall, wallHit } from "../collision";
import { BODY_RADIUS } from "../locomotion";
import type { BodySize, PersonFx, Target } from "./rig";

export interface Stagger {
  on: boolean;
  /** Segundos desde el golpe y lo que dura. */
  t: number;
  dur: number;
  /** Hacia dónde le empujan (unitario, mundo) y con qué velocidad al empezar (m/s). */
  dx: number;
  dz: number;
  push: number;
  /** Los pasos: −1 de espaldas, 1 hacia delante. */
  dir: number;
  /** Lo que gira el cuerpo en todo el traspié (rad, en la primera mitad). */
  turn: number;
  /** Lo más que puede recorrer (m: hasta la pared, si la hay) y lo recorrido. */
  room: number;
  went: number;
  /** Con qué mano se apoya en la pared (0 izquierda, 1 derecha; −1, en ninguna), dónde y su normal (hacia quien se apoya). */
  hand: number;
  wx: number;
  wy: number;
  wz: number;
  nx: number;
  nz: number;
  /** Para que cada molinete vaya a su aire. */
  seed: number;
}

export const createStagger = (): Stagger => ({ on: false, t: 0, dur: 0, dx: 0, dz: 1, push: 0, dir: -1, turn: 0, room: 0, went: 0, hand: -1, wx: 0, wy: 0, wz: 0, nx: 0, nz: 0, seed: 0 });

/** Lo que dura un traspié (s). */
export const STAGGER_DUR = 0.8;
/** Lo que tardan los brazos en abrirse y en recogerse (s). */
const ARMS_IN = 0.12;
const ARMS_OUT = 0.3;
/** Hasta dónde mira si hay algo sólido hacia donde va (m, además de lo que va a recorrer) y lo que deja hasta ello. */
const WALL_LOOK = 0.9;
const WALL_GAP = 0.3;
/** Lo más que gira el cuerpo hacia el empujón (rad) y qué parte de lo que le falta. */
const TURN_MAX = 0.9;
const TURN_PART = 0.65;
/** El molinete de los brazos (rad/s). */
const WHIRL = 9;

/** Lo que recorre un traspié que empieza a `push` m/s (m): la velocidad cae como (1 − t/dur)^1,5. */
export const staggerReach = (push: number, dur = STAGGER_DUR) => (push * dur) / 2.5;
/** Lo recorrido hasta `t` (m). */
const covered = (s: Stagger, t: number) => staggerReach(s.push, s.dur) * (1 - (1 - Math.min(1, t / s.dur)) ** 2.5);

const smooth = (k: number) => k * k * (3 - 2 * k);
const ramp = (a: number, b: number, v: number) => smooth(Math.max(0, Math.min(1, (v - a) / (b - a))));

/**
 * Empieza un traspié: empujado hacia (`dx`, `dz`) a `push` m/s, mirando hacia `yaw` (delante es
 * (−sen, −cos)), con los pies en (`x`, `y`, `z`) y el pecho a `chest` m de ellos.
 */
export function startStagger(s: Stagger, dx: number, dz: number, push: number, yaw: number, x: number, y: number, z: number, chest = 1.3) {
  const l = Math.hypot(dx, dz) || 1;
  dx /= l;
  dz /= l;
  s.on = true;
  s.t = 0;
  s.dur = STAGGER_DUR;
  s.dx = dx;
  s.dz = dz;
  s.push = Math.max(0, push);
  s.went = 0;
  s.seed = (s.seed + 2.39996) % 6.2832;
  // Por detrás, hacia delante; de frente o de lado, de espaldas (de lado no se cruzan los pies).
  const along = -dx * Math.sin(yaw) - dz * Math.cos(yaw);
  s.dir = along > 0.35 ? 1 : -1;
  // El cuerpo gira para dar los pasos en la dirección del empujón (de espaldas a él, o de cara).
  const want = s.dir > 0 ? Math.atan2(-dx, -dz) : Math.atan2(dx, dz);
  let d = want - yaw;
  d = Math.atan2(Math.sin(d), Math.cos(d));
  s.turn = Math.max(-TURN_MAX, Math.min(TURN_MAX, d * TURN_PART));
  // ¿Algo sólido hacia donde va? Se para antes y se apoya en ello con la mano de ese lado.
  const reach = staggerReach(s.push, s.dur);
  s.room = reach;
  s.hand = -1;
  if (s.push > 0 && probeWall(x, y + chest, z, dx, dz, reach + BODY_RADIUS + WALL_LOOK)) {
    const at = wallHit.d;
    s.room = Math.max(0, Math.min(reach, at - BODY_RADIUS - WALL_GAP));
    const yaw2 = yaw + s.turn;
    const rx = Math.cos(yaw2), rz = -Math.sin(yaw2);
    // La mano del lado de la pared (ya girado); si queda justo detrás, la derecha.
    s.hand = dx * rx + dz * rz < -0.15 ? 0 : 1;
    const off = s.hand ? 0.22 : -0.22;
    s.wx = x + dx * at + rx * off;
    s.wy = y + chest;
    s.wz = z + dz * at + rz * off;
    s.nx = wallHit.nx;
    s.nz = wallHit.nz;
  }
}

/** Lo de este paso (objeto reutilizado): velocidad (m/s, mundo), pasos (m/s con signo: hacia atrás, negativa), giro (rad) y brazos (0–1). */
export const staggerOut = { vx: 0, vz: 0, legs: 0, turn: 0, arms: 0 };

/** Un paso del traspié (`dt` s). Devuelve null si no hay ninguno en marcha. */
export function stepStagger(s: Stagger, dt: number): typeof staggerOut | null {
  if (!s.on) return null;
  const o = staggerOut;
  const t0 = s.t;
  s.t = Math.min(s.dur, s.t + dt);
  const to = Math.min(covered(s, s.t), s.room);
  const step = Math.max(0, to - s.went);
  s.went += step;
  const v = dt > 1e-6 ? step / dt : 0;
  o.vx = s.dx * v;
  o.vz = s.dz * v;
  o.legs = s.dir * v;
  const g = (t: number) => s.turn * smooth(Math.min(1, t / (s.dur * 0.5)));
  o.turn = g(s.t) - g(t0);
  o.arms = ramp(0, ARMS_IN, s.t) * (1 - ramp(s.dur - ARMS_OUT, s.dur, s.t));
  if (s.t >= s.dur) s.on = false;
  return o;
}

/** Corta el traspié (otro golpe, una caída): los brazos, sueltos. */
export function stopStagger(s: Stagger, fx: PersonFx | null) {
  s.on = false;
  if (fx) fx.reachL.w = fx.reachR.w = 0;
}

/**
 * Los brazos de un traspié, con peso `w`: abiertos hacia los lados, algo arriba y por delante, en
 * molinete; la de la pared, si hay una a su alcance, apoyada en ella con la palma (y los dedos hacia
 * arriba). `x, y, z`: los pies; `yaw`, hacia dónde mira; `size`, lo que mide (sin él, uno de
 * referencia).
 */
export function staggerArms(s: Stagger, fx: PersonFx, x: number, y: number, z: number, yaw: number, size: BodySize | null, w: number) {
  const sh = size?.shoulder ?? 1.38, arm = size?.arm ?? 0.55, half = size?.width ?? 0.18;
  const fx0 = -Math.sin(yaw), fz0 = -Math.cos(yaw);
  const rx = Math.cos(yaw), rz = -Math.sin(yaw);
  for (let k = 0; k < 2; k++) {
    const t: Target = k ? fx.reachR : fx.reachL;
    const side = k ? 1 : -1;
    const shx = x + rx * half * side, shy = y + sh, shz = z + rz * half * side;
    if (s.hand === k) {
      // ¿Llega ya a la pared? Entonces, apoyada en ella.
      const d = Math.hypot(s.wx - shx, s.wy - shy, s.wz - shz);
      const reach = 1 - ramp(arm * 0.95, arm * 1.25, d);
      if (reach > 0.01) {
        t.x = s.wx + s.nx * 0.02;
        t.y = s.wy;
        t.z = s.wz + s.nz * 0.02;
        t.w = Math.max(w, reach * (s.on ? 1 : 0.5));
        t.px = t.pz = 0;
        t.py = -1;
        t.palm = 1;
        t.shape = "flat";
        t.nx = -s.nx;
        t.ny = 0;
        t.nz = -s.nz;
        t.ux = 0;
        t.uy = 1;
        t.uz = 0;
        continue;
      }
    }
    // Abierto, en molinete: cada brazo a su ritmo.
    const a = s.t * WHIRL + s.seed + k * 2.1;
    const out = 0.82, up = 0.3 + 0.22 * Math.sin(a), fwd = 0.2 + 0.18 * Math.cos(a);
    const l = Math.hypot(out, up, fwd);
    const ex = (out * side) / l, ey = up / l, ez = fwd / l;
    t.x = shx + (rx * ex + fx0 * ez) * arm * 0.95;
    t.y = shy + ey * arm * 0.95;
    t.z = shz + (rz * ex + fz0 * ez) * arm * 0.95;
    t.w = w;
    // El codo, hacia abajo y algo atrás.
    t.px = -fx0 * 0.3;
    t.py = -1;
    t.pz = -fz0 * 0.3;
    t.palm = 0;
    t.shape = "open";
  }
}
