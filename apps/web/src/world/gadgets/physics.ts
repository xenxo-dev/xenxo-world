/**
 * Lo que se mueve, bota o empuja en un lugar (docs/PROTOCOL.md §9 undecies), sobre el cuerpo de quien
 * juega: camas elásticas (`bounce@1`), aire (`wind@1`), lo que lleva encima a quien lo pisa y los
 * péndulos que dan (`mover@1`), lo que se cae al pisarlo (`crumble@1`) y las torres que se suben
 * (`climb@1`, que además ponen el parkour en modo fluido). Las tirolinas, en lines.ts.
 *
 * Todo sale de la hora del servidor (`moverAt`, `gustAt`), así que cada cliente lo lleva por su cuenta y
 * todos ven lo mismo a la vez. En cada frame: `gadgetsBefore` (mueve las cajas que se mueven y, con
 * ellas, a quien va encima o cuelga de ellas), el paso del cuerpo (que pregunta por `surface.land` y
 * `surface.wind`) y `gadgetsAfter` (golpes, lo que se cae y lo que se ha hecho).
 *
 * Sin objetos nuevos por frame, sin Three.js y sin nada del navegador: se prueba en Node
 * (test/climb.mts).
 */
import { BounceV1, ClimbV1, ColliderV1, CrumbleV1, gustAt, moverAt, moverRest, MoverV1, TransformV1, WindV1, type Entity, type GustDef, type MoverAt, type MoverDef } from "@xenxo/protocol";
import { world } from "../../net/world-store";
import { movingBoxes, setSolidGone, tickMovers, type MovingBox } from "../collision";
import { BODY_RADIUS, GRAVITY, surface, type Body } from "../locomotion";
import type { Parkour } from "../parkour/moves";
import { linePoint } from "./lines";

/** A qué suena un bote (`bounce@1.sound`). */
export type BounceSound = NonNullable<import("zod").infer<typeof BounceV1>["sound"]>;

/** La hora con la que se mueve todo (ms, la del servidor). Las pruebas ponen la suya. */
export const gadgetClock = { now: () => world.serverNow() };

/* ------------------------------------------------------------------ */
/* Lo que hay en el lugar                                              */
/* ------------------------------------------------------------------ */

/** Un rectángulo en planta con su giro: dónde está algo que se pisa. */
interface Spot {
  id: string;
  x: number;
  y: number;
  z: number;
  c: number;
  s: number;
  hx: number;
  hz: number;
}
interface Pad extends Spot {
  up: number;
  keep: number;
  px: number;
  pz: number;
  sound: BounceSound | undefined;
}
interface Air extends Spot {
  hy: number;
  vx: number;
  vy: number;
  vz: number;
  gust: GustDef | undefined;
}
interface Loose extends Spot {
  after: number;
  back: number;
  /** Cuándo se pisó y cuándo se cayó (ms del reloj de los cacharros), o 0. */
  at: number;
  fell: number;
}
interface Bob {
  id: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
  def: MoverDef;
  hit: number;
}
export interface Climb {
  id: string;
  /** El nombre de la torre en su dueño (`climb@1.id`). */
  key: string;
  owner: string;
  x: number;
  y: number;
  z: number;
  radius: number;
  height: number;
  stages: ClimbV1["stages"];
}
type ClimbV1 = import("zod").infer<typeof ClimbV1>;

let pads: Pad[] = [];
let airs: Air[] = [];
let loose: Loose[] = [];
let bobs: Bob[] = [];
let climbs: Climb[] = [];
let hasMovers = false;
let seen = -1;
let seenPlace = "";

function yawOf(r: readonly number[]) {
  const [qx = 0, qy = 0, qz = 0, qw = 1] = r;
  return Math.atan2(2 * (qw * qy + qx * qz), 1 - 2 * (qy * qy + qx * qx));
}

function spotOf(e: Entity): Spot | null {
  const t = TransformV1.safeParse(e.components["transform@1"]);
  if (!t.success) return null;
  const [ox, oz] = world.offsetOf(e.chunk_id);
  const yaw = yawOf(t.data.r);
  return { id: e.entity_id, x: t.data.p[0] + ox, y: t.data.p[1], z: t.data.p[2] + oz, c: Math.cos(yaw), s: Math.sin(yaw), hx: 0, hz: 0 };
}

