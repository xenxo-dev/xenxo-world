/**
 * Controlador del personaje en escritorio y móvil (en VR manda el casco).
 *
 * - Acelera y frena con suavidad (con poco control en el aire).
 * - Se desliza por las paredes en vez de pararse en seco.
 * - Sube escalones y bordillos (hasta STEP_UP) y baja escaleras pegado al suelo.
 * - Se puede caminar encima de cajas (bancos, bordes de fuente, muros bajos) llegando de un salto,
 *   y caerse de ellas; la cabeza choca con los techos.
 * - Salto con margen: vale pulsar un poco antes de tocar el suelo (buffer) o justo después de
 *   salir de un borde (coyote).
 * - Subpasos de 1/120 s: a cualquier tasa de frames no se atraviesan paredes finas.
 * - Rampas y pendientes de las mallas (collider@1.from_mesh): el suelo las sigue; las muy
 *   empinadas son pared. La gente de las ciudades no se atraviesa (collision.ts → npcs).
 * - Caída fuerte: al aterrizar de muy alto, un momento sin poder correr (`stun`).
 *
 * Sin objetos nuevos por frame: todo el estado vive en un objeto que se reutiliza.
 */
import { ceilingHeight, groundHeight, resolveCircle } from "./collision";

export const BODY_RADIUS = 0.32;
export const BODY_HEIGHT = 1.8;
/** Lo más alto que se sube andando, sin saltar (escalón, bordillo). */
export const STEP_UP = 0.45;
/** Lo que empieza más arriba que esto (sobre los pies) es techo, no pared. */
const WAIST = 1.35;
/** Lo más que se baja pegado al suelo (escaleras); más que esto y se cae. */
const STEP_DOWN = 0.35;
export const GRAVITY = 15;
export const JUMP_V = 5.2; // ≈ 0,9 m de salto
/** Rapidez con la que se alcanza la velocidad pedida (1/s): suelo, frenada y aire. */
const ACCEL = 11;
const BRAKE = 16;
const AIR = 2.2;
const COYOTE = 0.12; // s
const JUMP_BUFFER = 0.15; // s
const SUBSTEP = 1 / 120;
/** Caída máxima (no acelerar sin fin). */
const TERMINAL = 30;
/** A partir de esta velocidad de caída (≈ 1,9 m), el aterrizaje frena un momento. */
export const HARD_LANDING = 7.5;

export interface Body {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  grounded: boolean;
  /** Tiempo desde que dejó de pisar suelo (coyote). */
  airTime: number;
  /** Tiempo desde que se pidió saltar (buffer); Infinity si no hay salto pendiente. */
  jumpAge: number;
  /** El último salto se ha consumido (para no saltar dos veces con el mismo coyote). */
  jumped: boolean;
  /** Acaba de aterrizar con esta velocidad de caída (para la animación); 0 si no. */
  landed: number;
  /** Segundos que quedan del aterrizaje fuerte (se anda despacio). */
  stun: number;
  /** Altura del cuerpo (m): de pie BODY_HEIGHT; agachado o deslizándose, menos (world/parkour). */
  h: number;
  /** El cuerpo de quien juega: le hace algo lo que bota y lo que sopla (`surface`); a la gente de decorado, no. */
  own?: boolean;
  /** Cuánto manda en el aire (1/s) y sus márgenes para saltar (s), si no son los de siempre (la torre de Vertical). */
  air?: number;
  coyote?: number;
  buffer?: number;
}

/**
 * Lo que el lugar le hace al cuerpo de quien juega (world/gadgets/physics.ts): `land`, al tocar suelo a
 * `v` m/s (o al pisarlo andando, 0): la velocidad con la que sale botado, o 0 si se queda. `wind`: el
 * aire que sopla donde está (m/s), o null. Vacío donde no hay nada de eso.
 */
