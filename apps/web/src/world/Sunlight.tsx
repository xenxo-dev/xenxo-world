/**
 * Los mapas de las sombras del sol (qué son y cómo se leen, en lit.ts): aquí se dibujan.
 *
 *  - El **quieto**, el lugar entero, una vez: cuando ha acabado de llegar (sus modelos en la escena), y otra
 *    si cambia lo que hay en él, sin prisa (`AGAIN_MS`): construir en una parcela no puede costar una ciudad
 *    entera por imagen. Al subir muy alto (La Trastorre), otra cada 40 m: lo de alrededor, a esa altura (`sunLift`).
 *  - El **cercano**, en cada imagen y solo en escritorio, alrededor de la cámara, con lo que se mueve.
 *
 * Solo de día. Lo que da sombra va en sus capas (`castSun`, en lit.ts): lo que no se mueve, en una, y lo
 * demás, en otra.
 */
import { useEffect, useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import { usePlace, world } from "../net/world-store";
import { SUN } from "./city-air";
import type { Features } from "./graphics";
import { setSunDir, setSunMap, sunChanges, sunLeft, sunLift, sunProjection, sunSquare, SUN_MOVING, SUN_STILL } from "./lit";
import { addPass } from "./passes";
import { self } from "./self";
import { warmSettled } from "./warm";

/** Lo que se espera, sin cambios, para rehacer el mapa quieto (ms), y cada cuánto como mucho (ms). */
const CALM_MS = 500;
const AGAIN_MS = 2500;
/** Lo que mide el cuadrado del mapa cercano (m) y cuánto se adelanta hacia donde se mira. */
const NEAR_M = 64;
const NEAR_AHEAD = 20;
/** Lo que tardan en aparecer las sombras si el lugar ya se veía (s). */
const FADE_S = 0.6;

/** Lo que ve el sol: solo alturas. De dos caras: hay paredes de una sola. */
const depth = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, colorWrite: false });
depth.name = "sol";
/** La misma escena, sin cielo ni bruma y con todo de ese material. */
const seen = new THREE.Scene();
seen.matrixWorldAutoUpdate = false;
seen.overrideMaterial = depth;

function target(size: number) {
  // Tres.js siempre pone un búfer de color: el más pequeño que hay.
  const rt = new THREE.WebGLRenderTarget(size, size, { format: THREE.RedFormat, type: THREE.UnsignedByteType, generateMipmaps: false });
  // 16 bits: cuatro milímetros de altura por escalón (lit.ts: SUN_LOW, SUN_HIGH).
  const d = new THREE.DepthTexture(size, size, THREE.UnsignedShortType);
  d.compareFunction = THREE.LessEqualCompare;
  d.minFilter = d.magFilter = THREE.LinearFilter;
  rt.depthTexture = d;
  return rt;
}

function sunCamera(...layers: number[]) {
  const c = new THREE.Camera();
  c.layers.disableAll();
  for (const l of layers) c.layers.enable(l);
  return c;
}

/** Dibuja un mapa del sol: el cuadrado de `size` m que empieza en (x, z). */
function drawSun(gl: THREE.WebGLRenderer, scene: THREE.Scene, rt: THREE.WebGLRenderTarget, cam: THREE.Camera, x: number, z: number, size: number) {
  sunProjection(x, z, size, cam.projectionMatrix);
  cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
  const prev = gl.getRenderTarget(), face = gl.getActiveCubeFace(), mip = gl.getActiveMipmapLevel();
  const xr = gl.xr.enabled, autoClear = gl.autoClear;
  gl.xr.enabled = false;
  gl.autoClear = false;
  seen.children = scene.children;
  try {
    gl.setRenderTarget(rt);
    gl.clear(true, true, false);
    gl.render(seen, cam);
  } finally {
    seen.children = [];
    gl.xr.enabled = xr;
    gl.autoClear = autoClear;
    gl.setRenderTarget(prev, face, mip);
  }
}

/** Una malla suelta, una instanciada y una con huesos: las tres variantes del shader de los mapas (para compilarlas antes). */
function variants(): THREE.Group {
  const g = new THREE.Group();
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute([0, 0, 0, 0, 0, 0, 0, 0, 0], 3));
  const skin = geo.clone();
  skin.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(new Uint16Array(12), 4));
  skin.setAttribute("skinWeight", new THREE.Float32BufferAttribute(new Float32Array(12), 4));
  const bones = new THREE.SkinnedMesh(skin, depth);
  bones.bind(new THREE.Skeleton([new THREE.Bone()]));
  g.add(new THREE.Mesh(geo, depth), new THREE.InstancedMesh(geo, depth, 1), bones);
  return g;
}