function refresh() {
  const v = world.getEntitiesVersion();
  if (v === seen && seenPlace === world.chunkId) return;
  if (seenPlace !== world.chunkId) for (const l of loose) if (l.fell) setSolidGone(l.id, false);
  const old = new Map(seenPlace === world.chunkId ? loose.map((l) => [l.id, l]) : []);
  seen = v;
  seenPlace = world.chunkId;
  pads = [];
  airs = [];
  loose = [];
  bobs = [];
  climbs = [];
  hasMovers = false;
  for (const e of world.entities.values()) {
    const c = e.components;
    if (c["bounce@1"] !== undefined) {
      const b = BounceV1.safeParse(c["bounce@1"]);
      const s = spotOf(e);
      if (b.success && s) pads.push({ ...s, hx: b.data.half[0], hz: b.data.half[1], up: b.data.up, keep: b.data.keep, px: b.data.push?.[0] ?? 0, pz: b.data.push?.[1] ?? 0, sound: b.data.sound });
    }
    if (c["wind@1"] !== undefined) {
      const w = WindV1.safeParse(c["wind@1"]);
      const s = spotOf(e);
      if (w.success && s) airs.push({ ...s, hx: w.data.half[0], hy: w.data.half[1], hz: w.data.half[2], vx: w.data.v[0], vy: w.data.v[1], vz: w.data.v[2], gust: w.data.gust });
    }
    if (c["crumble@1"] !== undefined) {
      const k = CrumbleV1.safeParse(c["crumble@1"]);
      const col = ColliderV1.safeParse(c["collider@1"]);
      const s = spotOf(e);
      if (k.success && col.success && s) {
        const was = old.get(e.entity_id);
        const [hx, hy, hz] = col.data.half_extents;
        loose.push({ ...s, y: s.y + hy, hx, hz, after: k.data.after, back: k.data.back, at: was?.at ?? 0, fell: was?.fell ?? 0 });
      }
    }
    if (c["mover@1"] !== undefined) {
      hasMovers = true;
      const m = MoverV1.safeParse(c["mover@1"]);
      const t = TransformV1.safeParse(c["transform@1"]);
      const s = spotOf(e);
      if (m.success && t.success && s && m.data.kind === "swing" && m.data.hit) bobs.push({ id: e.entity_id, x: s.x, y: s.y, z: s.z, yaw: yawOf(t.data.r), def: m.data as MoverDef, hit: m.data.hit });
    }
    if (c["climb@1"] !== undefined) {
      const k = ClimbV1.safeParse(c["climb@1"]);
      const s = spotOf(e);
      if (k.success && s) climbs.push({ id: e.entity_id, key: k.data.id, owner: e.owner, x: s.x, y: s.y, z: s.z, radius: k.data.radius, height: k.data.height, stages: k.data.stages });
    }
  }
  surface.land = pads.length ? landOn : null;
  surface.wind = airs.length || push.until > 0 ? windOn : null;
  surface.tube = airs.length ? tubeStep : null;
}

/** ¿Está (x, z) en ese sitio, con un margen `m`? */
function over(p: Spot, x: number, z: number, m: number) {
  const dx = x - p.x, dz = z - p.z;
  return Math.abs(dx * p.c - dz * p.s) <= p.hx + m && Math.abs(dx * p.s + dz * p.c) <= p.hz + m;
}

