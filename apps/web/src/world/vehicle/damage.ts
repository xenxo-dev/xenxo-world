/**
 * El daño del coche, como en GTA VI: las abolladuras, la suspensión tocada y perder una rueda cambian
 * cómo acelera, frena y gira. Sin Three.js ni nada del navegador: lo usan la física (physics.ts, que
 * dice dónde y cuánto ha sido cada golpe), el dibujo (CarModel.tsx con dents.ts, y CarFx.tsx) y la
 * red (la pose lleva `car_damage`: §7 «Vehículos»); se prueba en Node (test/vehicle.mts).
 *
 * En ejes del coche (adelante +Z, izquierda +X, el origen en el suelo, como en car.ts):
 * - 14 zonas de chapa, cada una con su abolladura de 0 a `DENT_MAX` (`ZONES`, en este orden: delante
 *   izquierda, centro y derecha; detrás izquierda, centro y derecha; el costado izquierdo de delante
 *   a atrás; el derecho igual; y el techo, delante y detrás).
 * - Cada rueda (como CAR.wheels: delante izquierda, delante derecha, detrás izquierda, detrás derecha),
 *   de 0 (bien) a 3 (muy tocada: tira hacia su lado y agarra menos) y `WHEEL_LOST` (se ha soltado).
 * - Lo roto (`BROKE`: faros, pilotos y lunas) y el motor, de 0 (bien) a 3 (no anda).
 *
 * Se arregla todo de golpe: al sacar el coche otra vez, al entrar en la parrilla de una carrera, al
 * devolverlo a la pista y con la tecla R (parado: drive.ts).
 */
import type { CarDamage } from "@xenxo/protocol";
import { CAR } from "./car";

export interface Zone {
  /** Dónde se hunde (en la chapa) y hacia dónde (unitario, hacia dentro). */
  x: number;
  y: number;
  z: number;
  dx: number;
  dy: number;
  dz: number;
  /** Lo que abarca (m) y lo que se hunde con la abolladura a tope (m). */
  r: number;
  depth: number;
}

const K = 0.35, C = Math.sqrt(1 - K * K);
/** Las zonas (ver arriba). Las de delante y detrás, zonas de deformación: se hunden más. */
export const ZONES: readonly Zone[] = [
  { x: 0.72, y: 0.5, z: 2.15, dx: -K, dy: 0, dz: -C, r: 0.85, depth: 0.25 },
  { x: 0, y: 0.5, z: 2.42, dx: 0, dy: 0, dz: -1, r: 0.85, depth: 0.27 },
  { x: -0.72, y: 0.5, z: 2.15, dx: K, dy: 0, dz: -C, r: 0.85, depth: 0.25 },
  { x: 0.72, y: 0.55, z: -1.75, dx: -K, dy: 0, dz: C, r: 0.85, depth: 0.22 },
  { x: 0, y: 0.55, z: -1.94, dx: 0, dy: 0, dz: 1, r: 0.85, depth: 0.24 },
  { x: -0.72, y: 0.55, z: -1.75, dx: K, dy: 0, dz: C, r: 0.85, depth: 0.22 },
  { x: 1.08, y: 0.55, z: 1.45, dx: -1, dy: 0, dz: 0, r: 0.8, depth: 0.14 },
  { x: 1.12, y: 0.6, z: 0.2, dx: -1, dy: 0, dz: 0, r: 0.85, depth: 0.15 },
  { x: 1.08, y: 0.55, z: -1.2, dx: -1, dy: 0, dz: 0, r: 0.8, depth: 0.14 },
  { x: -1.08, y: 0.55, z: 1.45, dx: 1, dy: 0, dz: 0, r: 0.8, depth: 0.14 },
  { x: -1.12, y: 0.6, z: 0.2, dx: 1, dy: 0, dz: 0, r: 0.85, depth: 0.15 },
  { x: -1.08, y: 0.55, z: -1.2, dx: 1, dy: 0, dz: 0, r: 0.8, depth: 0.14 },
  { x: 0, y: 1.12, z: 0.6, dx: 0, dy: -1, dz: 0, r: 0.9, depth: 0.16 },
  { x: 0, y: 1.1, z: -0.7, dx: 0, dy: -1, dz: 0, r: 0.9, depth: 0.16 },
];
export const ZONE_COUNT = 14;
/** Índices con nombre (los que miran las reglas de lo roto y del motor). */
const FL = 0, FC = 1, FR = 2, RL = 3, RC = 4, RR = 5, LM = 7, RIGHT_M = 10, ROOF_F = 12, ROOF_B = 13;

