/**
 * Banco de conformidad del protocolo v0.
 *
 *   XENXO_URL=http://localhost:8787 XENXO_AGENT_KEY=... npm run conformance
 *   XENXO_ONLY=chat npm run conformance     (solo los escenarios con «chat» en el nombre)
 *
 * Sale con código 1 si algún escenario falla. Es la red de seguridad para que
 * cualquier cambio (tuyo o de una IA) no rompa el contrato.
 */
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { AVATAR_PRESETS } from "../../realtime/src/avatar-presets";
import { BUDGETS, ClientMessage, decodeLp, Emote, EMOTES, encodeGhost, encodeLp, GameManifest, GHOST_HZ, isWeaponId, LabelV1, msg, PLACES, WEAPON_IDS, WEAPONS, type LpLook } from "@xenxo/protocol";
import { XenxoClient } from "./client";
import { makeBoxGlb, makeCoverPng, makeVrmMannequin, withExternalImage } from "./fixtures";
import { Api } from "./http";
import { SoftwarePasskey } from "./webauthn";

const baseUrl = process.env.XENXO_URL ?? "http://localhost:8787";
const agentKey = process.env.XENXO_AGENT_KEY;
const adminKey = process.env.XENXO_ADMIN_KEY;

/** Primera parcela libre de un distrito (para publicar en las pruebas). */
async function freeParcel(district = "taller"): Promise<string> {
  const r = await fetch(new URL("/districts", baseUrl));
  const { districts } = (await r.json()) as { districts: { id: string; parcels: { id: string; project_id: string | null }[] }[] };
  const q = districts.find((d) => d.id === district)?.parcels.find((p) => !p.project_id);
  if (!q) throw new Error(`no quedan parcelas libres en ${district}`);
  return q.id;
}

/** Parcela libre en el primer distrito que la tenga (las pruebas repetidas llenan los distritos). */
async function freeSpot(order = ["arcade", "pixel", "cero", "taller"]): Promise<{ district: string; parcel: string }> {
  for (const district of order) {
    const parcel = await freeParcel(district).catch(() => null);
    if (parcel) return { district, parcel };
  }
  throw new Error("no quedan parcelas libres en ningún distrito");
}

