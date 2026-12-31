import { isNear, placeOwned, useNearby } from "./nearby";
import { Component, memo, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Billboard, Text, useGLTF } from "@react-three/drei";
import * as THREE from "three";
import { ColliderV1, HologramV1, LabelV1, labelText, LightV1, MeshV1, MoverV1, PLACES, PrimitiveV1, TransformV1, type Entity, type MoverDef } from "@xenxo/protocol";
import { MAX_COLLISION_TRIS, MeshCollider } from "./MeshCollider";
import { assetUrl } from "../config";
import { labelLang, useLang } from "../i18n";
import { useWorldVersion, world } from "../net/world-store";
import { useCollected } from "../net/activity-store";
import { cullTexts, XR_PX } from "./far-texts";
import { FONT_URL, NEON_FONT_URL, NEON_SCALE, SIGN_FONT_URL, SIGN_SCALE } from "./font";
import type { Ambience, Features } from "./graphics";
import { useFrame } from "@react-three/fiber";
import { failedUrl, RETRY_MS, retryIn } from "./retry";
import { useWarmed } from "./useWarmed";
import { addMoved } from "./gadgets/moved";
import { castSun, offMirror, sunDirty } from "./lit";
import { SEED_ASSETS } from "../../../realtime/src/seed-assets";
import { haloMaterial, hologramMaterial, junkMaterial, lightweight, libraryMaterial, neonGlow, paintedLights, parseLibraryName, tickHolograms } from "./materials";

/** Origen de un chunk respecto al lugar actual (que se dibuja en 0..CHUNK_SIZE). */
const chunkOrigin = (chunkId: string) => world.offsetOf(chunkId);

/**
 * Traduce componentes del protocolo a Three.js. Este archivo es el "adaptador de
 * render": un cliente nativo tendría su propia versión y el mundo no cambiaría.
 * Lo que no reconoce, no lo dibuja (compatibilidad hacia delante).
 */
/** Los que han fallado y nadie ha vuelto a pedir aún (varias entidades comparten modelo: lo suelta la primera). */
const failedUrls = new Set<string>();

/**
 * Si un modelo no carga (borrado, red), la entidad simplemente no lo dibuja; el resto del mundo sigue.
 * Pero un corte de red de un momento (un móvil con mala cobertura) no puede dejar un lugar sin su suelo
 * o sin la pista de un circuito hasta que se recargue la página: se vuelve a pedir unas cuantas veces
 * (world/retry.ts). Qué modelo era lo dice `url` o, si no, el propio error. Un 404 no se reintenta.
 */
