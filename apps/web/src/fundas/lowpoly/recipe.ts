/**
 * La receta de una funda de «El Bloque»: la de los personajes de «El Bloque» (el reparto «low-poly 2» del
 * pipeline de vídeo, `bench/xen_toon/reparto_lp2.py`: cabeza grande facetada, la cara dibujada,
 * piezas rígidas y ropa con detalle). Viaja dentro del VRM como la de las fundas de MakeHuman
 * (`extras["xenxo:funda"]`), con `style: "lp"` para distinguirla.
 *
 * Los personajes de la serie son puntos de partida (`LP_PRESETS`): sus números son los de `REPARTO`
 * en el pipeline, pasados a −1…1 (tools/lowpoly lee ese archivo sin ejecutarlo).
 */
import {
  decodeLp,
  encodeLp,
  type LpBodyCodeKey,
  type LpBottomCode,
  type LpColorCodeKey,
  type LpEarringCode,
  type LpFaceCode,
  type LpGlassesCode,
  type LpHairCode,
  type LpTopCode,
} from "@xenxo/protocol";
// Solo los personajes: lo demás de reparto.json (las tablas de las caras, las huellas) es para las pruebas.
import { cast as REPARTO } from "./reparto.json";

/*
 * Los valores de cada cosa son los del código de las fundas de «El Bloque» (`packages/protocol`, lowpoly.ts:
 * así viajan en la sesión de un invitado). Las listas de aquí, en el orden en que se enseñan.
 */
export type LpHair = LpHairCode;
export const LP_HAIRS: LpHair[] = ["spiky", "slick", "bun", "curlers", "bob", "ponytail", "buzz", "bald"];
export type LpTop = LpTopCode;
export const LP_TOPS: LpTop[] = ["tee", "polo", "suit", "cardigan", "housecoat"];
export type LpBottom = LpBottomCode;
export const LP_BOTTOMS: LpBottom[] = ["pants", "shorts", "skirt"];
export type LpGlasses = LpGlassesCode;
export const LP_GLASSES: LpGlasses[] = ["none", "round", "sun", "onhead"];
export type LpEarrings = LpEarringCode;
export const LP_EARRINGS: LpEarrings[] = ["none", "pearls", "hoops"];
/** La cara de siempre (la que tiene cuando no parpadea ni habla): las expresiones del pipeline. */
export type LpFace = LpFaceCode;
export const LP_FACES: LpFace[] = ["neutral", "happy", "cheeky", "proud", "angry", "surprised", "doubt", "fedup", "worried"];
/** Los ajustes del cuerpo (−1…1; 0 = el término medio del reparto). */
export type LpBodyKey = LpBodyCodeKey;
export const LP_BODY: LpBodyKey[] = ["height", "width", "belly", "face", "nose"];
/** Los colores que se eligen: la prenda de arriba, su detalle, abajo, los zapatos, las piernas (medias o piel) y la corbata. */
export type LpColor = LpColorCodeKey;
export const LP_COLORS: LpColor[] = ["top", "top2", "bottom", "shoes", "legs", "tie"];

export interface LpRecipe {
  v: 1;
  style: "lp";
  body: Partial<Record<LpBodyKey, number>>;
  skin: string;
  face: LpFace;
  hair: LpHair;
  hairColor: string;
  mustache: boolean;
  goatee: boolean;
  glasses: LpGlasses;
  earrings: LpEarrings;
  top: LpTop;
  bottom: LpBottom;
  colors: Record<LpColor, string>;
}

export const isLp = (r: unknown): r is LpRecipe => !!r && typeof r === "object" && (r as { style?: unknown }).style === "lp";

/** Tonos de piel (los del reparto y más). */
export const LP_SKINS = ["#f6d2bd", "#efbca4", "#eab697", "#e7b6a0", "#deaf93", "#c98f6b", "#a8704d", "#7f5034", "#5c3a26", "#3f281b"];
export const LP_HAIR_COLORS = ["#16110e", "#353035", "#6c523c", "#9a6a3e", "#d8b16e", "#bc693f", "#c5c4d4", "#ececef", "#3a5aa8", "#c04a8a", "#4aa86a"];
export const LP_CLOTH = ["#f4f1ea", "#e7e2d4", "#9a9aa4", "#2a2a2e", "#dd4d4d", "#bc353c", "#a273b1", "#895999", "#50bcbf", "#f9adce", "#6f89b6", "#1e2f55", "#a2845d", "#866f55", "#5b8f3a", "#edce3f", "#ff4fd8", "#36d9ff"];

