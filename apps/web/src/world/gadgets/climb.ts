/**
 * Subir una torre (`climb@1`, docs/PROTOCOL.md §9 undecies): a qué altura va quien juega, en qué escenario,
 * hasta dónde ha llegado, lo que se cae y el montacargas, que lo devuelve al último rellano al que llegó.
 * Lo llama el jugador en cada frame (Player.tsx) y lo leen el HUD (hud/ClimbHud.tsx) y los dibujos
 * (Gadgets.tsx). React solo se entera de lo que cambia, unas pocas veces por segundo.
 *
 * Los metros del marcador los lleva el servidor con las poses (chunk-room.ts); aquí solo se enseñan.
 */
import { useSyncExternalStore } from "react";
import type { Body } from "../locomotion";
import type { Parkour } from "../parkour/moves";
import { climbAt, gadgetClock, type Climb } from "./physics";

/** Lo que hace la cámara (Player.tsx): cuánto se abre (grados) y cuánto se pone encima al caer (0–1). */
export const climbView = { fov: 0, fall: 0 };

/** Cuánto (s) tiene que quedarse algo entre la cámara y quien sube para que la cámara se acerque, y a qué ritmo (1/s) se acerca y se aleja. */
const CAM_HOLD = 0.1;
const CAM_IN = 11;
const CAM_OUT = 3;
/** Lo más que se acerca, y cuánto (s) se aguanta ahí sin ver a quien sube antes de ponerse aún más cerca. */
export const CAM_NEAR = 0.45;
const CAM_LOST = 0.35;
let hidden = 0;
let lost = 0;
/**
 * La distancia de la cámara en una torre (0–1, como `cameraReach`): `now`, la que lleva; `reach`, hasta
 * dónde llega sin nada por medio. Subiendo se pasa junto a mil cosas: si la cámara se le echara encima a
 * quien sube con cada una, daría un tirón por salto. Lo que tapa un instante no la mueve; lo que se queda,
 * la acerca poco a poco y no del todo: entre dos chimeneas, la espalda de quien sube llenaba la pantalla,
 * y desde dentro de lo que estorba se ve igual (las caras, por detrás, no se dibujan). Solo si aun así no
 * se le ve (`covered`: hay algo entre los dos que no contiene la cámara), se acerca hasta donde haga falta.
 */
export function climbReach(now: number, reach: number, dt: number, covered: () => boolean): number {
  if (reach >= CAM_NEAR) lost = 0;
  else if (lost < CAM_LOST) {
    lost = covered() ? lost + dt : 0;
    reach = CAM_NEAR;
  }
  hidden = reach < now - 0.02 ? hidden + dt : Math.max(0, hidden - dt * 2);
  if (reach >= now) return now + (reach - now) * Math.min(1, dt * CAM_OUT);
  return hidden >= CAM_HOLD ? now + (reach - now) * Math.min(1, dt * CAM_IN) : now;
}

/** Desde qué caída (m) se cuenta, y desde cuál la cámara mira abajo (y a qué velocidad, m/s). */
export const FALL_MIN = 6;
const LOOK_DOWN_M = 9;
const LOOK_DOWN_V = 15;
/** Hasta qué altura sobre el pie se está «abajo» (subir desde ahí es empezar de cero). */
const GROUND_M = 2;
/** Cuánto dura un aviso (ms). */
export const NOTE_MS = 3400;

export type ClimbNote =
  /** Se ha llegado a un escenario (`first`: por primera vez). */
  | { kind: "stage"; stage: number; first: boolean; at: number }
  /** Se ha caído `m` metros. */
  | { kind: "fall"; m: number; at: number }
  /** Arriba del todo. */
  | { kind: "top"; at: number };

/** En qué escenario se está a esa altura (0…): el último que empieza por debajo de los pies. */
export function stageAt(c: Pick<Climb, "stages">, metres: number): number {
  let n = 0;
  for (let i = 1; i < c.stages.length; i++) if (metres >= c.stages[i]!.y - 0.6) n = i;
  return n;
}

const KEY = "xenxo.torre.";
interface Saved {
  /** El escenario más alto al que se ha llegado y los metros más altos que se han pisado. */
  reached: number;
  best: number;
  top: boolean;
}
const saved = new Map<string, Saved>();
function savedOf(key: string): Saved {
  let s = saved.get(key);
  if (s) return s;
  s = { reached: 0, best: 0, top: false };
  try {
    const raw = JSON.parse(localStorage.getItem(KEY + key) ?? "null") as Partial<Saved> | null;
    if (raw) s = { reached: Math.max(0, Math.floor(Number(raw.reached) || 0)), best: Math.max(0, Number(raw.best) || 0), top: !!raw.top };
  } catch {
    // Sin almacenamiento (una ventana privada, las pruebas): solo esta visita.
  }
  saved.set(key, s);
  return s;
}
function save(key: string, s: Saved) {
  try {
    localStorage.setItem(KEY + key, JSON.stringify(s));
  } catch {
    // Nada: se queda para esta visita.
  }
}

class ClimbStore {
  /** La torre en la que se está (o null). */
  climb: Climb | null = null;
  /** Metros sobre su pie, el escenario y si se está en el suelo o en un rellano (donde para el montacargas). */
  metres = 0;
  stage = 0;
  stop = false;
  /** Lo guardado de esta torre. */
  reached = 0;
  best = 0;
  /** Se ha subido desde abajo sin montacargas ni saltos: cuenta para el marcador. */
  clean = false;
  /**
   * Lo que se pisa cuenta para el montacargas y para la marca: subiendo desde abajo o desde donde ha
   * dejado el montacargas. Quien aparece arriba de otra forma (al lado de una amistad, por un enlace) no
   * ha llegado aún: a partir de lo que suba después de pasar por un sitio al que ya había llegado, sí.
   */
  fair = false;
  note: ClimbNote | null = null;
  private version = 0;
  private listeners = new Set<() => void>();
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getVersion = () => this.version;
  bump() {
    this.version++;
    for (const fn of this.listeners) fn();
  }
}
export const climbing = new ClimbStore();
export function useClimbing() {
  useSyncExternalStore(climbing.subscribe, climbing.getVersion);
  return climbing;
}

