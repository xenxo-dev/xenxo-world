/**
 * Solo para tools/perf/fsr.mjs (la web no lo importa): FSR 1 (world/fsr.ts) sobre imágenes conocidas,
 * en un renderizador aparte y con la gráfica del navegador. Pinta la imagen en la esquina de un canvas,
 * como haría la escena, la reescala con el mismo `Upscaler` del mundo y devuelve el canvas entero.
 */
import * as THREE from "three";
import { Upscaler, type UpscaleMode } from "./fsr";

export type Pattern = "flat" | "edge" | "diag" | "star" | "noise" | "ramp";

function source(kind: Pattern, w: number, h: number): Uint8Array {
  const d = new Uint8Array(w * h * 4);
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      let r = 0, g = 0, b = 0;
      if (kind === "flat") [r, g, b] = [77, 153, 230];
      else if (kind === "edge") r = g = b = x < w / 2 ? 0 : 255;
      else if (kind === "diag") r = g = b = x + 0.37 * y < w * 0.6 ? 20 : 235;
      else if (kind === "star") r = g = b = x === w >> 1 && y === h >> 1 ? 255 : 0;
      else if (kind === "noise") [r, g, b] = [rnd() * 255, rnd() * 255, rnd() * 255];
      else r = g = b = Math.round((x / (w - 1)) * 255);
      d[i] = r;
      d[i + 1] = g;
      d[i + 2] = b;
      d[i + 3] = 255;
    }
  return d;
}

/**
 * `kind` a la escala `scale` de un canvas W × H, reescalada con `mode` (o «bilinear»: la textura
 * estirada, como hacía el navegador). `msaa`: el canvas con MSAA, como en los móviles.
 */
export function upscaleCheck(kind: Pattern, W: number, H: number, scale: number, mode: UpscaleMode | "bilinear", msaa = false) {
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const gl = new THREE.WebGLRenderer({ canvas, antialias: msaa, alpha: true, preserveDrawingBuffer: true });
  gl.setPixelRatio(1);
  gl.setSize(W, H, false);
  const up = new Upscaler();
  up.compile(gl);
  const w = Math.round(W * scale), h = Math.round(H * scale);
  const tex = new THREE.DataTexture(source(kind, w, h), w, h, THREE.RGBAFormat);
  tex.magFilter = tex.minFilter = mode === "bilinear" ? THREE.LinearFilter : THREE.NearestFilter;
  tex.needsUpdate = true;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  const quad = new THREE.Mesh(
    geo,
    new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms: { t: { value: tex } },
      vertexShader: "in vec3 position; out vec2 vUv; void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }",
      fragmentShader: "precision highp float; uniform sampler2D t; in vec2 vUv; out vec4 c; void main() { c = texture(t, vUv); }",
      depthTest: false,
    }),
  );
  quad.frustumCulled = false;
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const began = mode !== "bilinear" && up.begin(gl, scale);
  gl.render(quad, camera);
  const ended = began ? up.end(gl, mode) : true;
  const out = new Uint8Array(W * H * 4);
  const ctx = gl.getContext();
  ctx.readPixels(0, 0, W, H, ctx.RGBA, ctx.UNSIGNED_BYTE, out);
  const result = { out: Array.from(out), began, ended, size: [up.size.x, up.size.y], err: ctx.getError(), samples: ctx.getParameter(ctx.SAMPLES) as number };
  up.dispose();
  tex.dispose();
  geo.dispose();
  gl.dispose();
  return result;
}

(globalThis as { __xenxoFsrCheck?: typeof upscaleCheck }).__xenxoFsrCheck = upscaleCheck;
