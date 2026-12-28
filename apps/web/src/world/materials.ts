/**
 * Biblioteca de materiales de xenxo.
 *
 * Los modelos pueden nombrar sus materiales "xenxo:<biblioteca>.<tinte>" (p. ej. "xenxo:teja.b5583a").
 * Este cliente los sustituye por materiales con texturas escaneadas reales (servidas desde
 * /materials, nunca desde terceros), según el nivel gráfico. Cualquier otro cliente puede
 * ignorar la convención: el GLB ya trae su color base y su oclusión horneada.
 *
 * Además, algunos materiales cambian con el ambiente:
 *   neon    → tubos que resplandecen (mucho más de noche)
 *   farol   → cristal de farolas y esferas: luz cálida de noche
 *   ventana → vidrio que refleja de día y se ilumina (no todas) de noche
 *   fachada → rascacielos: sus ventanas (lo cálido y claro del albedo) se encienden de noche
 *   agua    → superficie animada
 */
import * as THREE from "three";
import library from "./material-library.json";
import type { Ambience, Features } from "./graphics";
import { queueTexture } from "./warm";

type LibInfo = { tile: number };
const LIB = library as Record<string, LibInfo>;

export interface LibraryRef {
  lib: string;
  tint: THREE.Color;
}

/** "xenxo:teja.b5583a" (o "xenxo:teja.b5583a.001", como lo deja Blender al duplicar) → { lib, tint }. */
export function parseLibraryName(name: string): LibraryRef | null {
  const m = /^xenxo:([a-z_]+)(?:\.([0-9a-f]{6}))?/.exec(name);
  if (!m) return null;
  return { lib: m[1]!, tint: new THREE.Color(`#${m[2] ?? "ffffff"}`) };
}

/* ------------------------------------------------------------------ */
/* Texturas compartidas                                                 */
/* ------------------------------------------------------------------ */

const loader = new THREE.TextureLoader();
/**
 * Las texturas se decodifican fuera del hilo principal (createImageBitmap). Con <img>, cada una se
 * decodificaba en la misma imagen en que subía a la gráfica: unos 20 ms por textura de 1024², tres por
 * material, justo al ver ese material por primera vez. El mapa de bits viene ya volteado (lo que hace
 * `flipY` con un <img>): se ve exactamente igual. Safari y lo que no tenga createImageBitmap siguen
 * con <img>, como hace el cargador de modelos de Three.js.
 */
const bitmaps =
  typeof createImageBitmap === "function" && typeof navigator !== "undefined" && !/^((?!chrome|android).)*safari/i.test(navigator.userAgent)
    ? new THREE.ImageBitmapLoader().setOptions({ imageOrientation: "flipY", premultiplyAlpha: "none", colorSpaceConversion: "none" })
    : null;
const textures = new Map<string, THREE.Texture>();
let anisotropy = 4;

export function setMaxAnisotropy(n: number) {
  anisotropy = Math.min(8, n);
}

function tex(lib: string, map: "albedo" | "normal" | "rm", size: number): THREE.Texture | null {
  if (!LIB[lib]) return null;
  const key = `${lib}/${map}.${size}`;
  let t = textures.get(key);
  if (!t) {
    const url = `/materials/${lib}/${map}.${size}.webp`;
    // Al llegar, a la cola de subida (world/warm.ts): sube en un rato libre, no al dibujarla.
    if (bitmaps) {
      const made = new THREE.Texture();
      const arrived = (image: unknown) => {
        made.image = image;
        made.needsUpdate = true;
        queueTexture(made);
      };
      bitmaps.load(url, arrived, undefined, () => loader.load(url, (l) => arrived(l.image)));
      t = made;
    } else t = loader.load(url, (l) => void queueTexture(l));
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    // Las UV de los modelos de la forja están en metros: la textura se repite según su tamaño real.
    t.repeat.setScalar(1 / LIB[lib]!.tile);
    t.colorSpace = map === "albedo" ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.anisotropy = anisotropy;
    t.channel = 0;
    textures.set(key, t);
  }
  return t;
}

