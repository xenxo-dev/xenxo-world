/**
 * El configurador de fundas: base, cuerpo, cara, piel, pelo, ropa (con estampados e imágenes) y
 * acabados sintéticos o robóticos, con vista 3D al momento. Monta la funda en el navegador (fundas/),
 * la exporta a VRM con su receta dentro y la sube como cualquier otra.
 * Se carga aparte (Three.js y el kit) y solo cuando se abre.
 */
import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import { createPortal } from "react-dom";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { OrbitControls } from "@react-three/drei";
import * as THREE from "three";
import { checkBudget, inspectGlb } from "@xenxo/assets";
import { errorText, t, useLang, type Key } from "../i18n";
import { removeSkin, setAvatar, uploadModel, useAccount } from "../net/account";
import { loadKit, type Kit } from "../fundas/kit";
import { CLOTH_COLORS, cleanRecipe, defaultRecipe, EYE_SWATCH, HAIR_COLORS, PATTERNS, type Recipe, type Slot } from "../fundas/recipe";
import { buildPreview } from "../fundas/three";
import { cleanLp, defaultLp, isLp, lpCode, randomLp, type LpRecipe } from "../fundas/lowpoly/recipe";
import { setGuestLp } from "../world/presets";
import { reconnect } from "../net/session";
import { disposeLp, lpPreview } from "../fundas/lowpoly/three";
import { LowPolyTab, LP_TABS, type LpTab } from "./FundaLowPoly";
import { Button, Notice } from "./ui";
import { Chip, PartGrid, Section, Sliders, Swatches, type Setter } from "./funda-ui";
import { Customize, preset, PRESETS, SkinTab, SynthTab } from "./FundaLooks";
import { ACTS, buildMoving, type Act, type MovingFunda } from "../fundas/motion";
import { DiceIcon, PlayIcon, ResetIcon, StopIcon } from "../hud/icons";
import { coverWorld } from "../world/cover";

type Tab = "base" | "body" | "face" | "skin" | "hair" | "clothes" | "synth" | LpTab;
const TABS: Tab[] = ["base", "body", "face", "skin", "hair", "clothes", "synth"];
/** Los dos estilos: el realista (MakeHuman) y el de «El Bloque» (fundas/lowpoly/). */
type Style = "real" | "lp";
const FACE_GROUPS: Record<string, string[]> = {
  head: ["head_width", "head_height", "head_depth", "head_fat", "head_round", "head_oval", "forehead", "forehead_slope"],
  eyes: ["eye_size", "eye_height", "eye_dist", "eye_angle", "eye_fold", "brow_height", "brow_angle"],
  nose: ["nose_width", "nose_length", "nose_depth", "nose_bridge", "nose_tip", "nostrils"],
  mouth: ["mouth_width", "mouth_height", "lip_upper", "lip_lower", "mouth_corners"],
  jaw: ["cheekbones", "cheeks", "jaw_width", "jaw_angle", "chin_height", "chin_forward", "chin_cleft"],
  ears: ["ear_size", "ear_out", "ear_point", "neck_width"],
};
const CLOTH_SLOTS: Slot[] = ["outfit", "top", "bottom", "shoes", "hat", "glasses", "gloves"];
/** Botones cuadrados sobre la vista (acercar, alejar y, con poco sitio, al azar y neutro). */
const viewButton = "grid h-9 w-9 place-items-center rounded-xl border border-cal/10 bg-noche/70 text-lg text-cal/85 backdrop-blur hover:text-neon";

export interface FundaEditing {
  hash: string;
  recipe: Recipe | LpRecipe;
  label: string;
}

/**
 * `start`: abrir en el estilo de «El Bloque» con esa receta (un personaje de la serie, desde el armario).
 * `onWorn`: quien no tiene cuenta se ha puesto la de «El Bloque» (se guarda en el navegador, sin subir nada).
 */
