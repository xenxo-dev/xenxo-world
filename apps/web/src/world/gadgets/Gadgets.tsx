/**
 * Lo que se ve y se oye de una torre (§9 undecies), además de sus modelos: el cable de las tirolinas y su
 * manillar, el aire de los ventiladores, el vapor y las rachas (con su manga de viento, que avisa), lo que salta
 * al botar o al romperse algo,
 * las estelas al ir deprisa, la sombra que dice dónde se va a caer y los sonidos (gadget-audio.ts). Lo que
 * se mueve lo lleva moved.ts.
 *
 * Rendimiento: el aire va entero en un shader (instanciado, uno para todo: `FEATURES.airFx`), lo demás sale
 * de unos pocos objetos hechos de antemano y montados con el lugar (se compilan con él: warm.ts), y nada
 * crea objetos por frame.
 */
import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import { gustAt, gustIn, TransformV1, WindV1, type GustDef } from "@xenxo/protocol";
import { useWorldVersion, world } from "../../net/world-store";
import { DISPLAY_GLSL } from "../display";
import { useGraphics } from "../graphics";
import { topUnder, under } from "../collision";
import { view } from "../input";
import { self } from "../self";
import { climbing, type ClimbNote } from "./climb";
import { AirNoise, bonk, bounceSound, crack, creak, stageSound, touchSound } from "./gadget-audio";
import { linePoint, zipLines, type Line } from "./lines";
import { addHandle, sweepHandles } from "./riders";
import { ZIP_BAR } from "../parkour/ledge";
import { gadgetFx, gadgetMs } from "./physics";

/* ------------------------------------------------------------------ */
/* El aire                                                              */
/* ------------------------------------------------------------------ */

/** A más de esto (m) no se dibuja. */
const AIR_FAR = 75;

const AIR_VS = /* glsl */ `
attribute vec4 aSeed;
uniform vec3 uHalf;
uniform vec3 uV;
uniform float uT;
uniform float uPuff;
uniform float uWide;
varying vec2 vUv;
varying float vA;
varying float vSeed;
void main() {
  vUv = uv;
  vSeed = aSeed.w;
  float speed = max(length(uV), 0.01);
  vec3 dir = uV / speed;
  // Cada una da vueltas por su caja, a su ritmo.
  vec3 p = mod(aSeed.xyz * 2.0 * uHalf + uV * uT * (0.72 + 0.56 * aSeed.w), 2.0 * uHalf) - uHalf;
  // Por dónde va de su recorrido (0 al entrar, 1 al salir): entra y sale sin dar saltos.
  // (Las rachas, a la altura de quien pasa: la caja llega más arriba, para el que salta.)
  if (uWide > 1.5) p.y = p.y * 0.55 - uHalf.y * 0.25;
  vec3 a = abs(dir) * step(0.35, abs(dir));
  float along = clamp(dot(p / uHalf, sign(dir) * a) / max(dot(a, a), 0.01), -1.0, 1.0) * 0.5 + 0.5;
  vA = smoothstep(0.0, 0.18, along) * (1.0 - smoothstep(0.72, 1.0, along));
  if (uPuff > 0.5) {
    // Bocanadas: se abren al subir, con algo de vaivén.
    p.xz *= 0.45 + 0.7 * along;
    p.x += sin(uT * 1.3 + aSeed.w * 20.0) * 0.12;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    float s = (0.5 + 1.5 * along) * (0.6 + 0.6 * aSeed.w);
    mv.xy += position.xy * s;
    gl_Position = projectionMatrix * mv;
  } else {
    // Estelas: a lo largo del aire y de cara a la cámara.
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    vec3 d = normalize((modelViewMatrix * vec4(dir, 0.0)).xyz);
    vec3 side = normalize(cross(normalize(mv.xyz), d) + vec3(1e-5));
    float near = clamp(-mv.z / 6.0, 0.25, 1.6);
    mv.xyz += d * position.y * (0.5 + speed * 0.075) * (0.4 + 0.6 * uWide) + side * position.x * 0.05 * near * uWide;
    // Las que rozan la cámara, fuera.
    vA *= smoothstep(0.5, 1.6, -mv.z);
    gl_Position = projectionMatrix * mv;
  }
}`;
const AIR_FS = /* glsl */ `
uniform float uK;
uniform float uPuff;
uniform float uLight;
varying vec2 vUv;
varying float vA;
varying float vSeed;
${DISPLAY_GLSL}
void main() {
  vec2 d = vUv - 0.5;
  float a;
  if (uPuff > 0.5) {
    float r = length(d) * 2.0;
    float lumps = sin(d.x * 9.0 + vSeed * 7.0) * sin(d.y * 8.0 - vSeed * 5.0);
    a = pow(max(0.0, 1.0 - r), 1.6) * (0.75 + 0.25 * lumps) * 0.42;
  } else {
    a = (1.0 - abs(d.x) * 2.0) * sin(vUv.y * 3.14159) * 0.8;
  }
  gl_FragColor = vec4(xenxoShown(vec3(0.86, 0.96, 1.0) * uLight), a * vA * uK);
  #include <colorspace_fragment>
}`;

function airMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { uHalf: { value: new THREE.Vector3(1, 1, 1) }, uV: { value: new THREE.Vector3(0, 1, 0) }, uT: { value: 0 }, uK: { value: 0 }, uPuff: { value: 0 }, uWide: { value: 1 }, uLight: { value: 1 } },
    vertexShader: AIR_VS,
    fragmentShader: AIR_FS,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}

/** `n` cuadrados con su sorteo: los mismos para todas las corrientes. */
function airGeometry(n: number) {
  const plane = new THREE.PlaneGeometry(1, 1);
  const g = new THREE.InstancedBufferGeometry();
  g.index = plane.index;
  g.setAttribute("position", plane.getAttribute("position"));
  g.setAttribute("uv", plane.getAttribute("uv"));
  const seed = new Float32Array(n * 4);
  // Repartidas por la caja sin montones (una sucesión de baja discrepancia).
  for (let i = 0; i < n; i++) seed.set([(0.5 + i * 0.8191725) % 1, (0.5 + i * 0.6710436) % 1, (0.5 + i * 0.5497005) % 1, (0.5 + i * 0.7548777) % 1], i * 4);
  g.setAttribute("aSeed", new THREE.InstancedBufferAttribute(seed, 4));
  g.instanceCount = n;
  return g;
}

/**
 * El cuerpo de un chorro hacia arriba: una columna de aire (o de vapor) y unos remolinos que suben por ella.
 * Con las estelas solas no se veía, de día, dónde había que tirarse. Todo en una malla: una llamada de dibujo.
 */
const COLUMN_VS = /* glsl */ `
attribute vec3 aArc; // x: 0 la columna, 1 un remolino; y: su sorteo; z: por dónde va de su vuelta (0–1)
uniform vec3 uHalf;
uniform float uV;
uniform float uT;
varying vec3 vP;
varying float vArc;
void main() {
  vArc = aArc.x;
  vec3 p;
  if (aArc.x < 0.5) {
    // Un cuadro de pie que gira hacia la cámara; con ella encima se deshace.
    vec2 c = cameraPosition.xz - modelMatrix[3].xz;
    float far = length(c);
    vec2 d = far > 0.001 ? c / far : vec2(0.0, 1.0);
    p = vec3(d.y * position.x * uHalf.x, position.y * uHalf.y, -d.x * position.x * uHalf.x);
    vP = vec3(position.x, position.y * 0.5 + 0.5, smoothstep(uHalf.x * 0.8, uHalf.x * 2.0, far));
  } else {
    float h = fract(aArc.y * 7.13 + uT * uV * 0.35 / uHalf.y);
    float a = aArc.z * 2.7 + uT * 1.9 + aArc.y * 6.283;
    float r = uHalf.x * (0.7 + 0.28 * fract(aArc.y * 3.7)) + position.x * 0.2;
    p = vec3(cos(a) * r, (h * 2.0 - 1.0) * uHalf.y + aArc.z * 0.6 + position.x * 0.2, sin(a) * r);
    vP = vec3(aArc.z, h, 1.0);
  }
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}`;
const COLUMN_FS = /* glsl */ `
uniform vec3 uHalf;
uniform float uV;
uniform float uT;
uniform float uSteam;
uniform float uLight;
varying vec3 vP;
varying float vArc;
${DISPLAY_GLSL}
float xHash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
float xNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(xHash(i), xHash(i + vec2(1.0, 0.0)), f.x), mix(xHash(i + vec2(0.0, 1.0)), xHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
void main() {
  float a;
  float ends = smoothstep(0.0, 0.08, vP.y) * (1.0 - smoothstep(0.7, 1.0, vP.y));
  if (vArc < 0.5) {
    float x = abs(vP.x);
    // En metros, subiendo con el aire.
    float y = (vP.y * 2.0 * uHalf.y - mod(uT * uV * 0.4, 256.0));
    if (uSteam > 0.5) {
      float n = xNoise(vec2(vP.x * 1.8 + 5.0, y * 0.55)) * 0.65 + xNoise(vec2(vP.x * 4.5, y * 1.3)) * 0.35;
      a = smoothstep(0.18, 0.8, n) * 0.62 * (1.0 - x * x);
    } else {
      float n = xNoise(vec2(vP.x * 8.0, y * 0.35)) * 0.7 + xNoise(vec2(vP.x * 19.0, y * 0.6)) * 0.3;
      a = (0.1 + 0.5 * smoothstep(0.5, 0.85, n)) * (1.0 - x * x * x * x) + 0.22 * smoothstep(0.7, 0.95, x) * (1.0 - smoothstep(0.95, 1.0, x));
    }
    a *= vP.z;
  } else a = (uSteam > 0.5 ? 0.35 : 0.85) * smoothstep(0.0, 0.8, vP.x) * (1.0 - smoothstep(0.94, 1.0, vP.x));
  gl_FragColor = vec4(xenxoShown(mix(vec3(0.78, 0.95, 1.0), vec3(0.96, 0.97, 0.98), uSteam) * uLight), a * ends);
  #include <colorspace_fragment>
}`;

function columnMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { uHalf: { value: new THREE.Vector3(1, 1, 1) }, uV: { value: 1 }, uT: { value: 0 }, uSteam: { value: 0 }, uLight: { value: 1 } },
    vertexShader: COLUMN_VS,
    fragmentShader: COLUMN_FS,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}

