/**
 * Dónde ponerse para estar al lado de alguien («Ir» en «Quién está aquí», «Ir con» un amigo:
 * world/meet.ts). Sin nada del navegador: se prueba en Node (test:guide).
 */

/** De los ojos a los pies (lo que llega en la pose es la cabeza). */
const EYE = 1.6;
/** A esta distancia de la otra persona, en la línea que os une, mirándola (m). */
export const BESIDE_M = 1.4;
/**
 * Dónde ponerse para estar al lado de alguien cuya cabeza está en (px, py, pz), viniendo de (x, z):
 * a BESIDE_M en la línea que os une y mirándola. El yaw es en grados (el jugador mira hacia −Z con 0).
 */
export function besideOf(px: number, py: number, pz: number, x: number, z: number): { p: [number, number, number]; yaw: number } {
  let dx = x - px;
  let dz = z - pz;
  const d = Math.hypot(dx, dz);
  if (d < 0.1) {
    dx = 0;
    dz = 1;
  } else {
    dx /= d;
    dz /= d;
  }
  const bx = px + dx * BESIDE_M;
  const bz = pz + dz * BESIDE_M;
  const yaw = Math.atan2(-(px - bx), -(pz - bz));
  return { p: [bx, Math.max(0, py - EYE), bz], yaw: (yaw * 180) / Math.PI };
}
