/**
 * La boca al hablar en el chat: cada palabra, en sus vocales, como en el vídeo
 * (`video_pipeline/shorts/lp2_caras.py`, `bocas_palabra`): a, e, i, o, u; m, b, p y v cierran; las
 * consonantes seguidas, una «i» pequeña. Sale del texto y del plan de `talk.ts` (las mismas horas de
 * cada palabra), así que todos los clientes ven la misma boca, sin red. La mueven las expresiones de
 * VRM que lo traigan (aa, ih, ou, ee, oh): las fundas de «El Bloque» y los VRM con visemas (VRoid…).
 */

export type Viseme = "aa" | "ih" | "ou" | "ee" | "oh";
/** Lo que cierra la boca (m, b, p, v) o un silencio. */
export type Mouth = Viseme | "m";
export const VISEMES: Viseme[] = ["aa", "ih", "ou", "ee", "oh"];

/** Las bocas de una palabra. */
export function mouthsOf(word: string): Mouth[] {
  const out: Mouth[] = [];
  const plain = word.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const VOWEL: Record<string, Viseme> = { a: "aa", e: "ee", i: "ih", y: "ih", o: "oh", u: "ou" };
  for (const ch of plain) {
    const v: Mouth | null = VOWEL[ch] ?? ("mbpv".includes(ch) ? "m" : null);
    if (v) {
      if (out[out.length - 1] !== v) out.push(v);
    } else if ("szfjgxrl".includes(ch) && out.length && out[out.length - 1] !== "ih" && out.length < 8) out.push("ih");
  }
  // Una palabra sin letras de las que se leen (un número, un emoji): la boca se abre algo igual.
  return out.length ? out : ["ee"];
}

/** La boca en el instante `t` (s) de un plan: la de la palabra que suena, o null si no habla. */
export function mouthAt(words: readonly { s: number; e: number; m?: readonly Mouth[] }[], t: number): Mouth | null {
  // Pocas palabras (cabe en el bocadillo): basta con recorrerlas.
  for (const w of words) {
    if (t < w.s) return null;
    if (t < w.e && w.m?.length) {
      const k = Math.min(w.m.length - 1, Math.floor(((t - w.s) / Math.max(1e-3, w.e - w.s)) * w.m.length));
      return w.m[k]!;
    }
  }
  return null;
}
