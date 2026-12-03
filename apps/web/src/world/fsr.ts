/**
 * Reescalar la escena con FSR 1 de AMD (FidelityFX Super Resolution 1).
 *
 * Cuando el equipo no llega, la escena se dibuja a menos resolución (la resolución dinámica de
 * World.tsx → FpsGuard, o la que se elige en Ajustes) y aquí se lleva otra vez al tamaño del canvas:
 *  - EASU (Edge Adaptive Spatial Upsampling) reescala con un filtro que sigue los bordes (un lanczos
 *    de radio 2 que se estira a lo largo de cada borde) y no deja halos: cada píxel se queda entre lo
 *    que valen sus cuatro vecinos de la imagen pequeña.
 *  - RCAS (Robust Contrast Adaptive Sharpening) afina después, lo justo para no salirse de 0 ni de 1.
 * Antes el canvas bajaba de tamaño y el navegador lo estiraba con un filtro bilineal: se veía borroso.
 *
 * Sin tocar nada de la escena: se dibuja en una esquina del propio canvas (un viewport más pequeño),
 * esa esquina se copia a una textura y EASU (y RCAS) pintan el canvas entero desde ella. Así cada
 * material se sigue pintando en el lienzo, la misma variante de su shader que sin reescalar: empezar
 * a reescalar no recompila nada (world/warm.ts), y el MSAA del canvas (móviles: casi gratis en sus
 * GPU) sigue valiendo. Con post-proceso es igual: su última pasada pinta la esquina (Effects.tsx).
 * Nunca en las gafas (allí escala el propio visor).
 *
 * Portado de ffx_fsr1.h (v1.20210629) de AMD (GPUOpen-Effects/FidelityFX-FSR), con su licencia MIT
 * (abajo): la versión de 32 bits, con texelFetch en lugar de textureGather (WebGL 2 no lo tiene) y
 * con lo que hace un 0/0 en el RCAS de Direct3D escrito a mano (en GLSL no está definido).
 *
 * ---------------------------------------------------------------------------------------------------
 * Copyright (c) 2021 Advanced Micro Devices, Inc. All rights reserved.
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.  IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
 * THE SOFTWARE.
 * ---------------------------------------------------------------------------------------------------
 */
import * as THREE from "three";

/**
 * Cómo se reescala: FSR 1 entero (EASU y RCAS, dos pasadas), solo EASU (una: las gráficas más justas)
 * o el aspecto píxel (`pixel`: cada píxel de la escena, un cuadrado sin suavizar y con pocos colores).
 */
export type UpscaleMode = "fsr" | "easu" | "pixel";

/** Lo que afina RCAS, en pasos (0 = lo más; cada paso, la mitad): lo que trae la muestra de AMD. */
export const RCAS_STOPS = 0.25;

/**
 * La esquina en la que se dibuja la escena (px): `scale` de cada lado del canvas, al menos un píxel y
 * nunca más que el canvas. En `out` (se llama en cada imagen: sin objetos nuevos).
 */
export function scaledSize(width: number, height: number, scale: number, out: { x: number; y: number }) {
  out.x = Math.max(1, Math.min(width, Math.round(width * scale)));
  out.y = Math.max(1, Math.min(height, Math.round(height * scale)));
  return out;
}

/**
 * El viewport, en las unidades de Three.js (px del canvas ÷ su resolución), que da justo `px` píxeles.
 * Three.js lo pasa a píxeles redondeando (setViewport) o truncando (setRenderTarget(null), que lo
 * vuelve a aplicar): con un cuarto de píxel de más, los dos dan `px`.
 */
export function viewportUnits(px: number, dpr: number): number {
  return (px + 0.25) / dpr;
}

/**
 * Lo de FsrEasuCon (`con0`) cuando la entrada es la textura entera: de cada píxel de la salida, dónde
 * cae en la entrada (escala y desplazamiento). Lo demás de FsrEasuCon era para textureGather.
 */
