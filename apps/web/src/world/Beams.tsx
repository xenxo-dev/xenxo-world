/**
 * Luz con cuerpo, de noche: los focos que barren el cielo desde lo alto de cada distrito y el cono de cada
 * farola. (De día, los haces de sol: lit.ts.)
 *
 * Cada haz es un rectángulo que gira alrededor de su eje para dar siempre la cara a la cámara, más vivo en el
 * centro y al salir: parece un cono y son dos triángulos. Todos van en una malla instanciada, se mueven en el
 * shader con la hora (a la vez para todo el mundo) y suman luz: caben en cualquier equipo, también en las
 * gafas. Cuántos focos, `Features.spots`.
 */
import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import { LightV1, PLACES, TransformV1 } from "@xenxo/protocol";
import cities from "../../../realtime/src/district-cities.json";
import districts from "../../../realtime/src/districts.json";
import { usePlace, useWorldVersion, world } from "../net/world-store";
import { rng } from "./city-air";
import { DISPLAY_GLSL } from "./display";
import { filmOf } from "./film";
import type { Features } from "./graphics";
import { placeOwned } from "./nearby";

/** Cada cuánto vuelve a empezar su reloj (s): los giros son vueltas enteras, así que no se nota. */
const LOOP_S = 3600;
const DISTRICTS = new Map((districts.districts as { id: string; chunk: string; color: string }[]).map((d) => [d.chunk, d]));

/** Cuántos focos tiene cada distrito, como mucho, y cuánto se ven. */
const SPOTS: Record<string, { n: number; power: number }> = {
  arcade: { n: 6, power: 1 },
  cero: { n: 5, power: 0.85 },
  pixel: { n: 4, power: 0.8 },
  vertical: { n: 3, power: 0.7 },
  taller: { n: 2, power: 0.6 },
};

interface Beam {
  at: [number, number, number];
  /** Rumbo al empezar (rad), giro (vueltas por `LOOP_S`), inclinación desde la vertical (rad) y cuánto se mece. */
  aim: [number, number, number, number];
  /** Largo, ancho al salir, ancho al final (m) y fuerza. */
  size: [number, number, number, number];
  color: THREE.Color;
}

/** Los focos de un distrito: en las azoteas más altas, repartidos. */
function spotsOf(id: string, color: string, max: number): Beam[] {
  const s = SPOTS[id];
  const boxes = (cities.cities as Record<string, number[][]>)[id];
  if (!s || !boxes) return [];
  const film = filmOf(id);
  const r = rng(id.length * 7919 + 5);
  const roofs = boxes.filter((b) => b.length < 7 && b[3]! > 1.5 && b[5]! > 1.5).map((b) => ({ x: b[0]!, y: b[1]! + b[4]!, z: b[2]! }));
  roofs.sort((p, q) => q.y - p.y);
  const out: Beam[] = [];
  for (const f of roofs) {
    if (out.length >= Math.min(s.n, max)) break;
    // Lejos unos de otros: que no salgan tres de la misma torre.
    if (out.some((o) => Math.hypot(o.at[0] - f.x, o.at[2] - f.z) < 18)) continue;
    const tint = out.length % 3 === 2 ? new THREE.Color(...film.street.b) : new THREE.Color(color);
    // Casi blancos: la luz de un foco solo se tiñe un poco.
    tint.lerp(new THREE.Color(1, 1, 1), 0.45);
    out.push({
      at: [f.x, f.y, f.z],
      aim: [r() * Math.PI * 2, Math.round(30 + r() * 40) * (r() < 0.5 ? -1 : 1), 0.42 + r() * 0.3, 0.16 + r() * 0.14],
      size: [150, 0.8, 14, 0.42 * s.power],
      color: tint,
    });
  }
  return out;
}

/** El cono de cada farola del lugar: sus luces de noche cálidas y a la altura de una farola (los rótulos de las fachadas no). */
function lampsOf(): Beam[] {
  const out: Beam[] = [];
  for (const e of world.entities.values()) {
    const l = e.components["light@1"] ? LightV1.safeParse(e.components["light@1"]) : null;
    if (!l?.success || l.data.when !== "night" || !placeOwned(e.owner)) continue;
    const t = TransformV1.safeParse(e.components["transform@1"]);
    if (!t.success) continue;
    const [x, y, z] = t.data.p;
    const color = new THREE.Color(l.data.color);
    if (y < 2.2 || y > 5 || color.r < color.b * 1.5) continue;
    out.push({ at: [x, y, z], aim: [0, 0, Math.PI, 0], size: [y - 0.05, 0.42, y * 0.9, 1.5], color });
  }
  return out;
}