export default function FundaStudio({ onClose, onSaved, onWorn, editing, start, full }: { onClose: () => void; onSaved: (hash: string) => void; onWorn?: () => void; editing?: FundaEditing | null; start?: LpRecipe | null; full: boolean }) {
  useLang();
  const user = useAccount();
  const [kit, setKit] = useState<Kit | null>(null);
  const editingLp = isLp(editing?.recipe) ? editing.recipe : (start ?? null);
  const [style, setStyle] = useState<Style>(editingLp ? "lp" : "real");
  const [recipe, setRecipe] = useState<Recipe>(() => (editing && !isLp(editing.recipe) ? editing.recipe : defaultRecipe("f")));
  const [lp, setLp] = useState<LpRecipe>(() => (editingLp ? cleanLp(editingLp) : defaultLp()));
  const [tab, setTab] = useState<Tab>(editingLp ? "lpbase" : "base");
  const [group, setGroup] = useState<string>("head");
  const [name, setName] = useState(editing?.label ?? "");
  const [state, setState] = useState<"idle" | "saving" | "error" | "saved">("idle");
  const [error, setError] = useState("");
  const [model, setModel] = useState<{ group: THREE.Group; tris: number; top: number; lp?: boolean; faceDist?: number } | null>(null);
  const [cam, setCam] = useState<CamCmd>({ view: "body", n: 0, zoom: 1 });
  // El kit no llega (sin él no hay nada que montar) o la última vista no salió. Las dos cosas se
  // pueden reintentar, y la segunda se quita sola en cuanto una vista sale bien: en un móvil con
  // mala cobertura, un archivo que falla una vez no deja el configurador roto.
  const [kitFailed, setKitFailed] = useState(false);
  const [buildFailed, setBuildFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // Ver la funda en movimiento (con las animaciones del mundo).
  const [moving, setMoving] = useState(false);
  const [act, setAct] = useState<Act>("walk");

  // Tapa toda la pantalla: lo de detrás (el mundo) no se dibuja mientras esté abierto.
  useEffect(() => coverWorld(), []);

  useEffect(() => {
    let alive = true;
    setKitFailed(false);
    loadKit()
      .then((k) => {
        if (!alive) return;
        setKit(k);
        setRecipe((r) => cleanRecipe(r, k));
      })
      .catch(() => alive && setKitFailed(true));
    return () => {
      alive = false;
    };
  }, [attempt]);

  // La vista previa se rehace al cambiar la receta, con un respiro mientras se arrastra un ajuste.
  // De una en una y siempre la última: lo que cambia mientras se monta una espera a que acabe (en un
  // móvil, dos montándose a la vez se pisan y todo va a tirones).
  const want = useRef<Recipe | LpRecipe | null>(null);
  const building = useRef(false);
  const open = useRef(true);
  const pump = useCallback(() => {
    const r = want.current;
    if (building.current || !r || !open.current) return;
    want.current = null;
    building.current = true;
    // La de «El Bloque» se monta al momento (sin kit que cargar); la realista, con el kit.
    const next = isLp(r) ? Promise.resolve().then(() => ({ ...lpPreview(r), lp: true })) : buildPreview(r);
    next
      .then((m) => {
        if (!open.current) return dropModel(m);
        setBuildFailed(false);
        setModel((old) => {
          if (old) dropModel(old);
          return m;
        });
      })
      .catch(() => open.current && setBuildFailed(true))
      .finally(() => {
        building.current = false;
        pump();
      });
  }, []);
  useEffect(() => {
    if (style === "real" && !kit) return;
    want.current = style === "lp" ? lp : recipe;
    const id = window.setTimeout(pump, 70);
    return () => window.clearTimeout(id);
  }, [style, recipe, lp, kit, attempt, pump]);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
      want.current = null;
      setModel((old) => (old && dropModel(old), null));
    };
  }, []);

  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);

  const set = (fn: (r: Recipe) => Recipe) => setRecipe((r) => (kit ? cleanRecipe(fn(r), kit) : fn(r)));
  const setL = (fn: (r: LpRecipe) => LpRecipe) => setLp((r) => cleanLp(fn(r)));
  const random = () => (style === "lp" ? setLp(randomLp()) : kit && setRecipe(randomRecipe(kit, recipe.base)));
  const neutral = () => (style === "lp" ? setL((r) => ({ ...r, body: {} })) : set((r) => ({ ...r, body: {}, face: {} })));
  const pickStyle = (s: Style) => {
    if (s === style) return;
    setStyle(s);
    setTab(s === "lp" ? "lpbase" : "base");
  };
  const ready = style === "lp" || !!kit;
  // La pestaña elige la vista (cara para la cara y el pelo); los botones la cambian cuando se quiera.
  useEffect(() => setCam((c) => ({ ...c, view: tab === "face" || tab === "hair" || tab === "skin" || tab === "lpface" || tab === "lphair" ? "face" : "body" })), [tab]);
  // Cada pestaña empieza por arriba (la lista es la misma caja para todas).
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => void list.current?.scrollTo({ top: 0 }), [tab]);
  const zoom = (f: number) => setCam((c) => ({ ...c, n: c.n + 1, zoom: f }));

  // Sin cuenta, la de «El Bloque» se lleva igual: su código va en la sesión y cada cliente la monta.
  const wearAsGuest = () => {
    setGuestLp(lpCode(lp));
    reconnect();
    setState("saved");
    onWorn?.();
  };

  const save = async () => {
    if (!ready || !user) return;
    setState("saving");
    setError("");
    try {
      const { exportFunda, exportLp } = await import("../fundas/export-vrm");
      const label = name.trim() || t("funda.title");
      const f = style === "lp" ? await exportLp(lp) : await exportFunda(recipe);
      const report = inspectGlb(f.bytes);
      const problems = checkBudget(report, "avatar");
      if (problems.length) throw new Error(t("funda.error"));
      const up = await uploadModel({ bytes: f.bytes, report, notes: [], problems }, "avatar");
      // Al editar, la nueva ocupa el sitio de la anterior.
      if (editing && editing.hash !== up.hash) await removeSkin(editing.hash);
      await setAvatar(up.hash, label.slice(0, 32));
      setState("saved");
      onSaved(up.hash);
    } catch (e) {
      setState("error");
      setError(errorText(e));
    }
  };

  const body = (
    // En un móvil: de pie, la vista arriba y los controles debajo; tumbado, lado a lado (`duo`). Nada
    // puede medir más que la pantalla (columnas con mínimo 0) y se respetan la muesca y la barra de
    // gestos del teléfono (la página ocupa toda la pantalla: viewport-fit=cover).
    <div
      className="fixed inset-0 z-50 flex flex-col bg-noche pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] pt-[env(safe-area-inset-top)] text-cal"
      role="dialog"
      aria-modal="true"
      aria-label={t("funda.title")}
    >
      <header className="flex shrink-0 items-center gap-3 border-b border-cal/10 px-4 py-3 tight:py-1">
        <h2 className="display min-w-0 truncate text-base font-semibold sm:text-lg">{t("funda.title")}</h2>
        {model && <span className="meta hidden shrink-0 text-xs text-cal/45 sm:inline">{t("funda.tris", { tris: model.tris })}</span>}
        <button onClick={onClose} className="ml-auto shrink-0 rounded-lg px-3 py-2 text-sm text-cal/70 hover:bg-cal/10 hover:text-cal">
          {t("funda.close")}
        </button>
      </header>
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(10.5rem,40%)_minmax(0,1fr)] duo:grid-cols-[minmax(40%,1fr)_minmax(17rem,26rem)] duo:grid-rows-[minmax(0,1fr)]">
        {/* Vista 3D (y, con poco sitio, los movimientos en una fila debajo, para no tapar los pies) */}
        <div className="flex min-h-0 min-w-0 flex-col">
          <div className="@container relative min-h-0 flex-1 bg-[radial-gradient(circle_at_50%_70%,rgb(62_230_255/0.12),transparent_65%)]">
            <Canvas dpr={[1, 1.75]} camera={{ position: [0, 1.0, 4.4], fov: 28 }} gl={{ antialias: true, alpha: true }}>
              <StudioEnv />
              <hemisphereLight args={["#dfe9ff", "#20182c", 1.2]} />
              <directionalLight position={[1.5, 3, 3]} intensity={2.1} />
              <directionalLight position={[-2.5, 1.6, -1.5]} intensity={1.2} color="#9beaff" />
              <Suspense fallback={null}>{moving ? <MovingModel r={style === "lp" ? lp : recipe} act={act} still={model?.group ?? null} /> : model && <primitive object={model.group} />}</Suspense>
              <Floor />
              <CameraRig cmd={cam} top={model?.top ?? 1.7} faceDist={model?.faceDist} />
            </Canvas>
            {!model && !(kitFailed && style === "real") && !buildFailed && <p className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-cal/50">{t("funda.loading")}</p>}
            {((kitFailed && style === "real") || buildFailed) && (
              <div role="alert" className={`absolute inset-x-0 flex flex-col items-center gap-2 p-4 text-center text-sm text-red-200 ${model ? "bottom-10" : "inset-y-0 justify-center"}`}>
                <p className="rounded-lg bg-noche/80 px-3 py-1.5 backdrop-blur">{t(kitFailed && style === "real" ? "funda.kitError" : "funda.error")}</p>
                <Button onClick={() => setAttempt((n) => n + 1)} className="!py-1.5 text-xs">
                  {t("funda.retry")}
                </Button>
              </div>
            )}
            {!moving && <p className="pointer-events-none absolute bottom-2 left-3 text-xs text-cal/40 tight:hidden">{t("funda.dragHint")}</p>}
            <div className="absolute left-3 top-3">
              <button
                onClick={() => {
                  setMoving((m) => !m);
                  setCam((c) => ({ ...c, view: "body" }));
                }}
                aria-pressed={moving}
                aria-label={moving ? t("funda.motion.stop") : t("funda.motion.start")}
                className={`flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs backdrop-blur ${moving ? "border-neon/60 bg-neon/15 text-neon" : "border-cal/10 bg-noche/70 text-cal/80 hover:text-neon"}`}
              >
                {moving ? <StopIcon /> : <PlayIcon />}
                {/* Con la vista estrecha (un móvil tumbado), solo el icono: si no, pisa los botones de la derecha. */}
                <span className="hidden @xs:inline">{moving ? t("funda.motion.stop") : t("funda.motion.start")}</span>
              </button>
            </div>
            {moving && (
              <div className="absolute inset-x-2 bottom-8 flex flex-wrap justify-center gap-1 tight:hidden" role="group" aria-label={t("funda.motion.acts")}>
                <Acts act={act} onPick={setAct} />
              </div>
            )}
            <div className="absolute right-3 top-3 flex flex-col gap-1.5">
              {/* Con la vista muy estrecha (un móvil pequeño tumbado), una opción sobre otra: así no tapa la cabeza. */}
              <div className="ml-auto flex overflow-hidden rounded-xl border border-cal/10 bg-noche/70 text-xs backdrop-blur @max-xs:flex-col">
                {(["body", "face"] as const).map((v) => (
                  <button key={v} onClick={() => setCam((c) => ({ ...c, view: v }))} aria-pressed={cam.view === v} className={`px-3 py-1.5 ${cam.view === v ? "bg-neon/15 text-neon" : "text-cal/70 hover:text-cal"}`}>
                    {t(`funda.view.${v}` as Key)}
                  </button>
                ))}
              </div>
              <div className="ml-auto flex gap-1.5">
                <button onClick={() => zoom(0.75)} aria-label={t("funda.zoomIn")} title={t("funda.zoomIn")} className={viewButton}>
                  +
                </button>
                <button onClick={() => zoom(1.33)} aria-label={t("funda.zoomOut")} title={t("funda.zoomOut")} className={viewButton}>
                  −
                </button>
              </div>
              {/* Con poco sitio, «al azar» y «neutro» van aquí (en el pie solo queda guardar). */}
              <div className="ml-auto hidden gap-1.5 tight:flex">
                <button onClick={random} aria-label={t("funda.random")} title={t("funda.random")} className={viewButton}>
                  <DiceIcon />
                </button>
                <button onClick={neutral} aria-label={t("funda.reset")} title={t("funda.reset")} className={viewButton}>
                  <ResetIcon />
                </button>
              </div>
            </div>
          </div>
          {moving && (
            <div className="tab-strip hidden shrink-0 gap-1 border-t border-cal/10 p-2 pr-7 tight:flex" role="group" aria-label={t("funda.motion.acts")}>
              <Acts act={act} onPick={setAct} />
            </div>
          )}
        </div>
        {/* Controles */}
        <div className="flex min-h-0 min-w-0 flex-col border-t border-cal/10 duo:border-l duo:border-t-0">
          {/* El estilo: realista o el de «El Bloque» (los personajes de nuestra serie). */}
          <div role="group" aria-label={t("funda.style")} className="flex shrink-0 items-center gap-1.5 border-b border-cal/10 px-3 py-2 tight:py-1.5">
            <span className="mr-1 text-xs text-cal/50">{t("funda.style")}</span>
            {(["real", "lp"] as const).map((s) => (
              <Chip key={s} on={style === s} onClick={() => pickStyle(s)}>
                {t(`funda.style.${s}` as Key)}
              </Chip>
            ))}
          </div>
          {/* Si no caben todas, la fila se desliza con el dedo y la elegida se trae al centro. */}
          <div role="tablist" className="tab-strip flex shrink-0 gap-0.5 border-b border-cal/10 p-2 pr-7">
            {(style === "lp" ? LP_TABS : TABS).map((id) => (
              <button
                key={id}
                role="tab"
                aria-selected={tab === id}
                onClick={(e) => {
                  setTab(id);
                  e.currentTarget.scrollIntoView({ block: "nearest", inline: "center", behavior: "smooth" });
                }}
                className={`shrink-0 rounded-lg px-2 py-1.5 text-sm tight:px-3 tight:py-2 ${tab === id ? "bg-neon/15 text-neon" : "text-cal/65 hover:text-cal"}`}
              >
                {t(`funda.tab.${id}` as Key)}
              </button>
            ))}
          </div>
          <div ref={list} className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 tight:p-3">
            {style === "lp" ? (
              <LowPolyTab tab={(LP_TABS as readonly string[]).includes(tab) ? (tab as LpTab) : "lpbase"} r={lp} set={setL} />
            ) : !kit ? null : tab === "base" ? (
              <>
                <FromPhoto kit={kit} r={recipe} set={set} />
                <BaseTab kit={kit} r={recipe} set={set} />
              </>
            ) : tab === "body" ? (
              <>
                <Section title={t("funda.build")}>
                  <Sliders ids={kit.body} values={recipe.body} label={(id) => t(`funda.body.${id}` as Key)} onChange={(id, v) => set((r) => ({ ...r, body: { ...r.body, [id]: v } }))} />
                </Section>
                {kit.detail?.length ? (
                  <Section title={t("funda.detail")}>
                    <Sliders ids={kit.detail} values={recipe.body} label={(id) => t(`funda.body.${id}` as Key)} onChange={(id, v) => set((r) => ({ ...r, body: { ...r.body, [id]: v } }))} />
                  </Section>
                ) : null}
              </>
            ) : tab === "skin" ? (
              <SkinTab r={recipe} set={set} />
            ) : tab === "synth" ? (
              <SynthTab kit={kit} r={recipe} set={set} />
            ) : tab === "face" ? (
              <>
                <div className="mb-3 flex flex-wrap gap-1">
                  {Object.keys(FACE_GROUPS).map((g) => (
                    <Chip key={g} on={group === g} onClick={() => setGroup(g)}>
                      {t(`funda.group.${g}` as Key)}
                    </Chip>
                  ))}
                </div>
                <Sliders ids={FACE_GROUPS[group]!.filter((id) => kit.face.includes(id))} values={recipe.face} label={(id) => t(`funda.face.${id}` as Key)} onChange={(id, v) => set((r) => ({ ...r, face: { ...r.face, [id]: v } }))} />
              </>
            ) : tab === "hair" ? (
              <HairTab kit={kit} r={recipe} set={set} />
            ) : (
              <ClothesTab kit={kit} r={recipe} set={set} />
            )}
          </div>
          <footer className="shrink-0 border-t border-cal/10 p-3 tight:p-2">
            <div className="mb-2 flex gap-2 tight:hidden">
              <Button onClick={random} className="flex-1 !py-1.5 text-xs">
                {t("funda.random")}
              </Button>
              <Button onClick={neutral} className="flex-1 !py-1.5 text-xs">
                {t("funda.reset")}
              </Button>
            </div>
            {user ? (
              <div className="flex items-end gap-2">
                <div className="min-w-0 flex-1">
                  {/* Con poco sitio, el rótulo va dentro de la casilla. */}
                  <label htmlFor="funda-name" className="mb-1 block text-xs text-cal/60 tight:sr-only">
                    {t("funda.name")}
                  </label>
                  <input
                    id="funda-name"
                    value={name}
                    maxLength={32}
                    placeholder={t("funda.name")}
                    enterKeyHint="done"
                    onChange={(e) => setName(e.target.value)}
                    className="w-full rounded-xl border border-cal/10 bg-cal/5 px-3 py-2 text-cal outline-none placeholder:text-transparent focus:border-neon tight:placeholder:text-cal/35"
                  />
                </div>
                <Button variant="primary" className="shrink-0" disabled={!ready || !model || state === "saving" || (full && !editing)} onClick={() => void save()}>
                  {state === "saving" ? t("funda.saving") : t("funda.save")}
                </Button>
              </div>
            ) : style === "lp" ? (
              <div className="flex items-center gap-3">
                <p className="min-w-0 flex-1 text-xs text-cal/70">{t("funda.lp.guestNote")}</p>
                <Button variant="primary" className="shrink-0" disabled={!model} onClick={wearAsGuest}>
                  {t("funda.lp.wearGuest")}
                </Button>
              </div>
            ) : (
              <p className="text-xs text-cal/70">{t("funda.needAccountLp")}</p>
            )}
            {user && full && !editing && <Notice>{t("funda.full")}</Notice>}
            {state === "error" && <Notice tone="error">{error}</Notice>}
            {state === "saved" && <Notice tone="ok">{t("funda.saved")}</Notice>}
            <p className="mt-2 text-[11px] text-cal/35 tight:hidden">{t(style === "lp" ? "funda.lp.credit" : "funda.credit")}</p>
          </footer>
        </div>
      </div>
    </div>
  );
  return createPortal(body, document.body);
}

