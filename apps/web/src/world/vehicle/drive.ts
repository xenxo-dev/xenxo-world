/**
 * El coche propio, como en GTA: se pide con la tecla C (o el HUD) y aparece aparcado al lado; el
 * personaje va andando hasta la puerta, la abre, se sienta y la cierra; se conduce con física de
 * verdad; para bajarse, frena, abre, sale y cierra, y el coche se queda aparcado (otra C cerca de
 * él vuelve a subir; lejos, lo trae). Los demás lo ven todo por la pose (`car`, `vehicle` y los
 * gestos `car_open`, `car_in`, `car_out`).
 *
 * Solo donde el lugar tiene coches (`WELCOME.cars`: Arcade, con su circuito) y nunca en las gafas: en
 * VR manda el casco y un coche en movimiento marea. La física (Rapier) se carga aparte la primera vez.
 *
 * En la parrilla de una carrera de salida conjunta, durante la cuenta atrás, el coche va solo a su
 * cajón y espera con el freno echado (se puede dar gas: suena, pero no arranca hasta la salida).
 *
 * Se abolla y se rompe (damage.ts, como en GTA VI: el daño cambia cómo va): con la tecla R (o el
 * HUD), parado, se arregla en un par de segundos; al entrar en la parrilla y cuando la grúa lo
 * devuelve a la pista, como nuevo. Suelta humo, chispas, cristales y marcas (car-fx-emit.ts).
 */
import type { CarPaintId } from "@xenxo/protocol";
import { myPaintId } from "./paint-pref";
import * as THREE from "three";
import { world } from "../../net/world-store";
import { ceilingHeight, crowd, forEachSolidBox, forEachSolidMesh, groundHeight, resolveCircle, setVehicleBox, solidsVersion } from "../collision";
import { placeBody, stepBody, type Body } from "../locomotion";
import { smoothSpeed, type Motion } from "../motion";
import { input } from "../input";
import { CAR, driverRoot } from "./car";
import { driverFx, driverLean, releaseDriver } from "./driver";
import { createCarPose } from "./CarModel";
import { carSound, carSoundStop, fixSound, glassSound } from "./audio";
import { copyDamage, ENGINE_DEAD, isDamaged, toWire, WHEEL_LOST, type Damage } from "./damage";
import { createEmitter, emitDamage, emitOwn } from "./car-fx-emit";
import { forgetTracks } from "./car-fx";
import { activity } from "../../net/activity-store";
import { drive, driveNotice, emitDrive, gridSpot, SEATED, setPhase, type Phase } from "./drive-state";
import type { StaticSource } from "./physics";
import { rivals } from "./rivals";
import { fallen, raceGates, RESCUE_REST_S } from "./rescue";
import { loadRagdolls } from "../people/ragdoll";

export { drive };

/** La pose del coche propio (la dibuja CarModel y viaja en POSE). */
export const carPose = createCarPose();

/** Duración de cada paso de subir y bajar (s): las de los clips de animación. */
const DUR: Partial<Record<Phase, number>> = { open: 0.5, in: 1.3, close: 0.5, open_out: 0.5, out: 1.05, close_out: 0.55 };
const WALK = 2.1;

/** Lo más que avanza de una vez el coche hacia su cajón de la parrilla (s de un frame largo). */
const GRID_DT = 0.5;
/** Segundos desde la última vez que al coche lo devolvieron a la pista. */
let sinceRescue = 0;
/** Al subir: desde esta parte del paso ya está en su asiento, con la pose de conducir. */
const IN_SEATED = 0.6;
/** Arreglar el coche: parado (m/s como mucho) y lo que tarda (s). */
const FIX_SPEED = 3;
const FIX_S = 2.2;
let fixLeft = 0;
/** En el frame anterior esperaba en la parrilla (al entrar en ella, el coche, como nuevo). */
let wasHold = false;
/** Lo que suelta el coche propio (humo, chispas, marcas). */
const ownFx = createEmitter("yo");