export const DENT_MAX = 15;
export const WHEEL_LOST = 4;
export const ENGINE_DEAD = 3;
/** Lo roto: un bit por pieza (faros, pilotos y las lunas de delante, detrás y cada costado). */
export const BROKE = { headL: 1, headR: 2, tailL: 4, tailR: 8, front: 16, rear: 32, left: 64, right: 128 } as const;

/**
 * Un golpe cuenta desde que el coche pierde de golpe `DV_MIN` m/s (en un paso de la física) en ese
 * punto: rozar un quitamiedos o que te lleve un quitamiedos por el looping no abolla. Cada m/s de
 * más hunde `DENT_PER_MS` niveles la zona más cercana (y algo las de al lado).
 */
export const DV_MIN = 2.2;
const DENT_PER_MS = 1.1;
/** Por debajo de esta altura es el bajo del coche (tocar el suelo en un salto): ni abolla ni rompe. */
const UNDER_Y = 0.32;
/** Una rueda se tuerce con un golpe a menos de `WHEEL_REACH` m de ella (en planta) desde `WHEEL_DV` m/s. */
const WHEEL_REACH = 0.75;
const WHEEL_DV = 6;
const WHEEL_STEP_DV = 5;
/** Un golpe de frente así (m/s) para el motor de una vez. */
const ENGINE_KILL_DV = 27;

export interface Damage {
  dent: Uint8Array;
  wheel: Uint8Array;
  broken: number;
  engine: number;
  /** Sube con cada cambio: quien lo dibuja sabe cuándo rehacer lo suyo. */
  rev: number;
}

export function createDamage(): Damage {
  return { dent: new Uint8Array(ZONE_COUNT), wheel: new Uint8Array(4), broken: 0, engine: 0, rev: 0 };
}

export function clearDamage(d: Damage) {
  if (!isDamaged(d)) return;
  d.dent.fill(0);
  d.wheel.fill(0);
  d.broken = 0;
  d.engine = 0;
  d.rev++;
}

export function isDamaged(d: Damage): boolean {
  if (d.broken || d.engine) return true;
  for (let i = 0; i < ZONE_COUNT; i++) if (d.dent[i]) return true;
  for (let i = 0; i < 4; i++) if (d.wheel[i]) return true;
  return false;
}

/** Copia `from` en `to` (y avisa con su `rev` si ha cambiado algo). */
export function copyDamage(from: Damage, to: Damage) {
  let same = from.broken === to.broken && from.engine === to.engine;
  for (let i = 0; same && i < ZONE_COUNT; i++) same = from.dent[i] === to.dent[i];
  for (let i = 0; same && i < 4; i++) same = from.wheel[i] === to.wheel[i];
  if (same) return;
  to.dent.set(from.dent);
  to.wheel.set(from.wheel);
  to.broken = from.broken;
  to.engine = from.engine;
  to.rev++;
}

/** Lo que ha hecho un golpe (para los efectos: cristales, chispas, la rueda que sale rodando). */
export interface HitResult {
  /** Se ha abollado algo. */
  dented: boolean;
  /** Bits de `BROKE` que se acaban de romper. */
  broke: number;
  /** Se ha torcido (o soltado) alguna rueda. */
  bent: boolean;
  /** Rueda que se acaba de soltar (−1: ninguna). */
  lost: number;
  /** El motor ha empeorado. */
  engine: boolean;
}

const _hit: HitResult = { dented: false, broke: 0, bent: false, lost: -1, engine: false };
const near = (x: number, y: number, z: number, px: number, py: number, pz: number, r: number) => (x - px) ** 2 + (y - py) ** 2 + (z - pz) ** 2 < r * r;

