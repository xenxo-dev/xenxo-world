import { useEffect, useState } from "react";
import { t, useLang } from "../i18n";
import { accountToken } from "../net/account";
import { activity, formatRaceTime, useActivity, type RoundState } from "../net/activity-store";
import { racedRival, soloRival, type Raced, type WeeklyGhost } from "../net/house-rival";
import { myRun, roundFresh } from "../net/round";
import { world } from "../net/world-store";
import { self } from "../world/self";

const box = "rounded-2xl border border-cal/15 bg-noche/80 backdrop-blur";

/** «+1,2 s» / «−0,8 s» (lo que me saca o le saco al rival de la casa). */
const gapText = (ms: number) => `${ms > 0 ? "+" : "−"}${(Math.abs(ms) / 1000).toFixed(1)} s`;

/** Corriendo solo: cuánto le saco al fantasma (el n.º 1 de la semana o el rival de la casa) en la última puerta. */
function RivalLine({ who }: { who: WeeklyGhost | "house" }) {
  const r = activity.rival;
  if (!r) return <div className={`${box} px-3 py-1 text-xs text-cal/80`}>{who === "house" ? t("rival.racing") : t("rival.weekly.racing", { name: who.name })}</div>;
  return (
    <div className={`${box} px-3 py-1 text-xs text-cal/80`}>
      {who === "house" ? t("rival.name") : t("rival.weekly.name", { name: who.name })}{" "}
      <span className={`display tabular-nums ${r.gap > 0 ? "text-rosa" : "text-lime-200"}`}>{gapText(r.gap)}</span>
    </div>
  );
}

/** Al llegar, corriendo solo: si le he ganado al fantasma y por cuánto. */
function rivalResult(ms: number, raced: Raced): string {
  const won = ms < raced.lap.ms;
  const vars = { time: formatRaceTime(raced.lap.ms), gap: gapText(ms - raced.lap.ms).replace(/^[+−]/, "") };
  if (raced.who === "house") return t(won ? "rival.beat" : "rival.lost", vars);
  return t(won ? "rival.weekly.beat" : "rival.weekly.lost", { ...vars, name: raced.who.name });
}

/**
 * Una carrera de salida conjunta (ROUND): la cuenta atrás en la parrilla, el puesto y la vuelta
 * mientras se corre, y la clasificación al llegar. Quien va en coche sin correr ve que se está
 * formando una, para apuntarse.
 */