/** Del valor del reparto (alto 1,02…) a −1…1 y al revés: el término medio y cuánto da de sí cada ajuste. */
export const BODY_RANGE: Record<LpBodyKey, { mid: number; span: number }> = {
  height: { mid: 1.0, span: 0.08 },
  width: { mid: 1.0, span: 0.1 },
  belly: { mid: 0.21, span: 0.21 },
  face: { mid: 1.0, span: 0.06 },
  nose: { mid: 1.0, span: 0.25 },
};
export const bodyValue = (r: LpRecipe, k: LpBodyKey) => BODY_RANGE[k].mid + clamp(r.body[k] ?? 0) * BODY_RANGE[k].span;

/** Lo que viene del pipeline (tools/lowpoly → reparto.json): sus personajes, tal cual. */
interface Cast {
  piel: string;
  camisa: string;
  camisa2?: string;
  pantalon: string;
  traje?: string;
  zapato?: string;
  media?: string;
  pelo: string;
  pelo_color: string;
  gafas?: string;
  bigote?: boolean;
  perilla?: boolean;
  alto?: number;
  ancho?: number;
  cara_ancha?: number;
  barriga?: number;
  nariz?: number;
  cuello_polo?: boolean;
  manga_corta?: boolean;
  rebeca?: boolean;
  bata?: boolean;
}
/** Cómo se llama cada cosa en el pipeline. */
const HAIR_OF: Record<string, LpHair> = { corto: "spiky", engominado: "slick", mono: "bun", rulos: "curlers" };
const GLASSES_OF: Record<string, LpGlasses> = { redondas: "round", sol: "sun", en_la_cabeza: "onhead" };
/** La cara de cada uno en la serie (la que más pone, con los ojos abiertos: es la de siempre). */
const FACE_OF: Record<string, LpFace> = { abuela: "fedup", estafador: "cheeky", cunado: "happy", paqui: "angry" };

function fromCast(id: string, c: Cast): LpRecipe {
  const norm = (k: LpBodyKey, v: number | undefined) => {
    const { mid, span } = BODY_RANGE[k];
    return Math.round(clamp(((v ?? mid) - mid) / span) * 100) / 100;
  };
  const top: LpTop = c.bata ? "housecoat" : c.traje ? "suit" : c.rebeca ? "cardigan" : c.cuello_polo ? "polo" : "tee";
  const darker = (h: string) => mix(h, "#000000", 0.28);
  return {
    v: 1,
    style: "lp",
    body: {
      height: norm("height", c.alto),
      width: norm("width", c.ancho),
      belly: norm("belly", c.barriga ?? 0),
      face: norm("face", c.cara_ancha),
      nose: norm("nose", c.nariz),
    },
    skin: c.piel,
    face: FACE_OF[id] ?? "neutral",
    hair: HAIR_OF[c.pelo] ?? "spiky",
    hairColor: c.pelo_color,
    mustache: !!c.bigote,
    goatee: !!c.perilla,
    glasses: GLASSES_OF[c.gafas ?? ""] ?? "none",
    earrings: c.pelo === "mono" ? "pearls" : c.pelo === "rulos" ? "hoops" : "none",
    top,
    bottom: "pants",
    colors: {
      top: top === "suit" ? (c.traje ?? c.camisa) : c.camisa,
      top2: top === "suit" ? c.camisa : (c.camisa2 ?? darker(c.camisa)),
      bottom: c.pantalon,
      shoes: c.zapato ?? "#27272c",
      legs: c.media ?? c.pantalon,
      tie: "#edce3f",
    },
  };
}

/** Los personajes de la serie, en el orden del reparto. */
export const LP_PRESETS: { id: string; recipe: LpRecipe }[] = Object.entries(REPARTO as Record<string, Cast>).map(([id, c]) => ({ id, recipe: fromCast(id, c) }));

