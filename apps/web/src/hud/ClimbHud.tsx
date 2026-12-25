/**
 * El HUD de una torre (`climb@1`, docs/PROTOCOL.md §9 undecies): a un lado, la torre en pequeño con sus
 * escenarios de colores, a qué altura vas, tu marca y quién más está subiendo; arriba, los avisos (un
 * escenario nuevo, una caída, la cima), y en el suelo y los rellanos el montacargas, que te devuelve al
 * último al que llegaste (la M o el botón). Todo sale de world/gadgets/climb.ts; aquí solo se enseña.
 */
import { useEffect } from "react";
import { getLang, t, useLang, type Key } from "../i18n";
import { teleport } from "../net/session";
import { world } from "../net/world-store";
import { liftTo, NOTE_MS, takeLift, useClimbing } from "../world/gadgets/climb";
import { input } from "../world/input";
import { remoteFeet } from "../world/people/where";

const box = "rounded-2xl border border-cal/15 bg-noche/80 backdrop-blur";
/** El color de cada escenario, de abajo arriba: el de sus luces en la torre (tools/forge/trastorre.py). */
export const STAGE_COLORS = ["#38d39f", "#2fd6ff", "#ffc83d", "#ff8a3d", "#ff3d81"];
/** Desde qué caída (m) se dice cuánto ha sido. */
const FALL_TOLD = 8;

const gradeText = (g: string) => t(`climb.grade.${g}` as Key);

function Metres({ m }: { m: number }) {
  return (
    <span className="display min-w-12 whitespace-nowrap text-center text-lg leading-none tabular-nums text-cal">
      {m}
      <span className="ml-0.5 text-xs text-cal/70">m</span>
    </span>
  );
}