/** El salto que viene es el del montacargas (`takeLift`). */
let lifted = false;
let peak = 0; // lo más alto desde el último suelo
let falling = false;
/** Ya estaba arriba del todo (la cima se celebra al llegar, cada vez que se sube). */
let onTop = false;
let lastBump = 0;
let lastY = 0;
let lastX = 0;
let lastZ = 0;

/** Cada frame: `b` es el cuerpo de quien juega. */
export function climbFrame(b: Body, pk: Parkour, dt: number) {
  const c = climbAt(b.x, b.y, b.z);
  const s = climbing;
  const now = gadgetClock.now();
  // Un salto (el montacargas, un enlace, volver a aparecer): no es haber subido.
  const jumped = Math.hypot(b.x - lastX, b.y - lastY, b.z - lastZ) > 4 + 45 * dt;
  lastX = b.x;
  lastY = b.y;
  lastZ = b.z;
  if (!c) {
    climbView.fov += (0 - climbView.fov) * Math.min(1, dt * 3);
    climbView.fall += (0 - climbView.fall) * Math.min(1, dt * 6);
    if (s.climb) {
      s.climb = null;
      s.clean = false;
      s.bump();
    }
    return;
  }
  const m = b.y - c.y;
  let news = s.climb?.id !== c.id;
  if (news) {
    const had = savedOf(c.key);
    s.climb = c;
    s.reached = Math.min(had.reached, c.stages.length - 1);
    s.best = had.best;
    s.note = null;
    s.clean = s.fair = false;
    peak = m;
  }
  if (jumped) {
    s.clean = false;
    s.fair = lifted;
    lifted = false;
    peak = m;
    falling = false;
  }
  const still = b.grounded || pk.move === "hang" || pk.move === "zip";
  if (!still) {
    if (m > peak) peak = m;
    else if (peak - m > FALL_MIN) falling = true;
  } else {
    if (falling && peak - m > FALL_MIN) {
      s.note = { kind: "fall", m: Math.round(peak - m), at: now };
      news = true;
    }
    falling = false;
    peak = m;
  }
  const stage = stageAt(c, m);
  if (b.grounded) {
    if (m < GROUND_M) s.clean = s.fair = true;
    // En un rellano o abajo: ahí para el montacargas.
    const stop = m < GROUND_M || Math.abs(m - c.stages[stage]!.y) < 0.6 || m > c.height - 0.6;
    if (stop !== s.stop) {
      s.stop = stop;
      news = true;
    }
    const had = savedOf(c.key);
    if (!s.fair && m <= had.best + 0.5) s.fair = true;
    if (stage !== s.stage) {
      if (stage > s.stage && !jumped && Math.abs(m - c.stages[stage]!.y) < 0.6) s.note = { kind: "stage", stage, first: s.fair && stage > had.reached, at: now };
      s.stage = stage;
      news = true;
    }
    const top = m > c.height - 0.6;
    if (top && !onTop && s.fair) {
      s.note = { kind: "top", at: now };
      news = true;
    }
    onTop = top;
    if (s.fair && (stage > had.reached || m > had.best + 0.5 || (top && !had.top))) {
      had.reached = Math.max(had.reached, stage);
      had.best = Math.max(had.best, Math.min(c.height, m));
      had.top ||= top;
      s.reached = had.reached;
      s.best = had.best;
      save(c.key, had);
      news = true;
    }
  }
  s.metres = m;
  if (news || now - lastBump > 200 || now < lastBump) {
    lastBump = now;
    s.bump();
  }
  // La cámara: con el ritmo se abre un poco; cayendo de alto, más, y se pone encima.
  const fast = -b.vy > LOOK_DOWN_V && peak - m > LOOK_DOWN_M;
  const wide = pk.fluid ? pk.flow * 5 + (pk.move === "zip" ? 5 : 0) + Math.min(9, Math.max(0, -b.vy - 12) * 0.7) + Math.min(6, Math.max(0, b.vy - 8) * 0.7) : 0;
  climbView.fov += (wide - climbView.fov) * Math.min(1, dt * 4);
  climbView.fall += ((fast && !still ? 1 : 0) - climbView.fall) * Math.min(1, dt * (fast ? 2.4 : 7));
  if (climbView.fall < 0.002) climbView.fall = 0;
}

/**
 * El montacargas: adónde lleva desde aquí (el último escenario al que se ha llegado), o null si no se
 * puede: solo para abajo y en los rellanos, y hacia arriba.
 */
export function liftTo(s: ClimbStore = climbing): { stage: number; p: [number, number, number]; yaw: number } | null {
  const c = s.climb;
  if (!c || !s.stop || s.reached <= s.stage) return null;
  const st = c.stages[s.reached];
  if (!st?.at) return null;
  return { stage: s.reached, p: [st.at[0], st.at[1], st.at[2]], yaw: st.yaw ?? 0 };
}

/** Cogerlo: adónde lleva (quien llama aparece allí), y el salto cuenta como suyo. */
export function takeLift(): { stage: number; p: [number, number, number]; yaw: number } | null {
  const to = liftTo();
  if (to) lifted = true;
  return to;
}