export class SkipOnError extends Component<{ children: ReactNode; url?: string }, { failed: boolean }> {
  state = { failed: false };
  private tries = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** El intento que hay pendiente: qué modelo y cuándo toca (reloj de la página). */
  private pending: { url: string; due: number } | null = null;
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(e: unknown) {
    const url = this.props.url ?? failedUrl(e);
    const wait = url ? retryIn(e, this.tries) : undefined;
    console.warn(wait ? `[xenxo] modelo no disponible: se vuelve a pedir en ${wait / 1000} s` : "[xenxo] modelo no disponible", e);
    if (!url || wait === undefined) return;
    this.tries++;
    failedUrls.add(url);
    this.pending = { url, due: performance.now() + wait };
    this.arm();
  }
  // Cuando un Suspense de más arriba esconde esto (otra pieza suya está cargando), React lo «desmonta» y
  // luego lo vuelve a «montar»: el intento pendiente no se pierde, se retoma al volver.
  componentDidMount() {
    this.arm();
  }
  componentWillUnmount() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
  private arm() {
    if (!this.pending || this.timer) return;
    this.timer = setTimeout(this.again, Math.max(0, this.pending.due - performance.now()));
  }
  private again = () => {
    this.timer = null;
    const p = this.pending;
    this.pending = null;
    if (!p) return;
    // useGLTF guarda también los fallos: se suelta una vez (si otra pieza ya lo ha vuelto a pedir, vale su intento).
    const first = failedUrls.delete(p.url);
    if (first) useGLTF.clear(p.url);
    console.info(`[xenxo] modelo: nuevo intento (${this.tries} de ${RETRY_MS.length})${first ? "" : ", ya pedido por otra pieza"}`, p.url);
    this.setState({ failed: false });
  };
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

/**
 * Modelo glTF por hash. useGLTF cachea por URL; cada entidad clona la escena compartiendo geometría.
 * Los materiales "xenxo:<biblioteca>" se visten con la biblioteca (texturas reales según el nivel)
 * y se comparten entre todas las copias del mismo modelo.
 */
const materialCache = new Map<string, THREE.Material>();

/** Los modelos que son el suelo de un lugar. */
const FLOORS = new Set(
  Object.entries(SEED_ASSETS)
    .filter(([name]) => /^district_(?!city_)|^nexo_floor$|^ground$/.test(name))
    .flatMap(([, a]) => a.lods.map((l) => l.hash)),
);

type Holo = { color: string; opacity: number } | null;

/** El mismo objeto para el mismo holograma (así no se rehacen las escenas en cada render). */
const holos = new Map<string, { color: string; opacity: number }>();
function holoOf(color: string, opacity: number) {
  const k = `${color}|${opacity}`;
  let h = holos.get(k);
  if (!h) holos.set(k, (h = { color, opacity }));
  return h;
}

function MeshAsset({ hash, features, ambience, holo, dim, moves, onShown }: { hash: string; features: Features; ambience: Ambience; holo: Holo; dim: number; moves: boolean; onShown?: (shown: boolean) => void }) {
  const gltf = useGLTF(assetUrl(hash), false, true);
  const scene = useMemo(() => {
    const c = gltf.scene.clone(true);
    // Holograma: toda la geometría con el mismo material de luz, sin halos ni sombras.
    if (holo) {
      const m = hologramMaterial(holo.color, holo.opacity);
      c.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        mesh.material = m;
        mesh.renderOrder = 3;
      });
      return c;
    }
    const tierKey = `${features.textures}|${features.normalMaps}|${features.pbr}|${features.bloom}|${ambience}|${dim}`;
    c.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const swap = (m: THREE.Material) => {
        const key = `${hash}|${m.uuid}|${tierKey}`;
        let out = materialCache.get(key);
        if (!out) {
          const ref = parseLibraryName(m.name);
          const ao = (m as THREE.MeshStandardMaterial).aoMap ?? null;
          if (ao) bakedAo(ao);
          out = ref ? libraryMaterial(ref, features, ambience, ao, dim, dim === 1) : features.pbr ? m : lightweight(m);
          if (m.name === "xenxo-glow") out = paintedLights(out, ambience);
          else if (m.name.startsWith("xenxo-trastos")) out = junkMaterial(out, features, ambience, m.name.endsWith("-far"));
          materialCache.set(key, out);
        }
        return out;
      };
      const original = mesh.material;
      mesh.material = Array.isArray(original) ? original.map(swap) : swap(original);
      // Sin bloom (VR, móvil, equipos modestos): el neón lleva su propio halo.
      if (!features.bloom && !Array.isArray(original)) {
        const ref = parseLibraryName(original.name);
        if (ref?.lib === "neon") {
          const halo = new THREE.Mesh(mesh.geometry, haloMaterial(ref.tint, ambience));
          halo.renderOrder = 2;
          halo.frustumCulled = mesh.frustumCulled;
          mesh.add(halo);
        }
      }
      // Da sombra lo que tapa el sol: lo que emite (neones, pantallas) o deja ver a su través, no.
      const one = Array.isArray(mesh.material) ? null : (mesh.material as THREE.MeshBasicMaterial);
      castSun(mesh, !one || (!one.isMeshBasicMaterial && !one.transparent), moves);
    });
    return c;
  }, [gltf, hash, moves, features, ambience, holo, dim]);
  // Entra en la escena con sus shaders compilados y sus texturas subidas (world/warm.ts): sin parones
  // al verlo por primera vez. Mientras se prepara uno nuevo (otro ambiente, otro nivel), sigue el de antes.
  const shown = useWarmed(scene, features.post);
  const seen = !!shown;
  useEffect(() => {
    onShown?.(seen);
    return () => onShown?.(false);
  }, [seen, onShown]);
  // El suelo no se refleja en sí mismo (Mirror.tsx).
  useEffect(() => (shown && FLOORS.has(hash) ? offMirror(shown) : undefined), [shown, hash]);
  // Ha llegado (o se ha ido) algo que da sombra.
  useEffect(() => {
    if (!moves) sunDirty();
  }, [shown, moves]);
  return shown ? <primitive object={shown} /> : null;
}