export function easuCon(inW: number, inH: number, outW: number, outH: number, out: THREE.Vector4): THREE.Vector4 {
  return out.set(inW / outW, inH / outH, (0.5 * inW) / outW - 0.5, (0.5 * inH) / outH - 0.5);
}

/** Lo de FsrRcasCon: de pasos a cuánto se afina (1 = lo más). */
export function rcasCon(stops: number): number {
  return Math.pow(2, -stops);
}

let drawers = 0;
/**
 * Quien dibuja reescalando (World.tsx → DirectRender, Effects.tsx) lo dice al montarse; devuelve cómo
 * dejarlo. Por montaje y no por imagen: un equipo que va a un frame por segundo también cuenta.
 */
export function holdUpscaler(): () => void {
  drawers++;
  let done = false;
  return () => {
    if (done) return;
    done = true;
    drawers--;
  };
}
/**
 * ¿Hay quien reescale? Si no (en las gafas, o si el post-proceso no llegó), FpsGuard baja la
 * resolución del canvas, como antes (y también si el reescalado falló en el equipo: `graphics.upscale`).
 */
export function upscalerReady(): boolean {
  return drawers > 0;
}

/* ------------------------------------------------------------------ */
/* Shaders                                                              */
/* ------------------------------------------------------------------ */

