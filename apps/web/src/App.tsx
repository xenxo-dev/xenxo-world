import { lazy, Suspense, useEffect, useState } from "react";
import type { XRStore } from "@react-three/xr";
import { loadPref, savePref } from "./config";
import { Chat } from "./hud/Chat";
import { CONTROL_PX, useControls } from "./controls";
import { enterFullscreen } from "./fullscreen";
import { TopTools, ViewTools } from "./hud/CameraTools";
import { ActionWheel, FightButtons, KnockoutNotice, PairPrompts, PeopleNotice } from "./hud/PeopleHud";
import { CarButton, CarFixButton, CarNotice, CarSpeed } from "./hud/CarTools";
import { useDrive } from "./world/vehicle/drive-state";
import { People } from "./hud/People";
import { PortalCard, TravelToast } from "./hud/PortalCard";
import { Unavailable } from "./hud/Unavailable";
import { Capacity } from "./hud/Capacity";
import { ActivityHud } from "./hud/ActivityHud";
import { ClimbHud } from "./hud/ClimbHud";
import { TagHud } from "./hud/TagHud";
import { LootCard } from "./hud/WeaponHud";
import { SandboxTools } from "./hud/SandboxTools";
import { GuideButton, GuideCard, NexoTip, TouchHint } from "./hud/GuideCard";
import { FirstSteps } from "./hud/FirstSteps";
import { CineBar, ClipShare, RecNotice } from "./hud/CineBar";
import { useCine } from "./world/cine/state";
import { errorText, placeName, t, useLang } from "./i18n";
import { setGuestName as setSessionGuestName, startSession, teleport, travel } from "./net/session";
import { completeGoogleReturn, refreshSession, useAccount } from "./net/account";
import { DISTRICT_SPAWN, districtOf, parcelArrival, refreshDistricts } from "./net/districts";
import { useWorldVersion, world } from "./net/world-store";
import { Consent, pendingConsent } from "./panel/Consent";
import { MusicPlayer } from "./music/MusicPlayer";
import { Gate } from "./games/Gate";
import { Player as GamePlayer } from "./games/Player";
import { closeGame, openGame, useOpenGame } from "./games/state";
import { gameBySlug, gameRoute } from "./net/games";
import { Panel, type Section } from "./panel/Panel";
import { TouchJoystick } from "./world/TouchJoystick";
import { TouchCarControls } from "./world/TouchCarControls";
import { ambient } from "./world/ambient-audio";
import { graphics } from "./world/graphics";
import { NoGpu } from "./Crash";
import { splashDone, splashProgress } from "./splash";
import { appPath, placeRoute } from "./routes";
import { directPlace } from "./world/guide";
import "./net/campaign";

/**
 * La escena 3D (Three.js, WebXR, cargadores de modelos) se descarga aparte:
 * el panel aparece al instante y la plaza se monta detrás en cuanto llega.
 */
const worldModule = import("./world/World");
void worldModule.then(() => splashProgress(0.45)).catch(() => splashDone());
const World = lazy(() => worldModule.then((m) => ({ default: m.World })));

function randomName() {
  return `${t("guest")}-${Math.floor(Math.random() * 9000 + 1000)}`;
}

function useVRSupported() {
  const [ok, setOk] = useState(false);
  useEffect(() => {
    navigator.xr?.isSessionSupported("immersive-vr").then(setOk).catch(() => setOk(false));
  }, []);
  // Los gráficos lo necesitan saber antes de crear el canvas (su suavizado en las gafas).
  useEffect(() => graphics.setXrCapable(ok), [ok]);
  return ok;
}