/** Lo que se le puede ver hacer a la funda en movimiento. */
function Acts({ act, onPick }: { act: Act; onPick: (a: Act) => void }) {
  return (
    <>
      {ACTS.map((a) => (
        <button
          key={a}
          onClick={(e) => {
            onPick(a);
            e.currentTarget.scrollIntoView({ block: "nearest", inline: "center", behavior: "smooth" });
          }}
          aria-pressed={act === a}
          className={`shrink-0 rounded-full border px-2.5 py-1 text-xs backdrop-blur pointer-coarse:py-1.5 ${act === a ? "border-neon/60 bg-neon/15 text-neon" : "border-cal/15 bg-noche/70 text-cal/75 hover:text-cal"}`}
        >
          {t(`funda.motion.${a}` as Key)}
        </button>
      ))}
    </>
  );
}

/** Quita una vista previa: la de «El Bloque» lleva sus texturas (la cara); la realista las deja en su caché. */
function dropModel(m: { group: THREE.Group; lp?: boolean }) {
  if (m.lp) disposeLp(m.group);
  else dispose(m.group);
}

function dispose(g: THREE.Group) {
  g.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    m.geometry.dispose();
    (m.material as THREE.Material).dispose(); // las texturas quedan en su caché (three.ts)
  });
}

const _off = new THREE.Vector3();
const _goal = new THREE.Vector3();