export const surface: {
  land: ((b: Body, v: number, ground: number) => number) | null;
  wind: ((b: Body) => { x: number; y: number; z: number } | null) | null;
  /**
   * Dentro de un chorro que sube, en el aire: pone la velocidad del cuerpo en este subpaso (h s, queriendo
   * ir a wantX, wantZ) y devuelve true; o false, y se vuela como siempre.
   */
  tube: ((b: Body, wantX: number, wantZ: number, h: number) => boolean) | null;
} = { land: null, wind: null, tube: null };
/** El viento de lado: cuánto arrastra en el suelo (parte de su velocidad), agachado, y cuánto empuja en el aire (1/s). */
const WIND_GROUND = 0.45;
const WIND_LOW = 0.1;
const WIND_AIR = 1.5;
/** Hacia arriba: lo que tarda en llevarse el cuerpo a su velocidad (1/s) y desde cuánto levanta del suelo (m/s). */
const WIND_LIFT = 3;
const WIND_OFF = 3;

export function createBody(x: number, y: number, z: number): Body {
  return { x, y, z, vx: 0, vy: 0, vz: 0, grounded: true, airTime: 0, jumpAge: Infinity, jumped: false, landed: 0, stun: 0, h: BODY_HEIGHT };
}

export function placeBody(b: Body, x: number, y: number, z: number) {
  b.x = x;
  b.y = y;
  b.z = z;
  b.vx = b.vy = b.vz = 0;
  b.grounded = true;
  b.airTime = 0;
  b.jumpAge = Infinity;
  b.jumped = false;
  b.stun = 0;
}

/** Pide un salto (se aplica en cuanto se pueda, dentro del margen). */
export function requestJump(b: Body) {
  b.jumpAge = 0;
}

/**
 * Por cuánto multiplicar lo que se pide con las teclas o el joystick (x: derecha, y: adelante) para
 * que no pase de 1: con el teclado, W+D pide (1, 1), que mide √2, y en diagonal se corría un 41 % más
 * (en una carrera con marcador, ventaja para quien lo supiera). El joystick ya viene dentro del círculo.
 */
export function moveScale(x: number, y: number): number {
  const len = Math.hypot(x, y);
  return len > 1 ? 1 / len : 1;
}

const _p = { x: 0, z: 0 };

/** Sale botado hacia arriba (`surface.land`): en el aire, y sin poder saltar otra vez hasta tocar suelo. */
function spring(b: Body, up: number) {
  b.vy = up;
  b.grounded = false;
  b.jumped = true;
  b.jumpAge = Infinity;
  b.airTime = Math.max(b.airTime, 0.2);
  b.landed = 0;
  b.stun = 0;
}

/** Opciones de un paso: `people` (chocar con la gente; los ciudadanos se empujan aparte) y el subpaso. */
export interface StepOptions {
  people?: boolean;
  substep?: number;
}
let people = true;

/**
 * Avanza el cuerpo `dt` segundos queriendo ir a (wantX, wantZ) m/s en el plano.
 * `bounds` limita el plano (el chunk), con un margen.
 */
export function stepBody(b: Body, wantX: number, wantZ: number, dt: number, min: number, max: number, o?: StepOptions) {
  b.landed = 0;
  // Un reloj que no avanza (o que va hacia atrás) no mueve nada: con h ≤ 0 todo se volvería NaN.
  if (!(dt > 0)) return;
  const total = Math.min(dt, 0.1);
  const n = Math.max(1, Math.ceil(total / (o?.substep ?? SUBSTEP)));
  const h = total / n;
  people = o?.people ?? true;
  for (let i = 0; i < n; i++) substep(b, wantX, wantZ, h, min, max);
  people = true;
}

