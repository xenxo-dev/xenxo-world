/**
 * Los manillares de los demás en las tirolinas: unos cuantos, montados y escondidos (Gadgets.tsx), que
 * cada avatar que va por un cable se pone en las manos en su propio frame (Avatars.tsx).
 */
import type { Object3D } from "three";

const pool: Object3D[] = [];
let used = 0;

export function addHandle(o: Object3D) {
  o.visible = false;
  pool.push(o);
  return () => void pool.splice(pool.indexOf(o), 1);
}

/** Alguien va por un cable en (x, y, z), hacia (fx, fz): su manillar (si queda alguno). */
export function riderHandle(x: number, y: number, z: number, fx: number, fz: number) {
  const o = pool[used];
  if (!o) return;
  used++;
  o.visible = true;
  o.position.set(x, y, z);
  o.rotation.set(0, Math.atan2(fx, fz), 0);
}

/** Una vez por frame: se esconden los que nadie ha pedido desde la última. */
export function sweepHandles() {
  for (let i = used; i < pool.length; i++) pool[i]!.visible = false;
  used = 0;
}