type View = "face" | "body";
/** Órdenes de la vista para la cámara (botones de zoom y de cara/cuerpo). */
export interface CamCmd {
  view: View;
  /** Se incrementa con cada pulsación de zoom; `zoom` es el factor de esa pulsación. */
  n: number;
  zoom: number;
}

/**
 * Cámara: va sola a la cara o al cuerpo entero (según la pestaña o los botones) a la altura real de
 * la funda; luego queda libre para girar, acercar o alejar (rueda, pellizco o botones) y desplazar.
 * `faceDist`: a qué distancia se ve la cara (la de «El Bloque», con su cabeza grande, desde más lejos).
 */
function CameraRig({ cmd, top, faceDist = 0.95 }: { cmd: CamCmd; top: number; faceDist?: number }) {
  const controls = useRef<ComponentRef<typeof OrbitControls>>(null);
  const { camera } = useThree();
  const goal = useRef({ y: 0.9, dist: 4.4, active: true, level: true });
  const last = useRef({ view: "", top: 0, n: -1, faceDist: 0 });
  useEffect(() => {
    const c = controls.current;
    const g = goal.current;
    const l = last.current;
    if (cmd.view !== l.view || Math.abs(top - l.top) > 0.01 || Math.abs(faceDist - l.faceDist) > 0.01) {
      // La cara: a la altura de los ojos (unos 11 cm bajo lo alto de la cabeza).
      g.y = cmd.view === "face" ? top - 0.11 : top * 0.52;
      g.dist = cmd.view === "face" ? faceDist : Math.max(3, top * 2.65);
      g.active = true;
      g.level = true;
    } else if (cmd.n !== l.n && c) {
      g.y = c.target.y;
      g.dist = Math.min(7, Math.max(0.35, camera.position.distanceTo(c.target) * cmd.zoom));
      g.active = true;
      g.level = false;
    }
    last.current = { view: cmd.view, top, n: cmd.n, faceDist };
  }, [cmd, top, faceDist, camera]);
  useFrame((_, dt) => {
    const c = controls.current;
    const g = goal.current;
    if (!c || !g.active) return;
    const k = Math.min(1, dt * 6);
    _goal.set(0, g.y, 0);
    c.target.lerp(_goal, k);
    const off = _off.copy(camera.position).sub(c.target);
    const d = off.length();
    // Al cambiar de vista, la cámara vuelve a la altura de lo que mira (de frente, no desde arriba).
    if (g.level) off.y += (d * 0.06 - off.y) * k;
    off.setLength(d + (g.dist - d) * k);
    camera.position.copy(c.target).add(off);
    c.update();
    if (c.target.distanceTo(_goal) < 0.002 && Math.abs(d - g.dist) < 0.004 && (!g.level || Math.abs(off.y - d * 0.06) < 0.004)) g.active = false;
  });
  return (
    <OrbitControls
      ref={controls}
      enablePan
      screenSpacePanning
      enableZoom
      zoomSpeed={0.8}
      minDistance={0.35}
      maxDistance={7}
      minPolarAngle={Math.PI / 4}
      maxPolarAngle={Math.PI / 1.7}
      onStart={() => (goal.current.active = false)}
      onChange={() => {
        // Que el centro no se salga de la funda al desplazar.
        const c = controls.current;
        if (!c) return;
        c.target.x = Math.max(-0.6, Math.min(0.6, c.target.x));
        c.target.z = Math.max(-0.4, Math.min(0.4, c.target.z));
        c.target.y = Math.max(0.05, Math.min(top + 0.1, c.target.y));
      }}
    />
  );
}