/** 2 averiado (sin motor o sin una rueda), 1 tocado, 0 como nuevo. */
function hurtOf(d: Damage): 0 | 1 | 2 {
  if (d.engine >= ENGINE_DEAD) return 2;
  for (let i = 0; i < 4; i++) if (d.wheel[i]! >= WHEEL_LOST) return 2;
  return isDamaged(d) ? 1 : 0;
}
function setHurt(h: 0 | 1 | 2) {
  if (h === drive.hurt) return;
  if (h === 2) driveNotice("car.broken");
  drive.hurt = h;
  emitDrive();
}

const _v = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _y = new THREE.Vector3(0, 1, 0);
const _p = { x: 0, z: 0 };

/** ¿Se puede sacar el coche aquí? (donde el lugar tiene coches —Arcade—, ya abierto y fuera de las gafas). */
export function carAllowed(inXR: boolean) {
  return !inXR && world.status === "open" && world.cars;
}

const source: StaticSource = {
  version: solidsVersion,
  boxes: forEachSolidBox,
  meshes: forEachSolidMesh,
  bounds: () => world.walk,
};

/** Punto del coche (en sus ejes) → lugar. */
function toWorld(x: number, y: number, z: number, out: THREE.Vector3) {
  return out.set(x, y, z).applyQuaternion(carPose.q).add(carPose.p);
}
function carYaw() {
  const q = carPose.q;
  return Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x));
}
/** Giro de un personaje (adelante = −Z del modelo) para mirar hacia (dx, dz). */
const faceYaw = (dx: number, dz: number) => Math.atan2(-dx, -dz);

/** La caja del coche quieto, para que el personaje lo rodee. */
function parkBox(on: boolean) {
  if (!on) return setVehicleBox(null);
  const yaw = carYaw();
  toWorld(0, CAR.height / 2, CAR.centerZ, _v);
  setVehicleBox({ x: _v.x, y: _v.y, z: _v.z, hx: CAR.width / 2, hy: CAR.height / 2, hz: CAR.length / 2, c: Math.cos(yaw), s: Math.sin(yaw) });
}

/** ¿Hay sitio para el coche en (x, z) mirando a `yaw`? Ni paredes ni techo encima (interiores). */
function fits(x: number, z: number, yaw: number, y: number) {
  const fx = Math.sin(yaw), fz = Math.cos(yaw);
  for (const k of [-1.4, 0, 1.6]) {
    _p.x = x + fx * k;
    _p.z = z + fz * k;
    const ox = _p.x, oz = _p.z;
    resolveCircle(_p, CAR.width / 2, y + 0.25, y + CAR.height);
    if (Math.abs(_p.x - ox) > 1e-3 || Math.abs(_p.z - oz) > 1e-3) return false;
    if (ceilingHeight(ox, oz, 0.8, y + 0.3) < y + 3) return false;
  }
  return true;
}

/** ¿Cabe una persona de pie en (x, z)? */
function standFree(x: number, z: number, y: number) {
  _p.x = x;
  _p.z = z;
  resolveCircle(_p, 0.3, y + 0.4, y + 1.7);
  return Math.abs(_p.x - x) < 1e-3 && Math.abs(_p.z - z) < 1e-3;
}