/** El cuadro de la columna y sus remolinos (bandas inclinadas: se ven de lado y desde arriba). */
const SWIRLS = 5;
const SWIRL_STEPS = 22;
const columnGeo = (() => {
  const pos = [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], arc = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], idx = [0, 1, 2, 0, 2, 3];
  for (let k = 0; k < SWIRLS; k++) {
    for (let i = 0; i <= SWIRL_STEPS; i++) {
      const at = pos.length / 3;
      for (const x of [-0.5, 0.5]) {
        pos.push(x, 0, 0);
        arc.push(1, (k + 0.5) / SWIRLS, i / SWIRL_STEPS);
      }
      if (i < SWIRL_STEPS) idx.push(at, at + 1, at + 3, at, at + 3, at + 2);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("aArc", new THREE.Float32BufferAttribute(arc, 3));
  g.setIndex(idx);
  return g;
})();

function UpColumn({ air, light }: { air: Air; light: number }) {
  const mat = useMemo(columnMaterial, []);
  useEffect(() => () => mat.dispose(), [mat]);
  const mesh = useRef<THREE.Mesh>(null);
  useEffect(() => {
    const u = mat.uniforms;
    (u.uHalf!.value as THREE.Vector3).set(...air.half);
    u.uV!.value = air.v[1];
    u.uSteam!.value = air.look === "steam" ? 1 : 0;
    u.uLight!.value = light;
  }, [mat, air, light]);
  useFrame(() => {
    const m = mesh.current;
    if (!m) return;
    m.visible = Math.hypot(self.x - air.x, self.y - air.y, self.z - air.z) < AIR_FAR;
    if (m.visible) mat.uniforms.uT!.value = (gadgetMs() % 600_000) / 1000;
  });
  return <mesh ref={mesh} geometry={columnGeo} material={mat} position={[air.x, air.y, air.z]} frustumCulled={false} renderOrder={2} />;
}

interface Air {
  id: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
  half: [number, number, number];
  v: [number, number, number];
  look: "air" | "steam" | "gust";
  gust: GustDef | undefined;
}

function airsHere(): Air[] {
  const out: Air[] = [];
  for (const e of world.entities.values()) {
    const raw = e.components["wind@1"];
    if (raw === undefined) continue;
    const w = WindV1.safeParse(raw);
    const t = TransformV1.safeParse(e.components["transform@1"]);
    if (!w.success || !t.success) continue;
    const [ox, oz] = world.offsetOf(e.chunk_id);
    const [qx, qy, qz, qw] = t.data.r;
    out.push({
      id: e.entity_id, x: t.data.p[0] + ox, y: t.data.p[1], z: t.data.p[2] + oz, yaw: Math.atan2(2 * (qw * qy + qx * qz), 1 - 2 * (qy * qy + qx * qx)),
      half: w.data.half, v: w.data.v, look: w.data.look ?? "air", gust: w.data.gust,
    });
  }
  return out;
}

function AirColumn({ air, geometry, light }: { air: Air; geometry: THREE.BufferGeometry; light: number }) {
  const mat = useMemo(airMaterial, []);
  useEffect(() => () => mat.dispose(), [mat]);
  const mesh = useRef<THREE.Mesh>(null);
  useEffect(() => {
    const u = mat.uniforms;
    (u.uHalf!.value as THREE.Vector3).set(...air.half);
    // La velocidad va en los ejes del lugar; aquí, en los de su caja.
    const c = Math.cos(air.yaw), s = Math.sin(air.yaw);
    (u.uV!.value as THREE.Vector3).set(air.v[0] * c - air.v[2] * s, air.v[1], air.v[0] * s + air.v[2] * c);
    if (air.look === "steam") (u.uV!.value as THREE.Vector3).multiplyScalar(0.35);
    u.uPuff!.value = air.look === "steam" ? 1 : 0;
    // Las rachas, anchas y largas: hay que verlas venir.
    u.uWide!.value = air.look === "gust" ? 3.4 : 1;
    u.uLight!.value = light;
  }, [mat, air, light]);
  useFrame(() => {
    const m = mesh.current;
    if (!m) return;
    const ms = gadgetMs();
    const near = Math.hypot(self.x - air.x, self.y - air.y, self.z - air.z) < AIR_FAR;
    const k = near ? gustAt(air.gust, ms) : 0;
    m.visible = k > 0.01;
    if (!m.visible) return;
    mat.uniforms.uT!.value = (ms % 600_000) / 1000;
    mat.uniforms.uK!.value = k * (air.look === "gust" ? 1.2 : 1);
  });
  return <mesh ref={mesh} geometry={geometry} material={mat} position={[air.x, air.y, air.z]} rotation={[0, air.yaw, 0]} frustumCulled={false} renderOrder={2} />;
}

/**
 * La manga de viento que hay junto a cada racha: colgando, se pasa; si se levanta, va a soplar (se adelanta un
 * poco, para que dé tiempo a agacharse). Con las estelas solas se veía cuando ya empujaba.
 */
const SOCK_L = 1.5;
const SOCK_R = 0.2;
/** Lo que sube su poste, a qué distancia de lo que se pisa está (m) y cuánto antes avisa (s). */
const SOCK_UP = 2.5;
const SOCK_OFF = 0.5;
const SOCK_EARLY = 0.8;
/** Lo que se pisa está a esto (m) de lo más bajo de la caja de la racha (tools/forge/trastorre.py). */
const GUST_FLOOR = 0.6;
const SOCK_VS = /* glsl */ `
attribute float aS; // por dónde va de la manga (0–1); el poste, −1
attribute vec3 aColor;
uniform float uK;
uniform float uT;
varying vec3 vC;
void main() {
  vec3 p = position, n = normal;
  if (aS >= 0.0) {
    float th = mix(1.4, 0.05, uK) + sin(uT * 8.0 - aS * 5.0) * 0.12 * uK * aS;
    vec2 ax = vec2(cos(th), -sin(th)), up = vec2(sin(th), cos(th));
    p = vec3(ax * aS * ${SOCK_L.toFixed(2)} + up * position.y * mix(0.5, 1.0, uK), position.z + sin(uT * 6.1 - aS * 4.0) * 0.14 * uK * aS);
    n = vec3(up * normal.y, normal.z);
  }
  float l = 0.62 + 0.38 * max(dot(normalize(mat3(modelMatrix) * n), vec3(0.4, 0.83, 0.38)), 0.0);
  vC = aColor * l;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}`;
const SOCK_FS = /* glsl */ `
uniform float uLight;
varying vec3 vC;
${DISPLAY_GLSL}
void main() {
  gl_FragColor = vec4(xenxoShown(vC * uLight), 1.0);
  #include <colorspace_fragment>
}`;
const sockGeo = (() => {
  const pos: number[] = [], nor: number[] = [], col: number[] = [], along: number[] = [], idx: number[] = [];
  const BANDS = 6, SIDES = 10;
  for (let b = 0; b < BANDS; b++) {
    const c = b % 2 ? [0.95, 0.94, 0.9] : [0.95, 0.25, 0.14];
    const at = pos.length / 3;
    for (const e of [0, 1]) {
      const s = (b + e) / BANDS, r = SOCK_R * (1 - 0.42 * s);
      for (let j = 0; j <= SIDES; j++) {
        const f = (j / SIDES) * Math.PI * 2;
        pos.push(0, Math.cos(f) * r, Math.sin(f) * r);
        nor.push(0, Math.cos(f), Math.sin(f));
        col.push(...c);
        along.push(s);
      }
    }
    for (let j = 0; j < SIDES; j++) idx.push(at + j, at + j + SIDES + 1, at + j + 1, at + j + 1, at + j + SIDES + 1, at + j + SIDES + 2);
  }
  // El poste y el brazo que lo sujeta a lo que se pisa.
  for (const g of [new THREE.CylinderGeometry(0.03, 0.03, SOCK_UP + 0.2, 6).translate(0, 0.2 - (SOCK_UP + 0.2) / 2, 0), new THREE.BoxGeometry(SOCK_OFF, 0.05, 0.05).translate(SOCK_OFF / 2, -SOCK_UP, 0)]) {
    const at = pos.length / 3, P = g.getAttribute("position"), N = g.getAttribute("normal");
    for (let i = 0; i < P.count; i++) {
      pos.push(P.getX(i), P.getY(i), P.getZ(i));
      nor.push(N.getX(i), N.getY(i), N.getZ(i));
      col.push(0.32, 0.34, 0.37);
      along.push(-1);
    }
    for (const i of g.index!.array) idx.push(at + i);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute("aColor", new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute("aS", new THREE.Float32BufferAttribute(along, 1));
  g.setIndex(idx);
  return g;
})();

function Windsock({ air, gust, light }: { air: Air; gust: GustDef; light: number }) {
  const mat = useMemo(() => new THREE.ShaderMaterial({ uniforms: { uK: { value: 0 }, uT: { value: 0 }, uLight: { value: 1 } }, vertexShader: SOCK_VS, fragmentShader: SOCK_FS, side: THREE.DoubleSide }), []);
  useEffect(() => () => mat.dispose(), [mat]);
  useEffect(() => {
    mat.uniforms.uLight!.value = light;
  }, [mat, light]);
  const mesh = useRef<THREE.Mesh>(null);
  useFrame((_, dt) => {
    const m = mesh.current;
    if (!m) return;
    m.visible = Math.hypot(self.x - air.x, self.y - air.y, self.z - air.z) < AIR_FAR;
    if (!m.visible) return;
    const ms = gadgetMs();
    const want = Math.max(gustAt(gust, ms), 1 - gustIn(gust, ms) / SOCK_EARLY);
    mat.uniforms.uK!.value += (Math.max(0, want) - mat.uniforms.uK!.value) * Math.min(1, dt * 7);
    mat.uniforms.uT!.value = (ms % 600_000) / 1000;
  });
  const v = Math.hypot(air.v[0], air.v[2]) || 1, dx = air.v[0] / v, dz = air.v[2] / v;
  return <mesh ref={mesh} geometry={sockGeo} material={mat} position={[air.x - dx * SOCK_OFF, air.y - air.half[1] + GUST_FLOOR + SOCK_UP, air.z - dz * SOCK_OFF]} rotation={[0, Math.atan2(-dz, dx), 0]} />;
}

/** Desde qué velocidad por el aire (m/s) se ven estelas, y con cuánta están todas. */
const RUSH_MIN = 12;
const RUSH_FULL = 26;
/** La caja de las estelas alrededor de quien va deprisa (m). */
const RUSH_HALF = 5;

/** Las estelas que pasan al caer de alto, salir despedido o ir por la tirolina. */
function Rush({ geometry, light }: { geometry: THREE.BufferGeometry; light: number }) {
  const mat = useMemo(airMaterial, []);
  useEffect(() => () => mat.dispose(), [mat]);
  const mesh = useRef<THREE.Mesh>(null);
  const shown = useRef(0);
  const travel = useRef(0);
  useEffect(() => {
    (mat.uniforms.uHalf!.value as THREE.Vector3).setScalar(RUSH_HALF);
    mat.uniforms.uLight!.value = light;
  }, [mat, light]);
  const calm = useMemo(() => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches, []);
  useFrame((_, dt) => {
    const m = mesh.current;
    if (!m) return;
    const g = gadgetFx;
    const want = calm || !climbing.climb ? 0 : Math.min(1, Math.max(0, (g.air - RUSH_MIN) / (RUSH_FULL - RUSH_MIN)));
    shown.current += (want - shown.current) * Math.min(1, dt * 6);
    m.visible = shown.current > 0.02;
    if (!m.visible) return;
    m.position.set(self.x, self.y + 1, self.z);
    if (g.air > 4) (mat.uniforms.uV!.value as THREE.Vector3).set(-g.vx, -g.vy, -g.vz);
    // El recorrido se suma aparte: con `velocidad × hora`, al cambiar de velocidad pegaban un salto.
    travel.current = (travel.current + dt) % 1000;
    mat.uniforms.uT!.value = travel.current;
    mat.uniforms.uK!.value = shown.current * 0.75;
  });
  return <mesh ref={mesh} geometry={geometry} material={mat} visible={false} frustumCulled={false} renderOrder={3} />;
}

/* ------------------------------------------------------------------ */
/* Las tirolinas                                                        */
/* ------------------------------------------------------------------ */

const cableMat = new THREE.MeshLambertMaterial({ color: "#23262d" });
const handleMat = new THREE.MeshLambertMaterial({ color: "#ffc83d" });

function cableGeometry(l: Line) {
  const n = Math.max(8, Math.round(l.len / 1.2));
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= n; i++) {
    const p = new THREE.Vector3();
    linePoint(l, (l.len * i) / n, p);
    pts.push(p);
  }
  return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), n, 0.028, 5);
}