/**
 * La funda en movimiento (fundas/motion.ts): se monta con esqueleto y se anima con las animaciones
 * del mundo. Al cambiar la receta se vuelve a montar (con un respiro) y la nueva sustituye a la
 * anterior cuando ya se mueve; mientras tanto se ve la vista previa quieta.
 */
function MovingModel({ r, act, still }: { r: Recipe | LpRecipe; act: Act; still: THREE.Group | null }) {
  const shown = useRef<MovingFunda | null>(null);
  const pending = useRef<MovingFunda | null>(null);
  const latest = useRef(0);
  const [, redraw] = useState(0);
  useEffect(() => {
    const n = ++latest.current;
    const id = window.setTimeout(
      () => {
        buildMoving(r)
          .then((m) => {
            if (n !== latest.current) return m.dispose();
            pending.current?.dispose();
            pending.current = m;
          })
          .catch(() => {});
      },
      shown.current ? 300 : 0,
    );
    return () => window.clearTimeout(id);
  }, [r]);
  useEffect(
    () => () => {
      latest.current++;
      shown.current?.dispose();
      pending.current?.dispose();
      shown.current = pending.current = null;
    },
    [],
  );
  useFrame((_, delta) => {
    const dt = Math.min(delta, 0.1);
    const p = pending.current;
    if (p) {
      p.update(dt, act);
      if (p.ready()) {
        shown.current?.dispose();
        shown.current = p;
        pending.current = null;
        redraw((x) => x + 1);
      }
    }
    shown.current?.update(dt, act);
  });
  if (shown.current) return <primitive object={shown.current.root} />;
  return still ? <primitive object={still} /> : null;
}

