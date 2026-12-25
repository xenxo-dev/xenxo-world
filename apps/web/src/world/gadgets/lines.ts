/**
 * Las tirolinas del lugar (`zipline@1`, docs/PROTOCOL.md §9 undecies): dónde está cada cable. El que
 * se cuelga de él es el parkour (world/parkour/moves.ts, `zip`). Sin Three.js ni nada del navegador.
 */
import { TransformV1, ZiplineV1 } from "@xenxo/protocol";
import { world } from "../../net/world-store";

export interface Line {
  id: string;
  /** De dónde sale el cable y su dirección (unidad, con su caída). */
  ax: number;
  ay: number;
  az: number;
  dx: number;
  dy: number;
  dz: number;
  len: number;
  /** Lo largo en horizontal (m) y la dirección en planta (unidad). */
  flat: number;
  fx: number;
  fz: number;
  speed: number;
  /** Lo que cuelga por en medio (m). */
  sag: number;
}

let lines: Line[] = [];
let seen = -1;
let seenPlace = "";

export function zipLines(): readonly Line[] {
  const v = world.getEntitiesVersion();
  if (v === seen && seenPlace === world.chunkId) return lines;
  seen = v;
  seenPlace = world.chunkId;
  const out: Line[] = [];
  for (const e of world.entities.values()) {
    const raw = e.components["zipline@1"];
    if (raw === undefined) continue;
    const z = ZiplineV1.safeParse(raw);
    const t = TransformV1.safeParse(e.components["transform@1"]);
    if (!z.success || !t.success) continue;
    const [ox, oz] = world.offsetOf(e.chunk_id);
    const [x, y, zz] = z.data.to;
    const len = Math.hypot(x, y, zz);
    const flat = Math.hypot(x, zz);
    if (len < 2 || flat < 1) continue;
    out.push({
      id: e.entity_id, ax: t.data.p[0] + ox, ay: t.data.p[1], az: t.data.p[2] + oz,
      dx: x / len, dy: y / len, dz: zz / len, len, flat, fx: x / flat, fz: zz / flat, speed: z.data.speed, sag: Math.min(1.2, len * 0.03),
    });
  }
  lines = out;
  return lines;
}

/** Por qué cable va quien está ahí (visto desde fuera: su pose dice que va por uno), con el punto en `out`; o null. */
export function lineNear(x: number, z: number, out: { x: number; y: number; z: number }): Line | null {
  let best: Line | null = null, far = 1.5, s = 0;
  for (const l of zipLines()) {
    const rx = x - l.ax, rz = z - l.az;
    const along = rx * l.fx + rz * l.fz;
    if (along < -1 || along > l.flat + 1) continue;
    const off = Math.abs(rx * l.fz - rz * l.fx);
    if (off >= far) continue;
    best = l;
    far = off;
    s = (Math.min(l.flat, Math.max(0, along)) / l.flat) * l.len;
  }
  if (best) linePoint(best, s, out);
  return best;
}

/** Un punto del cable, a `s` m de su principio (con su comba). */
export function linePoint(l: Line, s: number, out: { x: number; y: number; z: number }) {
  const u = Math.min(1, Math.max(0, s / l.len));
  out.x = l.ax + l.dx * s;
  out.y = l.ay + l.dy * s - l.sag * 4 * u * (1 - u);
  out.z = l.az + l.dz * s;
  return out;
}
