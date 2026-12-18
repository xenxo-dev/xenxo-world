/**
 * Las fundas low-poly (los personajes de «El Bloque») como un código corto: la receta entera cabe en
 * 36 bytes (48 caracteres) y viaja con la sesión (`HELLO.avatar_lp`, `Peer.avatar_lp`, §7 «Fundas
 * low-poly»). Así cualquiera, también quien entra sin cuenta, puede llevar una sin subir nada: cada
 * cliente la monta igual a partir del código (en la web, `fundas/lowpoly/`).
 *
 *   lp1.<48 caracteres base64url>
 *
 * Bytes, en orden: el cuerpo (alto, ancho, tripa, cara, nariz; de −1 a 1 con dos decimales, +1 y ×100:
 * 0…200), la piel (RGB), la cara, el pelo, el color del pelo (RGB), bigote y perilla (bits 0 y 1),
 * las gafas, los pendientes, la prenda de arriba, la de abajo y los seis colores de la ropa (RGB cada
 * uno: arriba, su detalle, abajo, zapatos, piernas y corbata).
 *
 * Las listas van en el orden del código: lo nuevo, siempre al final (cambiar el orden cambiaría lo
 * que lleva puesto la gente). Un valor nuevo necesita que lo sepan dibujar los clientes antes de
 * que alguien lo lleve.
 *
 * Este archivo no importa nada del resto del protocolo.
 */

export const LP_FACE_CODES = ["neutral", "happy", "cheeky", "proud", "angry", "surprised", "doubt", "fedup", "worried"] as const;
export const LP_HAIR_CODES = ["spiky", "slick", "bun", "curlers", "buzz", "bald", "bob", "ponytail"] as const;
export const LP_GLASSES_CODES = ["none", "round", "sun", "onhead"] as const;
export const LP_EARRING_CODES = ["none", "pearls", "hoops"] as const;
export const LP_TOP_CODES = ["tee", "polo", "suit", "cardigan", "housecoat"] as const;
export const LP_BOTTOM_CODES = ["pants", "shorts", "skirt"] as const;
export const LP_BODY_KEYS = ["height", "width", "belly", "face", "nose"] as const;
export const LP_COLOR_KEYS = ["top", "top2", "bottom", "shoes", "legs", "tie"] as const;

export type LpFaceCode = (typeof LP_FACE_CODES)[number];
export type LpHairCode = (typeof LP_HAIR_CODES)[number];
export type LpGlassesCode = (typeof LP_GLASSES_CODES)[number];
export type LpEarringCode = (typeof LP_EARRING_CODES)[number];
export type LpTopCode = (typeof LP_TOP_CODES)[number];
export type LpBottomCode = (typeof LP_BOTTOM_CODES)[number];
export type LpBodyCodeKey = (typeof LP_BODY_KEYS)[number];
export type LpColorCodeKey = (typeof LP_COLOR_KEYS)[number];

/** Lo que dice un código: la receta sin nada más (sin versión ni estilo, que los pone quien la monta). */
export interface LpLook {
  /** De −1 a 1, con dos decimales; lo que falta es 0 (el término medio). */
  body: Partial<Record<LpBodyCodeKey, number>>;
  /** `#rrggbb`, en minúsculas. */
  skin: string;
  face: LpFaceCode;
  hair: LpHairCode;
  hairColor: string;
  mustache: boolean;
  goatee: boolean;
  glasses: LpGlassesCode;
  earrings: LpEarringCode;
  top: LpTopCode;
  bottom: LpBottomCode;
  colors: Record<LpColorCodeKey, string>;
}

const BYTES = 36;
const PREFIX = "lp1.";
export const LP_CODE_RE = /^lp1\.[A-Za-z0-9_-]{48}$/;

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

function toB64(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i += 3) {
    const n = (b[i]! << 16) | (b[i + 1]! << 8) | b[i + 2]!;
    s += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + B64[(n >> 6) & 63]! + B64[n & 63]!;
  }
  return s;
}