/** Cuántas veces por segundo se mira si un modelo con nivel de lejos está cerca, y con cuánto margen se suelta el de cerca (m). */
const NEAR_HZ = 4;
const NEAR_OUT = 10;
const _nearBox = new THREE.Box3();
const _nearCam = new THREE.Vector3();

/**
 * Un modelo con su nivel de lejos (`mesh@1.near`): se ve ese (que pesa poco y está siempre) hasta que la
 * cámara está a menos de `near` m de su caja; entonces se pide el de cerca y, cuando está preparado, se
 * cambian. Al alejarse, se suelta.
 */
function NearMesh({ far, close, near, ...rest }: { far: string; close: string; near: number; features: Features; ambience: Ambience; holo: Holo; dim: number; moves: boolean }) {
  const [want, setWant] = useState(false);
  const [ready, setReady] = useState(false);
  const root = useRef<THREE.Group>(null);
  const box = useRef<THREE.Box3 | null>(null);
  const gltf = useGLTF(assetUrl(far), false, true);
  const tick = useRef(Math.random() / NEAR_HZ);
  useFrame(({ camera }, dt) => {
    tick.current += dt;
    if (tick.current < 1 / NEAR_HZ || !root.current) return;
    tick.current = 0;
    if (!box.current) box.current = new THREE.Box3().setFromObject(gltf.scene);
    _nearBox.copy(box.current).applyMatrix4(root.current.matrixWorld);
    const d = _nearBox.distanceToPoint(camera.getWorldPosition(_nearCam));
    if (!want && d < near) setWant(true);
    else if (want && d > near + NEAR_OUT) setWant(false);
  });
  return (
    <group ref={root}>
      <group visible={!(want && ready)}>
        <MeshAsset hash={far} {...rest} />
      </group>
      {want && (
        <SkipOnError url={assetUrl(close)}>
          <Suspense fallback={null}>
            <MeshAsset hash={close} onShown={setReady} {...rest} />
          </Suspense>
        </SkipOnError>
      )}
    </group>
  );
}

/** El grupo de una entidad que se mueve (`mover@1`) o se cae (`crumble@1`): lo lleva gadgets/moved.ts. */
function MovedGroup({ id, p, yaw, s, def, crumble, children }: { id: string; p: readonly [number, number, number]; yaw: number; s: readonly [number, number, number]; def: MoverDef | null; crumble: boolean; children: ReactNode }) {
  const g = useRef<THREE.Group>(null);
  const [x, y, z] = p, [sx, sy, sz] = s;
  useLayoutEffect(() => (g.current ? addMoved({ id, g: g.current, x, y, z, yaw, s: [sx, sy, sz], def, crumble }) : undefined), [id, x, y, z, yaw, sx, sy, sz, def, crumble]);
  return <group ref={g}>{children}</group>;
}

/**
 * Oclusión horneada (la forja): cada modelo la lleva en un atlas donde también están las caras que
 * nunca se ven (el suelo bajo las calles, la base del distrito), que salen negras. Con mipmaps, al
 * mirar el suelo de lejos o de canto se mezclan esos texeles negros con los de al lado y aparecen
 * manchas oscuras que se mueven con la cámara. La oclusión es suave: sin mipmaps se ve igual de
 * cerca y no se cuela nada (y ocupa un tercio menos de memoria).
 */
function bakedAo(t: THREE.Texture) {
  if (t.userData.bakedAo) return;
  t.userData.bakedAo = true;
  t.generateMipmaps = false;
  t.minFilter = THREE.LinearFilter;
  t.needsUpdate = true;
}

/** Brillo de los emisivos: por encima de 1 para que el bloom los haga resplandecer, sobre todo de noche. */
function glow(ambience: Ambience, bloom: boolean, dim = 1) {
  if (!bloom) return 1;
  return Math.max(1, neonGlow(ambience, bloom) * dim);
}

/**
 * En el nexo hay mucho neón junto (faro, anillos, líneas, pasarelas): con bloom, un 32 % menos de
 * brillo para que los tubos no se quemen en blanco ni tapen la ciudad del fondo.
 */
const NEXO_DIM = 0.68;

/** Luces de la escala de protocolo (0–10) a candelas de Three.js. */
const CANDELA_PER_UNIT = 4;

/* ------------------------------------------------------------------ */
/* Charcos de luz (VR, móvil y niveles sin luces puntuales)             */
/* ------------------------------------------------------------------ */

