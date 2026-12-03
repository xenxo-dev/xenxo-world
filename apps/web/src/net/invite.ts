/**
 * «Invitar a alguien» («Quién está aquí»): un enlace que trae a otra persona adonde estás, sin
 * guardar nada de nadie. Lleva al sitio de «Qué hacer aquí» más cercano (se sabe que tienen suelo y
 * están libres: test:guide) o, lejos de todos, a la entrada del lugar. Lleva la etiqueta `?v=invita`:
 * así las visitas que llegan por una invitación se cuentan aparte (sumadas y sin saber quién:
 * net/campaign.ts).
 *
 * Sin React ni Three.js.
 */
import { PLACES } from "@xenxo/protocol";
import { placeLink } from "../routes";
import { districtIdOfChunk, spotIds, spotOf } from "../world/guide";

/** La etiqueta de las visitas que llegan por una invitación. */
export const INVITE_TAG = "invita";
/** Más lejos que esto de cualquier sitio de la guía, el enlace lleva a la entrada del lugar (m). */
export const INVITE_NEAR_M = 70;

/** El sitio de la guía más cercano a (x, z) en un distrito, si está a menos de INVITE_NEAR_M. */
export function nearestSpot(district: string, x: number, z: number): string | null {
  let best: string | null = null;
  let bestD = INVITE_NEAR_M;
  for (const id of spotIds(district)) {
    const s = spotOf(district, id);
    if (!s) continue;
    const d = Math.hypot(s.p[0] - x, s.p[2] - z);
    if (d < bestD) {
      best = id;
      bestD = d;
    }
  }
  return best;
}

/**
 * El enlace para invitar a alguien a donde estoy: `chunk` es el lugar y (x, z) dónde estoy en él.
 * `community` da el id de un distrito de la comunidad por su chunk. null: aquí no se invita (el nexo
 * se recorre a solas).
 */
export function inviteLink(chunk: string, x: number, z: number, lang: string, community?: (chunk: string) => string | null): string | null {
  if (chunk === PLACES.nexo) return null;
  let url: string | null = null;
  if (chunk === PLACES.plaza) url = placeLink("plaza", null, lang);
  else {
    const district = districtIdOfChunk(chunk);
    if (district) url = placeLink(district, nearestSpot(district, x, z), lang);
    else {
      const id = community?.(chunk);
      if (id) url = placeLink(id, null, lang);
    }
  }
  return url && `${url}?v=${INVITE_TAG}`;
}
