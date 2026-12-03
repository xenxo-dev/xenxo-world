/**
 * Ir al lado de alguien: «Ir» en «Quién está aquí» e «Ir con» de los amigos. Si su pose ya llega (a
 * menos de 70 m), se va con ella; si no, se pregunta al lugar dónde está (LOCATE → LOCATED). «Ir
 * con» a un amigo que está en otro lugar viaja allí y, cuando el lugar ya se puede pisar y está
 * preparado, va a su lado en cuanto aparece.
 *
 * Sin React ni Three.js. El sitio exacto lo calcula `besideOf` (world/beside.ts, que se prueba en
 * Node con test:guide).
 */
import { DISTRICT_AREA, msg, PLACES, type ClientMessage, type Peer } from "@xenxo/protocol";
import { besideOf } from "./beside";
import { DISTRICT_SPAWN, communityIdOfChunk } from "../net/districts";
import { LOCATE_REF, locateBus } from "../net/locate-bus";
import { currentChunk, net, teleport, travel } from "../net/session";
import { world } from "../net/world-store";
import { districtIdOfChunk } from "./guide";
import { self } from "./self";
import { warmBusy } from "./warm";

/** «Ir con» un amigo: cuánto se le espera en el lugar al que se ha ido (ms). */
export const FOLLOW_MS = 30_000;

function standBeside(head: [number, number, number]) {
  const b = besideOf(head[0], head[1], head[2], self.x, self.z);
  teleport(b.p, b.yaw);
}

let n = 0;
/** A quién se ha preguntado dónde está (y cuándo), para casar la respuesta. */
let asking: { id: string; at: number } | null = null;

locateBus.onLocated = (r) => {
  if (!asking || asking.id !== r.session_id || performance.now() - asking.at > 5000) return;
  asking = null;
  standBeside(r.p);
};

/** Ir al lado de alguien que está en este lugar. */
export function goToPeer(peer: Peer) {
  const buf = world.poseBuffers.get(peer.session_id);
  const last = buf?.[buf.length - 1];
  if (last) return standBeside(last.head.p);
  asking = { id: peer.session_id, at: performance.now() };
  net.send(msg("LOCATE", { session_id: peer.session_id }, { id: `${LOCATE_REF}${++n}` }) as ClientMessage);
}

/** Dónde aparecer al llegar a un lugar (antes de ir al lado de nadie): su entrada de siempre. */
function arrivalOf(chunk: string): [number, number, number] | undefined {
  if (chunk === PLACES.plaza) return [32, 0, 43];
  if (districtIdOfChunk(chunk)) return DISTRICT_SPAWN;
  if (communityIdOfChunk(chunk)) return DISTRICT_AREA.spawn as [number, number, number];
  return undefined;
}

let follow: { no: number; chunk: string; until: number } | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;

/** ¿Se puede «ir con» alguien que está en ese lugar? En el nexo no: se recorre a solas. */
export const canGoWith = (chunk: string) => chunk !== PLACES.nexo;

/**
 * «Ir con» un amigo (su número de jugador y el lugar en el que está): viaja allí si hace falta y, en
 * cuanto el lugar está listo y aparece, va a su lado. Si en FOLLOW_MS no aparece, se queda en el lugar.
 */
export function goWithFriend(no: number, chunk: string): boolean {
  if (!canGoWith(chunk)) return false;
  follow = { no, chunk, until: performance.now() + FOLLOW_MS };
  if (currentChunk() !== chunk) travel(chunk, arrivalOf(chunk), 0);
  tick();
  return true;
}

function tick() {
  if (timer) clearTimeout(timer);
  timer = null;
  const f = follow;
  if (!f) return;
  if (performance.now() > f.until) {
    follow = null;
    return;
  }
  if (currentChunk() === f.chunk && world.status === "open" && world.walkable && !warmBusy()) {
    const peer = [...world.peers.values()].find((p) => p.player_no === f.no);
    if (peer) {
      follow = null;
      goToPeer(peer);
      return;
    }
  }
  timer = setTimeout(tick, 400);
}