/** Saca (o trae) el coche aparcado junto al personaje, con la puerta del conductor hacia él. */
async function summon(x: number, y: number, z: number, look: number) {
  const fx = -Math.sin(look), fz = -Math.cos(look); // hacia donde mira
  const rx = -fz, rz = fx; // su derecha
  const along = Math.atan2(fx, fz); // el coche mirando hacia donde mira el personaje
  // A su derecha (la puerta izquierda del coche queda hacia él), a su izquierda (girado) o delante.
  const tries: [number, number, number][] = [
    [x + rx * 2.5 + fx * 0.4, z + rz * 2.5 + fz * 0.4, along],
    [x - rx * 2.5 + fx * 0.4, z - rz * 2.5 + fz * 0.4, along + Math.PI],
    [x + fx * 3.6, z + fz * 3.6, along + Math.PI / 2],
  ];
  const at = tries.find(([cx, cz, yaw]) => fits(cx, cz, yaw, y));
  if (!at) {
    driveNotice("car.noRoom");
    return;
  }
  drive.loading = true;
  driveNotice("car.loading");
  try {
    const { CarSim, loadRapier } = await import("./physics");
    const R = await loadRapier();
    drive.sim ??= new CarSim(R, source, crowd, rivals);
    // La física de las caídas (la gente a la que se lleve por delante cae con ella; Rapier ya está).
    void loadRagdolls();
    const gy = groundHeight(at[0], at[1], 0.6, y + 0.6);
    drive.sim.spawn(at[0], gy + CAR.wheelRadius - CAR.wheels[0]!.y + 0.02, at[1], at[2]);
    fixLeft = 0;
    drive.fixing = false;
    setHurt(0);
    // Unos pasos de física para que se asiente en sus muelles antes de verlo.
    for (let i = 0; i < 40; i++) drive.sim.update(1 / 60, { throttle: 0, steer: 0, handbrake: true });
    readSim();
    carPose.visible = true;
    carPose.doorL = carPose.doorR = 0;
    parkBox(true);
    setPhase("walk");
  } catch (e) {
    console.warn("[xenxo] el coche no ha podido salir", e);
  } finally {
    drive.loading = false;
    driveNotice(null);
  }
}

function readSim() {
  const s = drive.sim!.state;
  carPose.p.set(s.x, s.y, s.z);
  carPose.q.set(s.qx, s.qy, s.qz, s.qw);
  carPose.steer = s.steer;
  carPose.spin = s.wheelSpin[2]!;
  carPose.wheelY = s.wheelY;
  copyDamage(drive.sim!.damage, carPose.damage);
  carPose.heat.set(s.heat);
}

/** La puerta que se usa: la del lado del personaje (la izquierda si da igual) y con sitio para salir. */
function pickSide(px: number, pz: number) {
  toWorld(CAR.entry.x, 0, CAR.entry.z, _v);
  const dl = Math.hypot(_v.x - px, _v.z - pz);
  const okL = standFree(_v.x, _v.z, carPose.p.y);
  toWorld(-CAR.entry.x, 0, CAR.entry.z, _v);
  const dr = Math.hypot(_v.x - px, _v.z - pz);
  const okR = standFree(_v.x, _v.z, carPose.p.y);
  drive.side = okL && (!okR || dl <= dr + 1.5) ? 1 : okR ? -1 : 1;
}

/** La tecla C (o el HUD): subir, bajar, o traer el coche. */
export function requestCar(x: number, y: number, z: number, look: number, inXR: boolean) {
  switch (drive.phase) {
    case "drive":
      setPhase("stop");
      return;
    case "none":
      if (carAllowed(inXR) && !drive.loading) void summon(x, y, z, look);
      return;
    case "parked": {
      toWorld(0, 0, CAR.centerZ, _v);
      if (Math.hypot(_v.x - x, _v.z - z) < 12) {
        pickSide(x, z);
        setPhase("walk");
      } else if (carAllowed(inXR) && !drive.loading) {
        drive.sim?.despawn();
        void summon(x, y, z, look);
      }
      return;
    }
    default:
      return; // subiendo o bajando: espera
  }
}

/** Al irse del lugar (portal o viaje): el coche se queda allí. */
export function dropCar() {
  if (drive.phase === "none") return;
  unsit();
  drive.sim?.despawn();
  carSoundStop();
  carPose.visible = false;
  parkBox(false);
  fixLeft = 0;
  drive.fixing = false;
  drive.hurt = 0;
  forgetTracks("yo");
  setPhase("none");
}

/** Dónde dibujar al personaje mientras sube, va dentro o baja (raíz y giro completos). */
export const seated = { pos: new THREE.Vector3(), q: new THREE.Quaternion() };

const _x = new THREE.Vector3(1, 0, 0);
const _ql = new THREE.Quaternion();
/** Raíz del personaje sentado al volante (recostado lo que pida su estatura), en ejes del coche. */
const SEAT = driverRoot(CAR.lean);
let seatLean: number = CAR.lean;

