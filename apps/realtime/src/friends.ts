/**
 * Amigos (§11): dos cuentas que se han aceptado. Cada una ve de la otra su nombre, su número y, si no
 * lo ha ocultado, en qué lugar entró por última vez (durante PRESENCE_FRESH_MS). Con eso la web
 * ofrece «Ir con», y ya en el lugar `LOCATE` lleva a su lado. Las peticiones se hacen por número de
 * jugador, el que se ve en «Quién está aquí» y en el carné.
 *
 * Lo que se guarda sale en la exportación y se borra con la cuenta:
 * - `friends`: las parejas (`a` < `b`) y desde cuándo;
 * - `friend_requests`: de quién a quién y cuándo. Las rechazadas se guardan FRIEND_DECLINE_MS, para
 *   que no se repitan, y las que nadie contesta caducan a los FRIEND_REQUEST_TTL_MS;
 * - `presence`: el último lugar en el que entró quien tiene amigos y no lo oculta, y cuándo. Lo
 *   apunta el Worker al dar el pase o abrir el WebSocket, con lo que ya hace (`Principal.fr`), y se
 *   borra a las PRESENCE_KEEP_MS.
 *
 * Sin nada de Cloudflare más que el SQL del Directory: se prueba con la conformidad («amigos»).
 */

export const FRIENDS_SCHEMA = `
  CREATE TABLE IF NOT EXISTS friends (a TEXT NOT NULL, b TEXT NOT NULL, since INTEGER NOT NULL, PRIMARY KEY (a, b));
  CREATE INDEX IF NOT EXISTS friends_b ON friends(b);
  CREATE TABLE IF NOT EXISTS friend_requests (
    from_id TEXT NOT NULL, to_id TEXT NOT NULL, ts INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
    PRIMARY KEY (from_id, to_id));
  CREATE INDEX IF NOT EXISTS friend_requests_to ON friend_requests(to_id, status);
  CREATE TABLE IF NOT EXISTS presence (user_id TEXT PRIMARY KEY, chunk_id TEXT NOT NULL, ts INTEGER NOT NULL);
`;

/** Amigos por cuenta, como mucho. */
export const MAX_FRIENDS = 200;
/** Peticiones sin contestar que puede tener hechas una cuenta. */
export const MAX_OUTGOING = 30;
/** Peticiones sin contestar que puede tener recibidas una cuenta (más, y se dice que tiene la bandeja llena). */
export const MAX_INCOMING = 100;
/** Una petición rechazada no se puede repetir hasta pasado esto (ms). */
export const FRIEND_DECLINE_MS = 7 * 86_400_000;
/** Una petición que nadie contesta caduca a los (ms). */
export const FRIEND_REQUEST_TTL_MS = 60 * 86_400_000;
/** Un amigo «está» en un lugar si entró en él hace menos de esto (ms). */
export const PRESENCE_FRESH_MS = 30 * 60_000;
/** Y el último lugar se borra a las (ms). */
export const PRESENCE_KEEP_MS = 86_400_000;

export interface FriendView {
  player_no: number | null;
  name: string;
  since: number;
  /** Dónde entró por última vez, si lo enseña y fue hace menos de PRESENCE_FRESH_MS. */
  place: { chunk_id: string; ts: number } | null;
}
export interface FriendRequestView {
  player_no: number | null;
  /** El nombre de quien me la ha hecho; en las que he hecho yo, null hasta que acepte. */
  name: string | null;
  ts: number;
}
export interface FriendsView {
  friends: FriendView[];
  incoming: FriendRequestView[];
  outgoing: FriendRequestView[];
  /** Si oculto a mis amigos dónde estoy. */
  hidden: boolean;
}

/** Qué ha pasado con una petición: ya sois amigos o queda pendiente. */
export type FriendState = "friends" | "pending";
export type FriendError = "self" | "too_many_friends" | "too_many_requests" | "inbox_full";

const pair = (x: string, y: string): [string, string] => (x < y ? [x, y] : [y, x]);

export class Friends {
  constructor(private readonly sql: SqlStorage) {}

  /** Cuántos amigos tiene una cuenta. */
  count(id: string): number {
    return this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM friends WHERE a = ? OR b = ?", id, id).one().n;
  }