/** Reflejos para los acabados de metal: un estudio neutro hecho en la GPU (como en el mundo). */
function StudioEnv() {
  const gl = useThree((st) => st.gl);
  const scene = useThree((st) => st.scene);
  const env = useMemo(() => {
    const pm = new THREE.PMREMGenerator(gl);
    const tex = pm.fromScene(new RoomEnvironment(), 0.04).texture;
    pm.dispose();
    return tex;
  }, [gl]);
  useEffect(() => {
    scene.environment = env;
    scene.environmentIntensity = 0.75;
    return () => {
      scene.environment = null;
      env.dispose();
    };
  }, [scene, env]);
  return null;
}

function Floor() {
  return (
    <group>
      <mesh rotation-x={-Math.PI / 2} position-y={0.002}>
        <ringGeometry args={[0.62, 0.66, 64]} />
        <meshBasicMaterial color="#3ee6ff" toneMapped={false} />
      </mesh>
      <mesh rotation-x={-Math.PI / 2}>
        <circleGeometry args={[0.62, 64]} />
        <meshBasicMaterial color="#0b1220" transparent opacity={0.85} />
      </mesh>
    </group>
  );
}



/**
 * Funda desde una foto (opcional): se analiza en el dispositivo (fundas/photo.ts) y propone cara,
 * piel, ojos y pelo. La foto no se envía ni se guarda.
 */