/* ------------------------------------------------------------------ */
/* Agua: normales procedurales que se desplazan                         */
/* ------------------------------------------------------------------ */

let waterNormal: THREE.CanvasTexture | null = null;
function waterNormals(): THREE.CanvasTexture {
  if (waterNormal) return waterNormal;
  const n = 128;
  const c = document.createElement("canvas");
  c.width = c.height = n;
  const g = c.getContext("2d")!;
  const img = g.createImageData(n, n);
  const h = (x: number, y: number) =>
    Math.sin((x / n) * Math.PI * 2 * 3 + Math.sin((y / n) * Math.PI * 2 * 2) * 1.5) * 0.5 +
    Math.sin((y / n) * Math.PI * 2 * 4 + Math.cos((x / n) * Math.PI * 2 * 3)) * 0.35;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const dx = h(x + 1, y) - h(x - 1, y);
      const dy = h(x, y + 1) - h(x, y - 1);
      const i = (y * n + x) * 4;
      img.data[i] = 128 - dx * 90;
      img.data[i + 1] = 128 - dy * 90;
      img.data[i + 2] = 255;
      img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  waterNormal = new THREE.CanvasTexture(c);
  waterNormal.wrapS = waterNormal.wrapT = THREE.RepeatWrapping;
  waterNormal.repeat.setScalar(0.6);
  return waterNormal;
}

/* ------------------------------------------------------------------ */
/* Pantallas: anuncios y fachadas vivas, sin texturas ni letras           */
/* ------------------------------------------------------------------ */

const screenTime = { value: 0 };
const screens = new Map<string, THREE.ShaderMaterial>();

/**
 * `xenxo:pantalla.<tinte>`: bloques de luz que bajan, barrido y líneas de barrido, en el color
 * del tinte. Sin texto (nada que traducir ni que pueda leerse como una marca). Usa las UV en
 * metros de la forja, así que el dibujo tiene el mismo tamaño en una pantalla grande que en una
 * pequeña. Un reloj para todas (tickMaterials).
 */
