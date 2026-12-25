/**
 * Animaciones de los avatares humanoides (VRM): una sola biblioteca de clips VRMA
 * (Universal Animation Library 1 y 2 de Quaternius, CC0) que sirve para cualquier VRM:
 * los personajes de serie de xenxo y los que sube la gente.
 *
 * Cada avatar tiene su mezclador: reposo ↔ andar ↔ trotar ↔ correr según la velocidad,
 * salto en el aire, y gestos (bailar, saludar, sentarse…) que viajan por la red. Por capas:
 * los gestos de brazos (saludar, señalar, golpear…) siguen al andar sobre la parte de arriba del
 * cuerpo, y en el modo pelea la guardia sustituye al reposo (y sube los puños al andar). Después,
 * el esqueleto (people/rig.ts) pone lo que no es de clip: mirar, encajar golpes, la IK de las
 * parejas y las caídas con física.
 */
import * as THREE from "three";
import { cycleStep, Leap, PHASE0 } from "./leap";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { VRM } from "@pixiv/three-vrm";
import { createVRMAnimationClip, VRMAnimationLoaderPlugin, type VRMAnimation } from "@pixiv/three-vrm-animation";
import { buildGesture, buildGuard, interpolant, PROCEDURAL, touchAt } from "./people/gestures";
import { onPhone } from "./people/phone";
import { Rig, type PersonFx } from "./people/rig";
import { ALL_FINGER_BONES, handTable, restFix, type BaseHand, type RestFix } from "./people/hands";
import { newSayFrame, sampleSay, type SayRun } from "./people/talk";
import { poseSay, sayBones, type SayBones } from "./people/talk-pose";
import CAPTURED from "./people/captured-gestures.json";

/**
 * Gesto → clip. `once`: se reproduce una vez y vuelve al reposo; con `hold`, se queda en la última
 * pose (sentarse en el coche: el siguiente gesto, «sit», sigue desde ahí). `upper`: al andar sigue
 * en la parte de arriba del cuerpo; `overlay`: siempre solo arriba (las piernas, las de la base);
 * `planted`: con el cuerpo entero aunque aún se mueva (las patadas: una pierna plantada y la otra en
 * el aire; quien la da ya ha llegado y frena, y sin esto, con lo que le quedaba de carrera, no se
 * veía la patada y el golpe llegaba igual). `fade`: segundos de transición al entrar; `speed`:
 * velocidad del clip.
 */
export interface EmoteClip {
  clip: string;
  once?: boolean;
  hold?: boolean;
  upper?: boolean;
  overlay?: boolean;
  planted?: boolean;
  fade?: number;
  speed?: number;
}
export const EMOTE_CLIPS: Record<string, EmoteClip> = {
  dance: { clip: "dance" },
  wave: { clip: "wave", once: true, upper: true },
  talk: { clip: "talk", upper: true },
  sit: { clip: "sit_idle" },
  cheer: { clip: "cheer", once: true },
  crouch: { clip: "crouch_idle" },
  // Subir y bajar del coche (world/vehicle): abrir la puerta, sentarse dentro y levantarse.
  car_open: { clip: "interact", once: true, hold: true },
  car_in: { clip: "sit_enter", once: true, hold: true },
  car_out: { clip: "sit_exit", once: true, hold: true },
  // Al volante (people/gestures.ts). Por la red viaja como «sit»: quien lo dibuja sabe que conduce.
  drive: { clip: "drive" },
  // La gente de las ciudades (city/citizens.ts): jugar a una máquina y pulsar la expendedora.
  arcade: { clip: "arcade", upper: true },
  interact: { clip: "interact", once: true },
  // Gestos (people/gestures.ts y la librería 2).
  clap: { clip: "clap", upper: true },
  point: { clip: "point", once: true, upper: true },
  beckon: { clip: "beckon", upper: true },
  laugh: { clip: "laugh", upper: true },
  shrug: { clip: "shrug", once: true, upper: true },
  bow: { clip: "bow", once: true },
  fold_arms: { clip: "fold_arms", upper: true },
  nod: { clip: "nod", once: true, upper: true },
  shake_head: { clip: "shake_head", upper: true },
  phone: { clip: "phone", upper: true },
  // En pareja.
  high_five: { clip: "high_five", once: true, upper: true },
  hug: { clip: "hug", once: true, upper: true },
  handshake: { clip: "handshake", once: true, upper: true },
  // Modo pelea: golpes (jab, directo y gancho de la captura; patadas y empujones hechos aquí).
  punch: { clip: "punch_jab", once: true, upper: true, fade: 0.06, speed: 1.15 },
  cross: { clip: "punch_cross", once: true, upper: true, fade: 0.06, speed: 1.15 },
  hook: { clip: "hook", once: true, upper: true, fade: 0.06 },
  kick: { clip: "kick", once: true, fade: 0.06, planted: true },
  roundhouse: { clip: "roundhouse", once: true, fade: 0.06, planted: true },
  shove: { clip: "shove", once: true, upper: true, fade: 0.06 },
  push: { clip: "push", once: true, upper: true, fade: 0.06 },
  // Reacciones: en la parte de arriba, sobre la guardia o el reposo (las piernas, de la base).
  hit_head: { clip: "hit_head", once: true, overlay: true, fade: 0.04 },
  hit_body: { clip: "hit_chest", once: true, overlay: true, fade: 0.04 },
  hit_back: { clip: "hit_back", once: true, overlay: true, fade: 0.05 },
  hit_stagger: { clip: "hit_chest", once: true, overlay: true, fade: 0.04 },
  // En el suelo (si no hay física: caer redondo hacia atrás) y levantarse.
  hit_down: { clip: "ko_fall", once: true, hold: true, fade: 0.1 },
  get_up: { clip: "stand_up", once: true, hold: true, fade: 0.2 },
  // Parkour: el equilibrio sobre una viga va encima de andar (lo demás, en PK_SHOTS).
  pk_balance: { clip: "pk_balance", upper: true },
};

