/**
 * El coche dibujado: la carrocería con su interior, dos puertas que se abren por la bisagra y cuatro
 * ruedas que giran, suben y bajan con la suspensión y tuercen las delanteras (Car Concept de
 * Khronos, CC BY 4.0). Cada coche lleva la pintura de quien lo conduce y su daño (damage.ts, a la
 * vista con dents.ts: abolladuras, lunas y luces rotas, ruedas torcidas o que faltan y discos al rojo
 * de tanto frenar). Lo usan el coche propio (con la física) y los de los demás (con su pose). Quien lo
 * mueve aplica la pose en su propio useFrame (`applyCarPose`), justo después de calcularla: coche,
 * persona y cámara van en el mismo frame.
 */
import { memo, useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { useGLTF } from "@react-three/drei";
import * as THREE from "three";
import { SEED_ASSETS } from "../../../../realtime/src/seed-assets";
import { assetUrl } from "../../config";
import { useGraphics } from "../graphics";
import { castSun } from "../lit";
import { lightweight } from "../materials";
import { useWarmedAll } from "../useWarmed";
import { CAR } from "./car";
import { createDamage, WHEEL_LOST, type Damage } from "./damage";
import { createCarLook, dentedMaterial, lookFrom, setToCar, type CarLook } from "./dents";

export interface CarPose {
  /** Origen del coche (en el suelo) y su giro completo. */
  p: THREE.Vector3;
  q: THREE.Quaternion;
  /** Giro de las ruedas delanteras (rad) y vueltas de las ruedas. */
  steer: number;
  spin: number;
  /** Altura de cada rueda (si la da la física; si no, la de reposo). */
  wheelY: Float32Array | null;
  /** Puertas abiertas (0 cerrada, 1 abierta del todo). */
  doorL: number;
  doorR: number;
  visible: boolean;
  /** Su daño (damage.ts) y el calor de cada disco de freno (0 frío, 1 al rojo). */
  damage: Damage;
  heat: Float32Array;
}

export function createCarPose(): CarPose {
  return { p: new THREE.Vector3(), q: new THREE.Quaternion(), steer: 0, spin: 0, wheelY: null, doorL: 0, doorR: 0, visible: false, damage: createDamage(), heat: new Float32Array(4) };
}

/** Un material de puerta con su paso a ejes de la puerta (se recoloca al abrirse). */
interface DoorMat {
  mat: THREE.Material;
  base: THREE.Matrix4;
}

/** Los nodos que se mueven (los rellena CarModel al montarse). */
export interface CarHandle {
  root: THREE.Group | null;
  doorL: THREE.Group | null;
  doorR: THREE.Group | null;
  steer: (THREE.Group | null)[];
  spin: (THREE.Group | null)[];
  /** Lo que cambia con el daño (sin daño, null: el fantasma). */
  look: CarLook | null;
  doorMats: [DoorMat[], DoorMat[]];
  /** El giro de cada puerta con el que se colocaron sus materiales. */
  doorAt: [number, number];
  /** El disco de freno de cada rueda (su material, para que brille). */
  discs: (THREE.MeshStandardMaterial | null)[];
}
export function createCarHandle(): CarHandle {
  return { root: null, doorL: null, doorR: null, steer: [], spin: [], look: null, doorMats: [[], []], doorAt: [NaN, NaN], discs: [] };
}

/** Las puertas abren deprisa al principio y frenan al final (como una de verdad). */
const ease = (t: number) => 1 - (1 - t) * (1 - t);

const _m = new THREE.Matrix4();
const _r = new THREE.Matrix4();
/** De ejes de la malla de una puerta a ejes del coche, con la puerta girada `a` en su bisagra. */
function doorToCar(hinge: { x: number; y: number; z: number }, a: number, base: THREE.Matrix4, out: THREE.Matrix4) {
  return out.makeTranslation(hinge.x, hinge.y, hinge.z).multiply(_r.makeRotationY(a)).multiply(base);
}

/** Las ruedas torcidas: hacia dónde se tuercen (rad) por cada nivel de daño. */
const CAMBER = 0.05;
const TOE_FRONT = 0.012;
const TOE_REAR = -0.008;
/** El disco al rojo: desde qué calor empieza a verse, y su color. */
const GLOW_FROM = 0.45;
const GLOW = new THREE.Color(1, 0.22, 0.02);

export function applyCarPose(h: CarHandle, pose: CarPose) {
  const r = h.root;
  if (!r) return;
  r.visible = pose.visible;
  if (!pose.visible) return;
  r.position.copy(pose.p);
  r.quaternion.copy(pose.q);
  const aL = -ease(pose.doorL) * CAR.doorOpen, aR = ease(pose.doorR) * CAR.doorOpen;
  if (h.doorL) h.doorL.rotation.y = aL;
  if (h.doorR) h.doorR.rotation.y = aR;
  // Las abolladuras de las puertas siguen a la chapa, abiertas o cerradas.
  if (aL !== h.doorAt[0]) {
    h.doorAt[0] = aL;
    for (const d of h.doorMats[0]) setToCar(d.mat, doorToCar(CAR.hingeL, aL, d.base, _m));
  }
  if (aR !== h.doorAt[1]) {
    h.doorAt[1] = aR;
    for (const d of h.doorMats[1]) setToCar(d.mat, doorToCar(CAR.hingeR, aR, d.base, _m));
  }
  if (h.look) lookFrom(h.look, pose.damage);
  const dmg = h.look ? pose.damage : null;
  for (let i = 0; i < 4; i++) {
    const w = CAR.wheels[i]!;
    const k = dmg ? dmg.wheel[i]! : 0;
    const s = h.steer[i];
    if (s) {
      // Una rueda que se ha soltado no está; una torcida va algo inclinada y girada hacia su lado.
      s.visible = k < WHEEL_LOST;
      s.position.y = pose.wheelY ? pose.wheelY[i]! : w.y;
      const side = w.left ? 1 : -1;
      // (Inclinada por arriba hacia dentro del coche: alrededor de Z, a un lado y al otro según la rueda.)
      s.rotation.set(0, (w.front ? pose.steer : 0) + (w.front ? TOE_FRONT : TOE_REAR) * side * k, CAMBER * side * k, "YXZ");
    }
    const sp = h.spin[i];
    if (sp) sp.rotation.x = pose.spin;
    const disc = h.discs[i];
    if (disc) {
      const g = Math.max(0, Math.min(1, (pose.heat[i]! - GLOW_FROM) / 0.6));
      disc.emissive.copy(GLOW).multiplyScalar(g * 2.2);
    }
  }
}

const paints = new Map<string, THREE.Material>();
function paintOf(m: THREE.Material, color: string): THREE.Material {
  const k = `${m.uuid}|${color}`;
  let out = paints.get(k);
  if (!out) {
    out = m.clone();
    (out as THREE.MeshStandardMaterial).color.set(color);
    paints.set(k, out);
  }
  return out;
}

/**
 * La matrícula de cada coche: «XENXO» y el número de jugador de su dueño (cars.ts del protocolo), en
 * una textura de 512 × 128 como la del modelo, con la fuente de la marca (Unbounded, ya cargada por
 * la web). Una por texto: la comparten los coches que la llevan.
 */
const plates = new Map<string, THREE.CanvasTexture>();
function plateTexture(text: string): THREE.CanvasTexture {
  let tex = plates.get(text);
  if (tex) return tex;
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 128;
  tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  // Como las del glTF: sin dar la vuelta a la imagen.
  tex.flipY = false;
  tex.anisotropy = 4;
  const draw = () => {
    const c = canvas.getContext("2d");
    if (!c) return;
    // Como la de serie (tools/models/library/car-plate.mjs): fondo oscuro, marco discreto y letras claras.
    c.fillStyle = "#0b0f18";
    c.fillRect(0, 0, 512, 128);
    c.strokeStyle = "#2c3654";
    c.lineWidth = 3;
    c.beginPath();
    c.roundRect?.(7, 7, 498, 114, 14);
    c.stroke();
    c.fillStyle = "#eef2f8";
    c.textAlign = "center";
    c.textBaseline = "middle";
    let size = 68;
    c.font = `700 ${size}px "Unbounded", sans-serif`;
    while (c.measureText(text).width > 460 && size > 30) c.font = `700 ${(size -= 4)}px "Unbounded", sans-serif`;
    c.fillText(text, 256, 68);
    tex!.needsUpdate = true;
  };
  draw();
  // Si la fuente aún no estaba, se vuelve a pintar cuando llega.
  void document.fonts?.load('700 68px "Unbounded"').then(draw, () => {});
  plates.set(text, tex);
  return tex;
}

const plateMats = new Map<string, THREE.Material>();
function plateOf(m: THREE.Material, text: string): THREE.Material {
  const k = `${m.uuid}|${text}`;
  let out = plateMats.get(k);
  if (!out) {
    out = m.clone();
    (out as THREE.MeshStandardMaterial).map = plateTexture(text);
    plateMats.set(k, out);
  }
  return out;
}

/** El fantasma (el rival de la casa, Ghost.tsx): medio transparente, sin tapar lo de detrás. */
const ghosts = new Map<string, THREE.Material>();
function ghostOf(m: THREE.Material): THREE.Material {
  let out = ghosts.get(m.uuid);
  if (!out) {
    out = m.clone();
    out.transparent = true;
    out.opacity = 0.42;
    out.depthWrite = false;
    ghosts.set(m.uuid, out);
  }
  return out;
}

type Part = "body" | "doorL" | "doorR" | "wheel";

/**
 * Una pieza del coche (una copia de su modelo) con sus materiales: la pintura, ligeros si toca y, si
 * el coche lleva daño (`look`), una copia de cada uno con el parche de dents.ts.
 */
function useCarScene(name: string, light: boolean, pbr: boolean, part: Part, look: CarLook | null, paint?: string, ghost = false, plate?: string) {
  const entry = SEED_ASSETS[name];
  const lod = entry ? entry.lods[light ? entry.lods.length - 1 : 0] : undefined;
  const gltf = useGLTF(lod ? assetUrl(lod.hash) : "data:,", false, true);
  const made = useMemo(() => {
    const c = gltf.scene.clone(true);
    c.updateMatrixWorld(true);
    const doors: DoorMat[] = [];
    const own: THREE.Material[] = [];
    const hinge = part === "doorL" ? CAR.hingeL : part === "doorR" ? CAR.hingeR : null;
    c.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || Array.isArray(m.material)) return;
      // La pintura principal, del color de cada coche, y la matrícula, con su número (el resto, tal cual).
      let mat = paint && /^Paint 1/.test(m.material.name) ? paintOf(m.material, paint) : m.material;
      if (plate && /^license/i.test(m.material.name) && (m.material as THREE.MeshStandardMaterial).map) mat = plateOf(mat, plate);
      if (!pbr) mat = lightweight(mat);
      if (ghost) {
        mat = ghostOf(mat);
        m.renderOrder = 3;
      } else if (look && part !== "wheel") {
        const base = m.matrixWorld.clone();
        const toCar = hinge ? doorToCar(hinge, 0, base, new THREE.Matrix4()) : base;
        mat = dentedMaterial(mat, look, toCar);
        own.push(mat);
        if (hinge) doors.push({ mat, base });
      }
      m.material = mat;
      castSun(m, !ghost, true);
    });
    return { scene: c, doors, own };
  }, [gltf, pbr, paint, ghost, look, part, plate]);
  // Los materiales de este coche se van con él (los programas y las texturas, compartidos, se quedan).
  useEffect(() => () => made.own.forEach((m) => m.dispose()), [made]);
  return made;
}