/** Raíz del personaje en ejes del coche, su giro (en Y) y cuánto va echado atrás. */
function placeSeated(lx: number, ly: number, lz: number, localYaw: number, lean = 0) {
  toWorld(lx, ly, lz, seated.pos);
  seated.q.copy(carPose.q).multiply(_ql.setFromAxisAngle(_x, -lean)).multiply(_q.setFromAxisAngle(_y, localYaw));
}

export interface SeqCtx {
  body: Body;
  motion: Motion;
  bodyYaw: { current: number };
}

/**
 * Sentado en el coche: la cadera en su asiento (`seat`, 0–1) y las manos en el volante (`hands`),
 * con el esqueleto del avatar (driver.ts). `unsit` lo suelta al bajar o al quedarse sin coche.
 */
let sitting: Motion["fx"] = null;
function sit(motion: Motion, seat: number, hands: number) {
  sitting = motion.fx ?? null;
  driverFx(sitting, carPose.p, carPose.q, seat, hands);
}
function unsit() {
  if (!sitting) return;
  releaseDriver(sitting);
  sitting = null;
}
const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/**
 * Un frame del coche. Devuelve quién manda:
 * - `free`: el personaje anda como siempre (también con el coche aparcado o cerrando la puerta).
 * - `walking`: va solo hasta la puerta o la abre (se dibuja en su sitio, con su giro).
 * - `seated`: sube, va dentro o baja (se dibuja en `seated`, pegado al coche).
 * - `drive`: conduce (la cámara sigue al coche).
 */