/** La tienda XR existe cuando ha llegado el módulo 3D; hasta entonces no se ofrece la VR. */
function useXRStore() {
  const [store, setStore] = useState<XRStore | null>(null);
  useEffect(() => {
    let alive = true;
    worldModule.then((m) => alive && setStore(m.xrStore)).catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  return store;
}

const hudBox = "rounded-xl border border-cal/10 bg-noche/70 backdrop-blur";

export function App() {
  const [inWorld, setInWorld] = useState(false);
  const [panelSection, setPanelSection] = useState<Section>("nexo");
  const [name, setNameState] = useState(() => loadPref("name", randomName()));
  const vr = useVRSupported();
  const xrStore = useXRStore();
  const enterVR = vr && xrStore ? () => void xrStore.enterVR() : null;
  const touch = matchMedia("(pointer: coarse)").matches;
  const driving = useDrive();
  useWorldVersion();
  useLang();
  const user = useAccount();
  const controls = useControls();
  // Entrar al mundo es un gesto: si se pidió en Personalizar, a pantalla completa.
  const enterWorld = () => {
    if (controls.autoFullscreen) void enterFullscreen();
    ambient.unlock(); // el sonido solo puede empezar con un gesto
    setInWorld(true);
  };
  const game = useOpenGame();
  // Un juego abierto (enlace directo a /j/<juego>) va encima del mundo: no se espera a que se dibuje.
  useEffect(() => {
    if (game) splashDone();
  }, [game]);
  // Sonido ambiente: solo en el mundo (no en el panel ni dentro de un juego) y tras un gesto.
  useEffect(() => ambient.setActive(inWorld && !game), [inWorld, game]);
  useEffect(() => {
    const unlock = () => ambient.unlock();
    window.addEventListener("pointerdown", unlock, { once: true });
    window.addEventListener("keydown", unlock, { once: true });
    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
    };
  }, []);

  // La plaza se ve viva detrás del panel desde el primer segundo.
  // Vuelta de Google: termina el acceso y abre Personalizar con el resultado.
  const [authNotice, setAuthNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  // «Entrar con xenxo»: un juego pide la identidad (?autorizar=… lo pone /oidc/authorize).
  const [consent, setConsent] = useState(() => {
    const q = new URLSearchParams(location.search);
    const request = q.get("autorizar") ?? pendingConsent();
    const error = q.get("autorizar_error");
    return request || error ? { request, error } : null;
  });
  useEffect(() => {
    void completeGoogleReturn().then((r) => {
      if (!r.returned) return void refreshSession();
      setPanelSection("account");
      if (r.error) setAuthNotice({ tone: "error", text: errorText({ code: r.error }) });
      else if (r.linked) setAuthNotice({ tone: "ok", text: t("account.googleLinkedOk") });
    });
  }, []);

  useEffect(() => {
    // xenxo.io/d/<distrito>[/<sitio>]: directo allí. Los distritos del sistema y la plaza se saben
    // sin preguntar (se entra sin pasar por el nexo); los de la comunidad, al llegar la lista.
    const place = placeRoute();
    const direct = place ? directPlace(place.district, place.spot) : null;
    if (place) history.replaceState(history.state, "", `/${location.search}${location.hash}`);
    if (direct && direct !== "soon") {
      teleport(direct.p, direct.yaw);
      world.beginTravel(direct.chunk);
      setInWorld(true);
      void startSession(name, direct.chunk);
    } else void startSession(name);
    if (place && !direct) {
      void refreshDistricts().then((list) => {
        const d = list.find((x) => x.id === place.district && x.community);
        if (!d) return;
        travel(d.chunk_id, DISTRICT_SPAWN, 0);
        setInWorld(true);
      });
    }
    // xenxo.io/j/<juego>: delante de su portal y con su aviso previo abierto.
    const slug = gameRoute(appPath());
    if (slug) {
      history.replaceState(history.state, "", `/${location.search}${location.hash}`);
      void gameBySlug(slug).then(async (p) => {
        if (!p) return setAuthNotice({ tone: "error", text: t("gate.notFound") });
        const districts = await refreshDistricts();
        const d = districts.find((x) => x.id === p.district);
        const parcel = d?.parcels.find((x) => x.project_id === p.id);
        if (d && parcel) {
          const a = parcelArrival(parcel);
          travel(d.chunk_id, a.p, a.yaw);
          setInWorld(true);
        }
        openGame(p);
      });
    }
    // Vuelta desde un juego (xenxo.back() del SDK): ?volver=<proyecto> → delante de su portal.
    const q = new URLSearchParams(location.search);
    const back = q.get("volver");
    if (back !== null) {
      q.delete("volver");
      history.replaceState(history.state, "", `${location.pathname}${q.size ? `?${q}` : ""}${location.hash}`);
      if (/^[A-Za-z0-9_-]{4,40}$/.test(back)) {
        void refreshDistricts().then((districts) => {
          for (const d of districts) {
            const parcel = d.parcels.find((p) => p.project_id === back);
            if (!parcel || !districtOf(d.id)) continue;
            const a = parcelArrival(parcel);
            travel(d.chunk_id, a.p, a.yaw);
            setInWorld(true);
            return;
          }
        });
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Modo cine (tecla K): el HUD se cambia por la barra de rodaje.
  const cineOn = useCine().on;

  const setName = (n: string) => {
    setNameState(n);
    savePref("name", n);
    setSessionGuestName(n);
  };

  return (
    <div className="relative h-dvh w-full overflow-hidden bg-noche text-cal">
      <NoGpu active={inWorld && !game}>
        <Suspense fallback={null}>
          <World active={inWorld && !game} paused={game?.stage === "play"} />
        </Suspense>
      </NoGpu>

      {game?.stage === "gate" && game.project.game && (
        <Gate
          open={game}
          onSignIn={() => {
            closeGame();
            setPanelSection("account");
            setInWorld(false);
          }}
        />
      )}
      {game?.stage === "play" && <GamePlayer open={game} />}

      {consent && <Consent request={consent.request} error={consent.error} onClose={() => setConsent(null)} />}

      {/* La música del grupo cerrado: montada aquí sigue sonando al cambiar de lugar o volver al panel. */}
      <MusicPlayer hidden={(inWorld && cineOn) || game?.stage === "play" || !!consent} />

      {!inWorld && (
        <Panel
          section={panelSection}
          onSection={setPanelSection}
          onEnter={enterWorld}
          onEnterVR={enterVR}
          guestName={name}
          setGuestName={setName}
          authNotice={authNotice}
        />
      )}

      {/* Modo cine (tecla K): sin HUD, solo la barra de rodaje. */}
      {inWorld && cineOn && (
        <div className="pointer-events-none absolute inset-0">
          <CineBar />
          <RecNotice />
          <ClipShare />
        </div>
      )}
      {inWorld && !cineOn && (
        <div className="pointer-events-none absolute inset-0">
          <RecNotice />
          <ClipShare />
          <div className={`pointer-events-auto absolute left-4 top-[max(1rem,env(safe-area-inset-top))] flex items-center gap-3 px-3 py-2 text-sm ${hudBox}`}>
            <button onClick={() => setInWorld(false)} className="text-cal/80 hover:text-cal" aria-label={t("hud.backLabel")}>
              {t("hud.back")}
            </button>
            {/* En el nexo se va en solitario: ni gente ni chat. */}
            {!world.solo && (
              <>
                <span className="h-4 w-px bg-cal/15" />
                <People selfName={user?.display_name ?? name} selfNo={user?.player_no ?? null} />
              </>
            )}
          </div>
          <TopTools onVR={enterVR} />
          {!world.solo && (
            <Chat
              touch={touch}
              onSignup={() => {
                setPanelSection("account");
                setInWorld(false);
              }}
            />
          )}
          <PortalCard />
          <TravelToast />
          <Unavailable />
          <Capacity />
          <ActivityHud
            onSignup={() => {
              setPanelSection("account");
              setInWorld(false);
            }}
          />
          <TagHud />
          <ClimbHud touch={touch} />
          <LootCard />
          <SandboxTools />
          <GuideButton />
          <FirstSteps
            onSignup={() => {
              setPanelSection("account");
              setInWorld(false);
            }}
          />
          <GuideCard />
          <NexoTip />
          {touch && !driving.on && <TouchHint />}
          {/* Primera persona y gestos en una fila; en táctil, por encima del botón de saltar (o del
              joystick, si va a la derecha). */}
          <div
            className={`pointer-events-auto absolute flex gap-1.5 ${touch && controls.hand === "right" ? "left-4" : "right-4"} ${touch ? "" : "bottom-5"}`}
            style={touch ? { bottom: `calc(max(1.5rem, env(safe-area-inset-bottom)) + ${CONTROL_PX[controls.size].stick + 16}px)` } : undefined}
          >
            <ViewTools touch={touch} />
            <div className="flex gap-1.5" style={touch ? { opacity: controls.opacity } : undefined}>
              <CarFixButton touch={touch} />
              <CarButton touch={touch} />
            </div>
            {!driving.on && (
              <div className="flex gap-1.5" style={touch ? { opacity: controls.opacity } : undefined}>
                {!world.solo && <FightButtons touch={touch} />}
                {controls.showEmotes && <ActionWheel solo={world.solo} touch={touch} />}
              </div>
            )}
          </div>
          {!world.solo && <PairPrompts />}
          <PeopleNotice />
          {!world.solo && <KnockoutNotice />}
          <CarNotice className={`absolute left-1/2 top-24 -translate-x-1/2 px-3 py-1.5 text-center text-sm text-cal ${hudBox}`} />
          {/* En pantallas estrechas, por debajo de la fila de arriba (si no, tapa a la gente del lugar). */}
          <CarSpeed className={`absolute left-1/2 top-[calc(max(1rem,env(safe-area-inset-top))+3.5rem)] -translate-x-1/2 px-3 py-1 sm:top-[max(1rem,env(safe-area-inset-top))] ${hudBox}`} />
          {touch ? (
            driving.on ? <TouchCarControls /> : <TouchJoystick />
          ) : (
            <p className={`absolute bottom-5 left-1/2 -translate-x-1/2 px-3 py-1.5 text-center text-xs text-cal/70 ${hudBox}`}>
              {driving.on ? t("car.hint") : t("hud.desktopHint")}
              {!driving.on && (
                <span className="block text-cal/45">
                  {t(controls.autoRun ? "hud.shiftWalk" : "hud.shiftRun")} · {t("hud.keys")}
                </span>
              )}
              {!driving.on && world.parkour && <span className="block text-neon-suave/80">{t("hud.keysParkour")}</span>}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