/** Un triángulo que cubre la pantalla. */
const VERTEX = /* glsl */ `
in vec3 position;
void main() {
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

/** Lo que tienen en común (las aproximaciones de ffx_a.h, con los mismos números mágicos). */
const COMMON = /* glsl */ `
precision highp float;
precision highp int;
uniform highp sampler2D tInput;
out vec4 fragColor;
// APrxLoRcpF1, APrxLoRsqF1 y APrxMedRcpF1: inversas aproximadas a partir de los bits. Con 0 dan un
// número enorme pero finito (EASU cuenta con ello: |0| × eso = 0, sin NaN).
float rcpLo(float a) { return uintBitsToFloat(0x7ef07ebbu - floatBitsToUint(a)); }
float rsqLo(float a) { return uintBitsToFloat(0x5f347d74u - (floatBitsToUint(a) >> 1u)); }
float rcpMed(float a) { float b = uintBitsToFloat(0x7ef19fffu - floatBitsToUint(a)); return b * (-b * a + 2.0); }
`;

/** FsrEasuF: los doce vecinos, de dónde va el borde y el filtro. */
const EASU = /* glsl */ `${COMMON}
uniform vec4 uCon0;
ivec2 hi;
vec3 tap(ivec2 p) { return texelFetch(tInput, clamp(p, ivec2(0), hi), 0).rgb; }
// FsrEasuSetF: suma la dirección del borde y cuánto es borde, con el peso bilineal de esta esquina.
void easuSet(inout vec2 dir, inout float len, float w, float lA, float lB, float lC, float lD, float lE) {
  //    a
  //  b c d
  //    e
  float dc = lD - lC;
  float cb = lC - lB;
  float lenX = max(abs(dc), abs(cb));
  lenX = rcpLo(lenX);
  float dirX = lD - lB;
  dir.x += dirX * w;
  lenX = clamp(abs(dirX) * lenX, 0.0, 1.0);
  lenX *= lenX;
  len += lenX * w;
  float ec = lE - lC;
  float ca = lC - lA;
  float lenY = max(abs(ec), abs(ca));
  lenY = rcpLo(lenY);
  float dirY = lE - lA;
  dir.y += dirY * w;
  lenY = clamp(abs(dirY) * lenY, 0.0, 1.0);
  lenY *= lenY;
  len += lenY * w;
}
// FsrEasuTapF: un vecino, girado hacia el borde y estirado, con la aproximación del lanczos-2.
void easuTap(inout vec3 aC, inout float aW, vec2 off, vec2 dir, vec2 len, float lob, float clp, vec3 c) {
  vec2 v;
  v.x = off.x * dir.x + off.y * dir.y;
  v.y = off.x * (-dir.y) + off.y * dir.x;
  v *= len;
  float d2 = v.x * v.x + v.y * v.y;
  d2 = min(d2, clp);
  //  (25/16 * (2/5 * x^2 - 1)^2 - (25/16 - 1)) * (1/4 * x^2 - 1)^2
  float wB = (2.0 / 5.0) * d2 - 1.0;
  float wA = lob * d2 - 1.0;
  wB *= wB;
  wA *= wA;
  wB = (25.0 / 16.0) * wB - (25.0 / 16.0 - 1.0);
  float w = wB * wA;
  aC += c * w;
  aW += w;
}
float luma2(vec3 c) { return c.b * 0.5 + (c.r * 0.5 + c.g); }
void main() {
  hi = textureSize(tInput, 0) - 1;
  vec2 pp = floor(gl_FragCoord.xy) * uCon0.xy + uCon0.zw;
  vec2 fp = floor(pp);
  pp -= fp;
  ivec2 p = ivec2(fp);
  //    b c
  //  e f g h
  //  i j k l
  //    n o
  vec3 b = tap(p + ivec2(0, -1));
  vec3 c = tap(p + ivec2(1, -1));
  vec3 e = tap(p + ivec2(-1, 0));
  vec3 f = tap(p);
  vec3 g = tap(p + ivec2(1, 0));
  vec3 h = tap(p + ivec2(2, 0));
  vec3 i = tap(p + ivec2(-1, 1));
  vec3 j = tap(p + ivec2(0, 1));
  vec3 k = tap(p + ivec2(1, 1));
  vec3 l = tap(p + ivec2(2, 1));
  vec3 n = tap(p + ivec2(0, 2));
  vec3 o = tap(p + ivec2(1, 2));
  float bL = luma2(b), cL = luma2(c), eL = luma2(e), fL = luma2(f), gL = luma2(g), hL = luma2(h);
  float iL = luma2(i), jL = luma2(j), kL = luma2(k), lL = luma2(l), nL = luma2(n), oL = luma2(o);
  vec2 dir = vec2(0.0);
  float len = 0.0;
  easuSet(dir, len, (1.0 - pp.x) * (1.0 - pp.y), bL, eL, fL, gL, jL);
  easuSet(dir, len, pp.x * (1.0 - pp.y), cL, fL, gL, hL, kL);
  easuSet(dir, len, (1.0 - pp.x) * pp.y, fL, iL, jL, kL, nL);
  easuSet(dir, len, pp.x * pp.y, gL, jL, kL, lL, oL);
  vec2 dir2 = dir * dir;
  float dirR = dir2.x + dir2.y;
  bool zro = dirR < 1.0 / 32768.0;
  dirR = rsqLo(dirR);
  dirR = zro ? 1.0 : dirR;
  dir.x = zro ? 1.0 : dir.x;
  dir *= vec2(dirR);
  len = len * 0.5;
  len *= len;
  float stretch = (dir.x * dir.x + dir.y * dir.y) * rcpLo(max(abs(dir.x), abs(dir.y)));
  vec2 len2 = vec2(1.0 + (stretch - 1.0) * len, 1.0 - 0.5 * len);
  float lob = 0.5 + ((1.0 / 4.0 - 0.04) - 0.5) * len;
  float clp = rcpLo(lob);
  vec3 min4 = min(min(f, g), min(j, k));
  vec3 max4 = max(max(f, g), max(j, k));
  vec3 aC = vec3(0.0);
  float aW = 0.0;
  easuTap(aC, aW, vec2(0.0, -1.0) - pp, dir, len2, lob, clp, b);
  easuTap(aC, aW, vec2(1.0, -1.0) - pp, dir, len2, lob, clp, c);
  easuTap(aC, aW, vec2(-1.0, 1.0) - pp, dir, len2, lob, clp, i);
  easuTap(aC, aW, vec2(0.0, 1.0) - pp, dir, len2, lob, clp, j);
  easuTap(aC, aW, vec2(0.0, 0.0) - pp, dir, len2, lob, clp, f);
  easuTap(aC, aW, vec2(-1.0, 0.0) - pp, dir, len2, lob, clp, e);
  easuTap(aC, aW, vec2(1.0, 1.0) - pp, dir, len2, lob, clp, k);
  easuTap(aC, aW, vec2(2.0, 1.0) - pp, dir, len2, lob, clp, l);
  easuTap(aC, aW, vec2(2.0, 0.0) - pp, dir, len2, lob, clp, h);
  easuTap(aC, aW, vec2(1.0, 0.0) - pp, dir, len2, lob, clp, g);
  easuTap(aC, aW, vec2(1.0, 2.0) - pp, dir, len2, lob, clp, o);
  easuTap(aC, aW, vec2(0.0, 2.0) - pp, dir, len2, lob, clp, n);
  // Sin halos: entre lo que valen los cuatro más cercanos.
  fragColor = vec4(min(max4, max(min4, aC / aW)), 1.0);
}
`;

/** FsrRcasF (sin quitar ruido ni pasar el alfa): la cruz de cinco y lo que se puede afinar sin salirse. */
const RCAS = /* glsl */ `${COMMON}
uniform float uSharp;
#define FSR_RCAS_LIMIT (0.25 - (1.0 / 16.0))
void main() {
  ivec2 hi = textureSize(tInput, 0) - 1;
  ivec2 sp = ivec2(gl_FragCoord.xy);
  //    b
  //  d e f
  //    h
  vec3 b = texelFetch(tInput, clamp(sp + ivec2(0, -1), ivec2(0), hi), 0).rgb;
  vec3 d = texelFetch(tInput, clamp(sp + ivec2(-1, 0), ivec2(0), hi), 0).rgb;
  vec3 e = texelFetch(tInput, sp, 0).rgb;
  vec3 f = texelFetch(tInput, clamp(sp + ivec2(1, 0), ivec2(0), hi), 0).rgb;
  vec3 h = texelFetch(tInput, clamp(sp + ivec2(0, 1), ivec2(0), hi), 0).rgb;
  vec3 mn4 = min(min(b, d), min(f, h));
  vec3 mx4 = max(max(b, d), max(f, h));
  // Hasta dónde se puede afinar sin pasar de 0 (hitMin) ni de 1 (hitMax). En Direct3D, con los vecinos
  // de un canal todos a 0 (o todos a 1) la división es 0/0 y su max() se queda con el otro: aquí, igual.
  bvec3 dark = lessThanEqual(mx4, vec3(0.0));
  bvec3 bright = greaterThanEqual(mn4, vec3(1.0));
  vec3 hitMin = min(mn4, e) / max(4.0 * mx4, vec3(1e-20));
  vec3 hitMax = (1.0 - max(mx4, e)) / min(4.0 * mn4 - 4.0, vec3(-1e-20));
  vec3 lobeRGB = max(-hitMin, hitMax);
  lobeRGB = mix(lobeRGB, hitMax, vec3(dark));
  lobeRGB = mix(lobeRGB, -hitMin, vec3(bright));
  float lobe = max(-FSR_RCAS_LIMIT, min(max(lobeRGB.r, max(lobeRGB.g, lobeRGB.b)), 0.0)) * uSharp;
  float rcpL = rcpMed(4.0 * lobe + 1.0);
  fragColor = vec4((lobe * b + lobe * d + lobe * h + lobe * f + e) * rcpL, 1.0);
}
`;

function fullscreenTriangle(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  return g;
}

function pass(fragmentShader: string, uniforms: Record<string, THREE.IUniform>): THREE.RawShaderMaterial {
  return new THREE.RawShaderMaterial({
    name: "fsr",
    glslVersion: THREE.GLSL3,
    vertexShader: VERTEX,
    fragmentShader,
    uniforms,
    depthTest: false,
    depthWrite: false,
    blending: THREE.NoBlending,
  });
}

/**
 * El aspecto píxel (no es de AMD): cada píxel de la imagen pequeña, tal cual (sin suavizar), con 16
 * niveles por canal y un tramado ordenado (Bayer 4 × 4, en píxeles de la escena) para que los
 * degradados del cielo o de la bruma no se rompan en franjas. Los colores ya vienen como se ven (es
 * el propio lienzo): se reducen ahí, donde los niveles se reparten como los ve el ojo.
 */
const PIXEL = /* glsl */ `${COMMON}
uniform vec4 uPix;
const float LEVELS = 15.0;
const int BAYER[16] = int[16](0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5);
void main() {
  ivec2 size = ivec2(uPix.xy);
  ivec2 p = clamp(ivec2(gl_FragCoord.xy * uPix.xy / uPix.zw), ivec2(0), size - 1);
  vec3 c = texelFetch(tInput, p, 0).rgb;
  float d = (float(BAYER[(p.y & 3) * 4 + (p.x & 3)]) + 0.5) / 16.0 - 0.5;
  fragColor = vec4(clamp(floor(c * LEVELS + 0.5 + d) / LEVELS, 0.0, 1.0), 1.0);
}
`;

/* ------------------------------------------------------------------ */
/* Reescalar                                                            */
/* ------------------------------------------------------------------ */

/**
 * Uno por renderizador. En cada imagen: `begin` (la escena irá a una esquina del canvas), quien dibuja
 * pinta la escena (o el post-proceso entero) y `end` la copia y la reescala al canvas. Si algo falla
 * entre medias, `cancel`. Sin objetos nuevos por imagen: solo cuando cambia el tamaño.
 */
export class Upscaler {
  /** El canvas (px) y la esquina en la que se ha dibujado la escena. */
  readonly out = new THREE.Vector2();
  readonly size = new THREE.Vector2();
  /** La copia de la copia no funciona en este equipo (lo dice la gráfica la primera vez): no se reescala más. */
  broken = false;
  private readonly geometry = fullscreenTriangle();
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly easu = pass(EASU, { tInput: { value: null }, uCon0: { value: new THREE.Vector4() } });
  private readonly rcas = pass(RCAS, { tInput: { value: null }, uSharp: { value: rcasCon(RCAS_STOPS) } });
  private readonly pixel = pass(PIXEL, { tInput: { value: null }, uPix: { value: new THREE.Vector4() } });
  private readonly easuQuad = new THREE.Mesh(this.geometry, this.easu);
  private readonly rcasQuad = new THREE.Mesh(this.geometry, this.rcas);
  private readonly pixelQuad = new THREE.Mesh(this.geometry, this.pixel);
  private frame: THREE.FramebufferTexture | null = null;
  private mid: THREE.WebGLRenderTarget | null = null;
  private readonly css = new THREE.Vector2();
  private active = false;
  /** ¿Se ha mirado ya si la copia de este tamaño ha dado error? */
  private checked = false;

  constructor() {
    this.easuQuad.frustumCulled = false;
    this.rcasQuad.frustumCulled = false;
    this.pixelQuad.frustumCulled = false;
  }

  /**
   * Compila los tres programas ya (con KHR_parallel_shader_compile, en segundo plano): cuando la
   * resolución baje o se elija el aspecto píxel, nadie espera a compilarlos (world/warm.ts). Son
   * RawShaderMaterial: el mismo programa pinte donde pinte.
   */
  compile(gl: THREE.WebGLRenderer) {
    try {
      gl.compile(this.easuQuad, this.camera);
      gl.compile(this.rcasQuad, this.camera);
      gl.compile(this.pixelQuad, this.camera);
    } catch {
      /* se compilarán al usarlos */
    }
  }

  /**
   * ¿Se reescala esta imagen? Si sí, el viewport ya es la esquina (de `size` px) y quien dibuja pinta
   * en ella con el lienzo como destino, como siempre.
   */
  begin(gl: THREE.WebGLRenderer, scale: number): boolean {
    this.active = false;
    if (this.broken || !(scale < 0.999)) return false;
    gl.getDrawingBufferSize(this.out);
    scaledSize(this.out.x, this.out.y, scale, this.size);
    if (this.size.x >= this.out.x && this.size.y >= this.out.y) return false;
    const dpr = gl.getPixelRatio();
    gl.setViewport(0, 0, viewportUnits(this.size.x, dpr), viewportUnits(this.size.y, dpr));
    this.active = true;
    return true;
  }

  /** Quien dibujó la escena ya no va a llamar a `end` (algo falló): el viewport, como estaba. */
  cancel(gl: THREE.WebGLRenderer) {
    if (!this.active) return;
    this.active = false;
    this.restore(gl);
  }

  /**
   * La esquina, al canvas entero: la copia y la reescala (`fsr`: EASU a un búfer y RCAS al canvas;
   * `easu`: EASU directamente al canvas; `pixel`: el aspecto píxel, directamente al canvas). false si
   * la copia ha fallado (y desde ahora `broken`): quien dibuja tiene que volver a pintar la escena sin
   * reescalar.
   */
  end(gl: THREE.WebGLRenderer, mode: UpscaleMode): boolean {
    if (!this.active) return true;
    this.active = false;
    const w = this.size.x, h = this.size.y, W = this.out.x, H = this.out.y;
    // Lo último que se pintó fue el lienzo; por si acaso, el lienzo (el viewport sigue en la esquina).
    gl.setRenderTarget(null);
    let frame = this.frame;
    if (!frame || frame.image.width !== w || frame.image.height !== h) {
      frame?.dispose();
      frame = this.frame = new THREE.FramebufferTexture(w, h);
      this.checked = false;
    }
    const ctx = gl.getContext();
    // La primera copia de cada tamaño se comprueba (esperar a la gráfica cuesta: solo entonces).
    if (!this.checked) ctx.getError();
    gl.copyFramebufferToTexture(frame);
    if (!this.checked) {
      this.checked = true;
      const err = ctx.getError();
      if (err !== ctx.NO_ERROR) {
        this.broken = true;
        console.warn(`[xenxo] gráficos: este equipo no deja copiar el lienzo (error ${err}); sin reescalado`);
        this.restore(gl);
        return false;
      }
    }
    this.restore(gl);
    if (mode === "pixel") {
      (this.pixel.uniforms.uPix!.value as THREE.Vector4).set(w, h, W, H);
      this.pixel.uniforms.tInput!.value = frame;
      gl.render(this.pixelQuad, this.camera);
      return true;
    }
    easuCon(w, h, W, H, this.easu.uniforms.uCon0!.value as THREE.Vector4);
    this.easu.uniforms.tInput!.value = frame;
    if (mode === "fsr") {
      const mid = (this.mid ??= new THREE.WebGLRenderTarget(W, H, {
        depthBuffer: false,
        stencilBuffer: false,
        generateMipmaps: false,
        minFilter: THREE.NearestFilter,
        magFilter: THREE.NearestFilter,
      }));
      mid.setSize(W, H);
      gl.setRenderTarget(mid);
      gl.render(this.easuQuad, this.camera);
      this.rcas.uniforms.tInput!.value = mid.texture;
      gl.setRenderTarget(null);
      gl.render(this.rcasQuad, this.camera);
    } else {
      gl.render(this.easuQuad, this.camera);
    }
    return true;
  }

  dispose() {
    this.frame?.dispose();
    this.mid?.dispose();
    this.frame = null;
    this.mid = null;
    this.easu.dispose();
    this.rcas.dispose();
    this.pixel.dispose();
    this.geometry.dispose();
  }

  private restore(gl: THREE.WebGLRenderer) {
    gl.getSize(this.css);
    gl.setViewport(0, 0, this.css.x, this.css.y);
  }
}

const shared = new WeakMap<THREE.WebGLRenderer, Upscaler>();
/**
 * El de este renderizador, el mismo mientras dure el canvas (con sus programas ya compilados): al
 * cambiar de nivel, quien dibuja pasa de Effects.tsx a World.tsx o al revés, y con uno nuevo cada vez
 * Three.js borraba los programas de FSR y los volvía a compilar.
 */
export function upscalerFor(gl: THREE.WebGLRenderer): Upscaler {
  let up = shared.get(gl);
  if (!up) {
    shared.set(gl, (up = new Upscaler()));
    up.compile(gl);
  }
  return up;
}