function FromPhoto({ kit, r, set }: { kit: Kit; r: Recipe; set: Setter }) {
  const [state, setState] = useState<"idle" | "working" | "done" | "no_face" | "turned" | "error">("idle");
  const camera = useRef<HTMLInputElement>(null);
  const gallery = useRef<HTMLInputElement>(null);
  const run = async (file: File | undefined) => {
    if (!file) return;
    setState("working");
    const { fromPhoto } = await import("../fundas/photo");
    const res = await fromPhoto(file, kit, r);
    if (!res.ok) return setState(res.reason);
    set((x) => ({ ...x, ...res.patch, parts: { ...x.parts, ...res.patch.parts } }));
    setState("done");
  };
  const input = (ref: typeof camera, capture: boolean) => (
    <input
      ref={ref}
      type="file"
      accept="image/*"
      {...(capture ? { capture: "user" as const } : {})}
      className="hidden"
      onChange={(e) => {
        void run(e.target.files?.[0]);
        e.target.value = "";
      }}
    />
  );
  return (
    <Section title={t("funda.photo.title")}>
      <p className="mb-2 text-xs text-cal/60">{t("funda.photo.note")}</p>
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => camera.current?.click()} disabled={state === "working"} className="!py-1.5 text-xs">
          {t("funda.photo.take")}
        </Button>
        <Button onClick={() => gallery.current?.click()} disabled={state === "working"} className="!py-1.5 text-xs">
          {t("funda.photo.pick")}
        </Button>
      </div>
      {input(camera, true)}
      {input(gallery, false)}
      <p className="mt-2 text-[11px] text-cal/40">{state === "idle" ? `${t("funda.photo.tip")} ${t("funda.photo.size")}` : null}</p>
      {state === "working" && <p className="text-xs text-neon-suave">{t("funda.photo.working")}</p>}
      {state === "done" && <p className="text-xs text-neon-suave">{t("funda.photo.done")}</p>}
      {(state === "no_face" || state === "turned" || state === "error") && <p className="text-xs text-red-200">{t(`funda.photo.${state}` as Key)}</p>}
    </Section>
  );
}

function BaseTab({ kit, r, set }: { kit: Kit; r: Recipe; set: Setter }) {
  const skins = kit.skins.filter((s) => s.id.endsWith(`_${r.base}`));
  return (
    <>
      <Section title={t("funda.tab.base")}>
        <div className="inline-flex rounded-xl border border-cal/10 p-1">
          {(["f", "m"] as const).map((b) => (
            <button
              key={b}
              aria-pressed={r.base === b}
              onClick={() =>
                set((x) => ({
                  ...defaultRecipe(b),
                  body: x.body,
                  face: x.face,
                  hair: x.hair,
                  skin: x.skin.replace(/_[fm]$/, `_${b}`),
                  eyes: x.eyes,
                  skinTone: x.skinTone,
                  iris: x.iris,
                  looks: x.looks,
                  synth: x.synth,
                  parts: { ...defaultRecipe(b).parts, implant: x.parts.implant },
                }))
              }
              className={`rounded-lg px-4 py-1.5 text-sm ${r.base === b ? "bg-neon/20 text-cal" : "text-cal/60"}`}
            >
              {t(`funda.base.${b}` as Key)}
            </button>
          ))}
        </div>
      </Section>
      <Section title={t("funda.skin")}>
        <Swatches
          colors={skins.map((s) => ({ id: s.id, color: s.tone }))}
          value={r.skinTone ?? r.skin}
          onPick={(id) => set((x) => ({ ...x, skin: id, skinTone: undefined }))}
          custom={(c) => set((x) => ({ ...x, skinTone: c }))}
        />
      </Section>
      <Section title={t("funda.eyes")}>
        <Swatches
          colors={kit.eyes.map((e) => ({ id: e, color: EYE_SWATCH[e] ?? "#888888" }))}
          value={r.iris ?? r.eyes}
          onPick={(id) => set((x) => ({ ...x, eyes: id, iris: undefined }))}
          custom={(c) => set((x) => ({ ...x, iris: c }))}
        />
      </Section>
    </>
  );
}