  areFriends(x: string, y: string): boolean {
    const [a, b] = pair(x, y);
    return this.sql.exec("SELECT 1 FROM friends WHERE a = ? AND b = ?", a, b).toArray().length > 0;
  }

  /** Lo que ve una cuenta: sus amigos (con dónde están), lo que le han pedido y lo que ha pedido. */
  view(id: string, now: number): FriendsView {
    const friends = this.sql
      .exec<{ other: string; since: number; player_no: number | null; name: string; hidden: number; chunk_id: string | null; ts: number | null }>(
        `SELECT f.other, f.since, u.player_no, u.display_name AS name, u.presence_hidden AS hidden, p.chunk_id, p.ts
         FROM (SELECT b AS other, since FROM friends WHERE a = ? UNION ALL SELECT a AS other, since FROM friends WHERE b = ?) f
         JOIN users u ON u.id = f.other LEFT JOIN presence p ON p.user_id = f.other
         ORDER BY u.display_name COLLATE NOCASE`,
        id, id,
      )
      .toArray()
      .map((r) => ({
        player_no: r.player_no,
        name: r.name,
        since: r.since,
        place: !r.hidden && r.chunk_id && r.ts !== null && now - r.ts < PRESENCE_FRESH_MS ? { chunk_id: r.chunk_id, ts: r.ts } : null,
      }));
    // Las que he hecho van sin el nombre de la otra cuenta: pedir por número no sirve para sacar nombres.
    const requests = (where: string, other: string, named: boolean) =>
      this.sql
        .exec<{ player_no: number | null; name: string | null; ts: number }>(
          `SELECT u.player_no, ${named ? "u.display_name" : "NULL"} AS name, r.ts FROM friend_requests r JOIN users u ON u.id = r.${other}
           WHERE r.${where} = ? AND r.status = 'pending' AND r.ts > ? ORDER BY r.ts DESC`,
          id, now - FRIEND_REQUEST_TTL_MS,
        )
        .toArray()
        .map((r): FriendRequestView => ({ player_no: r.player_no, name: r.name, ts: r.ts }));
    const hidden = this.sql.exec<{ h: number }>("SELECT presence_hidden AS h FROM users WHERE id = ?", id).toArray()[0]?.h === 1;
    return { friends, incoming: requests("to_id", "from_id", true), outgoing: requests("from_id", "to_id", false), hidden };
  }

  /**
   * Pedir amistad a otra cuenta. Si ella ya me la había pedido, somos amigos al momento. Si me la
   * rechazó hace poco, queda «pendiente» sin volver a molestarla (no se le dice a nadie que se rechazó).
   */
  request(id: string, to: string, now: number): FriendState | FriendError {
    if (id === to) return "self";
    if (this.areFriends(id, to)) return "friends";
    const theirs = this.sql.exec<{ status: string; ts: number }>("SELECT status, ts FROM friend_requests WHERE from_id = ? AND to_id = ?", to, id).toArray()[0];
    if (theirs?.status === "pending" && now - theirs.ts < FRIEND_REQUEST_TTL_MS) return this.befriend(id, to, now);
    const mine = this.sql.exec<{ status: string; ts: number }>("SELECT status, ts FROM friend_requests WHERE from_id = ? AND to_id = ?", id, to).toArray()[0];
    if (mine && mine.status === "pending" && now - mine.ts < FRIEND_REQUEST_TTL_MS) return "pending";
    if (mine && mine.status === "declined" && now - mine.ts < FRIEND_DECLINE_MS) return "pending";
    if (this.count(id) >= MAX_FRIENDS) return "too_many_friends";
    const out = this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM friend_requests WHERE from_id = ? AND status = 'pending' AND ts > ?", id, now - FRIEND_REQUEST_TTL_MS).one().n;
    if (out >= MAX_OUTGOING) return "too_many_requests";
    const inbox = this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM friend_requests WHERE to_id = ? AND status = 'pending' AND ts > ?", to, now - FRIEND_REQUEST_TTL_MS).one().n;
    if (inbox >= MAX_INCOMING) return "inbox_full";
    this.sql.exec("INSERT OR REPLACE INTO friend_requests (from_id, to_id, ts, status) VALUES (?, ?, ?, 'pending')", id, to, now);
    return "pending";
  }

