/**
 * Los textos 3D del lugar: el que está tan lejos que no se lee, no se dibuja.
 *
 * Cada texto es una llamada de dibujo de las caras (troika pone sus números uno a uno, en cada imagen) y en un
 * distrito hay más de cien: los números de las parcelas de la otra punta, a doscientos metros, medían dos
 * píxeles y entre todos costaban un tercio de la imagen (en un PC de verdad, varios milisegundos).
 *
 * Se apuntan solos al componerse (font.ts) y se quitan solos al salir de la escena. Se esconden con su capa y
 * no con `visible`, que lo usan otros (Entities.tsx → Fader).
 */
import type * as THREE from "three";

type FarText = THREE.Object3D & { fontSize?: number | string };

const texts = new Set<FarText>();
/** Un texto que se compone. */
export const addText = (t: THREE.Object3D) => void texts.add(t);
export const isText = (o: THREE.Object3D) => texts.has(o);

/** Con la letra más baja que esto (píxeles de verdad), no hay quien lo lea. */
export const MIN_PX = 4.5;
/** Lo que ocupa un metro a un metro de distancia en las gafas (unos 25 píxeles por grado). */
export const XR_PX = 1400;
/** Cada cuánto se repasa (ms). */
const EVERY_MS = 150;
let last = -1e9;

/** Repasa qué textos se dibujan para quien mira desde (`x`, `y`, `z`). `px`: lo que ocupa un metro a un metro de distancia. */
export function cullTexts(x: number, y: number, z: number, px: number, now: number) {
  if (now - last < EVERY_MS && now >= last) return;
  last = now;
  for (const t of texts) {
    let top: THREE.Object3D = t;
    while (top.parent) top = top.parent;
    const e = t.matrixWorld.elements;
    const size = (Number(t.fontSize) || 0.1) * Math.hypot(e[4]!, e[5]!, e[6]!);
    if (!(top as THREE.Scene).isScene) {
      texts.delete(t);
      t.layers.enable(0);
    } else if (Math.hypot(e[12]! - x, e[13]! - y, e[14]! - z) > (size * px) / MIN_PX) t.layers.disable(0);
    else t.layers.enable(0);
  }
}
