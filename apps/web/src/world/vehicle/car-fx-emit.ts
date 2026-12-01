/**
 * Quién suelta qué (car-fx.ts): el coche propio, con lo que dice su física (dónde pisa cada rueda y
 * cuánto derrapa, los golpes y los roces de la chapa), y los de los demás, con lo que se ve de ellos
 * (cómo se mueven y su daño, que viaja en la pose). Lo mismo para los dos: el humo del motor tocado,
 * las chispas de la esquina que ha perdido la rueda y, cuando algo se rompe o se abolla, cristales y
 * chispas donde ha sido. Sin objetos nuevos por frame.
 */
import * as THREE from "three";
import { CAR } from "./car";
import { BROKE, WHEEL_LOST, ZONE_COUNT, ZONES, type Damage } from "./damage";
import { shards, skidAt, smoke, sparks } from "./car-fx";
import type { CarFx, CarState } from "./physics";

/** Lo que recuerda cada coche entre frames (por quién lo emite). */
export interface Emitter {
  key: string;
  /** Humo del motor y de cada rueda que se debe (se suelta una bocanada al llegar a 1). */
  engine: number;
  tyre: Float32Array;
  /** Lo que ya se había visto de su daño (para los cristales y las chispas de lo nuevo). */
  rev: number;
  broken: number;
  dent: Uint8Array;
  wheel: Uint8Array;
  /** Coches de los demás: dónde estaba y hacia dónde miraba en el frame anterior. */
  px: number;
  pz: number;
  yaw: number;
  has: boolean;
}

export function createEmitter(key: string): Emitter {
  return { key, engine: 0, tyre: new Float32Array(4), rev: -1, broken: 0, dent: new Uint8Array(ZONE_COUNT), wheel: new Uint8Array(4), px: 0, pz: 0, yaw: 0, has: false };
}

const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const keys = new Map<string, string[]>();
/** Las claves de las cuatro ruedas de un coche para sus marcas (hechas una vez). */
function wheelKeys(key: string): string[] {
  let k = keys.get(key);
  if (!k) keys.set(key, (k = [0, 1, 2, 3].map((i) => `${key}:${i}`)));
  return k;
}

/** Bocanadas por segundo del motor tocado (por nivel) y lo negro de su humo. */
const ENGINE_PUFFS = [0, 5, 10, 15];
const ENGINE_SHADE = [0, 0.05, 0.5, 0.92];
/** Bocanadas por segundo de una rueda que derrapa a tope. */
const TYRE_PUFFS = 16;

/** Un punto del coche (en sus ejes) → lugar. */
const at = (p: THREE.Vector3, q: THREE.Quaternion, x: number, y: number, z: number, out: THREE.Vector3) => out.set(x, y, z).applyQuaternion(q).add(p);

/**
 * Lo del daño, para cualquier coche (cada frame): humo del motor tocado, chispas donde falta una rueda
 * (si se mueve) y, si el daño ha cambiado desde el frame anterior, cristales donde se ha roto algo.
 * `news`: soltar también chispas donde se ha abollado (los de los demás; los del propio las suelta
 * su física donde ha sido el golpe de verdad).
 */
export function emitDamage(e: Emitter, dt: number, p: THREE.Vector3, q: THREE.Quaternion, vx: number, vy: number, vz: number, d: Damage, news: boolean) {
  const lvl = d.engine;
  if (lvl > 0) {
    e.engine += ENGINE_PUFFS[lvl]! * dt;
    while (e.engine >= 1) {
      e.engine -= 1;
      at(p, q, 0, 0.82, 1.75, _a);
      smoke(_a.x, _a.y, _a.z, vx, vy, vz, ENGINE_SHADE[lvl]!, 0.35 + 0.2 * lvl);
    }
  } else e.engine = 0;
  const speed = Math.hypot(vx, vz);
  for (let i = 0; i < 4; i++) {
    if (d.wheel[i]! < WHEEL_LOST || speed < 2) continue;
    const w = CAR.wheels[i]!;
    at(p, q, w.x, 0.08, w.z, _a);
    if (Math.random() < Math.min(1, speed / 12)) sparks(_a.x, _a.y, _a.z, -vx * 0.3, 0, -vz * 0.3, 1 + Math.floor(speed / 10));
  }
  if (d.rev === e.rev) return;
  e.rev = d.rev;
  const nb = d.broken & ~e.broken;
  if (nb) {
    // Cristales: de cada pieza que se acaba de romper, desde donde está.
    for (const [bit, x, y, z] of PIECES) {
      if (!(nb & bit)) continue;
      at(p, q, x, y, z, _a);
      shards(_a.x, _a.y, _a.z, vx, vy, vz, bit >= BROKE.front ? 14 : 7, p.y);
    }
  }
  if (news)
    for (let i = 0; i < ZONE_COUNT; i++) {
      const more = d.dent[i]! - e.dent[i]!;
      if (more <= 0) continue;
      const zn = ZONES[i]!;
      at(p, q, zn.x, zn.y, zn.z, _a);
      sparks(_a.x, _a.y, _a.z, vx, vy, vz, Math.min(14, 3 + more));
    }
  e.broken = d.broken;
  e.dent.set(d.dent);
  e.wheel.set(d.wheel);
}

