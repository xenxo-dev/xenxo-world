/**
 * Lo del embudo que solo sabe el navegador: la primera carrera que se termina en él, los clips que
 * se comparten y si la visita es de alguien que ya vino otro día. Nunca quién: aquí se guarda lo que
 * queda por contar y va como parámetros en la siguiente petición que ya se hace (el arranque del
 * panel, el pase de un distrito o el WebSocket del nexo y la plaza), así que no cuesta ninguna
 * petición más. El servidor solo suma (contadores `return`, `race` y `clip` de ops.ts).
 */
import { loadPref, savePref } from "../config";

export interface FunnelSent {
  race: boolean;
  clips: number;
}

const NONE: FunnelSent = { race: false, clips: 0 };
/** Los clips que se cuentan de una vez (el servidor tampoco acepta más). */
export const MAX_CLIPS = 5;

let pending: FunnelSent = { ...NONE, ...loadPref<Partial<FunnelSent>>("funnel", NONE) };
/** Lo que va en una petición que aún no ha contestado: otra no lo lleva a la vez. */
let flying: FunnelSent | null = null;

function store() {
  savePref("funnel", pending);
}

export const funnel = {
  /** La primera carrera terminada en este navegador (first-steps.ts lo sabe: se marca una vez). */
  firstRace() {
    if (pending.race) return;
    pending = { ...pending, race: true };
    store();
  },
  /** Un clip que ha salido por el menú de compartir del sistema. */
  clipShared() {
    pending = { ...pending, clips: Math.min(pending.clips + 1, 50) };
    store();
  },
  /** Pone en la petición lo que queda por contar y devuelve lo puesto (null: nada). */
  attach(url: URL): FunnelSent | null {
    if (flying || (!pending.race && !pending.clips)) return null;
    const sent: FunnelSent = { race: pending.race, clips: Math.min(pending.clips, MAX_CLIPS) };
    if (sent.race) url.searchParams.set("race", "1");
    if (sent.clips) url.searchParams.set("clips", String(sent.clips));
    flying = sent;
    return sent;
  },
  /** La petición llegó (`ok`) o no: lo que llevaba queda contado o vuelve a esperar a la siguiente. */
  settle(sent: FunnelSent | null, ok: boolean) {
    if (!sent || flying !== sent) return;
    flying = null;
    if (!ok) return;
    pending = { race: pending.race && !sent.race, clips: Math.max(0, pending.clips - sent.clips) };
    store();
  },
};

/** El último día (UTC, como el del servidor) en que este navegador abrió xenxo; solo se guarda aquí. */
const SEEN = "seenDay";
const today = new Date().toISOString().slice(0, 10);
const lastSeen = loadPref<string>(SEEN, "");
/** Esta visita es de un navegador que ya vino otro día (se mira al cargar, antes de apuntar hoy). */
export const RETURNING = typeof lastSeen === "string" && lastSeen !== "" && lastSeen < today;
if (lastSeen !== today) savePref(SEEN, today);
