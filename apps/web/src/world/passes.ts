/**
 * Lo que se dibuja antes que el mundo en cada imagen (los mapas del sol y el reflejo del suelo: lit.ts),
 * y el propio mundo con ello puesto. Quien dibuja el mundo (World.tsx → DirectRender, Effects.tsx) llama
 * a `drawWorld`; quien tiene algo que dibujar antes se apunta con `addPass`.
 *
 * Las matrices del mundo se calculan una vez para todos: en una ciudad con gente es de lo que más cuesta.
 */
import type * as THREE from "three";
import { litOn } from "./lit";

type Pass = (gl: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera) => void;

const passes = new Set<Pass>();

/** Se apunta para dibujar algo antes que el mundo, en cada imagen. Devuelve cómo dejarlo. */
export function addPass(pass: Pass): () => void {
  passes.add(pass);
  return () => void passes.delete(pass);
}

/**
 * En las gafas el mundo lo dibuja el visor (no hay a quién llamar): lo de antes se hace al principio de cada
 * imagen y la luz del mundo se queda puesta mientras dura la sesión (`endXR` la quita).
 */
export function xrFrame(gl: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera) {
  for (const p of passes) p(gl, scene, camera);
  litOn(true);
}
export function endXR() {
  litOn(false);
}

/** Dibuja lo de antes y después el mundo (`draw`), con sus sombras y sus reflejos. */
export function drawWorld(gl: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, draw: () => void) {
  const auto = scene.matrixWorldAutoUpdate;
  if (auto) scene.updateMatrixWorld();
  if (camera.parent === null) camera.updateMatrixWorld();
  scene.matrixWorldAutoUpdate = false;
  try {
    for (const p of passes) p(gl, scene, camera);
    litOn(true);
    draw();
  } finally {
    litOn(false);
    scene.matrixWorldAutoUpdate = auto;
  }
}
