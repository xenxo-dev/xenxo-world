/**
 * El fantasma del n.º 1 de la semana (§7, docs/PROTOCOL.md): la forma en que viaja (ghost.ts del
 * protocolo), lo que comprueba el servidor antes de guardarlo (`checkGhost`), la grabación en el
 * cliente a cualquier tasa de frames (src/net/ghost-record.ts) y contra quién se corre solo
 * (src/net/house-rival.ts). Con las carreras de verdad del rival de la casa
 * (src/world/vehicle/ghosts/gp.json y vertigo.json) como carreras de alguien.
 *
 * npm run test:race -w @xenxo/web (lo corre después de race.mts y vertigo.mts).
 */
import { readFileSync } from "node:fs";
import { checkGhost, decodeGhost, encodeGhost, ghostPositionAt, GHOST_HZ, GHOST_STRIDE, type GhostWire, type RoundEntrant } from "@xenxo/protocol";
import { ghostRecord, type CarSample } from "../src/net/ghost-record.ts";
import { ghostPose, racedRival, setRivalLap, setWeekly, soloRival, wantWeekly, WEEKLY_ASK_GAP_MS, type GhostLap } from "../src/net/house-rival.ts";
import type { RoundState } from "../src/net/round.ts";

let fails = 0;
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? "  ✓" : "  ✗"} ${what}`);
  if (!ok) fails++;
};
const r1 = (v: number) => Math.round(v * 10) / 10;
const json = (rel: string) => JSON.parse(readFileSync(new URL(rel, import.meta.url), "utf8"));

/** Lo que sabe el servidor de una carrera: su tiempo, cuándo pasó por cada puerta y dónde está cada puerta. */
function serverOf(lap: GhostLap) {
  const run = { hz: lap.hz, ms: lap.ms, gates: lap.gates, frames: lap.frames };
  return { ms: Math.round(lap.ms), times: lap.gates.map((g) => Math.round(g)), points: lap.gates.map((g) => ghostPositionAt(run, g, [0, 0, 0])) };
}

/** Un ROUND como lo deja el cliente (round.ts), conmigo dentro. */
function roundOf(race: string, round: number, perLap: number, laps: number, state: RoundState["state"], gates = 0, at?: number): RoundState {
  const me: RoundEntrant = { session_id: "yo", name: "yo", slot: 0, gates, ...(at !== undefined ? { at } : {}) };
  return { race, owner: "system", round, state, now: 0, go_at: 0, laps, per_lap: perLap, entrants: [me], mine: true, live: state !== "done", at: 0 };
}

const laps: GhostLap[] = [json("../src/world/vehicle/ghosts/gp.json"), json("../src/world/vehicle/ghosts/vertigo.json")];
const PER_LAP: Record<string, number> = { gp: 12, vertigo: 8 };

/* ------------------------------------------------------------------ */
/* 1) Cómo viaja y qué comprueba el servidor                           */
/* ------------------------------------------------------------------ */
console.log("Cómo viaja y qué comprueba el servidor");
for (const lap of laps) {
  const wire = encodeGhost(lap);
  const bytes = JSON.stringify(wire).length;
  const back = decodeGhost(wire);
  let dp = 0, dq = 0, dv = 0;
  for (let i = 0; i < lap.frames.length; i += GHOST_STRIDE) {
    for (let c = 0; c < 3; c++) dp = Math.max(dp, Math.abs(back.frames[i + c]! - lap.frames[i + c]!));
    for (let c = 3; c < 7; c++) dq = Math.max(dq, Math.abs(back.frames[i + c]! - lap.frames[i + c]!));
    dv = Math.max(dv, Math.abs(back.frames[i + 7]! - lap.frames[i + 7]!));
  }
  console.log(`  ${lap.race}: ${r1(lap.ms / 1000)} s, ${lap.frames.length / GHOST_STRIDE} fotogramas, ${r1(bytes / 1024)} KB`);
  check(bytes < 40 * 1024, `${lap.race}: cabe de sobra en un mensaje (64 KB)`);
  check(dp <= 0.0051 && dq <= 0.00051 && dv <= 0.051, `${lap.race}: de ida y vuelta, lo mismo (cm, milésimas y dm/s)`);
  const server = serverOf(lap);
  check(checkGhost(wire, server) === null, `${lap.race}: el servidor da por buena la carrera de verdad`);
  check(checkGhost({ ...wire, ms: wire.ms + 4000 }, server) === "time", `${lap.race}: con otro tiempo, no`);
  check(checkGhost(wire, { ...server, times: server.times.slice(1), points: server.points.slice(1) }) === "gates", `${lap.race}: con otras puertas, no`);
  check(checkGhost({ ...wire, gates: wire.gates.map((g, i) => (i === 3 ? g + 4000 : g)) }, server) === "gates", `${lap.race}: pasando por una puerta a otra hora, no`);
  check(checkGhost(wire, { ...server, points: server.points.map((p, i) => (i === 5 ? [p[0]! + 40, p[1]!, p[2]!] : p)) }) === "path", `${lap.race}: si no pasa por una puerta, no (atajos)`);
  check(checkGhost({ ...wire, d: wire.d.slice(0, Math.floor(wire.d.length / 2 / GHOST_STRIDE) * GHOST_STRIDE) }, server) === "length", `${lap.race}: a medias, no`);
  const far = wire.d.slice();
  far[GHOST_STRIDE * 20] = far[GHOST_STRIDE * 20]! + 90_000;
  check(checkGhost({ ...wire, d: far }, server) === "bounds", `${lap.race}: fuera del distrito, no`);
  check(checkGhost({ ...wire, hz: 20 } as unknown as GhostWire, server) === "format", `${lap.race}: en otra forma, no`);
}

/* ------------------------------------------------------------------ */
/* 2) La grabación en el cliente, a cualquier tasa                     */
/* ------------------------------------------------------------------ */
console.log("La grabación en el cliente");
let roundNo = 10;
for (const lap of laps) {
  for (const hz of [24, 60, 144]) {
    const round = ++roundNo;
    const perLap = PER_LAP[lap.race]!, total = lap.gates.length;
    const pose: CarSample = { x: 0, y: 0, z: 0, qx: 0, qy: 0, qz: 0, qw: 1, speed: 0 };
    let seed = round * 7919;
    const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    // Antes de la salida no se graba nada.
    ghostRecord.frame(roundOf(lap.race, round, perLap, total / perLap, "countdown"), -500, pose);
    check(ghostRecord.peek().key !== `system:${lap.race}:${round}`, `${lap.race} a ${hz} Hz: en la parrilla no graba`);
    let gates = 0, flip = 1, hitched = false;
    for (let t = 0; t <= lap.ms + 250; ) {
      while (gates < total - 1 && lap.gates[gates]! <= t) {
        gates++;
        ghostRecord.gates(roundOf(lap.race, round, perLap, total / perLap, "running", gates, Math.round(lap.gates[gates - 1]!)), { session_id: "yo", name: "yo", gates, at: Math.round(lap.gates[gates - 1]!) });
      }
      ghostPose(lap, t, pose);
      // Media vuelta de signo en el giro de vez en cuando (q y −q son el mismo giro): no tiene que notarse.
      if (rand() < 0.05) flip = -flip;
      pose.qx *= flip; pose.qy *= flip; pose.qz *= flip; pose.qw *= flip;
      // Un rato sin frames (la pestaña escondida o un tirón de 0,7 s) a mitad de carrera.
      const hitch = !hitched && t > lap.ms / 2 ? ((hitched = true), 700) : 0;
      ghostRecord.frame(roundOf(lap.race, round, perLap, total / perLap, "running", gates), t, pose);
      t += hitch + (1000 / hz) * (0.7 + 0.6 * rand());
    }
    const put = ghostRecord.want(lap.race, Math.round(lap.ms));
    const sent = put?.type === "GHOST_PUT" ? put.payload : null;
    check(!!sent && sent.round === round && sent.race === lap.race, `${lap.race} a ${hz} Hz: al llegar como n.º 1, se manda lo grabado de esa ronda`);
    if (!sent) continue;
    const got = decodeGhost(sent.lap);
    let err = 0, jump = 0;
    const p = [0, 0, 0];
    for (let i = 0; i < got.frames.length / GHOST_STRIDE; i++) {
      ghostPositionAt({ hz: lap.hz, ms: lap.ms, gates: lap.gates, frames: lap.frames }, (i * 1000) / GHOST_HZ, p);
      const a = i * GHOST_STRIDE;
      const outside = (i * 1000) / GHOST_HZ > lap.ms / 2 - 200 && (i * 1000) / GHOST_HZ < lap.ms / 2 + 1200;
      if (!outside) err = Math.max(err, Math.hypot(got.frames[a]! - p[0]!, got.frames[a + 1]! - p[1]!, got.frames[a + 2]! - p[2]!));
      if (i > 0) {
        const b = a - GHOST_STRIDE;
        const dot = got.frames[a + 3]! * got.frames[b + 3]! + got.frames[a + 4]! * got.frames[b + 4]! + got.frames[a + 5]! * got.frames[b + 5]! + got.frames[a + 6]! * got.frames[b + 6]!;
        if (dot < 0) jump++;
      }
    }
    check(err < 0.35, `${lap.race} a ${hz} Hz: lo grabado sigue a la carrera (como mucho ${err.toFixed(2)} m, fuera del tirón)`);
    check(jump === 0, `${lap.race} a ${hz} Hz: el giro no cambia de signo entre fotogramas`);
    check(sent.lap.gates.length === total && Math.abs(sent.lap.gates[total - 1]! - Math.round(lap.ms)) < 1, `${lap.race} a ${hz} Hz: con sus ${total} puertas (la meta, la hora de la llegada)`);
    check(checkGhost(sent.lap, serverOf(lap)) === null, `${lap.race} a ${hz} Hz: y el servidor la da por buena, tirón incluido`);
    check(ghostRecord.want(lap.race, Math.round(lap.ms)) === null, `${lap.race} a ${hz} Hz: se manda una sola vez`);
  }
}
// Sin coche (a pie, fuera de él) no se graba; y lo de otra ronda no se mezcla.
{
  const round = ++roundNo;
  ghostRecord.frame(roundOf("gp", round, 12, 2, "running"), 100, null);
  ghostRecord.frame({ ...roundOf("gp", round, 12, 2, "running"), live: false }, 200, { x: 1, y: 0, z: 1, qx: 0, qy: 0, qz: 0, qw: 1, speed: 10 });
  check(ghostRecord.peek().frames.length === 0 && ghostRecord.want("gp", 60_000) === null, "sin coche, o ya fuera de la ronda, no se graba ni se manda nada");
}

/* ------------------------------------------------------------------ */
/* 3) Contra quién se corre solo                                       */
/* ------------------------------------------------------------------ */
console.log("Contra quién se corre solo");
{
  const house = laps[0]!;
  setRivalLap(house);
  const grid = roundOf("gp", 50, 12, 2, "countdown");
  const t0 = 1_000_000;
  const ask = wantWeekly(grid, t0);
  check(ask?.owner === "system" && ask.race === "gp" && wantWeekly(grid, t0 + 1000) === null && wantWeekly(grid, t0 + WEEKLY_ASK_GAP_MS + 1) !== null, "solo en la parrilla se pide el fantasma de la semana, una vez cada rato");
  check(wantWeekly({ ...grid, entrants: [...grid.entrants, { session_id: "otro", name: "otro", gates: 0 }] }, t0 + 9e6) === null, "con alguien más en la parrilla, no");
  check(soloRival(grid) === house && racedRival(grid)?.who === "house", "si esta semana no hay, el rival de la casa");
  // Llega el de la semana: la carrera del rival de la casa, como si fuera de Ana y 0,9 s más rápida.
  const ana = { ...laps[0]!, ms: Math.round(laps[0]!.ms) - 900 };
  setWeekly({ owner: "system", race: "gp", name: "Ana", player_no: 7, ms: ana.ms, lap: encodeGhost(ana) });
  const raced = racedRival(grid);
  check(raced !== null && raced.who !== "house" && raced.who.name === "Ana" && soloRival(grid) === raced.lap, "si lo hay, el fantasma es el suyo, con su nombre");
  check(raced !== null && Math.abs(raced.lap.ms - ana.ms) < 1 && raced.lap.gates.length === ana.gates.length, "con su tiempo y sus puertas (para la diferencia en cada una)");
  // Salgo contra Ana; mientras corro, el de la semana cambia (por ejemplo, al llegar yo): sigo corriendo contra ella.
  const running = roundOf("gp", 50, 12, 2, "running", 4, 20_000);
  const first = racedRival(running);
  setWeekly({ owner: "system", race: "gp", name: "Yo", ms: ana.ms - 2000, lap: encodeGhost({ ...ana, ms: ana.ms - 2000 }) });
  const later = racedRival({ ...running, state: "done", live: false });
  check(first !== null && later === first && later.who !== "house" && later.who.name === "Ana", "desde la salida, el mismo rival hasta el final (el resultado es contra quien corrí)");
  const next = racedRival(roundOf("gp", 51, 12, 2, "countdown"));
  check(next !== null && next.who !== "house" && next.who.name === "Yo", "y en la ronda siguiente, el nuevo n.º 1");
  setWeekly({ owner: "system", race: "gp" });
  check(racedRival(roundOf("gp", 52, 12, 2, "countdown"))?.who === "house", "si el servidor dice que esta semana no hay, otra vez el de la casa");
  check(soloRival({ ...grid, entrants: [...grid.entrants, { session_id: "otro", name: "otro", gates: 0 }] }) === null, "y con alguien más en la ronda, ningún fantasma");
}

console.log(fails ? `\n${fails} comprobaciones fallan` : "\nTodo bien.");
process.exit(fails ? 1 : 0);
