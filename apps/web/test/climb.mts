/**
 * Prueba de La Trastorre (climb@1 y compañía, docs/PROTOCOL.md §9 undecies), sin navegador:
 *
 *  1. Lo que se siembra vale contra el protocolo, cabe en sus topes y no pisa ninguna parcela.
 *  2. Los cacharros sobre el cuerpo de verdad: botar, que te lleve lo que se mueve, el aire, la
 *     tirolina, lo que se cae y los péndulos; lo mismo a cualquier tasa.
 *  3. Se sube entera, de la calle a la silla, con el mismo cuerpo, el mismo parkour y las mismas cajas
 *     que el juego (climb-bot.ts), a 60, 144, 30 y 24 Hz; y es fluida: casi nunca se está parado.
 *  4. Lo mismo con manos de persona: quien entra corriendo en el vapor, se tira hacia un cuadro como puede o
 *     machaca el salto entre las chimeneas también sube, y ningún salto es una lotería. (El robot apunta y
 *     frena perfecto: con él solo, todo parecía bien y a la gente no le salía.)
 *  5. Cada escenario es más difícil que el anterior: cuánto se cae quien acaba de llegar.
 *  6. La cámara, el montacargas y la marca (gadgets/climb.ts), y los metros que cuenta el servidor (activities.ts).
 *
 *   npm run test:climb -w @xenxo/web
 */
import layout from "../../realtime/src/districts.json";
import activities from "../../realtime/src/district-activities.json";
import { climbDue, minRaceMs, newClimbRun, stepClimb, type ClimbRun } from "../../realtime/src/activities";
import { climbSeed } from "../../realtime/src/climbs";
import { SEED_ASSETS } from "../../realtime/src/seed-assets";
import { ComponentsStrict, EntityId, moverAt, moverRest, PLACE_ONLY_COMPONENTS, type MoverDef } from "@xenxo/protocol";
import { world } from "../src/net/world-store";
import { CAM_NEAR, climbAside, climbFar, climbFrame, climbing, climbReach, climbTurn, liftTo, stageAt, takeLift } from "../src/world/gadgets/climb";
import { climbAt, climbsHere, gadgetClock, gadgetFx, gadgetsAfter, gadgetsBefore, resetGadgets, rideAlong } from "../src/world/gadgets/physics";
import { zipLines } from "../src/world/gadgets/lines";
import { BODY_RADIUS, createBody, placeBody, type Body } from "../src/world/locomotion";
import { findSeat, tickMovers } from "../src/world/collision";
import { createParkour, parkourStep, resetParkour, type Parkour, type ParkourInput } from "../src/world/parkour/moves";
import { build, CLIMB, HANDS, live, play, ROUTE, session, type Seen } from "./climb-bot";

