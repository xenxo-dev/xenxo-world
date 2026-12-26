/**
 * El que sube La Trastorre en las pruebas: juega como una persona que ya sabe (corre hacia lo
 * siguiente, salta en el borde, se cuelga, espera a lo que se mueve), con el mismo cuerpo, el mismo
 * parkour y los mismos cacharros que el juego. La ruta la escribe la forja (climb-route.json).
 */
import type { Entity } from "@xenxo/protocol";
import { climbsOf, climbSeed, type ClimbFile } from "../../realtime/src/climbs";
import { world } from "../src/net/world-store";
import route from "./climb-route.json";
import { gustAt, gustIn, moverAt, moverRest, type GustDef, type MoverDef } from "@xenxo/protocol";
import { floorAt, tickMovers } from "../src/world/collision";
import { gadgetClock, gadgetFx, gadgetsAfter, gadgetsBefore, resetGadgets } from "../src/world/gadgets/physics";
import { createBody, placeBody, type Body } from "../src/world/locomotion";
import { createParkour, FLOW_SPEED, parkourStep, resetParkour, type Parkour, type ParkourInput } from "../src/world/parkour/moves";

export interface Leg {
  k: string;
  p: [number, number, number];
  on?: string;
  [more: string]: unknown;
}
/** La ruta de la torre, de abajo arriba (la escribe la forja). */
export const ROUTE = route as unknown as Leg[];
/** La torre, como la siembra el servidor. */
export const CLIMB: ClimbFile = climbsOf("vertical")[0]!;
const [AX, , AZ] = CLIMB.p;

/** Lo que se mueve, por su id: dónde descansa, cómo va y a qué altura se pisa. */
const defs = new Map<string, { p: number[]; yaw: number; top: number; def: MoverDef }>();

/** Lee lo que se mueve en la torre (para saber dónde estará cada cosa al llegar). */
function learn(c: ClimbFile) {
  defs.clear();
  for (const m of c.movers) {
    if (!m.mover) continue;
    const p = m.p.map((v, i) => v + c.p[i]!);
    const top = m.half ? m.half[1]! : Math.max(0, ...(m.boxes ?? []).map((b) => b[1] + b[4]));
    defs.set(m.id, { p, yaw: (m.yaw * Math.PI) / 180, top, def: { phase: 0, ...m.mover } as MoverDef });
  }
}

/** Monta el lugar con lo mismo que siembra el servidor para la torre (sin modelos). */
export function build(c: ClimbFile = CLIMB) {
  const ents = climbSeed("vertical", c, () => null);
  learn(c);
  const entities = ents.map((e) => ({ schema: "xenxo.entity/0", entity_id: e.id, chunk_id: world.chunkId, owner: "system", rev: 1, components: e.components })) as unknown as Entity[];
  world.apply({ type: "SNAPSHOT", payload: { entities, peers: [], poses: [] } } as never);
}

export interface Climbed {
  /** Hasta qué tramo de la ruta ha llegado y si la ha acabado. */
  leg: number;
  done: boolean;
  /** Se ha caído (y no: se ha quedado atascado en un sitio, que es cosa suya y no de la torre). */
  fell: boolean;
  secs: number;
  y: number;
  /** Parte del tiempo que va a más de 3 m/s (de lado o hacia arriba): lo fluido que es. */
  moving: number;
  log: string[];
  moves: Map<string, number>;
  /** Segundos que ha tardado en cada tramo. */
  legSecs: number[];
}

const PK_RUN = 6.0;

export interface PlayOptions {
  hz?: number;
  from?: number;
  to?: number;
  secs?: number;
  /** Sin coger ritmo (como quien se para antes de cada salto) o corriendo menos. */
  noFlow?: boolean;
  /** Cuánto se tarda en reaccionar en un borde (m que se salta antes de él): para dar margen. */
  early?: number;
  t0?: number;
  trace?: boolean;
  /** Posición inicial (si no, la del primer tramo, o el suelo). */
  at?: [number, number, number];
  /** Como una persona: salta antes de tiempo, apunta regular y no siempre corre a tope (con esta semilla). */
  human?: number;
  /** Cuánto de torpe (1: alguien que ya juega; 2: quien acaba de llegar). */
  clumsy?: number;
  /** Con las manos de una persona (`HANDS`): lo que se decide tarda en llegar a los dedos. Sin esto, las del robot. */
  hands?: Hands;
  /** Tras cada paso: para mirar (la cámara). */
  each?: (b: Body, pk: Parkour, dt: number) => void;
}

