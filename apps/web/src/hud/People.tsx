/**
 * «Quién está aquí»: el contador del HUD abre la lista de quien comparte el lugar contigo, con su
 * número de jugador (enlace a su carnet) y un botón para ir a su lado (world/meet.ts: aunque esté a
 * más de 70 m, se pregunta al lugar dónde está). Debajo, «Invitar a alguien»: un enlace que trae a
 * otra persona aquí (net/invite.ts). Con cuenta, además, «Amigos» (net/friends.ts): pedir amistad a
 * quien está aquí o por número, contestar, ver dónde está cada uno e «Ir con» él; la lista se pide
 * al abrir, nunca sola.
 */
import { useEffect, useRef, useState } from "react";
import type { Peer } from "@xenxo/protocol";
import { getLang, placeName, t, type Key } from "../i18n";
import { useAccount } from "../net/account";
import { communityIdOfChunk } from "../net/districts";
import { useFriends, type Friend } from "../net/friends";
import { inviteLink } from "../net/invite";
import { ReportForm } from "../panel/ReportButton";
import { FlagIcon, ShareIcon } from "./icons";
import { world } from "../net/world-store";
import { canGoWith, goToPeer, goWithFriend } from "../world/meet";
import { self } from "../world/self";

/** «Invitar a alguien»: el menú de compartir del sistema (el móvil) o, si no hay, el enlace copiado. */
function Invite() {
  const [note, setNote] = useState("");
  const url = inviteLink(world.chunkId, self.x, self.z, getLang(), communityIdOfChunk);
  if (!url) return null;
  const share = async () => {
    try {
      if (navigator.share) return void (await navigator.share({ title: "xenxo", text: t("invite.text", { place: placeName(world.chunkId) }), url }));
      await navigator.clipboard.writeText(url);
      setNote(t("share.copied"));
      setTimeout(() => setNote(""), 2200);
    } catch {
      /* se canceló o no hay portapapeles: no pasa nada */
    }
  };
  return (
    <button onClick={() => void share()} className="mx-2 mb-1 mt-1.5 flex items-center gap-1.5 text-xs text-azulejo-claro hover:text-cal">
      <ShareIcon />
      {note || t("invite.button")}
    </button>
  );
}

const small = "shrink-0 rounded-lg border border-cal/15 px-2 py-0.5 text-xs text-cal/80 hover:border-cal/30 hover:text-cal disabled:opacity-40";

/** Los errores de amigos que tienen su texto; el resto, «no se ha podido». */
const FRIEND_ERRORS = ["no_player", "self", "too_many_friends", "too_many_requests", "inbox_full", "no_request", "not_found"];
const friendError = (code: string) => t((FRIEND_ERRORS.includes(code) ? `friends.error.${code}` : "friends.error.network") as Key);

/** Hace cuánto (para «en Arcade · hace 4 min»). */
function ago(ts: number): string {
  const min = Math.max(0, Math.round((Date.now() - ts) / 60_000));
  return min < 1 ? t("friends.now") : t("friends.ago", { n: min });
}

