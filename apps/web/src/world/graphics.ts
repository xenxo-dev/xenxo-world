/**
 * Calidad gráfica según el equipo del visitante.
 *
 * El servidor no dibuja nada: manda el mismo mundo a todos y cada equipo lo pinta
 * con lo que puede. Aquí se decide el nivel (detección + preferencia) y se baja
 * solo si los FPS no aguantan. La VR siempre va en el nivel ligero.
 */
import { useSyncExternalStore } from "react";
import { loadPref, savePref } from "../config";
import type { UpscaleMode } from "./fsr";
import { LateDecline } from "./perf";

export type Tier = "low" | "medium" | "high" | "ultra";
export type QualityPref = "auto" | Tier;
export type Ambience = "day" | "night";
export type AmbiencePref = "auto" | Ambience;
/** La resolución de Ajustes: automática (baja sola si van pocos FPS) o fija, en % de cada lado del canvas. */
export type ScalePref = "auto" | "100" | "75" | "50";

export const TIERS: Tier[] = ["low", "medium", "high", "ultra"];
export const SCALE_PREFS: ScalePref[] = ["auto", "100", "75", "50"];
const SCALE_OF: Record<Exclude<ScalePref, "auto">, number> = { "100": 1, "75": 0.75, "50": 0.5 };

/** El aspecto del mundo (Ajustes → Gráficos): el de siempre o en píxeles grandes y pocos colores. */
export type Look = "normal" | "pixel";
/** El aspecto píxel: cada píxel de la escena ocupa unos tantos px de CSS de lado. */
export const PIXEL_CSS = 3;
/** Cuántos píxeles del canvas mide de lado cada píxel de la escena: entero, para que todos sean iguales. */
export function pixelFactor(dpr: number): number {
  return Math.max(2, Math.round(PIXEL_CSS * (dpr > 0 ? dpr : 1)));
}

/**
 * Lo que mide (px por cara) cada mapa de entorno: el estudio, el cielo de día y la foto de la sonda.
 * Three.js lo mete en cada shader con brillo: si uno midiera distinto, al pasar de uno a otro se
 * recompilarían todos los materiales, con la página esperando (world/warm.ts). Todos, lo mismo.
 */
export const ENV_SIZE = 256;

