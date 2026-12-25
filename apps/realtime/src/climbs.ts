/**
 * Las torres que se suben (`climb@1`, docs/PROTOCOL.md §9 undecies), tal como se siembran: lo que se ve,
 * lo que se pisa, lo que bota, sopla, se mueve, se cae y las tirolinas. Todo viene de la forja
 * (tools/forge/trastorre.py → district-climbs.json), en metros desde el pie de la torre.
 *
 * El servidor no mueve nada de esto: cada cliente lo calcula con la hora del servidor (movers.ts del
 * protocolo). Lo único que lleva es la cuenta de hasta dónde sube cada cual (activities.ts → stepClimb).
 */
import type { MoverDef } from "@xenxo/protocol";
import climbs from "./district-climbs.json";
import { r3, yaw, type Seeded, type V3 } from "./places";

type Box7 = [number, number, number, number, number, number, number];

export interface ClimbFile {
  id: string;
  /** El pie de la torre (coordenadas del lugar); todo lo demás, respecto a él. */
  p: V3;
  radius: number;
  height: number;
  stages: { y: number; grade: "easy" | "medium" | "hard" | "expert"; name: Record<string, string>; at: V3; yaw: number }[];
  /** `boxes`: lo que abulta, respecto a él (lo que está lejos de la torre: la puerta de la entrada). */
  props: { piece: string; p: V3; yaw: number; near?: number; boxes?: Box7[] }[];
  solids: Box7[];
  /** Sillas: su asiento (una caja aparte), para poder sentarse. */
  seats?: Box7[];
  bounces: { p: V3; yaw: number; half: [number, number]; up: number; keep: number; sound?: string; push?: [number, number] }[];
  winds: { p: V3; yaw: number; half: V3; v: V3; look?: string; gust?: { every: number; on: number; phase: number } }[];
  zips: { p: V3; to: V3; speed: number }[];
  movers: { id: string; piece: string; p: V3; yaw: number; scale?: number; half?: V3; boxes?: Box7[]; mover?: Partial<MoverDef> & { hit?: number }; crumble?: { after: number; back: number } }[];
}

type Lods = { hash: string; media: "model/gltf-binary"; tris: number }[];

export const climbsOf = (district: string): ClimbFile[] => ((climbs as unknown as Record<string, ClimbFile[] | undefined>)[district] ?? []);

/** Cuántas cajas van en cada entidad (el tope de `colliders@1` es 128). */
const BOXES = 100;

/** Las entidades de una torre. `lodsOf`: los niveles de un modelo de la forja (sin modelos, en las pruebas: `null`). */
export function climbSeed(prefix: string, c: ClimbFile, lodsOf: (piece: string) => Lods | null): Seeded[] {
  const out: Seeded[] = [];
  const t = `${prefix}_${c.id}`;
  const at = (p: V3): V3 => [r3(c.p[0] + p[0]), r3(c.p[1] + p[1]), r3(c.p[2] + p[2])];
  const add = (id: string, p: V3, deg: number, components: Record<string, unknown>, scale = 1) =>
    out.push({ id, components: { "transform@1": { p: at(p), r: yaw(deg), s: [scale, scale, scale], parent: null }, ...components } as Seeded["components"] });
  const mesh = (piece: string, near?: number) => {
    const lods = lodsOf(piece);
    return lods ? { "mesh@1": { lods, ...(near ? { near } : {}) } } : {};
  };
  add(t, [0, 0, 0], 0, {
    "climb@1": { id: c.id, radius: c.radius, height: c.height, stages: c.stages.map((s) => ({ y: s.y, grade: s.grade, name: s.name, at: at(s.at), yaw: s.yaw })) },
  });
  c.props.forEach((p, n) => add(`${t}_prop_${n + 1}`, p.p, p.yaw, { ...mesh(p.piece, p.near), ...(p.boxes ? { "colliders@1": { boxes: p.boxes } } : {}) }));
  for (let i = 0; i < c.solids.length; i += BOXES) add(`${t}_solid_${i / BOXES + 1}`, [0, 0, 0], 0, { "colliders@1": { boxes: c.solids.slice(i, i + BOXES) } });
  (c.seats ?? []).forEach((b, n) => add(`${t}_seat_${n + 1}`, [b[0], b[1], b[2]], b[6], { "collider@1": { shape: "box", half_extents: [b[3], b[4], b[5]], trigger: false, seat: true } }));
  c.bounces.forEach((b, n) =>
    add(`${t}_bounce_${n + 1}`, b.p, b.yaw, { "bounce@1": { up: b.up, keep: b.keep, half: b.half, ...(b.push ? { push: b.push } : {}), ...(b.sound ? { sound: b.sound } : {}) } }),
  );
  c.winds.forEach((w, n) => add(`${t}_wind_${n + 1}`, w.p, w.yaw, { "wind@1": { half: w.half, v: w.v, ...(w.gust ? { gust: w.gust } : {}), ...(w.look ? { look: w.look } : {}) } }));
  c.zips.forEach((z, n) => add(`${t}_zip_${n + 1}`, z.p, 0, { "zipline@1": { to: z.to, speed: z.speed } }));
  for (const m of c.movers) {
    const s = m.scale ?? 1;
    add(
      `${t}_${m.id}`, m.p, m.yaw,
      {
        ...mesh(m.piece),
        // Las cajas van a su tamaño de verdad: con la escala de la entidad, se deshace.
        ...(m.half ? { "collider@1": { shape: "box", half_extents: m.half.map((v) => r3(v / s)) as V3, trigger: false } } : {}),
        ...(m.boxes ? { "colliders@1": { boxes: m.boxes.map((b) => [...b.slice(0, 6).map((v) => r3(v / s)), b[6]]) } } : {}),
        ...(m.mover ? { "mover@1": { phase: 0, ...m.mover } } : {}),
        ...(m.crumble ? { "crumble@1": m.crumble } : {}),
      },
      s,
    );
  }
  return out;
}