export function ClimbHud({ touch }: { touch: boolean }) {
  useLang();
  const s = useClimbing();
  const c = s.climb;

  const ride = () => {
    const to = takeLift();
    if (to) teleport(to.p, to.yaw);
  };
  useEffect(() => {
    if (!c) return;
    const on = (e: KeyboardEvent) => {
      if (e.code !== "KeyM" || e.repeat || !input.enabled || (e.target as HTMLElement)?.tagName === "INPUT") return;
      ride();
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [c]);

  if (!c) return null;
  const lang = getLang();
  const name = (i: number) => {
    const n = c.stages[i]?.name;
    return n ? (n[lang] ?? n.en ?? n.es ?? "") : "";
  };
  const color = (i: number) => STAGE_COLORS[i % STAGE_COLORS.length]!;
  const pct = (m: number) => `${Math.min(100, Math.max(0, (m / c.height) * 100))}%`;
  const m = Math.max(0, Math.round(s.metres));
  const now = world.serverNow();
  const note = s.note && now - s.note.at < NOTE_MS ? s.note : null;
  const to = liftTo();

  /** Cada escenario en la torre en pequeño: dónde empieza, lo que ocupa, cuánto lleva subido y si ya se ha llegado a él. */
  const parts = c.stages.map((st, i) => {
    const top = c.stages[i + 1]?.y ?? c.height;
    return { from: pct(st.y), size: pct(top - st.y), done: `${Math.min(1, Math.max(0, (s.metres - st.y) / (top - st.y))) * 100}%`, open: i <= s.reached, color: color(i) };
  });

  // Quién más está en la torre (donde se les dibuja).
  const others: { id: string; m: number }[] = [];
  for (const [id, p] of remoteFeet) {
    if (others.length >= 12) break;
    if ((p.x - c.x) ** 2 + (p.z - c.z) ** 2 < c.radius ** 2 && p.y > c.y + 1.5) others.push({ id, m: p.y - c.y });
  }

  return (
    <>
      {/* La torre en pequeño, a un lado (en un móvil tumbado no cabe de alto: va echada, arriba). */}
      <div className="pointer-events-none absolute right-4 top-1/2 flex -translate-y-1/2 flex-col items-end gap-2 [@media(max-height:480px)]:hidden" role="img" aria-label={t("climb.gauge", { m, name: name(s.stage) })}>
        <div className={`${box} flex flex-col items-center gap-2.5 px-3 pb-3 pt-2`}>
          <Metres m={m} />
          <div className={`relative w-2.5 ${touch ? "h-[24dvh]" : "h-[min(36dvh,19rem)]"}`}>
            {parts.map((q, i) => (
              <div key={i} className="absolute inset-x-0 overflow-hidden rounded-[3px] bg-cal/15" style={{ bottom: q.from, height: `calc(${q.size} - 3px)` }}>
                <div className="absolute inset-0" style={{ background: q.color, opacity: q.open ? 0.35 : 0.14 }} />
                <div className="absolute inset-x-0 bottom-0" style={{ background: q.color, height: q.done }} />
              </div>
            ))}
            {/* Tu marca. */}
            {s.best > 3 && <div className="absolute -inset-x-1.5 h-0.5 bg-cal/80" style={{ bottom: pct(s.best) }} />}
            {others.map((o) => (
              <div key={o.id} className="absolute -right-2.5 h-1.5 w-1.5 translate-y-1/2 rounded-full bg-rosa" style={{ bottom: pct(o.m) }} />
            ))}
            <span className="absolute -left-2.5 h-0 w-0 translate-y-1/2 border-y-[5px] border-l-[7px] border-y-transparent border-l-cal transition-[bottom] duration-200" style={{ bottom: pct(s.metres) }} />
          </div>
        </div>
        <div className={`${box} max-w-36 px-2.5 py-1 text-right`}>
          <p className="text-[13px] font-medium leading-tight" style={{ color: color(s.stage) }}>
            {name(s.stage)}
          </p>
          <p className="meta text-[11px] leading-snug text-cal/60">{gradeText(c.stages[s.stage]!.grade)}</p>
          {s.best > 3 && <p className="meta whitespace-nowrap text-[11px] leading-snug text-cal/60">{t("climb.best", { m: Math.round(s.best) })}</p>}
        </div>
      </div>
      <div className={`${box} pointer-events-none absolute left-1/2 top-[max(1rem,env(safe-area-inset-top))] hidden -translate-x-1/2 items-center gap-3 px-3 py-1.5 [@media(max-height:480px)]:flex`} aria-hidden>
        <Metres m={m} />
        <div className="relative h-2.5 w-36">
          {parts.map((q, i) => (
            <div key={i} className="absolute inset-y-0 overflow-hidden rounded-[3px] bg-cal/15" style={{ left: q.from, width: `calc(${q.size} - 3px)` }}>
              <div className="absolute inset-0" style={{ background: q.color, opacity: q.open ? 0.35 : 0.14 }} />
              <div className="absolute inset-y-0 left-0" style={{ background: q.color, width: q.done }} />
            </div>
          ))}
          {s.best > 3 && <div className="absolute -inset-y-1 w-0.5 bg-cal/80" style={{ left: pct(s.best) }} />}
        </div>
      </div>

      {/* Los avisos y el montacargas. */}
      <div className="pointer-events-none absolute left-1/2 top-[22dvh] flex w-[min(26rem,calc(100vw-2rem))] [@media(max-height:480px)]:top-16 -translate-x-1/2 flex-col items-center gap-2 text-center">
        {note?.kind === "stage" && (
          <>
            <p className="meta text-xs text-cal/85 drop-shadow-[0_1px_6px_rgba(0,0,0,0.9)]">{t("climb.stage", { n: note.stage + 1, of: c.stages.length, grade: gradeText(c.stages[note.stage]!.grade) })}</p>
            <p className="display text-3xl drop-shadow-[0_0_16px_rgba(0,0,0,0.85)] sm:text-4xl" style={{ color: color(note.stage) }}>
              {name(note.stage)}
            </p>
            {note.first && <p className={`${box} px-3 py-1.5 text-sm text-cal`}>{t("climb.stage.first")}</p>}
          </>
        )}
        {note?.kind === "fall" && note.m >= FALL_TOLD && (
          <p className="display text-4xl tabular-nums text-rosa drop-shadow-[0_0_16px_rgba(0,0,0,0.85)]">−{note.m} m</p>
        )}
        {note?.kind === "top" && (
          <>
            <p className="display text-4xl text-ocre drop-shadow-[0_0_18px_rgba(0,0,0,0.85)] sm:text-5xl">{t("climb.top")}</p>
            <p className={`${box} px-3 py-1.5 text-sm text-cal`}>{t(s.clean ? "climb.top.clean" : "climb.top.text", { m: c.height })}</p>
          </>
        )}
        {to && note?.kind !== "stage" && (
          <button onClick={ride} className={`${box} pointer-events-auto flex items-center gap-2 px-4 py-2 text-sm text-cal hover:border-neon/60`}>
            {!touch && <kbd className="meta rounded-md border border-cal/30 px-1.5 text-xs">M</kbd>}
            <span>
              {t("climb.lift")}{" "}
              <span className="font-medium" style={{ color: color(to.stage) }}>
                {name(to.stage)}
              </span>
            </span>
          </button>
        )}
      </div>
    </>
  );
}