/** La mancha de sombra de debajo (los bajos no dejan pasar la luz): sin ella el coche parece flotar. */
const shadeGeo = new THREE.PlaneGeometry(CAR.width + 1, CAR.length + 1).rotateX(-Math.PI / 2);
const shadeMat = new THREE.ShaderMaterial({
  vertexShader: /* glsl */ `
    varying vec2 vP;
    void main() {
      vP = position.xz;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`,
  fragmentShader: /* glsl */ `
    varying vec2 vP;
    void main() {
      vec2 q = abs(vP) - vec2(${(CAR.width / 2 - 0.45).toFixed(3)}, ${(CAR.length / 2 - 0.45).toFixed(3)});
      float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0);
      gl_FragColor = vec4(0.01, 0.012, 0.024, 0.72 * (1.0 - smoothstep(-0.15, 0.62, d)));
      #include <colorspace_fragment>
    }`,
  transparent: true,
  depthWrite: false,
  polygonOffset: true,
  polygonOffsetFactor: -2,
  polygonOffsetUnits: -2,
});

export const CarModel = memo(function CarModel({ handle, paint, ghost = false, plate }: { handle: CarHandle; paint: string; ghost?: boolean; plate?: string }) {
  const g = useGraphics();
  const f = g.features;
  const light = f.lod === "light";
  const M = CAR.models;
  // Lo que cambia con el daño de este coche (el fantasma no se abolla).
  const look = useMemo(() => (ghost ? null : createCarLook()), [ghost]);
  const body = useCarScene(M.body, light, f.pbr, "body", look, paint, ghost, plate);
  const doorL = useCarScene(M.doorL, light, f.pbr, "doorL", look, paint, ghost);
  const doorR = useCarScene(M.doorR, light, f.pbr, "doorR", look, paint, ghost);
  const wheelL = useCarScene(M.wheelL, light, f.pbr, "wheel", null, undefined, ghost);
  const wheelR = useCarScene(M.wheelR, light, f.pbr, "wheel", null, undefined, ghost);
  // Cuatro ruedas: dos de cada lado (clones de la misma geometría), cada una con su disco de freno
  // (su material, para que brille solo el que se ha calentado).
  const wheels = useMemo(() => {
    const discs: (THREE.MeshStandardMaterial | null)[] = [];
    const list = CAR.wheels.map((w, i) => {
      const c = (w.left ? wheelL.scene : wheelR.scene).clone(true);
      discs[i] = null;
      if (!ghost)
        c.traverse((o) => {
          const m = o as THREE.Mesh;
          if (m.isMesh && !Array.isArray(m.material) && /^Disc/.test(m.material.name) && "emissive" in m.material) {
            const d = m.material.clone() as THREE.MeshStandardMaterial;
            m.material = d;
            discs[i] = d;
          }
        });
      return c;
    });
    return { list, discs };
  }, [wheelL, wheelR, ghost]);
  useEffect(() => () => wheels.discs.forEach((d) => d?.dispose()), [wheels]);
  useEffect(() => {
    handle.look = look;
    handle.doorMats = [doorL.doors, doorR.doors];
    handle.doorAt = [NaN, NaN];
    handle.discs = wheels.discs;
  }, [handle, look, doorL, doorR, wheels]);
  const hl = CAR.hingeL, hr = CAR.hingeR;
  // El coche entra entero y con sus shaders ya compilados (world/warm.ts): sacarlo no congela la imagen.
  const parts = useMemo(() => [body.scene, doorL.scene, doorR.scene, ...wheels.list], [body, doorL, doorR, wheels]);
  const ready = useWarmedAll(parts, f.post);

  return (
    <group ref={(o) => void (handle.root = o)} visible={false}>
      {ready && !ghost && <mesh geometry={shadeGeo} material={shadeMat} position={[0, 0.03, CAR.centerZ]} renderOrder={1} />}
      {ready && <primitive object={body.scene} />}
      <group ref={(o) => void (handle.doorL = o)} position={[hl.x, hl.y, hl.z]}>
        {ready && <primitive object={doorL.scene} />}
      </group>
      <group ref={(o) => void (handle.doorR = o)} position={[hr.x, hr.y, hr.z]}>
        {ready && <primitive object={doorR.scene} />}
      </group>
      {CAR.wheels.map((w, i) => (
        <group key={i} ref={(o) => void (handle.steer[i] = o)} position={[w.x, w.y, w.z]}>
          <group ref={(o) => void (handle.spin[i] = o)}>{ready && <primitive object={wheels.list[i]!} />}</group>
        </group>
      ))}
    </group>
  );
});