function substep(b: Body, wantX: number, wantZ: number, h: number, min: number, max: number) {
  if (b.stun > 0) {
    b.stun -= h;
    wantX *= 0.3;
    wantZ *= 0.3;
  }
  const wind = b.own && surface.wind ? surface.wind(b) : null;
  if (wind && wind.y > WIND_OFF && b.grounded) {
    // Un chorro de aire hacia arriba: levanta los pies del suelo.
    b.grounded = false;
    b.jumped = true;
    b.vy = Math.max(b.vy, 1.5);
  }
  if (wind && b.grounded) {
    const g = b.h < 1.3 ? WIND_LOW : WIND_GROUND;
    wantX += wind.x * g;
    wantZ += wind.z * g;
  }
  const tube = wind !== null && wind.y > 0 && !b.grounded && surface.tube !== null && surface.tube(b, wantX, wantZ, h);
  if (!tube) {
    // Horizontal: acercarse a la velocidad pedida (más rápido al frenar; poco en el aire).
    const wanting = wantX * wantX + wantZ * wantZ > 1e-4;
    const k = b.grounded ? (wanting ? ACCEL : BRAKE) : (b.air ?? AIR);
    const a = Math.min(1, k * h);
    b.vx += (wantX - b.vx) * a;
    b.vz += (wantZ - b.vz) * a;
    if (wind && !b.grounded) {
      b.vx += wind.x * WIND_AIR * h;
      b.vz += wind.z * WIND_AIR * h;
    }
  }

  const px = b.x;
  const pz = b.z;
  _p.x = b.x + b.vx * h;
  _p.z = b.z + b.vz * h;
  // Lo que queda por debajo de un paso no frena: se sube. Lo que empieza por encima de la cintura
  // es techo (lo frena el salto, abajo), no pared: así un dintel o un techo bajo no te escupe a un lado.
  // Agachado (b.h menor), lo que empieza por encima de la cabeza tampoco es pared: se pasa por debajo.
  resolveCircle(_p, BODY_RADIUS, b.y + STEP_UP, b.y + Math.min(WAIST, b.h - 0.1), people);
  _p.x = Math.min(max, Math.max(min, _p.x));
  _p.z = Math.min(max, Math.max(min, _p.z));
  b.x = _p.x;
  b.z = _p.z;
  // Contra una pared, la velocidad que no se pudo usar se pierde (desliza en vez de empujar). Un
  // empujón de la colisión nunca da más velocidad de la que se llevaba.
  const before = Math.hypot(b.vx, b.vz);
  b.vx = (b.x - px) / h;
  b.vz = (b.z - pz) / h;
  const after = Math.hypot(b.vx, b.vz);
  if (after > before && after > 1e-6) {
    b.vx *= before / after;
    b.vz *= before / after;
  }

  // Salto: pedido hace poco y pisando suelo (o recién salido de un borde).
  b.jumpAge += h;
  if (b.jumpAge <= (b.buffer ?? JUMP_BUFFER) && !b.jumped && (b.grounded || b.airTime <= (b.coyote ?? COYOTE))) {
    b.vy = JUMP_V;
    b.grounded = false;
    b.jumped = true;
    b.jumpAge = Infinity;
  }

  // Vertical
  const ground = groundHeight(b.x, b.z, BODY_RADIUS * 0.75, b.y + STEP_UP);
  if (b.grounded) {
    if (ground >= b.y - STEP_DOWN) {
      // Pegado al suelo: sube escalones y baja escaleras.
      b.y = ground;
      b.vy = 0;
      const up = b.own && surface.land ? surface.land(b, 0, ground) : 0;
      if (up > 0) spring(b, up);
    } else {
      b.grounded = false; // se acabó el suelo: a caer
      b.vy = 0;
    }
  }
  if (!b.grounded) {
    b.airTime += h;
    if (tube) {
      // La lleva el chorro.
    } else if (wind && wind.y > 0) b.vy += (wind.y - b.vy) * Math.min(1, WIND_LIFT * h);
    else b.vy = Math.max(-TERMINAL, b.vy - GRAVITY * h);
    b.y += b.vy * h;
    if (b.vy > 0) {
      const ceil = ceilingHeight(b.x, b.z, BODY_RADIUS * 0.75, b.y + b.h - b.vy * h - 0.01);
      if (b.y + b.h > ceil) {
        b.y = ceil - b.h;
        b.vy = 0;
      }
    }
    if (b.vy <= 0 && b.y <= ground) {
      const up = b.own && surface.land ? surface.land(b, -b.vy, ground) : 0;
      if (up > 0) {
        b.y = ground;
        spring(b, up);
      } else {
        b.landed = -b.vy;
        if (-b.vy > HARD_LANDING) b.stun = Math.min(0.45, 0.15 + (-b.vy - HARD_LANDING) * 0.04);
        b.y = ground;
        b.vy = 0;
        b.grounded = true;
      }
    }
  }
  if (b.grounded) {
    b.airTime = 0;
    b.jumped = false;
  }
}