export function defaultLp(): LpRecipe {
  return structuredClone(LP_PRESETS.find((p) => p.id === "cunado")?.recipe ?? LP_PRESETS[0]!.recipe);
}

/** Deja la receta dentro de lo que se puede montar (lo que llega de un archivo puede traer cualquier cosa). */
export function cleanLp(r: Partial<LpRecipe> | null | undefined): LpRecipe {
  const d = defaultLp();
  const pick = <T extends string>(v: unknown, list: readonly T[], def: T): T => (list.includes(v as T) ? (v as T) : def);
  const body: LpRecipe["body"] = {};
  for (const k of LP_BODY) {
    const v = r?.body?.[k];
    if (typeof v === "number" && Number.isFinite(v)) body[k] = Math.round(clamp(v) * 100) / 100;
  }
  const colors = { ...d.colors };
  for (const k of LP_COLORS) {
    const h = hex(r?.colors?.[k]);
    if (h) colors[k] = h;
  }
  return {
    v: 1,
    style: "lp",
    body,
    skin: hex(r?.skin) ?? d.skin,
    face: pick(r?.face, LP_FACES, d.face),
    hair: pick(r?.hair, LP_HAIRS, d.hair),
    hairColor: hex(r?.hairColor) ?? d.hairColor,
    mustache: r?.mustache === true,
    goatee: r?.goatee === true,
    glasses: pick(r?.glasses, LP_GLASSES, "none"),
    earrings: pick(r?.earrings, LP_EARRINGS, "none"),
    top: pick(r?.top, LP_TOPS, d.top),
    bottom: pick(r?.bottom, LP_BOTTOMS, "pants"),
    colors,
  };
}

/** El código corto de una receta (lo que viaja en la sesión de un invitado: `HELLO.avatar_lp`). */
export const lpCode = (r: Partial<LpRecipe>): string => encodeLp(cleanLp(r));

/** La receta de un código (o `null` si no lo es). */
export function lpFromCode(code: string | null | undefined): LpRecipe | null {
  const l = code ? decodeLp(code) : null;
  return l ? cleanLp({ v: 1, style: "lp", ...l }) : null;
}

/** Una al azar (con algo de gracia: colores de la paleta y el cuerpo sin pasarse). */
export function randomLp(rand: () => number = Math.random): LpRecipe {
  const one = <T>(a: readonly T[]) => a[Math.floor(rand() * a.length)]!;
  const body: LpRecipe["body"] = {};
  for (const k of LP_BODY) body[k] = Math.round((rand() * 2 - 1) * 80) / 100;
  const top = one(LP_TOPS);
  const hair = one(LP_HAIRS);
  return cleanLp({
    body,
    skin: one(LP_SKINS),
    face: one(LP_FACES),
    hair,
    hairColor: one(LP_HAIR_COLORS),
    mustache: rand() < 0.25,
    goatee: rand() < 0.2,
    glasses: rand() < 0.55 ? "none" : one(LP_GLASSES),
    earrings: rand() < 0.6 ? "none" : one(LP_EARRINGS),
    top,
    bottom: top === "housecoat" ? "pants" : rand() < 0.7 ? "pants" : one(LP_BOTTOMS),
    colors: { top: one(LP_CLOTH), top2: one(LP_CLOTH), bottom: one(LP_CLOTH), shoes: one(LP_CLOTH), legs: one(LP_CLOTH), tie: one(LP_CLOTH) },
  });
}

function clamp(x: number) {
  return Math.max(-1, Math.min(1, Number.isFinite(x) ? x : 0));
}
function hex(s: unknown): string | null {
  return typeof s === "string" && /^#[0-9a-f]{6}$/i.test(s) ? s.toLowerCase() : null;
}
/** Mezcla dos colores (#rrggbb) en sRGB: lo justo para oscurecer un detalle. */
export function mix(a: string, b: string, t: number): string {
  const p = (h: string, i: number) => parseInt(h.slice(1 + i * 2, 3 + i * 2), 16);
  let out = "#";
  for (let i = 0; i < 3; i++) out += Math.round(p(a, i) * (1 - t) + p(b, i) * t).toString(16).padStart(2, "0");
  return out;
}
