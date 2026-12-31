/**
 * Tiempo de los distritos: lluvia y charcos (de momento, Distrito Cero).
 *
 * - **Cuándo llueve** sale del reloj (`rainLevel`), igual para todo el mundo y sin servidor: de
 *   noche casi siempre, de día a ratos.
 * - **Lluvia**: líneas que caen en el shader dentro de una caja que sigue a la cámara (un solo
 *   draw call, nada por frame en la CPU salvo dos uniformes). Cuántas, lo dice `FEATURES.rain`;
 *   en las gafas, ninguna.
 * - **Charcos**: los pinta el propio suelo (lit.ts, `xenxoGround`) con lo que refleja (Mirror.tsx); aquí se
 *   dice cuánto de mojado está (`wetness`).
 */
import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import districts from "../../../realtime/src/districts.json";
import { ambient } from "./ambient-audio";
import { ceilingHeight } from "./collision";
import { playerPos } from "./Player";
import type { Ambience } from "./graphics";
import { offMirror } from "./lit";

const BY_CHUNK = new Map((districts.districts as { id: string; chunk: string }[]).map((d) => [d.chunk, d.id]));

/** ¿Hay techo encima del jugador (dentro de un edificio, bajo la pasarela)? Se mira 4 veces por segundo. */
const shelter = { under: false };
function checkShelter() {
  shelter.under = ceilingHeight(playerPos.x, playerPos.z, 0.1, playerPos.y + 1.9) < playerPos.y + 40;
}

/** Lugares donde llueve. */
const RAINY = new Set(["cero"]);
/** ¿Llueve a ratos en este lugar? */
export const rainy = (chunk: string) => RAINY.has(BY_CHUNK.get(chunk) ?? "");

/** Caja de la lluvia alrededor de la cámara (m). */
const BOX = new THREE.Vector3(46, 26, 46);
const RAIN_NIGHT = new THREE.Color("#a9c4e8");
const RAIN_DAY = new THREE.Color("#d9e2ee");

/**
 * Cuánto llueve ahora (0–1). Ciclo de 20 min: de noche llueve 14 min con fuerza; de día, 8 min y
 * más flojo. Entradas y salidas suaves (un minuto).
 */
export function rainLevel(now: number, ambience: Ambience): number {
  const cycle = 20 * 60_000;
  const t = (now % cycle) / 60_000; // minutos dentro del ciclo
  const len = ambience === "night" ? 14 : 8;
  const peak = ambience === "night" ? 1 : 0.55;
  if (t >= len) return 0;
  const ramp = Math.min(1, t, len - t);
  return peak * ramp;
}

/**
 * Cuánto de mojado está el suelo (0–1): los charcos salen al empezar a llover (en 2 min) y se
 * secan en los 5 min siguientes a que pare. Sin lluvia reciente, no hay charcos.
 */
export function wetness(now: number, ambience: Ambience): number {
  const cycle = 20 * 60_000;
  const t = (now % cycle) / 60_000;
  const len = ambience === "night" ? 14 : 8;
  if (t < len) return Math.min(1, t / 2);
  return Math.max(0, 1 - (t - len) / 5);
}

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/* ------------------------------------------------------------------ */
/* Lluvia                                                               */
/* ------------------------------------------------------------------ */

function rainGeometry(count: number) {
  const g = new THREE.BufferGeometry();
  const seed = new Float32Array(count * 2 * 4);
  const end = new Float32Array(count * 2);
  const r = rng(count);
  for (let n = 0; n < count; n++) {
    const s = [r(), r(), r(), r()];
    for (let v = 0; v < 2; v++) {
      seed.set(s, (n * 2 + v) * 4);
      end[n * 2 + v] = v;
    }
  }
  g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(count * 2 * 3), 3));
  g.setAttribute("aSeed", new THREE.BufferAttribute(seed, 4));
  g.setAttribute("aEnd", new THREE.BufferAttribute(end, 1));
  return g;
}

function rainMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uTime: { value: 0 },
      uCam: { value: new THREE.Vector3() },
      uBox: { value: BOX },
      uRain: { value: 0 },
      uColor: { value: RAIN_NIGHT.clone() },
    },
    vertexShader: /* glsl */ `
      attribute vec4 aSeed;
      attribute float aEnd;
      uniform float uTime;
      uniform vec3 uCam;
      uniform vec3 uBox;
      uniform float uRain;
      varying float vA;
      void main() {
        // Cuántas caen depende de cuánto llueve: las que sobran se quedan sin tamaño.
        float on = step(aSeed.w, uRain);
        vec3 p = aSeed.xyz * uBox;
        p.y -= uTime * (15.0 + aSeed.w * 5.0);
        p.x -= uTime * 1.2;
        vec3 origin = uCam - uBox * vec3(0.5, 0.35, 0.5);
        p = origin + mod(p - origin, uBox);
        p.y = max(p.y, 0.0);
        p += vec3(0.05, 0.75, 0.0) * aEnd * on;
        vA = (0.18 + 0.22 * aEnd) * on;
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      varying float vA;
      void main() { gl_FragColor = vec4(uColor, vA); }
    `,
  });
}

function Rain({ count, ambience }: { count: number; ambience: Ambience }) {
  const geo = useMemo(() => rainGeometry(count), [count]);
  const mat = useMemo(() => rainMaterial(), []);
  useEffect(() => () => geo.dispose(), [geo]);
  useEffect(() => () => mat.dispose(), [mat]);
  useFrame((state) => {
    mat.uniforms.uTime!.value = state.clock.elapsedTime;
    (mat.uniforms.uCam!.value as THREE.Vector3).copy(state.camera.position);
    // Bajo techo no llueve (las gotas atravesarían el edificio).
    mat.uniforms.uRain!.value = shelter.under ? 0 : rainLevel(Date.now(), ambience);
    (mat.uniforms.uColor!.value as THREE.Color).copy(ambience === "night" ? RAIN_NIGHT : RAIN_DAY);
  });
  const lines = useRef<THREE.LineSegments>(null);
  useEffect(() => (lines.current ? offMirror(lines.current) : undefined), []);
  return <lineSegments ref={lines} geometry={geo} material={mat} frustumCulled={false} renderOrder={3} />;
}

/* ------------------------------------------------------------------ */

export function Weather({ chunk, rain, ambience }: { chunk: string; rain: number; ambience: Ambience }) {
  const rains = rainy(chunk);
  // El sonido de la lluvia: unas veces por segundo (no por frame).
  const amb = useRef(ambience);
  amb.current = ambience;
  useEffect(() => {
    if (!rains) {
      ambient.setRain(0);
      return;
    }
    const tick = () => {
      checkShelter();
      // Dentro, la lluvia se oye amortiguada.
      ambient.setRain(rainLevel(Date.now(), amb.current) * (shelter.under ? 0.35 : 1));
    };
    tick();
    const t = setInterval(tick, 250);
    return () => {
      clearInterval(t);
      ambient.setRain(0);
    };
  }, [rains]);
  if (!rains || rain <= 0) return null;
  return <Rain count={rain} ambience={ambience} />;
}