/** El manillar: dos ruedas en el cable y un tubo donde van las manos, a lo ancho. */
const handleGeo = (() => {
  const parts = [
    new THREE.CylinderGeometry(0.07, 0.07, 0.05, 10).rotateZ(Math.PI / 2).translate(0, 0.07, 0.12),
    new THREE.CylinderGeometry(0.07, 0.07, 0.05, 10).rotateZ(Math.PI / 2).translate(0, 0.07, -0.12),
    new THREE.BoxGeometry(0.03, 0.16, 0.34).translate(0.045, 0.03, 0),
    new THREE.CylinderGeometry(ZIP_BAR.r, ZIP_BAR.r, 0.62, 8).rotateZ(Math.PI / 2).translate(0, -ZIP_BAR.drop, 0),
  ];
  const pos: number[] = [], nor: number[] = [], idx: number[] = [];
  for (const g of parts) {
    const off = pos.length / 3;
    pos.push(...(g.getAttribute("position").array as Float32Array));
    nor.push(...(g.getAttribute("normal").array as Float32Array));
    for (const i of g.index!.array) idx.push(off + i);
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  out.setIndex(idx);
  return out;
})();

function Cable({ line }: { line: Line }) {
  const geo = useMemo(() => cableGeometry(line), [line]);
  useEffect(() => () => geo.dispose(), [geo]);
  return <mesh geometry={geo} material={cableMat} />;
}

/** El manillar de quien va por un cable; parado, espera arriba del primero. */
function Handle({ lines }: { lines: readonly Line[] }) {
  const g = useRef<THREE.Mesh>(null);
  const first = lines[0]!;
  const p = useMemo(() => linePoint(first, 0.6, { x: 0, y: 0, z: 0 }), [first]);
  const yaw = Math.atan2(first.fx, first.fz);
  useFrame((_, dt) => {
    const m = g.current;
    if (!m) return;
    const z = gadgetFx.zip;
    if (z.v > 0) {
      m.position.set(z.x, z.y, z.z);
      m.rotation.set(0, Math.atan2(z.fx, z.fz), 0);
    } else {
      // Al soltarlo vuelve arriba él solo.
      const k = Math.min(1, dt * 1.6);
      m.position.set(m.position.x + (p.x - m.position.x) * k, m.position.y + (p.y - m.position.y) * k, m.position.z + (p.z - m.position.z) * k);
    }
  });
  return <mesh ref={g} geometry={handleGeo} material={handleMat} position={[p.x, p.y, p.z]} rotation={[0, yaw, 0]} />;
}

/** Los de los demás: los que quepan a la vez (nadie espera a nadie), escondidos hasta que alguien va por un cable (riders.ts). */
function RiderHandles() {
  useFrame(sweepHandles);
  return (
    <>
      {[0, 1, 2, 3].map((k) => (
        <mesh key={k} ref={(o) => (o ? addHandle(o) : undefined)} geometry={handleGeo} material={handleMat} />
      ))}
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Lo que salta: el aro de un bote y los trocitos                       */
/* ------------------------------------------------------------------ */

const RINGS = 4;
const BITS = 40;
const RING_S = 0.42;
const ringGeo = new THREE.RingGeometry(0.82, 1, 40).rotateX(-Math.PI / 2);
const bitGeo = new THREE.BoxGeometry(1, 1, 1);

/** De qué color y cómo cae lo que salta con cada bote (nada: solo el aro). */
const BURST: Record<string, { colors: string[]; n: number; size: number; up: number; out: number; g: number; drag: number }> = {
  soft: { colors: ["#ffffff", "#f3ecd9"], n: 7, size: 0.07, up: 2.4, out: 1.8, g: 2.4, drag: 2.2 },
  hot: { colors: ["#ff8a3d", "#ffc83d"], n: 9, size: 0.045, up: 5, out: 2.6, g: 9, drag: 0.4 },
  squeak: { colors: ["#ffd84a"], n: 6, size: 0.06, up: 3.4, out: 2.2, g: 8, drag: 0.6 },
  toaster: { colors: ["#a8703a", "#7a4a22"], n: 9, size: 0.055, up: 5, out: 1.8, g: 11, drag: 0.3 },
  rocket: { colors: ["#ff8a3d", "#ffd9a0", "#cfd6dd"], n: 14, size: 0.09, up: -3, out: 4.6, g: 3, drag: 1.6 },
  bell: { colors: ["#ffe28a"], n: 6, size: 0.05, up: 4, out: 2.4, g: 9, drag: 0.4 },
};
const CRUMBS = { colors: ["#c79a62", "#8a5f38"], n: 9, size: 0.09, up: 1.6, out: 1.6, g: 11, drag: 0.2 };
const STARS = { colors: ["#ffe28a", "#ffffff"], n: 9, size: 0.07, up: 4, out: 4.6, g: 7, drag: 0.8 };

function Bursts({ night }: { night: boolean }) {
  const made = useMemo(() => {
    const group = new THREE.Group();
    const rings = Array.from({ length: RINGS }, () => {
      const mat = new THREE.MeshBasicMaterial({ color: "#ffffff", transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true });
      const m = new THREE.Mesh(ringGeo, mat);
      m.visible = false;
      m.renderOrder = 2;
      group.add(m);
      return { m, mat, t: -1, r: 1 };
    });
    const bits = new THREE.InstancedMesh(bitGeo, new THREE.MeshBasicMaterial(), BITS);
    bits.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const zero = new THREE.Matrix4().makeScale(0, 0, 0);
    const c = new THREE.Color();
    for (let i = 0; i < BITS; i++) {
      bits.setMatrixAt(i, zero);
      bits.setColorAt(i, c);
    }
    bits.frustumCulled = false;
    group.add(bits);
    return { group, rings, bits, p: new Float32Array(BITS * 3), v: new Float32Array(BITS * 3), life: new Float32Array(BITS), size: new Float32Array(BITS), g: new Float32Array(BITS), drag: new Float32Array(BITS), next: 0, live: false, bounce: gadgetFx.bounce.n, crumble: gadgetFx.crumble.n, hit: gadgetFx.hit.n, touch: gadgetFx.touch.n };
  }, []);
  useEffect(
    () => () => {
      for (const r of made.rings) r.mat.dispose();
      (made.bits.material as THREE.Material).dispose();
      made.bits.dispose();
    },
    [made],
  );
  useEffect(() => {
    (made.bits.material as THREE.MeshBasicMaterial).color.setScalar(night ? 0.6 : 1);
    for (const r of made.rings) r.mat.color.setScalar(night ? 0.7 : 1);
  }, [made, night]);

  useFrame((_, raw) => {
    const dt = Math.min(raw, 0.05);
    const S = made;
    const f = gadgetFx;
    if (f.bounce.n !== S.bounce) {
      S.bounce = f.bounce.n;
      bounceSound(f.bounce.sound, f.bounce.up);
      ring(S, f.bounce.x, f.bounce.y + 0.05, f.bounce.z, 0.7 + f.bounce.up * 0.06);
      const b = f.bounce.sound ? BURST[f.bounce.sound] : undefined;
      if (b) burst(S, f.bounce.x, f.bounce.y + 0.1, f.bounce.z, b);
    }
    if (f.crumble.n !== S.crumble) {
      S.crumble = f.crumble.n;
      if (f.crumble.what === "shake") creak();
      else if (f.crumble.what === "fall") {
        crack();
        burst(S, f.crumble.x, f.crumble.y, f.crumble.z, CRUMBS);
      }
    }
    if (f.hit.n !== S.hit) {
      S.hit = f.hit.n;
      bonk();
      burst(S, f.hit.x, f.hit.y, f.hit.z, STARS);
    }
    if (f.touch.n !== S.touch) {
      S.touch = f.touch.n;
      if (climbing.climb) touchSound(f.touch.kind);
      if (climbing.climb && f.touch.kind === "kick") ring(S, self.x, self.y + 0.4, self.z, 0.45);
    }
    for (const r of S.rings) {
      if (r.t < 0) continue;
      r.t += dt;
      const k = r.t / RING_S;
      if (k >= 1) {
        r.t = -1;
        r.m.visible = false;
        continue;
      }
      const e = 1 - (1 - k) * (1 - k);
      r.m.scale.setScalar(r.r * (0.35 + 1.05 * e));
      r.mat.opacity = 0.55 * (1 - k);
    }
    if (!S.live) return;
    let live = false;
    for (let i = 0; i < BITS; i++) {
      if (S.life[i]! <= 0) continue;
      S.life[i]! -= dt;
      const o = i * 3;
      const drag = Math.exp(-S.drag[i]! * dt);
      S.v[o]! *= drag;
      S.v[o + 1] = S.v[o + 1]! * drag - S.g[i]! * dt;
      S.v[o + 2]! *= drag;
      S.p[o]! += S.v[o]! * dt;
      S.p[o + 1]! += S.v[o + 1]! * dt;
      S.p[o + 2]! += S.v[o + 2]! * dt;
      const left = S.life[i]!;
      const s = left > 0 ? S.size[i]! * Math.min(1, left * 4) : 0;
      live ||= left > 0;
      _m.makeRotationFromEuler(_e.set(S.p[o + 1]! * 5 + i, i * 2.4 + left * 6, S.p[o]! * 3));
      _m.scale(_s.setScalar(s));
      _m.setPosition(S.p[o]!, S.p[o + 1]!, S.p[o + 2]!);
      S.bits.setMatrixAt(i, _m);
    }
    S.bits.instanceMatrix.needsUpdate = true;
    S.live = live;
  });
  return <primitive object={made.group} />;
}
const _m = new THREE.Matrix4();
const _e = new THREE.Euler();
const _s = new THREE.Vector3();
const _col = new THREE.Color();

function ring(S: { rings: { m: THREE.Mesh; t: number; r: number }[] }, x: number, y: number, z: number, r: number) {
  let slot = S.rings[0]!;
  for (const q of S.rings) if (q.t < 0) {
    slot = q;
    break;
  } else if (q.t > slot.t) slot = q;
  slot.t = 0;
  slot.r = r;
  slot.m.position.set(x, y, z);
  slot.m.visible = true;
}

function burst(
  S: { bits: THREE.InstancedMesh; p: Float32Array; v: Float32Array; life: Float32Array; size: Float32Array; g: Float32Array; drag: Float32Array; next: number; live: boolean },
  x: number, y: number, z: number, b: (typeof BURST)[string],
) {
  for (let k = 0; k < b.n; k++) {
    const i = S.next;
    S.next = (S.next + 1) % BITS;
    const a = ((k + Math.random() * 0.6) / b.n) * Math.PI * 2;
    const out = b.out * (0.6 + Math.random() * 0.7);
    S.p.set([x + Math.cos(a) * 0.3, y, z + Math.sin(a) * 0.3], i * 3);
    S.v.set([Math.cos(a) * out, b.up * (0.7 + Math.random() * 0.6), Math.sin(a) * out], i * 3);
    S.life[i] = 0.6 + Math.random() * 0.5;
    S.size[i] = b.size * (0.7 + Math.random() * 0.7);
    S.g[i] = b.g;
    S.drag[i] = b.drag;
    S.bits.setColorAt(i, _col.set(b.colors[k % b.colors.length]!));
  }
  if (S.bits.instanceColor) S.bits.instanceColor.needsUpdate = true;
  S.live = true;
}

/* ------------------------------------------------------------------ */
/* Dónde se va a caer                                                   */
/* ------------------------------------------------------------------ */

/** Lo que mide de radio la sombra pegada a los pies y cuánto crece por metro de altura; desde qué altura (m) ya no se ve. */
const FOOT_R = 0.42;
const FOOT_GROW = 0.035;
const FOOT_FAR = 16;

const FOOT_VS = /* glsl */ `
varying vec2 vUv;
varying vec2 vAt;
void main() {
  vUv = uv * 2.0 - 1.0;
  vec4 w = modelMatrix * vec4(position, 1.0);
  vAt = w.xz;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
const FOOT_FS = /* glsl */ `
uniform float uK;
uniform float uAir;
uniform vec4 uBox;
uniform vec2 uTurn;
varying vec2 vUv;
varying vec2 vAt;
${DISPLAY_GLSL}
void main() {
  // Solo encima de lo que se pisa: por fuera del canto quedaría en el aire.
  vec2 d = vAt - uBox.xy;
  vec2 l = vec2(d.x * uTurn.x - d.y * uTurn.y, d.x * uTurn.y + d.y * uTurn.x);
  if (abs(l.x) > uBox.z || abs(l.y) > uBox.w) discard;
  float r = length(vUv);
  float shade = (1.0 - smoothstep(0.35, 1.0, r)) * 0.62;
  // En el aire, un filo claro: también se ve de noche y sobre lo oscuro.
  float rim = smoothstep(0.80, 0.88, r) * (1.0 - smoothstep(0.92, 1.0, r)) * uAir * 0.75;
  float a = max(shade, rim) * uK;
  if (a < 0.004) discard;
  gl_FragColor = vec4(xenxoShown(vec3(rim > shade ? 1.0 : 0.0)), a);
  #include <colorspace_fragment>
}`;

/**
 * La sombra de quien sube, a plomo debajo de él: en los distritos el sol no da sombra (ni en un móvil), y sin
 * ella no hay forma de saber, en el aire, si se va a caer en el sitio o delante. En el aire lleva un filo claro.
 */
function FootShadow() {
  const mesh = useRef<THREE.Mesh>(null);
  const mat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        uniforms: { uK: { value: 0 }, uAir: { value: 0 }, uBox: { value: new THREE.Vector4(0, 0, 1, 1) }, uTurn: { value: new THREE.Vector2(1, 0) } },
        vertexShader: FOOT_VS,
        fragmentShader: FOOT_FS,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      }),
    [],
  );
  const geo = useMemo(() => new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2), []);
  useEffect(
    () => () => {
      mat.dispose();
      geo.dispose();
    },
    [mat, geo],
  );
  useFrame((_, dt) => {
    const m = mesh.current;
    if (!m) return;
    const u = mat.uniforms;
    const there = climbing.climb !== null && !view.firstPerson && topUnder(self.x, self.z, self.y + 0.25);
    const h = there ? Math.max(0, self.y - under.y) : FOOT_FAR;
    const air = Math.min(1, Math.max(0, h - 0.15) * 4);
    u.uAir!.value += (air - (u.uAir!.value as number)) * Math.min(1, dt * 14);
    u.uK!.value = there ? Math.max(0, 1 - h / FOOT_FAR) * (0.75 + 0.25 * air) : 0;
    m.visible = (u.uK!.value as number) > 0.02;
    if (!m.visible) return;
    m.position.set(self.x, under.y + 0.015, self.z);
    m.scale.setScalar(FOOT_R + FOOT_GROW * h);
    (u.uBox!.value as THREE.Vector4).set(under.x, under.z, under.hx, under.hz);
    (u.uTurn!.value as THREE.Vector2).set(under.c, under.s);
  });
  return <mesh ref={mesh} geometry={geo} material={mat} frustumCulled={false} renderOrder={1} visible={false} />;
}

/** El viento en los oídos y los avisos con sonido. */
function Sounds() {
  const air = useMemo(() => new AirNoise(), []);
  const told = useRef<ClimbNote | null>(climbing.note);
  useEffect(() => () => air.stop(), [air]);
  useFrame(() => {
    const f = gadgetFx;
    const here = !!climbing.climb;
    const rush = here ? Math.max(0, f.air - 6) / 26 : 0;
    const blow = here ? Math.min(0.55, f.wind * 0.05 + (f.lift ? 0.4 : 0)) : 0;
    air.set(Math.max(rush, blow), here ? f.zip.v : 0);
    if (climbing.note !== told.current) {
      told.current = climbing.note;
      const n = climbing.note;
      if (n?.kind === "stage") stageSound(n.stage);
      else if (n?.kind === "top") stageSound(6, true);
    }
  });
  return null;
}

/* ------------------------------------------------------------------ */

export function Gadgets() {
  useWorldVersion();
  const g = useGraphics();
  const key = world.getEntitiesVersion();
  const airs = useMemo(airsHere, [key, world.chunkId]); // eslint-disable-line react-hooks/exhaustive-deps
  const lines = useMemo(() => [...zipLines()], [key, world.chunkId]); // eslint-disable-line react-hooks/exhaustive-deps
  const some = useMemo(() => {
    for (const e of world.entities.values()) if (e.components["climb@1"] !== undefined || e.components["bounce@1"] !== undefined) return true;
    return false;
  }, [key, world.chunkId]); // eslint-disable-line react-hooks/exhaustive-deps
  const n = g.features.airFx;
  const geometry = useMemo(() => airGeometry(n), [n]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  const night = g.ambience === "night";
  const light = night ? 0.5 : 1;
  if (!some && !airs.length && !lines.length) return null;
  return (
    <>
      {airs.map((a) => (
        <AirColumn key={a.id} air={a} geometry={geometry} light={light} />
      ))}
      {airs.map((a) => a.v[1] > 1 && !a.gust && <UpColumn key={a.id} air={a} light={light} />)}
      {airs.map((a) => a.gust && a.look === "gust" && <Windsock key={a.id} air={a} gust={a.gust} light={light} />)}
      {lines.map((l) => (
        <Cable key={l.id} line={l} />
      ))}
      {lines.length > 0 && <Handle lines={lines} />}
      {lines.length > 0 && <RiderHandles />}
      {some && <Bursts night={night} />}
      {some && !g.inXR && <Rush geometry={geometry} light={light} />}
      {some && !g.inXR && <FootShadow />}
      {some && <Sounds />}
    </>
  );
}