  /** Contestar a una petición que me han hecho. false: no había ninguna pendiente de esa cuenta. */
  answer(id: string, from: string, accept: boolean, now: number): boolean | FriendError {
    const r = this.sql.exec<{ ts: number }>("SELECT ts FROM friend_requests WHERE from_id = ? AND to_id = ? AND status = 'pending'", from, id).toArray()[0];
    if (!r || now - r.ts >= FRIEND_REQUEST_TTL_MS) return false;
    if (!accept) {
      this.sql.exec("UPDATE friend_requests SET status = 'declined', ts = ? WHERE from_id = ? AND to_id = ?", now, from, id);
      return true;
    }
    if (this.count(id) >= MAX_FRIENDS || this.count(from) >= MAX_FRIENDS) return "too_many_friends";
    this.befriend(id, from, now);
    return true;
  }

  private befriend(x: string, y: string, now: number): FriendState {
    const [a, b] = pair(x, y);
    this.sql.exec("INSERT OR IGNORE INTO friends (a, b, since) VALUES (?, ?, ?)", a, b, now);
    this.sql.exec("DELETE FROM friend_requests WHERE (from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?)", x, y, y, x);
    return "friends";
  }

  /** Dejar de ser amigos o retirar mi petición. false: no había nada. */
  remove(id: string, other: string): boolean {
    const [a, b] = pair(id, other);
    const n = this.sql.exec("DELETE FROM friends WHERE a = ? AND b = ?", a, b).rowsWritten;
    const r = this.sql.exec("DELETE FROM friend_requests WHERE from_id = ? AND to_id = ? AND status = 'pending'", id, other).rowsWritten;
    return n + r > 0;
  }

  /** Ocultar (o volver a enseñar) a mis amigos dónde estoy. Ocultarlo borra el último lugar. */
  setHidden(id: string, hidden: boolean) {
    this.sql.exec("UPDATE users SET presence_hidden = ? WHERE id = ?", hidden ? 1 : 0, id);
    if (hidden) this.sql.exec("DELETE FROM presence WHERE user_id = ?", id);
  }

  /** Ha entrado en un lugar: solo se apunta si tiene amigos y no lo oculta. */
  seen(id: string, chunkId: string, now: number) {
    const u = this.sql.exec<{ h: number }>("SELECT presence_hidden AS h FROM users WHERE id = ?", id).toArray()[0];
    if (!u || u.h === 1 || this.count(id) === 0) return;
    this.sql.exec("INSERT OR REPLACE INTO presence (user_id, chunk_id, ts) VALUES (?, ?, ?)", id, chunkId, now);
  }

  /** Para la exportación de sus datos. */
  exportOf(id: string) {
    const v = this.view(id, Date.now());
    const declined = this.sql
      .exec<{ player_no: number | null; ts: number }>(
        "SELECT u.player_no, r.ts FROM friend_requests r JOIN users u ON u.id = r.from_id WHERE r.to_id = ? AND r.status = 'declined'",
        id,
      )
      .toArray();
    const presence = this.sql.exec<{ chunk_id: string; ts: number }>("SELECT chunk_id, ts FROM presence WHERE user_id = ?", id).toArray()[0] ?? null;
    return {
      friends: v.friends.map(({ player_no, name, since }) => ({ player_no, name, since })),
      requests_received: v.incoming,
      requests_sent: v.outgoing,
      requests_you_declined: declined,
      last_place: presence,
      place_hidden: v.hidden,
    };
  }

  /** Al borrar la cuenta: todo lo suyo y lo que la nombra. */
  purge(id: string) {
    this.sql.exec("DELETE FROM friends WHERE a = ? OR b = ?", id, id);
    this.sql.exec("DELETE FROM friend_requests WHERE from_id = ? OR to_id = ?", id, id);
    this.sql.exec("DELETE FROM presence WHERE user_id = ?", id);
  }

  /** Limpieza (la del Directory): lugares viejos y peticiones caducadas o rechazadas hace tiempo. */
  cleanup(now: number) {
    this.sql.exec("DELETE FROM presence WHERE ts < ?", now - PRESENCE_KEEP_MS);
    this.sql.exec("DELETE FROM friend_requests WHERE (status = 'declined' AND ts < ?) OR (status = 'pending' AND ts < ?)", now - FRIEND_DECLINE_MS, now - FRIEND_REQUEST_TTL_MS);
  }
}
