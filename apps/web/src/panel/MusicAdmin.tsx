/**
 * Cuenta → Música (solo el fundador): la app de música para un grupo cerrado (music.ts del servidor).
 * Elige cuál de sus clientes de «Entrar con xenxo» es la app y mete o saca a gente del grupo por su
 * número de jugador. Cada cambio queda en el registro de decisiones.
 */
import { useEffect, useState } from "react";
import { errorText, locale, t } from "../i18n";
import { modMusic, modSetMusicApp, modSetMusicMember, type MusicAdmin as MusicAdminView } from "../net/games";
import { Button, input, Label, Notice } from "./ui";

export function MusicAdmin() {
  const [view, setView] = useState<MusicAdminView | null>(null);
  const [no, setNo] = useState("");
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const [busy, setBusy] = useState(false);

  const load = () =>
    modMusic()
      .then(setView)
      .catch((e) => setError(errorText(e)));
  useEffect(() => {
    void load();
  }, []);

  const run = async (job: () => Promise<string>) => {
    setBusy(true);
    setError("");
    setDone("");
    try {
      setDone(await job());
      await load();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const date = (ms: number) => new Date(ms).toLocaleDateString(locale(), { day: "numeric", month: "long", year: "numeric" });
  const wanted = Number(no);

  return (
    <div className="space-y-4">
      <p className="text-sm text-soft">{t("musicAdmin.intro")}</p>
      <div>
        <Label htmlFor="music-app">{t("musicAdmin.app")}</Label>
        <select
          id="music-app"
          className={`${input} w-full`}
          disabled={busy || !view}
          value={view?.app?.client_id ?? ""}
          onChange={(e) => {
            const id = e.target.value || null;
            void run(async () => {
              await modSetMusicApp(id);
              return t(id ? "musicAdmin.appSet" : "musicAdmin.appOff");
            });
          }}
        >
          <option value="">{t("musicAdmin.none")}</option>
          {(view?.clients ?? []).map((c) => (
            <option key={c.client_id} value={c.client_id}>
              {c.name}
              {c.url ? ` · ${new URL(c.url).host}` : ""}
            </option>
          ))}
        </select>
        <p className="mt-1 text-xs text-muted">{t("musicAdmin.appHint")}</p>
      </div>

      <div>
        <p className="mb-2 text-sm text-cal">{t("musicAdmin.members", { n: view?.members.length ?? 0, max: view?.max ?? 0 })}</p>
        <ul className="divide-y divide-cal/10 rounded-2xl border border-cal/10">
          <li className="px-4 py-3 text-sm text-muted">{t("musicAdmin.founder")}</li>
          {(view?.members ?? []).map((m) => (
            <li key={`${m.player_no}-${m.added_at}`} className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
              <span className="text-cal">
                <span className="meta text-muted">#{m.player_no ?? "—"}</span> {m.display_name}
                <span className="ml-2 text-xs text-muted">{t("modTeam.since", { date: date(m.added_at) })}</span>
              </span>
              {m.player_no !== null && (
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await modSetMusicMember(m.player_no!, false);
                      return t("musicAdmin.removed", { n: m.player_no! });
                    })
                  }
                >
                  {t("musicAdmin.remove")}
                </Button>
              )}
            </li>
          ))}
        </ul>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <div>
          <Label htmlFor="music-no">{t("musicAdmin.number")}</Label>
          <input id="music-no" inputMode="numeric" value={no} onChange={(e) => setNo(e.target.value.replace(/\D/g, "").slice(0, 9))} className={`${input} w-40`} />
        </div>
        <Button
          variant="primary"
          disabled={busy || !no || !Number.isInteger(wanted)}
          onClick={() =>
            void run(async () => {
              await modSetMusicMember(wanted, true);
              setNo("");
              return t("musicAdmin.added", { n: wanted });
            })
          }
        >
          {t("musicAdmin.add")}
        </Button>
      </div>
      <p className="text-xs text-muted">{t("musicAdmin.note")}</p>
      {done && <Notice tone="ok">{done}</Notice>}
      {error && <Notice tone="error">{error}</Notice>}
    </div>
  );
}