/** Qué hace cada nivel. Una sola tabla: si algo cambia, cambia aquí. */
export interface Features {
  dpr: [number, number];
  /**
   * Bordes suavizados con MSAA (×4): en el post-proceso, si lo hay (si no, SMAA); sin post-proceso,
   * en el propio canvas. Si el canvas lleva MSAA lo decide el equipo, no el nivel (`canvasAA`).
   */
  antialias: boolean;
  /** Materiales PBR (brillo, metal, reflejos). Si no, Lambert. */
  pbr: boolean;
  /** Post-proceso: resplandor de neones, SMAA, tono. */
  post: boolean;
  bloom: boolean;
  ao: boolean;
  /**
   * Sombras del sol, de día (lit.ts, Sunlight.tsx). El mapa del lugar entero, hecho una vez al llegar (px por
   * lado; 0 = sin sombras): leerlo cuesta una textura, así que lo llevan también los móviles.
   */
  sunMap: 0 | 1024 | 2048 | 4096;
  /** El borde de esas sombras, suave (cuatro muestras) o con una sola. */
  sunSoft: boolean;
  /** Y el de lo que hay alrededor de la cámara, en cada imagen y con lo que se mueve (px por lado; 0 = sin él). */
  shadows: 0 | 1024 | 2048;
  /**
   * Haces de sol en el aire, de día (lit.ts): cuántas veces se mira, a lo largo de cada rayo de la vista, si
   * le da el sol (0 = sin haces).
   */
  haze: number;
  /** Focos que barren el cielo de noche en cada distrito, como mucho (Beams.tsx; van en una malla, en el shader). */
  spots: number;
  /**
   * El suelo refleja de verdad (charcos y calles de noche: Mirror.tsx): es dibujar el lugar otra vez, a esta
   * parte de la resolución (0 = no refleja).
   */
  mirror: number;
  /** En el reflejo salen también lo mediano y la gente; si no, solo lo grande y lo que brilla. */
  mirrorAll: boolean;
  /** Sonda de reflejos: una foto de la propia plaza como mapa de entorno (a `ENV_SIZE`). */
  probe: boolean;
  /** Luces puntuales de farolas y neones (light@1). */
  pointLights: boolean;
  /** Sin luces puntuales: charco de luz pintado en el suelo bajo cada light@1 (de noche). */
  lightPools: boolean;
  /** Edificios del horizonte. */
  skyline: number;
  /** Triángulos de cada coche volador del nexo (el modelo, simplificado al cargar). */
  flyerTris: number;
  /** Nivel de detalle de los modelos: el más detallado o el más ligero. */
  lod: "detailed" | "light";
  /** Texturas de la biblioteca de materiales (px; 0 = solo color y oclusión). */
  textures: 0 | 512 | 1024;
  /** Mapas de normales y rugosidad de la biblioteca (relieve y brillo reales). */
  normalMaps: boolean;
  /**
   * Luz de relleno que sigue a la cámara (una direccional sin sombras): separa a los personajes
   * oscuros del suelo oscuro de noche. Barata: en todos los niveles.
   */
  avatarFill: boolean;
  /**
   * Densidad de la megaciudad 3D del nexo (manzanas, megatorres y coches; 0 = sin ella). Todo va
   * instanciado y se mueve en el shader: en la Quest cabe la de «medium».
   */
  nexoCity: number;
  /**
   * Ciudadanos que se dibujan a la vez en las ciudades de los distritos, los más cercanos (personajes
   * de serie con su física y su vida, city/citizens.ts; 0 = nadie). Los demás siguen su día sin dibujarse.
   */
  pedestrians: number;
  /** Coches voladores y drones por las calles de las ciudades de los distritos (instanciados). */
  traffic: number;
  /**
   * Gente de los interiores (sentada, charlando, bailando, en su sitio): cuántos se dibujan a la vez,
   * los más cercanos, y solo con el jugador dentro de su sala.
   */
  residents: number;
  /**
   * Otras personas (world/crowd.ts): a cuántas, las más cercanas de las que se ven, se las anima y
   * mueve a cada frame. Las siguientes tantas, a uno de cada dos; el resto, a uno de cada tres. Y
   * quien llega cuando ya hay más que estas lleva la versión ligera de su avatar de serie.
   */
  crowd: number;
  /**
   * Gotas de lluvia en los lugares donde llueve (Distrito Cero; 0 = sin lluvia dibujada). Son
   * líneas que caen en el shader alrededor de la cámara. Los charcos van en todos los niveles.
   */
  rain: number;
  /**
   * Personas que caen a la vez con física de verdad (cuerpo articulado de Rapier: modo pelea y
   * atropellos). Las demás caen con la animación.
   */
  ragdolls: number;
  /**
   * Pelo con física (huesos con muelles, springs.ts): hasta qué distancia de la cámara se
   * mueven (m; la gente de decorado, la mitad; 0 = nadie). Más lejos se quedan como en reposo.
   */
  springs: number;
  /**
   * Hablar con el cuerpo (people/talk.ts): hasta qué distancia de la cámara (m) se ve gesticular a
   * quien escribe en el chat (la gente de decorado, algo menos; 0 = nadie). Más lejos, ni se calcula.
   */
  talk: number;
  /**
   * Disparos a la vez (armas de Distrito Cero, world/people/ShotFx.tsx): cuántos rayos con su
   * destello se dibujan como mucho (los más viejos dejan sitio a los nuevos).
   */
  shots: number;
  /**
   * Lo que sueltan los coches (vehicle/car-fx.ts y CarFx.tsx): humo, chispas y cristales a la vez
   * como mucho (los más viejos dejan sitio a los nuevos; 0 = nada).
   */
  carFx: number;
  /** Tramos de marcas de las ruedas en el suelo a la vez (los más viejos se borran; 0 = ninguna). */
  skids: number;
  /** Estelas o bocanadas de cada corriente de aire de una torre (gadgets/Gadgets.tsx; van en el shader, instanciadas). */
  airFx: number;
  /**
   * Grabar vídeo del mundo (los clips del HUD y el modo cine, world/cine): fotogramas por segundo
   * de la grabación (0 = este equipo no graba). Grabar cuesta: en los niveles bajos, menos.
   */
  clipFps: number;
  /**
   * Cómo se reescala la escena cuando se dibuja por debajo de la resolución del canvas (la resolución
   * dinámica o la de Ajustes; world/fsr.ts): con FSR 1 de AMD entero (EASU, que reescala siguiendo los
   * bordes, y RCAS, que afina) o solo con EASU (una pasada: las gráficas más justas). null: no se
   * reescala y lo que baja es el canvas (en las gafas, que escalan solas).
   */
  upscale: UpscaleMode | null;
}

