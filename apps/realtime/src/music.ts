/**
 * La música para un grupo cerrado: la app de música del fundador (en music.<dominio>, en su propio
 * servidor) se usa con «Entrar con xenxo» y solo la pueden usar las cuentas que él elija. La app es
 * un cliente OIDC más (lo registra él como cualquier juego) que el fundador marca como «el de la
 * música»: a ese cliente el Directory solo le da código, tokens y userinfo de quien está en el grupo
 * (el fundador lo está siempre). En la web, a quien está en el grupo le sale el reproductor dentro del
 * mundo: la app incrustada (`User.music_url`).
 *
 * Lo que se guarda sale en la exportación y se borra con la cuenta:
 * - `music_members`: quién está en el grupo y desde cuándo (el fundador no necesita fila);
 * - `music_app`: qué cliente de «Entrar con xenxo» es la app de música (uno o ninguno).
 *
 * Sin nada de Cloudflare más que el SQL del Directory: se prueba con la conformidad («música para un
 * grupo cerrado»).
 */

export const MUSIC_SCHEMA = `
  CREATE TABLE IF NOT EXISTS music_members (user_id TEXT PRIMARY KEY, added_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS music_app (id INTEGER PRIMARY KEY CHECK (id = 1), client_id TEXT NOT NULL, set_at INTEGER NOT NULL);
`;

/** Cuántas cuentas caben en el grupo (además del fundador). */
export const MAX_MUSIC_MEMBERS = 50;

export interface MusicMember {
  player_no: number | null;
  display_name: string;
  added_at: number;
}

/** El origen de la app de música, sacado de la primera dirección de vuelta de su cliente. */
export function musicOrigin(redirectUris: string): string | null {
  try {
    const first = (JSON.parse(redirectUris) as string[])[0];
    return first ? new URL(first).origin : null;
  } catch {
    return null;
  }
}

export class Music {
  /** `founder`: el id de la cuenta del fundador (sin «usr_»), o "" si no hay. */
  constructor(
    private readonly sql: SqlStorage,
    private readonly founder: () => string,
  ) {}

  /** El cliente de «Entrar con xenxo» que es la app de música, si hay uno y sigue activo. */
  client(): { client_id: string; user_id: string; name: string; redirect_uris: string } | null {
    return (
      this.sql
        .exec<{ client_id: string; user_id: string; name: string; redirect_uris: string }>(
          `SELECT c.client_id, c.user_id, c.name, c.redirect_uris FROM music_app m
           JOIN oidc_clients c ON c.client_id = m.client_id AND c.status = 'active' WHERE m.id = 1`,
        )
        .toArray()[0] ?? null
    );
  }

  setClient(clientId: string | null, now: number): void {
    if (clientId) this.sql.exec("INSERT INTO music_app (id, client_id, set_at) VALUES (1, ?, ?) ON CONFLICT (id) DO UPDATE SET client_id = excluded.client_id, set_at = excluded.set_at", clientId, now);
    else this.sql.exec("DELETE FROM music_app WHERE id = 1");
  }

  /** ¿Está en el grupo? El fundador, siempre. */
  isMember(userId: string): boolean {
    const f = this.founder();
    if (f && userId === f) return true;
    return this.sql.exec("SELECT 1 FROM music_members WHERE user_id = ?", userId).toArray().length > 0;
  }

  /**
   * ¿Puede esa cuenta entrar con xenxo en ese cliente? Todos los clientes son libres menos el de la
   * música, que solo es para el grupo.
   */
  allowed(userId: string, clientId: string): boolean {
    const r = this.sql.exec<{ client_id: string }>("SELECT client_id FROM music_app WHERE id = 1").toArray()[0];
    return !r || r.client_id !== clientId || this.isMember(userId);
  }

  /** Mete a alguien en el grupo. «full» si ya hay MAX_MUSIC_MEMBERS. */
  add(userId: string, now: number): "added" | "already" | "full" {
    if (this.isMember(userId)) return "already";
    const n = this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM music_members").one().n;
    if (n >= MAX_MUSIC_MEMBERS) return "full";
    this.sql.exec("INSERT INTO music_members (user_id, added_at) VALUES (?, ?)", userId, now);
    return "added";
  }

  /** Lo saca del grupo. Desde ese momento la app de música no le da nada nuevo. */
  remove(userId: string): boolean {
    return this.sql.exec("DELETE FROM music_members WHERE user_id = ?", userId).rowsWritten > 0;
  }

  /** Quién está (por su número y su nombre públicos), de más antiguo a más nuevo. */
  members(): MusicMember[] {
    return this.sql
      .exec<{ player_no: number | null; display_name: string; added_at: number }>(
        `SELECT u.player_no, u.display_name, m.added_at FROM music_members m JOIN users u ON u.id = m.user_id ORDER BY m.added_at`,
      )
      .toArray()
      .map((r) => ({ player_no: r.player_no, display_name: r.display_name, added_at: r.added_at }));
  }

  /** Lo que sale en la exportación de esa cuenta. */
  exportOf(userId: string): { member: true; since: number | null } | null {
    const f = this.founder();
    if (f && userId === f) return { member: true, since: null };
    const r = this.sql.exec<{ added_at: number }>("SELECT added_at FROM music_members WHERE user_id = ?", userId).toArray()[0];
    return r ? { member: true, since: r.added_at } : null;
  }

  /** Al borrar la cuenta: fuera del grupo y, si era suyo el cliente de la música, ya no hay ninguno. */
  purge(userId: string): void {
    this.sql.exec("DELETE FROM music_members WHERE user_id = ?", userId);
    this.sql.exec("DELETE FROM music_app WHERE client_id NOT IN (SELECT client_id FROM oidc_clients WHERE status = 'active')");
  }

  /** Si se borra un cliente de «Entrar con xenxo» y era el de la música, ya no hay ninguno. */
  forgetClient(clientId: string): void {
    this.sql.exec("DELETE FROM music_app WHERE client_id = ?", clientId);
  }
}
