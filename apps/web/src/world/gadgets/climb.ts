/**
 * Subir una torre (`climb@1`, docs/PROTOCOL.md §9 undecies): a qué altura va quien juega, en qué escenario,
 * hasta dónde ha llegado, lo que se cae y el montacargas, que lo devuelve al último rellano al que llegó.
 * Lo llama el jugador en cada frame (Player.tsx) y lo leen el HUD (hud/ClimbHud.tsx) y los dibujos
 * (Gadgets.tsx). React solo se entera de lo que cambia, unas pocas veces por segundo.
 *
 * Los metros del marcador los lleva el servidor con las poses (chunk-room.ts); aquí solo se enseñan.
 */
import { useSyncExternalStore } from "react";
import { BODY_RADIUS, type Body } from "../locomotion";
import type { Parkour } from "../parkour/moves";
import { climbAt, gadgetClock, gadgetFx, type Climb } from "./physics";

/** Lo que hace la cámara (Player.tsx): cuánto se abre (grados), cuánto se pone encima al caer y cuánto de lejos va (0–1). */
export const climbView = { fov: 0, fall: 0, far: 0 };

/** Cuánto más lejos va la cámara en una torre, con la pantalla a lo ancho y con la del móvil de pie (el ancho entre el alto). */
const CAM_FAR = [1.25, 1.65];
const CAM_FAR_ASPECT = [1.3, 0.55];
/**
 * Por cuánto se multiplica la distancia de la cámara subiendo: hay que ver adónde se salta y dónde se pisa. En
 * un móvil de pie, con la de siempre, solo cabían dos metros de ancho: el sitio siguiente quedaba fuera.
 */
export function climbFar(aspect: number): number {
  const k = Math.min(1, Math.max(0, (CAM_FAR_ASPECT[0]! - aspect) / (CAM_FAR_ASPECT[0]! - CAM_FAR_ASPECT[1]!)));
  return 1 + climbView.far * (CAM_FAR[0]! + (CAM_FAR[1]! - CAM_FAR[0]!) * k - 1);
}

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

/** Corriendo por una pared, a cuánto de su cara se queda la cámara como poco (m) y a qué ritmo se aparta de ella y vuelve (1/s). */
const CAM_WALL = 0.45;
const CAM_ASIDE = 18;
const CAM_BACK = 5;
const aside = { x: 0, z: 0 };
/**
 * Corriendo por una pared, la cámara (`cam`, donde iría) resbala por delante de ella en vez de meterse detrás:
 * se corre pegado a la cara y basta con girar un poco hacia el salto que viene para quedarse sin ver la pared
 * (dentro de ella, o al otro lado). Al dejarla, vuelve poco a poco a su sitio.
 */
export function climbAside(pk: Pick<Parkour, "move" | "nx" | "nz" | "wallD">, cam: { x: number; z: number }, dt: number) {
  let push = 0;
  if (pk.move === "wallrun") push = Math.max(0, CAM_WALL - (cam.x * pk.nx + cam.z * pk.nz - pk.wallD + BODY_RADIUS));
  const k = Math.min(1, dt * (push ? CAM_ASIDE : CAM_BACK));
  aside.x += (push * pk.nx - aside.x) * k;
  aside.z += (push * pk.nz - aside.z) * k;
  if (Math.abs(aside.x) + Math.abs(aside.z) < 1e-3) return;
  cam.x += aside.x;
  cam.z += aside.z;
}

/** A qué ritmo gira sola (1/s, y rad/s como mucho), lo que tarda en arrancar y parar (1/s) y a partir de qué distancia del eje (m). */
const TURN_K = 6;
const TURN_MAX = 2.2;
const TURN_EASE = 10;
const TURN_MIN_R = 3;
/** Tras moverla quien juega, cuánto (s) se queda como la ha dejado. */
const TURN_WAIT = 0.7;
const turn = { at: NaN, x: 0, z: 0, owe: 0, fly: 0, v: 0, rest: 0, bounce: 0, sprung: false };
/**
 * Lo que gira la cámara en este frame (rad) subiendo una torre. Se sube dando vueltas a su eje, y de un salto al
 * siguiente había que girarla cada vez (en un móvil, con el mismo pulgar que salta). Lo que se avanza alrededor
 * del eje es justo lo que cambia de rumbo el salto siguiente: se gira eso, y al pisar, no en el aire (se
 * salta hacia donde se mira: girar a mitad de un salto lo torcería); botando, que no se llega a pisar, sí.
 * Por una pared, hasta mirar a lo largo de ella y no más: el salto con el que se acaba va por ahí (el resto,
 * al pisar). `yaw`: hacia dónde mira; `touched`: la está moviendo quien juega, y manda él.
 */
export function climbTurn(b: Pick<Body, "x" | "z" | "grounded">, pk: Pick<Parkour, "move" | "dx" | "dz">, dt: number, touched: boolean, yaw: number): number {
  const c = climbing.climb, T = turn;
  const dx = c ? b.x - c.x : 0, dz = c ? b.z - c.z : 0;
  const jumped = Math.hypot(b.x - T.x, b.z - T.z) > 0.5 + 30 * dt;
  T.x = b.x;
  T.z = b.z;
  const bounced = gadgetFx.bounce.n !== T.bounce;
  T.bounce = gadgetFx.bounce.n;
  if (!c || jumped || dx * dx + dz * dz < TURN_MIN_R * TURN_MIN_R) {
    // Fuera de ella, pegado al eje o llegado de un salto (el montacargas, un enlace): nada que girar.
    T.at = NaN;
    T.owe = T.fly = T.v = 0;
    return 0;
  }
  const a = Math.atan2(dx, dz);
  const d = Number.isNaN(T.at) ? 0 : Math.atan2(Math.sin(a - T.at), Math.cos(a - T.at));
  T.at = a;
  const held = b.grounded || pk.move !== "none" || gadgetFx.lift;
  if (held) T.sprung = false;
  else if (bounced) T.sprung = true;
  T.fly += d;
  if (held || bounced) {
    T.owe += T.fly;
    T.fly = 0;
  }
  if (touched) T.rest = TURN_WAIT;
  else T.rest -= dt;
  if (T.rest > 0) {
    T.owe = T.fly = T.v = 0;
    return 0;
  }
  const owe = held || T.sprung ? T.owe : 0;
  // Lo que queda hasta mirar a lo largo de la pared, si se va por una (y sin pasarse por la inercia).
  let lo = -Infinity, hi = Infinity;
  if (pk.move === "wallrun") {
    const along = Math.atan2(-pk.dx, -pk.dz) - yaw;
    const left = Math.atan2(Math.sin(along), Math.cos(along));
    lo = Math.min(0, left);
    hi = Math.max(0, left);
  }
  const want = Math.max(-TURN_MAX, Math.min(TURN_MAX, Math.max(lo, Math.min(hi, owe)) * TURN_K));
  T.v += (want - T.v) * Math.min(1, dt * TURN_EASE);
  const step = Math.max(lo, Math.min(hi, T.v * dt));
  T.owe -= step;
  return step;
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
  climbView.far += ((c ? 1 : 0) - climbView.far) * Math.min(1, dt * 1.6);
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