/**
 * Gestos grabados desde un vídeo (el estudio de gestos, capture/, y `npm run gesture:add`, que los
 * añade aquí): su clip es /anims/<id>.vrma y su nombre en la rueda, `emote.<id>` de i18n.ts. `fingers`:
 * trae sus dedos (se vieron las manos), así que no lleva la mano de base.
 */
export interface CapturedGesture {
  id: string;
  once?: boolean;
  upper?: boolean;
  overlay?: boolean;
  fingers?: boolean;
  /** Lo que dura su clip (s): los de una vez acaban solos (Player.tsx). */
  seconds?: number;
}
export const CAPTURED_GESTURES: CapturedGesture[] = CAPTURED;
for (const g of CAPTURED_GESTURES) EMOTE_CLIPS[g.id] ??= { clip: g.id, once: g.once, upper: g.upper, overlay: g.overlay };
/** Clips que traen sus propios dedos (además de lo hecho en código): ni mano de base ni se quitan de la capa de arriba. */
const OWN_HANDS = new Set(CAPTURED_GESTURES.filter((g) => g.fingers).map((g) => g.id));

/**
 * Parkour (world/parkour/moves.ts): qué clip se ve en cada momento de cada movimiento y en qué
 * tiempo. De captura (Universal Animation Library 1 y 2, CC0): subir un borde (climb_up), deslizarse,
 * la voltereta y el salto encogido; hechos en código (people/gestures.ts): colgado, de lado colgado y
 * el equilibrio. `p` es el progreso del movimiento (0..1): el del propio jugador o, para los demás,
 * el que da el reloj con la duración típica (`dur`).
 */
interface PkShot {
  clip: string;
  time: number;
  /** Se reproduce solo (bucle) a este ritmo, en vez de ir al tiempo pedido. */
  rate?: number;
}
const PK_DUR: Record<string, number> = { pk_vault: 0.6, pk_mantle: 0.85, pk_climb: 1.05, pk_roll: 0.8, pk_slideup: 0.35, pk_land: 0.4 };
const CLIMB_UP_S = 0.667;
/** Lo que duran el agarrarse (`pk_grab`) y el tirón de trepar (`pk_pull`, people/gestures.ts). */
const GRAB_S = 0.9;
const PULL_S = 0.44;
const _shot: PkShot = { clip: "idle", time: 0 };
function pkShot(emote: string, p: number, t: number, speed: number): PkShot | null {
  const s = _shot;
  s.rate = undefined;
  switch (emote) {
    case "pk_vault":
      // Las manos en la valla y las rodillas arriba (el principio de subir un borde) y, por encima,
      // encogido como en un salto ágil.
      if (p < 0.55) Object.assign(s, { clip: "climb_up", time: (p / 0.55) * 0.3 });
      else Object.assign(s, { clip: "ninja_loop", time: (p - 0.55) * 1.5 });
      return s;
    case "pk_mantle":
      return Object.assign(s, { clip: "climb_up", time: p * CLIMB_UP_S });
    case "pk_climb":
      // El tirón (los codos se doblan con la IK, el pecho a la pared, una rodilla arriba) y después,
      // encima del borde.
      if (p < 0.42) return Object.assign(s, { clip: "pk_pull", time: (p / 0.42) * PULL_S });
      return Object.assign(s, { clip: "climb_up", time: 0.13 + ((p - 0.42) / 0.58) * (CLIMB_UP_S - 0.13) });
    case "pk_hang":
      // Al agarrarse, lo que traía el salto sigue en las piernas un momento; después, colgado.
      if (t < GRAB_S) return Object.assign(s, { clip: "pk_grab", time: t });
      return Object.assign(s, { clip: "pk_hang", time: t - GRAB_S, rate: 1 });
    case "pk_zip":
      // En la tirolina: colgado, con las piernas sueltas.
      return Object.assign(s, { clip: "pk_hang", time: t, rate: 0.7 });
    case "pk_shimmy_l":
    case "pk_shimmy_r":
      return Object.assign(s, { clip: emote, time: t, rate: 1 });
    case "pk_wallrun_l":
    case "pk_wallrun_r":
      return Object.assign(s, { clip: "sprint", time: t, rate: 1.15 });
    case "pk_wallup":
      return Object.assign(s, { clip: "sprint", time: t, rate: 1.45 });
    case "pk_walljump":
      return Object.assign(s, { clip: "ninja_loop", time: t, rate: 1 });
    case "pk_slide":
      if (t < 0.5) return Object.assign(s, { clip: "slide_start", time: t * 1.66 });
      return Object.assign(s, { clip: "slide_loop", time: t, rate: 1 });
    case "pk_slideup":
      return Object.assign(s, { clip: "slide_exit", time: Math.min(0.5, p * 0.5) });
    case "pk_crouch":
      return speed < 0.3 ? Object.assign(s, { clip: "crouch_idle", time: t, rate: 1 }) : Object.assign(s, { clip: "crouch_walk", time: t, rate: THREE.MathUtils.clamp(speed / 1.2, 0.6, 1.4) });
    case "pk_roll":
      // La voltereta de la captura desde que las manos tocan el suelo.
      return Object.assign(s, { clip: "roll", time: 0.42 + p * 0.98 });
    case "pk_land":
      return Object.assign(s, { clip: "ninja_land", time: Math.min(0.9, p * 0.9) });
  }
  return null;
}