/**
 * Un golpe en (x, y, z) (ejes del coche, en la chapa) en el que el coche pierde de golpe `dv` m/s.
 * Devuelve lo que ha cambiado (el mismo objeto cada vez: léelo antes del siguiente) o null si nada.
 */
export function hitCar(d: Damage, x: number, y: number, z: number, dv: number): HitResult | null {
  if (dv < DV_MIN || y < UNDER_Y) return null;
  const r = _hit;
  r.dented = false;
  r.broke = 0;
  r.bent = false;
  r.lost = -1;
  r.engine = false;
  const gain = (dv - DV_MIN) * DENT_PER_MS;
  // La zona más cercana se lleva todo; las de alrededor, según lo cerca que queden de su alcance.
  let best = -1, bestD = Infinity;
  for (let i = 0; i < ZONE_COUNT; i++) {
    const zn = ZONES[i]!;
    const dd = Math.hypot(x - zn.x, y - zn.y, z - zn.z);
    if (dd < bestD) {
      bestD = dd;
      best = i;
    }
  }
  if (best >= 0 && bestD < ZONES[best]!.r * 1.6) {
    for (let i = 0; i < ZONE_COUNT; i++) {
      const zn = ZONES[i]!;
      let w = 1;
      if (i !== best) {
        const q = ((x - zn.x) ** 2 + (y - zn.y) ** 2 + (z - zn.z) ** 2) / (zn.r * 1.3) ** 2;
        if (q >= 1) continue;
        w = (1 - q) * (1 - q) * 0.6;
      }
      const add = Math.round(gain * w);
      if (add <= 0) continue;
      const was = d.dent[i]!;
      const now = Math.min(DENT_MAX, was + add);
      if (now !== was) {
        d.dent[i] = now;
        r.dented = true;
      }
    }
  }
  // Las ruedas: un golpe fuerte junto a una la tuerce; muchos (o uno muy fuerte), la sueltan.
  if (dv >= WHEEL_DV) {
    for (let i = 0; i < 4; i++) {
      const w = CAR.wheels[i]!;
      if (d.wheel[i]! >= WHEEL_LOST || Math.hypot(x - w.x, z - w.z) > WHEEL_REACH || Math.abs(y - w.y) > 0.5) continue;
      const k = Math.min(WHEEL_LOST, d.wheel[i]! + 1 + Math.floor((dv - WHEEL_DV) / WHEEL_STEP_DV));
      d.wheel[i] = k;
      r.bent = true;
      if (k >= WHEEL_LOST) r.lost = i;
    }
  }
  // Lo que se rompe: con el golpe justo ahí, o con su zona muy hundida.
  const dn = d.dent;
  let b = d.broken;
  const hard = dv >= 4, glassy = dv >= 5;
  if ((hard && near(x, y, z, 0.6, 0.65, 2.2, 0.7)) || dn[FL]! >= 6) b |= BROKE.headL;
  if ((hard && near(x, y, z, -0.6, 0.65, 2.2, 0.7)) || dn[FR]! >= 6) b |= BROKE.headR;
  if ((hard && near(x, y, z, 0.5, 0.96, -1.57, 0.7)) || dn[RL]! >= 6) b |= BROKE.tailL;
  if ((hard && near(x, y, z, -0.5, 0.96, -1.57, 0.7)) || dn[RR]! >= 6) b |= BROKE.tailR;
  if ((glassy && near(x, y, z, 0, 1.0, 1.3, 0.65)) || dn[FC]! >= 10 || dn[ROOF_F]! >= 5) b |= BROKE.front;
  if ((glassy && near(x, y, z, 0, 1.0, -1.2, 0.65)) || dn[RC]! >= 10 || dn[ROOF_B]! >= 5) b |= BROKE.rear;
  if ((glassy && near(x, y, z, 0.9, 0.95, 0.2, 0.6)) || dn[LM]! >= 8) b |= BROKE.left;
  if ((glassy && near(x, y, z, -0.9, 0.95, 0.2, 0.6)) || dn[RIGHT_M]! >= 8) b |= BROKE.right;
  r.broke = b & ~d.broken;
  d.broken = b;
  // El motor (delante): de lo hundido que esté el morro, o de un golpe de frente muy fuerte.
  const front = dn[FL]! + dn[FC]! + dn[FR]!;
  let total = 0;
  for (let i = 0; i < ZONE_COUNT; i++) total += dn[i]!;
  let e = front >= 30 ? 3 : front >= 20 ? 2 : front >= 11 ? 1 : 0;
  if (total >= 90) e = Math.max(e, 2);
  if (dv >= ENGINE_KILL_DV && z > 1.2) e = ENGINE_DEAD;
  if (e > d.engine) {
    d.engine = e;
    r.engine = true;
  }
  if (!r.dented && !r.broke && !r.bent && !r.engine) return null;
  d.rev++;
  return r;
}

