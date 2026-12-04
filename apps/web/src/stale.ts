/**
 * Una pestaña abierta de antes de un despliegue. Los trozos de la versión anterior ya no están en el
 * servidor, que contesta a lo que no tiene con la portada (`not_found_handling =
 * "single-page-application"` en `wrangler.toml`). Así, quien abría algo que se carga aparte (Cuenta,
 * el estudio de fundas o de gestos, el post-proceso, la física del coche…) acababa en «Algo ha
 * fallado».
 *
 * Vite avisa de ese fallo (`vite:preloadError`) y la página se recarga una vez para coger la versión
 * nueva. Como mucho una vez por minuto: si vuelve a fallar enseguida, el fallo es otro y lo enseña
 * `Crash`.
 */
const KEY = "xenxo:stale-reload";
const GAP_MS = 60_000;
let reloading = false;

/** Si la página se está recargando para coger la versión nueva (`Crash` no enseña nada mientras). */
export const reloadingForUpdate = (): boolean => reloading;

/**
 * Decide si recargar ahora: no si ya se hizo hace menos de un minuto. Sin `sessionStorage`, nunca:
 * no habría forma de evitar un bucle.
 */
export function shouldReload(store: Pick<Storage, "getItem" | "setItem"> | null, now: number): boolean {
  if (!store) return false;
  try {
    const last = Number(store.getItem(KEY)) || 0;
    if (now - last >= 0 && now - last < GAP_MS) return false;
    store.setItem(KEY, String(now));
    return true;
  } catch {
    return false;
  }
}

export function watchStaleChunks(): void {
  window.addEventListener("vite:preloadError", () => {
    let store: Storage | null = null;
    try {
      store = window.sessionStorage;
    } catch {
      store = null;
    }
    // La hora de verdad, no `performance.now()`: tiene que valer de una carga a la siguiente.
    if (reloading || !shouldReload(store, Date.now())) return;
    reloading = true;
    location.reload();
  });
}
