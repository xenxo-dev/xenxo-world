import { useEffect, useSyncExternalStore } from "react";
import { t } from "../i18n";
import { useAccount } from "../net/account";
import { MusicIcon } from "../hud/icons";
import { music } from "./player";

const box = "rounded-2xl border border-cal/10 bg-noche/90 shadow-xl backdrop-blur";
const small = "grid h-7 w-7 place-items-center rounded-lg text-cal/60 hover:bg-cal/10 hover:text-cal";

/**
 * La app de música del grupo cerrado, incrustada (solo para quien está en el grupo: `User.music_url`).
 * Va fuera del mundo y del panel (App): sigue sonando al cambiar de lugar, al volver al panel y
 * escondida; solo se para al cerrarla. `hidden`: hay algo encima (un juego, el modo cine).
 *
 * La app es del fundador y vive en music.<dominio> (su `frame-src` está en la CSP de `_headers`). Se
 * entra en ella con «Entrar con xenxo»; si dentro de xenxo no deja, se abre aparte una vez.
 */
export function MusicPlayer({ hidden }: { hidden: boolean }) {
  const user = useAccount();
  const st = useSyncExternalStore(music.subscribe, music.get);
  const url = user?.music_url;
  // Si deja de estar en el grupo (o sale de su cuenta), el reproductor se va.
  useEffect(() => {
    if (!url && st.on) music.close();
  }, [url, st.on]);
  if (!url || !st.on) return null;
  const visible = st.shown && !hidden;
  return (
    <section
      aria-label={t("music.title")}
      aria-hidden={!visible}
      className={`fixed inset-x-3 top-[calc(max(1rem,env(safe-area-inset-top))+3.5rem)] z-40 flex h-[min(32rem,58dvh)] flex-col overflow-hidden sm:inset-x-auto sm:right-4 sm:w-[22rem] ${box} ${
        visible ? "pointer-events-auto" : "pointer-events-none invisible"
      }`}
    >
      <header className="flex items-center gap-2 border-b border-cal/10 px-3 py-2">
        <MusicIcon className="h-4 w-4 text-neon" />
        <h2 className="display text-[15px] font-semibold text-cal">{t("music.title")}</h2>
        <span className="flex-1" />
        <a href={url} target="_blank" rel="noopener" className="rounded-lg px-2 py-1 text-xs text-cal/70 hover:bg-cal/10 hover:text-cal">
          {t("music.apart")}
        </a>
        <button onClick={music.hide} aria-label={t("music.hide")} title={t("music.hide")} className={small}>
          <svg aria-hidden className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round">
            <path d="M6 12h12" />
          </svg>
        </button>
        <button onClick={music.close} aria-label={t("music.close")} title={t("music.close")} className={small}>
          ✕
        </button>
      </header>
      {/* La app es de la casa (mismo sitio que xenxo.io), pero va aislada igual: sin navegar la página
          de xenxo ni abrir diálogos; sí ventanas (para entrar) y sonido. */}
      <iframe
        src={url}
        title={t("music.title")}
        allow="autoplay; encrypted-media; fullscreen"
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox"
        referrerPolicy="strict-origin"
        className="min-h-0 flex-1 border-0 bg-noche"
      />
      <p className="border-t border-cal/10 px-3 py-1.5 text-[11px] leading-snug text-cal/50">{t("music.note")}</p>
    </section>
  );
}

/** El botón de la música (en la barra de arriba del mundo y en Cuenta): solo para los del grupo. */
export function MusicButton({ className }: { className: string }) {
  const user = useAccount();
  const st = useSyncExternalStore(music.subscribe, music.get);
  if (!user?.music_url) return null;
  const label = t(st.on && st.shown ? "music.hide" : "music.open");
  return (
    <button title={label} aria-label={label} aria-pressed={st.on && st.shown} onClick={music.toggle} className={`${className} ${st.on ? "text-neon" : ""}`}>
      <MusicIcon />
    </button>
  );
}
