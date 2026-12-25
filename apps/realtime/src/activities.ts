/**
 * Actividades de un lugar (búsquedas, carreras y marcadores): lo que guarda cada chunk y las
 * comprobaciones que hace antes de apuntar nada. El cliente solo dice «estoy aquí»; el servidor mira
 * dónde está de verdad (la última pose de esa sesión), el orden de la carrera y el reloj.
 *
 * Una búsqueda o una carrera se identifica por su dueño y su nombre (`<owner>:<id>`): lo de una
 * parcela no se mezcla con lo del sistema ni con lo de otra parcela.
 */

export const ACTIVITY_SCHEMA = `
  CREATE TABLE IF NOT EXISTS act_collected (
    sub TEXT NOT NULL, entity_id TEXT NOT NULL, set_key TEXT NOT NULL, ts INTEGER NOT NULL, PRIMARY KEY (sub, entity_id));
  CREATE TABLE IF NOT EXISTS act_hunt_done (
    set_key TEXT NOT NULL, sub TEXT NOT NULL, name TEXT NOT NULL, player_no INTEGER, ts INTEGER NOT NULL, PRIMARY KEY (set_key, sub));
  CREATE TABLE IF NOT EXISTS act_race_best (
    race_key TEXT NOT NULL, sub TEXT NOT NULL, name TEXT NOT NULL, player_no INTEGER, ms INTEGER NOT NULL, ts INTEGER NOT NULL,
    PRIMARY KEY (race_key, sub));
  CREATE INDEX IF NOT EXISTS act_race_best_ms ON act_race_best (race_key, ms);
  CREATE TABLE IF NOT EXISTS act_race_week (
    race_key TEXT NOT NULL, week TEXT NOT NULL, sub TEXT NOT NULL, name TEXT NOT NULL, player_no INTEGER, ms INTEGER NOT NULL, ts INTEGER NOT NULL,
    PRIMARY KEY (race_key, week, sub));
  -- El fantasma del n.º 1 de la semana (§7): la carrera grabada de quien va primero esta semana en
  -- cada carrera de salida conjunta (una por carrera; la de otra semana ya no se da).
  CREATE TABLE IF NOT EXISTS act_ghost (
    race_key TEXT PRIMARY KEY, week TEXT NOT NULL, sub TEXT NOT NULL, name TEXT NOT NULL, player_no INTEGER, ms INTEGER NOT NULL, lap TEXT NOT NULL, ts INTEGER NOT NULL);
  -- Botín de las carreras con cofre (§9 octies ter): qué arma salió, en qué carrera y cuándo. Lo pasa
  -- a la cuenta el Worker (POST /me/weapons/check).
  CREATE TABLE IF NOT EXISTS act_loot (sub TEXT NOT NULL, weapon TEXT NOT NULL, race_key TEXT NOT NULL, ts INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS act_loot_sub ON act_loot (sub);
`;