/**
 * Clips con desplazamiento (root motion): quien se mueve es el cuerpo (el parkour lo lleva por la
 * misma curva), así que la cadera se queda donde empieza.
 */
const IN_PLACE = new Set(["climb_up"]);

/** Deslizarse (también en el modo pelea, fuera de Vertical). */
const SLIDE_CLIPS = ["slide_start", "slide_loop", "slide_exit"];
/** Los clips del parkour, para tenerlos antes del primer salto (solo donde hay parkour). */
const PK_CLIPS = ["climb_up", "ninja_loop", "ninja_land", "slide_start", "slide_loop", "slide_exit", "roll", "crouch_idle", "crouch_walk", "pk_grab", "pk_hang", "pk_pull", "pk_shimmy_l", "pk_shimmy_r"];
let pkLoaded = false;
export function preloadParkour() {
  if (pkLoaded) return;
  pkLoaded = true;
  for (const name of PK_CLIPS) void loadVrma(name);
}

/**
 * Dónde va un gesto en curso: en todo el cuerpo, solo arriba (las piernas, andando o de pie) o en
 * ninguna parte (andando, uno que no sigue al andar: se deja de ver).
 */
export function emoteLayer(c: EmoteClip, moving: boolean): "full" | "upper" | null {
  if (c.overlay) return "upper";
  if (!moving || c.planted) return "full";
  return c.upper ? "upper" : null;
}

/** Gestos que siguen al andar (sobre la parte de arriba del cuerpo). */
export const UPPER_EMOTES = new Set(Object.entries(EMOTE_CLIPS).filter(([, c]) => c.upper || c.overlay).map(([n]) => n));

const LOCOMOTION = ["idle", "walk", "jog", "sprint", "jump_loop", "jump_start", "jump_land"] as const;
/** Los de desplazamiento, que van con la fase común (leap.ts). */
const STRIDES = ["walk", "jog", "sprint"] as const;

/** Clips montados aquí a partir de otros: la guardia, el gancho entero y los gestos procedurales. */
const DERIVED: Record<string, () => Promise<VRMAnimation | null>> = {
  guard: async () => {
    const [idle, jab] = await Promise.all([loadVrma("idle"), loadVrma("punch_jab")]);
    return idle && jab ? buildGuard(idle, jab) : null;
  },
};

let loader: GLTFLoader | null = null;
const cache = new Map<string, Promise<VRMAnimation | null>>();

export function loadVrma(name: string): Promise<VRMAnimation | null> {
  let p = cache.get(name);
  if (p) return p;
  const derived = DERIVED[name];
  if (derived) p = derived();
  else if (PROCEDURAL.has(name)) {
    p = Promise.all([loadVrma("idle"), loadVrma("guard"), loadVrma("punch_jab")]).then(([idle, guard, jab]) =>
      idle ? buildGesture(name, { idle, guard, jab }) : null,
    );
  } else {
    loader ??= new GLTFLoader().register((parser) => new VRMAnimationLoaderPlugin(parser));
    p = loader
      .loadAsync(`/anims/${name}.vrma`)
      .then((g) => {
        const a = (g.userData.vrmAnimations as VRMAnimation[] | undefined)?.[0] ?? null;
        if (a && IN_PLACE.has(name)) inPlace(a);
        return a;
      })
      .catch((e) => {
        console.warn("[xenxo] animación no disponible", name, e);
        return null;
      });
  }
  cache.set(name, p);
  return p;
}

/**
 * Un clip que no viene de /anims: el estudio de gestos (panel/GestureStudio.tsx) enseña con un
 * personaje lo que acaba de sacar de un vídeo, tal como iría en el juego. Cada versión, con su nombre
 * (los animadores guardan sus acciones por nombre); `forgetClip` suelta las que ya no se usan.
 */
