/**
 * El color del coche que elige cada cual (Cuenta → «Tu coche»; cars.ts del protocolo). Se guarda en
 * el navegador y viaja en la pose (`car_paint`): el servidor solo deja pasar los de las insignias que
 * tiene la cuenta. Sin elegir, o si eligió uno que ya no puede llevar, el de serie de su número.
 *
 * Sin Three.js ni React (el gancho `useCarPaint` aparte).
 */
import { useSyncExternalStore } from "react";
import { carPaintOf, paintAllowed, paintsFromBadges, paintSeedOf, type CarPaintId } from "@xenxo/protocol";
import { loadPref, savePref } from "../../config";
import { currentUser } from "../../net/account";

let chosen: string | null = loadPref<string | null>("carPaint", null);
let version = 0;
const listeners = new Set<() => void>();

/** Los colores de las insignias que tiene la cuenta (los de serie son de todos). */
export function unlockedPaints(): CarPaintId[] {
  return paintsFromBadges((currentUser()?.badge_ids ?? "").split(",").filter(Boolean));
}

/** El color elegido, si puede llevarlo (si no, null: el de serie). */
export function myPaintId(): CarPaintId | null {
  if (!chosen || !paintAllowed(chosen, unlockedPaints())) return null;
  return chosen as CarPaintId;
}

/** El color con el que se dibuja mi coche: el elegido o el de serie de mi número. */
export function myPaintColor(seed: string): string {
  return carPaintOf(myPaintId())?.color ?? paintSeedOf(seed).color;
}

export function setMyPaint(id: string | null) {
  chosen = id;
  savePref("carPaint", id);
  version++;
  for (const l of listeners) l();
}

/** Vuelve a dibujar cuando cambia el color elegido. */
export function useCarPaint(): number {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => version,
  );
}