function HairTab({ kit, r, set }: { kit: Kit; r: Recipe; set: Setter }) {
  const of = (cat: string) => kit.parts.filter((p) => p.cat === cat);
  const pick = (slot: Slot) => (id: string | null) => set((x) => ({ ...x, parts: { ...x.parts, [slot]: id ?? undefined } }));
  return (
    <>
      <Section title={t("funda.slot.hair")}>
        <PartGrid parts={of("hair")} value={r.parts.hair} onPick={pick("hair")} none />
      </Section>
      <Section title={t("funda.hairColor")}>
        <Swatches colors={HAIR_COLORS.map((c) => ({ id: c, color: c }))} value={r.hair} onPick={(c) => set((x) => ({ ...x, hair: c }))} custom={(c) => set((x) => ({ ...x, hair: c }))} />
      </Section>
      <Section title={t("funda.slot.brows")}>
        <PartGrid parts={of("brows")} value={r.parts.brows} onPick={pick("brows")} none />
      </Section>
      <Section title={t("funda.slot.beard")}>
        <PartGrid parts={of("beard")} value={r.parts.beard} onPick={pick("beard")} none />
      </Section>
    </>
  );
}

function ClothesTab({ kit, r, set }: { kit: Kit; r: Recipe; set: Setter }) {
  const pick = (slot: Slot) => (id: string | null) =>
    set((x) => {
      const parts = { ...x.parts, [slot]: id ?? undefined };
      // Conjunto o arriba/abajo: uno quita lo otro.
      if (slot === "outfit" && id) {
        delete parts.top;
        delete parts.bottom;
      }
      if ((slot === "top" || slot === "bottom") && id) delete parts.outfit;
      return { ...x, parts };
    });
  return (
    <>
      {CLOTH_SLOTS.map((slot) => {
        const parts = kit.parts.filter((p) => p.cat === slot);
        const chosen = r.parts[slot];
        const part = parts.find((p) => p.id === chosen);
        return (
          <Section key={slot} title={t(`funda.slot.${slot}` as Key)}>
            {slot === "outfit" && <p className="-mt-1 mb-2 text-xs text-cal/45">{t("funda.outfitNote")}</p>}
            <PartGrid parts={parts} value={chosen} onPick={pick(slot)} none={slot !== "top" && slot !== "bottom"} />
            {part?.tint === "cloth" && (
              <div className="mt-2">
                <Swatches
                  colors={[{ id: "", color: "transparent", label: t("funda.original") }, ...CLOTH_COLORS.map((c) => ({ id: c, color: c }))]}
                  value={r.colors[part.id] ?? ""}
                  onPick={(c) =>
                    set((x) => {
                      const colors = { ...x.colors };
                      if (c) colors[part.id] = c;
                      else delete colors[part.id];
                      return { ...x, colors };
                    })
                  }
                  custom={(c) => set((x) => ({ ...x, colors: { ...x.colors, [part.id]: c } }))}
                />
                {part.tex && <Customize part={part} r={r} set={set} />}
              </div>
            )}
          </Section>
        );
      })}
    </>
  );
}

/** Una funda al azar (dentro de lo razonable: ajustes suaves y ropa completa). */
export function randomRecipe(kit: Kit, base: "f" | "m"): Recipe {
  const rnd = <T,>(a: T[]): T => a[Math.floor(Math.random() * a.length)]!;
  const ids = (cat: string) => kit.parts.filter((p) => p.cat === cat).map((p) => p.id);
  const soft = (k: number) => Math.round((Math.random() * 2 - 1) * k * 100) / 100;
  const r = defaultRecipe(base);
  for (const id of kit.body) r.body[id] = soft(0.5);
  for (const id of kit.face) r.face[id] = soft(0.35);
  r.skin = rnd(kit.skins.filter((s) => s.id.endsWith(`_${base}`))).id;
  r.eyes = rnd(kit.eyes);
  r.hair = rnd(HAIR_COLORS.slice(0, 10));
  r.parts = { hair: rnd(ids("hair")), brows: rnd(ids("brows")), shoes: rnd(ids("shoes")) };
  if (base === "m" && Math.random() < 0.35) r.parts.beard = rnd(ids("beard"));
  if (Math.random() < 0.5) r.parts.outfit = rnd(ids("outfit"));
  else {
    r.parts.top = rnd(ids("top"));
    r.parts.bottom = rnd(ids("bottom"));
  }
  if (Math.random() < 0.15) r.parts.hat = rnd(ids("hat"));
  if (Math.random() < 0.25) r.parts.glasses = rnd(ids("glasses"));
  for (const s of ["outfit", "top", "bottom", "shoes", "hat"] as Slot[]) {
    const id = r.parts[s];
    if (id && Math.random() < 0.6) r.colors[id] = rnd(CLOTH_COLORS);
  }
  // A veces, un estampado arriba y una funda sintética o robótica.
  const up = r.parts.outfit ?? r.parts.top;
  if (up && Math.random() < 0.25) r.patterns = { [up]: { kind: rnd([...PATTERNS]), color: rnd(CLOTH_COLORS), scale: Math.random() } };
  if (Math.random() < 0.15) return cleanRecipe(preset(rnd(PRESETS.filter((p) => p !== "natural")), r, kit), kit);
  return cleanRecipe(r, kit);
}