export function provideClip(name: string, anim: VRMAnimation, def: Omit<EmoteClip, "clip">, ownHands: boolean) {
  cache.set(name, Promise.resolve(anim));
  EMOTE_CLIPS[name] = { clip: name, ...def };
  if (def.upper || def.overlay) UPPER_EMOTES.add(name);
  else UPPER_EMOTES.delete(name);
  if (ownHands) OWN_HANDS.add(name);
  else OWN_HANDS.delete(name);
}
export function forgetClip(name: string) {
  cache.delete(name);
  delete EMOTE_CLIPS[name];
  UPPER_EMOTES.delete(name);
  OWN_HANDS.delete(name);
}

/** Deja la cadera de un clip donde está en su primer fotograma (sin desplazamiento). */
function inPlace(a: VRMAnimation) {
  const tr = a.humanoidTracks.translation.get("hips") as THREE.VectorKeyframeTrack | undefined;
  if (!tr) return;
  const v = tr.values;
  for (let i = 3; i < v.length; i += 3) {
    v[i] = v[0]!;
    v[i + 1] = v[1]!;
    v[i + 2] = v[2]!;
  }
}


/**
 * Peso de cada hueso en la capa de arriba (gestos al andar, guardia al andar, reacciones): la
 * columna a medias, de los hombros para arriba entero; la cadera y las piernas, nada.
 */
const UPPER_MASK: Record<string, number> = {
  spine: 0.45,
  chest: 0.8,
  upperChest: 1,
  neck: 1,
  head: 1,
  leftShoulder: 1,
  rightShoulder: 1,
  leftUpperArm: 1,
  rightUpperArm: 1,
  leftLowerArm: 1,
  rightLowerArm: 1,
  leftHand: 1,
  rightHand: 1,
};
/** La guardia al andar: los brazos enteros y el tronco y la cabeza solo un poco (que ande erguido). */
const GUARD_MASK: Record<string, number> = { ...UPPER_MASK, spine: 0.15, chest: 0.35, upperChest: 0.5, neck: 0.35, head: 0.35 };
const isFinger = (bone: string) => /^(left|right)(Thumb|Index|Middle|Ring|Little)/.test(bone);

/**
 * La mano de base de cada momento (people/hands.ts): los clips de captura traen siempre un puño en
 * los dedos, así que se ponen después del mezclador. Con los puños: la guardia y los golpes; las
 * palmas casi abiertas: al subirse a un borde (se apoyan en él); el resto, relajada (y algo más
 * abierta corriendo a tope). Lo hecho en código (los gestos) trae sus propias manos y manda.
 */
const FIST_CLIPS = new Set(["punch_jab", "punch_cross", "guard"]);
const OPEN_CLIPS = new Set(["climb_up", "roll", "slide_start", "slide_loop", "slide_exit"]);

/** Un gesto encima de la pose (Motion.gesture): su clip, si va una vez, su ritmo, cuánto lleva y su peso. */
interface Gest {
  clip: string | null;
  once: boolean;
  speed: number;
  t: number;
  w: number;
}

/** Una capa de arriba: el clip muestreado a mano sobre los huesos de la máscara. */
interface Layer {
  nodes: THREE.Object3D[];
  weights: number[];
  evals: THREE.Interpolant[];
}

const _q = new THREE.Quaternion();
const _Z = new THREE.Vector3(0, 0, 1);

export class VrmAnimator {
  private mixer: THREE.AnimationMixer;
  private actions = new Map<string, THREE.AnimationAction>();
  private clips = new Map<string, THREE.AnimationClip>();
  private layers = new Map<string, Layer>();
  private weights = new Map<string, number>();
  private emoteAction: THREE.AnimationAction | null = null;
  private emoteName: string | null = null;
  private onceDone = false;
  private disposed = false;
  /** Peso de la capa de arriba del gesto y de la guardia (suavizados). */
  private upperW = 0;
  private guardUpperW = 0;
  private wantGuard = false;
  /** Gesto de brazos por encima de la pose (Motion.gesture): el pedido, el que se ve y el que se apaga. */
  private gestName: string | null = null;
  private gest: Gest = { clip: null, once: false, speed: 1, t: 0, w: 0 };
  private gestOut: Gest = { clip: null, once: false, speed: 1, t: 0, w: 0 };
  /** Lo que no es de clip: mirar, encajar golpes, parejas y caídas (people/rig.ts). */
  readonly rig: Rig;
  /** ¿Ya hay al menos el reposo cargado? (si no, el avatar usa su pose de respaldo). */
  ready = false;
  /** Parkour: el movimiento en curso y cuánto lleva (para los demás, el reloj es la única pista). */
  private pkName: string | null = null;
  private pkT = 0;
  /** El salto y el aterrizaje, y la fase común de los pasos (leap.ts). */
  private leap = new Leap();
  private cycle = Math.random();
  private readonly _w: Record<string, number> = {};
  /**
   * Con falda o túnica larga (springs.ts → `cloth`), de pie se juntan un poco los pies (rad que se
   * cierra cada pierna): el reposo de la captura es de piernas abiertas y la prenda se abría como
   * una tienda. Lo pone quien carga el personaje.
   */
  narrow = 0;
  private idleW = 0;
  /** Cuánto lleva la mano derecha a la oreja, con el teléfono (rig.ts → phone). */
  private phoneW = 0;
  /** Cuánto se tocan las palmas en este frame (people/gestures.ts → touchAt), para el esqueleto. */
  private touch = 0;
  /** Hablar con el cuerpo (people/talk.ts): la actuación en curso (o la que se apaga), su peso y sus huesos. */
  private sayRun: SayRun | null = null;
  private sayW = 0;
  private readonly sayOut = newSayFrame();
  private sayB: SayBones | null = null;
  /** Los dedos (nodo normalizado y su giro de ahora, que va hacia la mano de base). */
  private fingers: { node: THREE.Object3D; bone: string; now: THREE.Quaternion }[] | null = null;
  private readonly _dur: Record<string, number> = {};
  /** Un VRM 0.x: sus ejes normalizados van girados media vuelta (people/hands.ts → forVrm0). */
  private readonly v0: boolean;
  /** Lo que hay que enderezar de su mano en reposo (las fundas: people/hands.ts → restFix). */
  private readonly handFix: RestFix[];