/** Cuánta luz queda a cada distancia del centro (0–1 del radio): fuerte bajo la farola y una cola larga y tenue. */
const POOL_FALLOFF: [number, number][] = [[0, 1], [0.35, 0.55], [0.7, 0.14], [1, 0]];
/**
 * Con post-proceso el charco se suma en lineal, antes del mapeo de tonos, y sobre un suelo oscuro la
 * misma cola se ve mucho más (el charco parecía el doble de ancho y lo lavaba todo): ahí la caída
 * se eleva a esto, que deja en pantalla lo mismo que sin post-proceso.
 */
const POOL_LINEAR_GAMMA = 1.6;
const poolTextures: [THREE.CanvasTexture | null, THREE.CanvasTexture | null] = [null, null];
function poolGradient(linear: boolean) {
  const have = poolTextures[linear ? 1 : 0];
  if (have) return have;
  const n = 128;
  const c = document.createElement("canvas");
  c.width = c.height = n;
  const g = c.getContext("2d")!;
  const img = g.createImageData(n, n);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const r = Math.min(1, Math.hypot(x + 0.5 - n / 2, y + 0.5 - n / 2) / (n / 2));
      let k = 0;
      while (k < POOL_FALLOFF.length - 2 && r > POOL_FALLOFF[k + 1]![0]) k++;
      const [r0, a0] = POOL_FALLOFF[k]!, [r1, a1] = POOL_FALLOFF[k + 1]!;
      const a = a0 + ((a1 - a0) * (r - r0)) / (r1 - r0);
      const i = (y * n + x) * 4;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = 255;
      img.data[i + 3] = Math.round(255 * (linear ? Math.pow(a, POOL_LINEAR_GAMMA) : a));
    }
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  poolTextures[linear ? 1 : 0] = t;
  return t;
}
const poolGeometry = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
const poolMaterials = new Map<string, THREE.MeshBasicMaterial>();
function poolMaterial(color: string, strength: number, linear: boolean) {
  const key = `${color}|${strength.toFixed(2)}|${linear}`;
  let m = poolMaterials.get(key);
  if (!m) {
    m = new THREE.MeshBasicMaterial({
      color: new THREE.Color(color).multiplyScalar(strength),
      map: poolGradient(linear),
      blending: THREE.AdditiveBlending,
      transparent: true,
      depthWrite: false,
      toneMapped: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
    poolMaterials.set(key, m);
  }
  return m;
}
/** Altura del suelo de la plaza; las luces más altas (balizas) no pintan charco. */
const POOL_FLOOR_Y = 0.09; // por encima de las capas del suelo de los distritos (hasta 0,072 m)
const POOL_MAX_HEIGHT = 8;

const EntityView = memo(function EntityView({
  entity,
  lang,
  features,
  ambience,
  dim,
}: {
  entity: Entity;
  lang: string;
  features: Features;
  ambience: Ambience;
  dim: number;
}) {
  const t = TransformV1.safeParse(entity.components["transform@1"]);
  if (!t.success) return null;
  const [ox, oz] = chunkOrigin(entity.chunk_id);
  const { p, r, s } = t.data;
  const prim = PrimitiveV1.safeParse(entity.components["primitive@1"]);
  const label = LabelV1.safeParse(entity.components["label@1"]);
  const mesh = MeshV1.safeParse(entity.components["mesh@1"]);
  const light = LightV1.safeParse(entity.components["light@1"]);
  const hologram = HologramV1.safeParse(entity.components["hologram@1"]);
  // Equipos potentes: el LOD más detallado (el primero). Ligeros (Quest, móvil): el último.
  // Con nivel de lejos (`near`), ese es el último: de cerca, el ligero es el de antes.
  const lods = mesh.success ? mesh.data.lods : [];
  const near = mesh.success && lods.length > 1 && !hologram.success ? mesh.data.near : undefined;
  const lod = features.lod === "detailed" ? lods[0] : lods[lods.length - (near ? 2 : 1)];
  const farLod = near ? lods[lods.length - 1] : undefined;
  const lit = light.success && (light.data.when === "always" || ambience === "night");
  // Luz de verdad, solo las del lugar; las de la gente, un charco de luz en el suelo (nearby.ts: placeOwned).
  const real = features.pointLights && placeOwned(entity.owner);
  const showLight = lit && real;
  const showPool = lit && (features.lightPools || (features.pointLights && !real)) && p[1] - POOL_FLOOR_Y < POOL_MAX_HEIGHT;
  const holo = hologram.success ? holoOf(hologram.data.color ?? "#4fe3ff", hologram.data.opacity) : null;
  // Colisión con la forma del modelo (su nivel más ligero), si la entidad lo pide.
  const collider = ColliderV1.safeParse(entity.components["collider@1"]);
  const colLod = collider.success && collider.data.from_mesh && !collider.data.trigger && mesh.success ? mesh.data.lods[mesh.data.lods.length - 1] : undefined;

  // Lo que se mueve solo o se cae (§9 undecies): su grupo lo lleva gadgets/moved.ts, no React.
  const mv = entity.components["mover@1"] !== undefined ? MoverV1.safeParse(entity.components["mover@1"]) : null;
  const crumble = entity.components["crumble@1"] !== undefined;
  const moves = !!mv?.success || crumble;
  const inside = (
    <>
      {prim.success && <Primitive {...prim.data} pbr={features.pbr} glow={glow(ambience, features.bloom, dim)} moves={moves} holo={holo} />}
      {showLight && (
        <pointLight
          color={light.data.color}
          intensity={light.data.intensity * CANDELA_PER_UNIT}
          distance={light.data.range}
          decay={2}
        />
      )}
      {lod && (
        <Spin on={entity.components["collectible@1"] !== undefined}>
          <SkipOnError url={assetUrl(lod.hash)}>
            <Suspense fallback={null}>
              {near && farLod && farLod !== lod ? (
                <NearMesh far={farLod.hash} close={lod.hash} near={near} features={features} ambience={ambience} holo={holo} dim={dim} moves={moves} />
              ) : (
                <MeshAsset hash={lod.hash} features={features} ambience={ambience} holo={holo} dim={dim} moves={moves} />
              )}
            </Suspense>
          </SkipOnError>
        </Spin>
      )}
      {label.success && (
        <FadeByDistance max={label.data.max_distance}>
          {label.data.billboard ? (
            // Si la entidad tiene geometría, el cartel flota justo encima de ella.
            <Billboard position={[0, prim.success ? prim.data.size[1] / 2 + label.data.size : 0, 0]}>
              <Label text={labelText(label.data, labelLang(label.data.i18n, lang))} size={label.data.size} width={label.data.width} />
            </Billboard>
          ) : label.data.style === "neon" ? (
            <Suspense fallback={null}>
              <NeonLabel text={labelText(label.data, labelLang(label.data.i18n, lang))} size={label.data.size} color={label.data.color ?? "#4fa3ff"} ambience={ambience} bloom={features.bloom} dim={dim} width={label.data.width} />
            </Suspense>
          ) : label.data.style === "sign" ? (
            <Suspense fallback={null}>
              <SignLabel text={labelText(label.data, labelLang(label.data.i18n, lang))} size={label.data.size} color={label.data.color ?? "#36d9ff"} ambience={ambience} bloom={features.bloom} width={label.data.width} />
            </Suspense>
          ) : (
            // Carteles fijos (los de las fachadas): de noche brillan como un rótulo luminoso.
            <Label text={labelText(label.data, labelLang(label.data.i18n, lang))} size={label.data.size} width={label.data.width} glow={ambience === "night" && features.bloom ? 2.4 : 1} />
          )}
        </FadeByDistance>
      )}
    </>
  );
  return (
    <>
    {colLod && colLod.tris <= MAX_COLLISION_TRIS && (
      <SkipOnError url={assetUrl(colLod.hash)}>
        <Suspense fallback={null}>
          <MeshCollider id={entity.entity_id} hash={colLod.hash} x={p[0] + ox} y={p[1]} z={p[2] + oz} r={r} s={s} rev={entity.rev} />
        </Suspense>
      </SkipOnError>
    )}
    {showPool && light.success && (
      <mesh
        geometry={poolGeometry}
        material={poolMaterial(light.data.color, Math.min(1, 0.25 + light.data.intensity * 0.35), features.post)}
        position={[p[0] + ox, POOL_FLOOR_Y, p[2] + oz]}
        scale={[Math.min(light.data.range, 7) * 1.5, 1, Math.min(light.data.range, 7) * 1.5]}
        renderOrder={1}
      />
    )}
    {moves ? (
      <MovedGroup id={entity.entity_id} p={[p[0] + ox, p[1], p[2] + oz]} yaw={Math.atan2(2 * (r[3] * r[1] + r[0] * r[2]), 1 - 2 * (r[1] * r[1] + r[0] * r[0]))} s={s} def={mv?.success ? (mv.data as MoverDef) : null} crumble={crumble}>
        {inside}
      </MovedGroup>
    ) : (
      <group position={[p[0] + ox, p[1], p[2] + oz]} quaternion={r} scale={s}>{inside}</group>
    )}
    </>
  );
});

/** Rugosidad y metal de cada acabado (solo en equipos con materiales PBR). */
const FINISH = {
  matte: { roughness: 0.9, metalness: 0 },
  glossy: { roughness: 0.22, metalness: 0 },
  metal: { roughness: 0.32, metalness: 0.85 },
  glass: { roughness: 0.04, metalness: 0 },
} as const;

function Material({ color, emissive, finish, pbr, glow }: PrimitiveV1Type & { pbr: boolean; glow: number }) {
  const hdr = useMemo(() => new THREE.Color(color).multiplyScalar(glow), [color, glow]);
  if (emissive) {
    // Sin tono: el color puede pasar de 1 y el bloom lo hace resplandecer.
    return <meshBasicMaterial color={hdr} toneMapped={glow <= 1} />;
  }
  const glass = finish === "glass";
  if (!pbr) {
    // Quest y móviles: Lambert, sin brillos. El cristal, solo algo transparente.
    return <meshLambertMaterial color={color} transparent={glass} opacity={glass ? 0.8 : 1} />;
  }
  const f = FINISH[finish];
  return (
    <meshStandardMaterial
      color={color}
      roughness={f.roughness}
      metalness={f.metalness}
      transparent={glass}
      opacity={glass ? 0.72 : 1}
    />
  );
}

function Primitive(props: PrimitiveV1Type & { pbr: boolean; glow: number; moves: boolean; holo: Holo }) {
  const { shape, size, emissive, moves, holo } = props;
  const material = holo ? <primitive object={hologramMaterial(holo.color, holo.opacity)} attach="material" /> : <Material {...props} />;
  const cast = !emissive && !holo && props.finish !== "glass" && shape !== "plane";
  const sun = useCallback((m: THREE.Mesh | null) => void (m && castSun(m, cast, moves)), [cast, moves]);
  useEffect(() => {
    if (cast && !moves) sunDirty();
  }, [cast, moves, shape, size]);
  switch (shape) {
    case "box":
      return <mesh ref={sun}>{material}<boxGeometry args={size} /></mesh>;
    case "sphere":
      return <mesh ref={sun}>{material}<sphereGeometry args={size[0] < 1 ? [size[0] / 2, 10, 8] : [size[0] / 2, 20, 14]} /></mesh>;
    case "cylinder":
      return <mesh ref={sun}>{material}<cylinderGeometry args={[size[0] / 2, size[0] / 2, size[1], size[0] < 2 ? 12 : 40]} /></mesh>;
    case "plane":
      return (
        <mesh ref={sun} rotation={[-Math.PI / 2, 0, 0]}>
          {material}
          <planeGeometry args={[size[0], size[2]]} />
        </mesh>
      );
  }
}

type PrimitiveV1Type = ReturnType<typeof PrimitiveV1.parse>;

function Label({ text, size, glow = 1, width }: { text: string; size: number; glow?: number; width?: number }) {
  // Cada texto en su propio Suspense: mientras carga la fuente, la geometría ya se ve.
  return (
    <Suspense fallback={null}>
      <LabelText text={text} size={size} glow={glow} width={width} />
    </Suspense>
  );
}

const LABEL_COLOR = new THREE.Color("#f6f1e7");

function LabelText({ text, size, glow, width }: { text: string; size: number; glow: number; width?: number }) {
  const color = useMemo(() => LABEL_COLOR.clone().multiplyScalar(glow), [glow]);
  return (
    <Text
      font={FONT_URL}
      fontSize={size}
      color={color}
      material-toneMapped={glow <= 1}
      anchorX="center"
      anchorY="middle"
      maxWidth={width}
      textAlign="center"
      lineHeight={1.25}
      outlineWidth={size * 0.04}
      outlineColor="#2a211c"
    >
      {text}
    </Text>
  );
}

const WHITE = new THREE.Color("#ffffff");

/**
 * Rótulo de neón: la letra de la marca con trazo de tubo (Unbounded Light) del color del barrio.
 *  - De día, tubo de cristal apagado: color pálido con un filo fino y difuminado de su mismo tono,
 *    muy oscuro, como los carteles (un filo casi negro se comía las letras de lejos).
 *  - De noche con bloom (PC): núcleo casi blanco por encima de 1 y el bloom pone el resplandor.
 *  - De noche sin bloom (VR, móvil): el resplandor lo hace un contorno difuminado del mismo color.
 */
function NeonLabel({ text, size, color, ambience, bloom, dim, width }: { text: string; size: number; color: string; ambience: Ambience; bloom: boolean; dim: number; width?: number }) {
  const night = ambience === "night";
  const base = useMemo(() => new THREE.Color(color), [color]);
  const fill = useMemo(() => {
    if (!night) return base.clone().lerp(WHITE, 0.45);
    const c = base.clone().lerp(WHITE, bloom ? 0.5 : 0.35);
    return bloom ? c.multiplyScalar(Math.max(1.2, 3.2 * dim)) : c;
  }, [base, night, bloom, dim]);
  const rim = useMemo(() => base.clone().multiplyScalar(0.22), [base]);
  // Un rótulo de tubo es de una línea: con `width` (lo que mide su chapa) no se parte, se encoge
  // hasta caber, y vuelve a medirse si cambia el texto (otro idioma).
  const [fit, setFit] = useState(1);
  useEffect(() => setFit(1), [text, size, width]);
  const onSync = useCallback(
    (t: { textRenderInfo?: { blockBounds?: number[] } | null }) => {
      const b = t.textRenderInfo?.blockBounds;
      if (!width || !b) return;
      const w = b[2]! - b[0]!;
      if (w > width * 1.01) setFit((f) => Math.max(0.5, (f * width) / w));
    },
    [width],
  );
  const s = size * NEON_SCALE * fit;
  const glowOutline = night && !bloom;
  return (
    <Text
      font={NEON_FONT_URL}
      fontSize={s}
      onSync={onSync}
      color={fill}
      material-toneMapped={!(night && bloom)}
      anchorX="center"
      anchorY="middle"
      letterSpacing={0.02}
      outlineWidth={glowOutline ? s * 0.1 : night ? s * 0.03 : s * 0.02}
      outlineBlur={glowOutline ? s * 0.36 : night ? 0 : s * 0.1}
      outlineColor={glowOutline || night ? base : rim}
      outlineOpacity={glowOutline ? 0.9 : night ? 0.6 : 0.75}
    >
      {text}
    </Text>
  );
}

/**
 * Lo que se recoge (collectible@1) gira despacio y flota: se reconoce de lejos como algo que coger.
 * Un solo reloj mueve todos (sin objetos nuevos por frame).
 */
const SPINNING = new Set<THREE.Object3D>();
function Spin({ on, children }: { on: boolean; children: ReactNode }) {
  const g = useRef<THREE.Group>(null!);
  useEffect(() => {
    if (!on) return;
    const obj = g.current;
    SPINNING.add(obj);
    return () => {
      SPINNING.delete(obj);
    };
  }, [on]);
  return <group ref={g}>{children}</group>;
}

/** Avanza el reloj de los hologramas y de lo que gira (uno para todos), y repasa qué textos se leen desde aquí. */
function HologramClock() {
  useFrame((state) => {
    const t = state.clock.elapsedTime;
    tickHolograms(t);
    for (const o of SPINNING) {
      o.rotation.y = t * 1.1;
      o.position.y = Math.sin(t * 1.8) * 0.12;
    }
    const { camera, gl } = state, at = camera.position;
    cullTexts(at.x, at.y, at.z, gl.xr.isPresenting ? XR_PX : (camera.projectionMatrix.elements[5]! * gl.domElement.height) / 2, performance.now());
  });
  return null;
}

/**
 * Cartel (estilo "sign"): Unbounded, la letra de la marca, del color dado y con luz propia, sin el
 * filo oscuro de antes (de lejos se comía las letras):
 *  - De día, el color aclarado con un filo fino y difuminado de su mismo tono, muy oscuro, para
 *    leerse sobre el cielo o una fachada clara.
 *  - De noche con bloom (PC): el núcleo por encima de 1 y el bloom pone el halo.
 *  - De noche sin bloom (VR, móvil): el halo lo hace un contorno difuminado de su mismo color.
 * A `SIGN_SCALE` del tamaño pedido (ver font.ts): cabe donde cabía.
 */
function SignLabel({ text, size, color, ambience, bloom, width }: { text: string; size: number; color: string; ambience: Ambience; bloom: boolean; width?: number }) {
  const night = ambience === "night";
  const base = useMemo(() => new THREE.Color(color), [color]);
  const fill = useMemo(() => {
    const c = base.clone().lerp(WHITE, night ? 0.4 : 0.35);
    return night && bloom ? c.multiplyScalar(1.45) : c;
  }, [base, night, bloom]);
  // De día, un filo fino y difuminado del mismo tono, muy oscuro: separa la letra del fondo sin
  // pesar (el de antes, casi negro y grueso, se comía las letras de lejos).
  const rim = useMemo(() => base.clone().multiplyScalar(0.22), [base]);
  const s = size * SIGN_SCALE;
  const halo = night && !bloom;
  return (
    <Text
      font={SIGN_FONT_URL}
      fontSize={s}
      color={fill}
      material-toneMapped={!(night && bloom)}
      anchorX="center"
      anchorY="middle"
      maxWidth={width}
      textAlign="center"
      lineHeight={1.15}
      letterSpacing={-0.01}
      outlineWidth={halo ? s * 0.05 : night ? 0 : s * 0.018}
      outlineBlur={halo ? s * 0.3 : night ? 0 : s * 0.1}
      outlineColor={halo ? base : rim}
      outlineOpacity={halo ? 0.75 : night ? 0 : 0.75}
    >
      {text}
    </Text>
  );
}

/* ------------------------------------------------------------------ */
/* Textos que se desvanecen con la distancia (label@1.max_distance)     */
/* ------------------------------------------------------------------ */

const _fadeP = new THREE.Vector3();
type FadeText = THREE.Object3D & { fillOpacity?: number; outlineOpacity?: number };
// [opacidad de base del relleno, del contorno, y las últimas que puso el fundido].
const fadeBase = new WeakMap<FadeText, [number, number, number, number]>();

/**
 * Los textos secundarios (la descripción de una isla) solo se ven de cerca: así, desde lejos,
 * no se montan sobre el nombre de la puerta. Se apagan suaves en el último 25 % de la distancia.
 */
function FadeByDistance({ max, children }: { max?: number; children: ReactNode }) {
  if (!max) return <>{children}</>;
  return <Fader max={max}>{children}</Fader>;
}

// Sin cierres por frame: la opacidad del momento va en una variable de módulo.
let fadeNow = 1;
function applyFade(obj: THREE.Object3D) {
  const t = obj as FadeText;
  if (t.fillOpacity === undefined) return;
  const fill = t.fillOpacity, out = t.outlineOpacity ?? 1;
  let b = fadeBase.get(t);
  if (!b) fadeBase.set(t, (b = [fill, out, fill, out]));
  // Lo que no es lo último que puso el fundido lo ha puesto React (otro ambiente): es la base nueva.
  if (fill !== b[2]) b[0] = fill;
  if (out !== b[3]) b[1] = out;
  b[2] = t.fillOpacity = b[0] * fadeNow;
  b[3] = t.outlineOpacity = b[1] * fadeNow;
}

function Fader({ max, children }: { max: number; children: ReactNode }) {
  const ref = useRef<THREE.Group>(null);
  useFrame(({ camera }) => {
    const g = ref.current;
    if (!g) return;
    g.getWorldPosition(_fadeP);
    const d = _fadeP.distanceTo(camera.position);
    fadeNow = Math.min(1, Math.max(0, (max - d) / (max * 0.25)));
    g.visible = fadeNow > 0.01;
    if (g.visible) g.traverse(applyFade);
  });
  return <group ref={ref}>{children}</group>;
}

export function Entities({ features, ambience }: { features: Features; ambience: Ambience }) {
  useWorldVersion();
  useNearby();
  // Lo que esta cuenta ya ha recogido en una búsqueda deja de dibujarse.
  const collected = useCollected();
  const lang = useLang();
  const dim = world.chunkId === PLACES.nexo ? NEXO_DIM : 1;
  return (
    <>
      <HologramClock />
      {[...world.entities.values()].filter((e) => isNear(e.entity_id) && !collected.has(e.entity_id)).map((e) => (
        <EntityView key={`${e.entity_id}:${e.rev}`} entity={e} lang={lang} features={features} ambience={ambience} dim={dim} />
      ))}
    </>
  );
}