/** Las manos de una persona: el robot las tiene perfectas, y con ellas todo parecía más fácil de lo que es. */
export interface Hands {
  /** Lo que tarda en corregir (s; menos que reaccionar a algo de golpe: lo suyo se ve venir) y lo que falla al pulsar saltar en un borde (s). */
  delay: number;
  press: number;
  /** Lo que se le va el rumbo (grados): la cámara nunca está del todo donde toca. */
  wobble: number;
  /** Con teclas: se va a tope o no se va. Con un joystick, a medias también, pero a bulto. */
  keys: boolean;
}
/** Quien ya la ha subido unas cuantas veces, y quien acaba de llegar con teclado y con el móvil. */
export const HANDS = {
  used: { delay: 0.08, press: 0.03, wobble: 3, keys: true },
  keys: { delay: 0.13, press: 0.05, wobble: 6, keys: true },
  phone: { delay: 0.13, press: 0.06, wobble: 8, keys: false },
} satisfies Record<string, Hands>;

/** Azar repetible (mulberry32). */
function dice(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Quien juega: cada frame decide qué se pulsa (`before`) y, dado el paso, si ya ha llegado (`after`). Lo usan
 * las pruebas (`play`) y, en desarrollo, el propio juego (`installPilot`: se ve subir solo).
 */
export class Pilot {
  readonly route: Leg[];
  /** Por qué tramo va y hasta cuál. */
  i: number;
  readonly to: number;
  t = 0;
  failed = false;
  readonly out: Climbed;
  private fast = 0;
  private legT = 0;
  private jumpT = -1;
  private bounceN = gadgetFx.bounce.n;
  private bounced = false;
  private started = false;
  private py = NaN;
  private rnd: (() => number) | null;
  private off = { early: 0, x: 0, z: 0, k: 1 };
  /** El vagón al que ha decidido subir, y cuándo. */
  private board: { id: string; t: number } | null = null;

  constructor(legs: Leg[], readonly o: PlayOptions = {}) {
    this.route = legs.map((l) => ({ ...l, p: [...l.p] as [number, number, number] }));
    this.i = o.from ?? 0;
    this.to = o.to ?? this.route.length;
    this.out = { leg: this.i, done: false, fell: false, secs: 0, y: 0, moving: 0, log: [], moves: new Map(), legSecs: [] };
    this.rnd = o.human === undefined ? null : dice(o.human);
    this.off.early = o.early ?? 0;
    this.roll();
  }

  get done() {
    return this.i >= this.to;
  }

  /** Como una persona: cada vez apunta y salta algo distinto. */
  private roll() {
    const { rnd, off } = this;
    if (!rnd) return;
    const clumsy = this.o.clumsy ?? 1;
    off.early = rnd() * rnd() * 0.95 * Math.sqrt(clumsy);
    const r = 0.23 * clumsy * Math.sqrt(-2 * Math.log(1 - rnd() * 0.98)), a = rnd() * Math.PI * 2;
    off.x = r * Math.cos(a);
    off.z = r * Math.sin(a);
    off.k = 1 - 0.1 * clumsy * rnd();
  }

  private say(s: string) {
    this.out.log.push(`${this.t.toFixed(2)}s ${s}`);
  }

  before(b: Body, pk: Parkour, inp: ParkourInput, dt: number, clock: number) {
    if (this.done) return;
    const leg = this.route[this.i]!;
    const next = this.route[this.i + 1];
    // Lo que se mueve: se apunta adonde estará al llegar (lo que falta de vuelo, o un salto si aún no se ha saltado).
    if (leg.mover) leg.p = where(leg, clock);
    const lead = leg.mover && leg.k !== "ride" ? (b.grounded ? 0 : fallTime(b, leg.p[1])) : 0;
    const [tx, ty, tz] = lead ? where(leg, clock + lead * 1000) : leg.p;
    let dx = tx + this.off.x - b.x, dz = tz + this.off.z - b.z;
    const d = Math.hypot(dx, dz) || 1e-6;
    dx /= d;
    dz /= d;
    const speed = (PK_RUN + (this.o.noFlow ? 0 : FLOW_SPEED * pk.flow)) * this.off.k;
    // Una persona no espera en el mismo borde: se queda en medio de donde está y, cuando toca, coge carrerilla.
    const person = !!this.o.hands;
    const soon = person ? 280 : 0;
    inp.jump = inp.crouchPressed = false;
    inp.crouch = false;
    let v = speed;
    if (gadgetFx.bounce.n !== this.bounceN) {
      this.bounceN = gadgetFx.bounce.n;
      this.bounced = true;
      if (this.o.trace) this.say(`bota (${gadgetFx.bounce.up.toFixed(1)} m/s) en ${b.y.toFixed(1)}`);
    }
    const g = 15;
    if (leg.k === "chimney") {
      // Entre dos paredes: hacia la que se va; el salto, al tocarla. A lo largo, en medio.
      const c = leg.c as [number, number];
      const yaw = (Number(leg.yaw) * Math.PI) / 180;
      const nx = Math.sin(yaw), nz = Math.cos(yaw); // de una pared a la otra
      const side = (b.x - c[0]) * nx + (b.z - c[1]) * nz;
      const lax = c[0] - b.x + side * nx, laz = c[1] - b.z + side * nz; // lo que falta para estar en medio, a lo largo
      const vn = b.vx * nx + b.vz * nz;
      const out = (leg.p[0] - c[0]) * nx + (leg.p[2] - c[1]) * nz > 0 ? 1 : -1;
      let s = out;
      v = 3;
      if (b.grounded && b.y < leg.p[1] - 1) {
        if (Math.hypot(lax, laz) > 0.35 || Math.hypot(b.vx, b.vz) > 3.4) s = 0;
        else {
          s = -out;
          if (this.t - this.jumpT > 0.4) {
            inp.jump = true;
            this.jumpT = this.t;
          }
        }
      } else if (pk.move === "wallup") {
        // Con los pies en la pared: al acabarse el impulso, de un salto a la otra.
        if (b.vy < 1.4 && this.t - this.jumpT > 0.2) {
          inp.jump = true;
          this.jumpT = this.t;
        }
      } else if (pk.move === "none") {
        s = vn >= 0 ? 1 : -1;
        if (b.y > leg.p[1] - 2.2) s = out; // ya se llega al canto del de fuera
        else if (Math.abs(side) > 0.3 && Math.sign(side) === s && this.t - this.jumpT > 0.25 && b.vy < 1.6) {
          inp.jump = true;
          this.jumpT = this.t;
        }
      }
      if (person) {
        // Como la haría cualquiera: tirando siempre hacia la de fuera y dándole a saltar en cada pared; arriba, a su sitio.
        const up = b.y > leg.p[1] - 1.2 && pk.move !== "wallup";
        const at = b.grounded || pk.move === "wallup" || (Math.abs(side) > 0.35 && b.vy < 3);
        inp.jump = !up && pk.move !== "climb" && pk.move !== "mantle" && at && this.t - this.jumpT > 0.3;
        if (inp.jump) this.jumpT = this.t;
        if (!up || pk.move === "hang") {
          const wx = nx * out + lax * 1.5, wz = nz * out + laz * 1.5, l = Math.hypot(wx, wz);
          dx = wx / l;
          dz = wz / l;
          v = speed;
        } else v = Math.min(speed, d * 4);
      } else if (pk.move === "hang" || pk.move === "climb") {
        dx = -pk.nx;
        dz = -pk.nz;
      } else {
        const wx = nx * s * 3 + lax * 4, wz = nz * s * 3 + laz * 4;
        const l = Math.hypot(wx, wz) || 1;
        v = Math.min(3.5, l);
        dx = wx / l;
        dz = wz / l;
      }
    } else if (leg.k === "ride") {
      // Montado: quieto en el vagón hasta que toca bajarse.
      v = Math.min(2, d * 3);
    } else if (leg.k === "wind") {
      v = Math.min(speed, d * 5);
    } else if (leg.k === "zip" && b.grounded) {
      // Debajo del cable: arriba.
      v = Math.min(speed, d * 5);
      if (d < 0.9 && this.t - this.jumpT > 0.4) {
        inp.jump = true;
        this.jumpT = this.t;
      }
    } else if (b.grounded && pk.move !== "hang") {
      // Al borde (o contra algo alto): salta.
      const ahead = 0.32 + speed * dt + this.off.early;
      const edge = floorAt(b.x + dx * ahead, b.z + dz * ahead, b.y + 0.5) < b.y - 0.5;
      const up = ty - b.y;
      const wall = up > 1.35 && d < 1.6 + Math.max(0, up - 1.35);
      const onIt = Math.abs(b.y - ty) < 0.3 && d < 1.2;
      // De una punta a la otra de lo mismo (una viga, un tablero largo) no se salta: se corre.
      const along = Math.abs(b.y - ty) < 0.3 && this.route[this.i - 1]?.on === leg.on && this.route[this.i - 1]?.k !== "bounce" && d < 7 && !leg.mover;
      const home = person && !this.started && (leg.mover || leg.wait) && !leg.stand && !onIt && !along ? this.route[this.i - 1] : undefined;
      if (home && !ready(leg, edgeOf(b, dx, dz), clock + soon)) {
        // A esperar en medio.
        const [hx, , hz] = where(home, clock + 100);
        const e = Math.hypot(hx - b.x, hz - b.z);
        dx = (hx - b.x) / (e || 1);
        dz = (hz - b.z) / (e || 1);
        v = e > 0.35 ? Math.min(speed, e * 5) : 0;
      } else if (home) this.started = true;
      else if ((edge || wall) && !onIt && !along && this.t - this.jumpT > 0.25 && (person || ready(leg, b, clock))) {
        inp.jump = true;
        this.jumpT = this.t;
      } else if (edge && !onIt && !along && !person && !ready(leg, b, clock)) {
        // A esperar en el mismo borde, no un metro antes.
        v = floorAt(b.x + dx * 0.42, b.z + dz * 0.42, b.y + 0.5) < b.y - 0.5 ? 0 : 1.2;
      }
      // Cerca del sitio, sin pasarse.
      if (onIt && next === undefined) v = Math.min(speed, d * 5);
    } else if (!b.grounded && pk.move === "none") {
      // En el aire: a llegar justo (lo que falta, en lo que queda de vuelo hasta esa altura).
      const h = b.y - ty;
      const disc = b.vy * b.vy + 2 * g * h;
      const left = disc > 0 ? (b.vy + Math.sqrt(disc)) / g : 0;
      if (left > 0.05 && leg.k !== "wallrun") v = Math.min(speed, Math.max(0, d / left) * 1.15);
      if (b.vy < -10 && Math.abs(h) < 6) inp.crouchPressed = Math.floor(this.t / 0.2) !== Math.floor((this.t - dt) / 0.2);
    } else if (pk.move === "wallrun") {
      const jumpOff = leg.k === "wallrun" || d < 4.5;
      if (jumpOff && pk.t > Number(leg.hold ?? 0.75) && this.t - this.jumpT > 0.3) {
        inp.jump = true;
        this.jumpT = this.t;
      }
    }
    // Lo que pasa de largo (el tren): se espera en el borde a que llegue.
    if (leg.stand && person) {
      // Una persona elige un vagón, da un salto corto hacia donde va a estar y no lo suelta de vista.
      const fly = 0.62;
      if (this.board && b.grounded && this.t - this.board.t > 0.45) this.board = null;
      // ¿Está ya en uno, sea el que sea?
      const on = b.grounded && Math.abs(b.y - ty) < 0.3 ? (leg.mover as string[]).find((id) => ((leg.taken = id), near2(leg, b, clock) < 1.5)) : undefined;
      if (on) {
        leg.p = where(leg, clock);
        v = 0;
      } else if (!this.board && b.grounded) {
        const [sx, sz] = leg.stand as [number, number];
        const e = Math.hypot(sx - b.x, sz - b.z);
        dx = (sx - b.x) / (e || 1);
        dz = (sz - b.z) / (e || 1);
        v = e > 0.3 ? Math.min(speed, e * 4) : 0;
        inp.jump = false;
        for (const id of leg.mover as string[]) {
          if (e > 0.7 || this.board) break;
          leg.taken = id;
          const q = where(leg, clock + (0.15 + fly) * 1000);
          if (Math.hypot(q[0] - b.x, q[2] - b.z) < 2.7) this.board = { id, t: this.t };
        }
        if (this.board) {
          inp.jump = true;
          this.jumpT = this.t;
        }
      }
      if (this.board) {
        leg.taken = this.board.id;
        const left = Math.max(0.1, 0.15 + fly - (this.t - this.board.t));
        const q = where(leg, clock + left * 1000);
        const l = Math.hypot(q[0] - b.x, q[2] - b.z);
        dx = (q[0] - b.x) / (l || 1);
        dz = (q[2] - b.z) / (l || 1);
        v = Math.min(speed, (l / left) * 1.3);
      }
    } else if (leg.stand && b.grounded && !inp.jump) {
      const [sx, sz] = leg.stand as [number, number];
      const e = Math.hypot(sx - b.x, sz - b.z);
      dx = (sx - b.x) / (e || 1);
      dz = (sz - b.z) / (e || 1);
      v = Math.min(speed, e * 6);
      if (ready(leg, b, clock + (person ? 130 : 0)) && e < 0.8) {
        const q = where(leg, clock + 600);
        const l = Math.hypot(q[0] - b.x, q[2] - b.z);
        dx = (q[0] - b.x) / l;
        dz = (q[2] - b.z) / l;
        v = person ? Math.min(speed, l / 0.5) : speed;
        inp.jump = true;
        this.jumpT = this.t;
      }
    }
    // Un péndulo que cruza, o una racha: se espera quieto en su sitio y se sale de una vez.
    if ((leg.clear || leg.gust || leg.blades) && !this.started && b.grounded) {
      if (ready(leg, b, clock + (person ? 130 : 0))) this.started = true;
      else {
        v = 0;
        inp.jump = false;
      }
    }
    inp.wantX = dx * v;
    inp.wantZ = dz * v;
    inp.yaw = Math.atan2(-dx, -dz);
  }

  after(b: Body, pk: Parkour, dt: number) {
    if (this.done) return;
    const leg = this.route[this.i]!;
    const next = this.route[this.i + 1];
    if (pk.fall) {
      this.say(`caída de verdad (${pk.fall}) en ${b.y.toFixed(1)}`);
      pk.fall = "";
    }
    this.t += dt;
    this.legT += dt;
    if (Number.isNaN(this.py)) this.py = b.y;
    const { out } = this;
    if (Math.hypot(b.vx, b.vz) > 3 || Math.abs(b.y - this.py) / dt > 2 || pk.move === "zip") this.fast += dt;
    this.py = b.y;
    out.moves.set(pk.move, (out.moves.get(pk.move) ?? 0) + dt);
    out.y = Math.max(out.y, b.y);
    out.secs = Math.round(this.t * 100) / 100;
    out.moving = Math.round((this.fast / Math.max(this.t, dt)) * 100) / 100;
    // ¿Ya está en su sitio?
    const there = Math.abs(b.y - leg.p[1]) < 0.35 && Math.hypot(leg.p[0] - b.x, leg.p[2] - b.z) < Number(leg.near ?? 1.3);
    const deg = (Math.atan2(b.x - AX, b.z - AZ) * 180) / Math.PI;
    const passed = leg.k === "ride" && Math.abs(((deg - Number(leg.until) + 540) % 360) - 180) < 8;
    const arrived = leg.k === "ride" ? passed : leg.k === "bounce" ? this.bounced && Math.abs(b.y - leg.p[1]) < 2.5 : leg.k === "zip" ? pk.move === "zip" : leg.k === "wind" ? b.y > Number(leg.top) - 0.4 : there && (b.grounded || pk.move === "roll");
    if (arrived) {
      this.bounced = false;
      out.legSecs.push(Math.round(this.legT * 100) / 100);
      if (leg.taken && next?.k === "ride") next.taken = leg.taken;
      if (this.o.trace) this.say(`${this.i} ${leg.k} ${leg.on ?? ""} y=${b.y.toFixed(2)} v=${Math.hypot(b.vx, b.vz).toFixed(1)} ritmo=${pk.flow.toFixed(2)} (${this.legT.toFixed(2)} s)`);
      this.i++;
      this.roll();
      // Con la racha: una vez en la viga, hasta el final.
      this.started = !!leg.gust && !!next?.gust;
      this.legT = 0;
      out.leg = this.i;
      out.done = this.done;
      return;
    }
    // Si la pared por la que se corre lo ha cogido antes de tiempo (cayendo en el sitio de al lado), tanto mejor.
    const ahead = pk.move === "wallrun" && leg.k === "run" ? [1, 2].find((k) => this.route[this.i + k]?.k === "wallrun" && this.i + k < this.to) : undefined;
    if (ahead) {
      this.i += ahead;
      this.legT = 0;
      return;
    }
    const late = this.legT > Number(leg.max ?? 14);
    if (late || b.y < Math.min(leg.p[1], this.route[this.i - 1]?.p[1] ?? 0) - 9) {
      this.say(`✗ tramo ${this.i} (${leg.k} ${leg.on ?? ""}): ${late ? "no llega" : "se cae"}; está en (${b.x.toFixed(1)}, ${b.y.toFixed(1)}, ${b.z.toFixed(1)}), iba a (${leg.p.join(", ")}) [${pk.move}]`);
      this.failed = true;
      this.out.fell = !late;
    }
  }
}

const gauss = (rnd: () => number) => Math.sqrt(-2 * Math.log(1 - rnd() * 0.9999)) * Math.cos(2 * Math.PI * rnd());

/** De lo que decide el robot a lo que harían unas manos de persona. */
class Fingers {
  private q: { t: number; x: number; z: number }[] = [];
  private jumps: number[] = [];
  private off = 0;
  private t = 0;
  constructor(readonly h: Hands, readonly rnd: () => number) {}

  apply(b: Body, inp: ParkourInput, speed: number, dt: number) {
    const { h, rnd, q } = this;
    this.t += dt;
    q.push({ t: this.t, x: inp.wantX / speed, z: inp.wantZ / speed });
    while (q.length > 1 && q[1]!.t <= this.t - h.delay) q.shift();
    if (inp.jump) {
      // Corriendo, el borde se ve venir: solo falla en unas centésimas. Parado, se tarda en reaccionar.
      const still = Math.hypot(b.vx, b.vz) < 1.5;
      this.jumps.push(this.t + (still ? h.delay : 0) + Math.max(0, (gauss(rnd) + 1) * h.press));
    }
    inp.jump = this.jumps.length > 0 && this.t >= this.jumps[0]!;
    if (inp.jump) this.jumps.shift();
    let { x, z } = q[0]!;
    const m = Math.hypot(x, z);
    this.off += -this.off * dt * 1.5 + gauss(rnd) * h.wobble * Math.sqrt(3 * dt);
    if (m < (h.keys ? 0.4 : 0.12)) x = z = 0;
    else {
      const k = (h.keys ? 1 : Math.min(1, Math.max(0.25, Math.round((m + 0.05 * gauss(rnd)) * 4) / 4))) / m;
      const a = (this.off * Math.PI) / 180, c = Math.cos(a) * k, s = Math.sin(a) * k;
      [x, z] = [x * c - z * s, x * s + z * c];
    }
    inp.wantX = x * speed;
    inp.wantZ = z * speed;
    if (x || z) inp.yaw = Math.atan2(-x, -z);
  }
}

/** Una partida sin navegador: de `from` a `to`, con el mismo cuerpo y los mismos cacharros que el juego. */
export function play(legs: Leg[], o: PlayOptions = {}): Climbed {
  const dt = 1 / (o.hz ?? 60);
  let clock = 1_000_000 + (o.t0 ?? 0) * 1000;
  gadgetClock.now = () => clock;
  resetGadgets();
  tickMovers(clock);
  tickMovers(clock);
  const from = o.from ?? 0;
  const pilot = new Pilot(legs, o);
  const prev = pilot.route[from - 1];
  const start: [number, number, number] = o.at ?? (prev ? [...where(prev, clock)] : [AX, 0, AZ + 13.5]);
  const b: Body = createBody(...start);
  placeBody(b, ...start);
  if (!o.at && (prev?.k === "bounce" || prev?.k === "wind")) {
    // Cayendo en lo que bota, o en lo alto del chorro de aire.
    b.y = prev.k === "wind" ? Number(prev.top) - 0.8 : b.y + 0.6;
    b.grounded = false;
    b.jumped = true;
    b.airTime = 0.3;
  }
  b.own = true;
  const pk: Parkour = createParkour();
  resetParkour(pk, b);
  pk.fluid = true;
  const inp: ParkourInput = { wantX: 0, wantZ: 0, jump: false, crouch: false, crouchPressed: false, yaw: 0 };
  const fingers = o.hands ? new Fingers(o.hands, dice((o.human ?? 1) * 7 + 13)) : null;
  while (!pilot.done && !pilot.failed && pilot.t < (o.secs ?? 400)) {
    pilot.before(b, pk, inp, dt, clock);
    fingers?.apply(b, inp, PK_RUN + FLOW_SPEED * pk.flow, dt);
    clock += dt * 1000;
    gadgetsBefore(b, pk, dt);
    parkourStep(pk, b, inp, dt, -96, 160);
    gadgetsAfter(b, pk);
    pilot.after(b, pk, dt);
    o.each?.(b, pk, dt);
  }
  return pilot.out;
}

/**
 * Una partida como la de una persona: al caerse, vuelve al sitio de antes y sigue. Cuántas veces se cae en cada
 * tramo, y cuántas lo intenta (lo de quedarse atascado no cuenta: una persona da un paso).
 */
export function session(legs: Leg[], seed: number, from: number, to: number, o: PlayOptions = {}): { falls: number[]; tries: number[]; secs: number } {
  const falls = new Array<number>(legs.length).fill(0), tries = new Array<number>(legs.length).fill(0);
  let i = from, n = 0, secs = 0;
  while (i < to && n < 400) {
    const r = play(legs, { ...o, human: seed * 1000 + n++, from: i, to, t0: secs + seed * 3.7 });
    secs += r.secs;
    for (let k = i; k <= Math.min(r.leg, to - 1); k++) tries[k]!++;
    if (r.done) break;
    if (r.fell) falls[r.leg]!++;
    // De vuelta: un par de sitios antes.
    i = Math.max(from, r.leg - 1);
  }
  return { falls, tries, secs };
}

/** Lo que se ve y lo que se pulsa: hacia dónde (de 0 a 1 en cada eje del lugar), y el salto. */
export interface Seen {
  t: number;
  b: Body;
  pk: Parkour;
}
export type Act = (s: Seen) => { x: number; z: number; jump?: boolean };

/** Alguien que hace siempre lo mismo (`act`), sin saber la ruta: hasta que `end` diga algo o pasen `secs`. Para ver si una mecánica sale a la primera. */
export function live<T>(at: readonly [number, number, number], act: Act, end: (s: Seen) => T | undefined, o: { t0?: number; hz?: number; secs?: number; v?: [number, number, number] } = {}): T | undefined {
  const dt = 1 / (o.hz ?? 60);
  let clock = 1_000_000 + (o.t0 ?? 0) * 1000;
  gadgetClock.now = () => clock;
  resetGadgets();
  tickMovers(clock);
  tickMovers(clock);
  const b = createBody(...at);
  placeBody(b, ...at);
  b.own = true;
  const pk = createParkour();
  resetParkour(pk, b);
  pk.fluid = true;
  if (o.v) [b.vx, b.vy, b.vz] = o.v;
  const inp: ParkourInput = { wantX: 0, wantZ: 0, jump: false, crouch: false, crouchPressed: false, yaw: 0 };
  const s: Seen = { t: 0, b, pk };
  while (s.t < (o.secs ?? 6)) {
    const a = act(s), v = PK_RUN + FLOW_SPEED * pk.flow;
    inp.wantX = a.x * v;
    inp.wantZ = a.z * v;
    inp.jump = !!a.jump;
    if (a.x || a.z) inp.yaw = Math.atan2(-a.x, -a.z);
    clock += dt * 1000;
    gadgetsBefore(b, pk, dt);
    parkourStep(pk, b, inp, dt, -96, 160);
    gadgetsAfter(b, pk);
    s.t += dt;
    const r = end(s);
    if (r !== undefined) return r;
  }
  return undefined;
}

const _at = moverRest();
/** Lo que se mueve de este tramo: uno o, de varios iguales (los vagones), en el que se va. */
const moverOf = (leg: Leg): string | undefined => (Array.isArray(leg.mover) ? String(leg.taken ?? leg.mover[0]) : leg.mover ? String(leg.mover) : undefined);

/** Dónde está lo de este tramo: en su sitio o, si se mueve, donde estará a esa hora. */
function where(leg: Leg, ms: number): [number, number, number] {
  const id = moverOf(leg);
  const m = id ? defs.get(id) : undefined;
  if (!m) return leg.p;
  moverAt(m.def, ms, m.yaw, _at);
  return [m.p[0]! + _at.dx, m.p[1]! + m.top + _at.dy, m.p[2]! + _at.dz];
}

/** ¿Se puede salir ya? Lo que se mueve tiene que estar cerca; el péndulo, lejos y yéndose; la racha, acabada. */
function ready(leg: Leg, b: { x: number; y: number; z: number }, ms: number): boolean {
  if (leg.clear) {
    const q = defs.get(String(leg.clear))!;
    const off = (t: number) => {
      moverAt(q.def, t, q.yaw, _at);
      return Math.hypot(_at.dx, _at.dz);
    };
    // Dentro de lo que se tarda en llegar debajo, que no esté pasando por el medio.
    const eta = (Math.hypot(q.p[0]! - b.x, q.p[2]! - b.z) / 6.3) * 1000;
    for (let k = -350; k <= 350; k += 50) if (off(ms + eta + k) < 2.1) return false;
  }
  if (leg.gust) {
    const g = leg.gust as GustDef;
    if (gustAt(g, ms) > 0 || gustIn(g, ms) < 2.6) return false;
  }
  if (leg.blades) {
    // Del buje, por el aspa que vaya a apuntar hacia allí al llegar a su punta.
    const q = defs.get(String(leg.blades))!;
    const to = Math.atan2(leg.p[0] - b.x, leg.p[2] - b.z);
    moverAt(q.def, ms + 350, 0, _at);
    const off = ((((to - _at.yaw) % (Math.PI / 2)) + Math.PI) % (Math.PI / 2)) - 0; // cada cuarto de vuelta, un aspa
    if (Math.min(off, Math.PI / 2 - off) > 0.22) return false;
  }
  // Desde algo que se mueve: cuando ha acercado lo bastante.
  if (leg.wait && Math.hypot(leg.p[0] - b.x, leg.p[2] - b.z) > Number(leg.wait)) return false;
  if (!leg.mover) return true;
  if (Array.isArray(leg.mover)) {
    // De varios iguales, el primero que venga.
    for (const id of leg.mover) {
      leg.taken = id;
      if (near(leg, b, ms)) return true;
    }
    return false;
  }
  return near(leg, b, ms);
}

function near(leg: Leg, b: { x: number; y: number; z: number }, ms: number): boolean {
  // Al llegar (lo que dura un salto), a tiro.
  const reach = Number(leg.reach ?? 4.2), rise = Number(leg.rise ?? 1.6);
  const p = where(leg, ms + 600);
  return Math.hypot(p[0] - b.x, p[2] - b.z) < reach && p[1] - b.y < rise && where(leg, ms)[1] - b.y < rise + 0.4;
}

/** A cuánto está (de lado) lo de este tramo a esa hora. */
function near2(leg: Leg, b: Body, ms: number): number {
  const q = where(leg, ms);
  return Math.hypot(q[0] - b.x, q[2] - b.z);
}

const _edge = { x: 0, y: 0, z: 0 };
/** Por dónde saldría corriendo hacia allí: el borde de lo que pisa. */
function edgeOf(b: Body, dx: number, dz: number) {
  let k = 0;
  while (k < 3 && floorAt(b.x + dx * (k + 0.1), b.z + dz * (k + 0.1), b.y + 0.3) > b.y - 0.5) k += 0.1;
  _edge.x = b.x + dx * k;
  _edge.y = b.y;
  _edge.z = b.z + dz * k;
  return _edge;
}

/** Lo que falta de vuelo hasta esa altura (s). */
function fallTime(b: Body, y: number): number {
  const disc = b.vy * b.vy + 30 * (b.y - y);
  return disc > 0 ? Math.max(0, (b.vy + Math.sqrt(disc)) / 15) : 0;
}

/**
 * Solo en desarrollo: que suba el personaje del propio juego, para mirarlo o rodarlo (tools/cine). Desde la
 * consola, en Vertical: `(await import("/test/climb-bot.ts")).installPilot()`; con `false`, se deja de hacer.
 * Si falla un salto, vuelve al sitio de antes. La cámara mira hacia donde va, con calma.
 */
export function installPilot(o: PlayOptions | false = {}) {
  const g = globalThis as { __xenxoPilot?: unknown; __xenxoTeleport?: (p: [number, number, number], yaw?: number) => void };
  if (o === false) return void delete g.__xenxoPilot;
  learn(CLIMB);
  let pilot = new Pilot(ROUTE, o);
  const state = {
    get leg() {
      return pilot.i;
    },
    get done() {
      return pilot.done;
    },
    falls: 0,
    before(b: Body, pk: Parkour, inp: ParkourInput, dt: number, look: { yaw: number; pitch: number }) {
      pilot.before(b, pk, inp, dt, gadgetClock.now());
      if (pilot.done) return;
      // Hacia el sitio al que va (y, de reojo, al siguiente).
      const a = pilot.route[pilot.i]!, n = pilot.route[pilot.i + 1] ?? a;
      const x = a.p[0] * 0.65 + n.p[0] * 0.35 - b.x, z = a.p[2] * 0.65 + n.p[2] * 0.35 - b.z, y = a.p[1] * 0.65 + n.p[1] * 0.35 - b.y;
      const far = Math.hypot(x, z);
      if (far > 0.8) {
        const d = Math.atan2(-x, -z) - look.yaw;
        look.yaw += Math.atan2(Math.sin(d), Math.cos(d)) * Math.min(1, dt * 2.2);
      }
      const pitch = Math.max(-0.45, Math.min(0.35, Math.atan2(y, Math.max(3, far)) * 0.45 - 0.12));
      look.pitch += (pitch - look.pitch) * Math.min(1, dt * 1.8);
    },
    after(b: Body, pk: Parkour, dt: number) {
      pilot.after(b, pk, dt);
      if (!pilot.failed) return;
      state.falls++;
      const from = Math.max(0, pilot.i - 1);
      pilot = new Pilot(ROUTE, { ...o, from });
      if (from > 0) g.__xenxoTeleport?.([...ROUTE[from - 1]!.p] as [number, number, number], 0);
    },
  };
  g.__xenxoPilot = state;
  return state;
}