function screenMaterial(tint: THREE.Color, ambience: Ambience, bloom: boolean): THREE.ShaderMaterial {
  const strength = ambience === "night" ? (bloom ? 1.9 : 1.15) : 0.85;
  const key = `${tint.getHexString()}|${strength}`;
  let m = screens.get(key);
  if (!m) {
    m = new THREE.ShaderMaterial({
      uniforms: { uTime: screenTime, uColor: { value: tint.clone() }, uStrength: { value: strength } },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform float uTime; uniform vec3 uColor; uniform float uStrength;
        varying vec2 vUv;
        float h(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        void main() {
          vec2 uv = vUv * vec2(1.6, 1.0);
          // Columnas de bloques que bajan a distinta velocidad.
          float col = floor(uv.x * 2.0);
          float spd = 0.6 + h(vec2(col, 3.1)) * 1.4;
          vec2 cell = vec2(col, floor(uv.y * 3.0 + uTime * spd));
          float on = step(0.45, h(cell));
          float lvl = 0.35 + 0.65 * h(cell + 7.7);
          vec2 f = fract(vec2(uv.x * 2.0, uv.y * 3.0 + uTime * spd));
          float edge = step(0.08, f.x) * step(f.x, 0.92) * step(0.1, f.y) * step(f.y, 0.9);
          float blocks = on * lvl * edge;
          // Barrido luminoso cada pocos segundos y líneas de barrido finas.
          float sweep = smoothstep(0.0, 0.25, 0.25 - abs(fract(uv.y * 0.15 - uTime * 0.12) - 0.5));
          float scan = 0.82 + 0.18 * sin(vUv.y * 90.0);
          float flick = 0.94 + 0.06 * sin(uTime * 37.0 + h(vec2(col, 1.0)) * 6.0);
          float v = (0.16 + blocks * 0.8 + sweep * 0.5) * scan * flick;
          gl_FragColor = vec4(uColor * v * uStrength, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
      toneMapped: !(ambience === "night" && bloom),
    });
    screens.set(key, m);
  }
  return m;
}

/** Llamar en cada frame: mueve el agua (una sola textura para todas las fuentes) y las pantallas. */
export function tickMaterials(t: number) {
  screenTime.value = t;
  if (waterNormal) waterNormal.offset.set(t * 0.03, t * 0.017);
}

/* ------------------------------------------------------------------ */
/* Ventanas: de noche se encienden unas sí y otras no                   */
/* ------------------------------------------------------------------ */

function litWindows(material: THREE.Material, strength: number) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uLit = { value: strength };
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vWorldPosW;")
      .replace("#include <worldpos_vertex>", "#include <worldpos_vertex>\nvWorldPosW = (modelMatrix * vec4(transformed, 1.0)).xyz;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vWorldPosW;\nuniform float uLit;")
      .replace(
        "#include <emissivemap_fragment>",
        `#include <emissivemap_fragment>
        {
          vec3 cell = floor(vWorldPosW * vec3(0.7, 0.45, 0.7));
          float hsh = fract(sin(dot(cell, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
          float on = step(0.32, hsh);
          float warm = 0.55 + 0.45 * fract(hsh * 7.31);
          totalEmissiveRadiance *= uLit * on * warm;
        }`,
      );
  };
  material.customProgramCacheKey = () => `xenxo-window-${strength}`;
}

/* ------------------------------------------------------------------ */
/* Fachadas: las ventanas del propio escaneo se encienden               */
/* ------------------------------------------------------------------ */

/**
 * El mapa emisivo es el mismo albedo, pero solo emite lo que parece una ventana encendida
 * (colores cálidos o muy claros); la estructura gris y los cristales oscuros no.
 */
function facadeGlow(material: THREE.Material, strength: number, glass: number) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uGlow = { value: strength };
    shader.uniforms.uGlass = { value: glass };
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform float uGlow;\nuniform float uGlass;")
      // Al sol, las ventanas (lo liso de la fachada) son cristal: se ve el cielo en ellas, no un agujero negro.
      .replace(
        "#include <metalnessmap_fragment>",
        `#include <metalnessmap_fragment>
        #ifdef USE_ROUGHNESSMAP
        {
          float glass = uGlass * (1.0 - smoothstep(0.06, 0.24, texelRoughness.g));
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.31, 0.37, 0.45), glass);
          metalnessFactor = mix(metalnessFactor, 1.0, glass);
          roughnessFactor = mix(roughnessFactor, 0.12, glass);
        }
        #endif`,
      )
      .replace(
        "#include <emissivemap_fragment>",
        `#ifdef USE_EMISSIVEMAP
        {
          vec3 eC = texture2D(emissiveMap, vEmissiveMapUv).rgb;
          float sat = max(eC.r, max(eC.g, eC.b)) - min(eC.r, min(eC.g, eC.b));
          float lum = dot(eC, vec3(0.299, 0.587, 0.114));
          float m = max(smoothstep(0.08, 0.22, sat) * smoothstep(0.06, 0.25, lum), smoothstep(0.5, 0.75, lum));
          totalEmissiveRadiance *= eC * m * uGlow;
        }
        #endif`,
      );
  };
  material.customProgramCacheKey = () => "xenxo-facade";
}

/* ------------------------------------------------------------------ */
/* Luces pintadas en la textura (modelos generados: `xenxo-glow`)        */
/* ------------------------------------------------------------------ */

/**
 * Los modelos generados traen sus tiras de luz pintadas en el albedo. Con el material llamado
 * `xenxo-glow`, emite solo lo saturado y claro (cian, magenta…), mucho más de noche; el resto,
 * nada. Si el modelo ya trae su propia textura de emisión (la estatua de Xen: los ojos y el
 * colgante), esa se respeta tal cual y solo se añade el contraluz de noche. Un clon por material
 * y ambiente; sin texturas nuevas.
 */
