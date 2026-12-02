/**
 * La comunidad, en la portada: las redes de xenxo (content.ts → SOCIALS), con lo que hay en cada una
 * y su cuenta. Solo enlaces que abre quien los pulsa, en una pestaña nueva: la web no carga nada de
 * ellas. Cada red lleva un icono genérico de lo que se hace allí (vídeo en vertical, fotos, vídeos,
 * charla), no su logotipo. Una red sin enlace todavía sale apagada, como «Próximamente».
 */
import type { ComponentType } from "react";
import { SOCIALS, type Social } from "../content";
import { CameraIcon, ChatIcon, ScreenPlayIcon, ShortVideoIcon } from "../hud/icons";
import { t, useLang } from "../i18n";
import { Block, card } from "./ui";

const ICONS: Record<Social["id"], ComponentType<{ className?: string }>> = {
  tiktok: ShortVideoIcon,
  instagram: CameraIcon,
  youtube: ScreenPlayIcon,
  discord: ChatIcon,
};

export function CommunityBlock() {
  useLang();
  return (
    <Block title={t("community.title")}>
      <p className="-mt-2 mb-4 max-w-prose text-[15px] leading-relaxed text-soft">{t("community.text")}</p>
      <ul className="grid grid-cols-2 gap-3">
        {SOCIALS.map((s) => (
          <SocialCard key={s.id} s={s} />
        ))}
      </ul>
    </Block>
  );
}

function SocialCard({ s }: { s: Social }) {
  const Icon = ICONS[s.id];
  const sub = !s.url ? t("nexo.soon") : (s.handle ?? t("community.join"));
  const body = (
    <>
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-neon/30 bg-neon/10 text-neon">
        <Icon />
      </span>
      <span className="min-w-0 flex-1">
        <span className="display block truncate text-[15px] font-semibold leading-tight text-cal" translate="no">
          {s.name}
        </span>
        <span className={`meta block truncate text-xs ${s.url ? "text-muted" : "uppercase tracking-[0.14em] text-neon-suave/70"}`} translate={s.handle ? "no" : undefined}>
          {sub}
        </span>
      </span>
      {s.url && (
        <span aria-hidden className="hidden text-muted transition group-hover:text-neon sm:inline">
          ↗
        </span>
      )}
    </>
  );
  return (
    <li>
      {s.url ? (
        <a
          href={s.url}
          target="_blank"
          rel="noreferrer"
          aria-label={t("community.open", { name: s.name, handle: sub })}
          className={`${card} group flex items-center gap-2.5 p-3 transition hover:border-neon-suave/40 hover:bg-neon/5`}
        >
          {body}
        </a>
      ) : (
        <div className={`${card} flex items-center gap-2.5 p-3 opacity-60`}>{body}</div>
      )}
    </li>
  );
}
