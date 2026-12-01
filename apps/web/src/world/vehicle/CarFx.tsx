/**
 * Lo que sueltan los coches, dibujado (los datos, en car-fx.ts): el humo (blando, con su sombra de
 * día y de noche), las chispas y los cristales (estelas aditivas que brillan sin post-proceso) y las
 * marcas de las ruedas en el suelo, que se van borrando. Tres llamadas de dibujo, hechas de antemano
 * y montadas desde que se llega a un lugar con coches (así se compilan con él: world/warm.ts).
 */
import { useEffect, useMemo } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import { useGraphics } from "../graphics";
import { DISPLAY_GLSL } from "../display";
import { clearCarFx, MAX_PARTICLES, MAX_SKIDS, parts, skids, SMOKE, stepParts } from "./car-fx";

/** Lo que tarda en borrarse una marca (s). */
const SKID_LIFE = 45;

const SMOKE_VS = /* glsl */ `
attribute vec3 iPos;
attribute float iSize;
attribute vec4 iCol;
varying vec2 vUv;
varying vec4 vCol;
varying float vSeed;
void main() {
  vUv = uv;
  vCol = iCol;
  vSeed = fract(iPos.x * 1.37 + iPos.z * 0.71 + iSize * 3.1);
  vec4 mv = viewMatrix * vec4(iPos, 1.0);
  mv.xy += position.xy * iSize;
  gl_Position = projectionMatrix * mv;
}`;
const SMOKE_FS = /* glsl */ `
uniform float uLight;
varying vec2 vUv;
varying vec4 vCol;
varying float vSeed;
${DISPLAY_GLSL}
// Una bocanada: blanda por los bordes y con grumos (unas cuantas ondas que cambian con cada una),
// más densa en el centro; nunca un disco plano.
void main() {
  vec2 d = vUv - 0.5;
  float r = length(d) * 2.0;
  float seed = vSeed;
  float lumps = sin(d.x * 9.0 + seed * 7.0) * sin(d.y * 8.0 - seed * 5.0) + 0.6 * sin((d.x + d.y) * 15.0 + seed * 13.0);
  float a = pow(max(0.0, 1.0 - r), 1.7) * clamp(0.72 + 0.28 * lumps, 0.0, 1.0);
  gl_FragColor = vec4(xenxoShown(vCol.rgb * uLight * (0.92 + 0.08 * lumps)), a * vCol.a);
  #include <colorspace_fragment>
}`;
const GLOW_VS = /* glsl */ `
attribute vec3 iPos;
attribute vec3 iVel;
attribute float iSize;
attribute vec4 iCol;
varying vec2 vUv;
varying vec4 vCol;
void main() {
  vUv = uv;
  vCol = iCol;
  vec4 mv = viewMatrix * vec4(iPos, 1.0);
  vec3 vv = (viewMatrix * vec4(iVel, 0.0)).xyz;
  float sp = length(vv.xy);
  vec2 dir = sp > 1e-3 ? vv.xy / sp : vec2(1.0, 0.0);
  vec2 side = vec2(-dir.y, dir.x);
  // Una estela a lo largo de hacia donde va (más larga cuanto más deprisa).
  mv.xy += dir * position.x * (iSize + sp * 0.035) + side * position.y * iSize;
  gl_Position = projectionMatrix * mv;
}`;
const GLOW_FS = /* glsl */ `
varying vec2 vUv;
varying vec4 vCol;
void main() {
  float a = smoothstep(0.5, 0.0, abs(vUv.y - 0.5)) * smoothstep(0.5, 0.15, abs(vUv.x - 0.5));
  gl_FragColor = vec4(vCol.rgb * a * vCol.a, a * vCol.a);
  #include <colorspace_fragment>
}`;
const SKID_VS = /* glsl */ `
attribute float aAlpha;
attribute float aBorn;
uniform float uTime;
varying float vA;
void main() {
  float age = uTime - aBorn;
  vA = aAlpha * (1.0 - smoothstep(${(SKID_LIFE * 0.6).toFixed(1)}, ${SKID_LIFE.toFixed(1)}, age));
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;
const SKID_FS = /* glsl */ `
uniform vec3 uColor;
varying float vA;
${DISPLAY_GLSL}
void main() {
  gl_FragColor = vec4(xenxoShown(uColor), vA);
  #include <colorspace_fragment>
}`;

/** Una malla de cuadrados instanciados (cada partícula, uno) con sus atributos por instancia. */
function quads(n: number, vel: boolean) {
  const g = new THREE.InstancedBufferGeometry();
  const plane = new THREE.PlaneGeometry(1, 1);
  g.index = plane.index;
  g.setAttribute("position", plane.getAttribute("position"));
  g.setAttribute("uv", plane.getAttribute("uv"));
  const iPos = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3).setUsage(THREE.DynamicDrawUsage);
  const iSize = new THREE.InstancedBufferAttribute(new Float32Array(n), 1).setUsage(THREE.DynamicDrawUsage);
  const iCol = new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4).setUsage(THREE.DynamicDrawUsage);
  g.setAttribute("iPos", iPos);
  g.setAttribute("iSize", iSize);
  g.setAttribute("iCol", iCol);
  const iVel = vel ? new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3).setUsage(THREE.DynamicDrawUsage) : null;
  if (iVel) g.setAttribute("iVel", iVel);
  g.instanceCount = 0;
  return { g, iPos, iSize, iCol, iVel };
}

export function CarFx() {
  const f = useGraphics();
  const cap = Math.min(MAX_PARTICLES, f.features.carFx);
  const skidCap = Math.min(MAX_SKIDS, f.features.skids);
  const night = f.ambience === "night";
  const made = useMemo(() => {
    const smoke = quads(Math.max(1, cap), false);
    const glow = quads(Math.max(1, cap), true);
    const smokeMat = new THREE.ShaderMaterial({ uniforms: { uLight: { value: 1 } }, vertexShader: SMOKE_VS, fragmentShader: SMOKE_FS, transparent: true, depthWrite: false });
    const glowMat = new THREE.ShaderMaterial({ vertexShader: GLOW_VS, fragmentShader: GLOW_FS, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
    const smokeMesh = new THREE.Mesh(smoke.g, smokeMat);
    const glowMesh = new THREE.Mesh(glow.g, glowMat);
    // Las marcas: un cuadrilátero por tramo (4 esquinas), con su intensidad y cuándo se hizo.
    const n = Math.max(1, skidCap);
    const sg = new THREE.BufferGeometry();
    const pos = new THREE.BufferAttribute(new Float32Array(n * 12), 3).setUsage(THREE.DynamicDrawUsage);
    const alpha = new THREE.BufferAttribute(new Float32Array(n * 4), 1).setUsage(THREE.DynamicDrawUsage);
    const born = new THREE.BufferAttribute(new Float32Array(n * 4).fill(-1e6), 1).setUsage(THREE.DynamicDrawUsage);
    const index = new Uint32Array(n * 6);
    for (let i = 0; i < n; i++) index.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3], i * 6);
    sg.setIndex(new THREE.BufferAttribute(index, 1));
    sg.setAttribute("position", pos);
    sg.setAttribute("aAlpha", alpha);
    sg.setAttribute("aBorn", born);
    const skidMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uColor: { value: new THREE.Color(0.012, 0.012, 0.013) } },
      vertexShader: SKID_VS,
      fragmentShader: SKID_FS,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -4,
    });
    const skidMesh = new THREE.Mesh(sg, skidMat);
    for (const m of [smokeMesh, glowMesh, skidMesh]) {
      m.frustumCulled = false;
      m.renderOrder = 2;
    }
    skidMesh.renderOrder = 1;
    return { smoke, glow, smokeMesh, glowMesh, skidMesh, smokeMat, glowMat, skidMat, pos, alpha, born, n, seen: -1 };
  }, [cap, skidCap]);

  useEffect(() => {
    parts.cap = cap;
    skids.cap = skidCap;
    clearCarFx();
    return () => {
      parts.cap = 0;
      skids.cap = 0;
      clearCarFx();
      for (const m of [made.smokeMesh, made.glowMesh, made.skidMesh]) {
        m.geometry.dispose();
        (m.material as THREE.Material).dispose();
      }
    };
  }, [made, cap, skidCap]);

  useEffect(() => {
    made.smokeMat.uniforms.uLight!.value = night ? 0.3 : 1;
  }, [made, night]);

  useFrame((_, dt) => {
    stepParts(Math.min(dt, 0.1));
    const P = parts;
    // Las vivas, al principio de cada malla (y cuántas: el resto no se dibuja).
    let ns = 0, ng = 0;
    const { smoke, glow } = made;
    const sp = smoke.iPos.array as Float32Array, ss = smoke.iSize.array as Float32Array, sc = smoke.iCol.array as Float32Array;
    const gp = glow.iPos.array as Float32Array, gv = glow.iVel!.array as Float32Array, gs = glow.iSize.array as Float32Array, gc = glow.iCol.array as Float32Array;
    for (let i = 0; i < P.cap; i++) {
      const life = P.life[i]!;
      if (life <= 0) continue;
      const t = P.age[i]! / life;
      const size = P.s0[i]! + (P.s1[i]! - P.s0[i]!) * t;
      const o3 = i * 3, o4 = i * 4;
      if (P.kind[i] === SMOKE) {
        const d3 = ns * 3, d4 = ns * 4;
        sp[d3] = P.p[o3]!;
        sp[d3 + 1] = P.p[o3 + 1]!;
        sp[d3 + 2] = P.p[o3 + 2]!;
        ss[ns] = size;
        sc[d4] = P.c[o4]!;
        sc[d4 + 1] = P.c[o4 + 1]!;
        sc[d4 + 2] = P.c[o4 + 2]!;
        // Aparece deprisa y se deshace despacio.
        sc[d4 + 3] = P.c[o4 + 3]! * Math.min(1, t * 8) * (1 - t) * (1 - t);
        ns++;
      } else {
        const d3 = ng * 3, d4 = ng * 4;
        gp[d3] = P.p[o3]!;
        gp[d3 + 1] = P.p[o3 + 1]!;
        gp[d3 + 2] = P.p[o3 + 2]!;
        gv[d3] = P.v[o3]!;
        gv[d3 + 1] = P.v[o3 + 1]!;
        gv[d3 + 2] = P.v[o3 + 2]!;
        gs[ng] = size;
        gc[d4] = P.c[o4]!;
        gc[d4 + 1] = P.c[o4 + 1]!;
        gc[d4 + 2] = P.c[o4 + 2]!;
        gc[d4 + 3] = P.c[o4 + 3]! * (1 - t);
        ng++;
      }
    }
    smoke.g.instanceCount = ns;
    glow.g.instanceCount = ng;
    if (ns) for (const a of [smoke.iPos, smoke.iSize, smoke.iCol]) a.needsUpdate = true;
    if (ng) for (const a of [glow.iPos, glow.iSize, glow.iCol, glow.iVel!]) a.needsUpdate = true;
    made.smokeMesh.visible = ns > 0;
    made.glowMesh.visible = ng > 0;
    // Marcas: si hay tramos nuevos, se sube todo (son pocos kilobytes y solo mientras alguien derrapa).
    const S = skids;
    made.skidMat.uniforms.uTime!.value = performance.now() / 1000;
    if (S.written !== made.seen && S.cap > 0) {
      made.seen = S.written;
      const n = Math.min(made.n, S.cap);
      const pa = made.pos.array as Float32Array;
      for (let i = 0; i < n * 12; i++) pa[i] = S.quad[i]!;
      const al = made.alpha.array as Float32Array, bo = made.born.array as Float32Array;
      for (let i = 0; i < n; i++) {
        const a = S.alpha[i]!, b = S.born[i]!;
        al[i * 4] = al[i * 4 + 1] = al[i * 4 + 2] = al[i * 4 + 3] = a;
        bo[i * 4] = bo[i * 4 + 1] = bo[i * 4 + 2] = bo[i * 4 + 3] = b;
      }
      made.pos.needsUpdate = made.alpha.needsUpdate = made.born.needsUpdate = true;
    }
  });

  return (
    <>
      <primitive object={made.skidMesh} />
      <primitive object={made.smokeMesh} />
      <primitive object={made.glowMesh} />
    </>
  );
}