/** Con cuenta: amigos, peticiones y cómo pedir amistad por número. */
function FriendsTab({ onGo }: { onGo: () => void }) {
  const fr = useFriends();
  const [no, setNo] = useState("");
  const [confirm, setConfirm] = useState<number | null>(null);
  const v = fr.view;
  const go = (f: Friend) => {
    if (f.player_no == null || !f.place || !goWithFriend(f.player_no, f.place.chunk_id)) return;
    onGo();
  };
  const ask = () => {
    const n = Number(no);
    if (!Number.isInteger(n) || n < 0) return;
    void fr.request(n).then((r) => r && setNo(""));
  };
  if (!v) return <p className="px-2 py-2 text-xs text-cal/55">{fr.error ? friendError(fr.error) : t("friends.loading")}</p>;
  return (
    <div className="max-h-[50dvh] overflow-y-auto">
      {v.incoming.length > 0 && <p className="px-2 pb-1 pt-1 text-xs uppercase tracking-wide text-cal/45">{t("friends.incoming")}</p>}
      <ul>
        {v.incoming.map((r) => (
          <li key={`in${r.player_no}`} className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm">
            <span className="min-w-0 flex-1 truncate text-cal/90">
              {r.name} <span className="meta text-xs text-neon-suave">#{r.player_no}</span>
            </span>
            <button disabled={fr.busy} onClick={() => r.player_no != null && void fr.accept(r.player_no)} className={small}>
              {t("friends.accept")}
            </button>
            <button disabled={fr.busy} onClick={() => r.player_no != null && void fr.decline(r.player_no)} className="shrink-0 text-xs text-cal/50 hover:text-cal">
              {t("friends.decline")}
            </button>
          </li>
        ))}
      </ul>
      {v.incoming.length > 0 && v.friends.length > 0 && <p className="px-2 pb-1 pt-2 text-xs uppercase tracking-wide text-cal/45">{t("friends.yours")}</p>}
      <ul>
        {v.friends.map((f) => (
          <li key={`f${f.player_no}`} className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-cal/5">
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5">
                <span className="truncate text-cal/90">{f.name}</span>
                {f.player_no != null && <span className="meta shrink-0 text-xs text-neon-suave">#{f.player_no}</span>}
              </span>
              <span className="block text-xs text-cal/45">
                {f.place ? t("friends.at", { place: placeName(f.place.chunk_id), ago: ago(f.place.ts) }) : t("friends.away")}
              </span>
            </span>
            {confirm === f.player_no ? (
              <button disabled={fr.busy} onClick={() => f.player_no != null && void fr.remove(f.player_no).then(() => setConfirm(null))} className="shrink-0 text-xs text-rosa hover:underline">
                {t("friends.removeSure")}
              </button>
            ) : (
              <button onClick={() => setConfirm(f.player_no)} aria-label={t("friends.removeLabel", { name: f.name })} className="shrink-0 text-xs text-cal/40 hover:text-cal">
                {t("friends.remove")}
              </button>
            )}
            {f.place && canGoWith(f.place.chunk_id) && (
              <button onClick={() => go(f)} aria-label={t("friends.goLabel", { name: f.name })} className={small}>
                {t("people.go")}
              </button>
            )}
          </li>
        ))}
      </ul>
      {v.friends.length === 0 && v.incoming.length === 0 && <p className="px-2 pb-1 pt-1 text-xs leading-relaxed text-cal/55">{t("friends.empty")}</p>}
      {v.outgoing.length > 0 && (
        <ul className="mt-1">
          {v.outgoing.map((r) => (
            <li key={`out${r.player_no}`} className="flex items-center gap-2 rounded-lg px-2 py-1 text-xs text-cal/55">
              <span className="min-w-0 flex-1 truncate">{t("friends.asked", { no: r.player_no ?? "?" })}</span>
              <button disabled={fr.busy} onClick={() => r.player_no != null && void fr.remove(r.player_no)} className="shrink-0 text-cal/45 hover:text-cal">
                {t("friends.cancel")}
              </button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="mx-2 mt-2 flex items-center gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          ask();
        }}
      >
        <label className="sr-only" htmlFor="friend-no">
          {t("friends.byNumber")}
        </label>
        <input
          id="friend-no"
          inputMode="numeric"
          pattern="[0-9]*"
          maxLength={9}
          value={no}
          onChange={(e) => setNo(e.target.value.replace(/\D/g, ""))}
          placeholder={t("friends.byNumber")}
          className="min-w-0 flex-1 rounded-lg border border-cal/15 bg-transparent px-2 py-1 text-xs text-cal placeholder:text-cal/35"
        />
        <button type="submit" disabled={fr.busy || !no} className={small}>
          {t("friends.ask")}
        </button>
      </form>
      {fr.error && <p className="px-2 pt-1 text-xs text-rosa">{friendError(fr.error)}</p>}
      <label className="mx-2 mt-2 flex items-center gap-2 text-xs text-cal/60">
        <input type="checkbox" checked={!v.hidden} disabled={fr.busy} onChange={(e) => void fr.setHidden(!e.target.checked)} />
        {t("friends.showPlace")}
      </label>
    </div>
  );
}

/** En la lista de quien está aquí: pedir amistad (o lo que ya hay con esa persona). */
function FriendButton({ no, name }: { no: number; name: string }) {
  const fr = useFriends();
  const rel = fr.relation(no);
  if (!fr.view) return null;
  if (rel === "friend") return <span className="shrink-0 text-xs text-huerta">{t("friends.isFriend")}</span>;
  if (rel === "asked") return <span className="shrink-0 text-xs text-cal/45">{t("friends.pending")}</span>;
  if (rel === "asks")
    return (
      <button disabled={fr.busy} onClick={() => void fr.accept(no)} className={small}>
        {t("friends.accept")}
      </button>
    );
  return (
    <button disabled={fr.busy} onClick={() => void fr.request(no)} aria-label={t("friends.askLabel", { name })} title={t("friends.askLabel", { name })} className={small}>
      {t("friends.add")}
    </button>
  );
}

function tag(p: Peer) {
  const parts: string[] = [];
  if (p.kind === "agent") parts.push(t("people.agent"));
  else if (p.kind === "guest") parts.push(t("people.guest"));
  if (p.client_type === "browser_xr") parts.push(t("people.vr"));
  else if (p.client_type === "browser_mobile") parts.push(t("people.mobile"));
  return parts.join(" · ");
}

export function People({ selfName, selfNo }: { selfName: string; selfNo: number | null }) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"here" | "friends">("here");
  const user = useAccount();
  const fr = useFriends();
  const [reporting, setReporting] = useState<{ hash: string; name: string } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const peers = [...world.peers.values()].sort((a, b) => (a.player_no ?? 1e9) - (b.player_no ?? 1e9) || a.display_name.localeCompare(b.display_name));
  const live = world.status === "open";

  // Con cuenta, la lista de amigos se pide al abrir (nunca sola).
  useEffect(() => {
    if (open && user) void fr.load();
  }, [open, user?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Cerrar al pulsar fuera o con Escape.
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("pointerdown", down);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointerdown", down);
      window.removeEventListener("keydown", key);
    };
  }, [open]);

  return (
    <div ref={box} className="relative">
      <button
        onClick={() => live && setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={t("people.open")}
        title={t("people.open")}
        className="flex items-center gap-1.5 text-cal/70 hover:text-cal"
      >
        <span className={`h-2 w-2 rounded-full ${live ? "bg-huerta" : "bg-ocre"}`} />
        {live ? t("hud.inPlace", { n: world.peers.size + 1, place: placeName(world.chunkId) }) : t("hud.connecting")}
        {live && world.host && <span className="text-xs text-cal/45">{t("hud.hostedBy", { name: world.host })}</span>}
        {live && user && fr.waiting > 0 && <span className="h-1.5 w-1.5 rounded-full bg-rosa" aria-label={t("friends.waiting", { n: fr.waiting })} />}
        {live && <span aria-hidden className="text-cal/40">▾</span>}
      </button>
      {open && live && (
        <div role="dialog" aria-label={t("people.title")} className="absolute left-0 top-full z-30 mt-3 w-72 max-w-[calc(100vw-2rem)] rounded-xl border border-cal/10 bg-noche/90 p-2 shadow-xl backdrop-blur">
          {user ? (
            <div role="tablist" className="flex gap-1 px-1 pb-1">
              {(["here", "friends"] as const).map((k) => (
                <button
                  key={k}
                  role="tab"
                  aria-selected={tab === k}
                  onClick={() => setTab(k)}
                  className={`rounded-lg px-2 py-0.5 text-xs uppercase tracking-wide ${tab === k ? "bg-cal/10 text-cal" : "text-cal/45 hover:text-cal"}`}
                >
                  {k === "here" ? t("people.title") : t("friends.title")}
                  {k === "friends" && fr.waiting > 0 && <span className="ml-1 text-rosa">{fr.waiting}</span>}
                </button>
              ))}
            </div>
          ) : (
            <p className="px-2 pb-1 pt-0.5 text-xs uppercase tracking-wide text-cal/45">{t("people.title")}</p>
          )}
          {user && tab === "friends" && <FriendsTab onGo={() => setOpen(false)} />}
          {(!user || tab === "here") && (
          <>
          <ul className="max-h-[50dvh] overflow-y-auto">
            <li className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm">
              <span className="truncate text-cal">{selfName}</span>
              {selfNo != null && <span className="meta text-xs text-neon-suave">#{selfNo}</span>}
              <span className="ml-auto text-xs text-cal/45">{t("people.you")}</span>
            </li>
            {peers.map((p) => (
              <li key={p.session_id} className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-cal/5">
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className="truncate text-cal/90">{p.display_name}</span>
                    {p.player_no != null && (
                      <a
                        href={`/p/${p.player_no}`}
                        target="_blank"
                        rel="noopener"
                        className="shrink-0 text-xs text-neon-suave hover:underline"
                        aria-label={t("people.card", { name: p.display_name })}
                      >
                        #{p.player_no}
                      </a>
                    )}
                  </span>
                  {tag(p) && <span className="block text-xs text-cal/45">{tag(p)}</span>}
                </span>
                {p.avatar && (
                  <button
                    onClick={() => setReporting({ hash: p.avatar!.hash, name: p.display_name })}
                    aria-label={t("people.reportLabel", { name: p.display_name })}
                    title={t("people.report")}
                    className="grid h-6 w-6 shrink-0 place-items-center rounded-lg text-cal/40 hover:text-cal"
                  >
                    <FlagIcon />
                  </button>
                )}
                {user && p.kind === "user" && p.player_no != null && p.player_no !== selfNo && <FriendButton no={p.player_no} name={p.display_name} />}
                <button
                  onClick={() => {
                    goToPeer(p);
                    setOpen(false);
                  }}
                  aria-label={t("people.goLabel", { name: p.display_name })}
                  className="shrink-0 rounded-lg border border-cal/15 px-2 py-0.5 text-xs text-cal/80 hover:border-cal/30 hover:text-cal"
                >
                  {t("people.go")}
                </button>
              </li>
            ))}
          </ul>
          {peers.length === 0 && <p className="px-2 pb-1.5 pt-1 text-xs leading-relaxed text-cal/55">{t("people.empty")}</p>}
          </>
          )}
          <Invite />
          {reporting && (
            <div className="px-1 pb-1 pt-2">
              <p className="mb-1 px-1 text-xs text-cal/60">{t("people.reportLabel", { name: reporting.name })}</p>
              <ReportForm compact targetType="avatar" targetId={reporting.hash} onClose={() => setReporting(null)} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