function fromB64(s: string): Uint8Array | null {
  const out = new Uint8Array((s.length / 4) * 3);
  for (let i = 0, o = 0; i < s.length; i += 4, o += 3) {
    let n = 0;
    for (let j = 0; j < 4; j++) {
      const v = B64.indexOf(s[i + j]!);
      if (v < 0) return null;
      n = (n << 6) | v;
    }
    out[o] = (n >> 16) & 255;
    out[o + 1] = (n >> 8) & 255;
    out[o + 2] = n & 255;
  }
  return out;
}

function rgb(hex: string, at: number, out: Uint8Array) {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) throw new Error(`color no válido: ${hex}`);
  for (let i = 0; i < 3; i++) out[at + i] = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16);
}

function hex(b: Uint8Array, at: number): string {
  let s = "#";
  for (let i = 0; i < 3; i++) s += b[at + i]!.toString(16).padStart(2, "0");
  return s;
}

function index<T extends string>(list: readonly T[], v: T, what: string): number {
  const i = list.indexOf(v);
  if (i < 0) throw new Error(`${what} no válido: ${v}`);
  return i;
}

/** El código de una receta (ya limpia: con valores que existen; si no, lanza un error). */
export function encodeLp(l: LpLook): string {
  const b = new Uint8Array(BYTES);
  LP_BODY_KEYS.forEach((k, i) => {
    const v = l.body[k];
    const x = typeof v === "number" && Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0;
    b[i] = Math.round(x * 100) + 100;
  });
  rgb(l.skin, 5, b);
  b[8] = index(LP_FACE_CODES, l.face, "cara");
  b[9] = index(LP_HAIR_CODES, l.hair, "pelo");
  rgb(l.hairColor, 10, b);
  b[13] = (l.mustache ? 1 : 0) | (l.goatee ? 2 : 0);
  b[14] = index(LP_GLASSES_CODES, l.glasses, "gafas");
  b[15] = index(LP_EARRING_CODES, l.earrings, "pendientes");
  b[16] = index(LP_TOP_CODES, l.top, "prenda de arriba");
  b[17] = index(LP_BOTTOM_CODES, l.bottom, "prenda de abajo");
  LP_COLOR_KEYS.forEach((k, i) => rgb(l.colors[k], 18 + i * 3, b));
  return PREFIX + toB64(b);
}

/** La receta de un código, o `null` si no lo es (o trae un valor que no existe). */
export function decodeLp(code: string): LpLook | null {
  if (typeof code !== "string" || !LP_CODE_RE.test(code)) return null;
  const b = fromB64(code.slice(PREFIX.length));
  if (!b || b.length !== BYTES) return null;
  const body: LpLook["body"] = {};
  for (let i = 0; i < LP_BODY_KEYS.length; i++) {
    if (b[i]! > 200) return null;
    body[LP_BODY_KEYS[i]!] = (b[i]! - 100) / 100;
  }
  const pick = <T extends string>(list: readonly T[], i: number): T | null => (i < list.length ? list[i]! : null);
  const face = pick(LP_FACE_CODES, b[8]!);
  const hair = pick(LP_HAIR_CODES, b[9]!);
  const glasses = pick(LP_GLASSES_CODES, b[14]!);
  const earrings = pick(LP_EARRING_CODES, b[15]!);
  const top = pick(LP_TOP_CODES, b[16]!);
  const bottom = pick(LP_BOTTOM_CODES, b[17]!);
  if (!face || !hair || !glasses || !earrings || !top || !bottom || b[13]! > 3) return null;
  const colors = {} as LpLook["colors"];
  LP_COLOR_KEYS.forEach((k, i) => (colors[k] = hex(b, 18 + i * 3)));
  return {
    body,
    skin: hex(b, 5),
    face,
    hair,
    hairColor: hex(b, 10),
    mustache: (b[13]! & 1) !== 0,
    goatee: (b[13]! & 2) !== 0,
    glasses,
    earrings,
    top,
    bottom,
    colors,
  };
}