export function carFrame(dt: number, ctx: SeqCtx): "free" | "walking" | "seated" | "drive" {
  const ph = drive.phase;
  // La R solo arregla al volante (andando es el empujón del modo pelea).
  if (ph !== "drive") input.repair = false;
  if (ph === "none") return "free";
  // Cuánto va recostado: lo que mida sentado este avatar (cabe bajo el techo).
  seatLean = driverLean(ctx.motion.fx);
  driverRoot(seatLean, SEAT);
  drive.t += dt;
  const t = drive.t;
  const k = Math.min(1, t / (DUR[ph] ?? 1));
  const side = drive.side;
  const door = (v: number) => {
    if (side > 0) carPose.doorL = v;
    else carPose.doorR = v;
  };
  const { body, motion } = ctx;
  const ex = CAR.entry.x * side, ez = CAR.entry.z;
  const faceCar = Math.PI / 2 * side; // mirando hacia el coche (−X del coche si está a su izquierda)
  switch (ph) {
    case "walk": {
      unsit();
      // Si la persona se mueve, deja de ir hacia el coche.
      if (Math.hypot(input.move.x, input.move.y) > 0.2) {
        setPhase("parked");
        return "free";
      }
      toWorld(ex, 0, ez, _v);
      const dx = _v.x - body.x, dz = _v.z - body.z;
      const d = Math.hypot(dx, dz);
      if (d < 0.18 || t > 5) {
        placeBody(body, _v.x, carPose.p.y, _v.z);
        setPhase("open");
        return "walking";
      }
      const sp = Math.min(WALK, d * 3);
      stepBody(body, (dx / d) * sp, (dz / d) * sp, dt, world.walk[0], world.walk[1]);
      smoothSpeed(motion, Math.hypot(body.vx, body.vz), dt);
      turn(ctx, faceYaw(dx, dz), dt);
      motion.emote = null;
      return "walking";
    }
    case "open": {
      door(k);
      motion.speed = 0;
      motion.emote = "car_open";
      turn(ctx, carYaw() + faceCar, dt * 2);
      if (k >= 1) setPhase("in");
      return "walking";
    }
    case "in": {
      // De cara al coche, se da la vuelta (de espaldas al asiento), se sienta y mete las piernas
      // girando hacia delante; mientras, se desliza de la puerta al asiento del centro.
      const e = k * k * (3 - 2 * k);
      const ey = Math.min(1, k * 1.6);
      const back = faceCar + Math.PI;
      const yaw = k < 0.3 ? faceCar + Math.PI * (k / 0.3) : back + (Math.PI - back) * ((k - 0.3) / 0.7);
      placeSeated(ex + (SEAT.x - ex) * e, SEAT.y * ey, ez + (SEAT.z - ez) * e, yaw, seatLean * e);
      motion.speed = 0;
      // Ya dentro, de la silla a su asiento: las piernas adelante, a los pedales, y las manos al volante.
      motion.emote = k < IN_SEATED ? "car_in" : "drive";
      sit(motion, smooth(0.3, IN_SEATED + 0.1, k), k > 0.85 ? 1 : 0);
      follow(body);
      if (k >= 1) setPhase("close");
      return "seated";
    }
    case "close": {
      door(1 - k);
      placeSeated(SEAT.x, SEAT.y, SEAT.z, Math.PI, seatLean);
      motion.emote = "drive";
      sit(motion, 1, 1);
      follow(body);
      if (k >= 1) {
        door(0);
        parkBox(false);
        setPhase("drive");
      }
      return "seated";
    }
    case "drive":
    case "stop": {
      const sim = drive.sim!;
      const stopping = ph === "stop";
      // En la parrilla, hasta la salida: a su cajón y quieto (y, al entrar, como nuevo).
      const hold = !stopping && activity.gridHold(world.serverNow());
      if (hold && !wasHold) sim.repair();
      wasHold = hold;
      // Arreglarlo (R o el HUD): parado, unos segundos con el freno echado.
      if (input.repair) {
        input.repair = false;
        if (!fixLeft && !stopping && isDamaged(sim.damage)) {
          if (Math.abs(sim.state.speed) > FIX_SPEED) driveNotice("car.stopToFix");
          else {
            fixLeft = FIX_S;
            drive.fixing = true;
            driveNotice("car.fixing");
          }
        }
      }
      // Al volante no se pega (sin esto, el golpe se quedaba pendiente hasta bajarse).
      input.attack = null;
      const still = stopping || hold || fixLeft > 0;
      const handbrake = still || input.brake || input.jump;
      input.jump = false;
      input.emote = null;
      // El camino al cajón cuenta el tiempo de verdad (no el paso corto de la física): con muy pocos
      // frames por segundo también llega antes de la salida.
      if (hold && gridSpot.on) sim.slide(gridSpot.x, gridSpot.z, gridSpot.yaw, Math.min(dt, GRID_DT));
      sim.update(Math.min(dt, 0.1), { throttle: still ? 0 : input.move.y, steer: still ? 0 : input.move.x, handbrake });
      if (fixLeft > 0) {
        fixLeft -= dt;
        if (fixLeft <= 0) {
          fixLeft = 0;
          sim.repair();
          drive.fixing = false;
          driveNotice(null);
          fixSound();
        }
      }
      readSim();
      const st = sim.state;
      // En plena carrera por una pista en alto, quien se cae vuelve al último punto que pasó (rescue.ts).
      sinceRescue += dt;
      if (raceGates.on && !stopping && !sim.carrying && sinceRescue > RESCUE_REST_S && fallen(st.y, raceGates.last, raceGates.next)) {
        const g = raceGates.last;
        sim.carry(g.x, g.y + 0.05, g.z, g.yaw + Math.PI); // (el coche mide su giro desde +Z)
        // La grúa lo deja como nuevo (de la caída sale hecho polvo).
        sim.repair();
        sinceRescue = 0;
        activity.notice({ kind: "rescue", at: performance.now() });
      }
      // Lo que suelta (humo, chispas, cristales, marcas) y cómo suena.
      const fx = sim.fx;
      emitOwn(ownFx, dt, fx, st, carPose.q, st.vx, st.vy, st.vz, performance.now() / 1000);
      emitDamage(ownFx, dt, carPose.p, carPose.q, st.vx, st.vy, st.vz, carPose.damage, false);
      let broke = 0, scrape = 0;
      for (let i = 0; i < fx.hits; i++) broke |= fx.hit[i * 5 + 4]!;
      for (let i = 0; i < fx.sparks; i++) scrape = Math.max(scrape, fx.spark[i * 4 + 3]!);
      if (broke) glassSound();
      carSound(st.speed, stopping ? 0 : input.move.y, st.slip, st.impact, scrape, carPose.damage.engine);
      setHurt(hurtOf(carPose.damage));
      placeSeated(SEAT.x, SEAT.y, SEAT.z, Math.PI, seatLean);
      motion.speed = 0;
      motion.emote = "drive";
      sit(motion, 1, 1);
      follow(body);
      if (stopping && (Math.abs(st.speed) < 0.8 || t > 5)) {
        fixLeft = 0;
        drive.fixing = false;
        carSoundStop();
        parkBox(true);
        // Bajar por el lado que tenga sitio (la izquierda si cabe).
        toWorld(CAR.entry.x, 0, CAR.entry.z, _v);
        drive.side = standFree(_v.x, _v.z, carPose.p.y) ? 1 : -1;
        setPhase("open_out");
      }
      return "drive";
    }
    case "open_out": {
      door(k);
      placeSeated(SEAT.x, SEAT.y, SEAT.z, Math.PI, seatLean);
      motion.emote = "drive";
      sit(motion, 1, 0);
      follow(body);
      if (k >= 1) setPhase("out");
      return "seated";
    }
    case "out": {
      // Sentado → de pie fuera, mirando hacia fuera del coche.
      const e = k * k * (3 - 2 * k);
      const ey = Math.max(0, (k - 0.35) / 0.65);
      const away = faceCar + Math.PI; // de espaldas al coche
      placeSeated(SEAT.x + (ex - SEAT.x) * e, SEAT.y * (1 - ey), SEAT.z + (ez - SEAT.z) * e, Math.PI + (away - Math.PI) * e, seatLean * (1 - e));
      motion.speed = 0;
      motion.emote = "car_out";
      sit(motion, 1 - smooth(0, 0.45, k), 0);
      follow(body);
      if (k >= 1) {
        unsit();
        toWorld(ex, 0, ez, _v);
        placeBody(body, _v.x, carPose.p.y, _v.z);
        ctx.bodyYaw.current = carYaw() + away;
        motion.emote = null;
        setPhase("close_out");
      }
      return "seated";
    }
    case "close_out": {
      door(1 - k);
      if (k >= 1) {
        door(0);
        setPhase("parked");
      }
      return "free";
    }
    case "parked":
      return "free";
  }
  return "free";
}