/** Dónde está cada pieza que se rompe (ejes del coche). */
const PIECES: [number, number, number, number][] = [
  [BROKE.headL, 0.6, 0.65, 2.2],
  [BROKE.headR, -0.6, 0.65, 2.2],
  [BROKE.tailL, 0.5, 0.96, -1.57],
  [BROKE.tailR, -0.5, 0.96, -1.57],
  [BROKE.front, 0, 1.0, 1.3],
  [BROKE.rear, 0, 1.0, -1.2],
  [BROKE.left, 0.9, 0.95, 0.2],
  [BROKE.right, -0.9, 0.95, 0.2],
];

/** El coche propio: golpes y roces (chispas donde ha sido, de verdad) y sus ruedas (marcas y humo). */
export function emitOwn(e: Emitter, dt: number, fx: CarFx, st: CarState, q: THREE.Quaternion, vx: number, vy: number, vz: number, now: number) {
  for (let i = 0; i < fx.hits; i++) {
    const o = i * 5;
    const dv = fx.hit[o + 3]!;
    sparks(fx.hit[o]!, fx.hit[o + 1]!, fx.hit[o + 2]!, vx, vy, vz, Math.min(18, 4 + Math.round(dv)));
  }
  for (let i = 0; i < fx.sparks; i++) {
    const o = i * 4;
    const k = fx.spark[o + 3]!;
    if (Math.random() < 0.35 + k) sparks(fx.spark[o]!, fx.spark[o + 1]!, fx.spark[o + 2]!, vx * 0.6, 0.5, vz * 0.6, 1 + Math.round(k * 3));
  }
  // El eje de las ruedas (a lo ancho del coche), para el ancho de las marcas.
  _b.set(1, 0, 0).applyQuaternion(q);
  const ks = wheelKeys(e.key);
  for (let i = 0; i < 4; i++) {
    const k = st.skid[i]!;
    const gx = st.ground[i * 3]!, gy = st.ground[i * 3 + 1]!, gz = st.ground[i * 3 + 2]!;
    skidAt(ks[i]!, gx, gy, gz, _b.x, _b.z, k, now);
    tyreSmoke(e, i, dt, k, gx, gy, gz, vx, vz);
  }
}

function tyreSmoke(e: Emitter, i: number, dt: number, k: number, x: number, y: number, z: number, vx: number, vz: number) {
  if (k < 0.3) {
    e.tyre[i] = 0;
    return;
  }
  e.tyre[i] = e.tyre[i]! + TYRE_PUFFS * k * dt;
  while (e.tyre[i]! >= 1) {
    e.tyre[i] = e.tyre[i]! - 1;
    smoke(x, y + 0.15, z, vx * 0.5, 0.2, vz * 0.5, 0, 0.4 + 0.5 * k);
  }
}

/**
 * Un coche de otro: lo que derrapa sale de cómo se mueve (lo de lado de su velocidad y lo que gira
 * más de lo que avanza). `wheelY`: la altura de sus ruedas, si se sabe.
 */
export function emitRemote(e: Emitter, dt: number, p: THREE.Vector3, q: THREE.Quaternion, now: number): { vx: number; vz: number } {
  const yaw = Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x));
  let vx = 0, vz = 0;
  if (e.has && dt > 1e-4) {
    vx = (p.x - e.px) / dt;
    vz = (p.z - e.pz) / dt;
  }
  if (Math.hypot(vx, vz) > 70) vx = vz = 0; // un salto (ha vuelto a la pista): no es velocidad
  e.px = p.x;
  e.pz = p.z;
  e.yaw = yaw;
  e.has = true;
  _b.set(1, 0, 0).applyQuaternion(q);
  const side = Math.abs(vx * _b.x + vz * _b.z);
  const k = Math.max(0, Math.min(1, (side - 2.4) / 5));
  const ks = wheelKeys(e.key);
  for (let i = 0; i < 4; i++) {
    const w = CAR.wheels[i]!;
    at(p, q, w.x, 0, w.z, _a);
    skidAt(ks[i]!, _a.x, _a.y, _a.z, _b.x, _b.z, k, now);
    tyreSmoke(e, i, dt, k, _a.x, _a.y, _a.z, vx, vz);
  }
  _ret.vx = vx;
  _ret.vz = vz;
  return _ret;
}
const _ret = { vx: 0, vz: 0 };