const VS = /* glsl */ `
  attribute vec3 aAt;
  attribute vec4 aAim;
  attribute vec4 aSize;
  attribute vec3 aColor;
  uniform float uTime;
  varying vec2 vQ;
  varying vec3 vColor;
  varying float vPower;
  varying vec3 vW;
  void main() {
    float turn = aAim.x + aAim.y * uTime * ${((2 * Math.PI) / LOOP_S).toFixed(9)};
    float tilt = aAim.z + aAim.w * sin(uTime * ${((2 * Math.PI * 120) / LOOP_S).toFixed(9)} + aAim.x * 3.0);
    vec3 dir = vec3(sin(tilt) * cos(turn), cos(tilt), sin(tilt) * sin(turn));
    float along = position.y;
    vec3 c = aAt + dir * aSize.x * along;
    vec3 eye = cameraPosition - c;
    vec3 side = cross(dir, eye);
    float s = length(side);
    side /= max(s, 0.001);
    vec3 w = c + side * position.x * mix(aSize.y, aSize.z, along) * 0.5;
    vQ = vec2(position.x, along);
    vColor = aColor;
    // Mirando a lo largo del haz (desde dentro o de punta) se apaga: ahí el truco se vería.
    vPower = aSize.w * smoothstep(0.12, 0.5, s / max(length(eye), 0.001));
    vW = w;
    gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
  }
`;
const FS = /* glsl */ `
  uniform float uTime;
  varying vec2 vQ;
  varying vec3 vColor;
  varying float vPower;
  varying vec3 vW;
  ${DISPLAY_GLSL}
  float hash(vec2 p) { p = fract(p * vec2(0.1031, 0.1030)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x); }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
  }
  void main() {
    // En el filo, con MSAA, vQ se sale un poco: sin estos topes, la potencia de abajo daría algo que no es un número.
    float across = max(1.0 - vQ.x * vQ.x, 0.0);
    float fade = clamp(1.0 - vQ.y, 0.0, 1.0);
    // El polvo que cruza el haz: despacio y muy suave.
    float dust = 0.72 + 0.56 * noise(vec2(vW.x + vW.z, vW.y) * 0.16 + vec2(uTime * 0.22, -uTime * 0.09));
    float a = across * across * fade * (0.35 + 0.65 * fade) * vPower * dust;
    // Como se ve; en el búfer del post-proceso, con otra caída (se suma como luz).
    gl_FragColor = vec4(pow(max(vColor * a, vec3(0.0)), vec3(xenxoLinearOut() ? 1.7 : 2.2)), 1.0);
    #include <colorspace_fragment>
  }
`;

/** El material de todos los haces: uno solo, que no se tira (cambiar de lugar o de farolas no vuelve a compilarlo). */
let shared: THREE.ShaderMaterial | null = null;
const material = () =>
  (shared ??= new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 } },
    vertexShader: VS,
    fragmentShader: FS,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    forceSinglePass: true,
    toneMapped: false,
  }));

/** El rectángulo de un haz, en cuatro trozos a lo largo (cerca de la cámara no se deforma), y uno por haz. */
function beamsGeometry(list: Beam[]): THREE.InstancedBufferGeometry {
  const geo = new THREE.InstancedBufferGeometry();
  const pos: number[] = [], idx: number[] = [];
  for (let i = 0; i <= 4; i++) pos.push(-1, i / 4, 0, 1, i / 4, 0);
  for (let i = 0; i < 4; i++) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  const put = (name: string, n: number, get: (b: Beam) => number[]) => geo.setAttribute(name, new THREE.InstancedBufferAttribute(new Float32Array(list.flatMap(get)), n));
  put("aAt", 3, (b) => b.at);
  put("aAim", 4, (b) => b.aim);
  put("aSize", 4, (b) => b.size);
  put("aColor", 3, (b) => b.color.toArray());
  geo.instanceCount = list.length;
  return geo;
}

export function Beams({ features }: { features: Features }) {
  const place = usePlace();
  useWorldVersion();
  const version = world.getEntitiesVersion();
  const d = DISTRICTS.get(place);
  const kept = useRef<{ key: string; list: Beam[] }>({ key: "", list: [] });
  const list = useMemo(() => {
    const all = [...(d ? spotsOf(d.id, d.color, features.spots) : []), ...(place === PLACES.nexo ? [] : lampsOf())];
    // Que alguien ponga una pieza no rehace los haces: solo si cambian ellos.
    const key = all.map((b) => `${b.at.join()}|${b.size.join()}|${b.color.getHex()}`).join(";");
    if (key !== kept.current.key) kept.current = { key, list: all };
    return kept.current.list;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d, features.spots, place, version]);
  const mesh = useMemo(() => {
    if (!list.length) return null;
    const m = new THREE.Mesh(beamsGeometry(list), material());
    m.frustumCulled = false;
    m.renderOrder = 4;
    return m;
  }, [list]);
  useEffect(() => () => void mesh?.geometry.dispose(), [mesh]);
  useFrame(() => {
    material().uniforms.uTime!.value = (Date.now() / 1000) % LOOP_S;
  });
  return mesh ? <primitive object={mesh} /> : null;
}