  constructor(private vrm: VRM) {
    this.v0 = vrm.meta?.metaVersion === "0";
    this.handFix = restFix(vrm.humanoid, this.v0);
    this.mixer = new THREE.AnimationMixer(vrm.scene);
    this.rig = new Rig(vrm, () => loadVrma("stand_up"));
    this.mixer.addEventListener("finished", (e) => {
      if (e.action === this.emoteAction && !(this.emoteName && EMOTE_CLIPS[this.emoteName]?.hold)) this.onceDone = true;
    });
    for (const name of LOCOMOTION) {
      void this.ensure(name).then((a) => {
        if (name === "idle" && a) this.ready = true;
      });
    }
  }

  private async ensure(name: string): Promise<THREE.AnimationAction | null> {
    const existing = this.actions.get(name);
    if (existing) return existing;
    const anim = await loadVrma(name);
    if (!anim || this.disposed) return null;
    const again = this.actions.get(name);
    if (again) return again;
    const clip = createVRMAnimationClip(anim, this.vrm);
    const action = this.mixer.clipAction(clip);
    action.play();
    action.setEffectiveWeight(0);
    this.actions.set(name, action);
    this.clips.set(name, clip);
    return action;
  }

  /** La capa de arriba de un clip (se monta la primera vez). */
  private layer(name: string): Layer | null {
    let l = this.layers.get(name);
    if (l) return l;
    const clip = this.clips.get(name);
    if (!clip) return null;
    l = { nodes: [], weights: [], evals: [] };
    for (const track of clip.tracks) {
      const dot = track.name.lastIndexOf(".");
      const nodeName = track.name.slice(0, dot);
      if (track.name.slice(dot + 1) !== "quaternion") continue;
      const node = nodeName ? this.vrm.scene.getObjectByName(nodeName) : undefined;
      const bone = this.boneOf(node);
      if (!node || !bone) continue;
      // Los dedos, solo de lo hecho en código y de lo grabado con las manos a la vista (los de la
      // biblioteca de captura son siempre un puño: handBase).
      const w = (name === "guard" ? GUARD_MASK : UPPER_MASK)[bone] ?? (isFinger(bone) && (PROCEDURAL.has(name) || OWN_HANDS.has(name)) ? 1 : 0);
      if (!w) continue;
      l.nodes.push(node);
      l.weights.push(w);
      l.evals.push(interpolant(track));
    }
    this.layers.set(name, l);
    return l;
  }

  private boneNames: Map<THREE.Object3D, string> | null = null;
  private boneOf(node: THREE.Object3D | undefined): string | null {
    if (!node) return null;
    if (!this.boneNames) {
      this.boneNames = new Map();
      const h = this.vrm.humanoid;
      for (const name of Object.keys(h.humanBones)) {
        const n = h.getNormalizedBoneNode(name as never);
        if (n) this.boneNames.set(n, name);
      }
    }
    return this.boneNames.get(node) ?? null;
  }

  /** Pone la capa `name` (en su tiempo `time`) sobre lo que ya hay, con peso `w`. */
  private applyLayer(name: string, time: number, w: number) {
    if (w < 0.001) return;
    const l = this.layer(name);
    if (!l) return;
    for (let i = 0; i < l.nodes.length; i++) {
      const r = l.evals[i]!.evaluate(time) as ArrayLike<number>;
      _q.set(r[0]!, r[1]!, r[2]!, r[3]!);
      l.nodes[i]!.quaternion.slerp(_q, w * l.weights[i]!);
    }
  }