export const FEATURES: Record<Tier, Features> = {
  low: { dpr: [0.75, 1], antialias: false, pbr: false, post: false, bloom: false, ao: false, sunMap: 1024, sunSoft: false, shadows: 0, haze: 0, spots: 3, mirror: 0, mirrorAll: false, probe: false, pointLights: false, lightPools: true, skyline: 48, flyerTris: 500, lod: "light", textures: 512, normalMaps: false, avatarFill: true, nexoCity: 0.5, pedestrians: 3, traffic: 8, crowd: 5, residents: 2, rain: 900, ragdolls: 2, springs: 5, talk: 14, shots: 8, carFx: 96, skids: 200, airFx: 22, clipFps: 24, upscale: "easu" },
  medium: { dpr: [1, 1.5], antialias: true, pbr: true, post: true, bloom: true, ao: false, sunMap: 2048, sunSoft: true, shadows: 0, haze: 5, spots: 5, mirror: 0.33, mirrorAll: false, probe: false, pointLights: false, lightPools: true, skyline: 96, flyerTris: 900, lod: "light", textures: 512, normalMaps: true, avatarFill: true, nexoCity: 0.75, pedestrians: 5, traffic: 14, crowd: 8, residents: 3, rain: 1600, ragdolls: 3, springs: 12, talk: 20, shots: 12, carFx: 160, skids: 400, airFx: 40, clipFps: 30, upscale: "fsr" },
  high: { dpr: [1, 2], antialias: false, pbr: true, post: true, bloom: true, ao: false, sunMap: 4096, sunSoft: true, shadows: 2048, haze: 10, spots: 6, mirror: 0.5, mirrorAll: true, probe: true, pointLights: true, lightPools: false, skyline: 150, flyerTris: 1800, lod: "detailed", textures: 1024, normalMaps: true, avatarFill: true, nexoCity: 1, pedestrians: 7, traffic: 22, crowd: 12, residents: 4, rain: 3200, ragdolls: 5, springs: 25, talk: 28, shots: 20, carFx: 256, skids: 700, airFx: 64, clipFps: 30, upscale: "fsr" },
  ultra: { dpr: [1, 2], antialias: false, pbr: true, post: true, bloom: true, ao: true, sunMap: 4096, sunSoft: true, shadows: 2048, haze: 14, spots: 6, mirror: 0.6, mirrorAll: true, probe: true, pointLights: true, lightPools: false, skyline: 220, flyerTris: 2700, lod: "detailed", textures: 1024, normalMaps: true, avatarFill: true, nexoCity: 1, pedestrians: 9, traffic: 30, crowd: 16, residents: 6, rain: 4800, ragdolls: 8, springs: 40, talk: 36, shots: 28, carFx: 384, skids: 1024, airFx: 90, clipFps: 60, upscale: "fsr" },
};

/* ------------------------------------------------------------------ */
/* Detección                                                            */
/* ------------------------------------------------------------------ */

export interface GpuInfo {
  renderer: string;
  memory: number;
  cores: number;
  tier: Tier;
  /** Motivo, como código (el texto lo pone el panel en su idioma). */
  reason: "vr" | "vr_strong" | "mobile" | "mobile_strong" | "nowebgl" | "software" | "integrated" | "dedicated_strong" | "dedicated" | "unknown";
  /** Gafas o pantalla táctil: sin efectos de pantalla completa ni sombras (ver `portable`). */
  portable: boolean;
}

let detected: GpuInfo | null = null;