/** El cuerpo (cámara, portales, la gente de las ciudades) va donde está el personaje sentado. */
function follow(body: Body) {
  body.x = seated.pos.x;
  body.z = seated.pos.z;
  body.y = carPose.p.y;
  body.vx = 0;
  body.vz = 0;
}

function turn(ctx: SeqCtx, want: number, rate: number) {
  let d = want - ctx.bodyYaw.current;
  d = Math.atan2(Math.sin(d), Math.cos(d));
  ctx.bodyYaw.current += d * Math.min(1, rate * 8);
}

/** Lo que va en POSE: dónde está el coche (si lo hay), si se va dentro, su daño y su color. */
export function carForPose(): {
  car?: { p: [number, number, number]; r: [number, number, number, number] };
  vehicle?: "car";
  car_damage?: ReturnType<typeof toWire>;
  car_paint?: CarPaintId;
} {
  if (drive.phase === "none" || !carPose.visible) return {};
  const q = carPose.q;
  // Su daño va con el coche (sin daño, nada: los demás lo ven como nuevo).
  const dmg = toWire(carPose.damage);
  // Y su color, si lo ha elegido (si no, los demás le ponen el de serie de su número).
  const paint = myPaintId();
  return {
    car: { p: [carPose.p.x, carPose.p.y, carPose.p.z], r: [q.x, q.y, q.z, q.w] },
    ...(SEATED.has(drive.phase) ? { vehicle: "car" as const } : {}),
    ...(dmg ? { car_damage: dmg } : {}),
    ...(paint ? { car_paint: paint } : {}),
  };
}

export function emitCar() {
  emitDrive();
}
