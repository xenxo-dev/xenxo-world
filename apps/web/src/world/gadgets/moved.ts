/**
 * Lo que se dibuja moviéndose (`mover@1`) o cayéndose (`crumble@1`), §9 undecies: cada entidad apunta aquí
 * su grupo (Entities.tsx) y, una vez por imagen, se lleva cada uno a donde está a la hora del servidor.
 * Lo llama el jugador justo después de mover su cuerpo, con la misma hora: así quien va encima de algo
 * que se mueve no baila respecto a ello.
 */
import type * as THREE from "three";
import { moverAt, moverRest, type MoverDef } from "@xenxo/protocol";
import { crumbleState, gadgetMs } from "./physics";

export interface Moved {
  id: string;
  g: THREE.Object3D;
  /** Su sitio en reposo (m, en el lugar), su giro (rad) y su escala. */
  x: number;
  y: number;
  z: number;
  yaw: number;
  s: readonly [number, number, number];
  def: MoverDef | null;
  crumble: boolean;
}

const all = new Set<Moved>();
export function addMoved(m: Moved): () => void {
  m.g.rotation.order = "YXZ";
  all.add(m);
  return () => all.delete(m);
}

const _at = moverRest();
/** Lo que tarda en desaparecer lo que se cae (s) y en volver a asomar (s). */
const GONE_S = 1.3;
const BACK_S = 0.3;
const backAt = new WeakMap<Moved, number>();

export function drawMoved() {
  if (!all.size) return;
  const ms = gadgetMs();
  for (const m of all) {
    const g = m.g;
    let dx = 0, dy = 0, dz = 0, yaw = m.yaw, roll = 0, pitch = 0, k = 1;
    if (m.def) {
      moverAt(m.def, ms, m.yaw, _at);
      dx = _at.dx;
      dy = _at.dy;
      dz = _at.dz;
      yaw += _at.yaw;
      roll = _at.roll;
    }
    let seen = true;
    if (m.crumble) {
      const c = crumbleState(m.id);
      if (c.fell > 0) {
        // Se descuelga de un lado y cae.
        const t = c.fell;
        dy -= 8 * t * t;
        pitch = Math.min(1.4, t * 1.7);
        roll += t * 0.5;
        seen = t < GONE_S;
        backAt.set(m, ms);
      } else {
        const back = (ms - (backAt.get(m) ?? -1e9)) / 1000;
        if (back < BACK_S) k = 0.3 + 0.7 * (back / BACK_S);
        if (c.shake > 0) {
          // Tiembla cada vez más y va cediendo.
          const a = 0.012 + 0.03 * c.shake;
          dx += Math.sin(ms * 0.081) * a;
          dz += Math.cos(ms * 0.097) * a;
          dy -= 0.06 * c.shake * c.shake;
          roll += Math.sin(ms * 0.06) * 0.02 * c.shake;
        }
      }
    }
    g.visible = seen;
    if (!seen) continue;
    g.position.set(m.x + dx, m.y + dy, m.z + dz);
    g.rotation.set(pitch, yaw, roll);
    g.scale.set(m.s[0] * k, m.s[1] * k, m.s[2] * k);
  }
}