const glows = new Map<string, THREE.Material>();
export function paintedLights(m: THREE.Material, ambience: Ambience): THREE.Material {
  const key = `${m.uuid}|${ambience}`;
  let out = glows.get(key);
  if (out) return out;
  const c = m.clone() as THREE.MeshStandardMaterial;
  if (!c.map) return m;
  const own = !!c.emissiveMap;
  if (!own) {
    c.emissiveMap = c.map;
    c.emissive = new THREE.Color(1, 1, 1);
    c.emissiveIntensity = 1;
  }
  const strength = ambience === "night" ? 2.4 : 0.7;
  const rim = ambience === "night" ? 0.25 : 0;
  c.onBeforeCompile = (shader) => {
    shader.uniforms.uGlow = { value: strength };
    shader.uniforms.uRim = { value: rim };
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform float uGlow;\nuniform float uRim;")
      .replace(
        "#include <emissivemap_fragment>",
        `${
          own
            ? "#include <emissivemap_fragment>"
            : `#ifdef USE_EMISSIVEMAP
        {
          vec3 eC = texture2D(emissiveMap, vEmissiveMapUv).rgb;
          float hi = max(eC.r, max(eC.g, eC.b));
          float sat = hi - min(eC.r, min(eC.g, eC.b));
          float m = smoothstep(0.28, 0.5, sat) * smoothstep(0.35, 0.65, hi);
          totalEmissiveRadiance *= eC * m * uGlow;
        }
        #endif`
        }
        // Contraluz fino (de noche): separa las siluetas oscuras del fondo oscuro.
        totalEmissiveRadiance += vec3(0.21, 0.85, 1.0) * pow(1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0), 3.0) * uRim;`,
      );
  };
  c.customProgramCacheKey = () => `xenxo-glow-${own ? "own" : "painted"}-${strength}-${rim}`;
  glows.set(key, c);
  out = c;
  return out;
}

/* ------------------------------------------------------------------ */
/* Trastos gigantes (tools/models/trastos): `xenxo-trastos`              */
/* ------------------------------------------------------------------ */

/**
 * Los trastos de La Trastorre van de cinco a treinta veces su tamaño, y varios en un atlas: de cerca, su
 * color sale borroso. Se le pone encima un grano fino (el enlucido de la biblioteca, a dos escalas y en
 * metros: su segundo canal UV), que da algo nítido que ver y varía el brillo; de lejos, los mipmaps lo
 * dejan en su media y no se nota. De noche brillan un poco de su color: cuelgan en el aire, sin farolas.
 */
const GRAIN_MEAN = 0.648; // la media (lineal) de su albedo: multiplicar por él no aclara ni oscurece
const junk = new Map<string, THREE.Material>();
export function junkMaterial(m: THREE.Material, f: Features, ambience: Ambience, far: boolean): THREE.Material {
  const src = m as THREE.MeshStandardMaterial;
  if (!src.map) return m;
  const night = ambience === "night";
  const grain = !far && f.textures ? tex("estuco", "albedo", f.textures) : null;
  const key = `${m.uuid}|${night}|${grain ? f.textures : 0}`;
  let out = junk.get(key);
  if (out) return out;
  const c = m.clone() as THREE.MeshStandardMaterial;
  const self = night ? 0.075 : 0;
  c.onBeforeCompile = (shader) => {
    if (grain) {
      shader.uniforms.uGrain = { value: grain };
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\n#ifndef USE_UV1\nattribute vec2 uv1;\n#endif\nvarying vec2 vGrain;")
        .replace("#include <uv_vertex>", "#include <uv_vertex>\nvGrain = uv1;");
    }
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${grain ? "uniform sampler2D uGrain;\nvarying vec2 vGrain;\n" : ""}float xGrain = 1.0;`)
      .replace(
        "#include <map_fragment>",
        `#include <map_fragment>
        ${grain ? `xGrain = (texture2D(uGrain, vGrain * 0.63).r * 0.55 + texture2D(uGrain, vGrain.yx * 2.9 + 0.37).r * 0.45) / ${GRAIN_MEAN.toFixed(3)};\ndiffuseColor.rgb *= mix(1.0, xGrain, 0.62);` : ""}`,
      )
      .replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\nroughnessFactor = clamp(roughnessFactor * mix(1.0, 2.0 - xGrain, 0.45), 0.08, 1.0);")
      .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>\n${self ? `totalEmissiveRadiance += diffuseColor.rgb * ${self.toFixed(3)};` : ""}`);
  };
  c.customProgramCacheKey = () => `xenxo-junk-${grain ? 1 : 0}-${self}`;
  junk.set(key, c);
  out = c;
  return out;
}

/* ------------------------------------------------------------------ */
/* Construcción de materiales                                           */
/* ------------------------------------------------------------------ */

/** Brillo de los neones: por encima de 1 para que el bloom los haga resplandecer, sobre todo de noche. */
export function neonGlow(ambience: Ambience, bloom: boolean) {
  if (!bloom) return ambience === "night" ? 1 : 0.9;
  // De noche, 2,2 (antes 4): con el bloom, los tubos se quemaban en blanco y deslumbraban.
  return ambience === "night" ? 2.2 : 1.15;
}

// Con mapa de rugosidad, el valor lo multiplica (la chapa de Vertical: 0,63 de media → satinada).
const ROUGH: Record<string, number> = { azulejo: 0.35, ventana: 0.06, agua: 0.04, fruta: 0.5, flor: 0.8, hoja: 0.85, chapa: 0.72 };

/** Hasta qué claridad (lineal) se aclaran los tintes, y con qué curva de día y de noche (1 = nada). */
const LIFT_KNEE = 0.35;
const LIFT_CURVE: Record<Ambience, number> = { day: 0.4, night: 0.66 };
const _grey = new THREE.Color();

/**
 * El tinte de un material en una ciudad. Los eligió la noche: un suelo o un muro casi negros, para que manden
 * los neones. Pero algo tan oscuro no existe (el asfalto nuevo, lo más oscuro de una calle, devuelve un 4 % de la
 * luz; aquellos, menos de un 1 %): de día, ni el sol ni las sombras se veían, y todo era una silueta; de
 * noche, los muros eran un agujero. Aquí lo oscuro sube (de día, mucho más) con una curva que conserva quién
 * es más oscuro que quién, y al sol, algo menos saturado; lo claro no se toca.
 */
export function cityTint(tint: THREE.Color, ambience: Ambience): THREE.Color {
  const l = 0.2126 * tint.r + 0.7152 * tint.g + 0.0722 * tint.b;
  if (l >= LIFT_KNEE || l <= 0) return tint;
  const curve = LIFT_CURVE[ambience];
  const up = Math.pow(LIFT_KNEE, 1 - curve) * Math.pow(l, curve);
  const out = tint.clone().multiplyScalar(up / l);
  return ambience === "day" ? out.lerp(_grey.setScalar(up), 0.6 * (1 - l / LIFT_KNEE)) : out;
}

/** Cuánto pesa la oclusión horneada: donde da cero (caras pegadas a otras) no queda un negro absoluto. */
const AO_DEPTH = 0.9;
/** Un metal muy oscuro no existe: es metal pintado, que tiene color propio y no solo lo que refleja. */
const METAL_MIN = 0.12;

/**
 * Material de biblioteca para un nivel y un ambiente. `ao` es el mapa de oclusión horneado
 * del propio modelo (segundo canal UV); se conserva. `city`: en la plaza o un distrito (no en el nexo).
 */
export function libraryMaterial(ref: LibraryRef, f: Features, ambience: Ambience, ao: THREE.Texture | null, dim = 1, city = false): THREE.Material {
  const { lib } = ref;
  const night = ambience === "night";
  const glows = lib === "neon" || lib === "oscuro" || lib === "pantalla" || lib === "farol";
  let tint = city && !glows ? cityTint(ref.tint, ambience) : ref.tint;
  // El escaneo de las fachadas es mucho más oscuro que los demás (su media, 0,15; la de los otros, 0,64).
  const sunny = city && !night && lib === "fachada";
  if (sunny) tint = tint.clone().multiplyScalar(2.4);

  if (lib === "neon") {
    // `dim` baja el exceso de brillo donde hay mucho neón junto (el nexo): solo con bloom, para
    // que el centro de los tubos no se queme en blanco; sin bloom (VR, móvil) no se toca.
    const glow = f.bloom ? Math.max(1, neonGlow(ambience, f.bloom) * dim) : neonGlow(ambience, f.bloom);
    return new THREE.MeshBasicMaterial({ color: tint.clone().multiplyScalar(glow), toneMapped: glow <= 1 });
  }
  if (lib === "oscuro") return new THREE.MeshBasicMaterial({ color: tint });
  if (lib === "pantalla") return screenMaterial(tint, ambience, f.bloom);
  if (lib === "farol") {
    if (night) {
      const glow = f.bloom ? 2.6 : 1;
      return new THREE.MeshBasicMaterial({ color: tint.clone().multiplyScalar(glow), toneMapped: glow <= 1 });
    }
    return f.pbr
      ? new THREE.MeshStandardMaterial({ color: tint, roughness: 0.15, metalness: 0, emissive: tint, emissiveIntensity: 0.12 })
      : new THREE.MeshLambertMaterial({ color: tint });
  }
  if (lib === "ventana") {
    const lit = night ? (f.bloom ? 2.2 : 1) : 0;
    const m = f.pbr
      ? new THREE.MeshStandardMaterial({ color: tint, roughness: 0.06, metalness: 0.6, emissive: new THREE.Color("#ffb766"), envMapIntensity: 1.4 })
      : new THREE.MeshLambertMaterial({ color: tint, emissive: new THREE.Color("#ffb766") });
    litWindows(m, lit);
    if (lit > 1) m.toneMapped = true;
    return m;
  }
  if (lib === "agua") {
    if (!f.pbr) return new THREE.MeshLambertMaterial({ color: tint, transparent: true, opacity: 0.85 });
    return new THREE.MeshStandardMaterial({
      color: tint,
      roughness: 0.04,
      metalness: 0.15,
      normalMap: waterNormals(),
      normalScale: new THREE.Vector2(0.6, 0.6),
      transparent: true,
      opacity: 0.86,
      envMapIntensity: 1.5,
    });
  }

  // Materiales con textura escaneada
  const size = f.textures;
  const map = size ? tex(lib, "albedo", size) : null;
  const metal = (lib === "hierro" || lib === "metal") && 0.2126 * ref.tint.r + 0.7152 * ref.tint.g + 0.0722 * ref.tint.b > METAL_MIN;
  // Fachadas: de noche se encienden sus ventanas (por encima de 1 solo con bloom; en VR y móvil, 1).
  const glow = lib === "fachada" && map ? (night ? (f.bloom ? 2 : 1) : 0.12) : 0;
  const lit = glow ? { emissive: new THREE.Color(0xffffff), emissiveMap: map } : {};
  if (!f.pbr) {
    const m = new THREE.MeshLambertMaterial({ color: tint, map, aoMap: ao, aoMapIntensity: AO_DEPTH, ...lit });
    if (glow) facadeGlow(m, glow, 0);
    return m;
  }
  const normalMap = size && f.normalMaps ? tex(lib, "normal", size) : null;
  const rm = size && f.normalMaps ? tex(lib, "rm", size) : null;
  const m = new THREE.MeshStandardMaterial({
    color: tint,
    map,
    normalMap,
    roughnessMap: rm,
    metalnessMap: metal ? rm : null,
    roughness: ROUGH[lib] ?? (rm ? 1 : 0.85),
    metalness: metal ? 1 : 0,
    aoMap: ao,
    aoMapIntensity: AO_DEPTH,
    ...lit,
  });
  if (glow) facadeGlow(m, glow, sunny ? 1 : 0);
  return m;
}

/** Para modelos sin convención (los de la gente): en equipos ligeros, Lambert conservando color y texturas. */
export function lightweight(m: THREE.Material): THREE.Material {
  const s = m as THREE.MeshStandardMaterial;
  if (!s.isMeshStandardMaterial) return m;
  // Con su nombre: hay quien lo mira (las lunas y las luces del coche, que se rompen: vehicle/dents.ts;
  // sus discos de freno, que se ponen al rojo).
  return new THREE.MeshLambertMaterial({
    name: s.name,
    color: s.color,
    map: s.map,
    aoMap: s.aoMap,
    emissive: s.emissive,
    emissiveMap: s.emissiveMap,
    emissiveIntensity: s.emissiveIntensity,
    transparent: s.transparent,
    opacity: s.opacity,
    alphaTest: s.alphaTest,
    side: s.side,
    vertexColors: s.vertexColors,
  });
}

/* ------------------------------------------------------------------ */
/* Halo de neón sin post-proceso (VR, móvil y equipos sin bloom)        */
/* ------------------------------------------------------------------ */

const halos = new Map<string, THREE.ShaderMaterial>();

/**
 * Funda transparente un poco más gruesa que el tubo, aditiva y más intensa en el centro:
 * da el resplandor del neón sin pasadas de pantalla completa (compatible con WebXR). Engorda en
 * metros de verdad (en el espacio de la cámara): las piezas de la forja van cuantizadas y su nodo
 * lleva la escala (24 en el suelo del nexo, 100 en el segundo aro); engordando antes de esa escala,
 * la funda crecía metros.
 */
export function haloMaterial(color: THREE.Color, ambience: Ambience): THREE.ShaderMaterial {
  const key = `${color.getHexString()}|${ambience}`;
  let m = halos.get(key);
  if (!m) {
    m = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: color.clone() },
        uStrength: { value: ambience === "night" ? 0.95 : 0.22 },
        uGrow: { value: 0.07 },
      },
      vertexShader: /* glsl */ `
        uniform float uGrow;
        varying vec3 vN;
        varying vec3 vV;
        void main() {
          vec3 n = normalize(normalMatrix * normal);
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          mv.xyz += n * uGrow;
          vN = n;
          vV = normalize(-mv.xyz);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        uniform float uStrength;
        varying vec3 vN;
        varying vec3 vV;
        void main() {
          float facing = abs(dot(normalize(vN), normalize(vV)));
          float a = pow(facing, 2.2) * uStrength;
          gl_FragColor = vec4(uColor * a, 1.0);
        }`,
      blending: THREE.AdditiveBlending,
      transparent: true,
      depthWrite: false,
      toneMapped: false,
    });
    halos.set(key, m);
  }
  return m;
}

/* ------------------------------------------------------------------ */
/* Holograma (hologram@1)                                               */
/* ------------------------------------------------------------------ */

/** Reloj compartido de todos los hologramas: lo avanza `tickHolograms` una vez por frame. */
const holoTime = { value: 0 };

export function tickHolograms(elapsed: number) {
  holoTime.value = elapsed;
}

const holoCache = new Map<string, THREE.ShaderMaterial>();

/**
 * Luz proyectada: aditiva, sin escribir profundidad y sin sombras. Brilla más en los bordes
 * (fresnel) y lleva líneas de barrido que suben despacio. Barata: sirve también en Quest y móvil.
 */
export function hologramMaterial(color: string, opacity: number): THREE.ShaderMaterial {
  const key = `${color}|${opacity.toFixed(2)}`;
  let m = holoCache.get(key);
  if (m) return m;
  m = new THREE.ShaderMaterial({
    uniforms: { uColor: { value: new THREE.Color(color) }, uOpacity: { value: opacity }, uTime: holoTime },
    vertexShader: /* glsl */ `
      varying vec3 vN;
      varying vec3 vV;
      varying float vY;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vY = wp.y;
        vN = normalize(mat3(modelMatrix) * normal);
        vV = normalize(cameraPosition - wp.xyz);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uOpacity;
      uniform float uTime;
      varying vec3 vN;
      varying vec3 vV;
      varying float vY;
      void main() {
        float rim = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 2.0);
        float scan = 0.7 + 0.3 * sin(vY * 38.0 - uTime * 2.6);
        float flick = 0.94 + 0.06 * sin(uTime * 11.0 + vY * 3.0);
        float a = (0.38 + 1.1 * rim) * scan * flick * uOpacity;
        gl_FragColor = vec4(uColor * a, a);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
  holoCache.set(key, m);
  return m;
}