/** Las torres del lugar (`climb@1`). */
export function climbsHere(): readonly Climb[] {
  refresh();
  return climbs;
}
/** La torre en la que está (en su cilindro, a cualquier altura), o null. */
export function climbAt(x: number, y: number, z: number): Climb | null {
  refresh();
  for (const k of climbs) {
    const dx = x - k.x, dz = z - k.z;
    if (dx * dx + dz * dz <= k.radius * k.radius && y >= k.y - 3 && y <= k.y + k.height + 20) return k;
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Lo que ha pasado (lo leen los dibujos, los sonidos y el HUD)         */
/* ------------------------------------------------------------------ */

export const gadgetFx = {
  /** Un bote: cuántos van, dónde, con cuánta fuerza (m/s) y en qué entidad. */
  bounce: { n: 0, x: 0, y: 0, z: 0, up: 0, id: "", sound: undefined as BounceSound | undefined },
  /** Un golpe de un péndulo. */
  hit: { n: 0, x: 0, y: 0, z: 0 },
  /** Algo que empieza a ceder, se ha caído o ha vuelto, y dónde. */
  crumble: { n: 0, id: "", what: "shake" as "shake" | "fall" | "back", x: 0, y: 0, z: 0 },
  /** Lo último que ha hecho con las manos o los pies: agarrarse (o trepar), rebotar en una pared, correr por ella o deslizarse. */
  touch: { n: 0, kind: "grab" as "grab" | "kick" | "wall" | "slide" },
  /** Colgado de una tirolina: dónde están las manos (en el cable), hacia dónde va (unidad, en planta) y a qué velocidad (m/s; 0: en ninguna). */
  zip: { v: 0, x: 0, y: 0, z: 0, fx: 0, fz: 1 },
  /** Cuánto sopla de lado donde está quien juega (m/s), si levanta y a cuánto va por el aire (m/s, para el viento en los oídos). */
  wind: 0,
  lift: false,
  air: 0,
  vx: 0,
  vy: 0,
  vz: 0,
};

let _move = "none";
let _kicks = 0;
/** Lo que se oye de moverse: de qué movimiento a cuál ha pasado. */
function touches(b: Body, pk: Parkour) {
  const f = gadgetFx.touch;
  if (pk.kicks > _kicks) {
    f.n++;
    f.kind = "kick";
  } else if (pk.move !== _move) {
    const k = pk.move === "hang" || pk.move === "climb" || pk.move === "mantle" || pk.move === "vault" ? "grab" : pk.move === "wallrun" || pk.move === "wallup" ? "wall" : pk.move === "slide" ? "slide" : null;
    if (k && !(pk.move === "climb" && _move === "hang")) {
      f.n++;
      f.kind = k;
    }
  }
  _kicks = pk.kicks;
  _move = pk.move;
  const z = gadgetFx.zip;
  const l = pk.move === "zip" ? pk.zip : null;
  z.v = l ? pk.zv : 0;
  if (l) {
    linePoint(l, pk.zs, z);
    z.fx = l.fx;
    z.fz = l.fz;
  }
  const g = gadgetFx;
  // De la tirolina no baja con `vy`, sino con el cable.
  g.vx = b.vx;
  g.vz = b.vz;
  g.vy = l ? l.dy * pk.zv : b.vy;
  g.air = b.grounded ? 0 : Math.hypot(g.vx, g.vy, g.vz);
}

/* ------------------------------------------------------------------ */
/* Botar y soplar (los pide world/locomotion.ts en cada paso)           */
/* ------------------------------------------------------------------ */

/** Menos que esto (m/s) no se nota: un colchón deja de botar. */
const KEEP_MIN = 2.6;
/** Con el salto pedido justo al caer, bota un poco más. */
const TIMED = 1.1;
const TIMED_S = 0.2;

function landOn(b: Body, v: number, ground: number): number {
  for (const p of pads) {
    if (Math.abs(ground - p.y) > 0.3 || !over(p, b.x, b.z, 0.1)) continue;
    const back = v * p.keep;
    let up = Math.max(p.up, back >= KEEP_MIN ? back : 0);
    if (up <= 0) return 0;
    if (b.jumpAge <= TIMED_S) up *= TIMED;
    b.vx += p.px;
    b.vz += p.pz;
    const f = gadgetFx.bounce;
    f.n++;
    f.x = b.x;
    f.y = ground;
    f.z = b.z;
    f.up = up;
    f.id = p.id;
    f.sound = p.sound;
    return up;
  }
  return 0;
}

/** Una racha que le han echado a quien juega (las trastadas): hacia dónde (m/s) y hasta cuándo (ms). */
export const push = { x: 0, y: 0, z: 0, until: 0 };

/* --- Un chorro que sube (el vapor, los ventiladores): lleva a quien entra en él --- */

/** Lo que se manda dentro (parte de lo que se pide, y a qué ritmo, 1/s) y cuánto tira hacia su centro a quien no pide nada (1/s y m/s). */
const TUBE_WANT = 0.4;
const TUBE_AIR = 9;
const TUBE_IN = 3;
const TUBE_IN_MAX = 2.5;
/** Hasta dónde se llega de lado (m antes del borde) y lo alto que se queda flotando, por debajo de lo más alto (m). */
const TUBE_EDGE = 0.35;
const TUBE_FLOAT = 0.3;
/** Desde cuánto por debajo de lo alto (m) se sale lanzado al empujar hacia un lado, y con qué velocidad (m/s: de lado como poco y hacia arriba). */
const TUBE_TOP = 1.5;
const TUBE_OUT = 6.4;
const TUBE_UP = 6.5;
/** Cuánto hay que empujar (s): quien suelta y empuja, ya; quien no ha soltado desde que entró, algo más (que le dé tiempo a mirar). */
const TUBE_PUSH = 0.08;
const TUBE_HELD = 0.45;
/** Recién lanzado, el chorro no lo vuelve a coger (ms). */
const TUBE_FREE_MS = 700;
/** Desde qué velocidad hacia arriba (m/s) es un chorro que lleva. */
const JET_MIN = 4;
let jet: Air | null = null;
const tube = { id: "", fresh: false, push: 0, y: 0, freeUntil: 0 };

/**
 * Dentro de uno, en el aire. Entrando a la carrera se salía por el otro lado antes de haber subido un metro (en
 * el aire se frena poco y miden dos y medio): aquí se frena en seco, sin tocar nada se va al centro, por los
 * lados no se sale hasta arriba y arriba se flota. Al empujar hacia un lado, sale lanzado hacia allí.
 */
function tubeStep(b: Body, wantX: number, wantZ: number, h: number): boolean {
  const a = jet;
  if (nowMs < tube.freeUntil) {
    // Ya lanzado: vuela como si no hubiera chorro.
    b.vx += (wantX - b.vx) * Math.min(1, (b.air ?? 2) * h);
    b.vz += (wantZ - b.vz) * Math.min(1, (b.air ?? 2) * h);
    b.vy -= GRAVITY * h;
    return true;
  }
  if (!a) return false;
  if (tube.id !== a.id || Math.abs(b.y - tube.y) > 3) {
    tube.id = a.id;
    tube.fresh = false;
    tube.push = 0;
  }
  tube.y = b.y;
  const want = Math.hypot(wantX, wantZ);
  const top = a.y + a.hy;
  if (want < 1) tube.fresh = true;
  if (want > 2 && b.y > top - TUBE_TOP) {
    tube.push += h;
    if (tube.push >= (tube.fresh ? TUBE_PUSH : TUBE_HELD)) {
      const v = Math.max(want, TUBE_OUT);
      b.vx = (wantX / want) * v;
      b.vz = (wantZ / want) * v;
      b.vy = Math.max(b.vy, TUBE_UP);
      tube.freeUntil = nowMs + TUBE_FREE_MS;
      tube.id = "";
      return true;
    }
  } else tube.push = 0;
  // De lado, en sus ejes: lo que se pide a medias o, sin pedir nada, al centro; en los bordes, hacia dentro.
  const dx = b.x - a.x, dz = b.z - a.z;
  const lx = dx * a.c - dz * a.s, lz = dx * a.s + dz * a.c;
  const wx = want > 1 ? (wantX * a.c - wantZ * a.s) * TUBE_WANT : Math.max(-TUBE_IN_MAX, Math.min(TUBE_IN_MAX, -lx * TUBE_IN));
  const wz = want > 1 ? (wantX * a.s + wantZ * a.c) * TUBE_WANT : Math.max(-TUBE_IN_MAX, Math.min(TUBE_IN_MAX, -lz * TUBE_IN));
  let vx = b.vx * a.c - b.vz * a.s, vz = b.vx * a.s + b.vz * a.c;
  const k = Math.min(1, TUBE_AIR * h);
  vx += (wx - vx) * k;
  vz += (wz - vz) * k;
  const ex = Math.max(0, a.hx - TUBE_EDGE), ez = Math.max(0, a.hz - TUBE_EDGE);
  if (Math.abs(lx) > ex) vx = Math.sign(lx) * Math.min(Math.sign(lx) * vx, (ex - Math.abs(lx)) * 8);
  if (Math.abs(lz) > ez) vz = Math.sign(lz) * Math.min(Math.sign(lz) * vz, (ez - Math.abs(lz)) * 8);
  b.vx = vx * a.c + vz * a.s;
  b.vz = -vx * a.s + vz * a.c;
  // Hacia arriba, a su velocidad; llegando a lo alto, cada vez más despacio, hasta quedarse flotando.
  const left = top - TUBE_FLOAT - b.y;
  const up = a.vy * Math.max(-0.4, Math.min(1, left / 1.2));
  b.vy += (up - b.vy) * Math.min(1, (left < 1.2 ? 9 : 4) * h);
  return true;
}

let nowMs = 0;
let stepped = 0;
/** La hora con la que se ha movido el cuerpo en esta imagen; si no se ha movido, la de ahora (lo que se dibuja: moved.ts). */
export function gadgetMs(): number {
  const now = gadgetClock.now();
  return Math.abs(now - nowMs) < 30 && stepped > 0 ? nowMs : now;
}
const _w = { x: 0, y: 0, z: 0 };
function windOn(b: Body) {
  let any = false;
  _w.x = _w.y = _w.z = 0;
  jet = null;
  for (const a of airs) {
    if (b.y + 0.9 < a.y - a.hy || b.y > a.y + a.hy || !over(a, b.x, b.z, 0)) continue;
    const k = gustAt(a.gust, nowMs);
    if (k <= 0) continue;
    any = true;
    if (a.vy > JET_MIN && !a.gust) jet = a;
    _w.x += a.vx * k;
    _w.y += a.vy * k;
    _w.z += a.vz * k;
  }
  if (push.until > nowMs) {
    any = true;
    _w.x += push.x;
    _w.y += push.y;
    _w.z += push.z;
  }
  return any ? _w : null;
}

/* ------------------------------------------------------------------ */
/* Ir encima (o colgado) de lo que se mueve                            */
/* ------------------------------------------------------------------ */

/** En lo que va montado: su velocidad (m/s), para llevársela al saltar, y lo que ha girado (rad) y subido (m) este frame. */
export const ride = { id: "", vx: 0, vy: 0, vz: 0, dyaw: 0, dy: 0 };

function planDist(m: MovingBox, x: number, z: number) {
  const dx = x - m.box.x, dz = z - m.box.z;
  const ox = Math.max(0, Math.abs(dx * m.box.c - dz * m.box.s) - m.box.hx);
  const oz = Math.max(0, Math.abs(dx * m.box.s + dz * m.box.c) - m.box.hz);
  return Math.hypot(ox, oz);
}

function boxUnder(b: Body): MovingBox | null {
  for (const m of movingBoxes()) {
    if (Math.abs(b.y - (m.box.y + m.box.hy)) < 0.08 && planDist(m, b.x, b.z) < BODY_RADIUS * 0.75) return m;
  }
  return null;
}
/** ¿El borde al que se agarra (o se está subiendo) es de algo que se mueve? */
function boxHeld(pk: Parkour): MovingBox | null {
  if (pk.move !== "hang" && pk.move !== "climb" && pk.move !== "mantle" && pk.move !== "vault") return null;
  for (const m of movingBoxes()) if (Math.abs(pk.ly - (m.box.y + m.box.hy)) < 0.12 && planDist(m, pk.lx, pk.lz) < 0.15) return m;
  return null;
}

/** Más que esto en un frame (m) no es moverse: el reloj ha dado un salto (la pestaña dormía). */
const CARRY_MAX = 2;
const _q = { x: 0, z: 0 };
let _dx = 0, _dy = 0, _dz = 0, _c = 1, _s = 0, _dyaw = 0;
function delta(m: MovingBox): boolean {
  _dyaw = m.yaw + m.at.yaw - m.pyaw;
  _dyaw = Math.atan2(Math.sin(_dyaw), Math.cos(_dyaw));
  _dx = m.box.x - m.px;
  _dy = m.box.y - m.py;
  _dz = m.box.z - m.pz;
  _c = Math.cos(_dyaw);
  _s = Math.sin(_dyaw);
  return Math.hypot(_dx, _dy, _dz) < CARRY_MAX;
}
function along(m: MovingBox, x: number, z: number) {
  const rx = x - m.px, rz = z - m.pz;
  _q.x = m.box.x + rx * _c + rz * _s;
  _q.z = m.box.z - rx * _s + rz * _c;
  return _q;
}

function carryBody(m: MovingBox, b: Body, dt: number) {
  if (!delta(m)) return;
  const q = along(m, b.x, b.z);
  ride.id = m.id;
  ride.vx = (q.x - b.x) / dt;
  ride.vz = (q.z - b.z) / dt;
  ride.vy = _dy / dt;
  ride.dyaw = _dyaw;
  ride.dy = _dy;
  b.x = q.x;
  b.z = q.z;
  b.y += _dy;
}

function carryMove(m: MovingBox, pk: Parkour, b: Body) {
  if (!delta(m)) return;
  let q = along(m, b.x, b.z);
  b.x = q.x;
  b.z = q.z;
  b.y += _dy;
  q = along(m, pk.sx, pk.sz);
  pk.sx = q.x;
  pk.sz = q.z;
  q = along(m, pk.ex, pk.ez);
  pk.ex = q.x;
  pk.ez = q.z;
  q = along(m, pk.hx, pk.hz);
  pk.hx = q.x;
  pk.hz = q.z;
  q = along(m, pk.lx, pk.lz);
  pk.lx = q.x;
  pk.lz = q.z;
  q = along(m, pk.hand.lx, pk.hand.lz);
  pk.hand.lx = q.x;
  pk.hand.lz = q.z;
  q = along(m, pk.hand.rx, pk.hand.rz);
  pk.hand.rx = q.x;
  pk.hand.rz = q.z;
  pk.sy += _dy;
  pk.ey += _dy;
  pk.ly += _dy;
  pk.apex += _dy;
  pk.hand.ly += _dy;
  pk.hand.ry += _dy;
  const nx = pk.nx * _c + pk.nz * _s;
  pk.nz = -pk.nx * _s + pk.nz * _c;
  pk.nx = nx;
  const dx = pk.dx * _c + pk.dz * _s;
  pk.dz = -pk.dx * _s + pk.dz * _c;
  pk.dx = dx;
  if (!Number.isNaN(pk.yaw)) pk.yaw += _dyaw;
}

const _then: MoverAt = moverRest();
/**
 * Las demás personas se dibujan como estaban hace un momento (net/playout.ts), y lo que se mueve, como
 * está ahora: quien va en el tren salía un metro por detrás de su vagón. Si a la hora `then` (ms) `p`
 * (los pies) estaba encima de algo que se mueve, deja en `out` lo que eso se ha movido desde entonces
 * con ella encima, y devuelve true.
 */
export function rideAlong(x: number, y: number, z: number, then: number, out: { x: number; y: number; z: number }): boolean {
  if (!hasMovers) return false;
  for (const m of movingBoxes()) {
    const g = m.box.range;
    if (g && (x - g.x) ** 2 + (z - g.z) ** 2 > (g.r + 0.6) ** 2) continue;
    moverAt(m.def, then, m.yaw0, _then);
    const c0 = Math.cos(_then.yaw), s0 = Math.sin(_then.yaw);
    const cx = m.x + _then.dx + m.ox * c0 + m.oz * s0, cz = m.z + _then.dz - m.ox * s0 + m.oz * c0;
    const top = m.y + _then.dy + m.oy + m.box.hy;
    if (Math.abs(y - top) > 0.22) continue;
    const a = m.yaw + _then.yaw, ca = Math.cos(a), sa = Math.sin(a);
    const rx = x - cx, rz = z - cz;
    if (Math.abs(rx * ca - rz * sa) > m.box.hx + 0.3 || Math.abs(rx * sa + rz * ca) > m.box.hz + 0.3) continue;
    const d = m.at.yaw - _then.yaw, c = Math.cos(d), s = Math.sin(d);
    out.x = m.box.x + rx * c + rz * s - x;
    out.y = m.box.y + m.box.hy - top;
    out.z = m.box.z - rx * s + rz * c - z;
    return Math.hypot(out.x, out.y, out.z) < 6;
  }
  return false;
}

/* ------------------------------------------------------------------ */
/* Cada frame                                                          */
/* ------------------------------------------------------------------ */

let riding = false;

/** Antes de mover el cuerpo: todo a donde está ahora, y con ello quien va encima o cuelga. */
export function gadgetsBefore(b: Body, pk: Parkour | null, dt: number) {
  refresh();
  b.own = true;
  nowMs = gadgetClock.now();
  stepped++;
  if (push.until && push.until <= nowMs) {
    push.until = 0;
    if (!airs.length) surface.wind = null;
  } else if (push.until && !surface.wind) surface.wind = windOn;
  ride.dyaw = ride.dy = 0;
  riding = false;
  if (hasMovers && dt > 0) {
    const held = pk ? boxHeld(pk) : null;
    const under = !held && b.grounded ? boxUnder(b) : null;
    tickMovers(nowMs);
    if (held) carryMove(held, pk!, b);
    else if (under) {
      carryBody(under, b, dt);
      riding = true;
    }
  }
  for (const l of loose) {
    // Lo caído vuelve a su hora (si no hay nadie donde va a aparecer).
    if (l.fell && nowMs - l.fell > l.back * 1000 && !(over(l, b.x, b.z, BODY_RADIUS) && Math.abs(b.y - l.y) < 2.2)) {
      l.fell = l.at = 0;
      setSolidGone(l.id, false);
      crumbled(l, "back");
    }
  }
}

function crumbled(l: Loose, what: "shake" | "fall" | "back") {
  const f = gadgetFx.crumble;
  f.n++;
  f.id = l.id;
  f.what = what;
  f.x = l.x;
  f.y = l.y;
  f.z = l.z;
}

const _bob: MoverAt = moverRest();
const _was: MoverAt = moverRest();
let hitUntil = 0;
/** Con qué velocidad sale quien se lleva un golpe de un péndulo (m/s: de lado y hacia arriba) y cuánto tarda en volver a contar (ms). */
const HIT_OUT = 8.5;
const HIT_UP = 5;
const HIT_GAP_MS = 900;

/** Después: la inercia de lo que se deja, los golpes y lo que cede. */
export function gadgetsAfter(b: Body, pk: Parkour | null) {
  // Al saltar de algo que se mueve, su velocidad se va con uno.
  if (riding && !b.grounded && (!pk || pk.move === "none")) {
    b.vx += ride.vx;
    b.vz += ride.vz;
    if (ride.vy > 0) b.vy += ride.vy * 0.6;
  }
  if (!riding) ride.id = "";
  // Los péndulos: el bulto del extremo, a la altura del cuerpo.
  if (nowMs > hitUntil) {
    for (const p of bobs) {
      if (Math.abs(b.x - p.x) > 14 || Math.abs(b.z - p.z) > 14) continue;
      moverAt(p.def, nowMs, p.yaw, _bob);
      const x = p.x + _bob.dx, y = p.y + _bob.dy, z = p.z + _bob.dz;
      const cy = Math.min(b.y + b.h - 0.3, Math.max(b.y + 0.3, y));
      const dx = b.x - x, dz = b.z - z, dy = cy - y;
      const r = p.hit + BODY_RADIUS;
      if (dx * dx + dy * dy + dz * dz >= r * r) continue;
      // Hacia donde va el bulto (y algo hacia fuera de él).
      moverAt(p.def, nowMs - 40, p.yaw, _was);
      let vx = _bob.dx - _was.dx, vz = _bob.dz - _was.dz;
      const v = Math.hypot(vx, vz);
      const d = Math.hypot(dx, dz) || 1;
      if (v > 0.02) {
        vx = (vx / v) * 0.8 + (dx / d) * 0.35;
        vz = (vz / v) * 0.8 + (dz / d) * 0.35;
      } else {
        vx = dx / d;
        vz = dz / d;
      }
      const l = Math.hypot(vx, vz) || 1;
      b.vx = (vx / l) * HIT_OUT;
      b.vz = (vz / l) * HIT_OUT;
      b.vy = HIT_UP;
      b.grounded = false;
      b.jumped = true;
      b.airTime = Math.max(b.airTime, 0.2);
      b.jumpAge = Infinity;
      if (pk && pk.move !== "none") {
        pk.move = "none";
        pk.yaw = NaN;
        pk.lean = pk.pitch = pk.ox = pk.oz = 0;
        pk.hand.w = 0;
        pk.zip = null;
      }
      if (pk) {
        pk.noGrab = 0.25;
        pk.flow = 0;
      }
      hitUntil = nowMs + HIT_GAP_MS;
      gadgetFx.hit.n++;
      gadgetFx.hit.x = x;
      gadgetFx.hit.y = y;
      gadgetFx.hit.z = z;
      break;
    }
  }
  if (loose.length) {
    for (const l of loose) {
      if (l.fell) continue;
      if (!l.at) {
        const on = b.grounded && Math.abs(b.y - l.y) < 0.08 && over(l, b.x, b.z, BODY_RADIUS * 0.75);
        // Colgado de ella también cede.
        const held = pk?.move === "hang" && Math.abs(pk.ly - l.y) < 0.12 && over(l, pk.lx, pk.lz, 0.15);
        if (on || held) {
          l.at = nowMs;
          crumbled(l, "shake");
        }
      } else if (nowMs - l.at >= l.after * 1000) {
        l.fell = nowMs;
        setSolidGone(l.id, true);
        if (pk?.move === "hang" && Math.abs(pk.ly - l.y) < 0.12 && over(l, pk.lx, pk.lz, 0.15)) {
          pk.move = "none";
          pk.noGrab = 0.2;
          pk.hand.w = 0;
        }
        crumbled(l, "fall");
      }
    }
  }
  if (pk) touches(b, pk);
  // El ritmo del parkour, solo en una torre.
  if (pk) pk.fluid = climbs.length > 0 && climbAt(b.x, b.y, b.z) !== null;
  const w = surface.wind ? surface.wind(b) : null;
  gadgetFx.wind = w ? Math.hypot(w.x, w.z) : 0;
  gadgetFx.lift = !!w && w.y > 1;
}

/** Cómo está algo que cede: 0 quieto; hasta 1, a punto de caerse; y, caído, cuántos segundos hace. */
export function crumbleState(id: string): { shake: number; fell: number } {
  const l = loose.find((x) => x.id === id);
  _cr.shake = _cr.fell = 0;
  if (!l) return _cr;
  if (l.fell) _cr.fell = Math.max(0.001, (nowMs - l.fell) / 1000);
  else if (l.at) _cr.shake = Math.min(1, (nowMs - l.at) / (l.after * 1000));
  return _cr;
}
const _cr = { shake: 0, fell: 0 };

/** Todo como recién llegado: lo que se había caído vuelve y no queda nada a medias (al cambiar de lugar; las pruebas). */
export function resetGadgets() {
  for (const l of loose) {
    if (l.fell) setSolidGone(l.id, false);
    l.at = l.fell = 0;
  }
  push.until = 0;
  hitUntil = 0;
  riding = false;
  ride.id = "";
  tube.id = "";
  tube.push = tube.freeUntil = 0;
}

/** ¿Hay algo de esto en el lugar? (Sin nada, ni se mira.) */
export function gadgetsHere(): boolean {
  refresh();
  return pads.length + airs.length + loose.length + bobs.length + climbs.length > 0 || hasMovers || push.until > 0;
}