function RoundPanel({ r, onSignup }: { r: RoundState; onSignup: () => void }) {
  const me = world.sessionId;
  const left = r.go_at - world.serverNow();
  // Contra quién corro solo (fijo desde la salida: si al llegar el fantasma pasa a ser yo, el resultado sigue siendo contra quien corrí).
  const raced = racedRival(r);
  if (!r.mine) {
    if (r.state !== "countdown" || left <= 0 || !self.driving) return null;
    return <div className={`${box} px-4 py-2 text-sm text-cal`}>{t("round.forming", { s: Math.ceil(left / 1000) })}</div>;
  }
  if (r.live && r.state === "countdown") {
    if (left <= 0) return null;
    return (
      <>
        <div className="display text-7xl tabular-nums text-neon drop-shadow-[0_0_18px_rgba(0,0,0,0.9)]">{Math.ceil(left / 1000)}</div>
        <div className={`${box} px-4 py-2 text-sm text-cal`}>{t("round.grid", { n: r.entrants.length })}</div>
        {raced && soloRival(r) && (
          <div className={`${box} max-w-72 px-3 py-1.5 text-center text-xs text-cal/80`}>
            {raced.who === "house" ? t("rival.grid") : t("rival.weekly.grid", { name: raced.who.name, time: formatRaceTime(raced.who.ms) })}
          </div>
        )}
      </>
    );
  }
  const run = myRun(r, me);
  if (run) {
    return (
      <>
        {left > -1500 && <div className="display text-7xl text-neon drop-shadow-[0_0_18px_rgba(0,0,0,0.9)]">{t("round.go")}</div>}
        <div className={`${box} display px-4 py-1.5 text-lg tabular-nums text-cal`}>
          {t("round.place", { place: run.place, of: run.of })} · {t("round.lap", { lap: run.lap, laps: r.laps })}
        </div>
        {raced && soloRival(r) && <RivalLine who={raced.who} />}
      </>
    );
  }
  // He llegado (o me he quedado fuera): cómo van los demás y, al acabar, la clasificación.
  const mine = r.entrants.find((e) => e.session_id === me);
  const rows = r.entrants.slice(0, 6);
  if (mine && !rows.includes(mine)) rows.push(mine);
  return (
    <div className={`${box} min-w-64 px-4 py-3 text-sm`}>
      <p className="display mb-1.5 text-center text-base text-neon">{t(r.state === "done" ? "round.results" : "round.standings")}</p>
      <ol className="space-y-0.5">
        {rows.map((e) => (
          <li key={e.session_id} className={`flex justify-between gap-4 tabular-nums ${e.session_id === me ? "text-neon" : "text-cal"}`}>
            <span className="truncate">
              {r.entrants.indexOf(e) + 1}. {e.name}
              {e.player_no !== undefined ? <span className="meta ml-1 text-xs text-soft">#{e.player_no}</span> : null}
            </span>
            <span className={e.ms === undefined ? "text-soft" : ""}>{e.ms !== undefined ? formatRaceTime(e.ms) : t(e.out ? "round.out" : "round.racing")}</span>
          </li>
        ))}
      </ol>
      {mine?.ms !== undefined && r.entrants.length === 1 && raced && <p className="mt-2 max-w-64 text-center text-xs text-cal/80">{rivalResult(mine.ms, raced)}</p>}
      {/* Mi carrera ha quedado como el fantasma de la semana: quien corra solo, correrá contra ella. */}
      {activity.ghostSaved?.race === r.race && activity.ghostSaved.round === r.round && <p className="mt-2 max-w-64 text-center text-xs text-neon">{t("rival.weekly.you")}</p>}
      {/* Quien corre sin cuenta acaba de llegar: es el momento de decirle cómo entra en el marcador. */}
      {mine?.ms !== undefined && !accountToken() && (
        <div className="mt-2 flex max-w-64 flex-col items-center gap-1.5 text-center">
          <p className="meta text-xs text-soft">{t("round.guest")}</p>
          <SignupButton onSignup={onSignup} />
        </div>
      )}
    </div>
  );
}

/** «Crear cuenta», dentro de un aviso que no se toca (el HUD deja pasar los toques salvo aquí). */
function SignupButton({ onSignup }: { onSignup: () => void }) {
  return (
    <button onClick={onSignup} className="neon-tube pointer-events-auto rounded-lg px-3 py-1 text-xs font-medium">
      {t("activity.signup")}
    </button>
  );
}

/**
 * Avisos de las actividades (lo recogido y la carrera) y el cronómetro mientras se corre. A quien no
 * tiene cuenta, en el momento en que algo no se le guarda, se le ofrece crearla (`onSignup`).
 */
export function ActivityHud({ onSignup }: { onSignup: () => void }) {
  const a = useActivity();
  const lang = useLang();
  const [, tick] = useState(0);
  // El cronómetro se repinta 10 veces por segundo solo mientras hay carrera; el aviso, hasta que caduca.
  const round = [...a.tiles.values()].find((x) => x.state === "show");
  useEffect(() => {
    if (!a.race && !a.toast && !round && !a.round) return;
    const id = setInterval(() => tick((n) => n + 1), a.race || round || a.round ? 100 : 500);
    return () => clearInterval(id);
  }, [a.race, a.toast, round, a.round]);
  const now = performance.now();
  // La carrera de salida conjunta de la que se sabe algo (mientras valga: round.ts).
  const grid = a.round && roundFresh(a.round, now) ? a.round : null;
  // Lo que cuenta un objeto (y el final de una carrera) se queda más tiempo: hay que leerlo.
  const long = (a.toast?.kind === "race" && a.toast.state === "finish") || (a.toast?.kind === "collected" && !!a.toast.note) || a.toast?.kind === "badge" || a.toast?.kind === "guest";
  const toast = a.toast && now - a.toast.at < (long ? 8000 : 3200) ? a.toast : null;
  const note = toast?.kind === "collected" && toast.note ? (toast.note[lang] ?? toast.note.en ?? Object.values(toast.note)[0]) : null;
  let text = "";
  if (toast?.kind === "collected") text = toast.complete ? t("activity.complete", { total: toast.total }) : t("activity.collected", { count: toast.count, total: toast.total });
  else if (toast?.kind === "guest") text = t("activity.guest");
  else if (toast?.kind === "needCar") text = t("activity.needCar");
  else if (toast?.kind === "gridFull") text = t("activity.gridFull");
  else if (toast?.kind === "rescue") text = t("activity.rescue");
  else if (toast?.kind === "wait") text = t("activity.wait");
  else if (toast?.kind === "badge") text = t("activity.badge", { name: toast.name[lang] ?? toast.name.en ?? "" });
  else if (toast?.kind === "tiles") text = toast.state === "won" ? t(accountToken() ? "activity.tilesWon" : "activity.tilesWonGuest") : t("activity.tilesLost");
  else if (toast?.kind === "race") {
    if (toast.state === "start") text = toast.total ? t("activity.raceStart", { total: toast.total }) : t("activity.raceStartFinish");
    else if (toast.state === "cp") text = (toast.next ?? 0) > (toast.total ?? 0) ? t("activity.raceToFinish") : t("activity.raceCp", { done: (toast.next ?? 1) - 1, total: toast.total ?? 0 });
    else if (toast.state === "finish") text = t("activity.raceFinish", { time: formatRaceTime(toast.ms ?? 0), best: formatRaceTime(toast.best ?? 0), rank: toast.rank ?? "?" });
    else text = t("activity.raceReset");
  }
  // Ronda del tablero en juego: cuántas baldosas quedan y cuánto tiempo.
  const left = round ? Math.max(0, (round.ms_left ?? 0) - (now - round.at)) : 0;
  const roundText = round ? t("activity.tilesGo", { done: round.done.length, total: round.lit.length, s: Math.ceil(left / 1000) }) : "";
  // Sin cuenta, lo de ahora no se guarda (lo que encuentra, sus tiempos, los puntos del tablero).
  const askSignup = !accountToken() && (toast?.kind === "guest" || (toast?.kind === "tiles" && toast.state === "won"));
  if (!text && !a.race && !roundText && !grid) return null;
  return (
    // En un móvil de pie, por debajo de «Qué hacer aquí» y «Primeros pasos», que le quedaban encima.
    <div className="pointer-events-none absolute inset-x-4 top-[calc(max(1rem,env(safe-area-inset-top))+8.9rem)] flex flex-col items-center gap-2 sm:top-20">
      {a.race && <div className={`${box} display px-4 py-1.5 text-2xl tabular-nums text-neon`}>{formatRaceTime(Math.max(0, now - a.race.t0))}</div>}
      {grid && <RoundPanel r={grid} onSignup={onSignup} />}
      {roundText && <div className={`${box} display px-4 py-1.5 text-lg tabular-nums text-neon`}>{roundText}</div>}
      {text && (
        <div className={`${box} flex max-w-md flex-wrap items-center justify-center gap-x-3 gap-y-1.5 px-4 py-2 text-center text-sm text-cal`}>
          <span>{text}</span>
          {askSignup && <SignupButton onSignup={onSignup} />}
        </div>
      )}
      {note && <div className={`${box} meta max-w-md px-4 py-3 text-center text-sm leading-relaxed text-soft`}>{note}</div>}
    </div>
  );
}