  /**
   * `speed` en m/s (negativa, hacia atrás: el paso va al revés), `airborne` si está en el aire,
   * `emote` el gesto pedido (o null), `fight` si está en modo pelea y `fx` lo que la gente le hace al
   * esqueleto (golpes, parejas, caídas). Los pesos se suavizan para que las transiciones no den saltos.
   * `emoteAt`: el gesto, quieto en ese momento de su clip (s; el estudio de gestos, junto a su vídeo).
   * `say`: lo que está diciendo en el chat (people/talk.ts), encima de todo lo de arriba.
   */
  update(dt: number, speed: number, airborne: boolean, emote: string | null, fight = false, fx?: PersonFx | null, gesture?: string | null, pkP?: number, vy?: number, emoteAt?: number, say?: SayRun | null) {
    const back = speed < 0;
    speed = Math.abs(speed);
    const target: Record<string, number> = {};
    const leap = this.leap;
    leap.step(dt, airborne, vy);
    // Parkour: el equilibrio va encima de andar; lo demás manda sobre todo el cuerpo.
    if (emote === "pk_balance") {
      gesture = gesture ?? "pk_balance";
      emote = null;
    }
    if (emote !== this.pkName) {
      this.pkName = emote?.startsWith("pk_") ? emote : null;
      this.pkT = 0;
    } else this.pkT += dt;
    const shot = this.pkName ? pkShot(this.pkName, pkP ?? Math.min(1, this.pkT / (PK_DUR[this.pkName] ?? 1)), this.pkT, speed) : null;
    if (shot) emote = null;
    const known = emote ? EMOTE_CLIPS[emote] : undefined;

    // La guardia y el deslizarse (people/slide.ts) se cargan al entrar en el modo pelea.
    if (fight && !this.wantGuard) {
      this.wantGuard = true;
      void this.ensure("guard");
      for (const c of SLIDE_CLIPS) void this.ensure(c);
    }

    // Al sentarse en el coche, la pose de conducir ya tiene que estar: si no, mientras carga se pondría de pie.
    if (emote === "car_in") void this.ensure("drive");
    // Gesto: se carga bajo demanda la primera vez.
    if (known && emote !== this.emoteName) {
      this.emoteName = emote;
      this.onceDone = false;
      this.emoteAction = null;
      void this.ensure(known.clip).then((a) => {
        if (!a || this.emoteName !== emote) return;
        a.reset();
        a.setLoop(known.once ? THREE.LoopOnce : THREE.LoopRepeat, Infinity);
        a.clampWhenFinished = true;
        a.timeScale = known.speed ?? 1;
        a.play();
        this.emoteAction = a;
      });
    } else if (!known) {
      this.emoteName = null;
      this.emoteAction = null;
    }

    // Quieto en un momento de su clip: ni avanza ni se acaba.
    if (this.emoteAction && known) {
      if (emoteAt !== undefined) {
        this.emoteAction.timeScale = 0;
        this.emoteAction.time = Math.min(emoteAt, this.emoteAction.getClip().duration);
        this.onceDone = false;
      } else if (this.emoteAction.timeScale === 0) this.emoteAction.timeScale = known.speed ?? 1;
    }
    const moving = speed >= 0.3 || airborne;
    const live = !!(known && this.emoteAction && !this.onceDone);
    const layer = live ? emoteLayer(known!, moving) : null;
    const full = layer === "full";
    const upper = layer === "upper";
    const guard = fight && this.actions.has("guard");
    const pkAction = shot ? this.actions.get(shot.clip) : undefined;
    if (shot && !pkAction) void this.ensure(shot.clip);
    if (pkAction) {
      target[shot!.clip] = 1;
    } else if (full) {
      target[known!.clip] = 1;
    } else if (leap.air && this.actions.has("jump_loop")) {
      // En el aire: el impulso (si ha saltado) y el vuelo.
      const st = this.actions.has("jump_start") ? leap.startW() : 0;
      target.jump_start = st;
      target.jump_loop = 1 - st;
    } else {
      const s = speed;
      const walk = THREE.MathUtils.smoothstep(s, 0.12, 0.7);
      const jog = THREE.MathUtils.smoothstep(s, 1.9, 3.0);
      const sprint = THREE.MathUtils.smoothstep(s, 4.0, 5.4);
      // Al aterrizar, se agacha encima de lo que haga (más o menos, según lo fuerte que llegue).
      const land = this.actions.has("jump_land") ? leap.landW(s) : 0;
      const rest = 1 - land;
      // Parado en el modo pelea, la guardia en vez del reposo.
      target[guard ? "guard" : "idle"] = (1 - walk) * rest;
      target.walk = walk * (1 - jog) * rest;
      target.jog = jog * (1 - sprint) * rest;
      target.sprint = sprint * rest;
      target.jump_land = land;
      // Sin el clip aún: su peso pasa al anterior disponible.
      for (const [from, to] of [["sprint", "jog"], ["jog", "walk"], ["walk", "idle"]] as const) {
        if (!this.actions.has(from) && target[from]) {
          target[to] = (target[to] ?? 0) + target[from]!;
          target[from] = 0;
        }
      }
    }

    // Suavizado y normalización de pesos (más rápido al entrar en un golpe o una reacción, y en el parkour).
    const fade = pkAction ? 0.09 : live ? (known!.fade ?? 0.15) : leap.sharp ? 0.05 : leap.air || leap.land > 0 ? 0.08 : 0.15;
    const k = Math.min(1, dt / fade);
    let sum = 0;
    for (const [name] of this.actions) {
      const w = (this.weights.get(name) ?? 0) + ((target[name] ?? 0) - (this.weights.get(name) ?? 0)) * k;
      this.weights.set(name, w);
      sum += w;
    }
    this.idleW = 0;
    for (const [name, action] of this.actions) {
      const w = sum > 0.001 ? this.weights.get(name)! / sum : name === "idle" ? 1 : 0;
      action.setEffectiveWeight(w);
      if (name === "idle") this.idleW = w;
    }
    // Andar, trotar y correr, con la misma fase, que avanza con lo que se avanza sobre el suelo (y
    // hacia atrás, retrocede: de cara a alguien, apartándose, pair.ts → pairLeave).
    for (const name of STRIDES) {
      const a = this.actions.get(name);
      this._w[name] = a ? (this.weights.get(name) ?? 0) : 0;
      this._dur[name] = a ? a.getClip().duration : 0;
    }
    this.cycle = (this.cycle + (back ? 1 - cycleStep(dt, speed, this._w, this._dur) : cycleStep(dt, speed, this._w, this._dur))) % 1;
    for (const name of STRIDES) {
      const a = this.actions.get(name);
      if (!a) continue;
      a.timeScale = 0;
      a.time = ((this.cycle + PHASE0[name]!) % 1) * this._dur[name]!;
    }
    // El impulso y el aterrizaje, al tiempo que toca (los lleva leap.ts).
    const js = this.actions.get("jump_start");
    if (js) {
      js.timeScale = 0;
      js.time = Math.min(js.getClip().duration, leap.startTime());
    }
    const jl = this.actions.get("jump_land");
    if (jl) {
      jl.timeScale = 0;
      jl.time = Math.min(jl.getClip().duration, leap.landTime());
    }
    // El parkour va al tiempo que toca (los guionados) o a su ritmo (los bucles).
    if (pkAction && shot) {
      if (shot.rate !== undefined) pkAction.timeScale = shot.rate;
      else {
        pkAction.time = shot.time;
        pkAction.timeScale = 0;
      }
    }
    this.mixer.update(dt);
    if (this.narrow > 0 && this.idleW > 0.01) this.narrowStance(this.narrow * this.idleW);
    this.handBase(dt, guard || (pkAction ? FIST_CLIPS.has(shot!.clip) : !!(live && known && FIST_CLIPS.has(known.clip))) ? "fist" : pkAction && OPEN_CLIPS.has(shot!.clip) ? "open" : "relaxed", speed, onPhone(emote, gesture) ? "hold" : null);

    // Capas de arriba: los puños en guardia al andar y el gesto que sigue al moverse.
    this.guardUpperW += ((guard && moving && !full && !pkAction ? 0.9 : 0) - this.guardUpperW) * Math.min(1, dt / 0.15);
    const g = this.actions.get("guard");
    if (g) this.applyLayer("guard", g.time, this.guardUpperW);
    this.upperW += ((upper ? 1 : 0) - this.upperW) * Math.min(1, dt / (upper ? fade : 0.15));
    if (this.emoteAction && known) this.applyLayer(known.clip, this.emoteAction.time, this.upperW);
    this.touch = 0;
    this.applyGesture(dt, gesture ?? null);
    // Lo que se tocan las palmas (aplaudir): el esqueleto las junta a la medida de este avatar.
    if (this.emoteAction && known && PROCEDURAL.has(known.clip)) {
      const w = full ? this.emoteAction.getEffectiveWeight() : this.upperW;
      this.touch = Math.max(this.touch, touchAt(known.clip, this.emoteAction.time) * w);
    }
    this.rig.touch = this.touch;
    // Lo que dice en el chat, con los brazos, las manos, los hombros y la cabeza (people/talk.ts).
    this.applySay(dt, say ?? null, speed);
    // Con el teléfono, la mano a la oreja (rig.ts → phone), entrando y saliendo con el gesto.
    this.phoneW += ((onPhone(emote, gesture) ? 1 : 0) - this.phoneW) * Math.min(1, dt / 0.3);
    this.rig.phone = this.phoneW < 0.005 ? 0 : this.phoneW;

    this.rig.apply(dt, fx ?? null);
    // Al final, lo que endereza la mano en reposo de este modelo (si hace falta): debajo de cualquier
    // pose (la de los clips, la mano de base o la de un gesto). El mezclador escribe los dedos en cada
    // frame, así que no se acumula.
    for (const f of this.handFix) f.node.quaternion.premultiply(f.pre).multiply(f.post);
  }