/** Semana ISO (UTC) de un instante: «2026-W44». Los marcadores semanales empiezan el lunes. */
export function isoWeek(t = Date.now()): string {
  const d = new Date(t);
  const day = (d.getUTCDay() + 6) % 7; // lunes = 0
  const thursday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day + 3));
  const firstThursday = new Date(Date.UTC(thursday.getUTCFullYear(), 0, 4));
  const week = 1 + Math.round(((thursday.getTime() - firstThursday.getTime()) / 86_400_000 - 3 + ((firstThursday.getUTCDay() + 6) % 7)) / 7);
  return `${thursday.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

/** Lunes 00:00 UTC de la semana de `t` (para filtrar por semana). */
export function weekStart(t = Date.now()): number {
  const d = new Date(t);
  const day = (d.getUTCDay() + 6) % 7;
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day);
}

/** Margen (m) sobre el radio del objeto o del punto: la pose llega cada 200 ms y el cliente interpola. */
export const NEAR_SLACK = 2.5;
/** Una pose más vieja que esto no vale como prueba de dónde está alguien. */
export const POSE_MAX_AGE_MS = 3000;
/** Más rápido que esto (m/s en línea recta entre puntos) es imposible a pie, incluso con impulso. */
export const MAX_SPEED = 14;
/** Una carrera sin terminar se cancela pasado este tiempo. */
export const RACE_TIMEOUT_MS = 30 * 60_000;

/*
 * Movimiento creíble (POSE): el servidor lleva, por sesión, cuánto se puede mover cada pose (un cubo
 * de metros que se rellena con el tiempo). Lo que se pasa de ahí es un SALTO: la pose se reparte igual
 * (ir junto a alguien, el arco de las gafas…), pero durante un rato no cuentan las actividades y la
 * carrera en curso se anula. La primera pose de una conexión es la llegada (portal, viaje): libre.
 */
/** Velocidad sostenida máxima (m/s), en horizontal: el coche (31 m/s) con margen. */
export const MAX_MOVE_SPEED = 40;
/** Lo que se puede avanzar de golpe (m): el arco de teletransporte de las gafas llega a unos 13 m. */
export const MOVE_BURST = 15;
/** Subidas y caídas (m de golpe y m/s): escaleras, pasarelas, saltos y caídas largas. */
export const MAX_CLIMB = 12;
export const FALL_SPEED = 60;
/** A pie, en una carrera: corriendo con las placas de impulso (12 m/s) y su margen. */
export const FOOT_SPEED = 16;
export const FOOT_BURST = 8;
/** Tras un salto, durante esto no se recoge nada ni se pasa por puntos de carrera. */
export const JUMP_COOLDOWN_MS = 15_000;
/** Más llegadas que esto de la misma cuenta en ARRIVALS_WINDOW_MS: la siguiente ya no es libre. */
export const ARRIVALS_FREE = 4;
export const ARRIVALS_WINDOW_MS = 120_000;

/** Lo que el servidor sabe del movimiento de una sesión (en memoria; se pierde al hibernar). */
export interface Move {
  p: [number, number, number];
  t: number;
  /** Metros que puede avanzar ahora sin que sea un salto. */
  budget: number;
  /** Lo mismo, a pie (para las carreras). */
  foot: number;
  /** Último salto (ms) o 0. */
  jumpAt: number;
}

/**
 * Apunta una pose y dice qué ha sido: `jump` (más lejos de lo posible) y `fast` (más rápida que a pie,
 * aunque no sea un salto). Modifica `m` en su sitio: sin objetos nuevos por pose.
 */
export function stepMove(m: Move, p: readonly number[], now: number): { jump: boolean; fast: boolean } {
  const dt = Math.min(10, Math.max(0, (now - m.t) / 1000));
  const dx = p[0]! - m.p[0], dz = p[2]! - m.p[2], dy = Math.abs(p[1]! - m.p[1]);
  const d = Math.hypot(dx, dz);
  m.budget = Math.min(MOVE_BURST, m.budget + MAX_MOVE_SPEED * dt);
  m.foot = Math.min(FOOT_BURST, m.foot + FOOT_SPEED * dt);
  let jump = false, fast = false;
  if (d > m.budget || dy > MAX_CLIMB + FALL_SPEED * dt) {
    jump = fast = true;
    m.jumpAt = now;
    m.budget = MOVE_BURST;
    m.foot = FOOT_BURST;
  } else {
    m.budget -= d;
    if (d > m.foot) {
      fast = true;
      m.foot = FOOT_BURST;
    } else m.foot -= d;
  }
  m.p[0] = p[0]!;
  m.p[1] = p[1]!;
  m.p[2] = p[2]!;
  m.t = now;
  return { jump, fast };
}
export const SCORES_LIMIT = 10;

export const activityKey = (owner: string, id: string) => `${owner}:${id}`;

/** ¿Está el punto `p` a menos de `r` m de `q` (con el margen)? En horizontal, y con 4 m de alto. */
export function near(p: number[], q: number[], r: number): boolean {
  const dx = p[0]! - q[0]!, dz = p[2]! - q[2]!, dy = Math.abs((p[1] ?? 0) - (q[1] ?? 0));
  const R = r + NEAR_SLACK;
  return dx * dx + dz * dz <= R * R && dy <= 4 + r;
}

/** Lo más deprisa que se puede subir de media (m/s): trepando, con camas elásticas y ventiladores, unos 2. */
export const MAX_RISE = 6;

/** Lo mínimo que puede durar una carrera: la suma de las rectas entre sus puntos, al máximo de velocidad (y subiendo, al de subir). */
export function minRaceMs(points: number[][]): number {
  let s = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!, b = points[i]!;
    s += Math.max(Math.hypot(b[0]! - a[0]!, b[2]! - a[2]!) / MAX_SPEED, (b[1]! - a[1]!) / MAX_RISE);
  }
  return Math.floor(s * 1000);
}

/** La carrera en curso de una sesión (se guarda en el adjunto del WebSocket: sobrevive a la hibernación). */
export interface RaceRun {
  key: string;
  race: string;
  owner: string;
  t0: number;
  /** Siguiente punto que toca: 1..n son los `cp` por orden; n + 1 es la meta. */
  next: number;
  /** Puntos `cp` de la carrera cuando empezó. */
  total: number;
}

/** Cuaternión unidad (o null si no se puede normalizar): los que llegan sin normalizar escalan el modelo. */
export function unitQuat(q: readonly number[]): [number, number, number, number] | null {
  const n = Math.hypot(q[0]!, q[1]!, q[2]!, q[3]!);
  if (!(n > 1e-6) || !Number.isFinite(n)) return null;
  return [q[0]! / n, q[1]! / n, q[2]! / n, q[3]! / n];
}

/* ------------------------------------------------------------------ */
/* Torres que se suben (climb@1, §9 undecies): hasta dónde ha llegado   */
/* ------------------------------------------------------------------ */

/** Una torre tal como la usa el servidor. */
export interface ClimbSpot {
  entity_id: string;
  owner: string;
  id: string;
  p: [number, number, number];
  radius: number;
  height: number;
}

/** Cómo va subiendo una sesión (en memoria: lo que vale se apunta al caerse, al irse y de vez en cuando). */
export interface ClimbRun {
  tower: string;
  /** Ha salido del suelo y sin saltos (el montacargas, un enlace): cuenta para el marcador. */
  clean: boolean;
  /** Cuándo dejó el suelo (ms), lo más alto que ha aguantado desde entonces y lo último apuntado (m). */
  t0: number;
  top: number;
  saved: number;
  savedAt: number;
  /** Las últimas alturas (ms, m): cuenta la que se aguanta un momento, no lo más alto de un salto. */
  last: { t: number; m: number }[];
}

export const newClimbRun = (tower: string): ClimbRun => ({ tower, clean: false, t0: 0, top: 0, saved: 0, savedAt: 0, last: [] });

/** Los ojos, sobre los pies (la pose es la de la cabeza). */
export const EYE_M = 1.6;
/** Por debajo de esto (m) se está en el suelo: ahí empieza la cuenta. */
const CLIMB_GROUND_M = 2;
/** Cuánto hay que aguantar a una altura para que cuente (ms). */
const CLIMB_HOLD_MS = 900;
/** Lo que se puede llevar subido como mucho: unos metros de golpe y tantos por segundo. */
const CLIMB_BURST_M = 18;
/** Cuándo se apunta sin haberse caído: cada tanto tiempo (ms) si ha subido bastante (m). */
const CLIMB_SAVE_MS = 20_000;
const CLIMB_SAVE_M = 5;
/** Y nunca más seguido que esto (ms), salvo arriba del todo. */
const CLIMB_SAVE_GAP_MS = 3000;

/** Una pose a `m` metros sobre el pie de la torre: cambia `r` y devuelve los metros que hay que apuntar (o null). */
export function stepClimb(r: ClimbRun, m: number, jump: boolean, now: number, height: number): number | null {
  if (jump) {
    r.clean = false;
    r.last.length = 0;
  }
  r.last.push({ t: now, m });
  while (r.last.length > 1 && now - r.last[1]!.t >= CLIMB_HOLD_MS) r.last.shift();
  if (m < CLIMB_GROUND_M) {
    // En el suelo: lo que llevara se apunta y se empieza de cero.
    const due = climbDue(r);
    r.clean = true;
    r.t0 = now;
    r.top = 0;
    if (due !== null || !r.savedAt) r.savedAt = now;
    return due;
  }
  if (r.clean && now - r.last[0]!.t >= CLIMB_HOLD_MS) {
    let held = Infinity;
    for (const l of r.last) if (l.m < held) held = l.m;
    held = Math.min(held, height);
    if (held > CLIMB_BURST_M + (MAX_RISE * (now - r.t0)) / 1000) {
      // Imposible: esta subida no cuenta (tampoco lo que llevara).
      r.clean = false;
      r.top = 0;
    } else if (held > r.top) r.top = held;
  }
  const since = now - r.savedAt;
  const done = r.top >= height - 1 && Math.floor(r.top + 0.05) > r.saved;
  if (!done && (since < CLIMB_SAVE_GAP_MS || !(m < r.top - 6 || (since >= CLIMB_SAVE_MS && r.top >= r.saved + CLIMB_SAVE_M)))) return null;
  const due = climbDue(r);
  if (due !== null) r.savedAt = now;
  return due;
}

/** Los metros enteros sin apuntar que lleva (y los da por apuntados), o null. */
export function climbDue(r: ClimbRun): number | null {
  const m = Math.floor(r.top + 0.05);
  if (m < CLIMB_GROUND_M || m <= r.saved) return null;
  r.saved = m;
  return m;
}