/**
 * Las ruedas que se han soltado del coche propio (las lleva su física: CarSim, `state.loose`), rodando
 * por ahí hasta que desaparecen. Hechas de antemano (cuatro, escondidas) con el mismo modelo.
 */
export function LooseWheels({ source }: { source: () => Float32Array | null }) {
  const f = useGraphics().features;
  const light = f.lod === "light";
  const M = CAR.models;
  const wheelL = useCarScene(M.wheelL, light, f.pbr, "wheel", null);
  const wheelR = useCarScene(M.wheelR, light, f.pbr, "wheel", null);
  const list = useMemo(() => [0, 1, 2, 3].map(() => ({ l: wheelL.scene.clone(true), r: wheelR.scene.clone(true) })), [wheelL, wheelR]);
  const groups = useRef<(THREE.Group | null)[]>([]);
  useFrame(() => {
    const src = source();
    for (let i = 0; i < 4; i++) {
      const g = groups.current[i];
      if (!g) continue;
      const side = src ? src[i * 8 + 7]! : 0;
      g.visible = side !== 0;
      if (!side || !src) continue;
      g.position.set(src[i * 8]!, src[i * 8 + 1]!, src[i * 8 + 2]!);
      g.quaternion.set(src[i * 8 + 3]!, src[i * 8 + 4]!, src[i * 8 + 5]!, src[i * 8 + 6]!);
      list[i]!.l.visible = side > 0;
      list[i]!.r.visible = side < 0;
    }
  });
  return (
    <>
      {list.map((w, i) => (
        <group key={i} ref={(o) => void (groups.current[i] = o)} visible={false}>
          <primitive object={w.l} />
          <primitive object={w.r} />
        </group>
      ))}
    </>
  );
}