let failed = 0;
/** XENXO_ONLY=<texto>: solo los escenarios cuyo nombre lo contenga (para repetir uno mientras se trabaja en él). */
const only = process.env.XENXO_ONLY?.toLowerCase();
async function scenario(name: string, fn: () => Promise<void>, timeoutMs = 15_000) {
  if (only && !name.toLowerCase().includes(only)) return;
  try {
    await Promise.race([
      fn(),
      new Promise((_, reject) => setTimeout(() => reject(new Error(`timeout de ${timeoutMs / 1000} s`)), timeoutMs)),
    ]);
    console.log(`  ✓ ${name}`);
  } catch (e) {
    failed++;
    console.log(`  ✗ ${name}\n      ${(e as Error).message}`);
  }
}
function assert(cond: unknown, why: string): asserts cond {
  if (!cond) throw new Error(why);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** El código HTTP de una llamada de `Api` (200 si fue bien). */
const httpStatus = (r: { ok: boolean }) => (r.ok ? 200 : (r as unknown as { status: number }).status);

/**
 * Ir andando (o corriendo) de `from` a `to` mandando poses cada `stepMs`: el servidor no admite
 * saltos para las actividades (más de unos 15 m de golpe o más de 40 m/s seguidos), así que las
 * pruebas se mueven como un cliente de verdad. `speed` en m/s (a pie, en una carrera: 16 como mucho).
 */
async function walk(c: XenxoClient, from: [number, number, number], to: [number, number, number], speed = 30, stepMs = 200) {
  const d = Math.hypot(to[0] - from[0], to[2] - from[2]);
  const n = Math.max(1, Math.ceil(d / ((speed * stepMs) / 1000)));
  for (let i = 1; i <= n; i++) {
    const k = i / n;
    c.pose([from[0] + (to[0] - from[0]) * k, from[1] + (to[1] - from[1]) * k, from[2] + (to[2] - from[2]) * k]);
    await sleep(stepMs);
  }
}

console.log(`Conformidad xenxo protocolo v0 contra ${baseUrl}\n`);

await scenario("un invitado entra y recibe WELCOME + SNAPSHOT con la plaza", async () => {
  const c = await XenxoClient.connect({ baseUrl, displayName: "conf-guest" });
  assert(c.welcome.principal.kind === "guest", "debería ser invitado");
  assert(c.snapshot.entities.some((e) => e.entity_id === "tower_body"), "falta el campanario de la plaza");
  assert(c.snapshot.entities.some((e) => e.entity_id === "fountain"), "falta la fuente de la plaza");
  c.close();
});

await scenario("versión de protocolo desconocida → unsupported_version", async () => {
  const c = await XenxoClient.connect({ baseUrl });
  const err = c.next("ERROR");
  c.sendRaw({ v: 99, type: "PING", payload: { t: 0 } });
  assert((await err).payload.code === "unsupported_version", "código incorrecto");
  c.close();
});

await scenario("un invitado no puede construir → forbidden", async () => {
  const c = await XenxoClient.connect({ baseUrl });
  const r = await c.mutate({ op: "SPAWN", components: { "transform@1": { p: [10, 0, 10] } } });
  assert(r.type === "ERROR" && r.payload.code === "forbidden", `esperaba forbidden, llegó ${r.type}`);
  c.close();
});

await scenario("dos clientes se ven: las poses de A llegan a B", async () => {
  const a = await XenxoClient.connect({ baseUrl, displayName: "conf-a" });
  const b = await XenxoClient.connect({ baseUrl, displayName: "conf-b" });
  const got = b.next("POSES", (m) => m.payload.poses.some((p) => p.session_id === a.welcome.session_id), 3000);
  a.pose([30, 1.6, 40]);
  await got;
  a.close();
  b.close();
});

await scenario("poses: cada una con la hora en que se tomó, sin eco y sin perder las que llegan juntas", async () => {
  const a = await XenxoClient.connect({ baseUrl, displayName: "conf-reloj-a" });
  const b = await XenxoClient.connect({ baseUrl, displayName: "conf-reloj-b" });
  const A = a.welcome.session_id;
  /** Lo que B ve de A: dónde estaba (x) y a qué hora del servidor se tomó la muestra (`t` del lote menos su `age`). */
  const seen: { x: number; taken: number; age: number | undefined; batch: number }[] = [];
  b.onMessage((m) => {
    if (m.type !== "POSES") return;
    for (const p of m.payload.poses) if (p.session_id === A) seen.push({ x: p.head.p[0], taken: m.payload.t - (p.age ?? 0), age: p.age, batch: m.payload.t });
  });
  const send = (t: number, x: number) => a.sendRaw(msg("POSE", { t, head: { p: [x, 1.6, 40], r: [0, 0, 0, 1] } }));
  // El reloj de A no es el del servidor (otro origen): solo valen sus diferencias.
  const T0 = 5_000_000;
  send(T0, 30);
  await sleep(450);
  // La red se atascó: tres muestras tomadas cada 150 ms llegan a la vez.
  send(T0 + 150, 31);
  send(T0 + 300, 32);
  send(T0 + 450, 33);
  await sleep(400);
  const burst = [31, 32, 33].map((x) => seen.find((q) => q.x === x));
  assert(burst.every(Boolean), `las tres que llegan juntas se reparten (llegaron ${seen.map((q) => q.x).join(", ")})`);
  const [p1, p2, p3] = burst as { x: number; taken: number; age: number | undefined; batch: number }[];
  assert(Math.abs(p2!.taken - p1!.taken - 150) <= 12 && Math.abs(p3!.taken - p2!.taken - 150) <= 12, `cada una queda fechada cuando se tomó, a 150 ms de la anterior (${p2!.taken - p1!.taken} y ${p3!.taken - p2!.taken} ms)`);
  assert(seen.every((q) => q.taken <= q.batch && q.batch - q.taken <= 1000 && (q.age === undefined || (Number.isInteger(q.age) && q.age > 0))), "`age` es un entero de ms (ausente si es 0) y nunca más de un segundo");
  assert((p1!.age ?? 0) >= 250, `la primera de las tres se tomó unos 300 ms antes de llegar (age = ${p1!.age})`);
  // Los decimales que viajan: milímetros y diezmilésimas.
  const exact = b.next("POSES", (m) => m.payload.poses.some((p) => p.session_id === A && p.head.p[0] === 34.123), 3000);
  await sleep(250);
  a.sendRaw(msg("POSE", { t: T0 + 900, head: { p: [34.1234567, 1.6000004, 40], r: [0, 0.38268343236, 0, 0.92387953251] } }));
  const m = await exact;
  const got = m.payload.poses.find((p) => p.session_id === A)!;
  assert(got.head.p[1] === 1.6 && got.head.r[1] === 0.3827 && got.head.r[3] === 0.9239, `posiciones con milímetros y giros con diezmilésimas (${JSON.stringify(got.head)})`);
  // Nadie recibe su propia pose.
  assert(!a.received.some((x) => x.type === "POSES" && x.payload.poses.some((p) => p.session_id === A)), "A no recibe su propia pose");
  // De media, 15 por segundo como mucho: de veinte de golpe pasan unas pocas, no todas.
  await sleep(400);
  const before = seen.length;
  for (let i = 0; i < 20; i++) send(T0 + 2000 + i, 50 + i);
  await sleep(400);
  const passed = seen.length - before;
  assert(passed >= 1 && passed <= 6, `de veinte poses de golpe pasan ${passed} (el exceso se descarta)`);
  a.close();
  b.close();
});

await scenario("gestos: el emote de A llega a B con su pose (también golpes seguidos y reacciones); uno mal formado se descarta", async () => {
  const a = await XenxoClient.connect({ baseUrl, displayName: "conf-emote-a" });
  const b = await XenxoClient.connect({ baseUrl, displayName: "conf-emote-b" });
  const got = b.next("POSES", (m) => m.payload.poses.some((p) => p.session_id === a.welcome.session_id && p.emote === "dance"), 3000);
  a.pose([31, 1.6, 41], 0, "dance");
  await got;
  // Los gestos que conocen los clientes (también los golpes seguidos y las reacciones) son emotes válidos y viajan igual.
  const invalid = EMOTES.filter((e) => !Emote.safeParse(e).success);
  assert(!invalid.length, `todos los gestos conocidos pasan el esquema (${invalid.join(", ")})`);
  for (const emote of ["cross", "roundhouse", "hit_head", "fold_arms"]) {
    // (el servidor descarta las poses que llegan a menos de 1/15 s de la anterior)
    await new Promise((r) => setTimeout(r, 150));
    const seen = b.next("POSES", (m) => m.payload.poses.some((p) => p.session_id === a.welcome.session_id && p.emote === emote), 3000);
    a.pose([31, 1.6, 41], 0, emote);
    await seen;
  }
  // Un emote con mayúsculas o espacios no pasa el esquema: el servidor lo rechaza como bad_message.
  const bad = a.next("ERROR", (m) => m.payload.code === "bad_message", 3000);
  a.sendRaw(JSON.stringify({ ...msg("POSE", { t: Date.now(), head: { p: [31, 1.6, 41], r: [0, 0, 0, 1] } }), payload: { t: Date.now(), head: { p: [31, 1.6, 41], r: [0, 0, 0, 1] }, emote: "Bailar mucho" } }));
  await bad;
  a.close();
  b.close();
});

await scenario("coche: solo en Arcade (WELCOME.cars), donde los demás ven el coche de A (y si va dentro); en los demás distritos y en la plaza se va a pie; un vehículo desconocido no pasa", async () => {
  const chunkId = "c_1_0";
  const a = await XenxoClient.connect({ baseUrl, chunkId, displayName: "conf-coche-a" });
  const b = await XenxoClient.connect({ baseUrl, chunkId, displayName: "conf-coche-b" });
  assert(a.welcome.cars === true, "Arcade dice que tiene coches (WELCOME.cars)");
  b.pose([32, 1.6, 128]);
  await new Promise((r) => setTimeout(r, 300));
  const got = b.next("POSES", (m) => m.payload.poses.some((p) => p.session_id === a.welcome.session_id && p.vehicle === "car" && p.car?.p[0] === 34), 3000);
  for (let i = 0; i < 3; i++) {
    a.pose([34, 1.2, 126], 0.3, undefined, { p: [34, 0, 126], inside: true });
    await new Promise((r) => setTimeout(r, 220));
  }
  await got;
  // Aparcado: el coche sigue ahí, la persona va a pie.
  const parked = b.next("POSES", (m) => m.payload.poses.some((p) => p.session_id === a.welcome.session_id && !p.vehicle && p.car?.p[2] === 126), 3000);
  for (let i = 0; i < 3; i++) {
    a.pose([36, 1.6, 126], 0.3, undefined, { p: [34, 0, 126], inside: false });
    await new Promise((r) => setTimeout(r, 220));
  }
  await parked;
  const bad = a.next("ERROR", (m) => m.payload.code === "bad_message", 3000);
  a.sendRaw(JSON.stringify({ ...msg("POSE", { t: Date.now(), head: { p: [34, 1.6, 126], r: [0, 0, 0, 1] } }), payload: { t: Date.now(), head: { p: [34, 1.6, 126], r: [0, 0, 0, 1] }, vehicle: "tanque" } }));
  await bad;
  a.close();
  b.close();
  // En los demás distritos (aquí, Distrito Cero) y en la plaza no hay coches: la pose llega, pero a
  // pie y sin coche.
  for (const [place, where] of [["c_-1_-1", "en otro distrito"], [undefined, "en la plaza"]] as const) {
    const pa = await XenxoClient.connect({ baseUrl, ...(place ? { chunkId: place } : {}), displayName: "conf-coche-pa" });
    const pb = await XenxoClient.connect({ baseUrl, ...(place ? { chunkId: place } : {}), displayName: "conf-coche-pb" });
    assert(pa.welcome.cars === undefined, `${where} el lugar no dice que tenga coches`);
    pb.pose([31, 1.6, 41]);
    await sleep(250);
    const seen = pb.next("POSES", (m) => m.payload.poses.some((p) => p.session_id === pa.welcome.session_id), 3000);
    pa.pose([30, 1.6, 40], 0, undefined, { p: [30, 0, 42], inside: true });
    const m = await seen;
    const pp = m.payload.poses.find((p) => p.session_id === pa.welcome.session_id);
    assert(!pp?.vehicle && !pp?.car, `${where} se va a pie`);
    pa.close();
    pb.close();
  }
});

await scenario("coche con su color: el elegido viaja con el coche en la pose (car_paint); los de serie, para todos; uno de insignia sin la insignia (ni la sesión con `cp`) no pasa, y sin coche no viaja", async () => {
  const chunkId = "c_1_0";
  const a = await XenxoClient.connect({ baseUrl, chunkId, displayName: "conf-color-a" });
  const b = await XenxoClient.connect({ baseUrl, chunkId, displayName: "conf-color-b" });
  b.pose([40, 1.6, 128]);
  await sleep(300);
  const send = (paint: string | undefined, car = true) =>
    a.sendRaw(
      msg("POSE", {
        t: Date.now(),
        head: { p: [42, 1.2, 126], r: [0, 0, 0, 1] },
        ...(car ? { car: { p: [42, 0, 126], r: [0, 0, 0, 1] }, vehicle: "car" as const } : {}),
        ...(paint ? { car_paint: paint as "azul" } : {}),
      }),
    );
  const mine = (m: { payload: { poses: { session_id: string; car?: unknown; car_paint?: string }[] } }) => m.payload.poses.find((p) => p.session_id === a.welcome.session_id);
  const series = b.next("POSES", (m) => mine(m)?.car_paint === "azul", 3000);
  for (let i = 0; i < 3; i++) {
    send("azul");
    await sleep(220);
  }
  await series;
  // De insignia (el Gran Premio) sin tenerla: el coche llega, sin ese color (los demás le ponen el de serie de su número).
  const locked = b.next("POSES", (m) => !!mine(m)?.car && mine(m)?.car_paint === undefined, 3000);
  for (let i = 0; i < 3; i++) {
    send("neon");
    await sleep(220);
  }
  await locked;
  // Sin coche, el color no viaja.
  const walking = b.next("POSES", (m) => !!mine(m) && !mine(m)?.car && mine(m)?.car_paint === undefined, 3000);
  for (let i = 0; i < 3; i++) {
    send("azul", false);
    await sleep(220);
  }
  await walking;
  // Un color que no existe no pasa el esquema.
  const bad = a.next("ERROR", (m) => m.payload.code === "bad_message", 3000);
  a.sendRaw(JSON.stringify({ ...msg("POSE", { t: Date.now(), head: { p: [42, 1.6, 126], r: [0, 0, 0, 1] } }), payload: { t: Date.now(), head: { p: [42, 1.6, 126], r: [0, 0, 0, 1] }, car: { p: [42, 0, 126], r: [0, 0, 0, 1] }, car_paint: "oro-macizo" } }));
  await bad;
  a.close();
  b.close();
});

await scenario("coche con el color de una insignia ganada aquí: quien termina el Gran Premio con su cuenta y la conexión abierta (su sesión aún no lleva `cp`) puede llevar ya `neon` sin reconectar, y el Worker le da la sesión nueva con él; uno de insignia que no ha ganado sigue sin pasar", async () => {
  const api = new Api(baseUrl);
  await api.register(`conf ${randomUUID().slice(0, 6)}`);
  const u = await XenxoClient.connect({ baseUrl, chunkId: "c_1_0", token: api.token });
  const w = await XenxoClient.connect({ baseUrl, chunkId: "c_1_0", displayName: "conf-color-mira" });
  type CP = { race: string; role: string; order?: number; grid?: number[][] };
  const gates = u.snapshot.entities
    .filter((e) => e.owner === "system" && (e.components["checkpoint@1"] as CP | undefined)?.race === "gp")
    .map((e) => ({ id: e.entity_id, cp: e.components["checkpoint@1"] as CP, p: (e.components["transform@1"] as { p: number[] }).p }));
  const start = gates.find((g) => g.cp.role === "start")!;
  const fin = gates.find((g) => g.cp.role === "finish")!;
  const cps = gates.filter((g) => g.cp.role === "cp").sort((a, b) => a.cp.order! - b.cp.order!);
  let at = start.cp.grid![0]!.slice();
  const pose = (p: number[], paint?: string) =>
    u.sendRaw(msg("POSE", { t: Date.now(), head: { p: [p[0]!, p[1]! + 1.2, p[2]!], r: [0, 0, 0, 1] }, car: { p: [p[0]!, p[1]!, p[2]!], r: [0, 0, 0, 1] }, vehicle: "car", ...(paint ? { car_paint: paint as "azul" } : {}) }));
  // Como el coche (36 m/s), en línea recta de puerta en puerta.
  const drive = async (to: number[]) => {
    const from = at.slice();
    const n = Math.max(1, Math.ceil(Math.hypot(to[0]! - from[0]!, to[2]! - from[2]!) / (36 * 0.2)));
    for (let i = 1; i <= n; i++) {
      at = from.map((x, k) => x + ((to[k]! - x) * i) / n);
      pose(at);
      await sleep(200);
    }
  };
  const pass = (id: string) => u.sendRaw(msg("CHECKPOINT", { entity_id: id }, { id: randomUUID() }));
  const mine = (m: { payload: { poses: { session_id: string; car?: unknown; car_paint?: string }[] } }) => m.payload.poses.find((p) => p.session_id === u.welcome.session_id);
  // Antes de ganarla, no pasa.
  const before = w.next("POSES", (m) => !!mine(m)?.car && mine(m)?.car_paint === undefined, 4000);
  for (let i = 0; i < 3; i++) {
    pose(at, "neon");
    await sleep(220);
  }
  await before;
  const opened = u.next("ROUND", (m) => m.payload.race === "gp" && m.payload.state === "countdown", 8000);
  pass(start.id);
  const r = (await opened).payload;
  const off = r.now - Date.now();
  while (Date.now() + off < r.go_at + 300) {
    pose(at);
    await sleep(250);
  }
  let done: { state: string; ms?: number } | null = null;
  for (let lap = 1; lap <= 2; lap++) {
    for (const g of [...cps, fin]) {
      await drive(g.p);
      await sleep(120);
      const last = lap === 2 && g === fin;
      const finished = last ? u.next("RACE", (m) => m.payload.race === "gp" && m.payload.state === "finish", 8000) : null;
      pass(g.id);
      if (finished) done = (await finished).payload;
    }
  }
  assert(done?.ms !== undefined, "termina el Gran Premio con su cuenta");
  // Sin reconectar: el distrito mira lo que guarda y le deja llevar su color.
  const neon = w.next("POSES", (m) => mine(m)?.car_paint === "neon", 4000);
  for (let i = 0; i < 3; i++) {
    pose(at, "neon");
    await sleep(220);
  }
  await neon;
  const lima = w.next("POSES", (m) => !!mine(m)?.car && mine(m)?.car_paint === undefined, 4000);
  for (let i = 0; i < 3; i++) {
    pose(at, "lima");
    await sleep(220);
  }
  await lima;
  // Y el Worker le da la insignia con una sesión nueva que ya lleva el color (`cp`).
  const chk = await api.call<{ new: { id: string }[]; token?: string; principal?: { cp?: string[] } }>("POST", "/me/badges/check");
  assert(chk.ok && chk.data.new.some((b) => b.id === "arcade_gp") && !!chk.data.token, `la insignia, con sesión nueva (${JSON.stringify(chk.ok && chk.data.new)})`);
  const cp = chk.data.principal?.cp ?? [];
  assert(cp.includes("neon") && !cp.includes("lima"), `la sesión nueva lleva sus colores (${JSON.stringify(cp)})`);
  u.close();
  w.close();
  await api.call("DELETE", "/me");
}, 120_000);

await scenario("coche abollado: el daño viaja con el coche en la pose (car_damage) y los demás lo reciben tal cual; sin coche no viaja, arreglado deja de ir y uno mal hecho no pasa", async () => {
  const chunkId = "c_1_0";
  const a = await XenxoClient.connect({ baseUrl, chunkId, displayName: "conf-abollado-a" });
  const b = await XenxoClient.connect({ baseUrl, chunkId, displayName: "conf-abollado-b" });
  const A = a.welcome.session_id;
  const r = [0, 0, 0, 1] as [number, number, number, number];
  const send = (head: [number, number, number], extra: Record<string, unknown>) => a.sendRaw(msg("POSE", { t: Date.now(), head: { p: head, r }, ...extra }) as never);
  const damage = { dent: [3, 12, 0, 0, 0, 0, 0, 5, 0, 0, 0, 0, 0, 0], wheel: [0, 2, 0, 4], broken: 1 | 16, engine: 2 };
  b.pose([44, 1.6, 128]);
  await sleep(300);
  const same = (x: unknown) => JSON.stringify(x) === JSON.stringify(damage);
  const seen = b.next("POSES", (m) => m.payload.poses.some((p) => p.session_id === A && p.vehicle === "car" && same(p.car_damage)), 3000);
  for (let i = 0; i < 3; i++) {
    send([46, 1.2, 126], { vehicle: "car", car: { p: [46, 0, 126], r }, car_damage: damage });
    await sleep(220);
  }
  await seen;
  // Sin coche, el daño no viaja (no hay coche que dibujar).
  const bare = b.next("POSES", (m) => m.payload.poses.some((p) => p.session_id === A && !p.car && p.head.p[0] === 47), 3000);
  for (let i = 0; i < 3; i++) {
    send([47, 1.6, 126], { car_damage: damage });
    await sleep(220);
  }
  const pb = (await bare).payload.poses.find((p) => p.session_id === A);
  assert(!pb?.car_damage, "sin coche, el daño no viaja");
  // Arreglado (sin el campo): los demás dejan de recibirlo.
  const fixed = b.next("POSES", (m) => m.payload.poses.some((p) => p.session_id === A && p.car?.p[0] === 48 && !p.car_damage), 3000);
  for (let i = 0; i < 3; i++) {
    send([48, 1.2, 126], { vehicle: "car", car: { p: [48, 0, 126], r } });
    await sleep(220);
  }
  await fixed;
  // Uno mal hecho (13 zonas, una rueda de más, un nivel que no existe) no pasa.
  for (const wrong of [{ ...damage, dent: damage.dent.slice(1) }, { ...damage, wheel: [0, 0, 0, 0, 0] }, { ...damage, engine: 4 }]) {
    const bad = a.next("ERROR", (m) => m.payload.code === "bad_message", 3000);
    send([48, 1.2, 126], { vehicle: "car", car: { p: [48, 0, 126], r }, car_damage: wrong });
    await bad;
  }
  a.close();
  b.close();
});

await scenario("gente: reacciones a los de alrededor, acciones en pareja con propuesta y respuesta, y modo pelea solo con consentimiento y en los distritos", async () => {
  const send = (c: XenxoClient, type: string, payload: unknown) => c.sendRaw(JSON.stringify(msg(type, payload)));
  const chunkId = "c_1_0"; // Arcade: estilo «comic»
  const a = await XenxoClient.connect({ baseUrl, chunkId, displayName: "conf-gente-a" });
  const b = await XenxoClient.connect({ baseUrl, chunkId, displayName: "conf-gente-b" });
  assert(a.welcome.fight === "comic", `Arcade pelea en estilo «comic» (WELCOME.fight = ${a.welcome.fight})`);
  const A = a.welcome.session_id, B = b.welcome.session_id;
  for (let i = 0; i < 2; i++) {
    a.pose([40, 1.6, 120]);
    b.pose([41, 1.6, 120]);
    await sleep(220);
  }
  // Reacción: le llega al de al lado.
  const react = b.next("REACTION", (m) => m.payload.session_id === A && m.payload.kind === "heart", 3000);
  send(a, "REACT", { kind: "heart" });
  await react;
  const fast = a.next("ERROR", (m) => m.payload.code === "rate_limited", 3000);
  send(a, "REACT", { kind: "fire" });
  await fast;
  // En pareja: A propone, B recibe la propuesta y acepta; empieza para los dos.
  const offer = b.next("PAIR_OFFER", (m) => m.payload.from === A && m.payload.kind === "high_five", 3000);
  send(a, "PAIR", { to: B, kind: "high_five" });
  await offer;
  const startA = a.next("PAIR_START", (m) => m.payload.a === A && m.payload.b === B, 3000);
  send(b, "PAIR", { to: A, kind: "high_five", answer: true });
  await startA;
  // Una respuesta a una propuesta que no existe no hace nada.
  const gone = b.next("ERROR", (m) => m.payload.code === "not_found", 3000);
  send(b, "PAIR", { to: A, kind: "hug", answer: true });
  await gone;
  // Rechazar: a quien propuso le llega PAIR_END.
  const offer2 = b.next("PAIR_OFFER", (m) => m.payload.kind === "hug", 3000);
  send(a, "PAIR", { to: B, kind: "hug" });
  await offer2;
  const declined = a.next("PAIR_END", (m) => m.payload.reason === "declined", 3000);
  send(b, "PAIR", { to: A, kind: "hug", answer: false });
  await declined;
  // Pelea: sin el modo pelea de los dos, no; con los dos, el golpe llega a todos.
  const noFight = a.next("ERROR", (m) => m.payload.code === "forbidden", 3000);
  send(a, "HIT", { to: B, move: "punch" });
  await noFight;
  send(a, "FIGHT", { on: true });
  const noConsent = a.next("ERROR", (m) => m.payload.code === "forbidden" && /modo pelea/.test(m.payload.message), 3000);
  send(a, "HIT", { to: B, move: "punch" });
  await noConsent;
  send(b, "FIGHT", { on: true });
  const flagged = a.next("POSES", (m) => m.payload.poses.some((p) => p.session_id === B && p.fight === true), 3000);
  b.pose([41, 1.6, 120]);
  await flagged;
  await sleep(650);
  const hit = b.next("HIT_EVENT", (m) => m.payload.from === A && m.payload.to === B && m.payload.style === "comic" && m.payload.move === "kick", 3000);
  send(a, "HIT", { to: B, move: "kick" });
  const ev = await hit;
  assert(ev.payload.dir[0] > 0.9 && ev.payload.fall, `una patada de dibujos tira al suelo hacia donde se da (dir ${ev.payload.dir}, cae ${ev.payload.fall})`);
  // Lejos, no (tras levantarse: mientras está en el suelo, los golpes no cuentan).
  await sleep(2600);
  for (let i = 0; i < 2; i++) {
    a.pose([40, 1.6, 120]);
    b.pose([50, 1.6, 120]);
    await sleep(220);
  }
  const far = a.next("ERROR", (m) => m.payload.code === "forbidden" && /lejos/.test(m.payload.message), 3000);
  send(a, "HIT", { to: B, move: "punch" });
  await far;
  a.close();
  b.close();
  // En la plaza no hay modo pelea; en Taller solo se empuja.
  const p = await XenxoClient.connect({ baseUrl, displayName: "conf-gente-plaza" });
  assert(!p.welcome.fight, "en la plaza no se pelea");
  const plaza = p.next("ERROR", (m) => m.payload.code === "forbidden", 3000);
  send(p, "FIGHT", { on: true });
  await plaza;
  p.close();
  const t = await XenxoClient.connect({ baseUrl, chunkId: "c_0_-1", displayName: "conf-gente-taller" });
  assert(t.welcome.fight === "shove", "Taller: solo empujones");
  send(t, "FIGHT", { on: true });
  const onlyShove = t.next("ERROR", (m) => m.payload.code === "forbidden" && /empuja/.test(m.payload.message), 3000);
  send(t, "HIT", { to: "alguien", move: "punch" });
  await onlyShove;
  t.close();
});

await scenario("modo pelea con vida: cada golpe resta (lo ven ella y los de cerca), deslizándose los puñetazos pasan por encima y la barrida tira; a cero, fuera de combate (sin golpear) hasta poder reaparecer con RESPAWN y toda la vida", async () => {
  const send = (c: XenxoClient, type: string, payload: unknown) => c.sendRaw(JSON.stringify(msg(type, payload)));
  const chunkId = "c_-1_0"; // Píxel: los puñetazos no tiran (así se llega a cero deprisa)
  const a = await XenxoClient.connect({ baseUrl, chunkId, displayName: "conf-vida-a" });
  const b = await XenxoClient.connect({ baseUrl, chunkId, displayName: "conf-vida-b" });
  assert(a.welcome.fight === "pixel", `Píxel pelea en estilo «pixel» (${a.welcome.fight})`);
  const A = a.welcome.session_id, B = b.welcome.session_id;
  const skew = a.welcome.server_time - Date.now();
  const at = (p: [number, number, number], emote?: string) => {
    a.pose([40, 1.6, 120]);
    b.pose(p, 0, emote);
  };
  for (let i = 0; i < 2; i++) {
    at([41, 1.6, 120]);
    await sleep(220);
  }
  const notDown = b.next("ERROR", (m) => m.payload.code === "bad_message", 3000);
  send(b, "RESPAWN", {});
  await notDown;
  // Al activar el modo pelea, la vida entera (a ella y a los de cerca).
  const full = a.next("HEALTH", (m) => m.payload.session_id === B && m.payload.hp === 100, 3000);
  send(a, "FIGHT", { on: true });
  send(b, "FIGHT", { on: true });
  await full;
  at([41, 1.6, 120]);
  await sleep(250);
  const hurt = a.next("HEALTH", (m) => m.payload.session_id === B && m.payload.hp === 90 && !m.payload.down_until, 3000);
  const hurtB = b.next("HEALTH", (m) => m.payload.session_id === B && m.payload.hp === 90, 3000);
  send(a, "HIT", { to: B, move: "punch" });
  await Promise.all([hurt, hurtB]);
  // Deslizándose (su pose lo dice), el puñetazo le pasa por encima. (Entre golpe y golpe el servidor pide
  // 600 ms: se espera con margen, que en una máquina cargada un mensaje se retrasa lo suyo.)
  at([41, 1.6, 120], "pk_slide");
  await sleep(800);
  const dodged = a.next("ERROR", (m) => (m.payload.detail as { reason?: string } | undefined)?.reason === "dodged", 3000);
  send(a, "HIT", { to: B, move: "punch" });
  await dodged;
  // La barrida tira (y quita su parte).
  at([41, 1.6, 120]);
  await sleep(800);
  const swept = b.next("HIT_EVENT", (m) => m.payload.from === A && m.payload.move === "slide" && m.payload.fall, 3000);
  const after = b.next("HEALTH", (m) => m.payload.session_id === B && m.payload.hp === 78, 3000);
  send(a, "HIT", { to: B, move: "slide" });
  await Promise.all([swept, after]);
  // Ya levantado (pasado el rato en que no se le puede dar, con margen por la red), a puñetazos hasta
  // cero: fuera de combate hasta `down_until`. Hacen falta ocho; se dan hasta que caiga (con tope),
  // uno cada 750 ms: con los justos y a 650 ms, en una máquina cargada dos llegaban antes de tiempo
  // (el servidor pide 600 ms entre golpe y golpe), no contaban y no se llegaba a cero.
  await sleep(2900);
  const ko = b.next("HEALTH", (m) => m.payload.session_id === B && m.payload.hp === 0 && !!m.payload.down_until, 14_000);
  const koEv = a.next("HIT_EVENT", (m) => m.payload.to === B && m.payload.ko === true && m.payload.fall, 14_000);
  let out = false;
  void ko.then(() => (out = true), () => {});
  for (let i = 0; i < 14 && !out; i++) {
    at([41, 1.6, 120]);
    send(a, "HIT", { to: B, move: "punch" });
    await sleep(750);
  }
  const [down] = await Promise.all([ko, koEv]);
  // Fuera de combate no se golpea, no se le puede golpear y reaparecer antes de tiempo no vale.
  const cant = b.next("ERROR", (m) => /fuera de combate/.test(m.payload.message), 3000);
  send(b, "HIT", { to: A, move: "punch" });
  await cant;
  const early = b.next("ERROR", (m) => m.payload.code === "forbidden" && /aún no/.test(m.payload.message), 3000);
  send(b, "RESPAWN", {});
  await early;
  await sleep(down.payload.down_until! - (Date.now() + skew) + 300);
  // Reaparece (en la entrada: la pose siguiente ya es allí) con toda la vida.
  const back = a.next("HEALTH", (m) => m.payload.session_id === B && m.payload.hp === 100 && !m.payload.down_until, 3000);
  send(b, "RESPAWN", {});
  await back;
  b.pose([32, 1.6, 150]);
  a.close();
  b.close();
}, 40_000);

await scenario("armas (Distrito Cero): con el modo pelea, un invitado dispara la pipa (resta su daño, lo ven los dos y el rayo llega también a quien dispara), pero ninguna otra; a su ritmo y a su alcance; el arma en la mano va en su pose; los disparos llegan a la gente de las salas desde lejos (un golpe no); y fuera de Cero no hay armas", async () => {
  const send = (c: XenxoClient, type: string, payload: unknown) => c.sendRaw(JSON.stringify(msg(type, payload)));
  const chunkId = "c_-1_-1"; // Distrito Cero
  const a = await XenxoClient.connect({ baseUrl, chunkId, displayName: "conf-armas-a" });
  const b = await XenxoClient.connect({ baseUrl, chunkId, displayName: "conf-armas-b" });
  assert(JSON.stringify(a.welcome.weapons) === JSON.stringify(["pipa"]), `un invitado, solo la pipa (${JSON.stringify(a.welcome.weapons)})`);
  const A = a.welcome.session_id, B = b.welcome.session_id;
  const at = (pb: [number, number, number] = [42, 1.6, 120]) => {
    a.pose([40, 1.6, 120]);
    b.pose(pb);
  };
  for (let i = 0; i < 2; i++) {
    at();
    await sleep(220);
  }
  // Sin el modo pelea, no se dispara.
  const noFight = a.next("ERROR", (m) => /modo pelea/.test(m.payload.message), 3000);
  send(a, "SHOOT", { weapon: "pipa", at: [42, 1.6, 120], to: B });
  await noFight;
  const full = a.next("HEALTH", (m) => m.payload.session_id === B && m.payload.hp === 100, 3000);
  send(a, "FIGHT", { on: true });
  send(b, "FIGHT", { on: true });
  await full;
  at();
  await sleep(250);
  // La pipa le da: le quita su daño; el disparo lo ven los dos (quien dispara, por si le dio).
  const shotA = a.next("SHOT", (m) => m.payload.from === A && m.payload.to === B && m.payload.weapon === "pipa", 3000);
  const shotB = b.next("SHOT", (m) => m.payload.from === A && m.payload.to === B && !!m.payload.dir, 3000);
  const hurt = b.next("HEALTH", (m) => m.payload.session_id === B && m.payload.hp === 100 - WEAPONS.pipa.damage, 3000);
  send(a, "SHOOT", { weapon: "pipa", at: [42, 1.6, 120], to: B });
  await Promise.all([shotA, shotB, hurt]);
  // Otra que no es suya (sin cuenta, ninguna), no.
  const notMine = a.next("ERROR", (m) => (m.payload.detail as { reason?: string } | undefined)?.reason === "weapon", 3000);
  send(a, "SHOOT", { weapon: "halcon", at: [42, 1.6, 120], to: B });
  await notMine;
  // A su ritmo: de dos seguidos, sale uno.
  await sleep(WEAPONS.pipa.gapMs + 80);
  let shots = 0;
  const off = b.onMessage((m) => void (m.type === "SHOT" && m.payload.from === A && shots++));
  send(a, "SHOOT", { weapon: "pipa", at: [42, 1.6, 120], to: B });
  send(a, "SHOOT", { weapon: "pipa", at: [42, 1.6, 120], to: B });
  await sleep(700);
  off();
  assert(shots === 1, `a su ritmo: de dos seguidos, uno (${shots})`);
  // A su alcance: a 30 m el rayo se queda en sus 18 y no le da.
  for (let i = 0; i < 2; i++) {
    at([40, 1.6, 150]);
    await sleep(220);
  }
  const far = b.next("SHOT", (m) => m.payload.from === A && !m.payload.to, 3000);
  send(a, "SHOOT", { weapon: "pipa", at: [40, 1.6, 150], to: B });
  const f = (await far).payload.at;
  const reach = Math.hypot(f[0] - 40, f[1] - 1.6, f[2] - 120);
  assert(reach <= WEAPONS.pipa.range + 0.01, `el rayo, hasta su alcance (${reach.toFixed(2)} m)`);
  // El arma en la mano se ve en su pose.
  await sleep(250);
  const seen = b.next("POSES", (m) => m.payload.poses.some((p) => p.session_id === A && p.weapon === "pipa"), 3000);
  a.sendRaw(msg("POSE", { t: Date.now(), head: { p: [40, 1.6, 121], r: [0, 0, 0, 1] }, weapon: "pipa" }));
  await seen;
  // La gente de las salas: un disparo les llega desde lejos (a los de cerca); un golpe, no.
  const lives = JSON.parse(readFileSync(new URL("../../realtime/src/district-interiors.json", import.meta.url), "utf8")) as { districts: Record<string, { npcs?: { x: number; y: number; z: number; room: number }[] }> };
  const res0 = lives.districts.cero!.npcs!.filter((n) => n.room >= 0)[0]!;
  for (let i = 0; i < 2; i++) {
    a.pose([res0.x + 20, res0.y + 1.6, res0.z]);
    b.pose([res0.x + 1, res0.y + 1.6, res0.z]);
    await sleep(220);
  }
  const resShot = b.next("NPC_HIT_EVENT", (m) => m.payload.res === 0 && m.payload.kind === "shot" && m.payload.from === A, 3000);
  send(a, "NPC_HIT", { res: 0, dir: [-1, 0], power: 1.7, kind: "shot" });
  await resShot;
  const tooFar = a.next("ERROR", (m) => /lejos/.test(m.payload.message), 3000);
  send(a, "NPC_HIT", { res: 0, dir: [-1, 0], power: 3, kind: "hit" });
  await tooFar;
  a.close();
  b.close();
  // Fuera de Distrito Cero no hay armas.
  const c = await XenxoClient.connect({ baseUrl, chunkId: "c_-1_0", displayName: "conf-armas-c" });
  assert(c.welcome.weapons === undefined, "en Píxel no hay armas");
  const nope = c.next("ERROR", (m) => /no hay armas/.test(m.payload.message), 3000);
  send(c, "SHOOT", { weapon: "pipa", at: [40, 1.6, 120] });
  await nope;
  c.close();
}, 30_000);

await scenario("ciudadanos compartidos: el servidor elige quién los lleva (NPC_HOST) entre quien sabe, reparte su estado a los demás y a quien llega, le pasa los golpes y las propuestas de quien está cerca (los de la gente de las salas, a los de cerca) y, si se aparta o se va, elige a otro", async () => {
  const send = (c: XenxoClient, type: string, payload: unknown) => c.sendRaw(JSON.stringify(msg(type, payload)));
  const chunkId = "c_1_0"; // Arcade
  const h = await XenxoClient.connect({ baseUrl, chunkId, displayName: "conf-npc-lleva", npcHost: true });
  const H = h.welcome.session_id;
  await h.next("NPC_HOST", (m) => m.payload.session_id === H, 3000);
  const r = await XenxoClient.connect({ baseUrl, chunkId, displayName: "conf-npc-otro" });
  const R = r.welcome.session_id;
  await r.next("NPC_HOST", (m) => m.payload.session_id === H, 3000);
  for (let i = 0; i < 2; i++) {
    h.pose([30, 1.6, 30]);
    r.pose([31, 1.6, 30]);
    await sleep(220);
  }
  // Su estado le llega al otro.
  const cast = [
    { i: 0, p: [31, 0, 32], r: 0, v: 1.2, e: "talk", d: "chat" },
    { i: 1, p: [60, 0, 60], r: 1, v: 0, e: "sit", d: "stay" },
  ];
  const got = r.next("NPC_STATE", (m) => m.payload.cast.length === 2 && m.payload.cast[0]!.e === "talk", 3000);
  send(h, "NPC_STATE", { t: Date.now(), cast });
  await got;
  // Quien no los lleva no reparte nada; un estado fuera del lugar no vale.
  send(r, "NPC_STATE", { t: Date.now(), cast: [{ i: 0, p: [1, 0, 1], r: 0, v: 0 }] });
  await sleep(300);
  assert(!h.received.some((m) => m.type === "NPC_STATE"), "el estado de quien no los lleva no se reparte");
  const bad = h.next("ERROR", (m) => m.payload.code === "bad_message", 3000);
  send(h, "NPC_STATE", { t: Date.now(), cast: [{ i: 0, p: [9999, 0, 0], r: 0, v: 0 }] });
  await bad;
  // El otro le da al que tiene al lado: a quien los lleva le llega con quién fue; al de lejos, no.
  const hitEv = h.next("NPC_HIT_EVENT", (m) => m.payload.from === R && m.payload.npc === 0 && m.payload.kind === "hit" && m.payload.power === 3.2, 3000);
  send(r, "NPC_HIT", { npc: 0, dir: [0, 2], power: 3.2, kind: "hit" });
  const ev = await hitEv;
  assert(Math.abs(Math.hypot(ev.payload.dir[0], ev.payload.dir[1]) - 1) < 1e-6, "la dirección llega normalizada");
  const far = r.next("ERROR", (m) => m.payload.code === "forbidden", 3000);
  send(r, "NPC_HIT", { npc: 1, dir: [1, 0], power: 3, kind: "hit" });
  await far;
  const pairEv = h.next("NPC_PAIR_EVENT", (m) => m.payload.from === R && m.payload.npc === 0 && m.payload.kind === "high_five", 3000);
  send(r, "NPC_PAIR", { npc: 0, kind: "high_five" });
  await pairEv;
  // Quien llega sabe enseguida quién los lleva y cómo están.
  const late = await XenxoClient.connect({ baseUrl, chunkId, displayName: "conf-npc-tarde" });
  await late.next("NPC_HOST", (m) => m.payload.session_id === H, 3000);
  await late.next("NPC_STATE", (m) => m.payload.cast.some((c) => c.i === 0), 3000);
  // La gente de las salas: un golpe a quien tienes al lado lo ven los de cerca (sin quien los lleve).
  for (let i = 0; i < 2; i++) {
    r.pose([59.25, 1.6, 3]);
    late.pose([60.5, 1.6, 3]);
    await sleep(220);
  }
  const resEv = late.next("NPC_HIT_EVENT", (m) => m.payload.res === 0 && m.payload.from === R, 3000);
  send(r, "NPC_HIT", { res: 0, dir: [0, -1], power: 3, kind: "hit" });
  await resEv;
  const both = r.next("ERROR", (m) => m.payload.code === "bad_message", 3000);
  send(r, "NPC_HIT", { npc: 0, res: 0, dir: [0, -1], power: 3, kind: "hit" });
  await both;
  // Si quien los lleva se aparta (pestaña en segundo plano), otro que sepa; si ese se va, nadie.
  const h2 = await XenxoClient.connect({ baseUrl, chunkId, displayName: "conf-npc-relevo", npcHost: true });
  const H2 = h2.welcome.session_id;
  h2.pose([32, 1.6, 30]);
  await sleep(250);
  const handoff = r.next("NPC_HOST", (m) => m.payload.session_id === H2, 3000);
  send(h, "NPC_HOSTING", { on: false });
  await handoff;
  const nobody = r.next("NPC_HOST", (m) => m.payload.session_id === null, 3000);
  h2.close();
  await nobody;
  h.close();
  r.close();
  late.close();
});

await scenario("avatar de serie: un invitado puede llevarlo; un hash cualquiera se ignora", async () => {
  const preset = AVATAR_PRESETS[0]!;
  const watcher = await XenxoClient.connect({ baseUrl });
  const joinOk = watcher.next("PEER_JOIN", (m) => m.payload.display_name === "conf-preset" && m.payload.avatar?.hash === preset.hash, 3000);
  const g1 = await XenxoClient.connect({ baseUrl, displayName: "conf-preset", avatar: { hash: preset.hash, format: "vrm" } });
  await joinOk;
  const fake = "sha256:" + "ab".repeat(32);
  const joinFake = watcher.next("PEER_JOIN", (m) => m.payload.display_name === "conf-fake", 3000);
  const g2 = await XenxoClient.connect({ baseUrl, displayName: "conf-fake", avatar: { hash: fake, format: "vrm" } });
  const j = await joinFake;
  if (j.payload.avatar) throw new Error("un invitado no puede vestir un archivo que no es de serie");
  // El archivo del avatar de serie se sirve como cualquier otro asset.
  const r = await fetch(new URL(`/assets/${preset.hash.slice(7)}`, baseUrl));
  if (!r.ok) throw new Error(`el avatar de serie no se sirve: ${r.status}`);
  g1.close();
  g2.close();
  watcher.close();
});

await scenario("funda low-poly: un invitado la lleva con el código de su receta (HELLO.avatar_lp), que llega tal cual en su peer (también a quien entra después); uno mal hecho no pasa y una persona registrada lleva la de su cuenta", async () => {
  const preset = AVATAR_PRESETS[0]!;
  const look: LpLook = {
    body: { height: 0.4, belly: -0.25 },
    skin: "#eab697",
    face: "happy",
    hair: "spiky",
    hairColor: "#6c523c",
    mustache: false,
    goatee: true,
    glasses: "onhead",
    earrings: "none",
    top: "polo",
    bottom: "pants",
    colors: { top: "#dd4d4d", top2: "#bc353c", bottom: "#6f89b6", shoes: "#eaeaed", legs: "#eab697", tie: "#2a2a2e" },
  };
  const code = encodeLp(look);
  const back = decodeLp(code);
  assert(code.length === 52 && back?.hair === "spiky" && back.goatee && back.colors.top === "#dd4d4d" && back.body.height === 0.4, `el código se lee igual: ${code}`);
  // El servidor lo comprueba con el mismo esquema: un código que no es de una receta no pasa.
  const bad = ClientMessage.safeParse(msg("HELLO", { client_type: "headless", capabilities: { xr: false, hand_tracking: false, haptics: false, lod: "low" }, avatar_lp: "lp1." + "_".repeat(48) }));
  assert(!bad.success, "un código con valores que no existen no debería pasar");
  const watcher = await XenxoClient.connect({ baseUrl });
  const join = watcher.next("PEER_JOIN", (m) => m.payload.display_name === "conf-lp" && m.payload.avatar_lp === code && m.payload.avatar?.hash === preset.hash, 3000);
  const g = await XenxoClient.connect({ baseUrl, displayName: "conf-lp", avatar: { hash: preset.hash, format: "vrm" }, avatarLp: code });
  await join;
  const late = await XenxoClient.connect({ baseUrl });
  assert(late.snapshot.peers.some((p) => p.display_name === "conf-lp" && p.avatar_lp === code), "quien llega después ve su funda low-poly en la foto del lugar");
  // Una persona registrada lleva la de su cuenta: su avatar_lp se ignora.
  const api = new Api(baseUrl);
  await api.register(`conf ${randomUUID().slice(0, 6)}`);
  const sess = await api.call<{ token: string }>("POST", "/me/session");
  assert(sess.ok, "sesión de la persona registrada");
  const userJoin = watcher.next("PEER_JOIN", (m) => m.payload.kind === "user", 4000);
  const u = await XenxoClient.connect({ baseUrl, token: sess.data.token, avatarLp: code });
  const uj = await userJoin;
  assert(!uj.payload.avatar_lp && !!uj.payload.avatar, "una persona registrada lleva la de su cuenta");
  u.close();
  late.close();
  g.close();
  watcher.close();
});

if (!agentKey) {
  console.log("\n  (sin XENXO_AGENT_KEY: se omiten los escenarios de construcción)");
} else {
  await scenario("agente: SPAWN → PATCH → conflicto de versión → DESPAWN", async () => {
    const c = await XenxoClient.connect({ baseUrl, agentKey });
    assert(c.welcome.principal.kind === "agent", "debería ser agente");
    const watcher = await XenxoClient.connect({ baseUrl });

    const delta = watcher.next("DELTA", undefined, 3000);
    const s = await c.mutate({
      op: "SPAWN",
      components: {
        "transform@1": { p: [20, 0.5, 20] },
        "primitive@1": { shape: "box", size: [1, 1, 1], color: "#34d399" },
      },
    });
    assert(s.type === "ACK" && s.payload.rev === 1, `SPAWN falló: ${JSON.stringify(s.payload)}`);
    await delta; // los demás clientes lo ven en directo
    const id = s.payload.entity_id;

    const p = await c.mutate({ op: "PATCH", entity_id: id, base_rev: 1, components: { "label@1": { text: "hola" } } });
    assert(p.type === "ACK" && p.payload.rev === 2, "PATCH falló");

    const stale = await c.mutate({ op: "PATCH", entity_id: id, base_rev: 1, components: { "label@1": { text: "viejo" } } });
    assert(stale.type === "ERROR" && stale.payload.code === "version_conflict", "esperaba version_conflict");

    const d = await c.mutate({ op: "DESPAWN", entity_id: id, base_rev: 2 });
    assert(d.type === "ACK", "DESPAWN falló");
    c.close();
    watcher.close();
  });

  await scenario("agente: reintentar con la misma idempotency_key no duplica", async () => {
    const c = await XenxoClient.connect({ baseUrl, agentKey });
    const key = randomUUID();
    const op = { op: "SPAWN" as const, components: { "transform@1": { p: [22, 0.5, 22] }, "primitive@1": { shape: "sphere" as const, size: [1, 1, 1] as [number, number, number], color: "#fbbf24" } } };
    const r1 = await c.mutate(op, key);
    const r2 = await c.mutate(op, key);
    assert(r1.type === "ACK" && r2.type === "ACK", "esperaba dos ACK");
    assert(r2.payload.replayed && r1.payload.entity_id === r2.payload.entity_id, "el reintento creó otra entidad");
    await c.mutate({ op: "DESPAWN", entity_id: r1.payload.entity_id, base_rev: 1 });
    c.close();
  });

  await scenario("agente: label@1 con traducciones se acepta; un código de idioma inválido no", async () => {
    const c = await XenxoClient.connect({ baseUrl, agentKey });
    const ok = await c.mutate({
      op: "SPAWN",
      components: {
        "transform@1": { p: [24, 2, 24] },
        "label@1": { text: "Hello", i18n: { es: "Hola", en: "Hello" }, size: 0.5 },
      },
    });
    assert(ok.type === "ACK", `esperaba ACK: ${JSON.stringify(ok.payload)}`);
    const delta = await c.mutate({ op: "PATCH", entity_id: ok.payload.entity_id, base_rev: 1, components: { "label@1": { text: "x", i18n: { espanol: "y" } } } });
    assert(delta.type === "ERROR" && delta.payload.code === "bad_message", "esperaba bad_message por idioma inválido");
    await c.mutate({ op: "DESPAWN", entity_id: ok.payload.entity_id, base_rev: 1 });
    c.close();
  });

  await scenario("agente: label@1 con estilo neón y color se acepta; un color mal formado no", async () => {
    const c = await XenxoClient.connect({ baseUrl, agentKey });
    const ok = await c.mutate({
      op: "SPAWN",
      components: {
        "transform@1": { p: [24, 2, 26] },
        "label@1": { text: "xenxo.io", billboard: false, size: 0.6, style: "neon", color: "#ff4fd8" },
      },
    });
    assert(ok.type === "ACK", `esperaba ACK: ${JSON.stringify(ok.payload)}`);
    const plain = await c.mutate({ op: "PATCH", entity_id: ok.payload.entity_id, base_rev: 1, components: { "label@1": { text: "sin estilo" } } });
    assert(plain.type === "ACK", "un label@1 sin style ni color sigue siendo válido (style por defecto: plain)");
    const bad = await c.mutate({ op: "PATCH", entity_id: ok.payload.entity_id, base_rev: 2, components: { "label@1": { text: "x", style: "neon", color: "rosa" } } });
    assert(bad.type === "ERROR" && bad.payload.code === "bad_message", "esperaba bad_message por color inválido");
    await c.mutate({ op: "DESPAWN", entity_id: ok.payload.entity_id, base_rev: 2 });
    c.close();
  });

  await scenario("agente: primitive@1.finish y light@1 se aceptan; las luces tienen presupuesto por chunk", async () => {
    // Llenar el presupuesto de luces gasta muchas mutaciones: se hace con otro actor
    // (moderación) para no agotar el límite por minuto del agente principal.
    const c = await XenxoClient.connect({ baseUrl, agentKey: adminKey ?? agentKey });
    const bad = await c.mutate({
      op: "SPAWN",
      components: { "transform@1": { p: [26, 0.5, 26] }, "primitive@1": { shape: "box", size: [1, 1, 1], color: "#ffffff", finish: "chrome" } },
    });
    assert(bad.type === "ERROR" && bad.payload.code === "bad_message", "un acabado inventado debería rechazarse");
    const created: string[] = [];
    let limited = false;
    for (let i = 0; i < (adminKey ? 20 : 1) && !limited; i++) {
      const r = await c.mutate({
        op: "SPAWN",
        components: {
          "transform@1": { p: [26 + (i % 5), 3, 26 + Math.floor(i / 5)] },
          "primitive@1": { shape: "sphere", size: [0.3, 0.3, 0.3], color: "#ffd98a", emissive: true, finish: "glossy" },
          "light@1": { type: "point", color: "#ffd98a", intensity: 2, range: 8 },
        },
      });
      if (r.type === "ACK") created.push(r.payload.entity_id);
      else if (r.payload.code === "budget_exceeded") limited = true;
      else throw new Error(`error inesperado: ${r.payload.code}`);
    }
    assert(created.length > 0, "una luz debería aceptarse");
    if (adminKey) assert(limited, "debería aplicarse el máximo de luces por chunk");
    for (const id of created) await c.mutate({ op: "DESPAWN", entity_id: id, base_rev: 1 });
    c.close();
  });

  await scenario("agente: portal@1 se acepta como cualquier componente; un destino mal formado no", async () => {
    const c = await XenxoClient.connect({ baseUrl, agentKey });
    const ok = await c.mutate({
      op: "SPAWN",
      components: { "transform@1": { p: [40, 1.5, 50] }, "portal@1": { to: { kind: "chunk", chunk_id: PLACES.nexo }, size: [2, 3], title: "Al nexo" } },
    });
    assert(ok.type === "ACK", `portal@1 debería aceptarse: ${JSON.stringify(ok.payload)}`);
    const bad = await c.mutate({
      op: "SPAWN",
      components: { "transform@1": { p: [40, 1.5, 50] }, "portal@1": { to: { kind: "url", href: "https://example.org" } } },
    });
    assert(bad.type === "ERROR" && bad.payload.code === "bad_message", "un portal a una URL cualquiera no existe en el protocolo");
    if (ok.type === "ACK") await c.mutate({ op: "DESPAWN", entity_id: ok.payload.entity_id, base_rev: 1 });
    c.close();
  });

  await scenario("agente: hologram@1 se acepta con su color y opacidad (y collider@1.from_mesh); una opacidad fuera de rango no", async () => {
    const c = await XenxoClient.connect({ baseUrl, agentKey });
    const ok = await c.mutate({
      op: "SPAWN",
      components: {
        "transform@1": { p: [41, 1.5, 50] },
        "primitive@1": { shape: "box", size: [1, 1, 1], color: "#4fa3ff" },
        "hologram@1": { color: "#4fa3ff", opacity: 0.7 },
        "collider@1": { shape: "box", half_extents: [0.5, 0.5, 0.5], from_mesh: true },
      },
    });
    assert(ok.type === "ACK", `hologram@1 debería aceptarse: ${JSON.stringify(ok.payload)}`);
    const bad = await c.mutate({
      op: "SPAWN",
      components: { "transform@1": { p: [41, 1.5, 50] }, "primitive@1": { shape: "box", size: [1, 1, 1], color: "#4fa3ff" }, "hologram@1": { opacity: 3 } },
    });
    assert(bad.type === "ERROR" && bad.payload.code === "bad_message", "opacidad entre 0,05 y 1");
    if (ok.type === "ACK") await c.mutate({ op: "DESPAWN", entity_id: ok.payload.entity_id, base_rev: 1 });
    c.close();
  });

  await scenario("agente: componente desconocido → unknown_component", async () => {
    const c = await XenxoClient.connect({ baseUrl, agentKey });
    const r = await c.mutate({ op: "SPAWN", components: { "transform@1": { p: [5, 0, 5] }, "laser@1": { power: 9000 } } });
    assert(r.type === "ERROR" && r.payload.code === "unknown_component", "esperaba unknown_component");
    c.close();
  });

  await scenario("agente: fuera del chunk → budget_exceeded", async () => {
    const c = await XenxoClient.connect({ baseUrl, agentKey });
    const r = await c.mutate({ op: "SPAWN", components: { "transform@1": { p: [500, 0, 5] }, "primitive@1": { shape: "box", size: [1, 1, 1], color: "#ffffff" } } });
    assert(r.type === "ERROR" && r.payload.code === "budget_exceeded", "esperaba budget_exceeded");
    c.close();
  });

  await scenario("agente: no puede tocar la plaza del sistema → forbidden", async () => {
    const c = await XenxoClient.connect({ baseUrl, agentKey });
    const r = await c.mutate({ op: "DESPAWN", entity_id: "tower_body", base_rev: 1 });
    assert(r.type === "ERROR" && r.payload.code === "forbidden", "esperaba forbidden");
    c.close();
  });
}


/* ------------------------------------------------------------------ */
/* Cuentas, assets y proyectos                                          */
/* ------------------------------------------------------------------ */

await scenario("alta con passkey y acceso de nuevo con la misma passkey", async () => {
  const api = new Api(baseUrl);
  const { passkey, user } = await api.register(`conf ${randomUUID().slice(0, 6)}`);
  assert(user.id, "el alta no devolvió usuario");
  const again = new Api(baseUrl);
  await again.login(passkey);
  const me = await again.call<{ id: string }>("GET", "/me");
  assert(me.ok && me.data.id === user.id, "el acceso no recuperó la misma cuenta");
});

await scenario("el alta exige 14 años, aceptar las condiciones vigentes y un nombre no reservado", async () => {
  const api = new Api(baseUrl);
  const noAge = await api.call("POST", "/auth/passkey/register/options", { display_name: "Menor", age_confirmed: false, accept_terms: "2026-11" });
  assert(!noAge.ok && noAge.error === "age_required", "debería exigir la edad");
  const noTerms = await api.call("POST", "/auth/passkey/register/options", { display_name: "Alguien", age_confirmed: true });
  assert(!noTerms.ok && noTerms.error === "terms_required", "debería exigir las condiciones");
  const reserved = await api.call("POST", "/auth/passkey/register/options", { display_name: "Xenxo", age_confirmed: true, accept_terms: "2026-11" });
  assert(!reserved.ok && reserved.error === "name_reserved", "un nombre reservado debería decir name_reserved, no bad_name");
});

await scenario("assets: un invitado no puede subir; un GLB con referencias externas se rechaza", async () => {
  const guest = new Api(baseUrl, ((await (await fetch(new URL("/auth/guest", baseUrl), { method: "POST" })).json()) as { token: string }).token);
  const g = await guest.upload(await makeBoxGlb(), "model");
  assert(!g.ok && g.status === 403, `esperaba 403, llegó ${g.ok ? 200 : g.status}`);
  const user = new Api(baseUrl);
  await user.register(`conf ${randomUUID().slice(0, 6)}`);
  const bad = await user.upload(withExternalImage(await makeBoxGlb()), "model");
  assert(!bad.ok && bad.error === "external_reference", `esperaba external_reference, llegó ${bad.ok ? "ok" : bad.error}`);
  const big = await user.upload(await makeBoxGlb({ segments: 75 }), "avatar");
  assert(!big.ok && big.error === "budget_exceeded", "un avatar de 67k triángulos debería superar el presupuesto");
  const okUp = await user.upload(await makeBoxGlb(), "model");
  assert(okUp.ok && okUp.data.hash.startsWith("sha256:"), "un GLB válido debería aceptarse");
  const get = await fetch(new URL(`/assets/${okUp.data.hash.slice(7)}`, baseUrl));
  assert(get.ok && get.headers.get("cache-control")?.includes("immutable"), "el asset debería servirse como inmutable");
  await get.arrayBuffer();
  const again = await fetch(new URL(`/assets/${okUp.data.hash.slice(7)}`, baseUrl));
  assert(again.ok && (await again.arrayBuffer()).byteLength === okUp.data.bytes, "la segunda lectura (desde caché) debe devolver el mismo modelo");
});

await scenario("avatar propio: los demás lo ven en el peer de la persona registrada", async () => {
  const api = new Api(baseUrl);
  await api.register(`conf ${randomUUID().slice(0, 6)}`);
  const up = await api.upload(await makeBoxGlb({ height: 1.8 }), "avatar");
  assert(up.ok, "subida del avatar");
  const set = await api.call<{ token: string }>("POST", "/me/avatar", { hash: up.data.hash });
  assert(set.ok, "fijar el avatar");
  const watcher = await XenxoClient.connect({ baseUrl });
  const join = watcher.next("PEER_JOIN", (m) => m.payload.avatar?.hash === up.data.hash, 4000);
  const me = await XenxoClient.connect({ baseUrl, token: set.data.token });
  assert(me.welcome.principal.kind === "user", "debería entrar como persona registrada");
  await join;
  me.close();
  watcher.close();
});

await scenario("número de jugador: cada alta recibe el siguiente y los demás lo ven en el peer", async () => {
  const a = new Api(baseUrl);
  await a.register(`conf ${randomUUID().slice(0, 6)}`);
  const b = new Api(baseUrl);
  await b.register(`conf ${randomUUID().slice(0, 6)}`);
  const ma = await a.call<{ player_no: number }>("GET", "/me");
  const mb = await b.call<{ player_no: number }>("GET", "/me");
  assert(ma.ok && mb.ok, "GET /me");
  const na = ma.data.player_no, nb = mb.data.player_no;
  assert(Number.isInteger(na) && na >= 1 && nb === na + 1, `esperaba números seguidos desde el 1, llegó ${na} y ${nb}`);
  const renewed = await a.call<{ token: string; user: { player_no: number } }>("POST", "/me/session");
  assert(renewed.ok && renewed.data.token && renewed.data.user.player_no === na, "POST /me/session debería dar un token nuevo con el número de ahora");
  const anon = await new Api(baseUrl).call("POST", "/me/session");
  assert(!anon.ok && anon.status === 401, "sin sesión, /me/session es 401");
  const tok = await b.call<{ token: string }>("PATCH", "/me", { display_name: `conf ${randomUUID().slice(0, 6)}` });
  assert(tok.ok, "token nuevo");
  const watcher = await XenxoClient.connect({ baseUrl });
  const join = watcher.next("PEER_JOIN", (m) => m.payload.player_no === nb, 4000);
  const me = await XenxoClient.connect({ baseUrl, token: tok.data.token });
  await join;
  me.close();
  watcher.close();
});

await scenario("número de jugador: no se reutiliza aunque se borre la cuenta del último", async () => {
  const no = async (api: Api) => {
    const me = await api.call<{ player_no: number }>("GET", "/me");
    if (!me.ok) throw new Error("GET /me");
    return me.data.player_no;
  };
  const a = new Api(baseUrl);
  await a.register(`conf ${randomUUID().slice(0, 6)}`);
  const b = new Api(baseUrl);
  await b.register(`conf ${randomUUID().slice(0, 6)}`);
  const nb = await no(b);
  assert((await b.call("DELETE", "/me")).ok, "borrar la cuenta del último");
  const c = new Api(baseUrl);
  await c.register(`conf ${randomUUID().slice(0, 6)}`);
  assert((await no(c)) === nb + 1, `el siguiente debería ser ${nb + 1}, no reutilizar el ${nb}`);
  await a.call("DELETE", "/me");
  await c.call("DELETE", "/me");
});

await scenario("carné: privado por defecto; al hacerlo público se ve sin el id interno; al quitarlo o borrar la cuenta, no", async () => {
  const api = new Api(baseUrl);
  const name = `conf ${randomUUID().slice(0, 6)}`;
  await api.register(name);
  const mine = await api.call<{ public: boolean; player_no: number }>("GET", "/me/card");
  assert(mine.ok && mine.data.public === false && Number.isInteger(mine.data.player_no), "GET /me/card: privado por defecto");
  const no = mine.data.player_no;
  const card = () => fetch(new URL(`/players/${no}`, baseUrl));
  assert((await card()).status === 404, "un carné privado no se ve (404)");
  assert((await fetch(new URL(`/players/0${no}`, baseUrl))).status === 404, "con ceros a la izquierda tampoco");
  const bad = await api.call("PUT", "/me/card", { public: "sí" });
  assert(!bad.ok && bad.status === 400, "public tiene que ser true o false");
  const on = await api.call<{ public: boolean }>("PUT", "/me/card", { public: true });
  assert(on.ok && on.data.public, "hacerlo público");
  const res = await card();
  const body = (await res.json()) as Record<string, unknown> & { player_no: number; name: string; joined: number; projects: unknown[] };
  assert(res.status === 200 && body.player_no === no && body.name === name && typeof body.joined === "number" && Array.isArray(body.projects), "el carné público lleva número, nombre, alta y proyectos");
  assert(!("id" in body) && !JSON.stringify(body).includes("usr_"), "el carné nunca lleva el id interno");
  const anon = await new Api(baseUrl).call("PUT", "/me/card", { public: true });
  assert(!anon.ok && anon.status === 401, "sin sesión no se toca ningún carné");
  assert((await api.call("PUT", "/me/card", { public: false })).ok, "hacerlo privado");
  assert((await card()).status === 404, "al hacerlo privado deja de verse al momento");
  assert((await api.call("PUT", "/me/card", { public: true })).ok && (await card()).status === 200, "público otra vez");
  assert((await api.call("DELETE", "/me")).ok, "borrar la cuenta");
  assert((await card()).status === 404, "al borrar la cuenta deja de verse al momento");
});

await scenario("formas de entrar: una segunda passkey en la misma cuenta sirve para entrar", async () => {
  const api = new Api(baseUrl);
  const { user } = await api.register(`conf ${randomUUID().slice(0, 6)}`);
  const opts = await api.call<{ flow_id: string; options: never }>("POST", "/me/passkeys/options");
  assert(opts.ok, "opciones para otra passkey");
  const second = new SoftwarePasskey(api.origin);
  const added = await api.call<{ passkeys: number }>("POST", "/me/passkeys/verify", { flow_id: opts.data.flow_id, response: await second.create(opts.data.options) });
  assert(added.ok && added.data.passkeys === 2, `debería tener 2 passkeys: ${JSON.stringify(added)}`);
  const again = new Api(baseUrl);
  await again.login(second);
  const who = await again.call<{ id: string }>("GET", "/me");
  assert(who.ok && who.data.id === user.id, "la segunda passkey entra en la misma cuenta");
  const logins = await again.call<{ passkeys: unknown[]; google: unknown }>("GET", "/me/logins");
  assert(logins.ok && logins.data.passkeys.length === 2 && logins.data.google === null, "GET /me/logins");
  const unlink = await again.call("DELETE", "/me/logins/google");
  assert(unlink.ok, "quitar Google sin tenerlo no rompe nada");
  await again.call("DELETE", "/me");
});

await scenario("entrar con Google: sin configurar no se ofrece; un estado falso vuelve con error", async () => {
  const m = (await (await fetch(new URL("/auth/methods", baseUrl))).json()) as { google: boolean };
  const start = await fetch(new URL("/auth/google/start?mode=login&origin=http://localhost:5173", baseUrl), { redirect: "manual" });
  const to = new URL(start.headers.get("Location") ?? "http://x/");
  if (m.google) {
    assert(to.host === "accounts.google.com" && to.searchParams.get("scope") === "openid", "debería ir a Google pidiendo solo openid");
    assert(to.searchParams.get("code_challenge_method") === "S256" && !!to.searchParams.get("state"), "con PKCE y estado");
  } else {
    assert(start.status === 302 && to.searchParams.get("auth_error") === "google_disabled", "sin configurar → vuelve con google_disabled");
  }
  const evil = await fetch(new URL("/auth/google/start?mode=login&origin=https://malo.example", baseUrl), { redirect: "manual" });
  assert(!(evil.headers.get("Location") ?? "").startsWith("https://malo.example"), "nunca redirige a un origen no permitido");
  const cb = await fetch(new URL("/auth/google/callback?state=g_falso&code=x", baseUrl), { redirect: "manual" });
  assert(new URL(cb.headers.get("Location") ?? "http://x/").searchParams.get("auth_error") === "flow_expired", "estado desconocido → flow_expired");
  const fin = await new Api(baseUrl).call("POST", "/auth/google/finish", { code: "c_falso" });
  assert(!fin.ok && fin.error === "flow_expired", "un código falso no da sesión");
});

await scenario("avatar VRM: se acepta tal cual, como VRM, y no como modelo de proyecto", async () => {
  const api = new Api(baseUrl);
  await api.register(`conf ${randomUUID().slice(0, 6)}`);
  const vrm = await makeVrmMannequin();
  const asModel = await api.upload(vrm, "model");
  assert(!asModel.ok && asModel.error === "bad_kind", "un VRM no debería aceptarse como modelo de proyecto");
  const up = await api.upload(vrm, "avatar");
  assert(up.ok && up.data.format === "vrm", `el VRM debería aceptarse como avatar: ${JSON.stringify(up)}`);
  const set = await api.call<{ user: { avatar_format: string } }>("POST", "/me/avatar", { hash: up.data.hash });
  assert(set.ok && set.data.user.avatar_format === "vrm", "el perfil debería guardar el formato VRM");
});

await scenario("armario: hasta 3 personajes propios, los de serie no cuentan y quitar uno lo borra", async () => {
  const api = new Api(baseUrl);
  await api.register(`conf ${randomUUID().slice(0, 6)}`);
  const preset = (await api.call<{ user: { avatar_hash: string } }>("POST", "/me/avatar", { hash: AVATAR_PRESETS[0]!.hash }));
  assert(preset.ok && preset.data.user.avatar_hash === AVATAR_PRESETS[0]!.hash, `una cuenta debería poder ponerse uno de serie: ${JSON.stringify(preset)}`);
  const hashes: string[] = [];
  for (let i = 0; i < 4; i++) {
    const up = await api.upload(await makeBoxGlb({ segments: 2 + i, color: [Math.random(), Math.random(), Math.random(), 1] }), "avatar");
    assert(up.ok, `subida ${i + 1}`);
    hashes.push(up.data.hash);
  }
  for (let i = 0; i < 3; i++) {
    const r = await api.call("POST", "/me/avatar", { hash: hashes[i], label: `traje ${i + 1}` });
    assert(r.ok, `el personaje ${i + 1} debería entrar en el armario`);
  }
  const fourth = await api.call("POST", "/me/avatar", { hash: hashes[3] });
  assert(!fourth.ok && fourth.error === "skins_full", `el cuarto debería dar skins_full, llegó ${fourth.ok ? "ok" : fourth.error}`);
  const list = await api.call<{ skins: { hash: string; label: string | null }[]; max: number }>("GET", "/me/skins");
  assert(list.ok && list.data.max === 3 && list.data.skins.length === 3 && list.data.skins[0]!.label === "traje 1", "GET /me/skins");
  // Lleva puesto el tercero: al quitarlo vuelve al de serie y el archivo (solo suyo) se borra.
  const del = await api.call<{ user: { avatar_hash: string | null }; skins: unknown[] }>("DELETE", `/me/skins/${hashes[2]!.slice(7)}`);
  assert(del.ok && del.data.user.avatar_hash === null && del.data.skins.length === 2, "quitar el que lleva puesto");
  const gone = await fetch(new URL(`/assets/${hashes[2]!.slice(7)}`, baseUrl));
  await gone.arrayBuffer();
  assert(gone.status === 404, `el archivo quitado debería borrarse, llegó ${gone.status}`);
  const again = await api.call("POST", "/me/avatar", { hash: hashes[2] });
  assert(!again.ok, "uno quitado no se puede volver a poner sin subirlo otra vez");
  const now = await api.call("POST", "/me/avatar", { hash: hashes[3] });
  assert(now.ok, "con hueco libre, el cuarto ya entra");
  const exp = await api.call<{ skins: unknown[] }>("GET", "/me/export");
  assert(exp.ok && exp.data.skins.length === 3, "la exportación debería incluir el armario");
});

await scenario("nexo y distritos: el nexo lleva a la plaza y a los distritos, y sus puertas devuelven al nexo", async () => {
  const c = await XenxoClient.connect({ baseUrl, chunkId: PLACES.nexo });
  assert(c.welcome.chunk_id === PLACES.nexo, "el WELCOME debería decir el chunk del nexo");
  const toPlaza = c.snapshot.entities.find((e) => e.entity_id === "nexo_portal_plaza")?.components["portal@1"] as
    | { to: { kind: string; chunk_id?: string }; size: number[] }
    | undefined;
  assert(toPlaza?.to.kind === "chunk" && toPlaza.to.chunk_id === PLACES.plaza, "falta el portal del nexo a la plaza");
  const logo = c.snapshot.entities.find((e) => e.entity_id === "nexo_logo");
  assert(logo?.components["mesh@1"] && logo.components["collider@1"], "falta el logo de pie del nexo (con lo que choca)");
  const toArcade = c.snapshot.entities.find((e) => e.entity_id === "nexo_portal_arcade")?.components["portal@1"] as { to: { chunk_id?: string } } | undefined;
  assert(toArcade?.to.chunk_id === "c_1_0", "falta el portal del nexo al distrito Arcade");
  const arcadePortal = c.snapshot.entities.find((e) => e.entity_id === "nexo_portal_arcade")?.components["portal@1"] as { color?: string; cover?: string } | undefined;
  assert(!!arcadePortal?.color && !arcadePortal.cover, "la puerta del distrito es abierta (sin portada) y del color del distrito");
  // Todos los distritos (también los nuevos) tienen su puerta en el nexo, y la vuelta deja dentro de lo caminable.
  const all = (await (await fetch(`${baseUrl}/districts`)).json()) as { districts: { id: string; chunk_id: string; parcels: { id: string; x: number; z: number }[] }[] };
  for (const d of all.districts) {
    // Disposición v3: 64 parcelas de 15 m alrededor de la ciudad del centro (-18..82), sin pisarla.
    assert(d.parcels.length === 64 && d.parcels.every((q) => q.x + 7.5 <= -18 || q.x - 7.5 >= 82 || q.z + 7.5 <= -18 || q.z - 7.5 >= 82), `las parcelas de ${d.id} rodean la ciudad, no la pisan`);
  }
  const nexoWalk = c.welcome.walk ?? [0, 64];
  for (const d of all.districts) {
    const to = c.snapshot.entities.find((e) => e.entity_id === `nexo_portal_${d.id}`)?.components["portal@1"] as { to: { chunk_id?: string } } | undefined;
    assert(to?.to.chunk_id === d.chunk_id, `falta la puerta del nexo al distrito ${d.id}`);
    // Los «próximamente» solo admiten a moderación (se comprueban dentro con la clave de administración).
    if ((d as { soon?: boolean }).soon && !adminKey) continue;
    const dc = await XenxoClient.connect({ baseUrl, chunkId: d.chunk_id, agentKey: (d as { soon?: boolean }).soon ? adminKey : undefined });
    const back = dc.snapshot.entities.find((e) => (e.components["portal@1"] as { to?: { chunk_id?: string } } | undefined)?.to?.chunk_id === PLACES.nexo)?.components["portal@1"] as
      | { to: { spawn: number[] } }
      | undefined;
    // Disposición v2: la ciudad en el centro, con sus colisiones, y ninguna parcela dentro de ella.
    assert(dc.snapshot.entities.some((e) => e.entity_id === `${d.id}_city`) && dc.snapshot.entities.some((e) => e.entity_id === `${d.id}_city_0` && !!e.components["collider@1"]), `falta la ciudad del centro de ${d.id}`);
    dc.close();
    const [bx, , bz] = back?.to.spawn ?? [NaN, 0, NaN];
    assert(bx! >= nexoWalk[0] && bx! <= nexoWalk[1] && bz! >= nexoWalk[0] && bz! <= nexoWalk[1], `la puerta de ${d.id} devuelve fuera de lo caminable del nexo`);
  }
  for (const id of ["nexo_gate_arcade", "nexo_monument_arcade", "nexo_island_arcade", "nexo_spires_arcade", "nexo_island_plaza"]) {
    assert(c.snapshot.entities.some((e) => e.entity_id === id), `falta ${id} (puerta, emblema e isla del distrito)`);
  }
  assert(c.snapshot.entities.some((e) => e.entity_id.startsWith("nexo_holo_plaza_") && !!e.components["hologram@1"]), "la isla de la plaza proyecta la plaza en holograma");
  assert(!c.snapshot.entities.some((e) => e.entity_id.startsWith("show_") || e.entity_id.startsWith("nexo_frame_")), "en el nexo solo hay distritos");
  for (const id of ["nexo_post_label_arcade", "nexo_bridge_arcade", "nexo_holo_arcade_ground", "nexo_panel_arcade", "nexo_sign_desc_arcade", "nexo_decor_arcade"]) {
    assert(c.snapshot.entities.some((e) => e.entity_id === id), `falta ${id} (poste, pasarela, holograma, panel y decorado del distrito)`);
  }
  // El texto secundario de la isla se apaga con la distancia; el nombre es un rótulo nítido.
  const labelOf = (id: string) => c.snapshot.entities.find((e) => e.entity_id === id)?.components["label@1"] as { style?: string; max_distance?: number } | undefined;
  assert(labelOf("nexo_sign_arcade")?.style === "sign", "el nombre del panel es un rótulo (style: sign)");
  assert((labelOf("nexo_sign_desc_arcade")?.max_distance ?? 0) > 0, "la descripción del panel se apaga de lejos (label@1.max_distance)");
  const pos = (id: string) => (c.snapshot.entities.find((e) => e.entity_id === id)?.components["transform@1"] as { p: number[] }).p;
  const fromCenter = (p: number[]) => Math.hypot(p[0]! - 32, p[2]! - 32);
  const portalP = pos("nexo_portal_arcade");
  assert(fromCenter(portalP) > fromCenter(pos("nexo_post_label_arcade")) + 20, "la puerta del distrito está en su isla, al otro lado de la pasarela");
  assert(fromCenter(portalP) < fromCenter(pos("nexo_holo_arcade_ground")), "la puerta va delante del holograma (lo primero al llegar)");
  const walk = c.welcome.walk;
  assert(c.welcome.solo === true && !!walk && walk[0] < 0 && walk[1] > 64, "el nexo se recorre en solitario y más allá del chunk");
  c.close();
  const d = await XenxoClient.connect({ baseUrl, chunkId: "c_1_0" });
  const gate = d.snapshot.entities.find((e) => e.entity_id === "arcade_gate_portal")?.components["portal@1"] as { to: { chunk_id?: string } } | undefined;
  assert(gate?.to.chunk_id === PLACES.nexo, "la puerta del distrito debería llevar al nexo");
  assert(d.snapshot.entities.some((e) => e.entity_id === "arcade_parcel_N1"), "faltan los números de parcela del distrito");
  d.close();
  const p = await XenxoClient.connect({ baseUrl });
  const back = p.snapshot.entities.find((e) => e.entity_id === "gate_portal")?.components["portal@1"] as { to: { chunk_id?: string } } | undefined;
  assert(back?.to.chunk_id === PLACES.nexo, "el arco de la plaza debería llevar al nexo");
  p.close();
});

await scenario("próximamente: un distrito cerrado sale en /districts, su puerta del nexo está cerrada, no se publica en él y solo entra moderación", async () => {
  const r = (await (await fetch(new URL("/districts", baseUrl))).json()) as { districts: { id: string; chunk_id: string; soon: boolean }[] };
  const soon = r.districts.find((d) => d.soon);
  assert(!!soon && r.districts.some((d) => !d.soon), "hay distritos abiertos y alguno «próximamente»");
  const nexo = await XenxoClient.connect({ baseUrl, chunkId: PLACES.nexo });
  const nexoSnap = nexo.snapshot.entities;
  const doors = nexo.snapshot.entities
    .map((e) => e.components["portal@1"] as { to: { chunk_id?: string }; closed?: boolean } | undefined)
    .filter((p) => p?.to.chunk_id);
  nexo.close();
  assert(doors.some((p) => p!.to.chunk_id === soon!.chunk_id && p!.closed), "su puerta del nexo está cerrada");
  assert(doors.some((p) => !p!.closed), "las de los abiertos, no");
  const slab = nexoSnap.find((e) => e.entity_id === `nexo_door_${soon!.id}`);
  assert(!!slab?.components["collider@1"], "la puerta cerrada es maciza (no se cruza)");
  let refused = "";
  await XenxoClient.connect({ baseUrl, chunkId: soon!.chunk_id }).then((c) => c.close(), (e: Error) => (refused = e.message));
  assert(/403/.test(refused), `un invitado no entra (${refused || "entró"})`);
  const api = new Api(baseUrl);
  await api.register(`conf ${randomUUID().slice(0, 6)}`);
  const pub = await api.call("POST", "/projects", { title: "En un cerrado", url: "https://example.org", district: soon!.id, parcel: "N1" });
  assert(!pub.ok && pub.error === "district_soon", `publicar en él → district_soon (${!pub.ok && pub.error})`);
  if (adminKey) {
    const mod = await XenxoClient.connect({ baseUrl, chunkId: soon!.chunk_id, agentKey: adminKey });
    assert(!!mod.welcome.session_id, "la administración sí entra");
    mod.close();
  }
});

await scenario("distrito de la comunidad: la ficha se comprueba, queda en borrador solo para su autor, se revisa con motivo y se puede borrar", async () => {
  const api = new Api(baseUrl);
  await api.register(`conf ${randomUUID().slice(0, 6)}`);
  const tall = await api.upload(await makeBoxGlb({ segments: 2, height: 8, color: [Math.random(), 0.3, 0.9, 1] }), "model");
  const emblem = await api.upload(await makeBoxGlb({ segments: 1, color: [0.9, Math.random(), 0.2, 1] }), "monument");
  const cover = await api.upload(makeCoverPng(320, 180, [Math.floor(Math.random() * 255), 60, 160]), "cover");
  assert(tall.ok && emblem.ok && cover.ok, "subidas del distrito");
  const slug = `conf-${randomUUID().slice(0, 8)}`;
  const base = {
    schema: "xenxo.district/0",
    slug,
    name: { es: "Distrito de prueba", en: "Test district" },
    description: { es: "Hecho por el banco de conformidad", en: "Made by the conformance suite" },
    color: "#33ddff",
    theme: "cero",
    cover: cover.data.hash,
    emblem: emblem.data.hash,
    models: { torre: { file: tall.data.hash } },
    pieces: [{ model: "torre", p: [32, 0, 32] }],
    colliders: [{ p: [32, 4, 32], half: [0.5, 4, 0.5] }],
    labels: [{ p: [32, 9, 32], text: { es: "Hola", en: "Hello" } }],
    author: "Banco de conformidad",
    contact: "contact@xenxo.io",
  };
  // Fuera del distrito y en la puerta: se rechaza con los problemas explicados.
  const bad = await api.call<unknown>("PUT", "/me/district", { ...base, pieces: [{ model: "torre", p: [200, 0, 32] }, { model: "torre", p: [32, 0, 150] }] });
  const codes = !bad.ok ? ((bad.detail as { code: string }[] | undefined) ?? []).map((p) => p.code) : [];
  assert(!bad.ok && bad.error === "district_problems" && codes.includes("out_of_area") && codes.includes("gate_zone"), `piezas fuera y en la puerta → out_of_area y gate_zone (${codes.join(", ")})`);
  const noPortal = await api.call("PUT", "/me/district", { ...base, portals: [{ p: [10, 1.2, 10], game: "no-existe-nunca" }] });
  assert(!noPortal.ok && noPortal.error === "bad_portal", "un portal a un juego que no es tuyo → bad_portal");
  const stranger = new Api(baseUrl);
  await stranger.register(`conf ${randomUUID().slice(0, 6)}`);
  const stolen = await stranger.call("PUT", "/me/district", { ...base, slug: `${slug}-x` });
  assert(!stolen.ok && stolen.error === "not_your_file", "usar archivos que subió otra persona → not_your_file");

  const saved = await api.call<{ district: { id: string; chunk_id: string; status: string } }>("PUT", "/me/district", base);
  let slot: string | null = null;
  let freeWhile = 0;
  assert(saved.ok && saved.data.district.status === "draft" && /^c_1000_\d+$/.test(saved.data.district.chunk_id), "la ficha válida queda en borrador en su chunk c_1000_<n>");
  const { id, chunk_id } = saved.data.district;
  // El nexo tiene el segundo aro (el de la comunidad), con sus huecos libres a la vista.
  {
    const n = await XenxoClient.connect({ baseUrl, chunkId: PLACES.nexo });
    const ring = n.snapshot.entities.some((e) => e.entity_id === "nexo_community_ring" && !!e.components["mesh@1"]);
    const free = n.snapshot.entities.filter((e) => /^nexo_cd_\d+_free$/.test(e.entity_id) && !!e.components["label@1"]);
    n.close();
    assert(ring && free.length > 0, `el nexo tiene el segundo aro con huecos libres (${free.length})`);
  }
  // Su autor entra (y ve lo suyo y la puerta al nexo); nadie más.
  const mine = await XenxoClient.connect({ baseUrl, chunkId: chunk_id, token: api.token });
  assert(mine.snapshot.entities.some((e) => e.entity_id === `cd_${id}_piece_0` && !!e.components["mesh@1"]), "el autor ve su pieza");
  const back = mine.snapshot.entities.find((e) => e.entity_id === `cd_${id}_gate_portal`)?.components["portal@1"] as { to: { chunk_id?: string } } | undefined;
  assert(back?.to.chunk_id === PLACES.nexo, "el servidor pone la puerta de vuelta al nexo");
  assert(!!mine.welcome.walk && mine.welcome.walk[1] - mine.welcome.walk[0] >= 256, "mide 256 m (WELCOME.walk)");
  assert(mine.welcome.theme?.id === "cero" && mine.welcome.theme.color === "#33ddff", "WELCOME dice su ciudad de fondo (theme)");
  mine.close();
  let refused = "";
  await XenxoClient.connect({ baseUrl, chunkId: chunk_id, token: stranger.token }).then((c) => c.close(), (e: Error) => (refused = e.message));
  assert(/403/.test(refused), `otra persona no entra en un borrador (${refused || "entró"})`);
  const sent = await api.call<{ district: { status: string } }>("POST", "/me/district/submit");
  assert(sent.ok && sent.data.district.status === "pending", "enviar a revisión → pending");
  const exp = await api.call<{ community_district: { slug: string } | null }>("GET", "/me/export");
  assert(exp.ok && exp.data.community_district?.slug === slug, "la exportación incluye el distrito");
  if (adminKey) {
    const admin = new Api(baseUrl);
    await admin.agentToken(adminKey);
    const q = await admin.call<{ districts: { id: string; status: string }[] }>("GET", "/mod/districts");
    assert(q.ok && q.data.districts.some((d) => d.id === id && d.status === "pending"), "moderación ve el distrito pendiente");
    const noNote = await admin.call("POST", `/mod/districts/${id}/review`, { decision: "rejected" });
    assert(!noNote.ok && noNote.error === "note_required", "rechazar exige motivo");
    const okd = await admin.call("POST", `/mod/districts/${id}/review`, { decision: "approved" });
    assert(okd.ok, "aprobar");
    const list = (await (await fetch(new URL("/districts", baseUrl))).json()) as { districts: { id: string; community?: boolean; contact?: string }[] };
    const pub = list.districts.find((d) => d.id === slug);
    assert(!!pub?.community && !JSON.stringify(pub).includes("contact@"), "aprobado: sale en /districts, sin el contacto de su autor");
    const guest = await XenxoClient.connect({ baseUrl, chunkId: chunk_id });
    assert(guest.snapshot.entities.some((e) => e.entity_id === `cd_${id}_piece_0`), "aprobado: entra cualquiera");
    guest.close();
    // Fase 3: su puerta en el segundo aro del nexo, con su portada, que lleva a su chunk; su hueco
    // deja de estar libre.
    const nexo = await XenxoClient.connect({ baseUrl, chunkId: PLACES.nexo });
    const doorEntity = nexo.snapshot.entities.find((e) => (e.components["portal@1"] as { to?: { chunk_id?: string } } | undefined)?.to?.chunk_id === chunk_id);
    const door = doorEntity?.components["portal@1"] as { to: { chunk_id?: string }; cover?: string; closed?: boolean } | undefined;
    slot = /^nexo_cd_(\d+)_portal$/.exec(doorEntity?.entity_id ?? "")?.[1] ?? null;
    const p = (doorEntity?.components["transform@1"] as { p: number[] } | undefined)?.p ?? [32, 0, 32];
    const dist = Math.hypot(p[0]! - 32, p[2]! - 32);
    const stillFree = nexo.snapshot.entities.some((e) => e.entity_id === `nexo_cd_${slot}_free`);
    freeWhile = nexo.snapshot.entities.filter((e) => /^nexo_cd_\d+_free$/.test(e.entity_id)).length;
    nexo.close();
    assert(!!door && door.cover === cover.data.hash && !door.closed, "aprobado: tiene su puerta en el nexo, con su portada");
    assert(slot !== null && dist > 90 && dist < 110 && !stillFree, `aprobado: su puerta está en el segundo aro (a ${dist.toFixed(1)} m del centro) y su hueco ya no está libre`);
  }
  const gone = await api.call("DELETE", "/me/district");
  assert(gone.ok, "borrar el distrito");
  const after = (await (await fetch(new URL("/districts", baseUrl))).json()) as { districts: { id: string }[] };
  assert(!after.districts.some((d) => d.id === slug), "borrado: ya no sale");
  if (adminKey) {
    // La puerta del nexo se quita al momento (en segundo plano): se espera un poco.
    let still = true;
    for (let i = 0; i < 10 && still; i++) {
      await new Promise((r) => setTimeout(r, 200));
      const n = await XenxoClient.connect({ baseUrl, chunkId: PLACES.nexo });
      still = n.snapshot.entities.some((e) => (e.components["portal@1"] as { to?: { chunk_id?: string } } | undefined)?.to?.chunk_id === chunk_id);
      n.close();
    }
    assert(!still, "borrado: su puerta sale del nexo");
    const n = await XenxoClient.connect({ baseUrl, chunkId: PLACES.nexo });
    const freeAfter = n.snapshot.entities.filter((e) => /^nexo_cd_\d+_free$/.test(e.entity_id) && !!e.components["label@1"]).length;
    n.close();
    assert(freeAfter === freeWhile + 1, `borrado: queda un hueco libre más en el segundo aro (${freeWhile} → ${freeAfter})`);
  }
});

await scenario("distrito de la comunidad: un portal admite el enlace entero del juego (xenxo.io/j/<nombre>) y se queda con el nombre", async () => {
  const api = new Api(baseUrl);
  await api.register(`conf ${randomUUID().slice(0, 6)}`);
  const model = await api.upload(await makeBoxGlb({ segments: 1, color: [0.2, Math.random(), 0.8, 1] }), "model");
  const emblem = await api.upload(await makeBoxGlb({ segments: 1, color: [Math.random(), 0.7, 0.2, 1] }), "monument");
  const cover = await api.upload(makeCoverPng(320, 180, [40, Math.floor(Math.random() * 255), 120]), "cover");
  assert(model.ok && emblem.ok && cover.ok, "subidas del distrito");
  const base = {
    schema: "xenxo.district/0",
    slug: `conf-${randomUUID().slice(0, 8)}`,
    name: { es: "Portales", en: "Portals" },
    description: { es: "Enlaces de juegos", en: "Game links" },
    color: "#33ddff",
    cover: cover.data.hash,
    emblem: emblem.data.hash,
    models: { caja: { file: model.data.hash } },
    author: "Banco de conformidad",
    contact: "contact@xenxo.io",
  };
  // Con el enlace entero, el servidor lo entiende como el nombre del juego (y lo busca: no es suyo → bad_portal).
  const full = await api.call("PUT", "/me/district", { ...base, portals: [{ p: [10, 1.2, 10], game: "https://xenxo.io/j/no-existe-nunca" }] });
  assert(!full.ok && full.error === "bad_portal", `enlace entero → se comprueba el juego: bad_portal (${!full.ok && full.error})`);
  assert(!full.ok && /no-existe-nunca/.test(full.message ?? "") && !/https:/.test(full.message ?? ""), `se queda con el nombre (${!full.ok && full.message})`);
  // Un enlace de otra web no es un juego de xenxo: la ficha no vale.
  const other = await api.call("PUT", "/me/district", { ...base, portals: [{ p: [10, 1.2, 10], game: "https://example.org/j/no-existe-nunca" }] });
  assert(!other.ok && other.status === 400 && other.error !== "bad_portal", `enlace de otra web → ficha no válida (${!other.ok && other.error})`);
});

await scenario("actividades: el servidor comprueba la cercanía, el orden y el reloj; guarda lo recogido, los tiempos y los marcadores", async () => {
  if (!adminKey) return console.log("    (sin XENXO_ADMIN_KEY: se omite: las actividades de prueba las pone la administración)");
  const chunkId = "c_-1_-1";
  const tag = randomUUID().slice(0, 6);
  const admin = await XenxoClient.connect({ baseUrl, chunkId, agentKey: adminKey });
  const put = async (p: number[], extra: Record<string, unknown>) => {
    const r = await admin.mutate({ op: "SPAWN", components: { "transform@1": { p, r: [0, 0, 0, 1], s: [1, 1, 1], parent: null }, ...extra } });
    assert(r.type === "ACK", `spawn de actividad: ${JSON.stringify(r.payload)}`);
    return (r.payload as { entity_id: string }).entity_id;
  };
  const prim = { "primitive@1": { shape: "sphere", size: [0.6, 0.6, 0.6], color: "#ffd54f", emissive: true } };
  const a = await put([10, 1, 10], { ...prim, "collectible@1": { set: `h${tag}` } });
  const b = await put([20, 1, 10], { ...prim, "collectible@1": { set: `h${tag}` } });
  const start = await put([0, 0, 100], { "checkpoint@1": { race: `r${tag}`, role: "start" } });
  const cp = await put([0, 0, 110], { "checkpoint@1": { race: `r${tag}`, role: "cp", order: 1 } });
  const fin = await put([0, 0, 120], { "checkpoint@1": { race: `r${tag}`, role: "finish" } });
  const boardRace = await put([5, 2, 100], { "scoreboard@1": { kind: "race", id: `r${tag}` } });
  const boardHunt = await put([5, 2, 110], { "scoreboard@1": { kind: "hunt", id: `h${tag}` } });
  // Placa de impulso: se acepta como cualquier componente; más de 12 m/s, no (anularía las carreras).
  await put([0, 0, 105], { "boost@1": { speed: 9, seconds: 2, radius: 1.8 } });
  const tooFast = await admin.mutate({ op: "SPAWN", components: { "transform@1": { p: [0, 0, 106], r: [0, 0, 0, 1], s: [1, 1, 1], parent: null }, "boost@1": { speed: 20 } } });
  assert(tooFast.type === "ERROR", "una placa de más de 12 m/s se rechaza");
  admin.close();

  const guest = await XenxoClient.connect({ baseUrl, chunkId });
  const g = await guest.activity("COLLECT", a);
  assert(g.type === "ERROR" && g.payload.code === "forbidden", "un invitado no guarda lo que recoge");
  guest.close();

  const api = new Api(baseUrl);
  const name = `conf ${randomUUID().slice(0, 6)}`;
  await api.register(name);
  const u = await XenxoClient.connect({ baseUrl, chunkId, token: api.token });
  // La primera pose es la llegada; después se va andando (a `speed` m/s), como un cliente de verdad.
  let here: [number, number, number] | null = null;
  const at = async (p: [number, number, number], speed = 30) => {
    if (here) await walk(u, here, p, speed);
    else {
      u.pose(p);
      await sleep(260);
    }
    here = p;
  };
  await at([10, 1.6, 10]);
  const c1 = await u.activity("COLLECT", a);
  assert(c1.type === "COLLECTED" && c1.payload.count === 1 && c1.payload.total === 2 && !c1.payload.complete, `recoger el primero → 1 de 2 (${JSON.stringify(c1.payload)})`);
  const far = await u.activity("COLLECT", b);
  assert(far.type === "ERROR" && far.payload.code === "forbidden", "de lejos no se recoge");
  await at([20, 1.6, 10]);
  const c2 = await u.activity("COLLECT", b);
  assert(c2.type === "COLLECTED" && c2.payload.count === 2 && c2.payload.complete, "el segundo completa la búsqueda");

  // Carrera: más rápida que a pie (lo ve el servidor en las poses) → se anula; a un ritmo posible →
  // tiempo, mejor marca y puesto.
  await at([0, 1.6, 100]);
  const s1 = await u.activity("CHECKPOINT", start);
  assert(s1.type === "RACE" && s1.payload.state === "start" && s1.payload.total === 1, "la salida empieza la carrera");
  await at([0, 1.6, 110], 12);
  const k1 = await u.activity("CHECKPOINT", cp);
  assert(k1.type === "RACE" && k1.payload.state === "cp" && k1.payload.next === 2, "el punto que toca avanza");
  const reset = u.next("RACE", (m) => m.payload.state === "reset", 3000);
  u.pose([0, 1.6, 120]); // 10 m de golpe: no es un salto, pero nadie corre tanto a pie
  here = [0, 1.6, 120];
  await reset;
  // Sin carrera en marcha, la meta no responde (o responde sin tiempo).
  const after = await u.activity("CHECKPOINT", fin, 1000).catch(() => null);
  assert(!after || after.type !== "RACE" || after.payload.state !== "finish", "la carrera anulada no llega a la meta");
  await at([0, 1.6, 100]);
  await u.activity("CHECKPOINT", start);
  await at([0, 1.6, 110], 12);
  await u.activity("CHECKPOINT", cp);
  await sleep(1400);
  await at([0, 1.6, 120], 12);
  const done = await u.activity("CHECKPOINT", fin);
  assert(done.type === "RACE" && done.payload.state === "finish" && (done.payload.ms ?? 0) >= 1400 && done.payload.rank === 1, `meta: tiempo y puesto (${JSON.stringify(done.payload)})`);
  await at([0, 1.6, 100]);
  const sr = await u.activity("SCORES_GET", boardRace);
  assert(sr.type === "SCORES" && sr.payload.rows[0]?.name === name && sr.payload.rows[0]?.value === done.payload.best, "el marcador de la carrera");
  const sh = await u.activity("SCORES_GET", boardHunt);
  assert(sh.type === "SCORES" && sh.payload.rows.some((r) => r.name === name), "el marcador de la búsqueda");
  u.close();

  const again = await XenxoClient.connect({ baseUrl, chunkId, token: api.token });
  const prog = await again.next("PROGRESS");
  assert(prog.payload.collected.includes(a) && prog.payload.collected.includes(b) && prog.payload.best[start] === done.payload.best, "al volver, PROGRESS dice lo que ya tiene");
  again.close();
  const exp = await api.call<{ activities: { chunk: string; collected: unknown[] }[] }>("GET", "/me/export");
  assert(exp.ok && exp.data.activities.some((x) => x.chunk === chunkId && x.collected.length === 2), "la exportación incluye las actividades");
}, 40_000);

await scenario("Rastro de datos (Distrito Cero): 12 fragmentos del sistema con su historia; los de la pasarela solo desde arriba (y encontrar sin correr no da «Primeros pasos»)", async () => {
  const chunkId = "c_-1_-1";
  const api = new Api(baseUrl);
  await api.register(`conf rastro ${randomUUID().slice(0, 6)}`);
  const u = await XenxoClient.connect({ baseUrl, chunkId, token: api.token });
  const frags = u.snapshot.entities.filter((e) => (e.components["collectible@1"] as { set?: string } | undefined)?.set === "rastro");
  assert(frags.length === 12 && frags.every((e) => e.owner === "system"), `12 fragmentos del sistema (${frags.length})`);
  const note = (e: (typeof frags)[number]) => (e.components["collectible@1"] as { note?: Record<string, string> }).note;
  assert(frags.every((e) => note(e)?.es && note(e)?.en), "cada fragmento cuenta algo en ES y EN");
  assert(u.snapshot.entities.some((e) => (e.components["scoreboard@1"] as { kind?: string; id?: string } | undefined)?.id === "rastro"), "con su marcador en la plaza");
  const pos = (e: (typeof frags)[number]) => (e.components["transform@1"] as { p: [number, number, number] }).p;
  // La primera pose es la llegada; después, andando (sin saltos: con un salto no se recoge nada).
  let here: [number, number, number] | null = null;
  const at = async (p: [number, number, number]) => {
    if (here) await walk(u, here, p, 35);
    else {
      u.pose(p);
      await sleep(260);
    }
    here = p;
  };
  const first = frags.find((e) => pos(e)[1] < 2)!;
  const fp = pos(first);
  await at([fp[0], 1.6, fp[2]]);
  const c = await u.activity("COLLECT", first.entity_id);
  assert(c.type === "COLLECTED" && c.payload.total === 12 && c.payload.count === 1 && !!c.payload.note?.es, `recogido, 1 de 12, con su historia (${JSON.stringify(c.payload)})`);
  const high = frags.find((e) => pos(e)[1] > 8)!;
  const hp = pos(high);
  await at([hp[0], 1.6, hp[2]]);
  const below = await u.activity("COLLECT", high.entity_id);
  assert(below.type === "ERROR" && below.payload.code === "forbidden", "desde la calle, el de la pasarela no se recoge");
  await at([hp[0], 9.6, hp[2]]);
  const above = await u.activity("COLLECT", high.entity_id);
  assert(above.type === "COLLECTED" && above.payload.count === 2, "desde la pasarela, sí");
  // Insignia: con los 12 (la comprueba el servidor con lo que guarda el distrito, no el cliente).
  const early = await api.call<{ badges: { id: string }[] }>("GET", "/me/badges");
  assert(early.ok && early.data.badges.length === 0, "a medias, sin insignia");
  let last: unknown = above.payload;
  for (const f of frags.filter((e) => e !== first && e !== high)) {
    const p = pos(f);
    await at([p[0], Math.max(1.6, p[1]), p[2]]);
    let r = await u.activity("COLLECT", f.entity_id);
    // La cercanía se mide con la última pose que le llegó al servidor: en una máquina lenta (CI)
    // puede no haber llegado aún. Se vuelve a dar una vez, con más margen.
    if (r.type !== "COLLECTED") {
      u.pose([p[0], Math.max(1.6, p[1]), p[2]]);
      await new Promise((ok) => setTimeout(ok, 800));
      r = await u.activity("COLLECT", f.entity_id);
    }
    last = r.type === "COLLECTED" ? r.payload : r;
  }
  assert((last as { complete?: boolean }).complete === true, `los 12 recogidos (${JSON.stringify(last)})`);
  u.close();
  const got = await api.call<{ new: { id: string }[]; badges: { id: string }[] }>("POST", "/me/badges/check");
  assert(got.ok && got.data.new.some((b) => b.id === "cero_rastro"), `insignia «Rastro de datos» (${JSON.stringify(got)})`);
  assert(!got.data.new.some((b) => b.id === "primeros_pasos"), "encontrar algo sin haber terminado ninguna carrera no da «Primeros pasos»");
  const again = await api.call<{ badges: { id: string }[] }>("GET", "/me/badges");
  assert(again.ok && again.data.badges.filter((b) => b.id === "cero_rastro").length === 1, "una sola vez");
  const soon = await api.call<{ throttled?: boolean }>("POST", "/me/badges/check");
  assert(soon.ok && soon.data.throttled === true, "y no se puede comprobar a cada momento");
  const exp = await api.call<{ badges?: { id: string }[] }>("GET", "/me/export");
  assert(exp.ok && (exp.data.badges ?? []).some((b) => b.id === "cero_rastro"), "la exportación incluye las insignias");
  const mine = await api.call<{ player_no: number }>("PUT", "/me/card", { public: true });
  assert(mine.ok, "carné público");
  const cardMine = await api.call<{ player_no: number }>("GET", "/me/card");
  assert(cardMine.ok, "GET /me/card");
  const no = cardMine.data.player_no;
  const card = (await (await fetch(new URL(`/players/${no}`, baseUrl))).json()) as { badges?: { id: string }[] };
  assert((card.badges ?? []).some((b) => b.id === "cero_rastro"), "y se ve en el carné");
}, 60_000);

await scenario("marcadores en el panel: /scores reúne los de los distritos (del día, de la semana y lo que construyen los agentes)", async () => {
  const r = await fetch(new URL("/scores", baseUrl));
  assert(r.ok, `GET /scores (${r.status})`);
  const d = (await r.json()) as { districts: { id: string; boards: { kind: string; period: string; rows: unknown[] }[] }[] };
  const of = (id: string) => d.districts.find((x) => x.id === id)?.boards ?? [];
  assert(of("pixel").some((b) => b.kind === "points" && b.period === "week"), "Píxel: puntos de la semana");
  assert(of("arcade").some((b) => b.kind === "race" && b.period === "week"), "Arcade: carrera de la semana");
  assert(of("taller").some((b) => b.kind === "builds"), "Taller: lo que construyen los agentes");
  assert(of("vertical").some((b) => b.kind === "race" && b.period === "week") && of("vertical").some((b) => b.kind === "hunt"), "Vertical: la ruta de la semana y los banderines");
});

await scenario("Circuito Neón (Arcade): carrera del sistema con salida, 11 puntos y meta, placas de impulso, 50 monedas y sus marcadores", async () => {
  const c = await XenxoClient.connect({ baseUrl, chunkId: "c_1_0" });
  const sys = c.snapshot.entities.filter((e) => e.owner === "system");
  const cps = sys.filter((e) => (e.components["checkpoint@1"] as { race?: string } | undefined)?.race === "circuito");
  const roles = (r: string) => cps.filter((e) => (e.components["checkpoint@1"] as { role: string }).role === r).length;
  assert(roles("start") === 1 && roles("finish") === 1 && roles("cp") === 11, `salida, 11 puntos y meta (${roles("start")}/${roles("cp")}/${roles("finish")})`);
  assert(sys.filter((e) => e.components["boost@1"]).length === 12, "seis placas de impulso (y las cinco de turbo del Gran Premio y la del Circuito Vértigo)");
  assert(sys.filter((e) => (e.components["collectible@1"] as { set?: string } | undefined)?.set === "monedas").length === 50, "cincuenta monedas");
  const boards = sys.filter((e) => e.components["scoreboard@1"]).map((e) => (e.components["scoreboard@1"] as { id: string }).id);
  assert(boards.includes("circuito") && boards.includes("monedas"), "marcador de la carrera y de las monedas");
  c.close();
});

await scenario("Gran Premio Neón (Arcade): el circuito (su malla es su colisión), la carrera en coche con parrilla de 8 cajones, semáforo, 11 puntos y meta a 2 vueltas, sus placas de turbo y sus marcadores; a pie no se entra y quien se va de la parrilla la deja libre", async () => {
  const c = await XenxoClient.connect({ baseUrl, chunkId: "c_1_0", displayName: "conf-gp" });
  const w = await XenxoClient.connect({ baseUrl, chunkId: "c_1_0", displayName: "conf-gp-mira" });
  const sys = c.snapshot.entities.filter((e) => e.owner === "system");
  const cps = sys.filter((e) => (e.components["checkpoint@1"] as { race?: string } | undefined)?.race === "gp");
  const role = (r: string) => cps.filter((e) => (e.components["checkpoint@1"] as { role: string }).role === r);
  assert(role("start").length === 1 && role("finish").length === 1 && role("cp").length === 11, `salida, 11 puntos y meta (${role("start").length}/${role("cp").length}/${role("finish").length})`);
  const start = role("start")[0]!;
  const conf = start.components["checkpoint@1"] as { vehicle?: string; mode?: string; laps?: number; grid?: number[][]; lights?: number[]; radius: number };
  const sp = (start.components["transform@1"] as { p: [number, number, number] }).p;
  assert(conf.vehicle === "car" && conf.mode === "grid" && conf.laps === 2, "la salida dice cómo es: en coche, con parrilla y a dos vueltas");
  assert(conf.grid?.length === 8 && conf.grid.every((g) => Math.hypot(g[0]! - sp[0], g[2]! - sp[2]) <= conf.radius), "ocho cajones, todos dentro del círculo de salida");
  assert(conf.lights?.length === 3, "y dónde va su semáforo");
  const track = sys.find((e) => (e.components["mesh@1"] as { lods?: { tris: number }[] } | undefined) && e.entity_id.includes("prop") && (e.components["collider@1"] as { from_mesh?: boolean } | undefined)?.from_mesh);
  assert(track, "la pista es un modelo con el que se choca por su malla (collider@1.from_mesh)");
  const lods = (track.components["mesh@1"] as { lods: { tris: number }[] }).lods;
  assert(lods[lods.length - 1]!.tris <= 20_000, "y su nivel ligero cabe en una malla de colisión");
  const boards = sys.filter((e) => (e.components["scoreboard@1"] as { id?: string } | undefined)?.id === "gp").map((e) => (e.components["scoreboard@1"] as { period?: string }).period);
  assert(boards.includes("week") && boards.includes("all"), "marcadores de la semana y de siempre");
  // A pie no se entra en la carrera.
  const send = (cl: XenxoClient, entity_id: string) => {
    const id = randomUUID();
    cl.sendRaw(msg("CHECKPOINT", { entity_id }, { id }));
    return id;
  };
  c.pose([sp[0], 1.6, sp[2]]);
  await sleep(260);
  const ref = send(c, start.entity_id);
  const foot = await c.next("ERROR", (m) => m.payload.ref === ref);
  assert(foot.payload.code === "forbidden" && (foot.payload.detail as { reason?: string } | undefined)?.reason === "vehicle", "a pie, la parrilla no apunta a nadie (reason: vehicle)");
  // En coche, sí: se abre la ronda con su cuenta atrás, y lo ve todo el lugar.
  const g0 = conf.grid![0]!;
  c.pose([g0[0]!, 1.2, g0[2]!], 0, undefined, { p: [g0[0]!, 0.22, g0[2]!], inside: true });
  await sleep(260);
  const seen = w.next("ROUND", (m) => m.payload.race === "gp" && m.payload.state === "countdown");
  send(c, start.entity_id);
  const r1 = (await seen).payload;
  assert(r1.owner === "system" && r1.laps === 2 && r1.per_lap === 12, `la ronda: dos vueltas de 12 puertas (${r1.laps} × ${r1.per_lap})`);
  assert(r1.entrants.length === 1 && r1.entrants[0]!.session_id === c.welcome.session_id && r1.entrants[0]!.slot === 0 && r1.entrants[0]!.gates === 0, "quien llega primero, a la pole");
  assert(r1.go_at - r1.now > 3000 && r1.go_at - r1.now <= 8000, `la salida, a unos segundos (${r1.go_at - r1.now} ms)`);
  // Se va (cierra): la parrilla queda vacía y la ronda se acaba sin salir.
  const over = w.next("ROUND", (m) => m.payload.round === r1.round && m.payload.state === "done");
  c.close();
  assert((await over).payload.entrants.length === 0, "si se va el único de la parrilla, la ronda se acaba");
  w.close();
});

await scenario("Circuito Vértigo (Arcade): la pista del cielo (otra malla con la que se choca), su carrera en coche a 3 vueltas con 7 puntos que dicen hacia dónde sigue la pista, sus marcadores y las dos puertas (del suelo a la plataforma y vuelta); desde el suelo no se entra", async () => {
  const c = await XenxoClient.connect({ baseUrl, chunkId: "c_1_0", displayName: "conf-vertigo" });
  const g = await XenxoClient.connect({ baseUrl, chunkId: "c_1_0", displayName: "conf-vertigo-suelo" });
  const sys = c.snapshot.entities.filter((e) => e.owner === "system");
  const cps = sys.filter((e) => (e.components["checkpoint@1"] as { race?: string } | undefined)?.race === "vertigo");
  const role = (r: string) => cps.filter((e) => (e.components["checkpoint@1"] as { role: string }).role === r);
  assert(role("start").length === 1 && role("finish").length === 1 && role("cp").length === 7, `salida, 7 puntos y meta (${role("start").length}/${role("cp").length}/${role("finish").length})`);
  const start = role("start")[0]!;
  const conf = start.components["checkpoint@1"] as { vehicle?: string; mode?: string; laps?: number; grid?: number[][]; lights?: number[]; radius: number };
  const tr = (e: { components: Record<string, unknown> }) => e.components["transform@1"] as { p: [number, number, number]; r: [number, number, number, number] };
  const sp = tr(start).p;
  assert(conf.vehicle === "car" && conf.mode === "grid" && conf.laps === 3, "en coche, con parrilla y a tres vueltas");
  assert(sp[1] > 20 && conf.grid?.length === 8 && conf.grid.every((q) => q[1] === sp[1] && Math.hypot(q[0]! - sp[0], q[2]! - sp[2]) <= conf.radius), `la parrilla, en el cielo (a ${sp[1]} m), con sus ocho cajones`);
  // Cada punto mira hacia donde sigue la pista (el giro de su transform@1): ahí vuelve quien se cae.
  const yawOf = (r: number[]) => (Math.atan2(2 * (r[3]! * r[1]! + r[0]! * r[2]!), 1 - 2 * (r[1]! * r[1]! + r[0]! * r[0]!)) * 180) / Math.PI;
  const turns = role("cp").map((e) => Math.round(yawOf(tr(e).r)));
  assert(new Set(turns).size >= 3 && Math.round(yawOf(tr(role("finish")[0]!).r)) === -90, `los puntos llevan su rumbo (${turns.join(", ")}) y la meta, hacia el este`);
  assert(role("cp").every((e) => tr(e).p[1] >= 19), "todos en alto");
  const tracks = sys.filter((e) => e.components["mesh@1"] && e.entity_id.includes("prop") && (e.components["collider@1"] as { from_mesh?: boolean } | undefined)?.from_mesh);
  assert(tracks.length === 2 && tracks.every((e) => { const l = (e.components["mesh@1"] as { lods: { tris: number }[] }).lods; return l[l.length - 1]!.tris <= 20_000; }), "dos pistas (el Gran Premio y Vértigo), cada una con su malla de colisión");
  const boards = sys.filter((e) => (e.components["scoreboard@1"] as { id?: string } | undefined)?.id === "vertigo").map((e) => (e.components["scoreboard@1"] as { period?: string }).period);
  assert(boards.includes("week") && boards.includes("all"), "marcadores de la semana y de siempre");
  const doors = sys.filter((e) => (e.components["portal@1"] as { to?: { kind: string; chunk_id?: string } } | undefined)?.to?.chunk_id === "c_1_0").map((e) => ({ y: tr(e).p[1], to: (e.components["portal@1"] as { to: { spawn?: number[] } }).to.spawn }));
  assert(doors.length === 2 && doors.some((d) => d.y < 3 && d.to?.[1] === sp[1]) && doors.some((d) => d.y > sp[1] && d.to?.[1] === 0), "dos puertas dentro del distrito: del suelo a la plataforma y de vuelta");
  // Bajo la parrilla y la plataforma hay además una caja (quien llega de un salto aparece antes de que la malla haya cargado).
  const floor = sys.find((e) => e.entity_id.includes("_solid_") && (e.components["collider@1"] as { shape?: string } | undefined)?.shape === "box");
  assert(floor && Math.abs(tr(floor).p[1] + (floor.components["collider@1"] as { half_extents: number[] }).half_extents[1]! - sp[1]) < 0.01, "y una caja a ras bajo la parrilla y la plataforma");
  const send = (cl: XenxoClient, entity_id: string) => {
    const id = randomUUID();
    cl.sendRaw(msg("CHECKPOINT", { entity_id }, { id }));
    return id;
  };
  // Desde el suelo, justo debajo de la parrilla y en coche: demasiado lejos (el servidor mira la altura).
  const g0 = conf.grid![0]!;
  g.pose([g0[0]!, 1.2, g0[2]!], 0, undefined, { p: [g0[0]!, 0, g0[2]!], inside: true });
  await sleep(260);
  const ref = send(g, start.entity_id);
  const far = await g.next("ERROR", (m) => m.payload.ref === ref);
  assert(far.payload.code === "forbidden" && (far.payload.detail as { reason?: string } | undefined)?.reason === undefined, "desde el suelo no se entra en la carrera del cielo");
  // Arriba, en su cajón: se abre la ronda.
  c.pose([g0[0]!, g0[1]! + 1, g0[2]!], 0, undefined, { p: [g0[0]!, g0[1]!, g0[2]!], inside: true });
  await sleep(260);
  const seen = g.next("ROUND", (m) => m.payload.race === "vertigo" && m.payload.state === "countdown");
  send(c, start.entity_id);
  const r1 = (await seen).payload;
  assert(r1.laps === 3 && r1.per_lap === 8 && r1.entrants.length === 1 && r1.entrants[0]!.session_id === c.welcome.session_id, `la ronda: tres vueltas de 8 puertas (${r1.laps} × ${r1.per_lap})`);
  const over = g.next("ROUND", (m) => m.payload.round === r1.round && m.payload.state === "done");
  c.close();
  await over;
  g.close();
});

await scenario("carreras de salida conjunta: la parrilla forma la ronda, se sale a la hora del servidor, las puertas van en orden y por vueltas, la clasificación llega a todos y al marcador van solo las cuentas", async () => {
  if (!adminKey) return console.log("    (sin XENXO_ADMIN_KEY: se omite: la carrera de prueba la pone la administración)");
  const chunkId = "c_1_0";
  const tag = randomUUID().slice(0, 6);
  const admin = await XenxoClient.connect({ baseUrl, chunkId, agentKey: adminKey });
  const put = async (p: number[], extra: Record<string, unknown>) => {
    const r = await admin.mutate({ op: "SPAWN", components: { "transform@1": { p, r: [0, 0, 0, 1], s: [1, 1, 1], parent: null }, ...extra } });
    assert(r.type === "ACK", `spawn de la carrera: ${JSON.stringify(r.payload)}`);
    return (r.payload as { entity_id: string }).entity_id;
  };
  // Una carrera pequeña en coche: parrilla de dos, un punto a 40 m y la meta a medio camino; dos vueltas.
  const race = `g${tag}`;
  const S: [number, number, number] = [-60, 0, 60], P: [number, number, number] = [-60, 0, 20], F: [number, number, number] = [-60, 0, 45];
  const grid = [[-62, 0, 60], [-58, 0, 60]];
  const start = await put(S, { "checkpoint@1": { race, role: "start", radius: 6, vehicle: "car", mode: "grid", laps: 2, grid } });
  const cp = await put(P, { "checkpoint@1": { race, role: "cp", order: 1, radius: 6 } });
  const fin = await put(F, { "checkpoint@1": { race, role: "finish", radius: 6 } });
  const board = await put([-55, 2, 60], { "scoreboard@1": { kind: "race", id: race } });
  // Y una a pie al lado, para ver que en coche no cuenta.
  const footStart = await put([-70, 0, 60], { "checkpoint@1": { race: `f${tag}`, role: "start" } });
  admin.close();

  const api = new Api(baseUrl);
  const name = `conf ${randomUUID().slice(0, 6)}`;
  await api.register(name);
  const u = await XenxoClient.connect({ baseUrl, chunkId, token: api.token });
  const g = await XenxoClient.connect({ baseUrl, chunkId, displayName: "conf-gp-invitado" });
  const w = await XenxoClient.connect({ baseUrl, chunkId, displayName: "conf-gp-mira" });
  const send = (cl: XenxoClient, entity_id: string) => {
    const id = randomUUID();
    cl.sendRaw(msg("CHECKPOINT", { entity_id }, { id }));
    return id;
  };
  const car = (cl: XenxoClient, p: [number, number, number]) => cl.pose([p[0], 1.2, p[2]], 0, undefined, { p: [p[0], 0, p[2]], inside: true });
  /** Conduce de `from` a `to` (m/s) mandando poses como un cliente de verdad. */
  const drive = async (cl: XenxoClient, from: [number, number, number], to: [number, number, number], speed = 30) => {
    const d = Math.hypot(to[0] - from[0], to[2] - from[2]);
    const n = Math.max(1, Math.ceil(d / (speed * 0.2)));
    for (let i = 1; i <= n; i++) {
      car(cl, [from[0] + ((to[0] - from[0]) * i) / n, 0, from[2] + ((to[2] - from[2]) * i) / n]);
      await sleep(200);
    }
  };
  const mine = (m: { payload: { race: string } }) => m.payload.race === race;
  const U: [number, number, number] = [-62, 0, 60], G: [number, number, number] = [-58, 0, 60];

  // En coche, la carrera a pie no cuenta (y la de coche, a pie, tampoco: escenario del Gran Premio).
  car(u, [-70, 0, 60]);
  await sleep(260);
  const inCar = await u.activity("CHECKPOINT", footStart);
  assert(inCar.type === "ERROR" && inCar.payload.code === "forbidden", "en coche, una carrera a pie no cuenta");

  // La parrilla: la cuenta abre la ronda; el invitado entra en la misma (corre cualquiera).
  await drive(u, [-70, 0, 60], U);
  const opened = w.next("ROUND", (m) => mine(m) && m.payload.state === "countdown" && m.payload.entrants.length === 1);
  send(u, start);
  const r1 = (await opened).payload;
  assert(r1.laps === 2 && r1.per_lap === 2 && r1.entrants[0]!.slot === 0 && r1.entrants[0]!.name === name, "la cuenta abre la ronda y se queda la pole");
  car(g, G);
  await sleep(260);
  const both = w.next("ROUND", (m) => mine(m) && m.payload.entrants.length === 2);
  send(g, start);
  const r2 = (await both).payload;
  assert(r2.round === r1.round && r2.entrants.find((e) => e.session_id === g.welcome.session_id)?.slot === 1, "el invitado entra en la misma ronda, en el cajón siguiente");
  assert(r2.go_at >= r1.go_at && r2.go_at - r2.now >= 3000, "y tiene tiempo de ver la cuenta atrás");
  // Insistir desde la parrilla no vuelve a avisar a todo el lugar: solo contesta a quien insiste.
  const quiet = w.next("ROUND", mine, 700).then(() => true, () => false);
  const own = u.next("ROUND", (m) => mine(m) && m.payload.entrants.length === 2, 2000);
  send(u, start);
  await own;
  assert(!(await quiet), "quien ya está en la parrilla e insiste no hace ruido a los demás");

  // La salida, a su hora: los dos en su sitio y en coche (mandan su pose mientras esperan).
  const go = w.next("ROUND", (m) => mine(m) && m.payload.state === "running", 12_000);
  const waitMs = r2.go_at - r2.now;
  for (let t = 0; t < waitMs + 400; t += 400) {
    car(u, U);
    car(g, G);
    await sleep(400);
  }
  const r3 = (await go).payload;
  assert(r3.entrants.length === 2 && r3.entrants.every((e) => !e.out && e.gates === 0), "salen los dos");

  // El invitado se salta el punto y va a la meta: no cuenta. La cuenta hace sus dos vueltas.
  const lap = async (cl: XenxoClient, from: [number, number, number]) => {
    await drive(cl, from, P);
    send(cl, cp);
    await drive(cl, P, F);
    send(cl, fin);
  };
  await drive(g, G, F);
  send(g, fin);
  const after1 = u.next("ROUND", (m) => mine(m) && m.payload.entrants.some((e) => e.session_id === u.welcome.session_id && e.gates === 1));
  await drive(u, U, P);
  send(u, cp);
  const r4 = (await after1).payload;
  assert(r4.entrants[0]!.session_id === u.welcome.session_id && r4.entrants.find((e) => e.session_id === g.welcome.session_id)!.gates === 0, "la puerta que toca cuenta (y pone primera a quien la pasa); la que no toca, no");
  await drive(u, P, F);
  send(u, fin);
  const finished = u.next("RACE", (m) => m.payload.race === race && m.payload.state === "finish", 8000);
  await lap(u, F);
  const done = (await finished).payload;
  assert((done.ms ?? 0) > 2500 && done.best === done.ms && done.rank === 1, `la cuenta llega: su tiempo desde la salida, su mejor marca y su puesto (${JSON.stringify(done)})`);
  // El invitado, ahora por orden: al llegar el último, la ronda se acaba y la clasificación llega a todos.
  const end = w.next("ROUND", (m) => mine(m) && m.payload.state === "done", 15_000);
  await lap(g, F);
  await lap(g, F);
  const r5 = (await end).payload;
  const [first, second] = r5.entrants;
  assert(first!.session_id === u.welcome.session_id && first!.ms === done.ms && second!.session_id === g.welcome.session_id && (second!.ms ?? 0) > first!.ms!, "clasificación final: por tiempo, con el de cada uno");
  // Al marcador van solo las cuentas.
  u.pose([-56, 1.6, 60]);
  await sleep(260);
  const sc = await u.activity("SCORES_GET", board);
  assert(sc.type === "SCORES" && sc.payload.rows.length === 1 && sc.payload.rows[0]!.name === name && sc.payload.rows[0]!.value === done.ms, "en el marcador sale la cuenta (el invitado corre, pero no se apunta)");
  u.close();
  g.close();
  w.close();
}, 60_000);

await scenario("fantasma del n.º 1 de la semana: quien hace con su cuenta el mejor tiempo de la semana de una carrera en coche manda su carrera grabada solo si el servidor la pide y cuadra con lo que midió; se guarda con las horas del servidor y la recibe quien la pide (GHOST_GET, una vez cada rato); más lento no se pide, y sale en su exportación", async () => {
  if (!adminKey) return console.log("    (sin XENXO_ADMIN_KEY: se omite: la carrera de prueba la pone la administración)");
  const chunkId = "c_1_0";
  const tag = randomUUID().slice(0, 6);
  const admin = await XenxoClient.connect({ baseUrl, chunkId, agentKey: adminKey });
  const put = async (p: number[], extra: Record<string, unknown>) => {
    const r = await admin.mutate({ op: "SPAWN", components: { "transform@1": { p, r: [0, 0, 0, 1], s: [1, 1, 1], parent: null }, ...extra } });
    assert(r.type === "ACK", `spawn de la carrera: ${JSON.stringify(r.payload)}`);
    return (r.payload as { entity_id: string }).entity_id;
  };
  // Una vuelta en coche: un punto a 40 m de la parrilla y la meta a medio camino.
  const race = `h${tag}`;
  const U = [-92, 0, 60], P = [-90, 0, 20], F = [-90, 0, 45];
  const start = await put([-90, 0, 60], { "checkpoint@1": { race, role: "start", radius: 6, vehicle: "car", mode: "grid", laps: 1, grid: [[-92, 0, 60], [-88, 0, 60]] } });
  const cp = await put(P, { "checkpoint@1": { race, role: "cp", order: 1, radius: 6 } });
  const fin = await put(F, { "checkpoint@1": { race, role: "finish", radius: 6 } });
  admin.close();

  const api = new Api(baseUrl);
  const name = `conf ${randomUUID().slice(0, 6)}`;
  await api.register(name);
  const u = await XenxoClient.connect({ baseUrl, chunkId, token: api.token });
  const g = await XenxoClient.connect({ baseUrl, chunkId, displayName: "conf-fantasma" });
  const mine = (m: { payload: { race: string } }) => m.payload.race === race;
  const errorOf = (cl: XenxoClient, id: string) => cl.next("ERROR", (m) => m.payload.ref === id);
  const why = (m: { payload: { detail?: unknown } }) => (m.payload.detail as { reason?: string; why?: string } | undefined) ?? {};

  // Nadie manda su carrera si el servidor no se la ha pedido.
  const fakeId = randomUUID();
  const fake = errorOf(g, fakeId);
  g.sendRaw(msg("GHOST_PUT", { race, round: 0, lap: encodeGhost({ hz: GHOST_HZ, ms: 2000, gates: [1000, 2000], frames: Array.from({ length: 21 }, () => [-90, 0, 40, 0, 0, 0, 1, 20]).flat() }) }, { id: fakeId }));
  const e0 = await fake;
  assert(e0.payload.code === "forbidden" && why(e0).reason === "ghost" && why(e0).why === "unasked", `sin que se pida, no se guarda (${JSON.stringify(e0.payload)})`);

  /**
   * Corre la carrera solo con la cuenta, como la web: grabando dónde va el coche con la hora del
   * servidor (cada ROUND trae la suya) y cuándo manda cada puerta. Devuelve la ronda, la llegada y lo grabado
   * a 10 por segundo desde la salida (net/ghost-record.ts).
   */
  const run = async (from: number[], speed: number, onGrid?: (owner: string) => Promise<void>) => {
    const track: number[][] = [];
    let offset = 0;
    const car = (p: number[], v: number) => {
      u.pose([p[0]!, 1.2, p[2]!], 0, undefined, { p: [p[0]!, 0, p[2]!], inside: true });
      track.push([Date.now() + offset, p[0]!, p[2]!, v]);
    };
    const drive = async (a: number[], b: number[], v: number) => {
      const n = Math.max(1, Math.ceil(Math.hypot(b[0]! - a[0]!, b[2]! - a[2]!) / (v * 0.2)));
      for (let i = 1; i <= n; i++) {
        car([a[0]! + ((b[0]! - a[0]!) * i) / n, 0, a[2]! + ((b[2]! - a[2]!) * i) / n], v);
        await sleep(200);
      }
    };
    await drive(from, U, 15);
    const opened = u.next("ROUND", (m) => mine(m) && m.payload.state === "countdown", 8000);
    u.sendRaw(msg("CHECKPOINT", { entity_id: start }, { id: randomUUID() }));
    const r = (await opened).payload;
    offset = r.now - Date.now();
    track.length = 0;
    await onGrid?.(r.owner);
    const go = u.next("ROUND", (m) => mine(m) && m.payload.round === r.round && m.payload.state === "running", 12_000);
    while (Date.now() + offset < r.go_at + 300) {
      car(U, 0);
      await sleep(300);
    }
    await go;
    const gates: number[] = [];
    await drive(U, P, speed);
    gates.push(Date.now() + offset - r.go_at);
    u.sendRaw(msg("CHECKPOINT", { entity_id: cp }, { id: randomUUID() }));
    await drive(P, F, speed);
    const finished = u.next("RACE", (m) => mine(m) && m.payload.state === "finish", 8000);
    gates.push(Date.now() + offset - r.go_at);
    u.sendRaw(msg("CHECKPOINT", { entity_id: fin }, { id: randomUUID() }));
    const done = (await finished).payload;
    car(F, 0);
    const frames: number[] = [];
    for (let t = 0; t <= (done.ms ?? 0) + 300; t += 100) {
      const at = r.go_at + t;
      const j = track.findIndex((s) => s[0]! >= at);
      const a = track[Math.max(0, j < 0 ? track.length - 1 : j - 1)]!, b = track[j < 0 ? track.length - 1 : j]!;
      const k = b[0]! > a[0]! ? Math.min(1, Math.max(0, (at - a[0]!) / (b[0]! - a[0]!))) : 1;
      frames.push(a[1]! + (b[1]! - a[1]!) * k, 0, a[2]! + (b[2]! - a[2]!) * k, 0, 0, 0, 1, a[3]! + (b[3]! - a[3]!) * k);
    }
    return { r, done, gates, frames };
  };

  // En la parrilla, solo: aún no hay fantasma de esta carrera (como la web, se pide al ponerse).
  let owner = "";
  const first = await run([-92, 0, 70], 30, async (o) => {
    owner = o;
    const none = u.next("GHOST", (m) => mine(m), 4000);
    u.sendRaw(msg("GHOST_GET", { owner: o, race }, { id: randomUUID() }));
    const p = (await none).payload;
    assert(p.lap === undefined && p.ms === undefined, "esta semana aún no hay fantasma de esta carrera");
  });
  assert(first.done.ghost === true && first.done.rank === 1, `el mejor tiempo de la semana con cuenta: el servidor pide la carrera grabada (${JSON.stringify(first.done)})`);
  const ms = first.done.ms!;
  // Con las puertas un segundo tarde (dentro de lo que se tolera): se guardan las horas que midió el servidor.
  const lap = encodeGhost({ hz: GHOST_HZ, ms, gates: first.gates.map((t) => t + 1000), frames: first.frames });
  const wrongId = randomUUID();
  const wrong = errorOf(u, wrongId);
  u.sendRaw(msg("GHOST_PUT", { race, round: first.r.round + 1000, lap }, { id: wrongId }));
  assert(why(await wrong).why === "unasked", "la de otra ronda, no");
  const far = encodeGhost({ hz: GHOST_HZ, ms, gates: first.gates, frames: first.frames.map((v, i) => (i % 8 === 0 ? v + 60 : v)) });
  const bentId = randomUUID();
  const bent = errorOf(u, bentId);
  const saved = u.next("GHOST", (m) => mine(m) && m.payload.lap !== undefined, 6000);
  u.sendRaw(msg("GHOST_PUT", { race, round: first.r.round, lap: far }, { id: bentId }));
  const eb = await bent;
  assert(eb.payload.code === "forbidden" && why(eb).why === "path", `una carrera que no pasa por las puertas, no (${JSON.stringify(eb.payload)})`);
  // Pedida una vez: tras el intento que no cuadra ya no vale ninguna (otra carrera, otra petición).
  const lateId = randomUUID();
  const late = errorOf(u, lateId);
  u.sendRaw(msg("GHOST_PUT", { race, round: first.r.round, lap }, { id: lateId }));
  assert(why(await late).why === "unasked", "se pide una vez: lo que llega después no vale");
  void saved.catch(() => undefined);

  // Otra carrera, algo más rápida (sigue siendo la mejor de la semana): ahora sí, bien hecha.
  const second = await run(F, 36);
  assert(second.done.ghost === true && (second.done.ms ?? Infinity) <= ms, `la mejor de la semana otra vez: se vuelve a pedir (${JSON.stringify(second.done)})`);
  {
    const ms2 = second.done.ms!;
    const good = u.next("GHOST", (m) => mine(m) && m.payload.lap !== undefined, 6000);
    u.sendRaw(msg("GHOST_PUT", { race, round: second.r.round, lap: encodeGhost({ hz: GHOST_HZ, ms: ms2, gates: second.gates.map((t) => t + 1000), frames: second.frames }) }, { id: randomUUID() }));
    const gp = (await good).payload;
    assert(gp.name === name && gp.ms === ms2 && /^\d{4}-W\d{2}$/.test(gp.week ?? "") && gp.lap!.d.length === second.frames.length, "se guarda con su nombre, su tiempo y la semana, y se contesta con ella");
    assert(gp.lap!.ms === ms2 && gp.lap!.gates.length === 2 && gp.lap!.gates.every((t, i) => Math.abs(t - second.gates[i]!) < 400), "con el tiempo y las horas de las puertas que midió el servidor (no las que mandó el cliente)");
    // Quien llega y corre solo la recibe; pedirla otra vez enseguida, no.
    const got = g.next("GHOST", (m) => mine(m), 4000);
    g.sendRaw(msg("GHOST_GET", { owner, race }, { id: randomUUID() }));
    const gg = (await got).payload;
    assert(gg.name === name && gg.ms === ms2 && gg.lap?.d.length === gp.lap!.d.length, "quien la pide recibe el fantasma de la semana");
    const againId = randomUUID();
    const again = errorOf(g, againId);
    g.sendRaw(msg("GHOST_GET", { owner, race }, { id: againId }));
    assert((await again).payload.code === "rate_limited", "y pedirla otra vez enseguida, no (viaja entera)");
    // Más lento no se pide.
    const third = await run(F, 12);
    assert(third.done.ghost === undefined && (third.done.ms ?? 0) > ms2, `más lento que el fantasma de la semana: no se pide (${JSON.stringify(third.done)})`);
    const exp = await api.call<{ activities: { chunk: string; ghosts?: { race_key: string; ms: number }[] }[] }>("GET", "/me/export");
    assert(exp.ok && exp.data.activities.some((a) => a.ghosts?.some((x) => x.race_key.endsWith(`:${race}`) && x.ms === ms2)), "y su carrera grabada sale en su exportación");
  }
  u.close();
  g.close();
}, 120_000);

await scenario("amigos: se pide amistad por número de jugador (sin ver el nombre de quien aún no acepta); se acepta, o se rechaza sin que se sepa; la sesión lleva `fr` y, al entrar en un lugar, los amigos ven cuál (salvo si se oculta); va en la exportación, se quita y no sobrevive al borrar la cuenta", async () => {
  const mk = async (name: string) => {
    const api = new Api(baseUrl);
    await api.register(name);
    const me = await api.call<{ player_no: number }>("GET", "/me");
    assert(me.ok, "/me");
    return { api, no: me.data.player_no, name };
  };
  const tag = randomUUID().slice(0, 5);
  const a = await mk(`conf amiga ${tag}`);
  const b = await mk(`conf amigo ${tag}`);
  const c = await mk(`conf otra ${tag}`);
  type View = {
    friends: { player_no: number; name: string; place: { chunk_id: string } | null }[];
    incoming: { player_no: number; name: string | null }[];
    outgoing: { player_no: number; name: string | null }[];
    hidden: boolean;
  };
  const view = async (x: typeof a) => {
    const r = await x.api.call<View>("GET", "/me/friends");
    assert(r.ok, `GET /me/friends: ${JSON.stringify(r)}`);
    return r.data;
  };

  const none = await a.api.call("POST", "/me/friends", { player_no: 99_999_999 });
  assert(!none.ok && none.error === "no_player", "a un número que no es de nadie, no");
  const own = await a.api.call("POST", "/me/friends", { player_no: a.no });
  assert(!own.ok && own.error === "self", "a una misma, no");
  const ask = await a.api.call<{ state: string }>("POST", "/me/friends", { player_no: b.no });
  assert(ask.ok && ask.data.state === "pending", "pedida");
  assert((await view(a)).outgoing.some((r) => r.player_no === b.no && r.name === null), "en las que he hecho va su número, sin su nombre (pedir no sirve para sacar nombres)");

  // b la ve (también en su sesión: friends_in) y la acepta: amigos, y su sesión nueva lleva fr.
  const sess = await b.api.call<{ user: { friends_in?: number } }>("POST", "/me/session");
  assert(sess.ok && sess.data.user.friends_in === 1, "la sesión dice que hay una petición esperando");
  assert((await view(b)).incoming.some((r) => r.player_no === a.no && r.name === a.name), "quien la recibe ve el nombre y el número de quien la pide");
  const acc = await b.api.call<{ token: string; principal: { fr?: number } }>("POST", `/me/friends/${a.no}/accept`);
  assert(acc.ok && acc.data.principal.fr === 1, "al aceptar, sesión nueva con fr");
  b.api.token = acc.data.token;
  assert((await view(a)).friends.some((f) => f.player_no === b.no && f.name === b.name && f.place === null), "amigos; aún no ha entrado en ningún lugar");

  // b entra en la plaza: a lo ve allí.
  const cb = await XenxoClient.connect({ baseUrl, chunkId: PLACES.plaza, token: b.api.token });
  let where: string | undefined;
  for (let i = 0; i < 20 && !where; i++) {
    await sleep(150);
    where = (await view(a)).friends.find((f) => f.player_no === b.no)?.place?.chunk_id;
  }
  assert(where === PLACES.plaza, `al entrar en un lugar, sus amigos ven cuál (${where})`);
  // Lo oculta: ya no se ve, y su sesión nueva no lleva fr (al viajar no se apunta nada).
  const hide = await b.api.call<{ token: string; principal: { fr?: number } }>("PUT", "/me/friends/presence", { hidden: true });
  assert(hide.ok && hide.data.principal.fr === undefined, "ocultarlo: sesión sin fr");
  assert((await view(a)).friends.find((f) => f.player_no === b.no)?.place === null, "ya no se ve dónde está");
  cb.close();

  // c le pide a a, a la rechaza y c la repite: le dice «pendiente» y a no la vuelve a ver (no se sabe que se rechazó).
  assert((await c.api.call("POST", "/me/friends", { player_no: a.no })).ok, "c pide");
  assert((await a.api.call("POST", `/me/friends/${c.no}/decline`)).ok, "a rechaza");
  const again = await c.api.call<{ state: string }>("POST", "/me/friends", { player_no: a.no });
  assert(again.ok && again.data.state === "pending" && !(await view(a)).incoming.some((r) => r.player_no === c.no), "rechazada: repetirla no molesta (y no se dice)");

  const exp = await a.api.call<{ friends: { friends: { player_no: number }[] } }>("GET", "/me/export");
  assert(exp.ok && exp.data.friends.friends.some((f) => f.player_no === b.no), "va en la exportación de sus datos");
  assert((await a.api.call("DELETE", `/me/friends/${b.no}`)).ok && (await view(b)).friends.length === 0, "quitar: los dos dejan de serlo");

  assert((await c.api.call("POST", "/me/friends", { player_no: b.no })).ok, "c pide a b");
  assert((await c.api.call("DELETE", "/me")).ok, "borrar la cuenta de c");
  assert(!(await view(b)).incoming.some((r) => r.player_no === c.no), "borrada la cuenta, sus peticiones también");
  await a.api.call("DELETE", "/me");
  await b.api.call("DELETE", "/me");
});

await scenario("localizar a alguien (LOCATE): dónde está alguien del mismo lugar aunque esté a más de 70 m (para ir a su lado); a quien no está, no; una vez por segundo; en el nexo, nada", async () => {
  const chunkId = "c_1_0";
  const a = await XenxoClient.connect({ baseUrl, chunkId, displayName: "conf-loc-a" });
  const b = await XenxoClient.connect({ baseUrl, chunkId, displayName: "conf-loc-b" });
  a.pose([-100, 1.6, -100], 0);
  for (let i = 0; i < 4; i++) {
    b.pose([90, 1.6, 90], 0);
    await sleep(250);
  }
  const target = b.welcome.session_id;
  const id1 = randomUUID();
  const got = a.next("LOCATED", (m) => m.payload.session_id === target, 3000);
  a.sendRaw(msg("LOCATE", { session_id: target }, { id: id1 }));
  const p = (await got).payload.p;
  assert(Math.abs(p[0] - 90) < 0.5 && Math.abs(p[2] - 90) < 0.5, `contesta con su sitio (${p.join(", ")})`);
  const id2 = randomUUID();
  const fast = a.next("ERROR", (m) => m.payload.ref === id2, 3000);
  a.sendRaw(msg("LOCATE", { session_id: target }, { id: id2 }));
  assert((await fast).payload.code === "rate_limited", "una vez por segundo");
  await sleep(1100);
  const id3 = randomUUID();
  const nobody = a.next("ERROR", (m) => m.payload.ref === id3, 3000);
  a.sendRaw(msg("LOCATE", { session_id: "nadie-aqui" }, { id: id3 }));
  assert((await nobody).payload.code === "not_found", "a quien no está en el lugar, no");
  a.close();
  b.close();
  const n = await XenxoClient.connect({ baseUrl, chunkId: PLACES.nexo, displayName: "conf-loc-n" });
  const id4 = randomUUID();
  const solo = n.next("ERROR", (m) => m.payload.ref === id4, 3000);
  n.sendRaw(msg("LOCATE", { session_id: "alguien" }, { id: id4 }));
  assert((await solo).payload.code === "forbidden", "en el nexo (se va a solas), no");
  n.close();
});

await scenario("La Trastorre (Vertical): la torre del sistema con lo que se mueve, bota, sopla y se cae; el marcador de altura cuenta lo que se sube desde el suelo y aguantando (ni de un salto, ni a una velocidad imposible, ni lo más alto de un bote), da su insignia, y nadie más puede poner esas piezas", async () => {
  const chunkId = "c_-1_1";
  const name = `conf torre ${randomUUID().slice(0, 6)}`;
  const api = new Api(baseUrl);
  await api.register(name);
  const u = await XenxoClient.connect({ baseUrl, chunkId, token: api.token });
  const all = u.snapshot.entities;
  const having = (k: string) => all.filter((e) => e.components[k] !== undefined);
  const tower = having("climb@1")[0];
  const spec = tower?.components["climb@1"] as { id: string; height: number; radius: number; stages: { y: number; grade: string; name: Record<string, string>; at?: number[] }[] } | undefined;
  assert(tower && spec && tower.owner === "system" && spec.id === "trastorre" && spec.height === 200, "la torre, del sistema y de 200 m");
  assert(spec.stages.length === 5 && spec.stages.every((x, i) => x.y === i * 40 && x.name.es && x.name.en && x.at?.length === 3), "cinco escenarios, con su nombre y dónde deja el montacargas");
  for (const k of ["colliders@1", "bounce@1", "wind@1", "mover@1", "zipline@1", "crumble@1"]) {
    const list = having(k);
    assert(list.length > 0 && list.every((e) => e.owner === "system"), `${k}: los hay, y son del sistema`);
  }
  const board = all.find((e) => { const b = e.components["scoreboard@1"] as { kind?: string; id?: string; period?: string } | undefined; return b?.kind === "height" && b.id === "trastorre" && b.period === "week"; });
  assert(board && all.some((e) => { const b = e.components["scoreboard@1"] as { kind?: string; id?: string } | undefined; return b?.kind === "race" && b.id === "trastorre"; }), "sus marcadores de la semana: altura y contrarreloj");
  assert(board.entity_id !== all.find((e) => (e.components["scoreboard@1"] as { kind?: string; id?: string } | undefined)?.kind === "race" && (e.components["scoreboard@1"] as { id?: string }).id === "trastorre")?.entity_id, "cada uno con su id");

  const [tx, , tz] = (tower.components["transform@1"] as { p: [number, number, number] }).p;
  const x = tx + 8, z = tz;
  let y = 0;
  /** Subir (o bajar) por el mismo sitio, a `v` m/s, mandando poses. */
  const go = async (to: number, v: number) => {
    const n = Math.max(1, Math.ceil(Math.abs(to - y) / (v * 0.2)));
    const from = y;
    for (let i = 1; i <= n; i++) {
      y = from + ((to - from) * i) / n;
      u.pose([x, y + 1.6, z]);
      await sleep(200);
    }
  };
  const hold = async (ms: number) => {
    for (let t = 0; t < ms; t += 250) {
      u.pose([x, y + 1.6, z]);
      await sleep(250);
    }
  };
  const mine = async () => {
    const r = await u.activity("SCORES_GET", board.entity_id);
    assert(r.type === "SCORES" && r.payload.kind === "height" && r.payload.period === "week", `el marcador de altura (${JSON.stringify(r.payload)})`);
    return r.payload.rows.find((q) => q.name === name)?.value ?? null;
  };
  await hold(500);
  // A una velocidad imposible (30 m/s, sin ser un salto): no cuenta.
  await go(60, 30);
  await hold(1500);
  await go(0, 25);
  await hold(500);
  assert((await mine()) === null, "a 30 m/s no se sube de verdad: no cuenta");
  // Subiendo como se sube: a 5 m/s. Un bote al final (6 m más, sin quedarse) no suma.
  await go(83, 5);
  await hold(1500);
  await go(89, 15);
  await go(83, 15);
  await go(0, 25);
  await hold(500);
  const first = await mine();
  assert(first !== null && first >= 82 && first <= 84, `cuenta lo que ha aguantado: 83 m (${first})`);
  // De un salto (el montacargas, un enlace) y subiendo desde ahí: no cuenta para el marcador.
  y = 120;
  await hold(1500);
  await go(126, 5);
  await hold(1500);
  await go(0, 25);
  await hold(500);
  assert((await mine()) === first, "de un salto, no");
  u.close();
  const got = await api.call<{ new: { id: string }[] }>("POST", "/me/badges/check");
  assert(got.ok && got.data.new.some((b) => b.id === "vertical_trastos"), `insignia «Entre trastos», por pasar de los 80 m (${JSON.stringify(got)})`);
  const exp = await api.call<{ activities: { chunk: string; daily_points: { board_key: string; points: number }[] }[] }>("GET", "/me/export");
  assert(exp.ok && exp.data.activities.some((a) => a.daily_points.some((d) => d.board_key === "system:trastorre" && d.points === first)), "y va en la exportación de sus datos");

  // Lo que mueve o empuja a la gente lo pone solo el lugar.
  if (!agentKey) return;
  const agent = await XenxoClient.connect({ baseUrl, agentKey });
  const base = { "transform@1": { p: [20, 1, 20], r: [0, 0, 0, 1], s: [1, 1, 1], parent: null }, "primitive@1": { shape: "box", size: [1, 1, 1], color: "#ffffff" } };
  for (const extra of [{ "bounce@1": { up: 12, half: [1, 1] } }, { "wind@1": { half: [1, 4, 1], v: [0, 12, 0] } }, { "mover@1": { kind: "line", to: [4, 0, 0], period: 4 } }, { "colliders@1": { boxes: [[0, 0, 0, 1, 1, 1, 0]] } }]) {
    const r = await agent.mutate({ op: "SPAWN", components: { ...base, ...extra } });
    assert(r.type === "ERROR" && r.payload.code === "forbidden", `${Object.keys(extra)[0]}: rechazado a quien no es el lugar (${JSON.stringify(r.payload)})`);
  }
  agent.close();
}, 90_000);

await scenario("juegos de pillar: los corros del sistema (pilla-pilla en Vertical, infección en Cero); en uno de prueba, quedarse en el corro forma la ronda (pasar por encima no), empieza a la hora del servidor, quien la lleva espera, el toque cuenta solo de cerca y sin devolución, quien sale de la zona se queda fuera, a quien llega se le cuenta lo que hay en juego y gana quien menos la llevó, con su punto en el marcador", async () => {
  // Los del sistema, con su corro (tag@1) y su marcador de puntos de la semana.
  for (const [chunkId, id, mode] of [["c_-1_1", "pilla", "tag"], ["c_-1_-1", "infeccion", "infection"]] as const) {
    const c = await XenxoClient.connect({ baseUrl, chunkId, displayName: "conf-tag-mira" });
    const lobby = c.snapshot.entities.find((e) => (e.components["tag@1"] as { id?: string } | undefined)?.id === id);
    assert(lobby && (lobby.components["tag@1"] as { mode: string }).mode === mode && lobby.owner === "system", `${id}: su corro del sistema`);
    assert(c.snapshot.entities.some((e) => { const b = e.components["scoreboard@1"] as { kind?: string; id?: string; period?: string } | undefined; return b?.kind === "points" && b.id === id && b.period === "week"; }), `${id}: su marcador de la semana`);
    c.close();
  }
  if (!adminKey) return console.log("    (sin XENXO_ADMIN_KEY: se omite la ronda de prueba: su corro lo pone la administración)");
  const chunkId = "c_1_0";
  const game = `t${randomUUID().slice(0, 6)}`;
  type P = [number, number, number];
  // En un sitio al azar de las afueras de Arcade (y se quita al acabar): con un corro de una prueba
  // anterior en el mismo sitio, quien se para ahí entraría en el de antes.
  const L: P = [-80 + Math.round(Math.random() * 12), 0, -66 + Math.round(Math.random() * 12)];
  const admin = await XenxoClient.connect({ baseUrl, chunkId, agentKey: adminKey });
  const put = async (p: number[], extra: Record<string, unknown>) => {
    const r = await admin.mutate({ op: "SPAWN", components: { "transform@1": { p, r: [0, 0, 0, 1], s: [1, 1, 1], parent: null }, ...extra } });
    assert(r.type === "ACK", `spawn: ${JSON.stringify(r.payload)}`);
    return (r.payload as { entity_id: string }).entity_id;
  };
  const lobby = await put(L, { "tag@1": { id: game, mode: "tag", radius: 3, area: { r: 20 }, seconds: 30 } });
  const board = await put([L[0] + 5, 2, L[2]], { "scoreboard@1": { kind: "points", id: game, period: "week" } });

  // Quien mira pasa por encima del corro corriendo: no entra.
  const w = await XenxoClient.connect({ baseUrl, chunkId, displayName: "conf-tag-pasa" });
  await walk(w, [L[0] - 9, 1.6, L[2]], [L[0] + 8, 1.6, L[2]], 8, 200);
  // Tres cuentas se quedan en el corro (y siguen mandando su pose, como un cliente de verdad).
  const names = [0, 1, 2].map((k) => `conf pilla ${k} ${randomUUID().slice(0, 4)}`);
  const players: XenxoClient[] = [];
  for (const n of names) {
    const api = new Api(baseUrl);
    await api.register(n);
    players.push(await XenxoClient.connect({ baseUrl, chunkId, token: api.token }));
  }
  const spot = new Map<XenxoClient, P>([[players[0]!, [L[0], 1.6, L[2]]], [players[1]!, [L[0] + 1.2, 1.6, L[2] + 0.8]], [players[2]!, [L[0] - 1, 1.6, L[2] - 1]]]);
  spot.set(w, [L[0] + 8, 1.6, L[2]]);
  let posing = true;
  const poser = (async () => {
    while (posing) {
      for (const [c, p] of spot) c.pose(p);
      await sleep(300);
    }
  })();
  const walkTo = async (c: XenxoClient, to: P, speed = 6) => {
    const from = spot.get(c)!;
    spot.delete(c);
    await walk(c, from, to, speed, 200);
    spot.set(c, to);
  };
  const ours = (m: { payload: { entity_id: string } }) => m.payload.entity_id === lobby;
  const sid = (c: XenxoClient) => c.welcome.session_id;
  const tryTag = (c: XenxoClient, to: string) => {
    const id = randomUUID();
    const reply = c.next("ERROR", (m) => m.payload.ref === id, 1500).then((m) => (m.payload.detail as { reason?: string } | undefined)?.reason ?? m.payload.code, () => null);
    c.sendRaw(msg("TAG", { to }, { id }));
    return reply;
  };
  try {
    const counting = (await w.next("TAG_ROUND", (m) => ours(m) && m.payload.state === "countdown" && m.payload.players.length === 3, 15_000)).payload;
    assert(counting.min === 2 && counting.mode === "tag" && counting.game === game && !counting.players.some((p) => p.session_id === sid(w)), "con los que se quedan empieza la cuenta atrás (quien solo pasó no entra)");
    assert((counting.go_at ?? 0) - counting.now >= 3000, "y da tiempo a verla");
    const run = (await w.next("TAG_ROUND", (m) => ours(m) && m.payload.state === "running", 30_000)).payload;
    // La hora del servidor, vista desde aquí (para esperar a que pase la ventaja).
    const offset = run.now - Date.now();
    const until = async (serverMs: number) => {
      while (Date.now() + offset < serverMs) await sleep(100);
    };
    const it0 = run.players.find((p) => p.role === "it");
    assert(run.players.length === 3 && run.players.filter((p) => p.role === "it").length === 1 && it0, "empieza: la lleva uno");
    assert((it0.ready_at ?? 0) - run.now >= 4000 && run.end_at === (run.go_at ?? 0) + 30_000, "que espera la ventaja; la ronda dura lo que dice su corro");
    const late = await XenxoClient.connect({ baseUrl, chunkId, displayName: "conf-tag-llega" });
    const told = await late.next("TAG_ROUND", (m) => ours(m) && m.payload.state === "running", 3000);
    assert(told.payload.round === run.round, "a quien llega se le cuenta la ronda en juego");
    late.close();
    const it = players.find((c) => sid(c) === it0.session_id)!;
    const [a, b] = players.filter((c) => c !== it);
    assert((await tryTag(it, sid(a!))) === "ready", "durante la ventaja no se pilla");
    // Los demás se dispersan; pasada la ventaja, de lejos no cuenta y de cerca sí.
    await Promise.all([walkTo(a!, [L[0], 1.6, L[2] + 8]), walkTo(b!, [L[0] - 8, 1.6, L[2]])]);
    await until((it0.ready_at ?? 0) + 300);
    assert((await tryTag(it, sid(a!))) === "far", "de lejos no se pilla");
    await walkTo(it, [L[0], 1.6, L[2] + 6.5]);
    const caught = w.next("TAG_ROUND", (m) => ours(m) && m.payload.tag?.to === sid(a!), 4000);
    assert((await tryTag(it, sid(a!))) === null, "de cerca, sí");
    const after = (await caught).payload;
    assert(after.tag!.from === sid(it) && after.players.find((p) => p.session_id === sid(a!))?.role === "it" && after.players.find((p) => p.session_id === sid(it))?.role === "runner", "la lleva el pillado");
    // Sin devolución: a quien se la acaba de pasar no se le pilla enseguida.
    await sleep(2300);
    assert((await tryTag(a!, sid(it))) === "immune", "sin devolución");
    // El tercero sale de la zona y no vuelve: se queda fuera.
    const out = w.next("TAG_ROUND", (m) => ours(m) && m.payload.players.some((p) => p.session_id === sid(b!) && p.role === "out"), 12_000);
    await walkTo(b!, [L[0] + 26, 1.6, L[2]], 8);
    await out;
    // Al acabar el tiempo gana quien menos la ha llevado (de los que siguen): quien empezó llevándola.
    const done = (await w.next("TAG_ROUND", (m) => ours(m) && m.payload.state === "done", 30_000)).payload;
    assert(done.end === "time" && done.winners?.length === 1 && done.winners[0] === sid(it), `gana quien menos la llevó (${JSON.stringify(done.players.map((p) => [p.role, p.it_ms]))})`);
    const itMs = (id: string) => done.players.find((p) => p.session_id === id)!.it_ms;
    assert(itMs(sid(it)) < itMs(sid(a!)) && itMs(sid(a!)) > 15_000, "cada uno con lo que la llevó");
    // Su punto, en el marcador de la semana.
    spot.set(it, [L[0] + 5, 1.6, L[2] + 2]);
    await sleep(400);
    const sc = await it.activity("SCORES_GET", board);
    const winner = names[players.indexOf(it)];
    assert(sc.type === "SCORES" && sc.payload.kind === "points" && sc.payload.rows.some((r) => r.name === winner && r.value >= 1), "y su punto en el marcador");
  } finally {
    posing = false;
    await poser;
    for (const c of [...players, w]) c.close();
    for (const id of [lobby, board]) await admin.mutate({ op: "DESPAWN", entity_id: id, base_rev: 1 }).catch(() => null);
    admin.close();
  }
}, 120_000);

await scenario("Ruta de las Azoteas (Vertical): parkour solo aquí (WELCOME.parkour); carrera con salida, 7 puntos y meta, 8 banderines en alto, sus marcadores, las farolas del Patio (sin pasarse de las luces del chunk), las Pilas con la escalera de la Gran Pila (choca con su malla), y los gestos pk_* (también las caídas) llegan a los demás", async () => {
  const chunkId = "c_-1_1";
  const a = await XenxoClient.connect({ baseUrl, chunkId, displayName: "conf-pk-a" });
  assert(a.welcome.parkour === true, "en Vertical, WELCOME.parkour");
  const sys = a.snapshot.entities.filter((e) => e.owner === "system");
  const cps = sys.filter((e) => (e.components["checkpoint@1"] as { race?: string } | undefined)?.race === "azoteas");
  const roles = (r: string) => cps.filter((e) => (e.components["checkpoint@1"] as { role: string }).role === r).length;
  assert(roles("start") === 1 && roles("finish") === 1 && roles("cp") === 7, `salida, 7 puntos y meta (${roles("start")}/${roles("cp")}/${roles("finish")})`);
  const flags = sys.filter((e) => (e.components["collectible@1"] as { set?: string } | undefined)?.set === "banderines");
  assert(flags.length === 8, `ocho banderines (${flags.length})`);
  // Todos en alto: desde el suelo no se alcanzan (hay que subir).
  assert(flags.every((e) => (e.components["transform@1"] as { p: number[] }).p[1]! >= 3.5), "los banderines van en alto");
  const boards = sys.filter((e) => e.components["scoreboard@1"]).map((e) => (e.components["scoreboard@1"] as { id: string }).id);
  assert(boards.includes("azoteas") && boards.includes("banderines"), "marcador de la ruta y de los banderines");
  // Las farolas del Patio encienden su luz de noche; con las del distrito, sin pasar del tope del chunk.
  const lights = sys.filter((e) => e.components["light@1"]);
  const night = lights.filter((e) => (e.components["light@1"] as { when?: string }).when === "night");
  assert(night.length >= 4 && lights.length <= BUDGETS.maxLightsPerChunk, `farolas de noche y luces del chunk (${night.length}/${lights.length} de ${BUDGETS.maxLightsPerChunk})`);
  // Las Pilas: dos modelos de atrezo y la escalera de la Gran Pila, que choca con su malla (el cliente
  // solo la usa si su nivel ligero no pasa de 20 000 triángulos: MAX_COLLISION_TRIS en la web).
  const props = sys.filter((e) => e.entity_id.startsWith("vertical_prop_") && e.components["mesh@1"]);
  const meshCol = props.filter((e) => (e.components["collider@1"] as { from_mesh?: boolean } | undefined)?.from_mesh);
  const lightest = (e: (typeof props)[number]) => (e.components["mesh@1"] as { lods: { tris: number }[] }).lods.at(-1)!.tris;
  assert(props.length >= 3 && meshCol.length === 1 && lightest(meshCol[0]!) <= 20_000, `las Pilas y la escalera de la Gran Pila (${props.length} modelos; la escalera, ${meshCol[0] ? lightest(meshCol[0]) : "—"} triángulos)`);
  // Lo que hace el parkour viaja en la pose, como cualquier gesto.
  const b = await XenxoClient.connect({ baseUrl, chunkId, displayName: "conf-pk-b" });
  b.pose([30, 1.6, 30], 0);
  await sleep(300);
  for (const emote of ["pk_wallrun_l", "pk_hang", "pk_roll", "pk_fall", "pk_crash"]) {
    await sleep(150);
    const seen = b.next("POSES", (m) => m.payload.poses.some((p) => p.session_id === a.welcome.session_id && p.emote === emote), 3000);
    a.pose([31, 1.6, 31], 0, emote);
    await seen;
  }
  a.close();
  b.close();
  // En los demás lugares, no (ni en el nexo ni en la plaza ni en otro distrito).
  for (const id of [PLACES.nexo, PLACES.plaza, "c_1_0"]) {
    const c = await XenxoClient.connect({ baseUrl, chunkId: id });
    assert(!c.welcome.parkour, `en ${id} no hay parkour`);
    c.close();
  }
});

await scenario("Niveles de Vertical: seis carreras (dos fáciles, dos medias y dos para tryhards) con su salida, sus puntos en los tejados, su meta, su cartel y su marcador de la semana; seis retos escondidos con su marcador; y el nivel 6 y los retos, hechos de verdad, dan sus insignias (y «Primeros pasos») y un cofre (un arma al azar que pasa a la cuenta, se usa en Distrito Cero y sale en la exportación)", async () => {
  const chunkId = "c_-1_1";
  const api = new Api(baseUrl);
  await api.register(`conf niveles ${randomUUID().slice(0, 6)}`);
  const u = await XenxoClient.connect({ baseUrl, chunkId, token: api.token });
  const sys = u.snapshot.entities.filter((e) => e.owner === "system");
  type E = (typeof sys)[number];
  const pos = (e: E) => (e.components["transform@1"] as { p: [number, number, number] }).p;
  const cpOf = (e: E) => e.components["checkpoint@1"] as { race: string; role: string; order: number } | undefined;
  const boards = sys.flatMap((e) => {
    const b = e.components["scoreboard@1"] as { kind: string; id: string; period?: string } | undefined;
    return b ? [b] : [];
  });
  const texts = sys.map((e) => (e.components["label@1"] as { i18n?: Record<string, string> } | undefined)?.i18n);
  const grades: Record<string, number> = {};
  for (let n = 1; n <= 6; n++) {
    const id = `nivel${n}`;
    const pts = sys.filter((e) => cpOf(e)?.race === id);
    const roles = (r: string) => pts.filter((e) => cpOf(e)!.role === r).length;
    assert(roles("start") === 1 && roles("finish") === 1 && roles("cp") >= 3, `${id}: salida, puntos y meta (${roles("start")}/${roles("cp")}/${roles("finish")})`);
    // Los puntos van en alto (en los tejados): desde la calle no se pasa por ninguno.
    assert(pts.filter((e) => cpOf(e)!.role !== "start").every((e) => pos(e)[1] >= 2.5), `${id}: sus puntos y su meta, en los tejados`);
    assert(boards.some((b) => b.kind === "race" && b.id === id && b.period === "week"), `${id}: su marcador de la semana`);
    const sign = texts.find((t) => t?.es?.startsWith(`NIVEL ${n} · `) && t.es.includes("\n") && t.en?.startsWith(`LEVEL ${n} · `));
    assert(!!sign, `${id}: su cartel, en ES y EN`);
    const g = sign!.es!.split("\n")[0]!.split(" · ")[1]!;
    grades[g] = (grades[g] ?? 0) + 1;
  }
  assert(grades["FÁCIL"] === 2 && grades["MEDIO"] === 2 && grades["TRYHARD"] === 2, `dos fáciles, dos medios y dos tryhard (${JSON.stringify(grades)})`);
  // Todos los rótulos del lugar valen como label@1 (uno que no, por ejemplo de más de 140 letras, el
  // cliente no lo dibuja).
  const bad = sys.filter((e) => e.components["label@1"] && !LabelV1.safeParse(e.components["label@1"]).success).map((e) => e.entity_id);
  assert(bad.length === 0, `rótulos que no valen como label@1: ${bad.join(", ")}`);
  const retos = sys.filter((e) => (e.components["collectible@1"] as { set?: string } | undefined)?.set === "retos");
  const note = (e: E) => (e.components["collectible@1"] as { note?: Record<string, string> }).note;
  assert(retos.length === 6 && retos.every((e) => note(e)?.es && note(e)?.en), `seis retos, cada uno con su texto en ES y EN (${retos.length})`);
  assert(boards.some((b) => b.kind === "hunt" && b.id === "retos"), "con su marcador");

  // El nivel 6, de verdad: del mirador a lo alto de la pila del oeste, por sus puntos y a un ritmo
  // posible (las poses, cada 200 ms, sin subir ni bajar de golpe más de lo que se puede).
  const head = (p: [number, number, number]): [number, number, number] => [p[0], p[1] + 1.6, p[2]];
  const point = (role: string, order = 0) => sys.find((e) => cpOf(e)?.race === "nivel6" && cpOf(e)!.role === role && (role !== "cp" || cpOf(e)!.order === order))!;
  let here = head(pos(point("start")));
  u.pose(here);
  await sleep(260);
  const go = async (to: [number, number, number], speed: number) => {
    const d = Math.hypot(to[0] - here[0], to[2] - here[2]);
    const n = Math.max(1, Math.ceil(d / (speed * 0.2)), Math.ceil(Math.abs(to[1] - here[1]) / 5));
    for (let i = 1; i <= n; i++) {
      const k = i / n;
      u.pose([here[0] + (to[0] - here[0]) * k, here[1] + (to[1] - here[1]) * k, here[2] + (to[2] - here[2]) * k]);
      await sleep(200);
    }
    here = to;
  };
  const s = await u.activity("CHECKPOINT", point("start").entity_id);
  assert(s.type === "RACE" && s.payload.state === "start" && s.payload.total === 3, `la salida del nivel 6, en el mirador (${JSON.stringify(s.payload)})`);
  for (let k = 1; k <= 3; k++) {
    await go(head(pos(point("cp", k))), 6);
    const r = await u.activity("CHECKPOINT", point("cp", k).entity_id);
    assert(r.type === "RACE" && r.payload.state === "cp", `nivel 6, punto ${k} (${JSON.stringify(r.payload)})`);
  }
  await go(head(pos(point("finish"))), 6);
  const done = await u.activity("CHECKPOINT", point("finish").entity_id);
  assert(done.type === "RACE" && done.payload.state === "finish" && (done.payload.ms ?? 0) > 0, `nivel 6: meta con su tiempo (${JSON.stringify(done.payload)})`);
  // El cofre: un arma al azar (de las que se ganan: no la pipa), nueva para esta cuenta.
  const loot = done.type === "RACE" ? done.payload.loot : undefined;
  assert(!!loot && isWeaponId(loot.weapon) && loot.weapon !== "pipa" && loot.fresh, `nivel 6: su cofre (${JSON.stringify(loot)})`);
  // Los seis retos, uno tras otro.
  let last: { complete?: boolean } = {};
  for (const r of retos) {
    await go([pos(r)[0], pos(r)[1] + 1, pos(r)[2]], 30);
    const c = await u.activity("COLLECT", r.entity_id);
    assert(c.type === "COLLECTED", `el reto ${r.entity_id} (${JSON.stringify(c.payload)})`);
    last = c.payload;
  }
  assert(last.complete === true, "los seis retos completan la búsqueda");
  u.close();
  const got = await api.call<{ new: { id: string }[] }>("POST", "/me/badges/check");
  const ids = got.ok ? got.data.new.map((b) => b.id) : [];
  assert(ids.includes("vertical_salto") && ids.includes("vertical_retos"), `insignias «Salto de fe» y «Tryhard» (${JSON.stringify(got)})`);
  // Algo encontrado y una carrera terminada (aquí, en el mismo distrito): primeros pasos, también.
  assert(ids.includes("primeros_pasos"), `y «Primeros pasos» (${JSON.stringify(ids)})`);
  // El arma pasa a la cuenta (lo comprueba el servidor con el distrito) y la sesión nueva la lleva.
  const armed = await api.call<{ weapons: string[]; new: string[]; token?: string; principal?: { w?: string[] } }>("POST", "/me/weapons/check");
  assert(armed.ok && armed.data.new.includes(loot!.weapon) && armed.data.weapons.includes(loot!.weapon) && !!armed.data.token && !!armed.data.principal?.w?.includes(loot!.weapon), `el arma, a la cuenta (${JSON.stringify(armed)})`);
  api.token = armed.data.token!;
  const again = await api.call<{ new: string[] }>("POST", "/me/weapons/check");
  assert(again.ok && again.data.new.length === 0, "comprobar otra vez no da nada nuevo");
  const zero = await XenxoClient.connect({ baseUrl, chunkId: "c_-1_-1", token: api.token });
  const usable = zero.welcome.weapons ?? [];
  assert(usable.includes("pipa") && usable.includes(loot!.weapon) && usable.every((w) => (WEAPON_IDS as readonly string[]).includes(w)), `en Distrito Cero, la pipa y la suya (${JSON.stringify(usable)})`);
  zero.close();
  const ex = await api.call<{ user: { weapons?: string }; activities: { chunk: string; loot?: { weapon: string }[] }[] }>("GET", "/me/export");
  assert(ex.ok && ex.data.user.weapons?.split(",").includes(loot!.weapon) && ex.data.activities.some((a) => a.loot?.some((l) => l.weapon === loot!.weapon)), "el inventario y el cofre, en la exportación");
}, 90_000);

await scenario("Plaza tablero (Píxel): el servidor enciende una figura, cuenta lo que se pisa con las poses y da un punto del día", async () => {
  const chunkId = "c_-1_0";
  const api = new Api(baseUrl);
  const name = `conf tablero ${randomUUID().slice(0, 6)}`;
  await api.register(name);
  const u = await XenxoClient.connect({ baseUrl, chunkId, token: api.token });
  const board = u.snapshot.entities.find((e) => e.components["tiles@1"]);
  assert(!!board, "la plaza tiene su tablero (tiles@1)");
  const tb = board!.components["tiles@1"] as { cols: number; rows: number; size: number };
  const [bx, , bz] = (board!.components["transform@1"] as { p: [number, number, number] }).p;
  const center = (i: number): [number, number, number] => {
    const c = i % tb.cols, r = Math.floor(i / tb.cols);
    return [bx - (tb.cols * tb.size) / 2 + (c + 0.5) * tb.size, 1.6, bz - (tb.rows * tb.size) / 2 + (r + 0.5) * tb.size];
  };
  const show = u.next("TILES", (m) => m.payload.state === "show", 8000);
  u.pose([bx + 0.1, 1.6, bz + 0.1]);
  const round = await show;
  assert(round.payload.lit.length > 0 && round.payload.done.length <= round.payload.lit.length, `ronda con su figura (${round.payload.lit.length} baldosas)`);
  const won = u.next("TILES", (m) => m.payload.state === "won", 60_000);
  // De baldosa en baldosa, por la más cercana y andando (una pose que llega de un salto no pisa).
  let here: [number, number, number] = [bx + 0.1, 1.6, bz + 0.1];
  const left = [...round.payload.lit];
  while (left.length) {
    left.sort((a, b) => Math.hypot(center(a)[0] - here[0], center(a)[2] - here[2]) - Math.hypot(center(b)[0] - here[0], center(b)[2] - here[2]));
    const next = center(left.shift()!);
    await walk(u, here, next, 30, 150);
    here = next;
  }
  await won;
  const sb = u.snapshot.entities.find((e) => (e.components["scoreboard@1"] as { kind?: string } | undefined)?.kind === "points");
  assert(!!sb, "marcador de puntos del día");
  const scores = await u.activity("SCORES_GET", sb!.entity_id);
  assert(scores.type === "SCORES" && scores.payload.kind === "points" && (scores.payload.rows.some((r) => r.name === name && r.value >= 1) || scores.payload.rows.length === 10), "la cuenta suma su punto de hoy (o el marcador ya está lleno de hoy)");
  u.close();
  const exp = await api.call<{ activities: { daily_points?: unknown[] }[] }>("GET", "/me/export");
  assert(exp.ok && exp.data.activities.some((x) => (x.daily_points ?? []).length > 0), "la exportación incluye los puntos");
}, 30_000);

await scenario("zona de pruebas (Taller): cualquier cuenta construye piezas básicas dentro, con tope; fuera o con modelos, no", async () => {
  const chunkId = "c_0_-1";
  const api = new Api(baseUrl);
  await api.register(`conf sandbox ${randomUUID().slice(0, 6)}`);
  const u = await XenxoClient.connect({ baseUrl, chunkId, token: api.token });
  const T = (p: [number, number, number]) => ({ p, r: [0, 0, 0, 1], s: [1, 1, 1], parent: null });
  const piece = (p: [number, number, number]) => ({ "transform@1": T(p), "primitive@1": { shape: "box", size: [1, 1, 1], color: "#ff4fd8" }, "collider@1": { shape: "box", half_extents: [0.5, 0.5, 0.5], trigger: false } });
  const ok = await u.mutate({ op: "SPAWN", components: piece([30, 0.5, 68]) });
  assert(ok.type === "ACK", `una caja dentro de la zona (${JSON.stringify(ok.payload)})`);
  const out = await u.mutate({ op: "SPAWN", components: piece([30, 0.5, 40]) });
  assert(out.type === "ERROR" && out.payload.code === "forbidden", "fuera de la zona, no");
  const model = await u.mutate({ op: "SPAWN", components: { "transform@1": T([32, 0, 70]), "portal@1": { to: { kind: "chunk", chunk_id: "c_0_0" } } } });
  assert(model.type === "ERROR", "un portal en la zona, no");
  const guest = await XenxoClient.connect({ baseUrl, chunkId });
  const g = await guest.mutate({ op: "SPAWN", components: piece([31, 0.5, 70]) });
  assert(g.type === "ERROR" && g.payload.code === "forbidden", "un invitado no construye");
  const steal = await guest.mutate({ op: "DESPAWN", entity_id: (ok as { payload: { entity_id: string } }).payload.entity_id, base_rev: 1 });
  assert(steal.type === "ERROR", "nadie borra lo de otro");
  guest.close();
  const del = await u.mutate({ op: "DESPAWN", entity_id: (ok as { payload: { entity_id: string } }).payload.entity_id, base_rev: 1 });
  assert(del.type === "ACK", "lo suyo sí lo borra");
  u.close();
});

await scenario("zona de pruebas: lo que se sale (escala negativa o enorme, colisionador más grande que la pieza, cartel larguísimo) se rechaza", async () => {
  const chunkId = "c_0_-1";
  const api = new Api(baseUrl);
  await api.register(`conf sandbox ${randomUUID().slice(0, 6)}`);
  const u = await XenxoClient.connect({ baseUrl, chunkId, token: api.token });
  const box = { shape: "box", size: [1, 1, 1], color: "#ff4fd8" };
  const tries: [string, Record<string, unknown>][] = [
    ["escala negativa", { "transform@1": { p: [32, 0.5, 69], s: [-2000, 1, -2000] }, "primitive@1": box }],
    ["escala enorme", { "transform@1": { p: [32, 0.5, 69], s: [50, 1, 1] }, "primitive@1": box }],
    ["colisionador gigante", { "transform@1": { p: [32, 0.5, 69] }, "primitive@1": box, "collider@1": { shape: "box", half_extents: [500, 50, 500] } }],
    ["cartel que se sale", { "transform@1": { p: [32, 2, 69] }, "label@1": { text: "x".repeat(120), size: 4 } }],
    ["giro que escala", { "transform@1": { p: [32, 0.5, 69], r: [0, 0, 0, 0] }, "primitive@1": box }],
  ];
  for (const [why, components] of tries) {
    const r = await u.mutate({ op: "SPAWN", components });
    assert(r.type === "ERROR", `${why}: debería rechazarse (${JSON.stringify(r.payload)})`);
  }
  // Lo normal sigue entrando (y un giro sin normalizar se guarda normalizado).
  const ok = await u.mutate({ op: "SPAWN", components: { "transform@1": { p: [32, 0.5, 69], r: [0, 2, 0, 2] }, "primitive@1": box } });
  assert(ok.type === "ACK", `una caja normal dentro (${JSON.stringify(ok.payload)})`);
  await u.mutate({ op: "DESPAWN", entity_id: ok.payload.entity_id, base_rev: 1 });
  u.close();
});

await scenario("ids reservados: un cliente no puede elegir los del sistema (máquinas, portales, semilla del lugar)", async () => {
  const api = new Api(baseUrl);
  await api.register(`conf ids ${randomUUID().slice(0, 6)}`);
  const u = await XenxoClient.connect({ baseUrl, chunkId: "c_0_-1", token: api.token });
  const piece = { "transform@1": { p: [30, 0.5, 68] }, "primitive@1": { shape: "box", size: [1, 1, 1], color: "#ff4fd8" } };
  for (const id of ["cabinet_4", "billboard_9", "standm_abcdef", "Stand_abcdef", "taller_mio_1", "nexo_puerta"]) {
    const r = await u.mutate({ op: "SPAWN", entity_id: id, components: piece });
    assert(r.type === "ERROR" && r.payload.code === "forbidden", `«${id}» está reservado (${JSON.stringify(r.payload)})`);
  }
  const mine = await u.mutate({ op: "SPAWN", entity_id: `mio_${randomUUID().slice(0, 8)}`, components: piece });
  assert(mine.type === "ACK", "un id cualquiera sí");
  await u.mutate({ op: "DESPAWN", entity_id: mine.payload.entity_id, base_rev: 1 });
  u.close();
});

await scenario("HELLO una sola vez: el segundo da bad_message y no vuelve a mandar el SNAPSHOT", async () => {
  const c = await XenxoClient.connect({ baseUrl, displayName: "conf-hello" });
  const err = c.next("ERROR", (m) => m.payload.code === "bad_message", 3000);
  c.sendRaw(msg("HELLO", { client_type: "headless", capabilities: { xr: false, hand_tracking: false, haptics: false, lod: "low" } }));
  await err;
  await sleep(400);
  assert(!c.received.some((m) => m.type === "SNAPSHOT" || m.type === "WELCOME"), "un segundo HELLO no repite WELCOME ni SNAPSHOT");
  c.close();
});

await scenario("inundación: quien manda mensajes sin parar se queda sin conexión (4008)", async () => {
  const c = await XenxoClient.connect({ baseUrl, displayName: "conf-flood" });
  for (let i = 0; i < 400; i++) c.sendRaw(msg("PING", { t: i }));
  for (let i = 0; i < 20 && !c.closed; i++) await sleep(100);
  assert(c.closed, "la conexión debería cerrarse");
  // Otra conexión normal sigue entrando.
  const ok = await XenxoClient.connect({ baseUrl });
  ok.close();
});

await scenario("saltos: quien aparece de golpe junto a un objeto no lo recoge; andando, sí", async () => {
  const chunkId = "c_-1_-1";
  const api = new Api(baseUrl);
  await api.register(`conf salto ${randomUUID().slice(0, 6)}`);
  const u = await XenxoClient.connect({ baseUrl, chunkId, token: api.token });
  const frag = u.snapshot.entities.find((e) => (e.components["collectible@1"] as { set?: string } | undefined)?.set === "rastro" && (e.components["transform@1"] as { p: number[] }).p[1]! < 2)!;
  const fp = (frag.components["transform@1"] as { p: [number, number, number] }).p;
  const start: [number, number, number] = [fp[0], 1.6, fp[2] - 60];
  u.pose(start); // la llegada
  await sleep(260);
  u.pose([fp[0], 1.6, fp[2]]); // 60 m de golpe
  await sleep(260);
  const r = await u.activity("COLLECT", frag.entity_id);
  assert(r.type === "ERROR" && r.payload.code === "forbidden" && (r.payload.detail as { reason?: string } | undefined)?.reason === "jump", `tras un salto no se recoge (${JSON.stringify(r.payload)})`);
  u.close();
  // Otra conexión (otra llegada) que se acerca andando, sí.
  const v = await XenxoClient.connect({ baseUrl, chunkId, token: api.token });
  v.pose(start);
  await sleep(260);
  await walk(v, start, [fp[0], 1.6, fp[2]], 25);
  const ok = await v.activity("COLLECT", frag.entity_id);
  assert(ok.type === "COLLECTED", `andando, sí (${JSON.stringify(ok.payload)})`);
  v.close();
});

if (process.env.XENXO_SLOW && agentKey) {
  await scenario("hibernación: tras un rato sin mensajes el chunk sigue sabiendo quién es (SNAPSHOT válido, nexo en solitario)", async () => {
    const api = new Api(baseUrl);
    await api.register(`conf hib ${randomUUID().slice(0, 6)}`);
    const agent = await XenxoClient.connect({ baseUrl, agentKey });
    const solo = await XenxoClient.connect({ baseUrl, chunkId: PLACES.nexo, token: api.token });
    await sleep(75_000); // en local, workerd saca de memoria el objeto que no recibe nada
    const r = await agent.mutate({ op: "SPAWN", components: { "transform@1": { p: [12, 0.5, 12] }, "primitive@1": { shape: "box", size: [1, 1, 1], color: "#ffffff" } } });
    assert(r.type === "ACK", `SPAWN tras hibernar (${JSON.stringify(r.payload)})`);
    const said = await solo.chat("hola tras hibernar");
    assert(said.type === "ERROR" && said.payload.code === "forbidden", "el nexo sigue en solitario tras hibernar");
    // Si la entidad nueva saliera sin chunk_id, el SNAPSHOT no pasaría el esquema y connect() fallaría.
    const g = await XenxoClient.connect({ baseUrl });
    assert(g.snapshot.entities.some((e) => e.entity_id === r.payload.entity_id && e.chunk_id === "c_0_0"), "la entidad nueva va con su chunk_id");
    g.close();
    await agent.mutate({ op: "DESPAWN", entity_id: r.payload.entity_id, base_rev: 1 });
    agent.close();
    solo.close();
  }, 120_000);
}

await scenario("distrito grande: WELCOME.walk de 256 m y cada uno recibe solo las poses de quien tiene cerca", async () => {
  const chunkId = "c_0_-1";
  const a = await XenxoClient.connect({ baseUrl, chunkId, displayName: "conf-lejos-a" });
  const b = await XenxoClient.connect({ baseUrl, chunkId, displayName: "conf-lejos-b" });
  const c = await XenxoClient.connect({ baseUrl, chunkId, displayName: "conf-cerca-c" });
  const walk = a.welcome.walk;
  assert(!!walk && walk[1] - walk[0] >= 256 && !a.welcome.solo, "un distrito dice hasta dónde se camina (más que su chunk) y no es en solitario");
  // b y c mandan su pose primero (el servidor sabe dónde están); luego a, junto a c y lejos de b.
  b.pose([140, 1.6, 140], 0);
  c.pose([-70, 1.6, -70], 0);
  await new Promise((r) => setTimeout(r, 400));
  const seenByC = c.next("POSES", (m) => m.payload.poses.some((p) => p.session_id === a.welcome.session_id), 3000);
  for (let i = 0; i < 4; i++) {
    a.pose([-75, 1.6, -75], 0);
    await new Promise((r) => setTimeout(r, 220));
  }
  await seenByC;
  assert(!b.received.some((m) => m.type === "POSES" && m.payload.poses.some((p) => p.session_id === a.welcome.session_id)), "quien está a 300 m no recibe la pose");
  a.close();
  b.close();
  c.close();
});

await scenario("pase: /chunk/<id>/ticket dice dónde conectar (aquí con el mismo token, o fuera con un pase firmado)", async () => {
  const g = await fetch(new URL("/auth/guest", baseUrl), { method: "POST" });
  const token = ((await g.json()) as { token: string }).token;
  assert((await fetch(new URL("/chunk/c_0_-1/ticket", baseUrl), { method: "POST" })).status === 401, "sin token no hay pase");
  const ds = ((await (await fetch(new URL("/districts", baseUrl))).json()) as { districts: { chunk_id: string; remote?: boolean; soon?: boolean }[] }).districts;
  for (const d of ds) {
    const r = await fetch(new URL(`/chunk/${d.chunk_id}/ticket`, baseUrl), { method: "POST", headers: { Authorization: `Bearer ${token}` } });
    if (d.soon) {
      assert(r.status === 403, `a un distrito «próximamente» no se da pase (${d.chunk_id})`);
      continue;
    }
    assert(r.ok, `pase para ${d.chunk_id}`);
    const t = (await r.json()) as { url: string; remote: boolean };
    assert(t.remote === !!d.remote, `remote coincide con /districts en ${d.chunk_id}`);
    assert(t.remote ? t.url.includes("ticket=") && !t.url.includes(token) : t.url.includes(`token=`), `la URL lleva pase si es de fuera y nunca el token fuera (${d.chunk_id})`);
    const c = await XenxoClient.connect({ baseUrl, chunkId: d.chunk_id, token });
    assert(c.welcome.chunk_id === d.chunk_id, `se entra en ${d.chunk_id} por su pase`);
    c.close();
  }
});

await scenario("nodos: el registro lo gestiona solo el fundador; un nodo que no responde no recibe distritos (y con XENXO_NODE_URL, un traslado de ida y vuelta)", async () => {
  const key0 = await fetch(new URL("/nodes/key", baseUrl));
  assert(key0.status === 200 || key0.status === 404, "/nodes/key: la clave pública, o 404 si aún no hay ningún nodo");
  const someone = new Api(baseUrl);
  await someone.register(`conf ${randomUUID().slice(0, 6)}`);
  const nope = await someone.call("POST", "/mod/nodes", { id: "intruso", name: "Intruso", url: "https://example.com" });
  assert(!nope.ok && nope.status === 403, "una cuenta cualquiera no da de alta nodos");
  if (!adminKey) return console.log("    (sin XENXO_ADMIN_KEY: se omite el resto)");
  const admin = new Api(baseUrl);
  await admin.agentToken(adminKey);
  const bad = await admin.call("POST", "/mod/nodes", { id: "mal-url", name: "Mal", url: "ftp://example.com" });
  assert(!bad.ok && bad.status === 400, "una dirección que no es https se rechaza");
  const ghostId = `fantasma-${randomUUID().slice(0, 6)}`;
  const ghost = await admin.call<{ alive: boolean }>("POST", "/mod/nodes", { id: ghostId, name: "Fantasma", url: "http://127.0.0.1:9" });
  assert(ghost.ok && ghost.data.alive === false, "se puede dar de alta, pero consta que no responde");
  const key = await fetch(new URL("/nodes/key", baseUrl));
  assert(key.ok, "con un nodo dado de alta ya hay clave de firma");
  const pub = (await key.json()) as { kty: string; x: string; d?: string };
  assert(pub.kty === "OKP" && !!pub.x && pub.d === undefined, "la clave que se reparte es solo la pública");
  const mv = await admin.call("POST", "/mod/chunks/c_-1_0/move", { to: ghostId });
  assert(!mv.ok && mv.status === 502, "a un nodo que no responde no se lleva ningún distrito");
  const plaza = await admin.call("POST", "/mod/chunks/c_0_0/move", { to: ghostId });
  assert(!plaza.ok && plaza.status === 400, "la plaza no va a ningún nodo");
  assert((await admin.call("DELETE", `/mod/nodes/${ghostId}`)).ok, "un nodo sin distritos se quita");

  const nodeUrl = process.env.XENXO_NODE_URL;
  const nodeId = process.env.XENXO_NODE_ID;
  if (!nodeUrl || !nodeId) return console.log("    (sin XENXO_NODE_URL y XENXO_NODE_ID: se omite el traslado)");
  await admin.call("DELETE", `/mod/nodes/${nodeId}`);
  const add = await admin.call<{ alive: boolean }>("POST", "/mod/nodes", { id: nodeId, name: "Nodo de prueba", url: nodeUrl });
  assert(add.ok && add.data.alive, "el nodo de prueba responde con su id");
  const go = await admin.call("POST", "/mod/chunks/c_-1_0/move", { to: nodeId });
  assert(go.ok, `traslado al nodo: ${!go.ok ? go.message : ""}`);
  const ds = ((await (await fetch(new URL("/districts", baseUrl))).json()) as { districts: { chunk_id: string; remote?: boolean; host?: string }[] }).districts;
  const v = ds.find((d) => d.chunk_id === "c_-1_0");
  assert(v?.remote && v.host === "Nodo de prueba", "/districts dice que vive en el nodo y quién lo aloja");
  const guest = ((await (await fetch(new URL("/auth/guest", baseUrl), { method: "POST" })).json()) as { token: string }).token;
  const t = (await (await fetch(new URL("/chunk/c_-1_0/ticket", baseUrl), { method: "POST", headers: { Authorization: `Bearer ${guest}` } })).json()) as { url: string; remote: boolean };
  assert(t.remote && t.url.startsWith(nodeUrl.replace(/^http/, "ws")) && !t.url.includes(guest), "el pase lleva al nodo y nunca el token de sesión");
  const c = await XenxoClient.connect({ baseUrl, chunkId: "c_-1_0", token: guest });
  assert(c.welcome.chunk_id === "c_-1_0", "se entra en el distrito del nodo");
  c.close();
  const check = await admin.call<{ checked: number }>("POST", "/mod/nodes/check", {});
  assert(check.ok && check.data.checked >= 1, "la ronda de comprobación ve el nodo");
  const list = await admin.call<{ hosts: { chunk_id: string; snapshot_at: number | null }[] }>("GET", "/mod/nodes");
  assert(list.ok && list.data.hosts.find((x) => x.chunk_id === "c_-1_0")?.snapshot_at, "hay copia del distrito en Cloudflare");
  const busy = await admin.call("DELETE", `/mod/nodes/${nodeId}`);
  assert(!busy.ok && busy.status === 409, "un nodo con distritos no se puede quitar");
  const back = await admin.call("POST", "/mod/chunks/c_-1_0/move", { to: "cloudflare" });
  assert(back.ok, "vuelta a Cloudflare");
  assert((await admin.call("DELETE", `/mod/nodes/${nodeId}`)).ok, "y ya se puede quitar");
}, 40_000);

await scenario("nexo en solitario: nadie ve a nadie, no hay poses ni chat; en la plaza, sí", async () => {
  const api = new Api(baseUrl);
  await api.register(`conf ${randomUUID().slice(0, 6)}`);
  const a = await XenxoClient.connect({ baseUrl, chunkId: PLACES.nexo, token: api.token });
  const b = await XenxoClient.connect({ baseUrl, chunkId: PLACES.nexo, displayName: "conf-solo-b" });
  assert(b.snapshot.peers.length === 0 && b.snapshot.poses.length === 0 && (b.snapshot.chat ?? []).length === 0, "en el nexo el SNAPSHOT no trae gente, poses ni chat");
  let leaked = false;
  b.onMessage((m) => {
    if (m.type === "PEER_JOIN" || m.type === "POSES" || m.type === "PEER_LEAVE" || m.type === "CHAT_MSG") leaked = true;
  });
  a.pose([32, 1.6, 40]);
  const said = await a.chat("hola nexo");
  assert(said.type === "ERROR" && said.payload.code === "forbidden", "en el nexo no hay chat");
  const late = await XenxoClient.connect({ baseUrl, chunkId: PLACES.nexo, displayName: "conf-solo-c" });
  late.close();
  await new Promise((r) => setTimeout(r, 400));
  assert(!leaked, "en el nexo no llega nada de los demás");
  a.close();
  b.close();
  const p = await XenxoClient.connect({ baseUrl });
  assert(!p.welcome.solo && !p.welcome.walk, "la plaza es compartida");
  p.close();
});

await scenario("portada: solo imágenes de verdad y con medidas razonables", async () => {
  const api = new Api(baseUrl);
  await api.register(`conf ${randomUUID().slice(0, 6)}`);
  const ok = await api.upload(makeCoverPng(), "cover");
  assert(ok.ok && ok.data.format === "image", `la portada PNG debería aceptarse: ${JSON.stringify(ok)}`);
  const served = await fetch(new URL(`/assets/${ok.data.hash.slice(7)}`, baseUrl));
  assert(served.ok && served.headers.get("Content-Type") === "image/png", `se sirve con su tipo real, no ${served.headers.get("Content-Type")}`);
  const glb = await api.upload(await makeBoxGlb(), "cover");
  assert(!glb.ok && glb.error === "bad_image", "un GLB no es una portada");
  const tiny = await api.upload(makeCoverPng(40, 20), "cover");
  assert(!tiny.ok && tiny.error === "bad_image", "una portada diminuta se rechaza");
});

await scenario("proyecto: exige portada, monumento, distrito y parcela libre; su portal va a la parcela y al escaparate del nexo", async () => {
  const api = new Api(baseUrl);
  await api.register(`conf ${randomUUID().slice(0, 6)}`);
  const parcel = await freeParcel("taller");
  const base = { title: "Proyecto de prueba", summary: "Creado por el banco de conformidad", url: "https://github.com/xenxo-dev/xenxo-world", district: "taller", parcel };
  const noCover = await api.call("POST", "/projects", base);
  assert(!noCover.ok && noCover.error === "cover_required", `sin portada → cover_required (${!noCover.ok && noCover.error})`);
  const cover = await api.upload(makeCoverPng(), "cover");
  const model = await api.upload(await makeBoxGlb({ segments: 3 }), "monument");
  assert(cover.ok && model.ok, "subidas de portada y monumento");
  const full = { ...base, cover_hash: cover.data.hash, mesh_hash: model.data.hash };
  const noUrl = await api.call("POST", "/projects", { ...full, url: "" });
  assert(!noUrl.ok && noUrl.error === "bad_url", "sin enlace → bad_url");
  const badDistrict = await api.call("POST", "/projects", { ...full, district: "casino" });
  assert(!badDistrict.ok && badDistrict.error === "bad_district", "distrito desconocido → bad_district");
  const badParcel = await api.call("POST", "/projects", { ...full, parcel: "Z9" });
  assert(!badParcel.ok && badParcel.error === "bad_parcel", "parcela inexistente → bad_parcel");

  const district = await XenxoClient.connect({ baseUrl, chunkId: "c_0_-1" });
  const nexo = await XenxoClient.connect({ baseUrl, chunkId: PLACES.nexo });
  const delta = district.next("DELTA", (m) => m.payload.changes.some((c) => c.kind === "upsert" && c.entity.entity_id.startsWith("standm_")), 4000);
  const created = await api.call<{ project: { id: string; in_world: boolean; category: string; district: string; parcel: string; review: string } }>("POST", "/projects", full);
  assert(created.ok && created.data.project.in_world, `el proyecto debería tener portal: ${JSON.stringify(created)}`);
  assert(created.data.project.category === "tool" && created.data.project.parcel === parcel, "categoría del distrito y parcela elegida");
  const d = await delta;
  const id = created.data.project.id;
  const up = (eid: string) => d.payload.changes.find((c) => c.kind === "upsert" && c.entity.entity_id === eid);
  const portal = up(`stand_${id}`);
  const pc = portal && portal.kind === "upsert" ? (portal.entity.components["portal@1"] as { to: { kind: string; project_id: string }; cover: string }) : null;
  assert(pc?.to.kind === "project" && pc.to.project_id === id && pc.cover === cover.data.hash, "el portal de la parcela lleva a la ficha con su portada");
  assert(!!up(`standf_${id}`), "la parcela recibe su marco");
  const meshEntity = up(`standm_${id}`);
  const lods = meshEntity && meshEntity.kind === "upsert" ? (meshEntity.entity.components["mesh@1"] as { lods: { tris: number }[] }).lods : [];
  const monCol = meshEntity && meshEntity.kind === "upsert" ? (meshEntity.entity.components["collider@1"] as { from_mesh?: boolean } | undefined) : undefined;
  assert(monCol?.from_mesh === true, "el monumento choca con su forma (collider@1.from_mesh)");
  assert(lods[0]?.tris === 108, `los triángulos deberían venir medidos por el servidor (108), llegaron ${lods[0]?.tris}`);
  // Los proyectos viven en su distrito: el nexo no tiene escaparate.
  assert(created.data.project.review === "pending", "publicar es inmediato; el catálogo espera la revisión");
  assert(!nexo.snapshot.entities.some((e) => e.entity_id.startsWith("show_")), "en el nexo no hay portales de proyectos");

  const other = new Api(baseUrl);
  await other.register(`conf ${randomUUID().slice(0, 6)}`);
  const c2 = await other.upload(makeCoverPng(321, 181), "cover");
  const m2 = await other.upload(await makeBoxGlb({ segments: 2 }), "monument");
  const twice = await other.call("POST", "/projects", { ...full, cover_hash: c2.ok ? c2.data.hash : "", mesh_hash: m2.ok ? m2.data.hash : "" });
  assert(!twice.ok && twice.error === "parcel_taken", `una parcela ocupada → parcel_taken (${!twice.ok && twice.error})`);

  const removed = district.next("DELTA", (m) => m.payload.changes.some((c) => c.kind === "remove" && c.entity_id === `stand_${id}`), 4000);
  const del = await api.call("DELETE", `/projects/${id}`);
  assert(del.ok, "borrar el proyecto");
  await removed;
  district.close();
  nexo.close();
});

await scenario("RGPD: exportar mis datos y borrar la cuenta retira su contenido", async () => {
  const api = new Api(baseUrl);
  const { passkey } = await api.register(`conf ${randomUUID().slice(0, 6)}`);
  const model = await api.upload(await makeBoxGlb({ segments: 2, color: [Math.random(), 0.6, 0.3, 1] }), "model"); // único: nadie más lo ha subido
  const cover = await api.upload(makeCoverPng(330, 186, [Math.floor(Math.random() * 255), 80, 200]), "cover");
  assert(model.ok && cover.ok, "subidas");
  const created = await api.call<{ project: { id: string } }>("POST", "/projects", {
    title: "Para borrar",
    summary: "",
    url: "https://example.org",
    district: "taller",
    parcel: await freeParcel("taller"),
    cover_hash: cover.data.hash,
    mesh_hash: model.data.hash,
  });
  assert(created.ok, "proyecto");
  const exp = await api.call<{ user: { id: string }; projects: unknown[] }>("GET", "/me/export");
  assert(exp.ok && exp.data.projects.length === 1, "la exportación debería incluir el proyecto");
  const gone = await api.call("DELETE", "/me");
  assert(gone.ok, "borrar la cuenta");
  const asset = await fetch(new URL(`/assets/${model.data.hash.slice(7)}`, baseUrl));
  assert(asset.status === 404, "el modelo que solo subió esa persona debería borrarse");
  const coverGone = await fetch(new URL(`/assets/${cover.data.hash.slice(7)}`, baseUrl));
  assert(coverGone.status === 404, "su portada también");
  let loginFailed = false;
  try {
    await new Api(baseUrl).login(passkey);
  } catch {
    loginFailed = true;
  }
  assert(loginFailed, "la passkey de una cuenta borrada no debería servir");
  const c = await XenxoClient.connect({ baseUrl, chunkId: "c_0_-1" });
  assert(!c.snapshot.entities.some((e) => e.entity_id === `stand_${created.data.project.id}`), "el portal debería haber desaparecido");
  c.close();
});

await scenario("ficha xenxo.json: la de la plantilla create-xenxo es válida; una con campos inventados o sin inglés, no", async () => {
  const raw = readFileSync(new URL("../../../packages/create-xenxo/templates/common/public/xenxo.json", import.meta.url), "utf8")
    .replaceAll("{{title}}", "Mi juego")
    .replaceAll("{{category}}", "game3d")
    .replaceAll("{{avatar}}", "character");
  const ficha = JSON.parse(raw) as Record<string, unknown>;
  const ok = GameManifest.safeParse(ficha);
  assert(ok.success, `la ficha de la plantilla debería ser válida: ${ok.success ? "" : JSON.stringify(ok.error.issues)}`);
  assert(!GameManifest.safeParse({ ...ficha, inventado: true }).success, "un campo que xenxo no conoce se rechaza");
  assert(!GameManifest.safeParse({ ...ficha, name: { es: "Solo español" } }).success, "el nombre necesita español e inglés");
  assert(!GameManifest.safeParse({ ...ficha, ageRating: "+18" }).success, "solo all o +14");
  assert(!GameManifest.safeParse({ ...ficha, privacy: "http://inseguro.example" }).success, "la privacidad va por https");
  assert(GameManifest.safeParse({ ...ficha, xenxo: { clientId: "xg_abcdef123", project: "pdB6auRPggN0" } }).success, "con client_id y proyecto");
  assert(!GameManifest.safeParse({ ...ficha, avatar: "skin" }).success, "avatar: character, badge o none");
  assert(GameManifest.safeParse({ ...ficha, avatar: undefined }).success, "sin avatar también vale (se deduce)");
});

await scenario("DSA: cualquiera puede denunciar un contenido", async () => {
  const guest = new Api(baseUrl, ((await (await fetch(new URL("/auth/guest", baseUrl), { method: "POST" })).json()) as { token: string }).token);
  const r = await guest.call<{ id: number }>("POST", "/reports", { target_type: "project", target_id: "p_prueba", reason: "spam", details: "prueba" });
  assert(r.ok && r.data.id > 0, "la denuncia debería registrarse");
  const bad = await guest.call("POST", "/reports", { target_type: "project", target_id: "p_prueba", reason: "no-existe" });
  assert(!bad.ok && bad.status === 400, "un motivo inválido debería rechazarse");
  if (adminKey) {
    const admin = new Api(baseUrl);
    await admin.agentToken(adminKey);
    const list = await admin.call<{ reports: { id: number }[] }>("GET", "/admin/reports");
    assert(list.ok && list.data.reports.some((x) => x.id === r.data.id), "moderación debería ver la denuncia");
  }
});

await scenario("sesiones: «cerrar sesión en todos los dispositivos» impide renovar los tokens anteriores", async () => {
  const api = new Api(baseUrl);
  const { passkey } = await api.register(`conf ${randomUUID().slice(0, 6)}`);
  const renewed = await api.call<{ token: string }>("POST", "/me/session");
  assert(renewed.ok && !!renewed.data.token, "una sesión vigente se renueva");
  const out = await api.call("POST", "/me/logout-all");
  assert(out.ok, "cerrar todas las sesiones debería responder bien");
  const stale = await api.call("POST", "/me/session");
  assert(!stale.ok && stale.status === 401 && stale.error === "session_expired", "un token de antes ya no se renueva");
  const old = new Api(baseUrl, renewed.data.token);
  const stale2 = await old.call("PATCH", "/me", { display_name: "otro nombre" });
  assert(!stale2.ok && stale2.status === 401, "ni sirve para pedir un token nuevo con otro nombre");
  const again = new Api(baseUrl);
  await again.login(passkey);
  assert((await again.call("POST", "/me/session")).ok, "al volver a entrar, la sesión nueva vale");
});

await scenario("códigos de recuperación: ocho de un uso; se entra con uno (aunque se escriba en minúsculas o con espacios), no vale dos veces, hacer otros borra los de antes, el export no los lleva y se van con la cuenta", async () => {
  const api = new Api(baseUrl);
  const { user } = await api.register(`conf ${randomUUID().slice(0, 6)}`);
  const none = await api.call<{ recovery: unknown }>("GET", "/me/logins");
  assert(none.ok && none.data.recovery === null, "una cuenta nueva aún no tiene códigos");
  const made = await api.call<{ codes: string[] }>("POST", "/me/recovery");
  assert(made.ok && made.data.codes.length === 8 && new Set(made.data.codes).size === 8, "salen ocho códigos distintos");
  assert(made.data.codes.every((c) => /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/.test(c)), "con el formato XXXX-XXXX-XXXX (sin I, L, O ni U)");
  const info = await api.call<{ recovery: { left: number; total: number } }>("GET", "/me/logins");
  assert(info.ok && info.data.recovery.left === 8 && info.data.recovery.total === 8, "la cuenta dice cuántos quedan");
  const [first, second] = made.data.codes as [string, string];
  const other = new Api(baseUrl);
  const typed = ` ${first.toLowerCase().replace(/-/g, " ")} `;
  const inside = await other.call<{ token: string; recovery_left: number }>("POST", "/auth/recover", { code: typed });
  assert(inside.ok && inside.data.recovery_left === 7, "con un código se entra (escrito como sea) y quedan 7");
  other.token = inside.data.token;
  const me = await other.call<{ id: string }>("GET", "/me");
  assert(me.ok && me.data.id === user.id, "en la misma cuenta");
  const twice = await new Api(baseUrl).call("POST", "/auth/recover", { code: first });
  assert(!twice.ok && twice.status === 400 && twice.error === "recovery_invalid", "el mismo código no vale dos veces");
  const junk = await new Api(baseUrl).call("POST", "/auth/recover", { code: "AAAA-BBBB-CCCC" });
  assert(!junk.ok && junk.error === "recovery_invalid", "uno inventado, tampoco");
  const remade = await other.call<{ codes: string[] }>("POST", "/me/recovery");
  assert(remade.ok, "quien acaba de entrar con un código puede hacer otros");
  const old = await new Api(baseUrl).call("POST", "/auth/recover", { code: second });
  assert(!old.ok && old.error === "recovery_invalid", "al hacer otros, los de antes dejan de valer");
  const exp = await other.call<{ recovery_codes: unknown[] }>("GET", "/me/export");
  const raw = JSON.stringify(exp.ok ? exp.data : {});
  assert(exp.ok && exp.data.recovery_codes.length === 8 && !remade.data.codes.some((c) => raw.includes(c)), "el export dice cuántos y cuándo, nunca los códigos");
  const code = remade.data.codes[0]!;
  assert((await other.call("DELETE", "/me")).ok, "borrar la cuenta");
  const gone = await new Api(baseUrl).call("POST", "/auth/recover", { code });
  assert(!gone.ok && gone.error === "recovery_invalid", "con la cuenta borrada, sus códigos ya no valen");
});

await scenario("puertas cerradas: un chunk inventado da 404; una denuncia con un id raro o un cuerpo enorme se rechaza", async () => {
  for (const id of ["c_9_9", "c_1000_987654", "x"]) {
    const r = await fetch(new URL(`/chunk/${id}/state`, baseUrl));
    assert(r.status === 404 || r.status === 400, `/chunk/${id}/state debería dar 404 (dio ${r.status})`);
  }
  assert((await fetch(new URL(`/chunk/${PLACES.plaza}/state`, baseUrl))).ok, "la plaza sí existe");
  const guest = new Api(baseUrl, ((await (await fetch(new URL("/auth/guest", baseUrl), { method: "POST" })).json()) as { token: string }).token);
  const weird = await guest.call("POST", "/reports", { target_type: "project", target_id: "p_<script>", reason: "spam" });
  assert(!weird.ok && weird.status === 400, "un target_id con caracteres raros se rechaza");
  const big = await fetch(new URL("/reports", baseUrl), {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${guest.token}` },
    body: JSON.stringify({ target_type: "project", target_id: "p_prueba", reason: "spam", details: "x".repeat(200_000) }),
  });
  assert(big.status === 413, `un cuerpo de 200 KB se corta (dio ${big.status})`);
});

await scenario("avisos de moderación: /mod/summary solo para moderación; con webhook, la denuncia llega firmada", async () => {
  const guest = new Api(baseUrl, ((await (await fetch(new URL("/auth/guest", baseUrl), { method: "POST" })).json()) as { token: string }).token);
  const denied = await guest.call("GET", "/mod/summary");
  assert(!denied.ok && (denied.status === 401 || denied.status === 403), "sin moderación, nada");
  if (!adminKey) return console.log("    (sin XENXO_ADMIN_KEY: se omite)");
  const admin = new Api(baseUrl);
  await admin.agentToken(adminKey);
  const sum = await admin.call<{ pending_projects: number; open_reports: number; pending_districts: number; webhook: boolean }>("GET", "/mod/summary");
  assert(sum.ok && [sum.data.pending_projects, sum.data.open_reports, sum.data.pending_districts].every((n) => Number.isInteger(n) && n >= 0), "cuentas de lo pendiente");
  const secret = process.env.XENXO_N8N_SECRET;
  if (!sum.data.webhook || !secret) return console.log("    (sin webhook de prueba: XENXO_N8N_SECRET y el servidor con N8N_WEBHOOK_URL → http://localhost:8799/hook)");
  // Un receptor de prueba: comprueba la firma como lo haría n8n.
  const { createServer } = await import("node:http");
  const { createHmac, timingSafeEqual } = await import("node:crypto");
  const got = new Promise<{ body: Record<string, unknown>; ok: boolean }>((resolve) => {
    const srv = createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(String(req.headers["x-xenxo-signature"] ?? ""));
        const want = m ? createHmac("sha256", secret).update(`${m[1]}.${raw}`).digest("hex") : "";
        const ok = !!m && timingSafeEqual(Buffer.from(want), Buffer.from(m[2]!)) && Math.abs(Date.now() - Number(m[1])) < 300_000;
        res.end("ok");
        srv.close();
        resolve({ body: JSON.parse(raw) as Record<string, unknown>, ok });
      });
    }).listen(8799);
  });
  const r = await guest.call<{ id: number }>("POST", "/reports", { target_type: "project", target_id: "p_aviso", reason: "spam", details: "texto que no debe salir" });
  assert(r.ok, "denuncia");
  const hook = await Promise.race([got, new Promise<null>((res) => setTimeout(() => res(null), 6000))]);
  assert(hook && hook.ok, "llega el aviso con firma válida");
  assert(hook.body.event === "report.open" && hook.body.id === r.data.id && hook.body.reason === "spam", `qué y cuál (${JSON.stringify(hook.body)})`);
  assert(!JSON.stringify(hook.body).includes("texto que no debe salir") && !("reporter" in hook.body), "sin el texto de la denuncia ni quién denuncia");
});

if (agentKey) {
  await scenario("agente: mesh@1 con un hash inexistente → not_found; con uno subido, los triángulos los pone el servidor", async () => {
    const api = new Api(baseUrl);
    await api.agentToken(agentKey);
    const c = await XenxoClient.connect({ baseUrl, agentKey });
    const fake = await c.mutate({
      op: "SPAWN",
      components: { "transform@1": { p: [30, 0, 50] }, "mesh@1": { lods: [{ hash: "sha256:" + "0".repeat(64), media: "model/gltf-binary", tris: 1 }] } },
    });
    assert(fake.type === "ERROR" && fake.payload.code === "not_found", "esperaba not_found");
    const up = await api.upload(await makeBoxGlb({ segments: 2 }), "model");
    assert(up.ok, "el agente debería poder subir");
    const real = await c.mutate({
      op: "SPAWN",
      components: { "transform@1": { p: [30, 0, 50] }, "mesh@1": { lods: [{ hash: up.data.hash, media: "model/gltf-binary", tris: 1 }] } },
    });
    assert(real.type === "ACK", "SPAWN con un asset real");
    await c.mutate({ op: "DESPAWN", entity_id: real.payload.entity_id, base_rev: 1 });
    c.close();
  });
}

/* ------------------------------------------------------------------ */
/* Chat                                                                 */
/* ------------------------------------------------------------------ */

await scenario("chat: un invitado lee pero no escribe", async () => {
  const c = await XenxoClient.connect({ baseUrl });
  const r = await c.chat("hola");
  assert(r.type === "ERROR" && r.payload.code === "forbidden", "un invitado no debería poder escribir");
  c.close();
});

await scenario("chat: lo que escribe una persona registrada llega a todos y queda en el SNAPSHOT", async () => {
  const api = new Api(baseUrl);
  const { user } = await api.register(`conf ${randomUUID().slice(0, 6)}`);
  const listener = await XenxoClient.connect({ baseUrl });
  const me = await XenxoClient.connect({ baseUrl, token: api.token });
  const text = `hola plaza ${randomUUID().slice(0, 6)}`;
  const heard = listener.next("CHAT_MSG", (m) => m.payload.text === text, 4000);
  const sent = await me.chat(`  hola\u0007   plaza ${text.slice(-6)}  `);
  assert(sent.type === "CHAT_MSG" && sent.payload.text === text, `el servidor debería limpiar el texto: ${JSON.stringify(sent.payload)}`);
  const h = await heard;
  assert(h.payload.sender.display_name === user.display_name && h.payload.sender.kind === "user", "remitente incorrecto");
  const late = await XenxoClient.connect({ baseUrl });
  assert(late.snapshot.chat?.some((m) => m.text === text), "quien llega después debería ver el mensaje reciente");
  late.close();
  me.close();
  listener.close();
});

await scenario("chat: límite de 5 mensajes cada 10 s y de 280 caracteres", async () => {
  const api = new Api(baseUrl);
  await api.register(`conf ${randomUUID().slice(0, 6)}`);
  const me = await XenxoClient.connect({ baseUrl, token: api.token });
  const long = await me.chat("a".repeat(281));
  assert(long.type === "ERROR" && long.payload.code === "bad_message", "más de 280 caracteres debería rechazarse");
  let limited = false;
  for (let i = 0; i < 7 && !limited; i++) {
    const r = await me.chat(`mensaje ${i}`);
    if (r.type === "ERROR" && r.payload.code === "rate_limited") limited = true;
  }
  assert(limited, "debería aplicarse el límite de frecuencia");
  me.close();
});

await scenario("chat: denunciar un mensaje guarda una copia y moderación puede retirarlo", async () => {
  const api = new Api(baseUrl);
  await api.register(`conf ${randomUUID().slice(0, 6)}`);
  const me = await XenxoClient.connect({ baseUrl, token: api.token });
  const sent = await me.chat("mensaje para denunciar");
  assert(sent.type === "CHAT_MSG", "envío");
  const guest = new Api(baseUrl, ((await (await fetch(new URL("/auth/guest", baseUrl), { method: "POST" })).json()) as { token: string }).token);
  const rep = await guest.call<{ id: number }>("POST", "/reports", { target_type: "chat", target_id: sent.payload.id, reason: "harassment" });
  assert(rep.ok, "la denuncia de un mensaje debería registrarse");
  if (adminKey) {
    const admin = new Api(baseUrl);
    await admin.agentToken(adminKey);
    const list = await admin.call<{ reports: { id: number; details: string }[] }>("GET", "/admin/reports");
    const mine = list.ok ? list.data.reports.find((r) => r.id === rep.data.id) : undefined;
    assert(mine?.details.includes("mensaje para denunciar"), "la denuncia debería conservar el texto del mensaje");
    const removed = me.next("CHAT_REMOVED", (m) => m.payload.id === sent.payload.id, 4000);
    const hide = await admin.call<{ hidden: boolean }>("POST", `/admin/chat/${sent.payload.id}/hide`);
    assert(hide.ok && hide.data.hidden, "moderación debería poder retirarlo");
    await removed;
  }
  me.close();
});

await scenario("parcela: la clave de agente de un proyecto construye solo dentro de su parcela", async () => {
  const api = new Api(baseUrl);
  await api.register(`conf ${randomUUID().slice(0, 6)}`);
  const parcel = await freeParcel("pixel");
  const cover = await api.upload(makeCoverPng(), "cover");
  const mon = await api.upload(await makeBoxGlb({ segments: 2, color: [Math.random(), Math.random(), Math.random(), 1] }), "monument");
  assert(cover.ok && mon.ok, "subidas");
  const created = await api.call<{ project: { id: string } }>("POST", "/projects", {
    title: "Parcela de prueba", url: "https://github.com/xenxo-dev/xenxo-world", district: "pixel", parcel,
    cover_hash: cover.data.hash, mesh_hash: mon.data.hash,
  });
  assert(created.ok, `publicar: ${JSON.stringify(created)}`);
  const pid = created.data.project.id;

  const stranger = new Api(baseUrl);
  await stranger.register(`conf ${randomUUID().slice(0, 6)}`);
  const notMine = await stranger.call("POST", "/me/agent-keys", { project_id: pid });
  assert(!notMine.ok && notMine.error === "not_found", "nadie más puede crear claves para tu parcela");
  const k = await api.call<{ key: string; info: { id: string } }>("POST", "/me/agent-keys", { project_id: pid, label: "mi agente" });
  assert(k.ok && k.data.key.startsWith("xk_"), `crear clave: ${JSON.stringify(k)}`);

  const auth = await (await fetch(new URL("/auth/agent", baseUrl), { method: "POST", headers: { Authorization: `Bearer ${k.data.key}` } })).json() as {
    principal: { zone: { chunk_id: string; owner: string; x0: number; z0: number; x1: number; z1: number } };
    budgets: { maxEntities: number; maxHeight: number };
  };
  const z = auth.principal.zone;
  assert(z?.chunk_id === "c_-1_0" && z.owner === `prj_${pid}` && z.x1 - z.x0 === 15, `zona: ${JSON.stringify(z)}`);
  // A 1,5 m del lado de la parcela: fuera de lo reservado para el portal (el centro del fondo).
  const cx = z.x0 + 1.5, cz = (z.z0 + z.z1) / 2;
  const box = (p: number[], size = [1, 1, 1]) => ({
    "transform@1": { p, r: [0, 0, 0, 1], s: [1, 1, 1], parent: null },
    "primitive@1": { shape: "box", size, color: "#44ccff" },
  });

  const agent = await XenxoClient.connect({ baseUrl, chunkId: "c_-1_0", agentKey: k.data.key });
  const ok1 = await agent.mutate({ op: "SPAWN", components: box([cx, 0.5, cz]) });
  assert(ok1.type === "ACK", `dentro de la parcela: ${JSON.stringify(ok1.payload)}`);
  const eid = (ok1.payload as { entity_id: string }).entity_id;
  const edge = await agent.mutate({ op: "SPAWN", components: box([z.x1 - 0.2, 0.5, cz]) });
  assert(edge.type === "ERROR" && (edge.payload.detail as { reason?: string })?.reason === "out_of_zone", "medio fuera → out_of_zone");
  const tall = await agent.mutate({ op: "SPAWN", components: box([cx, auth.budgets.maxHeight, cz]) });
  assert(tall.type === "ERROR", "por encima de la altura máxima → error");
  const moveOut = await agent.mutate({ op: "PATCH", entity_id: eid, base_rev: 1, components: { "transform@1": { p: [z.x1 + 3, 0.5, cz], r: [0, 0, 0, 1], s: [1, 1, 1], parent: null } } });
  assert(moveOut.type === "ERROR", "moverlo fuera de la parcela → error");
  const moveIn = await agent.mutate({ op: "PATCH", entity_id: eid, base_rev: 1, components: { "transform@1": { p: [cx, 0.5, cz + 2], r: [0, 0, 0, 1], s: [1, 1, 1], parent: null } } });
  assert(moveIn.type === "ACK", "moverlo dentro → ACK");
  const portal = await agent.mutate({ op: "SPAWN", components: box([(z.x0 + z.x1) / 2, 0.5, (z.z0 + z.z1) / 2]) });
  assert(portal.type === "ERROR" && (portal.payload.detail as { reason?: string })?.reason === "portal_area", "delante del portal → portal_area");
  const stand = await agent.mutate({ op: "DESPAWN", entity_id: `stand_${pid}`, base_rev: 1 });
  assert(stand.type === "ERROR" && stand.payload.code === "forbidden", "no puede tocar el portal de su parcela");
  const light = (dx: number) => ({ ...box([cx + dx, 4, cz], [0.2, 0.2, 0.2]), "light@1": { type: "point", color: "#ffffff", intensity: 1, range: 4, when: "always" } });
  assert((await agent.mutate({ op: "SPAWN", components: light(-1) })).type === "ACK", "una luz cabe");
  const light2 = await agent.mutate({ op: "SPAWN", components: light(1) });
  assert(light2.type === "ERROR" && light2.payload.code === "budget_exceeded", "la segunda luz supera el presupuesto de la parcela");

  const watcher = await XenxoClient.connect({ baseUrl, chunkId: "c_-1_0" });
  const mine = watcher.snapshot.entities.find((e) => e.entity_id === eid);
  assert(mine?.owner === `prj_${pid}`, `lo construido es del proyecto, no de la clave (${mine?.owner})`);

  const plaza = await XenxoClient.connect({ baseUrl, chunkId: PLACES.plaza, agentKey: k.data.key });
  const away = await plaza.mutate({ op: "SPAWN", components: box([32, 0.5, 32]) });
  assert(away.type === "ERROR" && away.payload.code === "forbidden", "en otro chunk → forbidden");
  plaza.close();

  const list = await api.call<{ keys: { id: string }[] }>("GET", "/me/agent-keys");
  assert(list.ok && list.data.keys.length === 1, "GET /me/agent-keys");
  const exp = await api.call<{ agent_keys: unknown[] }>("GET", "/me/export");
  assert(exp.ok && exp.data.agent_keys.length === 1 && !JSON.stringify(exp.data).includes(k.data.key), "la exportación lista la clave sin enseñarla");
  const oldToken = ((await (await fetch(new URL("/auth/agent", baseUrl), { method: "POST", headers: { Authorization: `Bearer ${k.data.key}` } })).json()) as { token: string }).token;
  const revoked = await api.call("DELETE", `/me/agent-keys/${k.data.info.id}`);
  assert(revoked.ok, "revocar");
  const back = await XenxoClient.connect({ baseUrl, chunkId: "c_-1_0", token: oldToken }).then(() => true, () => false);
  assert(!back, "con el token de antes de revocar ya no se vuelve a entrar");
  const after = await fetch(new URL("/auth/agent", baseUrl), { method: "POST", headers: { Authorization: `Bearer ${k.data.key}` } });
  await after.arrayBuffer();
  assert(after.status === 401, "una clave revocada ya no entra");
  agent.close();

  // Borrar el proyecto vacía la parcela.
  const removed = watcher.next("DELTA", (m) => m.payload.changes.some((c) => c.kind === "remove" && c.entity_id === eid), 5000);
  assert((await api.call("DELETE", `/projects/${pid}`)).ok, "borrar el proyecto");
  await removed;
  watcher.close();
});

await scenario("Entrar con xenxo: OpenID Connect con PKCE, consentimiento, sub por juego y revocación", async () => {
  const { createHash, randomBytes, webcrypto } = await import("node:crypto");
  const b64u = (b: Buffer | Uint8Array) => Buffer.from(b).toString("base64url");
  const dev = new Api(baseUrl);
  await dev.register(`conf ${randomUUID().slice(0, 6)}`);
  const badReg = await dev.call("POST", "/me/games", { name: "Malo", redirect_uris: ["http://evil.example/cb"] });
  assert(!badReg.ok && badReg.error === "bad_redirect", "http fuera de localhost → bad_redirect");
  const frag = await dev.call("POST", "/me/games", { name: "Malo", redirect_uris: ["https://juego.example/cb#x"] });
  assert(!frag.ok && frag.error === "bad_redirect", "con fragmento → bad_redirect");
  const cb = "https://juego.example/cb";
  const g = await dev.call<{ client_id: string }>("POST", "/me/games", { name: "Juego de prueba", redirect_uris: [cb] });
  assert(g.ok && g.data.client_id.startsWith("xg_"), `registrar juego: ${JSON.stringify(g)}`);
  const g2 = await dev.call<{ client_id: string }>("POST", "/me/games", { name: "Otro juego", redirect_uris: [cb] });
  assert(g2.ok, "segundo juego");

  const player = new Api(baseUrl);
  await player.register(`conf ${randomUUID().slice(0, 6)}`);
  const me = await player.call<{ display_name: string; player_no: number }>("GET", "/me");
  assert(me.ok, "GET /me");

  const pkce = () => {
    const verifier = b64u(randomBytes(48));
    return { verifier, challenge: b64u(createHash("sha256").update(verifier).digest()) };
  };
  const authorize = async (params: Record<string, string>) => {
    const u = new URL("/oidc/authorize", baseUrl);
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
    const r = await fetch(u, { redirect: "manual" });
    return new URL(r.headers.get("location") ?? "about:blank");
  };
  const flow = async (clientId: string, scope = "openid profile player avatar", approve = true) => {
    const p = pkce();
    const nonce = b64u(randomBytes(12)), state = b64u(randomBytes(12));
    const loc = await authorize({ response_type: "code", client_id: clientId, redirect_uri: cb, scope, state, nonce, code_challenge: p.challenge, code_challenge_method: "S256" });
    const req = loc.searchParams.get("autorizar");
    assert(!!req, `authorize debería llevar a la pantalla de permiso (${loc})`);
    const info = await player.call<{ client: { name: string; host: string }; scopes: string[] }>("GET", `/oidc/request/${req}`);
    assert(info.ok && info.data.client.host === "juego.example", "la pantalla enseña el juego y su dominio");
    const d = await player.call<{ redirect: string }>("POST", `/oidc/request/${req}`, { approve });
    assert(d.ok, `decidir: ${JSON.stringify(d)}`);
    const back = new URL(d.data.redirect);
    assert(back.origin + back.pathname === cb && back.searchParams.get("state") === state && back.searchParams.get("iss") === new URL(baseUrl).origin, "vuelve al juego con su state e iss");
    return { code: back.searchParams.get("code"), error: back.searchParams.get("error"), verifier: p.verifier, nonce };
  };
  const token = (body: Record<string, string>) =>
    fetch(new URL("/oidc/token", baseUrl), { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body) });

  // Lo que no debe pasar: dirección de vuelta ajena, sin PKCE, sin sesión.
  const evil = await authorize({ response_type: "code", client_id: g.data.client_id, redirect_uri: "https://evil.example/cb", scope: "openid", code_challenge: pkce().challenge, code_challenge_method: "S256" });
  assert(evil.searchParams.get("autorizar_error") === "invalid_redirect_uri" && evil.hostname !== "evil.example", "una dirección no registrada nunca recibe la redirección");
  // Un error del juego no redirige solo (xenxo no es trampolín): se enseña en xenxo y se vuelve con un clic.
  const noPkce = await authorize({ response_type: "code", client_id: g.data.client_id, redirect_uri: cb, scope: "openid", state: "s1" });
  const errReq = noPkce.searchParams.get("autorizar");
  assert(noPkce.hostname !== "juego.example" && !!errReq, "sin PKCE → pantalla de xenxo, no redirección directa");
  const errInfo = await new Api(baseUrl).call<{ error: string }>("GET", `/oidc/request/${errReq}`);
  assert(errInfo.ok && errInfo.data.error === "invalid_request", "la pantalla dice invalid_request");
  const errBack = await new Api(baseUrl).call<{ redirect: string }>("POST", `/oidc/request/${errReq}`, { approve: false });
  const eb = errBack.ok ? new URL(errBack.data.redirect) : null;
  assert(eb?.searchParams.get("error") === "invalid_request" && eb.searchParams.get("state") === "s1" && eb.searchParams.get("iss") === new URL(baseUrl).origin, "al pulsar, vuelve al juego con el error, su state e iss");
  const plain = await authorize({ response_type: "code", client_id: g.data.client_id, redirect_uri: cb, scope: "openid", code_challenge: "a".repeat(43), code_challenge_method: "plain" });
  const plainInfo = await new Api(baseUrl).call<{ error: string }>("GET", `/oidc/request/${plain.searchParams.get("autorizar")}`);
  assert(plainInfo.ok && plainInfo.data.error === "invalid_request", "PKCE plain → rechazado");
  const relog = await authorize({ response_type: "code", client_id: g.data.client_id, redirect_uri: cb, scope: "openid", code_challenge: pkce().challenge, code_challenge_method: "S256", prompt: "login" });
  const relogInfo = await new Api(baseUrl).call<{ error: string }>("GET", `/oidc/request/${relog.searchParams.get("autorizar")}`);
  assert(relogInfo.ok && relogInfo.data.error === "invalid_request", "prompt=login no se admite (no se promete lo que no se cumple)");
  const fake = await dev.call("POST", "/me/games", { name: "XENXO oficial", redirect_uris: [cb] });
  assert(!fake.ok && fake.error === "game_name_reserved", "un juego no puede llamarse xenxo");
  const p0 = pkce();
  const loc0 = await authorize({ response_type: "code", client_id: g.data.client_id, redirect_uri: cb, scope: "openid", code_challenge: p0.challenge, code_challenge_method: "S256" });
  const anon = await new Api(baseUrl).call("POST", `/oidc/request/${loc0.searchParams.get("autorizar")}`, { approve: true });
  assert(!anon.ok && anon.status === 401, "sin sesión no se puede dar permiso");

  // Verificador equivocado: falla, y el código queda gastado.
  const f1 = await flow(g.data.client_id);
  const wrong = await token({ grant_type: "authorization_code", code: f1.code!, redirect_uri: cb, client_id: g.data.client_id, code_verifier: pkce().verifier });
  assert(wrong.status === 400 && ((await wrong.json()) as { error: string }).error === "invalid_grant", "PKCE equivocado → invalid_grant");
  const late = await token({ grant_type: "authorization_code", code: f1.code!, redirect_uri: cb, client_id: g.data.client_id, code_verifier: f1.verifier });
  assert(late.status === 400, "un código ya probado no vale ni con el verificador bueno");

  // El bueno.
  const f2 = await flow(g.data.client_id);
  const okRes = await token({ grant_type: "authorization_code", code: f2.code!, redirect_uri: cb, client_id: g.data.client_id, code_verifier: f2.verifier });
  const tok = (await okRes.json()) as { access_token: string; id_token: string; token_type: string };
  assert(okRes.status === 200 && tok.token_type === "Bearer" && okRes.headers.get("cache-control") === "no-store", `token: ${JSON.stringify(tok)}`);
  const again = await token({ grant_type: "authorization_code", code: f2.code!, redirect_uri: cb, client_id: g.data.client_id, code_verifier: f2.verifier });
  assert(again.status === 400, "el código es de un solo uso");

  // La firma: Ed25519 con la clave pública de /.well-known/jwks.json.
  const [h64, b64, s64] = tok.id_token.split(".");
  const header = JSON.parse(Buffer.from(h64!, "base64url").toString()) as { alg: string; kid: string };
  const jwks = (await (await fetch(new URL("/.well-known/jwks.json", baseUrl))).json()) as { keys: (JsonWebKey & { kid: string })[] };
  const jwk = jwks.keys.find((k) => k.kid === header.kid);
  assert(header.alg === "EdDSA" && !!jwk, "id_token EdDSA con kid publicado");
  const key = await webcrypto.subtle.importKey("jwk", { kty: jwk!.kty, crv: jwk!.crv, x: jwk!.x }, { name: "Ed25519" }, false, ["verify"]);
  const valid = await webcrypto.subtle.verify({ name: "Ed25519" }, key, Buffer.from(s64!, "base64url"), Buffer.from(`${h64}.${b64}`));
  assert(valid, "la firma del id_token se comprueba con la clave pública");
  const tampered = await webcrypto.subtle.verify({ name: "Ed25519" }, key, Buffer.from(s64!, "base64url"), Buffer.from(`${h64}.${b64}x`));
  assert(!tampered, "un id_token tocado no pasa");
  const claims = JSON.parse(Buffer.from(b64!, "base64url").toString()) as Record<string, unknown> & { avatar: { url: string; format: string } };
  assert(claims.aud === g.data.client_id && claims.iss === new URL(baseUrl).origin && claims.nonce === f2.nonce, "aud, iss y nonce");
  assert(claims.name === me.data.display_name && claims.player_no === me.data.player_no, "nombre y número de jugador");
  assert(typeof claims.avatar?.url === "string" && claims.avatar.format === "vrm", "skin (VRM) con su enlace");
  assert(typeof claims.sub === "string" && !String(claims.sub).includes(String(me.data.player_no)) && !JSON.stringify(claims).includes("usr_"), "sub propio del juego, sin el id interno");
  const vrm = await fetch(claims.avatar.url);
  await vrm.arrayBuffer();
  assert(vrm.ok && vrm.headers.get("access-control-allow-origin") === "*", "la skin se descarga desde cualquier juego");

  assert(claims.picture === undefined, "sin retrato todavía, no hay «picture»");

  const ui = await fetch(new URL("/oidc/userinfo", baseUrl), { headers: { Authorization: `Bearer ${tok.access_token}` } });
  const uiClaims = (await ui.json()) as { sub: string };
  assert(ui.ok && uiClaims.sub === claims.sub, "userinfo con el mismo sub");

  // El retrato (lo hace la web en el navegador): cuadrado, del personaje que lleva, y llega como «picture».
  const st = await player.call<{ avatar_effective: { hash: string }; portrait: unknown }>("GET", "/me");
  assert(st.ok && st.data.portrait === null && st.data.avatar_effective.hash.startsWith("sha256:"), "GET /me dice su personaje y que no tiene retrato");
  assert(!(await player.upload(makeCoverPng(320, 180, [10, 20, 30]), "portrait")).ok, "un retrato tiene que ser cuadrado");
  const pic = await player.upload(makeCoverPng(256, 256, [Math.floor(Math.random() * 255), 140, 220]), "portrait");
  assert(pic.ok, "subir el retrato");
  const stale = await player.call("PUT", "/me/portrait", { hash: pic.data.hash, of: "sha256:" + "0".repeat(64) });
  assert(!stale.ok && (stale as unknown as { error: string }).error === "portrait_stale", "el retrato tiene que ser del personaje que lleva");
  assert((await player.call("PUT", "/me/portrait", { hash: pic.data.hash, of: st.data.avatar_effective.hash })).ok, "guardar el retrato");
  const fp = await flow(g.data.client_id, "openid avatar");
  const tp = (await (await token({ grant_type: "authorization_code", code: fp.code!, redirect_uri: cb, client_id: g.data.client_id, code_verifier: fp.verifier })).json()) as { id_token: string };
  const cp = JSON.parse(Buffer.from(tp.id_token.split(".")[1]!, "base64url").toString()) as { picture?: string };
  assert(typeof cp.picture === "string" && cp.picture.endsWith(pic.data.hash.slice(7)), `«picture» con el retrato: ${JSON.stringify(cp)}`);
  const pr = await fetch(cp.picture!);
  await pr.arrayBuffer();
  assert(pr.ok && pr.headers.get("access-control-allow-origin") === "*", "el retrato se descarga desde cualquier juego");

  // Otro juego ve a la misma persona con otro sub.
  const f3 = await flow(g2.data.client_id, "openid");
  const t3 = (await (await token({ grant_type: "authorization_code", code: f3.code!, redirect_uri: cb, client_id: g2.data.client_id, code_verifier: f3.verifier })).json()) as { id_token: string };
  const c3 = JSON.parse(Buffer.from(t3.id_token.split(".")[1]!, "base64url").toString()) as Record<string, unknown>;
  assert(c3.sub !== claims.sub && c3.name === undefined && c3.player_no === undefined, "con solo openid: otro sub y nada más");

  // Decir que no.
  const no = await flow(g.data.client_id, "openid", false);
  assert(no.error === "access_denied" && !no.code, "si dice que no, el juego recibe access_denied");

  // Juegos conectados y retirar el permiso: el token de acceso deja de valer al momento.
  const conn = await player.call<{ connected: { client_id: string }[] }>("GET", "/me/connected");
  assert(conn.ok && conn.data.connected.some((c) => c.client_id === g.data.client_id), "lista de juegos conectados");
  const exp = await player.call<{ connected_games: unknown[] }>("GET", "/me/export");
  assert(exp.ok && exp.data.connected_games.length === 2, "la exportación incluye los juegos conectados");
  assert((await player.call("DELETE", `/me/connected/${g.data.client_id}`)).ok, "retirar permiso");
  const after = await fetch(new URL("/oidc/userinfo", baseUrl), { headers: { Authorization: `Bearer ${tok.access_token}` } });
  await after.arrayBuffer();
  assert(after.status === 401, "tras retirar el permiso, userinfo → 401");
  const otherDev = await player.call("DELETE", `/me/games/${g.data.client_id}`);
  assert(!otherDev.ok, "nadie más puede borrar el juego de otro");
  assert((await dev.call("DELETE", `/me/games/${g.data.client_id}`)).ok && (await dev.call("DELETE", `/me/games/${g2.data.client_id}`)).ok, "su autor sí");
});

await scenario("música para un grupo cerrado: el fundador elige qué cliente de «Entrar con xenxo» es la app de música y quién está en su grupo; a esa app solo entra el grupo (pantalla de permiso, código, token y userinfo), la sesión de los del grupo dice dónde está y sale en la exportación", async () => {
  const someone = new Api(baseUrl);
  await someone.register(`conf ${randomUUID().slice(0, 6)}`);
  const nope = await someone.call("GET", "/mod/music");
  assert(!nope.ok && nope.status === 403, "una cuenta cualquiera no ve el grupo de la música");
  if (!adminKey) return console.log("    (sin XENXO_ADMIN_KEY: se omite el resto: el grupo lo lleva el fundador)");
  const admin = new Api(baseUrl);
  await admin.agentToken(adminKey);
  const { createHash, randomBytes } = await import("node:crypto");
  const b64u = (b: Buffer | Uint8Array) => Buffer.from(b).toString("base64url");
  // La app de música es un cliente de «Entrar con xenxo» como cualquier juego.
  const cb = "https://music.example/auth/callback";
  const owner = new Api(baseUrl);
  await owner.register(`conf ${randomUUID().slice(0, 6)}`);
  const app = await owner.call<{ client_id: string }>("POST", "/me/games", { name: "Música de prueba", redirect_uris: [cb] });
  assert(app.ok, `registrar la app: ${JSON.stringify(app)}`);
  const other = await owner.call<{ client_id: string }>("POST", "/me/games", { name: "Otro juego", redirect_uris: ["https://juego.example/cb"] });
  assert(other.ok, "otro cliente del mismo dueño");
  const before = await admin.call<{ app: { client_id: string } | null }>("GET", "/mod/music");
  assert(before.ok, `GET /mod/music: ${JSON.stringify(before)}`);
  const previous = before.data.app?.client_id ?? null;
  const set = await admin.call<{ client_id: string }>("PUT", "/mod/music/app", { client_id: app.data.client_id });
  assert(set.ok && set.data.client_id === app.data.client_id, `marcar la app de música: ${JSON.stringify(set)}`);
  try {
    const view = await admin.call<{ app: { client_id: string; url: string | null } | null; members: { player_no: number }[] }>("GET", "/mod/music");
    assert(view.ok && view.data.app?.client_id === app.data.client_id && view.data.app.url === "https://music.example", "el grupo dice qué app es y dónde está");
    const member = new Api(baseUrl);
    await member.register(`conf ${randomUUID().slice(0, 6)}`);
    const outsider = new Api(baseUrl);
    await outsider.register(`conf ${randomUUID().slice(0, 6)}`);
    const me = await member.call<{ player_no: number }>("GET", "/me");
    assert(me.ok && me.data.player_no != null, "su número de jugador");

    const login = async (who: Api, clientId: string, redirect = cb) => {
      const verifier = b64u(randomBytes(48));
      const u = new URL("/oidc/authorize", baseUrl);
      const params = { response_type: "code", client_id: clientId, redirect_uri: redirect, scope: "openid profile", state: b64u(randomBytes(12)), nonce: b64u(randomBytes(12)), code_challenge: b64u(createHash("sha256").update(verifier).digest()), code_challenge_method: "S256" };
      for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
      const r = await fetch(u, { redirect: "manual" });
      const req = new URL(r.headers.get("location") ?? "about:blank").searchParams.get("autorizar");
      assert(!!req, "authorize lleva a la pantalla de permiso");
      const info = await who.call<{ error?: string }>("GET", `/oidc/request/${req}`);
      const d = await who.call<{ redirect: string }>("POST", `/oidc/request/${req}`, { approve: true });
      assert(d.ok, `decidir: ${JSON.stringify(d)}`);
      const back = new URL(d.data.redirect);
      return { info: info.ok ? info.data : null, code: back.searchParams.get("code"), error: back.searchParams.get("error"), verifier, redirect };
    };
    const exchange = async (clientId: string, l: { code: string | null; verifier: string; redirect: string }) => {
      const res = await fetch(new URL("/oidc/token", baseUrl), {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "authorization_code", code: l.code ?? "", redirect_uri: l.redirect, client_id: clientId, code_verifier: l.verifier }),
      });
      return { status: res.status, body: (await res.json()) as { access_token?: string; error?: string } };
    };
    const userinfo = async (token: string) => (await fetch(new URL("/oidc/userinfo", baseUrl), { headers: { Authorization: `Bearer ${token}` } })).status;

    // Quien no está en el grupo: la pantalla de permiso se lo dice y la app no recibe código.
    const no = await login(outsider, app.data.client_id);
    assert(no.info?.error === "not_in_group", `la pantalla de permiso dice not_in_group: ${JSON.stringify(no.info)}`);
    assert(!no.code && no.error === "access_denied", "la app recibe access_denied, sin código");
    // Los demás clientes siguen libres para todos.
    const free = await login(outsider, other.data.client_id, "https://juego.example/cb");
    assert(!!free.code && !free.info?.error, "a cualquier otro juego se entra como siempre");
    // Sin estar en el grupo, la sesión no dice dónde está la música.
    const s0 = await member.call<{ user: { music_url?: string } }>("POST", "/me/session");
    assert(s0.ok && s0.data.user.music_url === undefined, "sin grupo, la sesión no trae la música");

    // Dentro del grupo: entra, cambia el código y userinfo responde; y su sesión trae dónde está la app.
    const add = await admin.call<{ member: boolean }>("PUT", `/mod/music/members/${me.data.player_no}`);
    assert(add.ok && add.data.member, `meterlo en el grupo: ${JSON.stringify(add)}`);
    const unknown = await admin.call("PUT", "/mod/music/members/999999999");
    assert(!unknown.ok && unknown.status === 404, "un número que no existe → 404");
    const yes = await login(member, app.data.client_id);
    assert(!!yes.code && !yes.info?.error, `los del grupo entran: ${JSON.stringify(yes)}`);
    const tok = await exchange(app.data.client_id, yes);
    assert(tok.status === 200 && !!tok.body.access_token, `el código se cambia por tokens: ${JSON.stringify(tok.body)}`);
    assert((await userinfo(tok.body.access_token!)) === 200, "userinfo responde a los del grupo");
    const s1 = await member.call<{ user: { music_url?: string } }>("POST", "/me/session");
    assert(s1.ok && s1.data.user.music_url === "https://music.example/", `su sesión dice dónde está la música: ${JSON.stringify(s1.ok && s1.data.user.music_url)}`);
    const exp = await member.call<{ music: { member: boolean; since: number | null } | null }>("GET", "/me/export");
    assert(exp.ok && exp.data.music?.member === true && typeof exp.data.music.since === "number", "sale en su exportación");
    const listed = await admin.call<{ members: { player_no: number }[] }>("GET", "/mod/music");
    assert(listed.ok && listed.data.members.some((m) => m.player_no === me.data.player_no), "el fundador lo ve en la lista");

    // Al sacarlo: su token deja de valer al momento, un código ya dado tampoco se cambia y su sesión ya no trae la música.
    const pending = await login(member, app.data.client_id);
    assert(!!pending.code, "un código pedido justo antes de sacarlo");
    const del = await admin.call<{ member: boolean }>("DELETE", `/mod/music/members/${me.data.player_no}`);
    assert(del.ok && !del.data.member, "sacarlo del grupo");
    assert((await userinfo(tok.body.access_token!)) === 401, "su token deja de valer");
    const late = await exchange(app.data.client_id, pending);
    assert(late.status === 400 && late.body.error === "invalid_grant", "el código que ya tenía tampoco se cambia");
    const s2 = await member.call<{ user: { music_url?: string } }>("POST", "/me/session");
    assert(s2.ok && s2.data.user.music_url === undefined, "su sesión ya no trae la música");

    // Si se borra el cliente, deja de ser la app de música.
    await owner.call("DELETE", `/me/games/${app.data.client_id}`);
    const gone = await admin.call<{ app: unknown }>("GET", "/mod/music");
    assert(gone.ok && gone.data.app === null, "sin el cliente, no hay app de música");
    for (const a of [member, outsider]) await a.call("DELETE", "/me");
  } finally {
    await admin.call("PUT", "/mod/music/app", { client_id: previous });
    await owner.call("DELETE", "/me");
    await someone.call("DELETE", "/me");
  }
});

await scenario("juegos de fuera: ficha xenxo.json leída por el servidor, enlace /j/, revisión y moderación con motivos", async () => {
  const { createServer } = await import("node:http");
  const errOf = (r: { ok: boolean }) => (r.ok ? null : (r as unknown as { error: string }).error);
  const statusOf = (r: { ok: boolean }) => (r.ok ? 200 : (r as unknown as { status: number }).status);
  // Un «juego de fuera» de pruebas: sirve su xenxo.json (en local el servidor puede leer de localhost).
  let manifest: Record<string, unknown> = {};
  const server = createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(manifest));
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const manifestUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}/xenxo.json`;
  try {
    const dev = new Api(baseUrl);
    await dev.register(`conf ${randomUUID().slice(0, 6)}`);
    const model = await dev.upload(await makeBoxGlb({ segments: 2, color: [Math.random(), 0.3, 0.8, 1] }), "model");
    const cover = await dev.upload(makeCoverPng(320, 180, [Math.floor(Math.random() * 255), 30, 160]), "cover");
    assert(model.ok && cover.ok, "subidas");
    const created = await dev.call<{ project: { id: string; review: string } }>("POST", "/projects", {
      title: "Juego de fuera", summary: "", url: "https://juego-de-fuera.example.org/", ...(await freeSpot()), cover_hash: cover.data.hash, mesh_hash: model.data.hash,
    });
    assert(created.ok && created.data.project.review === "pending", "un proyecto nuevo espera revisión");
    const id = created.data.project.id;
    const catalog = async () => ((await (await fetch(new URL("/projects", baseUrl))).json()) as { projects: { id: string }[] }).projects.some((p) => p.id === id);
    assert(!(await catalog()), "sin revisar no sale en el catálogo");

    const base = {
      schema: "xenxo.game/0", name: { es: "Juego de fuera", en: "Outside game" }, description: { es: "Prueba", en: "Test" },
      category: "game3d", devices: ["pc"], multiplayer: false, ageRating: "all", monetization: { hasAds: true, hasPurchases: false },
      author: "Alguien", contact: "https://example.org", privacy: "https://juego-de-fuera.example.org/privacidad",
    };
    const slug = `fuera-${randomUUID().slice(0, 6)}`;
    const register = (body: Record<string, unknown> = {}) => dev.call<{ project: { slug: string; review: string; game: { host: string; embed: boolean; ageRating: string } } }>("POST", `/projects/${id}/game`, { manifest_url: manifestUrl, slug, ...body });

    manifest = { ...base, inventado: 1 };
    const invalid = await register();
    assert(!invalid.ok && invalid.error === "manifest_invalid", "una ficha con campos inventados se rechaza (con sus problemas)");
    manifest = { ...base, privacy: undefined };
    assert(errOf(await register()) === "privacy_required", "sin página de privacidad no se registra");
    manifest = { ...base, xenxo: { project: "otroproyecto" } };
    assert(errOf(await register()) === "manifest_mismatch", "una ficha que dice ser de otro proyecto se rechaza");
    manifest = { ...base, avatar: "none", xenxo: { clientId: "xg_noexiste123" } };
    assert(errOf(await register()) === "avatar_required", "con «Entrar con xenxo», el juego tiene que enseñar quién juega");
    manifest = base;
    assert(errOf(await register({ slug: "admin" })) === "bad_slug", "un enlace reservado no vale");
    manifest = { ...base, avatar: "character" };
    const okReg = await register();
    assert(okReg.ok && (okReg.data.project.game as unknown as { avatar: string }).avatar === "character", "la ficha guarda cómo se ve quien juega");
    assert(okReg.ok && okReg.data.project.slug === slug && okReg.data.project.game.host === "juego-de-fuera.example.org" && okReg.data.project.game.embed, `registrar la ficha: ${JSON.stringify(okReg)}`);
    const other = new Api(baseUrl);
    await other.register(`conf ${randomUUID().slice(0, 6)}`);
    assert(statusOf(await other.call("POST", `/projects/${id}/game`, { manifest_url: manifestUrl })) === 404, "nadie más registra la ficha de tu proyecto");

    const pub = await fetch(new URL(`/games/${slug}`, baseUrl));
    const g = (await pub.json()) as { project: { id: string; review: string; game: { monetization: { hasAds: boolean } } } };
    assert(pub.status === 200 && g.project.id === id && g.project.review === "pending" && g.project.game.monetization.hasAds, "xenxo.io/j/<slug> funciona al momento (como «no revisado»)");
    assert(!("review_note" in g.project), "la nota de revisión no es pública");

    // Moderación: solo moderadores (o la clave de administración).
    assert(statusOf(await dev.call("GET", "/mod/queue")) === 403, "una persona cualquiera no modera");
    const roles = await dev.call<{ moderator: boolean }>("GET", "/me/roles");
    assert(roles.ok && roles.data.moderator === false, "GET /me/roles");
    if (!adminKey) return console.log("    (sin XENXO_ADMIN_KEY: se omite la parte de moderación)");
    const mod = new Api(baseUrl);
    await mod.agentToken(adminKey);
    const queue = await mod.call<{ pending: { id: string }[] }>("GET", "/mod/queue");
    assert(queue.ok && queue.data.pending.some((p) => p.id === id), "el juego está en la cola de revisión");
    assert(errOf(await mod.call("POST", `/mod/projects/${id}/review`, { decision: "rejected" })) === "note_required", "rechazar exige motivo");
    assert((await mod.call("POST", `/mod/projects/${id}/review`, { decision: "rejected", note: "No carga en el móvil" })).ok, "rechazar con motivo");
    assert((await fetch(new URL(`/games/${slug}`, baseUrl))).status === 404, "rechazado, pierde su enlace propio");
    // Aprobado, su portada sale en los anuncios de fachada de Distrito Cero (el más nuevo, el primero).
    const cero = await XenxoClient.connect({ baseUrl, chunkId: "c_-1_-1" });
    const bbTo = (e: { components: Record<string, unknown> }) => (e.components["portal@1"] as { to?: { project_id?: string } } | undefined)?.to?.project_id;
    const shown = cero.next("DELTA", (m) => m.payload.changes.some((c) => c.kind === "upsert" && c.entity.entity_id === "billboard_1" && bbTo(c.entity) === id), 6000);
    assert((await mod.call("POST", `/mod/projects/${id}/review`, { decision: "approved" })).ok, "aprobar");
    assert(await catalog(), "aprobado, sale en el catálogo");
    const bbDelta = await shown;
    const bb = bbDelta.payload.changes.find((c) => c.kind === "upsert" && c.entity.entity_id === "billboard_1");
    cero.close();
    assert(bb?.kind === "upsert" && ((bb.entity.components["transform@1"] as { p: number[] }).p[1] ?? 0) > 12, "su portada sale en un anuncio de fachada de Distrito Cero (alto: no se cruza andando)");
    manifest = { ...base, ageRating: "+14" };
    const changed = await register();
    assert(changed.ok && changed.data.project.review === "pending", "cambiar la ficha la devuelve a revisión");
    assert(!(await catalog()), "y sale del catálogo hasta que se revise");
    const hide = await mod.call("POST", `/mod/projects/${id}/hide`, { note: "Prueba de ocultar: contenido no permitido" });
    assert(hide.ok, "ocultar con motivo");
    assert((await fetch(new URL(`/games/${slug}`, baseUrl))).status === 404, "oculto, su enlace deja de funcionar");
    const mine = await dev.call<{ projects: { id: string; status: string; review_note: string | null }[] }>("GET", "/me");
    const p = mine.ok ? mine.data.projects.find((x) => x.id === id) : undefined;
    assert(p?.status === "hidden" && p.review_note === "Prueba de ocultar: contenido no permitido", "su autor ve que está oculto y por qué");
    const log = await mod.call<{ log: { action: string; target_id: string }[] }>("GET", "/mod/log");
    assert(log.ok && ["review_approved", "hide"].every((a) => log.data.log.some((l) => l.action === a && l.target_id === id)), "cada decisión queda registrada");

    // Equipo de moderación: lo nombra el fundador (o la clave de administración), por número de jugador.
    const card = await dev.call<{ player_no: number | null }>("GET", "/me/card");
    const no = card.ok ? card.data.player_no : null;
    assert(no !== null, "la persona de prueba tiene número de jugador");
    assert(statusOf(await dev.call("PUT", `/mod/moderators/${no}`)) === 403, "nadie se nombra a sí mismo");
    assert((await mod.call("PUT", `/mod/moderators/${no}`)).ok, "nombrar moderación por número");
    const now = await dev.call<{ moderator: boolean; founder: boolean }>("GET", "/me/roles");
    assert(now.ok && now.data.moderator && !now.data.founder, "ya modera (y no es el fundador)");
    assert(statusOf(await dev.call("DELETE", `/mod/moderators/${no}`)) === 403, "moderar no da permiso para nombrar ni retirar");
    const team = await dev.call<{ moderators: { player_no: number | null }[] }>("GET", "/mod/moderators");
    assert(team.ok && team.data.moderators.some((m) => m.player_no === no), "sale en el equipo");
    assert((await mod.call("DELETE", `/mod/moderators/${no}`)).ok, "retirar de moderación");
    assert(statusOf(await dev.call("GET", "/mod/queue")) === 403, "retirada, ya no modera");
    const log2 = await mod.call<{ log: { action: string; target_id: string }[] }>("GET", "/mod/log");
    assert(log2.ok && ["moderator_add", "moderator_remove"].every((a) => log2.data.log.some((l) => l.action === a && l.target_id === `#${no}`)), "nombrar y retirar quedan en el registro");
  } finally {
    server.close();
  }
});

await scenario("jam: convocatoria con fechas, un juego por persona, votos con cuenta (nunca lo propio) y resultados al final", async () => {
  if (!adminKey) return console.log("    (sin XENXO_ADMIN_KEY: se omite: las jams las crea moderación)");
  const { createServer } = await import("node:http");
  const errOf = (r: { ok: boolean }) => (r.ok ? null : (r as unknown as { error: string }).error);
  const server = createServer((req, res) => {
    // Cada juego de prueba sirve su ficha en /<proyecto>/xenxo.json.
    const pid = (req.url ?? "").split("/")[1] ?? "";
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({
      schema: "xenxo.game/0", name: { es: "Juego de jam", en: "Jam game" }, description: { es: "Prueba", en: "Test" },
      category: "game2d", devices: ["pc", "mobile", "vr"], multiplayer: false, ageRating: "all", monetization: { hasAds: false, hasPurchases: false },
      author: "Alguien", contact: "https://example.org", privacy: "https://jam.example.org/privacidad", xenxo: { project: pid },
    }));
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const port = (server.address() as { port: number }).port;
  const mod = new Api(baseUrl);
  await mod.agentToken(adminKey);
  const made: { api: Api; id: string }[] = [];
  const project = async (api: Api, game: boolean) => {
    const model = await api.upload(await makeBoxGlb({ segments: 2, color: [Math.random(), 0.6, 0.2, 1] }), "model");
    const cover = await api.upload(makeCoverPng(320, 180, [Math.floor(Math.random() * 255), 90, 40]), "cover");
    assert(model.ok && cover.ok, "subidas");
    const c = await api.call<{ project: { id: string } }>("POST", "/projects", {
      title: "Juego de jam", summary: "", url: "https://jam.example.org/", ...(await freeSpot()), cover_hash: cover.data.hash, mesh_hash: model.data.hash,
    });
    assert(c.ok, `crear proyecto: ${JSON.stringify(c)}`);
    const id = c.data.project.id;
    made.push({ api, id });
    if (game) {
      const reg = await api.call("POST", `/projects/${id}/game`, { manifest_url: `http://127.0.0.1:${port}/${id}/xenxo.json`, slug: `jam-${randomUUID().slice(0, 8)}` });
      assert(reg.ok, `registrar la ficha: ${JSON.stringify(reg)}`);
    }
    assert((await mod.call("POST", `/mod/projects/${id}/review`, { decision: "approved" })).ok, "aprobar");
    return id;
  };
  const slug = `jam-${randomUUID().slice(0, 6)}`;
  try {
    const a = new Api(baseUrl);
    const b = new Api(baseUrl);
    await a.register(`conf ${randomUUID().slice(0, 6)}`);
    const voterB = (await b.register(`conf ${randomUUID().slice(0, 6)}`)).user.id;
    const gameA = await project(a, true);
    const gameA2 = await project(a, true);
    const plainB = await project(b, false);
    const gameB = await project(b, true);

    const now = Date.now();
    assert(errOf(await a.call("POST", "/mod/jams", { slug })) !== null, "una persona cualquiera no crea jams");
    const bad = await mod.call("POST", "/mod/jams", { slug, title: "Jam de prueba", theme: "Bucles", starts_at: now, ends_at: now - 1, voting_ends_at: now + 1 });
    assert(errOf(bad) === "bad_dates", "las fechas tienen que ir en orden");
    const created = await mod.call<{ jam: { phase: string } }>("POST", "/mod/jams", {
      slug, title: { es: "Jam de prueba", en: "Test jam" }, theme: { es: "Bucles", en: "Loops" },
      starts_at: new Date(now - 60_000).toISOString(), ends_at: now + 3_600_000, voting_ends_at: now + 7_200_000,
    });
    assert(created.ok && created.data.jam.phase === "submissions", `crear la jam: ${JSON.stringify(created)}`);
    const list = (await (await fetch(new URL("/jams", baseUrl))).json()) as { jams: { slug: string }[] };
    assert(list.jams.some((j) => j.slug === slug), "GET /jams la lista");

    const enter = (api: Api, id: string) => api.call("POST", `/jams/${slug}/entries`, { project_id: id });
    assert((await enter(a, gameA)).ok, "apuntar un juego propio");
    assert(errOf(await enter(a, gameA2)) === "jam_one_entry", "un juego por persona y jam");
    assert(errOf(await enter(a, gameB)) === "not_found", "no se apunta lo de otro");
    assert(errOf(await enter(b, plainB)) === "jam_needs_game", "sin ficha de juego no se apunta");
    assert((await enter(b, gameB)).ok, "B apunta el suyo");
    assert(errOf(await b.call("PUT", `/jams/${slug}/votes/${gameA}`, { stars: 5 })) === "jam_not_voting", "aún no se vota");

    // Cierra la inscripción: empieza la votación.
    assert((await mod.call("PATCH", `/mod/jams/${slug}`, { ends_at: Date.now() - 1 })).ok, "cerrar la inscripción");
    assert(errOf(await enter(a, gameA2)) === "jam_closed", "cerrada, no se apunta nada");
    assert(errOf(await a.call("PUT", `/jams/${slug}/votes/${gameA}`, { stars: 5 })) === "jam_own_vote", "nunca lo propio");
    assert(errOf(await b.call("PUT", `/jams/${slug}/votes/${gameA}`, { stars: 9 })) === "bad_message", "de 1 a 5 estrellas");
    assert((await b.call("PUT", `/jams/${slug}/votes/${gameA}`, { stars: 3 })).ok, "votar");
    assert((await b.call("PUT", `/jams/${slug}/votes/${gameA}`, { stars: 5 })).ok, "cambiar el voto");
    assert((await a.call("PUT", `/jams/${slug}/votes/${gameB}`, { stars: 2 })).ok, "A vota a B");
    const late = new Api(baseUrl);
    await late.register(`conf ${randomUUID().slice(0, 6)}`);
    assert(errOf(await late.call("PUT", `/jams/${slug}/votes/${gameA}`, { stars: 1 })) === "jam_account_too_new", "una cuenta recién hecha no vota");
    const during = (await (await fetch(new URL(`/jams/${slug}`, baseUrl))).json()) as { jam: { phase: string }; entries: { id: string }[]; results: unknown };
    assert(during.jam.phase === "voting" && during.entries.length === 2 && during.results === null, "mientras se vota no hay resultados");
    const mine = await b.call<{ votes: Record<string, number>; entries: { project_id: string }[]; can_vote: boolean }>("GET", `/jams/${slug}/mine`);
    assert(mine.ok && mine.data.votes[gameA] === 5 && mine.data.entries[0]?.project_id === gameB && mine.data.can_vote, "cada uno ve sus votos y lo suyo");

    // Acaba la votación: resultados.
    assert((await mod.call("PATCH", `/mod/jams/${slug}`, { ends_at: Date.now() - 2, voting_ends_at: Date.now() - 1 })).ok, "cerrar la votación");
    assert(errOf(await b.call("PUT", `/jams/${slug}/votes/${gameA}`, { stars: 1 })) === "jam_not_voting", "acabada, no se vota");
    const end = (await (await fetch(new URL(`/jams/${slug}`, baseUrl))).json()) as { jam: { phase: string }; results: { project_id: string; votes: number; average: number; rank: number }[] };
    const first = end.results[0];
    assert(end.jam.phase === "results" && first?.project_id === gameA && first.votes === 1 && first.average === 5 && first.rank === 1, `resultados: ${JSON.stringify(end)}`);
    assert(!JSON.stringify(end).includes(voterB), "nunca se publica quién votó");

    // Moderación saca un juego: con motivo, que ve su autor, y en el registro.
    assert(errOf(await mod.call("POST", `/mod/jams/${slug}/entries/${gameB}/remove`, {})) === "note_required", "sacar exige motivo");
    assert((await mod.call("POST", `/mod/jams/${slug}/entries/${gameB}/remove`, { note: "No es del tema" })).ok, "sacar con motivo");
    const minB = await b.call<{ entries: { removed_note: string | null }[] }>("GET", `/jams/${slug}/mine`);
    assert(minB.ok && minB.data.entries[0]?.removed_note === "No es del tema", "su autor ve el motivo");
    const exp = await b.call<{ jam_votes: { jam: string; stars: number }[] }>("GET", "/me/export");
    assert(exp.ok && exp.data.jam_votes.some((v) => v.jam === slug && v.stars === 5), "exportar incluye mis votos");
    assert((await mod.call("PATCH", `/mod/jams/${slug}`, { cancelled: true, note: "Prueba" })).ok, "cancelar");
    assert((await fetch(new URL(`/jams/${slug}`, baseUrl))).status === 404, "cancelada, no se ve");
  } finally {
    server.close();
    // Si algo falló a medias, que la jam de prueba no se quede abierta.
    await mod.call("PATCH", `/mod/jams/${slug}`, { cancelled: true });
    // Deja libres las parcelas del Arcade.
    for (const m of made) await m.api.call("DELETE", `/projects/${m.id}`);
  }
});

await scenario("Entrar con xenxo dentro de xenxo: el permiso viaja por postMessage al origen exacto del juego", async () => {
  const { createHash, randomBytes } = await import("node:crypto");
  const { createServer } = await import("node:http");
  const b64u = (b: Buffer) => b.toString("base64url");
  const dev = new Api(baseUrl);
  await dev.register(`conf ${randomUUID().slice(0, 6)}`);
  const cb = "https://juego.example/";
  const g = await dev.call<{ client_id: string }>("POST", "/me/games", { name: "Incrustado", redirect_uris: [cb] });
  const other = await dev.call<{ client_id: string }>("POST", "/me/games", { name: "Otro del mismo dominio", redirect_uris: [cb] });
  assert(g.ok && other.ok, "registrar juegos");
  // Su proyecto con ficha: xenxo.clientId dice cuál es su juego de «Entrar con xenxo».
  const model = await dev.upload(await makeBoxGlb({ segments: 2, color: [0.1, Math.random(), 0.9, 1] }), "model");
  const cover = await dev.upload(makeCoverPng(320, 180, [12, Math.floor(Math.random() * 255), 200]), "cover");
  assert(model.ok && cover.ok, "subidas");
  const pr = await dev.call<{ project: { id: string } }>("POST", "/projects", {
    title: "Incrustado", summary: "", url: cb, district: "pixel", parcel: await freeParcel("pixel"), cover_hash: cover.data.hash, mesh_hash: model.data.hash,
  });
  assert(pr.ok, "proyecto");
  const projectId = pr.data.project.id;
  const manifest = {
    schema: "xenxo.game/0", name: { es: "Incrustado", en: "Embedded" }, description: { es: "x", en: "x" }, category: "game2d", devices: ["pc"],
    multiplayer: false, ageRating: "all", monetization: { hasAds: false, hasPurchases: false }, author: "A", contact: "https://example.org",
    privacy: "https://juego.example/privacidad", xenxo: { clientId: g.data.client_id, project: projectId },
  };
  const server = createServer((_q, res) => res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(manifest)));
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  try {
    const reg = await dev.call("POST", `/projects/${projectId}/game`, { manifest_url: `http://127.0.0.1:${(server.address() as { port: number }).port}/xenxo.json`, slug: `inc-${randomUUID().slice(0, 6)}` });
    assert(reg.ok, `ficha: ${JSON.stringify(reg)}`);
  } finally {
    server.close();
  }
  const verifier = b64u(randomBytes(48));
  const params = (clientId: string) => ({
    response_type: "code", client_id: clientId, redirect_uri: cb, scope: "openid profile", state: "st1", nonce: "n1",
    code_challenge: b64u(createHash("sha256").update(verifier).digest()), code_challenge_method: "S256", project_id: projectId,
  });
  const embedded = (origin: string | null, body: Record<string, string>) =>
    fetch(new URL("/oidc/embedded", baseUrl), { method: "POST", headers: { "Content-Type": "application/json", ...(origin ? { Origin: origin } : {}) }, body: JSON.stringify(body) });
  assert((await embedded("https://evil.example", params(g.data.client_id))).status === 403, "solo la web de xenxo pide permisos para juegos incrustados");
  assert((await embedded("http://localhost:5173", params(other.data.client_id))).status === 400, "otro juego del mismo dominio no se cuela: solo el de la ficha");
  const r = await embedded("http://localhost:5173", params(g.data.client_id));
  const { request } = (await r.json()) as { request: string };
  assert(r.status === 200 && request?.startsWith("ar_"), "la web de xenxo recibe la petición");
  const player = new Api(baseUrl);
  await player.register(`conf ${randomUUID().slice(0, 6)}`);
  const info = await player.call<{ embedded: boolean; client: { host: string } }>("GET", `/oidc/request/${request}`);
  assert(info.ok && info.data.embedded && info.data.client.host === "juego.example", "la pantalla sabe que es un juego incrustado");
  const d = await player.call<{ redirect?: string; web_message?: { origin: string; params: Record<string, string> } }>("POST", `/oidc/request/${request}`, { approve: true });
  assert(d.ok && !d.data.redirect && d.data.web_message?.origin === "https://juego.example" && !!d.data.web_message.params.code && d.data.web_message.params.state === "st1", `respuesta por postMessage: ${JSON.stringify(d)}`);
  const tok = await fetch(new URL("/oidc/token", baseUrl), {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code: d.data.web_message!.params.code!, redirect_uri: cb, client_id: g.data.client_id, code_verifier: verifier }),
  });
  assert(tok.status === 200, "el juego cambia el código por sus tokens");
  // Por la puerta normal (navegación), web_message no se admite.
  const u = new URL("/oidc/authorize", baseUrl);
  const { project_id: _p, ...plain } = params(g.data.client_id);
  for (const [k, v] of Object.entries({ ...plain, response_mode: "web_message" })) u.searchParams.set(k, v);
  const loc = new URL((await fetch(u, { redirect: "manual" })).headers.get("location") ?? "about:blank");
  const bad = await new Api(baseUrl).call<{ error: string }>("GET", `/oidc/request/${loc.searchParams.get("autorizar")}`);
  assert(bad.ok && bad.data.error === "invalid_request", "web_message fuera de xenxo → invalid_request");
  await dev.call("DELETE", `/projects/${projectId}`);
});

await scenario("arranque: GET /boot trae en una petición lo que el panel pedía en seis (distritos, proyectos, jams, marcadores, quién hay e interruptores)", async () => {
  const r = await fetch(new URL("/boot", baseUrl));
  assert(r.ok, `GET /boot (${r.status})`);
  assert(/max-age=\d+/.test(r.headers.get("Cache-Control") ?? ""), "se puede guardar en la caché unos segundos");
  const b = (await r.json()) as {
    districts: { id: string; chunk_id: string; parcels: unknown[] }[];
    projects: { id: string }[];
    jams: unknown[];
    scores: { districts: { id: string; boards: unknown[] }[] };
    live: { online: number; agents_online: number; entities: number; recent_events: unknown[] } | null;
    flags: Record<string, boolean>;
    at: number;
  };
  const d = (await (await fetch(new URL("/districts", baseUrl))).json()) as { districts: { id: string }[] };
  assert(b.districts.length > 0 && d.districts.every((x) => b.districts.some((y) => y.id === x.id)), "los mismos distritos que /districts");
  assert(Array.isArray(b.projects) && Array.isArray(b.jams), "proyectos y jams");
  assert(b.scores.districts.some((x) => x.boards.length > 0), "los marcadores de los distritos");
  assert(b.live !== null && Number.isInteger(b.live.online) && b.live.entities > 0, "cuánta gente hay y qué hay construido");
  assert(["signups", "chat", "sandbox"].every((k) => typeof b.flags[k] === "boolean"), "los interruptores de emergencia");
  assert(!JSON.stringify(b).includes("usr_") || !/usr_[A-Za-z0-9_-]{6,}/.test(JSON.stringify(b)), "sin ids internos de nadie");
});

await scenario("quedadas: moderación anuncia un día y un sitio (con su jam, si va con una), sale en /boot sin datos de nadie, se cancela con motivo y lo raro se rechaza", async () => {
  const someone = new Api(baseUrl);
  await someone.register(`conf quedada ${randomUUID().slice(0, 6)}`);
  const at = Date.now() + 3 * 86_400_000;
  const meet = { starts_at: new Date(at).toISOString(), place: "arcade", spot: "gp", title: { es: "Carrera de prueba", en: "Test race" }, about: { es: "Todos a la parrilla", en: "Everyone to the grid" } };
  const denied = await someone.call("POST", "/mod/meetups", meet);
  assert(!denied.ok && denied.status === 403, "solo moderación anuncia quedadas");
  if (!adminKey) return console.log("    (sin XENXO_ADMIN_KEY: se omite el resto: las quedadas las anuncia moderación)");
  const mod = new Api(baseUrl);
  await mod.agentToken(adminKey);
  const bad = async (b: Record<string, unknown>, what: string) => {
    const r = await mod.call("POST", "/mod/meetups", { ...meet, ...b });
    assert(!r.ok && r.status >= 400 && r.status < 500, `${what} se rechaza (${JSON.stringify(r)})`);
  };
  await bad({ starts_at: new Date(Date.now() - 3_600_000).toISOString() }, "en el pasado");
  await bad({ starts_at: new Date(Date.now() + 200 * 86_400_000).toISOString() }, "con más de 120 días");
  await bad({ place: "agora" }, "en un distrito cerrado");
  await bad({ place: "nexo" }, "en el nexo (se va en solitario)");
  await bad({ title: "x" }, "sin título");
  await bad({ ends_at: at + 13 * 3_600_000 }, "de más de 12 horas");
  await bad({ spot: "../../x" }, "con un sitio raro");
  await bad({ jam: "no-existe-esta-jam" }, "con una jam que no existe");
  const made = await mod.call<{ meetup: { id: number; starts_at: number; ends_at: number; place: string; spot: string } }>("POST", "/mod/meetups", meet);
  assert(made.ok && made.data.meetup.starts_at === at && made.data.meetup.ends_at === at + 2 * 3_600_000 && made.data.meetup.spot === "gp", `anunciada, de dos horas si no se dice (${JSON.stringify(made)})`);
  const id = made.data.meetup.id;
  const boot = (await (await fetch(new URL("/boot", baseUrl))).json()) as { meetups?: { id: number; title: { es: string }; place: string }[] };
  const seen = boot.meetups?.find((m) => m.id === id);
  assert(!!seen && seen.title.es === "Carrera de prueba" && seen.place === "arcade", `sale en /boot (${JSON.stringify(boot.meetups)})`);
  assert(!/created_by|usr_|admin:/.test(JSON.stringify(boot.meetups)), "sin quién la anunció");
  const log = await mod.call<{ log: { action: string; target_id: string }[] }>("GET", "/mod/log");
  assert(!log.ok || log.data.log.some((l) => l.action === "meetup_create" && l.target_id === String(id)), "queda en el registro de moderación");
  const gone = await mod.call("DELETE", `/mod/meetups/${id}?note=${encodeURIComponent("se cambia de día")}`);
  assert(gone.ok, `se cancela (${JSON.stringify(gone)})`);
  const again = await mod.call("DELETE", `/mod/meetups/${id}`);
  assert(!again.ok && again.status === 404, "dos veces, no");
  const after = (await (await fetch(new URL("/boot", baseUrl))).json()) as { meetups?: { id: number }[] };
  assert(!(after.meetups ?? []).some((m) => m.id === id), "y ya no sale en /boot");
});

await scenario("contadores de visitas: sumas por día de visitas, vueltas, entradas, lugares, primeras carreras, clips compartidos y cuentas, con la etiqueta del enlace; solo los ve moderación", async () => {
  const guest = new Api(baseUrl, ((await (await fetch(new URL("/auth/guest", baseUrl), { method: "POST" })).json()) as { token: string }).token);
  const denied = await guest.call("GET", "/mod/stats");
  assert(!denied.ok && denied.status === 403, "sin moderación, nada");
  if (!adminKey) return console.log("    (sin XENXO_ADMIN_KEY: se omite)");
  const admin = new Api(baseUrl);
  await admin.agentToken(adminKey);
  type Rows = { rows: { day: string; event: string; tag: string; n: number }[] };
  const count = async (event: string, tag: string) => {
    const s = await admin.call<Rows>("GET", "/mod/stats?days=1");
    assert(s.ok, "GET /mod/stats");
    return s.data.rows.filter((r) => r.event === event && r.tag === tag).reduce((n, r) => n + r.n, 0);
  };
  const tag = `conf-${randomUUID().slice(0, 8)}`;
  // Lo que hayan dejado contado los escenarios de antes termina de apuntarse antes de mirar.
  await sleep(1200);
  const before = { odd: await count("visit", "-"), plaza: await count("place", "plaza") };
  // Una visita con su etiqueta, otra con una etiqueta que no vale (cae en «sin etiqueta») y una que no es la primera.
  assert((await fetch(new URL(`/boot?first=1&src=${tag}`, baseUrl))).ok, "visita con etiqueta");
  assert((await fetch(new URL(`/boot?first=1&src=${encodeURIComponent("<script>")}`, baseUrl))).ok, "visita con etiqueta rara");
  assert((await fetch(new URL(`/boot?src=${tag}`, baseUrl))).ok, "un refresco no es otra visita");
  // Entra en la plaza (cuenta la entrada, con la etiqueta, y el lugar) y crea una cuenta.
  const c = await XenxoClient.connect({ baseUrl, src: tag });
  const opts = await new Api(baseUrl).call<{ flow_id: string; options: never }>("POST", "/auth/passkey/register/options", { display_name: `conf ${tag.slice(5)}`, age_confirmed: true, accept_terms: "2026-11" });
  assert(opts.ok, "alta: opciones");
  const made = await new Api(baseUrl).call("POST", "/auth/passkey/register/verify", { flow_id: opts.data.flow_id, response: await new SoftwarePasskey("http://localhost:5173").create(opts.data.options), src: tag });
  assert(made.ok, "alta con etiqueta");
  c.close();
  // El Worker junta lo contado unos segundos antes de apuntarlo (en local, medio segundo).
  let visits = 0;
  for (let i = 0; i < 40 && visits < 1; i++) {
    await sleep(500);
    visits = await count("visit", tag);
  }
  assert(visits === 1, `una visita con la etiqueta (hay ${visits})`);
  assert((await count("visit", "-")) === before.odd + 1, "la etiqueta rara cuenta como visita sin etiqueta");
  assert((await count("enter", tag)) === 1, "una entrada al mundo con la etiqueta");
  assert((await count("place", "plaza")) === before.plaza + 1, "y en la plaza");
  assert((await count("signup", tag)) === 1, "una cuenta nueva con la etiqueta");
  // El embudo que solo sabe el navegador (net/funnel.ts de la web), en peticiones que ya hace: la
  // vuelta otro día en el primer arranque, y la primera carrera y los clips compartidos en el
  // arranque, en el WebSocket del nexo y la plaza o en el pase de un distrito (no en los dos).
  const tagF = `${tag}-f`;
  assert((await fetch(new URL(`/boot?first=1&back=1&src=${tagF}`, baseUrl))).ok, "visita de quien ya vino otro día");
  assert((await fetch(new URL(`/boot?race=1&clips=2&src=${tagF}`, baseUrl))).ok, "un arranque con lo pendiente del embudo");
  const newGuest = async () => ((await (await fetch(new URL("/auth/guest", baseUrl), { method: "POST" })).json()) as { token: string }).token;
  const g1 = await newGuest();
  (await XenxoClient.connect({ baseUrl, token: g1, src: tagF, funnel: { race: true, clips: 9 } })).close();
  // La misma sesión otra vez enseguida: no suma (nadie infla el contador a base de reconectar).
  (await XenxoClient.connect({ baseUrl, token: g1, src: tagF, funnel: { race: true, clips: 1 } })).close();
  // A un distrito (el Taller): con el pase.
  (await XenxoClient.connect({ baseUrl, token: await newGuest(), chunkId: "c_0_-1", src: tagF, funnel: { clips: 1 } })).close();
  let clips = 0;
  for (let i = 0; i < 40 && clips < 8; i++) {
    await sleep(500);
    clips = await count("clip", tagF);
  }
  assert(clips === 8, `clips compartidos: 2 del arranque, 5 como mucho de una vez y 1 del pase (hay ${clips})`);
  assert((await count("race", tagF)) === 2, "primeras carreras: la del arranque y la del WebSocket, no la repetida");
  assert((await count("return", tagF)) === 1, "una vuelta otro día");
  assert((await count("visit", tagF)) === 1, "y su visita");
  assert((await count("return", tag)) === 0, "sin back=1 no es una vuelta");
  const all = await admin.call<Rows>("GET", "/mod/stats?days=1");
  const raw = JSON.stringify(all.ok ? all.data : null);
  assert(!/usr_|g_[A-Za-z0-9_-]{6,}/.test(raw), "son sumas: ni cuentas ni sesiones");
});

await scenario("interruptores de emergencia: moderación cierra al momento el chat, la zona de pruebas y las altas (y los vuelve a abrir); queda en el registro", async () => {
  const guest = new Api(baseUrl, ((await (await fetch(new URL("/auth/guest", baseUrl), { method: "POST" })).json()) as { token: string }).token);
  const denied = await guest.call("PUT", "/mod/flags", { chat: false });
  assert(!denied.ok && denied.status === 403, "sin moderación, nada");
  if (!adminKey) return console.log("    (sin XENXO_ADMIN_KEY: se omite)");
  const admin = new Api(baseUrl);
  await admin.agentToken(adminKey);
  type Info = { flags: Record<string, boolean>; closed_at: Record<string, number>; changed?: string[] };
  const api = new Api(baseUrl);
  await api.register(`conf ${randomUUID().slice(0, 6)}`);
  const T = (p: [number, number, number]) => ({ p, r: [0, 0, 0, 1], s: [1, 1, 1], parent: null });
  const piece = { "transform@1": T([30, 0.5, 66]), "primitive@1": { shape: "box", size: [1, 1, 1], color: "#4fa3ff" } };
  try {
    const bad = await admin.call("PUT", "/mod/flags", { chat: "no" });
    assert(!bad.ok && bad.status === 400, "true o false, nada más");
    const shut = await admin.call<Info>("PUT", "/mod/flags", { chat: false, sandbox: false, signups: false, note: "prueba de conformidad" });
    assert(shut.ok && !shut.data.flags.chat && !shut.data.flags.sandbox && !shut.data.flags.signups, `cerrados (${JSON.stringify(shut)})`);
    assert(shut.data.changed?.length === 3 && shut.data.closed_at.chat! > Date.now() - 60_000, "dice qué ha cambiado y desde cuándo");
    // Chat: quien entra lo sabe (WELCOME.closed) y quien escribe recibe forbidden con su motivo.
    const me = await XenxoClient.connect({ baseUrl, token: api.token });
    assert(me.welcome.closed?.includes("chat"), `WELCOME.closed en la plaza (${JSON.stringify(me.welcome.closed)})`);
    const said = await me.chat("¿hay alguien?");
    assert(said.type === "ERROR" && said.payload.code === "forbidden" && (said.payload.detail as { reason?: string } | undefined)?.reason === "closed", `chat cerrado (${JSON.stringify(said.payload)})`);
    me.close();
    // Zona de pruebas (Taller): no se pone nada.
    const w = await XenxoClient.connect({ baseUrl, chunkId: "c_0_-1", token: api.token });
    assert(w.welcome.closed?.includes("sandbox"), "WELCOME.closed en el Taller");
    const put = await w.mutate({ op: "SPAWN", components: piece });
    assert(put.type === "ERROR" && put.payload.code === "forbidden" && (put.payload.detail as { reason?: string } | undefined)?.reason === "closed", `zona de pruebas cerrada (${JSON.stringify(put.payload)})`);
    w.close();
    // El nexo no tiene ni chat ni zona de pruebas: no dice nada.
    const n = await XenxoClient.connect({ baseUrl, chunkId: PLACES.nexo });
    assert(!n.welcome.closed, "en el nexo no hay nada que cerrar");
    n.close();
    // Altas: ni empezar una. Entrar con una cuenta que ya existe, sí.
    const reg = await new Api(baseUrl).call("POST", "/auth/passkey/register/options", { display_name: "conf cerrada", age_confirmed: true, accept_terms: "2026-11" });
    assert(!reg.ok && reg.status === 403 && reg.error === "signups_closed", `altas cerradas (${JSON.stringify(reg)})`);
    assert((await api.call("GET", "/me")).ok, "quien ya tiene cuenta sigue dentro");
    // El panel lo sabe por el arranque.
    let flags: Record<string, boolean> = {};
    for (let i = 0; i < 10 && flags.signups !== false; i++) {
      await sleep(300);
      flags = ((await (await fetch(new URL("/boot", baseUrl))).json()) as { flags: Record<string, boolean> }).flags;
    }
    assert(flags.signups === false && flags.chat === false, "GET /boot dice lo que hay cerrado");
  } finally {
    await admin.call("PUT", "/mod/flags", { chat: true, sandbox: true, signups: true });
  }
  const open = await admin.call<Info>("GET", "/mod/flags");
  assert(open.ok && open.data.flags.chat && open.data.flags.sandbox && open.data.flags.signups && !Object.keys(open.data.closed_at).length, "abiertos otra vez");
  const me = await XenxoClient.connect({ baseUrl, token: api.token });
  assert(!me.welcome.closed, "WELCOME sin nada cerrado");
  const said = await me.chat("ya se puede");
  assert(said.type === "CHAT_MSG", "el chat vuelve");
  me.close();
  const w = await XenxoClient.connect({ baseUrl, chunkId: "c_0_-1", token: api.token });
  const put = await w.mutate({ op: "SPAWN", components: piece });
  assert(put.type === "ACK", `la zona de pruebas vuelve (${JSON.stringify(put.payload)})`);
  await w.mutate({ op: "DESPAWN", entity_id: put.payload.entity_id, base_rev: 1 });
  w.close();
  const log = await admin.call<{ log: { action: string; target_type: string; target_id: string; note: string | null }[] }>("GET", "/mod/log");
  assert(log.ok && log.data.log.some((l) => l.action === "flag_close" && l.target_id === "chat" && l.note === "prueba de conformidad") && log.data.log.some((l) => l.action === "flag_open" && l.target_id === "chat"), "cada cambio, en el registro de moderación");
}, 30_000);

await scenario("copia propia: con su permiso, el Directory sale por páginas (sin claves privadas) y cada lugar con lo de la gente; lo restaurado se comprueba", async () => {
  const guest = new Api(baseUrl, ((await (await fetch(new URL("/auth/guest", baseUrl), { method: "POST" })).json()) as { token: string }).token);
  const denied = await guest.call("GET", "/admin/backup");
  assert(!denied.ok && denied.status === 403, "un invitado no ve la copia");
  assert(!(await new Api(baseUrl).call("GET", "/admin/backup/directory/users")).ok, "sin clave, tampoco");
  const user = new Api(baseUrl);
  await user.register(`conf ${randomUUID().slice(0, 6)}`);
  assert(httpStatus(await user.call("GET", "/admin/backup")) === 403 && httpStatus(await user.call("POST", "/admin/restore/directory/users", { rows: [] })) === 403, "una cuenta cualquiera, tampoco");
  if (!adminKey) return console.log("    (sin XENXO_ADMIN_KEY: se omite)");
  const admin = new Api(baseUrl);
  await admin.agentToken(adminKey);
  const man = await admin.call<{ directory: { table: string; rows: number }[]; chunks: string[] }>("GET", "/admin/backup");
  // Fuera de local, la clave de administración no sirve para esto: hace falta una con el permiso `backup`.
  if (!man.ok && man.status === 403) return console.log("    (esta clave no tiene el permiso backup: se omite)");
  assert(man.ok, "GET /admin/backup");
  const tables = man.data.directory.map((t) => t.table);
  assert(tables.includes("users") && tables.includes("projects") && tables.includes("oidc_secrets"), "las tablas con lo de la gente");
  assert(!tables.some((t) => ["oidc_keys", "node_key", "flows", "oidc_pending"].includes(t)), "sin claves privadas ni lo que caduca solo");
  assert(man.data.chunks.includes(PLACES.plaza) && man.data.chunks.includes(PLACES.nexo), "y todos los lugares");
  assert(httpStatus(await admin.call("GET", "/admin/backup/directory/oidc_keys")) === 404, "una tabla que no va en la copia no se puede pedir");
  // Por páginas, sin repetir filas.
  type Page = { rows: { id: string }[]; next: number | null };
  const p1 = await admin.call<Page>("GET", "/admin/backup/directory/users?limit=2");
  assert(p1.ok && p1.data.rows.length === 2 && p1.data.next !== null, "primera página");
  const p2 = await admin.call<Page>("GET", `/admin/backup/directory/users?after=${p1.data.next}&limit=2`);
  assert(p2.ok && p2.data.rows.length > 0 && !p2.data.rows.some((r) => p1.data.rows.some((q) => q.id === r.id)), "la siguiente sigue donde quedó");
  // Un lugar: lo que ha puesto la gente (nada del sistema).
  const dump = await admin.call<{ chunk: string; entities: { owner: string }[]; stands: unknown[]; chat: unknown[] }>("GET", `/admin/backup/chunk/${PLACES.plaza}`);
  assert(dump.ok && dump.data.chunk === PLACES.plaza && Array.isArray(dump.data.chat) && dump.data.entities.every((e) => e.owner !== "system"), "el volcado de la plaza");
  assert(httpStatus(await admin.call("GET", "/admin/backup/chunk/c_77_77")) === 404, "un lugar inventado no existe");
  // Restaurar: filas (solo tablas y columnas de la copia), un archivo (se comprueba su hash y se mide) y un lugar.
  const day = "2000-01-01";
  const row = { day, event: "visit", tag: `conf-${randomUUID().slice(0, 6)}`, n: 7, columna_inventada: "x" };
  const put = await admin.call<{ written: number }>("POST", "/admin/restore/directory/stats", { rows: [row] });
  assert(put.ok && put.data.written === 1, `restaurar una fila (${JSON.stringify(put)})`);
  let found = false;
  for (let after = 0, i = 0; i < 50 && !found; i++) {
    const page = await admin.call<{ rows: { day: string; tag: string; n: number }[]; next: number | null }>("GET", `/admin/backup/directory/stats?after=${after}`);
    assert(page.ok, "leer stats");
    found = page.data.rows.some((r) => r.day === day && r.tag === row.tag && r.n === 7);
    if (page.data.next === null) break;
    after = page.data.next;
  }
  assert(found, "la fila restaurada está");
  assert(httpStatus(await admin.call("POST", "/admin/restore/directory/oidc_keys", { rows: [] })) === 404, "no se restaura una tabla que no va en la copia");
  assert(httpStatus(await admin.call("POST", "/admin/restore/directory/stats", { rows: [{ day, event: "visit", tag: { $ne: 1 }, n: 1 }] })) === 400, "un valor que no es texto ni número, no");
  const glb = await makeBoxGlb({ color: [Math.random(), Math.random(), Math.random(), 1] });
  const hex = createHash("sha256").update(glb).digest("hex");
  const asset = (h: string, kind: string) =>
    fetch(new URL(`/admin/restore/asset/${h}`, baseUrl), {
      method: "PUT",
      headers: { Authorization: `Bearer ${admin.token}`, "Content-Type": "model/gltf-binary", "X-Asset-Meta": encodeURIComponent(JSON.stringify({ kind, tris: "999999" })) },
      body: glb as Uint8Array<ArrayBuffer>,
    });
  assert((await asset("0".repeat(64), "model")).status === 422, "un archivo que no es el de su hash, no");
  assert((await asset(hex, "virus")).status === 400, "ni uno sin saber para qué era");
  assert((await asset(hex, "model")).status === 201, "el archivo vuelve");
  const meta = (await (await fetch(new URL(`/assets/${hex}/meta`, baseUrl))).json()) as { customMetadata: { tris: string; kind: string } };
  assert(meta.customMetadata.kind === "model" && meta.customMetadata.tris !== "999999" && Number(meta.customMetadata.tris) > 0, "y sus medidas las pone el servidor, no la copia");
  const wrong = await admin.call("POST", `/admin/restore/chunk/${PLACES.plaza}`, { ...dump.data, chunk: "c_0_-1" });
  assert(!wrong.ok && wrong.status === 400, "la copia de otro lugar no entra aquí");
  const back = await admin.call<{ entities: number }>("POST", `/admin/restore/chunk/${PLACES.plaza}`, dump.data);
  assert(back.ok && back.data.entities === dump.data.entities.length, "la plaza, restaurada con lo mismo que tenía");
  const again = await admin.call<{ entities: unknown[] }>("GET", `/admin/backup/chunk/${PLACES.plaza}`);
  assert(again.ok && again.data.entities.length === dump.data.entities.length, "y queda igual");
  assert((await admin.call("POST", "/admin/restore/finish", {})).ok, "al acabar se vuelve a colocar el escaparate");
}, 30_000);

await scenario("día de corte: cuando el plan gratuito corta, la API contesta 503 over_capacity y /health lo dice (en local, simulado)", async () => {
  const h0 = (await (await fetch(new URL("/health", baseUrl))).json()) as { ok: boolean; capacity?: string };
  assert(h0.ok && h0.capacity === undefined, "en un día normal, /health no dice nada de cupos");
  if (!adminKey) return console.log("    (sin XENXO_ADMIN_KEY: se omite)");
  const admin = new Api(baseUrl);
  await admin.agentToken(adminKey);
  const on = await admin.call("POST", "/admin/capacity", { full: true });
  if (!on.ok) return console.log("    (solo se simula en local: se omite)");
  try {
    const h = (await (await fetch(new URL("/health", baseUrl))).json()) as { capacity?: string; until?: number };
    assert(h.capacity === "full" && h.until! > Date.now() && h.until! <= Date.now() + 86_400_000, `/health dice que está lleno y hasta cuándo (${JSON.stringify(h)})`);
    const g = await fetch(new URL("/auth/guest", baseUrl), { method: "POST" });
    const body = (await g.json()) as { error: string; until: number };
    assert(g.status === 503 && body.error === "over_capacity" && body.until === h.until, "las peticiones contestan 503 over_capacity");
    assert(Number(g.headers.get("Retry-After")) >= 60, "con Retry-After");
    assert((await fetch(new URL("/boot", baseUrl))).status === 503, "también el arranque");
  } finally {
    await admin.call("POST", "/admin/capacity", { full: false });
  }
  const h1 = (await (await fetch(new URL("/health", baseUrl))).json()) as { capacity?: string };
  assert(h1.capacity === undefined && (await fetch(new URL("/auth/guest", baseUrl), { method: "POST" })).ok, "y al volver, todo sigue");
});

await scenario("limpieza: lo subido que nada usa se borra pasados 7 días; lo que se usa, no", async () => {
  if (!adminKey) return console.log("    (sin XENXO_ADMIN_KEY: se omite)");
  const user = new Api(baseUrl);
  await user.register(`conf ${randomUUID().slice(0, 6)}`);
  const color = (): [number, number, number, number] => [Math.random(), Math.random(), Math.random(), 1];
  const worn = await user.upload(await makeBoxGlb({ color: color() }), "avatar");
  const loose = await user.upload(await makeBoxGlb({ segments: 3, color: color() }), "avatar");
  // Portada única: una igual podría ser la de un proyecto que sí existe (y entonces no se toca).
  const cover = await user.upload(makeCoverPng(320, 180, [Math.floor(Math.random() * 255), Math.floor(Math.random() * 255), 77]), "cover");
  assert(worn.ok && loose.ok && cover.ok, "subidas");
  assert((await user.call("POST", "/me/avatar", { hash: worn.data.hash })).ok, "ponerse el primero");
  const admin = new Api(baseUrl);
  await admin.agentToken(adminKey);
  const now = await admin.call<{ marked: number }>("POST", "/admin/cleanup", {});
  assert(now.ok, "POST /admin/cleanup");
  const status = async (hash: string) => {
    const r = await fetch(new URL(`/assets/${hash.slice(7)}`, baseUrl));
    await r.arrayBuffer();
    return r.status;
  };
  assert((await status(loose.data.hash)) === 200, "recién subido, aún no se borra");
  const later = await admin.call<{ marked: number; deleted: number }>("POST", "/admin/cleanup", { now: Date.now() + 8 * 86_400_000 });
  assert(later.ok && later.data.marked >= 2, `debería marcar al menos 2, llegó ${JSON.stringify(later)}`);
  assert((await status(loose.data.hash)) === 404, "el personaje que no usa nadie debería borrarse");
  assert((await status(cover.data.hash)) === 404, "la portada sin proyecto debería borrarse");
  assert((await status(worn.data.hash)) === 200, "el personaje puesto no se toca");
  const guest = new Api(baseUrl);
  const denied = await guest.call("POST", "/admin/cleanup", {});
  assert(!denied.ok && denied.status === 403, "solo moderación puede lanzar la limpieza");
});

console.log(failed ? `\n${failed} escenario(s) fallaron.` : "\nTodo conforme.");
process.exit(failed ? 1 : 0);
