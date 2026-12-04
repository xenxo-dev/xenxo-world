/**
 * El reproductor de la música del grupo cerrado (music.ts del servidor): la app de música incrustada
 * dentro de xenxo. Solo para quien está en el grupo (`User.music_url`). Una vez abierta sigue sonando
 * aunque se esconda, se cambie de lugar o se vuelva al panel: solo se para al cerrarla.
 *
 * Sin React ni nada del mundo: el estado y quién lo escucha.
 */
export interface MusicState {
  /** El reproductor está montado (la app incrustada, sonando o no). */
  on: boolean;
  /** Y se ve (si no, sigue montado y sonando, pero escondido). */
  shown: boolean;
}

let state: MusicState = { on: false, shown: false };
const listeners = new Set<() => void>();

function set(next: MusicState): void {
  if (next.on === state.on && next.shown === state.shown) return;
  state = next;
  for (const l of listeners) l();
}

export const music = {
  get: (): MusicState => state,
  subscribe(l: () => void): () => void {
    listeners.add(l);
    return () => listeners.delete(l);
  },
  /** Abre el reproductor (o lo vuelve a enseñar si estaba escondido). */
  open: (): void => set({ on: true, shown: true }),
  /** Lo esconde: la música sigue. */
  hide: (): void => set({ on: state.on, shown: false }),
  /** Enseñar o esconder (el botón de la música). */
  toggle: (): void => set(state.on && state.shown ? { on: true, shown: false } : { on: true, shown: true }),
  /** Lo cierra: la app se desmonta y la música para. */
  close: (): void => set({ on: false, shown: false }),
};