/** Lee la GPU con un contexto WebGL de usar y tirar. No sale nada del navegador. */
export function detectGpu(): GpuInfo {
  if (detected) return detected;
  const ua = navigator.userAgent;
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8;
  const cores = navigator.hardwareConcurrency ?? 4;
  let renderer = "";
  try {
    const gl = document.createElement("canvas").getContext("webgl2") ?? document.createElement("canvas").getContext("webgl");
    if (gl) {
      const ext = gl.getExtension("WEBGL_debug_renderer_info");
      renderer = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? "");
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    }
  } catch {
    /* sin WebGL: se queda en ligero */
  }

  const vr = /OculusBrowser|Quest|Pico|Wolvic|VisionOS/i.test(ua);
  const touch = matchMedia("(pointer: coarse)").matches;
  const pick = (tier: Tier, reason: GpuInfo["reason"]): GpuInfo => (detected = { renderer, memory, cores, tier, reason, portable: vr || touch });
  // Gafas: Quest 3/3S/Pro y Vision Pro mueven materiales reales; Quest 2, Pico y el resto, el nivel ligero.
  if (vr) return /Quest 3|Quest Pro|VisionOS/i.test(ua) ? pick("medium", "vr_strong") : pick("low", "vr");
  if (touch) return strongMobileGpu(renderer, memory) ? pick("medium", "mobile_strong") : pick("low", "mobile");
  if (!renderer) return pick("low", "nowebgl");
  if (/swiftshader|llvmpipe|softpipe|software|basic render|microsoft basic/i.test(renderer)) return pick("low", "software");
  if (/intel|uhd|iris|mali|adreno|powervr|vivante/i.test(renderer)) return pick(memory >= 8 ? "medium" : "low", "integrated");
  if (/rtx|radeon rx [6-9]\d{3}|rx [6-9]\d{3}|apple m[2-9]|arc a[57]/i.test(renderer)) {
    return pick(memory >= 8 && cores >= 8 ? "ultra" : "high", "dedicated_strong");
  }
  if (/nvidia|geforce|radeon|amd|apple/i.test(renderer)) return pick("high", "dedicated");
  return pick("medium", "unknown");
}

/** Móviles de gama media-alta de los últimos años (iPhone, Adreno 660+, Mali-G7x/G6xx, Immortalis, Xclipse). */
function strongMobileGpu(renderer: string, memory: number): boolean {
  if (memory < 4) return false;
  if (/apple gpu/i.test(renderer)) return true;
  const adreno = /adreno[^\d]*(\d{3})/i.exec(renderer);
  if (adreno) return Number(adreno[1]) >= 660;
  if (/immortalis|xclipse|mali-g7\d|mali-g6[1-9]\d|mali-g71\d/i.test(renderer)) return true;
  return false;
}

/**
 * Gafas y móviles: aunque el nivel sea «medio», nada de efectos de pantalla completa,
 * sombras, sondas de reflejo ni luces puntuales (lo que más caro sale en esas GPU).
 * Los neones brillan igual gracias al halo de sus materiales (no necesita bloom).
 */
function portableClamp(f: Features, xr: boolean): Features {
  return {
    ...f,
    dpr: [Math.min(f.dpr[0], 1), Math.min(f.dpr[1], xr ? 1 : 1.75)],
    // Sus GPU dibujan por teselas: el MSAA les sale casi gratis y, sin post-proceso, es lo único que
    // quita los dientes de sierra (en las gafas, lo que más se nota).
    antialias: true,
    post: false,
    bloom: false,
    ao: false,
    // El mapa quieto, sí (se dibuja una vez y leerlo es una textura); en las gafas, con una muestra, y en
    // las más justas, nada.
    sunMap: xr && !f.pbr ? 0 : Math.min(f.sunMap, 2048) as Features["sunMap"],
    sunSoft: f.sunSoft && !xr,
    shadows: 0,
    // Los haces, solo en el móvil y con pocas muestras.
    haze: xr ? 0 : Math.min(f.haze, 5),
    spots: Math.min(f.spots, xr ? 3 : 5),
    mirror: xr ? 0 : f.mirror,
    mirrorAll: false,
    probe: false,
    pointLights: false,
    lightPools: true,
    skyline: Math.min(f.skyline, 96),
    flyerTris: Math.min(f.flyerTris, xr ? 500 : 900),
    nexoCity: Math.min(f.nexoCity, 0.75),
    pedestrians: Math.min(f.pedestrians, xr ? 3 : 5),
    traffic: Math.min(f.traffic, 14),
    residents: Math.min(f.residents, xr ? 2 : 3),
    crowd: Math.min(f.crowd, xr ? 4 : 6),
    // En las gafas, solo los charcos (las gotas cruzan la vista y marean); en el móvil, poca.
    rain: xr ? 0 : Math.min(f.rain, 900),
    ragdolls: Math.min(f.ragdolls, xr ? 2 : 3),
    // En las gafas, el pelo de quien tienes cerca; en el móvil, algo más.
    springs: Math.min(f.springs, xr ? 6 : 10),
    // En las gafas, quien tienes cerca; en el móvil, algo más.
    talk: Math.min(f.talk, xr ? 10 : 16),
    shots: Math.min(f.shots, 12),
    // El coche no va en las gafas; en el móvil, menos.
    carFx: xr ? 0 : Math.min(f.carFx, 128),
    skids: xr ? 0 : Math.min(f.skids, 300),
    airFx: Math.min(f.airFx, xr ? 16 : 30),
    // En las gafas no hay canvas que grabar; en el móvil, a 24 como mucho.
    clipFps: xr ? 0 : Math.min(f.clipFps, 24),
    // En las gafas escala el propio visor; en el móvil, el del nivel.
    upscale: xr ? null : f.upscale,
    lod: f.lod,
  };
}

