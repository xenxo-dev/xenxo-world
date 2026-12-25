/**
 * Lo que se ve y se oye de una torre (§9 undecies), además de sus modelos: el cable de las tirolinas y su
 * manillar, el aire de los ventiladores, el vapor y las rachas, lo que salta al botar o al romperse algo,
 * las estelas al ir deprisa y los sonidos (gadget-audio.ts). Lo que se mueve lo lleva moved.ts.
 *
 * Rendimiento: el aire va entero en un shader (instanciado, uno para todo: `FEATURES.airFx`), lo demás sale
 * de unos pocos objetos hechos de antemano y montados con el lugar (se compilan con él: warm.ts), y nada
 * crea objetos por frame.
 */
import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import { gustAt, TransformV1, WindV1, type GustDef } from "@xenxo/protocol";
import { useWorldVersion, world } from "../../net/world-store";
import { DISPLAY_GLSL } from "../display";
import { useGraphics } from "../graphics";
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
    vec3 side = normalize(cross(d, normalize(mv.xyz)) + vec3(1e-5));
    float near = clamp(-mv.z / 6.0, 0.25, 1.6);
    mv.xyz += d * position.y * (0.5 + speed * 0.075) + side * position.x * 0.03 * near;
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
    a = (1.0 - abs(d.x) * 2.0) * sin(vUv.y * 3.14159) * 0.5;
  }
  gl_FragColor = vec4(xenxoShown(vec3(0.93, 0.96, 1.0) * uLight), a * vA * uK);
  #include <colorspace_fragment>
}`;

function airMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { uHalf: { value: new THREE.Vector3(1, 1, 1) }, uV: { value: new THREE.Vector3(0, 1, 0) }, uT: { value: 0 }, uK: { value: 0 }, uPuff: { value: 0 }, uLight: { value: 1 } },
    vertexShader: AIR_VS,
    fragmentShader: AIR_FS,
    transparent: true,
    depthWrite: false,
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
      const mat = new THREE.MeshBasicMaterial({ color: "#ffffff", transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide });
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
      {lines.map((l) => (
        <Cable key={l.id} line={l} />
      ))}
      {lines.length > 0 && <Handle lines={lines} />}
      {lines.length > 0 && <RiderHandles />}
      {some && <Bursts night={night} />}
      {some && !g.inXR && <Rush geometry={geometry} light={light} />}
      {some && <Sounds />}
    </>
  );
}
