/**
 * Amigos (§11; en el servidor, friends.ts): la lista con dónde está cada uno, las peticiones y si
 * oculto a mis amigos dónde estoy. Se pide al abrir «Quién está aquí» con cuenta, nunca sola. Lo que
 * cambia quién tiene amigos o si lo oculta trae una sesión nueva, que se guarda sin reconectar: con
 * ella (`fr`), el Worker apunta en qué lugar entro.
 *
 * Las peticiones recibidas también llegan con la sesión (`friends_in`, en la que se pide al abrir
 * la web): así se ve que hay alguna sin pedir nada más.
 */
import { useSyncExternalStore } from "react";
import { adoptQuietly, ApiError, authedApi, currentUser, refreshSession, type User } from "./account";

export interface Friend {
  player_no: number | null;
  name: string;
  since: number;
  /** Dónde entró por última vez, si lo enseña y fue hace menos de media hora. */
  place: { chunk_id: string; ts: number } | null;
}
export interface FriendRequest {
  player_no: number | null;
  /** De quien me la ha hecho; en las que hago yo, null hasta que acepte. */
  name: string | null;
  ts: number;
}
export interface FriendsView {
  friends: Friend[];
  incoming: FriendRequest[];
  outgoing: FriendRequest[];
  hidden: boolean;
}

type Session = { token: string; user: User; principal: { exp: number } };

let view: FriendsView | null = null;
let busy = false;
let error: string | null = null;
let version = 0;
const listeners = new Set<() => void>();
const bump = () => {
  version++;
  for (const l of listeners) l();
};

/** Lo que dice el servidor de un error, en una clave de los textos (`friends.error.*`). */
function codeOf(e: unknown): string {
  return e instanceof ApiError ? e.code : "network";
}

async function act(run: () => Promise<Session & { state?: "friends" | "pending" }>): Promise<"friends" | "pending" | null> {
  busy = true;
  error = null;
  bump();
  try {
    const r = await run();
    adoptQuietly(r);
    await friends.load();
    return r.state ?? null;
  } catch (e) {
    error = codeOf(e);
    return null;
  } finally {
    busy = false;
    bump();
  }
}

export const friends = {
  get view() {
    return view;
  },
  get busy() {
    return busy;
  },
  /** El último error (clave de `friends.error.*`), o null. */
  get error() {
    return error;
  },
  /** Peticiones recibidas sin contestar: de la lista, si se ha pedido; si no, de la sesión. */
  get waiting(): number {
    return view ? view.incoming.length : currentUser()?.friends_in ?? 0;
  },
  /** ¿Es amigo (o le he pedido amistad) quien tiene ese número? */
  relation(no: number | null | undefined): "friend" | "asked" | "asks" | null {
    if (no == null || !view) return null;
    if (view.friends.some((f) => f.player_no === no)) return "friend";
    if (view.outgoing.some((f) => f.player_no === no)) return "asked";
    if (view.incoming.some((f) => f.player_no === no)) return "asks";
    return null;
  },
  async load() {
    if (!currentUser()) {
      view = null;
      return bump();
    }
    try {
      view = await authedApi<FriendsView>("GET", "/me/friends");
      error = null;
      // Alguien ha aceptado (o quitado) desde la última sesión: la nueva lleva `fr` como toca.
      const u = currentUser();
      if (u && ((u.friends_n ?? 0) > 0) !== view.friends.length > 0) void refreshSession();
    } catch (e) {
      error = codeOf(e);
    }
    bump();
  },
  request: (no: number) => act(() => authedApi("POST", "/me/friends", { player_no: no })),
  accept: (no: number) => act(() => authedApi("POST", `/me/friends/${no}/accept`)),
  decline: (no: number) => act(() => authedApi("POST", `/me/friends/${no}/decline`)),
  /** Dejar de ser amigos o retirar una petición hecha. */
  remove: (no: number) => act(() => authedApi("DELETE", `/me/friends/${no}`)),
  setHidden: (hidden: boolean) => act(() => authedApi("PUT", "/me/friends/presence", { hidden })),
  clearError() {
    error = null;
    bump();
  },
};

export function useFriends() {
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => version,
  );
  return friends;
}
