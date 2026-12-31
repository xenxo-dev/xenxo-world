/**
 * Que la gráfica no se quede atrás.
 *
 * Cuando cada imagen le cuesta a la gráfica más de lo que dura en la pantalla (9 ms, en una de 133 Hz), Chrome en
 * Windows no la espera: le va apuntando imágenes y, cuando ya no caben más, se para hasta que las acaba todas.
 * Medido en un PC con una RX 6600, en la plaza de noche: un parón de un cuarto de segundo, dos veces por segundo,
 * durante medio minuto (hasta que la resolución bajaba sola: perf.ts). Y le pasa a cualquier equipo en el que lo que
 * no llega es la gráfica, vaya a lo que vaya.
 *
 * Aquí se cuentan las que le faltan por acabar (cada imagen deja una marca detrás: `fenceSync`) y, si son muchas, esa
 * vez no se dibuja: se queda la que hay, el mundo sigue andando y las imágenes salen a lo que dé la gráfica, seguidas.
 *
 * Solo donde pasa. Hasta que no se ve que se le juntan muchas (`FULL`) no se toca nada: otros navegadores ya esperan
 * ellos, y ahí las marcas pueden llegar tarde sin que falte nada. Lo usan los dos que dibujan el mundo (World.tsx →
 * DirectRender, Effects.tsx); en las gafas, no: el ritmo lo lleva el visor.
 */
import type * as THREE from "three";

/** Lo que hace falta de WebGL 2 (para poder probarlo sin navegador: test/graphics.mts). */
export type Fences = Pick<
  WebGL2RenderingContext,
  "fenceSync" | "getSyncParameter" | "deleteSync" | "flush" | "SYNC_GPU_COMMANDS_COMPLETE" | "SYNC_STATUS" | "UNSIGNALED"
>;

/** Con tantas imágenes sin acabar, está claro que nadie espera a la gráfica. */
export const FULL = 6;
/** Desde entonces, las que se le dejan por delante: con menos se quedaría parada a ratos; con más, se nota al girar. */
export const AHEAD = 3;
/** Tanto rato sin que llegue ninguna marca (ms): se dibuja igual. Y si vuelve a pasar tantas veces seguidas, es que no llegan: se deja de contar. */
const STUCK_MS = 1000;
const GIVE_UP = 3;

export class Pace {
  /** Las imágenes que se han dibujado: a lo que va de verdad (World.tsx → FpsGuard). */
  images = 0;
  private gl: Fences | null = null;
  private left: WebGLSync[] = [];
  private on = false;
  private last = -1e9;
  private stuck = 0;

  /** ¿Toca dibujar esta imagen? */
  ready(gl: Fences, now: number): boolean {
    if (gl !== this.gl) {
      // Otro lienzo: las marcas del de antes ya no valen.
      this.gl = gl;
      this.left.length = 0;
      this.on = false;
      this.stuck = 0;
    }
    if (this.stuck >= GIVE_UP) return true;
    while (this.left.length && gl.getSyncParameter(this.left[0]!, gl.SYNC_STATUS) !== gl.UNSIGNALED) {
      gl.deleteSync(this.left.shift()!);
      this.stuck = 0;
    }
    if (this.left.length >= FULL) this.on = true;
    if (!this.on || this.left.length < AHEAD) return true;
    if (now - this.last < STUCK_MS) return false;
    this.stuck++;
    for (const s of this.left) gl.deleteSync(s);
    this.left.length = 0;
    return true;
  }

  /** La imagen ya está pedida: detrás, su marca. */
  sent(gl: Fences, now: number) {
    this.images++;
    this.last = now;
    if (this.stuck >= GIVE_UP) return;
    const s = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (s) this.left.push(s);
    gl.flush();
  }
}

/** El ritmo del mundo (hay un solo lienzo con él). */
export const pace = new Pace();

/**
 * ¿Toca dibujar el mundo en esta imagen? Si no, deja al día sus matrices, que es lo que haría el dibujo, para quien
 * las lea (como `Hold`, en World.tsx). Quien dibuja llama después a `drawn`.
 */
export function myTurn(gl: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera): boolean {
  if (gl.xr.isPresenting || pace.ready(gl.getContext() as WebGL2RenderingContext, performance.now())) return true;
  scene.updateMatrixWorld();
  if (camera.parent === null) camera.updateMatrixWorld();
  return false;
}
export function drawn(gl: THREE.WebGLRenderer) {
  pace.sent(gl.getContext() as WebGL2RenderingContext, performance.now());
}