let fails = 0;
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? "  ✓" : "  ✗"} ${what}`);
  if (!ok) fails++;
};
const pct2 = (v: number) => `${Math.round(v * 100)} %`;
const [AX, , AZ] = CLIMB.p;
/** Dónde empieza cada escenario en la ruta (y el final). */
const marks = [0];
ROUTE.forEach((l, i) => l.cp && marks.push(i + 1));

/* ------------------------------------------------------------------ */
console.log("Lo que se siembra:");
/* ------------------------------------------------------------------ */
{
  const lodsOf = (piece: string) => (SEED_ASSETS[piece] ? SEED_ASSETS[piece]!.lods.map((l) => ({ hash: l.hash, media: "model/gltf-binary" as const, tris: l.tris })) : null);
  const ents = climbSeed("vertical", CLIMB, lodsOf);
  const bad = ents.filter((e) => !EntityId.safeParse(e.id).success || !ComponentsStrict.safeParse(e.components).success);
  check(!bad.length, `las ${ents.length} entidades valen contra el protocolo${bad.length ? ` (${bad.map((b) => b.id).join(", ")})` : ""}`);
  check(new Set(ents.map((e) => e.id)).size === ents.length, "cada una con su id");
  const pieces = new Set([...CLIMB.props.map((p) => p.piece), ...CLIMB.movers.map((m) => m.piece)]);
  const missing = [...pieces].filter((p) => !SEED_ASSETS[p]);
  check(!missing.length, `sus ${pieces.size} modelos están empaquetados${missing.length ? ` (faltan ${missing.join(", ")})` : ""}`);
  check([...pieces].every((p) => (SEED_ASSETS[p]?.lods ?? []).every((l) => l.tris <= 50_000)), "ninguno pasa de 50 000 triángulos");
  const near = CLIMB.props.filter((p) => p.near);
  check(near.length === 5 && near.every((p) => SEED_ASSETS[p.piece]!.lods.length === 3 && SEED_ASSETS[p.piece]!.lods[2]!.tris < 4000), "los trastos de cada escenario llevan su nivel de lejos (menos de 4000 triángulos)");
  check(PLACE_ONLY_COMPONENTS.every((k) => k in ComponentsStrict.shape), "lo que solo pone el lugar son componentes de verdad");
  // Nada pisa una parcela (son de quien publica en ellas): ni la torre, ni sus carteles, ni sus marcadores.
  const L = layout as unknown as { parcel: { w: number; d: number }; parcels: { id: string; x: number; z: number }[] };
  const hit = (x: number, z: number, r: number) => L.parcels.find((p) => Math.abs(x - p.x) < L.parcel.w / 2 + r && Math.abs(z - p.z) < L.parcel.d / 2 + r)?.id;
  const over = CLIMB.solids.filter((b) => b[1] - b[4] < 40 && hit(CLIMB.p[0] + b[0], CLIMB.p[2] + b[2], -Math.min(b[3], b[5])));
  const v = (activities as unknown as { vertical: { boards: { id: string; p: number[] }[]; labels: { p: number[]; trastorre?: boolean }[] } }).vertical;
  const signs = [...v.boards.filter((b) => b.id === "trastorre"), ...v.labels.filter((l) => l.trastorre && l.p[1]! < 40)].filter((b) => hit(b.p[0]!, b.p[2]!, 0));
  check(!over.length && !signs.length, `nada pisa una parcela${over.length + signs.length ? ` (${JSON.stringify([...over.slice(0, 2), ...signs.map((s) => s.p)])})` : ""}`);
  // La puerta de la entrada: sus esquinas, fuera de las parcelas, y de frente por la avenida se pasa de largo.
  const gate = CLIMB.props.find((p) => p.boxes)!;
  const turn = (deg: number, x: number, z: number) => {
    const a = (deg * Math.PI) / 180;
    return [x * Math.cos(a) + z * Math.sin(a), -x * Math.sin(a) + z * Math.cos(a)] as const;
  };
  const corners = gate.boxes!.flatMap((b) =>
    [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => {
      const [bx, bz] = turn(b[6], i! * b[3], j! * b[5]);
      const [x, z] = turn(gate.yaw, b[0] + bx, b[2] + bz);
      return [CLIMB.p[0] + gate.p[0] + x, CLIMB.p[2] + gate.p[2] + z] as const;
    }),
  );
  check(corners.every(([x, z]) => !hit(x, z, 0) && x > 33.5), "la puerta de la entrada, tampoco, y no corta la avenida");
}

/* ------------------------------------------------------------------ */
console.log("Los cacharros:");
/* ------------------------------------------------------------------ */
const I = [0, 0, 0, 1] as [number, number, number, number];
let clock = 5_000_000;
/** Un sitio de prueba con lo que se le ponga (y suelo en 0). */
function place(...ents: Record<string, unknown>[]) {
  world.apply({
    type: "SNAPSHOT",
    payload: {
      entities: ents.map((components, i) => ({ schema: "xenxo.entity/0", entity_id: `prueba_${i}`, chunk_id: world.chunkId, owner: "system", rev: 1, components })),
      peers: [], poses: [],
    },
  } as never);
  gadgetClock.now = () => clock;
  resetGadgets();
  tickMovers(clock);
  tickMovers(clock);
}
const T = (x: number, y: number, z: number) => ({ "transform@1": { p: [x, y, z], r: I, s: [1, 1, 1], parent: null } });
const still: ParkourInput = { wantX: 0, wantZ: 0, jump: false, crouch: false, crouchPressed: false, yaw: 0 };
interface Doll {
  b: Body;
  pk: Parkour;
}
function doll(x: number, y: number, z: number): Doll {
  const b = createBody(x, y, z);
  placeBody(b, x, y, z);
  b.own = true;
  const pk = createParkour();
  resetParkour(pk, b);
  return { b, pk };
}
function run(d: Doll, secs: number, hz: number, inp: (t: number) => Partial<ParkourInput> = () => ({}), each?: (t: number) => void) {
  const n = Math.round(secs * hz);
  for (let i = 0; i < n; i++) {
    clock += 1000 / hz;
    gadgetsBefore(d.b, d.pk, 1 / hz);
    parkourStep(d.pk, d.b, { ...still, ...inp(i / hz) }, 1 / hz, -90, 150);
    gadgetsAfter(d.b, d.pk);
    each?.((i + 1) / hz);
  }
}
{
  // Un bote: sube lo que dice, igual a cualquier tasa, y otra vez al caer.
  const tops = [24, 60, 144].map((hz) => {
    place({ ...T(10, 0, 10), "bounce@1": { up: 12, half: [1, 1], sound: "spring" } });
    const d = doll(10, 1.5, 10);
    d.b.grounded = false;
    let top = 0, n = gadgetFx.bounce.n;
    run(d, 3, hz, undefined, () => (top = Math.max(top, d.b.y)));
    n = gadgetFx.bounce.n - n;
    return { top, n };
  });
  check(tops.every((t) => Math.abs(t.top - 4.8) < 0.25 && t.n >= 1), `una cama a 12 m/s sube 4,8 m a 24, 60 y 144 Hz (${tops.map((t) => t.top.toFixed(2)).join(", ")})`);

  // Lo que se mueve lleva a quien va encima (en línea y girando), y al saltar se lleva su velocidad.
  const line: MoverDef = { kind: "line", to: [8, 0, 0], period: 4, phase: 0 } as MoverDef;
  for (const hz of [24, 144]) {
    clock = 8_000_000;
    place({ ...T(10, 0.5, 10), "collider@1": { shape: "box", half_extents: [1, 0.5, 1], trigger: false }, "mover@1": line });
    const at = moverRest();
    moverAt(line, clock, 0, at);
    const d = doll(10 + at.dx, 1, 10);
    run(d, 0.1, hz);
    moverAt(line, clock, 0, at);
    const off = d.b.x - (10 + at.dx);
    let worst = 0;
    run(d, 8, hz, undefined, () => {
      moverAt(line, clock, 0, at);
      worst = Math.max(worst, Math.abs(d.b.x - (10 + at.dx) - off), Math.abs(d.b.y - 1));
    });
    check(worst < 0.03, `encima de algo que va y viene no se resbala a ${hz} Hz (${(worst * 100).toFixed(1)} cm)`);
  }
  const spin: MoverDef = { kind: "spin", period: 6, phase: 0 } as MoverDef;
  clock = 9_000_000;
  place({ ...T(10, 0.5, 10), "collider@1": { shape: "box", half_extents: [2, 0.5, 2], trigger: false }, "mover@1": spin });
  const e = doll(11.2, 1, 10);
  run(e, 6, 60);
  check(Math.hypot(e.b.x - 11.2, e.b.z - 10) < 0.06 && e.b.grounded, `un plato que gira da la vuelta entera con quien va encima (${Math.hypot(e.b.x - 11.2, e.b.z - 10).toFixed(3)} m)`);

  // Quien va en algo que se mueve se dibuja en ello aunque su pose sea de hace un rato.
  clock = 10_000_000;
  place({ ...T(10, 0.5, 10), "collider@1": { shape: "box", half_extents: [1, 0.5, 1], trigger: false }, "mover@1": line });
  const f = doll(30, 0, 30);
  run(f, 0.2, 60);
  const past = moverRest(), now = moverRest(), out = { x: 0, y: 0, z: 0 };
  moverAt(line, clock - 300, 0, past);
  moverAt(line, clock, 0, now);
  check(rideAlong(10 + past.dx + 0.3, 1, 10, clock - 300, out) && Math.abs(out.x - (now.dx - past.dx)) < 0.01, "a los demás se les ve encima de lo que los lleva, no por detrás");
  check(!rideAlong(20, 0, 20, clock - 300, out), "y a quien no va encima de nada, donde está");

  // El aire: sostiene a quien se mete en él.
  place({ ...T(10, 4, 10), "wind@1": { half: [1.2, 4, 1.2], v: [0, 12, 0] } });
  const w = doll(10, 0, 10);
  let high = 0, low = Infinity;
  run(w, 8, 60, undefined, (t) => {
    high = Math.max(high, w.b.y);
    if (t > 3) low = Math.min(low, w.b.y);
  });
  check(high > 8 && high < 13.5 && low > 5, `el chorro (8 m) levanta por encima de él y ahí se queda uno, subiendo y bajando (${low.toFixed(1)}–${high.toFixed(1)} m)`);

  // Lo que se cae al pisarlo: aguanta un momento, se va y vuelve.
  place({ ...T(10, 3, 10), "collider@1": { shape: "box", half_extents: [1, 0.2, 1], trigger: false }, "crumble@1": { after: 0.8, back: 2 } });
  const c = doll(10, 3.2, 10);
  run(c, 0.6, 60);
  const held = c.b.y > 3;
  run(c, 1.5, 60);
  const fell = c.b.y < 0.1;
  const g = doll(10, 3.2, 10);
  c.b.x = 30;
  run(c, 2.2, 60);
  run(g, 0.3, 60);
  check(held && fell && g.b.y > 3, "lo que cede aguanta 0,8 s, se cae con quien lo pisa y vuelve a los 2 s");

  // La tirolina: saltando hacia el cable se cuelga y llega al otro lado; con el salto, se suelta.
  place({ ...T(10, 6, 10), "zipline@1": { to: [20, -4, 0], speed: 13 } }, { ...T(8, 1.5, 10), "collider@1": { shape: "box", half_extents: [2.4, 1.5, 2], trigger: false } });
  check(zipLines().length === 1, "el cable está");
  const z = doll(10, 3.02, 10);
  let hung = false, far = 0;
  run(z, 4, 60, (t) => ({ jump: t > 0.2 && t < 0.25, wantX: 0 }), () => {
    hung ||= z.pk.move === "zip";
    if (z.pk.move === "zip") far = Math.max(far, z.b.x);
  });
  check(hung && far > 28, `se cuelga y baja por el cable hasta el final (${far.toFixed(1)} m)`);

  // Un péndulo tumba a quien pilla, una vez.
  const swing = { kind: "swing", length: 4, angle: 50, period: 3, phase: 0, hit: 0.8 };
  place({ ...T(10, 1, 10), "mover@1": swing });
  const p = doll(10, 0, 10);
  const n0 = gadgetFx.hit.n;
  let kicked = 0;
  run(p, 4, 60, undefined, () => (kicked = Math.max(kicked, Math.hypot(p.b.x - 10, p.b.z - 10))));
  check(gadgetFx.hit.n > n0 && kicked > 1.5, `el péndulo da y lanza (${kicked.toFixed(1)} m)`);
}

/* ------------------------------------------------------------------ */
console.log("Se sube entera:");
/* ------------------------------------------------------------------ */
build();
check(climbsHere().length === 1 && zipLines().length === CLIMB.zips.length, "la torre, montada con lo que siembra el servidor");
{
  // Los cortes de reloj: quien falla un salto lo repite desde el sitio de antes, como cualquiera.
  for (const [hz, tries] of [[60, 0], [144, 0], [30, 1], [24, 4]] as const) {
    let i = 0, falls = 0, secs = 0, moving = 0, stuck = "";
    while (i < ROUTE.length && falls <= tries) {
      const r = play(ROUTE, { hz, from: i, t0: secs });
      secs += r.secs;
      moving += r.moving * r.secs;
      if (r.done) {
        i = ROUTE.length;
        break;
      }
      falls++;
      stuck = r.log[r.log.length - 1] ?? "";
      i = Math.max(0, r.leg - 1);
    }
    check(i >= ROUTE.length, `a ${hz} Hz, de la calle a la silla en ${Math.round(secs)} s${falls ? `, con ${falls} caída(s)` : ", sin caerse"}${i >= ROUTE.length ? "" : ` (${stuck})`}`);
    if (hz === 60) check(moving / secs > 0.68, `y casi sin parar: en movimiento el ${Math.round((moving / secs) * 100)} % del tiempo`);
  }
}

/* ------------------------------------------------------------------ */
console.log("Con manos de persona:");
/* ------------------------------------------------------------------ */
{
  const turn = (x: number, z: number, deg: number) => {
    const a = (deg * Math.PI) / 180;
    return [x * Math.cos(a) - z * Math.sin(a), x * Math.sin(a) + z * Math.cos(a)] as const;
  };
  const to = (s: Seen, p: readonly number[]) => {
    const d = Math.hypot(p[0]! - s.b.x, p[2]! - s.b.z) || 1;
    return { x: (p[0]! - s.b.x) / d, z: (p[2]! - s.b.z) / d, d };
  };
  const pct = (n: number, of: number) => pct2(n / of);

  // Un chorro que sube: entrando a la carrera, un poco torcido, y soltando el joystick, sin soltarlo nunca o mirando ya a lo siguiente.
  for (const [i, leg] of ROUTE.entries()) {
    if (leg.k !== "wind") continue;
    const A = ROUTE[i - 1]!.p, C = leg.p, B = ROUTE[i + 1]!.p;
    const d = Math.hypot(C[0] - A[0], C[2] - A[2]), ux = (C[0] - A[0]) / d, uz = (C[2] - A[2]) / d;
    const got = ["suelta", "no suelta", "mira"].map((how) => {
      let ok = 0, n = 0;
      for (const deg of [-8, 0, 8]) for (const off of [-0.3, 0, 0.3]) for (const slow of [0, 0.6]) {
        const [hx, hz] = turn(ux, uz, deg);
        const at = [A[0] - uz * off, A[1] + 0.02, A[2] + ux * off] as const;
        let jumped = false, inside = -1, up = -1;
        n++;
        if (live(at, (s) => {
          if (inside < 0 && Math.max(Math.abs(s.b.x - C[0]), Math.abs(s.b.z - C[2])) < 1.2 && !s.b.grounded) inside = s.t;
          if (up < 0 && s.b.y > B[1] + 0.2) up = s.t;
          const q = to(s, B), k = Math.min(1, q.d / 1.2);
          if (up >= 0 && s.t - up > slow) return { x: q.x * k, z: q.z * k };
          if (inside >= 0 && how === "mira") return q;
          if (inside >= 0 && how === "suelta" && s.t - inside > 0.25) return { x: 0, z: 0 };
          const jump = !jumped && s.b.grounded && (s.b.x - at[0]) * hx + (s.b.z - at[2]) * hz > 0.4;
          jumped ||= jump;
          return { x: hx, z: hz, jump };
        }, (s) => (s.b.y < A[1] - 5 ? false : s.b.grounded && s.b.y > B[1] - 0.5 && Math.hypot(s.b.x - B[0], s.b.z - B[2]) < 2.6 ? true : undefined), { secs: 9, t0: n })) ok++;
      }
      return ok / n;
    });
    check(got.every((g) => g > 0.9), `${String(leg.on)}: entrando a la carrera sube y deja en lo siguiente, se suelte el joystick o no (${got.map((g) => pct(g, 1)).join(", ")})`);
  }

  // Una pared por la que se corre: saltando del borde más o menos hacia ella, desde donde sea.
  for (const [i, leg] of ROUTE.entries()) {
    if (leg.k !== "wallrun") continue;
    const A = ROUTE[i - 1]!.p, B = leg.p;
    const d = Math.hypot(B[0] - A[0], B[2] - A[2]), ux = (B[0] - A[0]) / d, uz = (B[2] - A[2]) / d;
    // De qué lado está: por fuera de la curva.
    const side = (A[0] - AX) * -uz + (A[2] - AZ) * ux > 0 ? 1 : -1;
    let ok = 0, n = 0;
    for (const deg of [0, 8, 16, 24, 32]) for (const off of [-0.4, 0, 0.4]) for (const early of [0.1, 0.5]) {
      const [hx, hz] = turn(ux, uz, deg * side);
      const at = [A[0] + ux * 0.5 - uz * off - hx * (early + 1.2), A[1] + 0.02, A[2] + uz * 0.5 + ux * off - hz * (early + 1.2)] as const;
      let jumped = false, ran = false;
      n++;
      if (live(at, (s) => {
        ran ||= s.pk.move === "wallrun";
        if (ran && s.pk.move !== "wallrun") return to(s, B);
        const jump = !jumped && (s.b.x - at[0]) * hx + (s.b.z - at[2]) * hz > 1.2;
        jumped ||= jump;
        return { x: hx, z: hz, jump };
      }, (s) => (s.b.y < A[1] - 5 ? false : ran && s.b.grounded && s.b.y > B[1] - 0.4 && Math.hypot(s.b.x - B[0], s.b.z - B[2]) < 3.2 ? true : undefined))) ok++;
    }
    check(ok / n > 0.9, `${String(leg.on)}: saltando hacia él de cualquier manera se corre por él (${pct(ok, n)})`);
  }

  // Las chimeneas: con el joystick quieto o hacia cualquiera de las dos, y dándole a saltar. Y hacia el fondo no se sale uno por el otro lado.
  {
    const i = ROUTE.findIndex((l) => l.k === "chimney"), leg = ROUTE[i]!;
    const c = leg.c as [number, number], yaw = (Number(leg.yaw) * Math.PI) / 180, nx = Math.sin(yaw), nz = Math.cos(yaw), y0 = ROUTE[i - 1]!.p[1];
    // Hacia el fondo: alejándose de por donde se viene.
    const from = ROUTE[i - 2]!.p, deep = (c[0] - from[0]) * nz - (c[1] - from[2]) * nx > 0 ? 1 : -1;
    const got = ([[0, 0], [1, 0], [-1, 0], [0, deep]] as const).map(([out, along]) => {
      let up = 0, fell = 0;
      for (let k = 0; k < 6; k++) {
        let last = -1;
        const r = live([c[0] + nz * (k - 2.5) * 0.15 + nx * 0.1, y0 + 0.02, c[1] - nx * (k - 2.5) * 0.15 + nz * 0.1], (s) => {
          const jump = s.t - last > 0.25;
          if (jump) last = s.t;
          const go = s.t < 0.25 && !out && !along ? 1 : out;
          return { x: nx * go + nz * along, z: nz * go - nx * along, jump };
        }, (s) => (s.b.y < y0 - 5 ? false : s.b.grounded && s.b.y > leg.p[1] - 0.3 ? true : undefined), { secs: 12 });
        if (r) up++;
        if (r === false) fell++;
      }
      return { up: up / 6, fell };
    });
    check(got.slice(0, 3).every((g) => g.up === 1), `la chimenea se sube dándole a saltar, se deje el joystick quieto o hacia cualquier pared (${got.slice(0, 3).map((g) => pct2(g.up)).join(", ")})`);
    check(got[3]!.fell === 0, `y corriendo hacia el fondo no se sale por el otro lado (sube el ${pct2(got[3]!.up)})`);
  }

  // Soltar es pararse: quien cae corriendo en algo y suelta el joystick a un palmo del borde se queda.
  {
    const i = ROUTE.findIndex((l) => l.k === "wallrun" && l.on === "billboard") , [x, y, z] = ROUTE[i]!.p;
    let stay = 0, n = 0;
    for (let a = 0; a < 16; a++) {
      const dx = Math.sin((a * Math.PI) / 8), dz = Math.cos((a * Math.PI) / 8);
      let end = y;
      live([x, y + 0.02, z - 0.7], (s) => ({ x: s.t < 0.06 ? dx : 0, z: s.t < 0.06 ? dz : 0, jump: false }), (s) => {
        end = s.b.y;
        return undefined;
      }, { secs: 1.2, v: [dx * 6.4, 0, dz * 6.4] });
      n++;
      if (end > y - 0.5) stay++;
    }
    check(stay === n, `al soltar se para antes del borde, corra hacia donde corra (${stay} de ${n})`);
  }

  // Dos toques al salto para coger la tirolina: el segundo no la suelta.
  {
    const i = ROUTE.findIndex((l) => l.k === "zip"), A = ROUTE[i]!.p;
    let far = 0, dropped = false;
    live([A[0], ROUTE[i - 1]!.p[1] + 0.02, A[2]], (s) => ({ x: 0, z: 0, jump: [0.1, 0.3, 0.45].some((t) => Math.abs(s.t - t) < 0.009) }), (s) => {
      if (s.pk.move === "zip") far = s.pk.zs;
      else if (far > 0 && far < 12) dropped = true;
      return undefined;
    }, { secs: 4 });
    check(far > 12 && !dropped, `dándole dos veces al salto no se suelta de la tirolina (${far.toFixed(0)} m)`);
  }
}

/* ------------------------------------------------------------------ */
console.log("Cada escenario, más difícil:");
/* ------------------------------------------------------------------ */
{
  const N = 30;
  const falls = ROUTE.map(() => 0), tries = ROUTE.map(() => 0);
  const mean = [0, 1, 2, 3, 4].map((s) => {
    let n = 0;
    for (const hands of [HANDS.keys, HANDS.phone]) for (let k = 1; k <= N; k++) {
      const r = session(ROUTE, k, marks[s]!, marks[s + 1]!, { clumsy: 1.5, hands });
      for (let i = marks[s]!; i < marks[s + 1]!; i++) {
        n += r.falls[i]!;
        falls[i]! += r.falls[i]!;
        tries[i]! += r.tries[i]!;
      }
    }
    return n / (2 * N);
  });
  console.log(`    caídas de media de quien acaba de llegar: ${mean.map((m, i) => `${i + 1}: ${m.toFixed(2)}`).join(" · ")}`);
  check(mean[0]! < 0.2 && mean[1]! < 0.5, "los dos primeros los sube cualquiera");
  check(mean.every((m, i) => !i || m > mean[i - 1]! * 1.2), "cada uno cuesta más que el de antes");
  check(mean[4]! > 0.9, "y la azotea, la que más");
  const worst = ROUTE.map((_, i) => falls[i]! / Math.max(1, tries[i]!)).reduce((a, v, i) => (v > a[1] ? [i, v] : a), [0, 0] as [number, number]);
  check(worst[1] < 0.35, `ningún salto es una lotería: el que peor, el ${worst[0]} (${String(ROUTE[worst[0]]!.on)}), falla el ${pct2(worst[1])}`);
}

/* ------------------------------------------------------------------ */
console.log("La cámara:");
/* ------------------------------------------------------------------ */
for (const hz of [24, 60, 144]) {
  const run = (from: number, reach: number, secs: number, covered = false) => {
    let r = from, step = 0;
    for (let i = 0; i < secs * hz; i++) {
      const was = r;
      r = climbReach(r, reach, 1 / hz, () => covered);
      step = Math.max(step, was - r);
    }
    return { r, step };
  };
  run(1, 1, 2);
  const flash = run(1, 0.3, 0.08);
  run(1, 1, 2);
  const stay = run(1, 0.6, 0.6);
  const back = run(stay.r, 1, 1.5);
  const wall = run(1, 0.15, 1);
  run(1, 1, 1);
  const lost = run(1, 0.15, 1.2, true);
  run(1, 1, 2);
  check(flash.r === 1 && stay.r < 0.62 && stay.step < 0.33 && back.r > 0.97, `lo que pasa por medio un instante no la mueve; lo que se queda, la acerca (${stay.r.toFixed(2)}), y vuelve (${back.r.toFixed(2)}), a ${hz} Hz`);
  check(Math.abs(wall.r - CAM_NEAR) < 0.02 && lost.r < 0.2, `entre dos paredes no se le echa encima (${wall.r.toFixed(2)}), salvo que no se vea a quien sube (${lost.r.toFixed(2)}), a ${hz} Hz`);
}

/* ------------------------------------------------------------------ */
console.log("El montacargas y la marca:");
/* ------------------------------------------------------------------ */
{
  build();
  const t = climbsHere()[0]!;
  check(stageAt(t, 0) === 0 && stageAt(t, 39.9) === 1 && stageAt(t, 95) === 2 && stageAt(t, 200) === 4, "a cada altura, su escenario");
  const pk = createParkour();
  const b = createBody(AX + 3.5, 0, AZ + 11);
  const at = (y: number, grounded = true, steps = 1, vy = 0) => {
    for (let k = 0; k < steps; k++) {
      clock += 16;
      b.y = y;
      b.grounded = grounded;
      b.vy = vy;
      climbFrame(b, pk, 1 / 60);
    }
  };
  /** De una altura a otra poco a poco (sin saltos). */
  const move = (to: number, grounded = true) => {
    const from = b.y, n = Math.ceil(Math.abs(to - from) / 0.4);
    for (let k = 1; k <= n; k++) at(from + ((to - from) * k) / n, grounded, 1, to < from ? -22 : 4);
    at(to, true);
  };
  gadgetClock.now = () => clock;
  at(0);
  check(climbing.climb?.key === "trastorre" && climbing.clean && climbing.stop && liftTo() === null, "abajo, sin haber subido aún, no hay adónde ir");
  move(40);
  check(climbing.reached === 1 && climbing.note?.kind === "stage" && climbing.note.first, "al llegar a un rellano por primera vez, se avisa y se guarda");
  check(liftTo() === null, "desde el más alto al que se ha llegado, el montacargas no sube");
  move(52);
  check(!climbing.stop, "a medias de un escenario no hay montacargas");
  move(0, false);
  check(climbing.note?.kind === "fall" && climbing.note.m >= 50 && climbing.clean, `una caída se cuenta (${climbing.note?.kind === "fall" ? climbing.note.m : "?"} m) y se vuelve a empezar de cero`);
  check(Math.round(climbing.best) === 52, "queda la marca");
  const to = takeLift();
  check(to?.stage === 1 && Math.abs(to.p[1] - (CLIMB.p[1] + 40)) < 0.3, "abajo, el montacargas lleva al segundo escenario");
  b.x = to!.p[0];
  b.z = to!.p[2];
  at(to!.p[1]);
  check(!climbing.clean && climbing.fair, "subiendo en él no se cuenta para el marcador, pero se sigue desde ahí");
  move(80);
  check(climbing.reached === 2, "y el siguiente escenario sí se guarda");
  move(0, false);
  // Aparecer arriba de otra forma (al lado de una amistad): no abre escenarios.
  at(160);
  check(climbing.reached === 2 && Math.round(climbing.best) === 80, "aparecer arriba de un salto no es haber llegado");
  move(0, false);
  b.x = AX + 60;
  at(0);
  check(climbing.climb === null, "fuera de la torre, nada");
  check(climbAt(AX, 100, AZ) !== null && climbAt(AX + 20, 100, AZ) === null, "se está en ella solo dentro de su círculo");
  // La silla de arriba es un asiento, y solo a su altura.
  const [sx, sy, sz] = CLIMB.seats![0]!;
  const seat = findSeat(AX + sx + 0.6, AZ + sz, 1.8, 200);
  check(!!seat && Math.hypot(seat.x - AX - sx, seat.z - AZ - sz) < 0.5 && sy > 200, "arriba del todo hay donde sentarse");
  check(findSeat(AX + sx, AZ + sz, 1.0, 0) === null, "y desde la calle, no");
}

/* ------------------------------------------------------------------ */
console.log("La cámara, subiendo:");
/* ------------------------------------------------------------------ */
{
  // La que da la vuelta con quien sube (climbTurn) y la que no se mete detrás de la pared (climbAside).
  const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
  const deg = (r: number) => Math.round((r * 180) / Math.PI);
  const climb = (assist: boolean) => {
    let yaw = 0, was = true, manual = 0, big = 0, n = 0, fast = 0, midair = 0, past = 0, near = Infinity, air = 0, bounces = gadgetFx.bounce.n;
    const cam = { x: 0, z: 0 };
    const r = play(ROUTE, {
      each: (b, pk, dt) => {
        climbFrame(b, pk, dt);
        const turned = assist ? climbTurn(b, pk, dt, false, yaw) : 0;
        yaw += turned;
        fast = Math.max(fast, Math.abs(turned) / dt);
        const held = b.grounded || pk.move !== "none" || gadgetFx.lift;
        if (gadgetFx.bounce.n !== bounces) air = -99; // botando no se llega a pisar: ahí sí gira
        bounces = gadgetFx.bounce.n;
        air = held ? 0 : air + dt;
        if (air > 0.35) midair = Math.max(midair, Math.abs(turned) / dt);
        if (pk.move === "wallrun") {
          // Por la pared: no mira más allá de ella, y la cámara (a la distancia de siempre) queda por delante de su cara.
          const over = wrap(yaw - Math.atan2(-pk.dx, -pk.dz)) * Math.sign(turned || 1);
          if (turned) past = Math.max(past, over);
          cam.x = b.x + Math.sin(yaw + 0.35) * 4.2;
          cam.z = b.z + Math.cos(yaw + 0.35) * 4.2;
          climbAside(pk, cam, dt);
          if (pk.t > 0.15) near = Math.min(near, cam.x * pk.nx + cam.z * pk.nz - pk.wallD + BODY_RADIUS);
        } else climbAside(pk, cam, dt);
        const off = !b.grounded && pk.move === "none";
        if (off && was && Math.hypot(b.vx, b.vz) > 2) {
          const h = Math.atan2(-b.vx, -b.vz), e = Math.abs(wrap(h - yaw));
          manual += e;
          n++;
          if (e > 0.5) big++;
          yaw = h;
        }
        was = !off;
      },
    });
    return { r, manual, big, n, fast, midair, past, near };
  };
  const alone = climb(false), helped = climb(true);
  check(helped.r.done && helped.manual < alone.manual * 0.65 && helped.big < alone.big * 0.6, `subiendo, la cámara da la vuelta con uno: a mano hay que girarla ${deg(helped.manual)}° en toda la torre, no ${deg(alone.manual)}°`);
  check(helped.fast < 2.3 && helped.midair < 0.05, `gira con calma (${deg(helped.fast)}°/s como mucho) y nunca a mitad de un salto, que lo torcería`);
  check(helped.past < 0.03, `corriendo por una pared, hasta mirar a lo largo de ella y no más (${deg(helped.past)}°): el salto con el que se acaba va por ahí`);
  check(helped.near > 0.05, `y aunque se mire hacia el sitio que viene, la cámara no se mete en la pared (${helped.near.toFixed(2)} m de su cara)`);
  // Un salto de sitio (el montacargas) o moverla uno: se queda como esté.
  const pk = createParkour(), b = createBody(AX + 9, 60, AZ);
  let yaw = 1;
  const stand = (x: number, z: number, secs: number, touched = false) => {
    let turned = 0;
    for (let i = 0; i < secs * 60; i++) {
      b.x += (x - b.x) * 0.12;
      b.z += (z - b.z) * 0.12;
      b.grounded = true;
      clock += 1000 / 60;
      climbFrame(b, pk, 1 / 60);
      const d = climbTurn(b, pk, 1 / 60, touched, yaw);
      yaw += d;
      turned += d;
    }
    return turned;
  };
  stand(AX + 9, AZ, 0.5);
  b.x = AX - 9;
  const lift = stand(AX - 9, AZ, 0.5);
  const mine = stand(AX - 6.4, AZ + 6.4, 0.6, true);
  stand(AX - 6.4, AZ + 6.4, 0.8);
  const hers = stand(AX, AZ + 9, 1.2);
  check(lift === 0 && mine === 0 && Math.abs(hers) > 0.5, `al llegar de un salto no gira (${deg(lift)}°), y mientras la mueve quien juega manda él (${deg(mine)}°; al dejarla, ${deg(hers)}°)`);
  // Más lejos, sobre todo en un móvil de pie: hay que ver el sitio siguiente.
  for (let i = 0; i < 400; i++) climbFrame(b, pk, 1 / 60);
  const upright = climbFar(0.46), wide = climbFar(1.78);
  b.x = AX + 60;
  for (let i = 0; i < 400; i++) climbFrame(b, pk, 1 / 60);
  check(upright > 1.6 && wide > 1.2 && wide < 1.3 && Math.abs(climbFar(0.46) - 1) < 0.01, `va más lejos subiendo (×${wide.toFixed(2)}; ×${upright.toFixed(2)} con el móvil de pie), y fuera de la torre como siempre`);
}

/* ------------------------------------------------------------------ */
console.log("Los metros que cuenta el servidor:");
/* ------------------------------------------------------------------ */
{
  let now = 1_000_000;
  const H = 200;
  const saves: number[] = [];
  const pose = (r: ClimbRun, m: number, jump = false, ms = 200) => {
    now += ms;
    const s = stepClimb(r, m, jump, now, H);
    if (s !== null) saves.push(s);
  };
  const go = (r: ClimbRun, from: number, to: number, v: number) => {
    const n = Math.ceil(Math.abs(to - from) / (v * 0.2));
    for (let k = 1; k <= n; k++) pose(r, from + ((to - from) * k) / n);
  };
  const stay = (r: ClimbRun, m: number, s: number) => {
    for (let k = 0; k < s * 5; k++) pose(r, m);
  };
  const a = newClimbRun("t");
  stay(a, 0, 1);
  go(a, 0, 30, 3);
  stay(a, 30, 1.2);
  go(a, 30, 37, 12); // un bote que no llega a nada
  go(a, 37, 0, 20);
  check(saves.at(-1) === 30, `cuenta donde se ha estado de pie, no lo alto de un bote (${saves.at(-1)})`);
  const n1 = saves.length;
  go(a, 0, 25, 3);
  stay(a, 25, 1.2);
  go(a, 25, 0, 20);
  check(saves.length === n1, "quedarse por debajo de lo ya apuntado no escribe nada");
  const b = newClimbRun("t");
  pose(b, 120, true);
  stay(b, 125, 3);
  go(b, 125, 0, 20);
  check(saves.length === n1, "llegar de un salto no cuenta");
  stay(b, 0, 1);
  go(b, 0, 90, 30);
  stay(b, 90, 2);
  go(b, 90, 0, 25);
  check(saves.length === n1, "ni subir más deprisa de lo posible");
  const c = newClimbRun("t");
  stay(c, 0, 1);
  go(c, 0, 200, 2);
  stay(c, 200, 1.2);
  check(saves.at(-1) === 200 && saves.length - n1 < 12, `arriba del todo se apunta enseguida, y por el camino poco (${saves.length - n1} veces)`);
  const d = newClimbRun("t");
  stay(d, 0, 1);
  go(d, 0, 12, 3);
  stay(d, 12, 1.2);
  check(climbDue(d) === 12 && climbDue(d) === null, "al irse, lo que quede sin apuntar (una vez)");
  const pts = [[0, 0, 0], [0, 40, 0], [0, 200, 0]];
  check(minRaceMs(pts) > 30_000, "la contrarreloj no se hace en menos de lo que se tarda en subir");
}

if (fails) {
  console.log(`\n${fails} fallo(s)`);
  process.exit(1);
}
console.log("\nTodo bien.");