/** Cómo va el coche con su daño (lo usa la física en cada paso). */
export interface Handling {
  /** Fuerza del motor y velocidad punta, respecto a lo de siempre. */
  power: number;
  top: number;
  /** Por rueda: cuánto va torcida (rad; positivo, hacia la izquierda), cuánto agarra (×) y si está. */
  toe: Float32Array;
  grip: Float32Array;
  /** Bits de las ruedas que se han soltado. */
  lost: number;
}

export function createHandling(): Handling {
  return { power: 1, top: 1, toe: new Float32Array(4), grip: new Float32Array(4).fill(1), lost: 0 };
}

/** Lo que pide el daño `d` (en `out`, sin objetos nuevos). */
export function handlingOf(d: Damage, out: Handling): Handling {
  out.power = d.engine >= ENGINE_DEAD ? 0 : d.engine === 2 ? 0.7 : d.engine === 1 ? 0.95 : 1;
  out.top = d.engine === 2 ? 0.85 : 1;
  out.lost = 0;
  for (let i = 0; i < 4; i++) {
    const k = d.wheel[i]!;
    const w = CAR.wheels[i]!;
    if (k >= WHEEL_LOST) {
      out.lost |= 1 << i;
      out.toe[i] = 0;
      out.grip[i] = 0;
      continue;
    }
    // Una rueda torcida tira hacia su lado (delante, girando hacia él; detrás, al revés).
    const side = w.left ? 1 : -1;
    out.toe[i] = (w.front ? 0.012 : -0.008) * side * k;
    out.grip[i] = 1 - 0.07 * k;
  }
  return out;
}

/** Humo del motor: 0 nada, 1 un hilo blanco, 2 mucho y gris, 3 negro (no anda). */
export const smokeOf = (d: Damage) => d.engine;

/** Lo que viaja en la pose (`car_damage`, §7 «Vehículos»): lo mismo, en listas; nada si está como nuevo. */
export function toWire(d: Damage): CarDamage | undefined {
  if (!isDamaged(d)) return undefined;
  return { dent: Array.from(d.dent), wheel: Array.from(d.wheel), broken: d.broken, engine: d.engine };
}

/** La de la pose de otro (ya comprobada por el servidor) → `to` (sin pose: sin daño). */
export function fromWire(w: CarDamage | undefined, to: Damage) {
  if (!w) return clearDamage(to);
  let same = w.broken === to.broken && w.engine === to.engine;
  for (let i = 0; same && i < ZONE_COUNT; i++) same = (w.dent[i] ?? 0) === to.dent[i];
  for (let i = 0; same && i < 4; i++) same = (w.wheel[i] ?? 0) === to.wheel[i];
  if (same) return;
  for (let i = 0; i < ZONE_COUNT; i++) to.dent[i] = Math.max(0, Math.min(DENT_MAX, w.dent[i] ?? 0));
  for (let i = 0; i < 4; i++) to.wheel[i] = Math.max(0, Math.min(WHEEL_LOST, w.wheel[i] ?? 0));
  to.broken = w.broken & 255;
  to.engine = Math.max(0, Math.min(ENGINE_DEAD, w.engine));
  to.rev++;
}