  /** Los pies algo más juntos (de pie con falda larga): cada muslo hacia dentro y el pie, plano. */
  private narrowStance(a: number) {
    const h = this.vrm.humanoid;
    if (this.v0) a = -a;
    for (const [leg, foot, sign] of [["leftUpperLeg", "leftFoot", -1], ["rightUpperLeg", "rightFoot", 1]] as const) {
      const l = h.getNormalizedBoneNode(leg), f = h.getNormalizedBoneNode(foot);
      if (!l || !f) continue;
      l.quaternion.premultiply(_q.setFromAxisAngle(_Z, sign * a));
      f.quaternion.premultiply(_q.setFromAxisAngle(_Z, -sign * a));
    }
  }

  /**
   * La mano de base (people/hands.ts) sobre lo que ha dejado el mezclador, menos lo que pesen en él
   * los gestos hechos en código (traen sus manos). Pasa de una forma a otra en una décima.
   */
  /** La forma de las manos de base (y, si se dice, otra para la derecha: con el teléfono, people/phone.ts). */
  private handBase(dt: number, shape: BaseHand, speed: number, right: BaseHand | null = null) {
    if (!this.fingers) {
      this.fingers = [];
      for (const bone of ALL_FINGER_BONES) {
        const node = this.vrm.humanoid.getNormalizedBoneNode(bone as never);
        if (node) this.fingers.push({ node, bone, now: handTable("relaxed", this.v0).get(bone)!.clone() });
      }
    }
    let made = 0;
    for (const [name, a] of this.actions) if (PROCEDURAL.has(name) || OWN_HANDS.has(name)) made += a.getEffectiveWeight();
    const w = 1 - Math.min(1, made);
    const k = Math.min(1, dt / 0.1);
    const t = handTable(shape, this.v0), tr = right ? handTable(right, this.v0) : t;
    // Corriendo a tope, la mano se suelta (algo más abierta).
    const loose = shape === "relaxed" ? THREE.MathUtils.smoothstep(speed, 4, 6) * 0.5 : 0;
    const open = handTable("open", this.v0);
    for (const f of this.fingers) {
      const own = right !== null && f.bone.startsWith("right");
      _q.copy((own ? tr : t).get(f.bone)!);
      if (loose > 0 && !own) _q.slerp(open.get(f.bone)!, loose);
      f.now.slerp(_q, k);
      if (w > 0.001) f.node.quaternion.slerp(f.now, w);
    }
  }