/** `day`: es de día (de noche no hay sol). */
export function Sunlight({ day, features }: { day: boolean; features: Features }) {
  const gl = useThree((s) => s.gl);
  const place = usePlace();
  const { sunMap, shadows } = features;
  const soft = features.sunSoft;

  const still = useMemo(() => (sunMap ? target(sunMap) : null), [sunMap]);
  const near = useMemo(() => (sunMap && shadows ? target(shadows) : null), [sunMap, shadows]);
  useEffect(() => () => still?.dispose(), [still]);
  useEffect(() => () => near?.dispose(), [near]);
  const cams = useMemo(() => ({ still: sunCamera(SUN_STILL), near: sunCamera(SUN_STILL, SUN_MOVING) }), []);

  // Los shaders de los mapas, compilados antes de que hagan falta.
  useEffect(() => {
    if (!still) return;
    const prev = gl.getRenderTarget();
    gl.setRenderTarget(still);
    gl.clear(true, true, false);
    if (near) {
      gl.setRenderTarget(near);
      gl.clear(true, true, false);
    }
    try {
      gl.compile(variants(), cams.near);
    } catch {
      /* se compilarán al usarlos */
    }
    gl.setRenderTarget(prev);
  }, [gl, still, near, cams]);

  const st = useRef({ version: -1, dirty: -1, changed: 0, drawn: 0, made: false, k: 0, lift: 0, x: 0, z: 0 });
  useEffect(() => {
    st.current.made = false;
    st.current.drawn = -1e9;
  }, [still, place, day]);
  useEffect(() => {
    setSunDir(SUN);
    return () => {
      setSunMap(0, null, 0, 0, 1, 0, 0);
      setSunMap(1, null, 0, 0, 1, 0, 0);
    };
  }, []);

  useFrame(({ gl, scene }, dt) => {
    const s = st.current;
    if (!day || !still) {
      s.k = 0;
      setSunMap(0, null, 0, 0, 1, 0, 0);
      setSunMap(1, null, 0, 0, 1, 0, 0);
      return;
    }
    const now = performance.now();
    const version = world.getEntitiesVersion();
    if (version !== s.version || sunChanges() !== s.dirty) {
      s.version = version;
      s.dirty = sunChanges();
      s.changed = now;
    }
    const lift = sunLift(self.y, s.lift);
    const moved = lift !== s.lift || sunLeft(lift, self.x, self.z, s.x, s.z);
    if (moved) {
      s.lift = lift;
      s.x = self.x;
      s.z = self.z;
    }
    const q = sunSquare(place, lift, s.x, s.z);
    // Con el lugar entero en la escena; después, cuando algo cambie y se asiente, o al subir (o bajar) mucho.
    const due = s.made ? moved || (s.changed > s.drawn && now - s.changed >= CALM_MS && now - s.drawn >= AGAIN_MS) : world.landed && warmSettled(now);
    if (due) {
      scene.updateMatrixWorld();
      drawSun(gl, scene, still, cams.still, q.x, q.z, q.size);
      // Si aún no se ve el lugar (la pantalla de carga, un viaje), las sombras ya están al verlo.
      if (!s.made && world.frozen) s.k = 1;
      s.made = true;
      s.drawn = now;
    }
    s.k = s.made ? Math.min(1, s.k + dt / FADE_S) : 0;
    setSunMap(0, still.depthTexture, q.x, q.z, q.size, s.k, soft ? 1.7 / still.width : 0);
  });

  // El cercano, en cada imagen, con las matrices ya al día (passes.ts).
  useEffect(() => {
    if (!near || !day) {
      setSunMap(1, null, 0, 0, 1, 0, 0);
      return;
    }
    const at = new THREE.Vector3(), to = new THREE.Vector3();
    return addPass((gl, scene, camera) => {
      if (!st.current.made) return;
      at.setFromMatrixPosition(camera.matrixWorld);
      camera.getWorldDirection(to);
      const flat = Math.hypot(to.x, to.z) || 1;
      // A la altura a la que se está (en lo alto de una torre, las sombras caen en otro sitio del mapa).
      const y = Math.hypot(at.x - self.x, at.y - self.y, at.z - self.z) < 40 ? self.y : Math.max(0, at.y - 12);
      const cx = at.x + (to.x / flat) * NEAR_AHEAD - y * (SUN.x / SUN.y), cz = at.z + (to.z / flat) * NEAR_AHEAD - y * (SUN.z / SUN.y);
      // En pasos de un texel: sin eso los bordes de las sombras bailan al andar.
      const texel = NEAR_M / near.width;
      const x = Math.round((cx - NEAR_M / 2) / texel) * texel, z = Math.round((cz - NEAR_M / 2) / texel) * texel;
      drawSun(gl, scene, near, cams.near, x, z, NEAR_M);
      setSunMap(1, near.depthTexture, x, z, NEAR_M, st.current.k, 1.7 / near.width);
    });
  }, [near, day, cams]);

  return null;
}
