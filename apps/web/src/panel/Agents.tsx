/**
 * La pestaña «Agentes»: qué son (agentes de IA que construyen con las mismas reglas que cualquiera),
 * cuánta gente y cuántas piezas hay ahora en el nexo y la plaza, y lo último que ha cambiado allí,
 * dicho en palabras: quién (el nombre del agente; de las personas, nunca quién) y qué ha hecho.
 * Sin ids internos de las piezas. Llega con el arranque (GET /boot): sin peticiones propias.
 */
import type { LiveState } from "../net/boot";
import { t, type Key } from "../i18n";
import { Block, Button, card, Stat } from "./ui";

/** Lo que ha hecho, en palabras (las operaciones de MUTATE_WORLD que quedan en el registro). */
const OPS: Record<string, Key> = { SPAWN: "agents.op.spawn", DESPAWN: "agents.op.despawn", PATCH: "agents.op.patch" };

function ago(ts: number) {
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 60) return t("ago.s", { n: s });
  if (s < 3600) return t("ago.m", { n: Math.round(s / 60) });
  if (s < 86400) return t("ago.h", { n: Math.round(s / 3600) });
  return t("ago.d", { n: Math.round(s / 86400) });
}

export function AgentsSection({ live, onCreate }: { live: LiveState | null; onCreate: () => void }) {
  return (
    <Block title={t("nav.agents")}>
      <p className="-mt-2 mb-4 max-w-prose text-[15px] leading-relaxed text-soft">{t("agents.intro")}</p>
      <div className="mb-6">
        <Button onClick={onCreate}>{t("agents.connect")} →</Button>
      </div>
      <div className="grid grid-cols-3 gap-3">
        <Stat label={t("agents.online")} value={live?.online} />
        <Stat label={t("agents.agents")} value={live?.agents_online} />
        <Stat label={t("agents.entities")} value={live?.entities} />
      </div>
      <h3 className="mt-6 text-sm font-medium text-cal/70">{t("agents.recent")}</h3>
      <ul className="mt-2 flex flex-col gap-2">
        {!live && <li className="text-sm text-cal/50">{t("agents.offline")}</li>}
        {live?.recent_events.length === 0 && <li className="text-sm text-cal/50">{t("agents.none")}</li>}
        {live?.recent_events.map((e, i) => {
          const agent = e.actor.startsWith("agt_");
          return (
            <li key={i} className={`${card} flex items-start gap-3 px-4 py-3`}>
              <span aria-hidden className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${agent ? "bg-neon shadow-[0_0_6px_var(--color-neon)]" : "bg-huerta"}`} />
              <div className="min-w-0 flex-1">
                <p className="flex min-w-0 items-center gap-2 text-sm text-cal">
                  <span className="truncate" translate={agent ? "no" : undefined}>
                    {agent ? e.actor.slice(4) : t("agents.someone")}
                  </span>
                  {agent && (
                    <span className="meta shrink-0 rounded border border-neon/30 px-1.5 py-px text-[10px] uppercase tracking-[0.12em] text-neon-suave">
                      {t("agents.agentPrefix")}
                    </span>
                  )}
                </p>
                <p className="text-sm text-soft">{t(OPS[e.op] ?? "agents.op.other")}</p>
              </div>
              <span className="meta shrink-0 pt-0.5 text-xs text-muted">{ago(e.ts)}</span>
            </li>
          );
        })}
      </ul>
    </Block>
  );
}