/* ------------------------------------------------------------------ */
/* Estado: preferencia, nivel efectivo y ambiente                       */
/* ------------------------------------------------------------------ */

function migratePref(raw: string): QualityPref {
  if (raw === "auto" || TIERS.includes(raw as Tier)) return raw as QualityPref;
  return "auto"; // valores antiguos ("high"/"low" de v0.3) o rotos
}

class GraphicsStore {
  pref: QualityPref = migratePref(loadPref<string>("quality", "auto"));
  ambiencePref: AmbiencePref = loadPref<AmbiencePref>("ambience", "auto");
  scalePref: ScalePref = SCALE_PREFS.find((p) => p === loadPref<string>("resolution", "auto")) ?? "auto";
  look: Look = loadPref<string>("look", "normal") === "pixel" ? "pixel" : "normal";
  /**
   * Con la resolución automática y reescalado: a qué fracción de cada lado del canvas ha bajado el
   * monitor la escena (1 = entera). Como `dprCap`, cambiarla no avisa a nadie: quien dibuja la lee en
   * cada imagen (World.tsx, Effects.tsx).
   */
  autoScale = 1;
  /**
   * El suelo ya no refleja (Mirror.tsx): es lo primero que quita el monitor cuando el equipo no llega. No
   * recompila ni rehace nada: se lee en cada imagen.
   */
  mirrorOff = false;
  /** El reescalado ha fallado en este equipo (world/fsr.ts): desde ahora baja el canvas, como antes. */
  upscaleBroken = false;
  /** Bajadas automáticas aplicadas por el monitor de rendimiento. */
  private declines = 0;
  /**
   * La resolución del canvas cuando el monitor la ha bajado (o la ha dejado fija al bajar de nivel);
   * null: la del nivel. Cambiarla no avisa a nadie: la aplica el monitor en el propio frame, antes de
   * dibujarlo (World.tsx → FpsGuard), y el canvas la lee la próxima vez que se pinte. Si la cambiara
   * React, el canvas cambiaría de tamaño después de dibujado el frame y se vería un frame en blanco.
   */
  dprCap: number | null = null;
  /** Al bajar de nivel con la resolución bajada: probar otra vez la del nivel nuevo cuando se asiente. */
  dprRetry = false;
  /** La bajada de nivel que espera a la próxima puerta (perf.ts). */
  readonly late = new LateDecline();
  /** La VR fuerza el nivel ligero mientras dura la sesión. */
  inXR = false;
  /** Este equipo puede entrar en VR (lo dice el navegador al arrancar: `setXrCapable`). */
  private xrCapable = false;
  /**
   * Lo que da `portableClamp` para cada nivel, fuera y dentro de la VR (el mismo objeto cada vez: ver
   * `features`). Sin claves de texto: se lee en cada imagen (World.tsx, Effects.tsx).
   */
  private clamped: [Map<Tier, Features>, Map<Tier, Features>] = [new Map(), new Map()];
  private version = 0;
  private listeners = new Set<() => void>();
  private clock: ReturnType<typeof setInterval> | null = null;

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    this.clock ??= setInterval(() => this.bump(), 60_000); // el ambiente «auto» sigue la hora
    return () => this.listeners.delete(fn);
  };
  getVersion = () => this.version;
  private bump() {
    this.version++;
    for (const fn of this.listeners) fn();
  }

  get tier(): Tier {
    const gpu = detectGpu();
    let t: Tier;
    if (this.pref !== "auto") t = this.pref;
    else t = TIERS[Math.max(0, TIERS.indexOf(gpu.tier) - this.declines)]!;
    // En VR, como mucho «medio» (y solo si las gafas lo aguantan).
    if (this.inXR) t = TIERS[Math.min(TIERS.indexOf(t), TIERS.indexOf(gpu.tier === "low" ? "low" : "medium"))]!;
    return t;
  }

  /**
   * Lo que se dibuja en este equipo. Siempre el mismo objeto mientras no cambie el nivel: media
   * escena lo lleva en sus dependencias (cada modelo, cada entidad), y uno nuevo en cada lectura la
   * rehacía entera cada vez que algo volvía a pintar la escena (en gafas y móviles, cada minuto).
   */
  get features(): Features {
    const tier = this.tier;
    const f = FEATURES[tier];
    if (!detectGpu().portable && !this.inXR) return f;
    const cache = this.clamped[this.inXR ? 1 : 0];
    let c = cache.get(tier);
    if (!c) cache.set(tier, (c = portableClamp(f, this.inXR)));
    return c;
  }

  /**
   * ¿El canvas se crea con MSAA? No se puede cambiar en caliente (habría que recrearlo, y con él todo
   * lo que hay en la GPU), así que lo decide el equipo y no el nivel: gafas y móviles, siempre (no
   * tienen post-proceso); un escritorio, solo si puede entrar en VR (dentro de las gafas no hay
   * post-proceso y el MSAA del canvas es el único suavizado; fuera, el suyo lo pone el post-proceso).
   */
  get canvasAA(): boolean {
    return detectGpu().portable || this.xrCapable;
  }

  setXrCapable(on: boolean) {
    if (this.xrCapable === on) return;
    this.xrCapable = on;
    this.bump();
  }

  get ambience(): Ambience {
    if (this.ambiencePref !== "auto") return this.ambiencePref;
    const h = new Date().getHours();
    return h >= 20 || h < 7 ? "night" : "day";
  }

  /** La resolución que se le pide al canvas. */
  canvasDpr(f: Features): number | [number, number] {
    return this.dprCap ?? f.dpr;
  }

  /**
   * Cómo se reescala aquí (null: no se puede; en las gafas, nunca). Con el aspecto píxel, `pixel` en
   * cualquier nivel: es el mismo camino (la escena en una esquina del canvas) con otra pasada al final.
   */
  get upscale(): UpscaleMode | null {
    const base = this.upscaleBroken || this.inXR ? null : this.features.upscale;
    return base && this.look === "pixel" ? "pixel" : base;
  }

  /**
   * A qué fracción de cada lado del canvas se dibuja la escena (world/fsr.ts la lleva luego al canvas
   * entero): la de Ajustes o, en automático, la que ha puesto el monitor. 1 si aquí no se reescala.
   */
  get renderScale(): number {
    if (!this.upscale) return 1;
    return this.scalePref === "auto" ? this.autoScale : SCALE_OF[this.scalePref];
  }

  /**
   * A qué fracción del canvas se dibuja la escena en esta imagen (`dpr`: la resolución del canvas).
   * Con el aspecto píxel, a píxeles de `PIXEL_CSS` px de CSS, resolución aparte; si no, `renderScale`.
   */
  sceneScale(dpr: number): number {
    return this.upscale === "pixel" ? 1 / pixelFactor(dpr) : this.renderScale;
  }

  setLook(l: Look) {
    this.look = l;
    savePref("look", l);
    this.bump();
  }

  setScalePref(p: ScalePref) {
    this.scalePref = p;
    this.autoScale = 1;
    savePref("resolution", p);
    this.bump();
  }

  setPref(p: QualityPref) {
    this.pref = p;
    this.declines = 0;
    this.mirrorOff = false;
    this.dprCap = null;
    this.dprRetry = false;
    this.autoScale = 1;
    this.late.clear();
    savePref("quality", p);
    this.bump();
  }

  setAmbience(a: AmbiencePref) {
    this.ambiencePref = a;
    savePref("ambience", a);
    this.bump();
  }

  /**
   * El monitor detecta FPS bajos: un escalón menos (solo en automático). `dpr`: la resolución que
   * tiene ahora el canvas, que se queda (si cambiara con el nivel, el canvas se vaciaría con el viaje
   * o la escena a la vista); con el nivel nuevo ya asentado, el monitor prueba la suya.
   */
  decline(dpr?: number) {
    if (this.pref !== "auto" || this.tier === "low") return;
    this.declines++;
    if (dpr !== undefined) {
      this.dprCap = dpr;
      this.dprRetry = true;
    }
    console.info(`[xenxo] gráficos: bajando a «${this.tier}» para mantener la fluidez`);
    this.bump();
  }

  setXR(on: boolean) {
    if (this.inXR === on) return;
    this.inXR = on;
    this.late.clear();
    this.bump();
  }
}

export const graphics = new GraphicsStore();

export function useGraphics() {
  useSyncExternalStore(graphics.subscribe, graphics.getVersion);
  return graphics;
}
