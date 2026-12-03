/**
 * Mi carrera grabada, para el fantasma del n.º 1 de la semana (§7): mientras corro en coche una ronda
 * de salida conjunta, dónde va el coche cada décima de segundo desde la salida (con la hora del
 * servidor, la misma con la que se dibujará) y, por los avisos ROUND, cuándo paso por cada puerta.
 * Si con mi llegada soy el n.º 1 de la semana, el servidor la pide (RACE `finish` con `ghost`) y se
 * manda una sola vez con GHOST_PUT; si no, se tira al empezar otra ronda.
 *
 * Sin Three.js, React ni red (se prueba en Node: test/ghost.mts): Ghost.tsx le pasa el coche en cada
 * frame (`frame`) y lo que hay que mandar lo manda activity-store.ts.
 */
import { encodeGhost, GHOST_HZ, GHOST_MAX_FRAMES, GHOST_STRIDE, msg, type ClientMessage, type RoundEntrant } from "@xenxo/protocol";
import type { RoundPayload } from "./round";

/** Lo que se lee del coche (CarSim.state). */
export interface CarSample {
  x: number;
  y: number;
  z: number;
  qx: number;
  qy: number;
  qz: number;
  qw: number;
  speed: number;
}

/** Los avisos del fantasma llevan este prefijo en su id: sus errores no van al chat. */
export const GHOST_REF = "ghost_";

const STEP_MS = 1000 / GHOST_HZ;

const rec = {
  /** De qué ronda es (`dueño:carrera:ronda`); "" = de ninguna. */
  key: "",
  race: "",
  round: -1,
  /** Puertas de toda la carrera (vueltas × puertas por vuelta). */
  total: 0,
  /** Ocho valores por fotograma (x, y, z, giro y velocidad), uno cada 1/GHOST_HZ s desde la salida. */
  frames: [] as number[],
  /** El último frame visto: cuándo (ms desde la salida) y cómo iba el coche. */
  lastT: -1,
  last: new Float64Array(GHOST_STRIDE),
  /** Cuándo pasé por cada puerta (ms desde la salida), según el servidor. */
  gates: [] as number[],
  /** Ya se mandó (o se pidió y no había nada que mandar). */
  sent: false,
  /** Se mandó de verdad (GHOST_PUT). */
  put: false,
};
const cur = new Float64Array(GHOST_STRIDE);
let n = 0;

const keyOf = (p: Pick<RoundPayload, "owner" | "race" | "round">) => `${p.owner}:${p.race}:${p.round}`;

function start(p: RoundPayload, key: string) {
  rec.key = key;
  rec.race = p.race;
  rec.round = p.round;
  rec.total = p.laps * p.per_lap;
  rec.frames = [];
  rec.lastT = -1;
  rec.gates = [];
  rec.sent = false;
  rec.put = false;
}

export const ghostRecord = {
  /**
   * En cada frame: la ronda que se enseña, cuánto va desde su salida con la hora del servidor (ms) y
   * mi coche si voy sentado en él (si no, null: ese rato no se graba y luego se une en línea recta).
   * Solo graba mientras corro esa ronda.
   */
  frame(r: (RoundPayload & { mine: boolean; live: boolean }) | null, t: number, car: CarSample | null) {
    if (!r || !r.mine || !r.live || r.state !== "running" || !(t >= 0)) return;
    const key = keyOf(r);
    if (key !== rec.key) start(r, key);
    if (rec.sent || !car) return;
    cur[0] = car.x;
    cur[1] = car.y;
    cur[2] = car.z;
    // El giro, con el mismo signo que el anterior (q y −q son el mismo): entre dos fotogramas no da media vuelta.
    const dot = car.qx * rec.last[3]! + car.qy * rec.last[4]! + car.qz * rec.last[5]! + car.qw * rec.last[6]!;
    const s = rec.lastT >= 0 && dot < 0 ? -1 : 1;
    cur[3] = car.qx * s;
    cur[4] = car.qy * s;
    cur[5] = car.qz * s;
    cur[6] = car.qw * s;
    cur[7] = car.speed;
    for (let k = rec.frames.length / GHOST_STRIDE; k < GHOST_MAX_FRAMES && k * STEP_MS <= t; k++) {
      // Lo que toca entre el frame anterior y este (un frame largo o un rato fuera del coche, en línea recta).
      const f = rec.lastT < 0 || t <= rec.lastT ? 1 : Math.min(1, Math.max(0, (k * STEP_MS - rec.lastT) / (t - rec.lastT)));
      const at = rec.frames.length;
      for (let c = 0; c < GHOST_STRIDE; c++) rec.frames.push(rec.lastT < 0 ? cur[c]! : rec.last[c]! + (cur[c]! - rec.last[c]!) * f);
      const l = Math.hypot(rec.frames[at + 3]!, rec.frames[at + 4]!, rec.frames[at + 5]!, rec.frames[at + 6]!) || 1;
      for (let c = 3; c < 7; c++) rec.frames[at + c] = rec.frames[at + c]! / l;
    }
    rec.last.set(cur);
    rec.lastT = t;
  },

  /** Llega cómo va una ronda (ROUND): si es la que grabo, cuándo pasé por cada puerta. */
  gates(p: RoundPayload, mine: RoundEntrant | undefined) {
    if (keyOf(p) !== rec.key || !mine || mine.at === undefined) return;
    while (rec.gates.length < mine.gates) rec.gates.push(mine.at);
  },

  /**
   * He llegado y soy el n.º 1 de la semana (RACE `finish` con `ghost`): lo grabado, listo para
   * mandar (GHOST_PUT), con el tiempo que midió el servidor (`ms`); null si no hay nada que mandar.
   * El aviso de la meta llega antes que el ROUND con ella: la hora de la meta es la de la llegada.
   */
  want(race: string, ms: number | undefined): ClientMessage | null {
    if (rec.race !== race || rec.sent || ms === undefined) return null;
    rec.sent = true;
    if (rec.frames.length < 2 * GHOST_STRIDE) return null;
    if (rec.gates.length === rec.total - 1) rec.gates.push(ms);
    const lap = encodeGhost({ hz: GHOST_HZ, ms, gates: rec.gates, frames: rec.frames });
    rec.frames = [];
    rec.put = true;
    return msg("GHOST_PUT", { race, round: rec.round, lap }, { id: `${GHOST_REF}${++n}` }) as ClientMessage;
  },

  /** Lo grabado hasta ahora (para las pruebas). */
  peek: () => ({ key: rec.key, frames: rec.frames, gates: rec.gates, total: rec.total }),

  /** Si acabo de mandar mi carrera de esta carrera, de qué ronda era (el GHOST que llega es el mío); si no, null. */
  sentFor: (race: string): number | null => (rec.put && rec.race === race ? rec.round : null),
};

/** El mensaje que pide el fantasma de la semana de una carrera (contesta GHOST). */
export const askWeekly = (p: { owner: string; race: string }) => msg("GHOST_GET", p, { id: `${GHOST_REF}${++n}` }) as ClientMessage;