  /**
   * Un gesto de brazos encima de lo que haya (sentado, jugando, charlando): la capa de arriba de su
   * clip, con su propio tiempo. Los que van una vez se apagan al acabar; al cambiar de gesto (o
   * quitarlo), el anterior se apaga poco a poco mientras entra el nuevo (sin saltos).
   */
  private applyGesture(dt: number, gesture: string | null) {
    const k = Math.min(1, dt / 0.18);
    if (gesture !== this.gestName) {
      this.gestName = gesture;
      const def = gesture ? EMOTE_CLIPS[gesture] : undefined;
      if (def) {
        // El que había pasa a apagarse (si había uno a la vista).
        if (this.gest.clip && this.gest.w > 0.02) Object.assign(this.gestOut, this.gest);
        this.gest.clip = def.clip;
        this.gest.once = !!def.once;
        this.gest.speed = def.speed ?? 1;
        this.gest.t = 0;
        this.gest.w = 0;
        void this.ensure(def.clip);
      }
    }
    this.gestFrame(this.gestOut, dt, 0, k);
    this.gestFrame(this.gest, dt, this.gestName ? 1 : 0, k);
  }

  private gestFrame(g: Gest, dt: number, on: number, k: number) {
    if (!g.clip) return;
    const clip = this.clips.get(g.clip);
    if (!clip) return;
    g.t += dt * g.speed;
    const want = on && (!g.once || g.t < clip.duration - 0.15) ? 1 : 0;
    g.w += (want - g.w) * k;
    if (g.w < 0.001 && !want) {
      g.clip = null;
      return;
    }
    const time = g.once ? Math.min(g.t, clip.duration) : g.t % clip.duration;
    this.applyLayer(g.clip, time, g.w);
    this.touch = Math.max(this.touch, touchAt(g.clip, time) * g.w);
  }

  /**
   * Hablar con el cuerpo (people/talk.ts): encima de lo que haya dejado todo lo anterior, la actuación
   * de este momento con su peso (people/talk-pose.ts). Al acabar o cortarse, se apaga poco a poco.
   */
  private applySay(dt: number, run: SayRun | null, speed: number) {
    if (run) this.sayRun = run;
    this.sayW += ((run ? 1 : 0) - this.sayW) * Math.min(1, dt / (run ? 0.12 : 0.3));
    const r = this.sayRun;
    if (!r) return;
    if (this.sayW < 0.002) {
      if (!run) this.sayRun = null;
      return;
    }
    const f = sampleSay(r, this.sayOut);
    const b = (this.sayB ??= sayBones(this.vrm));
    // Corriendo, los brazos se van soltando (nadie gesticula a la carrera); las manos, fuera de su tronco.
    poseSay(b, f, this.sayW, 1 - THREE.MathUtils.smoothstep(speed, 2.6, 4.2), this.v0, dt, this.rig.trunk);
  }

  dispose() {
    this.disposed = true;
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.vrm.scene);
  }
}
