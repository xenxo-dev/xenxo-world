import { useEffect, useState, useSyncExternalStore } from "react";
import { useControls } from "../controls";
import { fullscreenSupported, toggleFullscreen, useFullscreen } from "../fullscreen";
import { t } from "../i18n";
import { input, onPhoto, setTouchCrouch, subscribeView, view } from "../world/input";
import { setAmbientSound, useAmbientSound } from "../world/ambient-audio";
import { useWorldVersion, world } from "../net/world-store";
import { ClipButton } from "./CineBar";
import { MusicButton } from "../music/MusicPlayer";
import { CrouchIcon, EyeIcon, hudIconButton, JumpIcon, PersonIcon, SoundIcon } from "./icons";

const hudBox = "rounded-xl border border-cal/10 bg-noche/70 backdrop-blur";
const small = "grid h-9 w-9 place-items-center rounded-lg text-[#f4f7ff] transition hover:bg-cal/10 hover:text-neon active:scale-95";

/**
 * Arriba a la derecha: VR (si hay gafas), sonido, foto (P), clip de vídeo, la música (solo para su
 * grupo) y pantalla completa (F).
 * El destello y el aviso de la foto también salen de aquí.
 */
export function TopTools({ onVR }: { onVR: (() => void) | null }) {
  const full = useFullscreen();
  const canFull = fullscreenSupported();
  const sound = useAmbientSound();
  const [notice, setNotice] = useState<{ ok: boolean; n: number } | null>(null);
  const [flash, setFlash] = useState(0);

  useEffect(
    () =>
      onPhoto((ok) => {
        if (ok) setFlash((n) => n + 1);
        setNotice((prev) => ({ ok, n: (prev?.n ?? 0) + 1 }));
      }),
    [],
  );
  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => setNotice(null), 2600);
    return () => clearTimeout(id);
  }, [notice]);

  return (
    <>
      {flash > 0 && <div key={flash} className="photo-flash pointer-events-none fixed inset-0 bg-white" aria-hidden />}
      {notice && (
        <p role="status" className="absolute left-1/2 top-16 -translate-x-1/2 rounded-xl border border-cal/10 bg-noche/80 px-3 py-1.5 text-sm text-cal/85 backdrop-blur">
          {t(notice.ok ? "tools.photoSaved" : "tools.photoFailed")}
        </p>
      )}
      <div
        role="toolbar"
        aria-label={t("tools.bar")}
        className={`pointer-events-auto absolute right-4 top-[max(1rem,env(safe-area-inset-top))] flex items-center gap-0.5 p-1 ${hudBox}`}
      >
        {onVR && (
          <button onClick={onVR} className="rounded-lg px-2.5 py-1.5 text-sm text-azulejo-claro hover:bg-cal/10">
            VR
          </button>
        )}
        <button
          title={t(sound ? "tools.soundOff" : "tools.soundOn")}
          aria-label={t(sound ? "tools.soundOff" : "tools.soundOn")}
          aria-pressed={sound}
          onClick={() => setAmbientSound(!sound)}
          className={small}
        >
          <SoundIcon on={sound} />
        </button>
        <button title={`${t("tools.photo")} (P)`} aria-label={t("tools.photo")} onClick={() => (input.photo = true)} className={small}>
          <CameraIcon />
        </button>
        <ClipButton className={small} />
        <MusicButton className={small} />
        {canFull && (
          <button
            title={`${t(full ? "tools.exitFullscreen" : "tools.fullscreen")} (F)`}
            aria-label={t(full ? "tools.exitFullscreen" : "tools.fullscreen")}
            aria-pressed={full}
            onClick={() => void toggleFullscreen()}
            className={small}
          >
            <FullIcon exit={full} />
          </button>
        )}
      </div>
    </>
  );
}

/**
 * Abajo, junto a los gestos: primera o tercera persona (V) y, en táctil sin botón grande, saltar (y
 * agacharse donde hay parkour, mientras se mantiene).
 */
export function ViewTools({ touch }: { touch: boolean }) {
  const firstPerson = useSyncExternalStore(subscribeView, () => view.firstPerson);
  const c = useControls();
  useWorldVersion();
  const jump = touch && !c.jumpButton;
  const crouch = jump && world.parkour;
  const [down, setDown] = useState(false);
  useEffect(() => {
    if (!crouch) setTouchCrouch(false);
  }, [crouch]);
  if (!c.showCamera && !jump) return null;
  const release = () => {
    setTouchCrouch(false);
    setDown(false);
  };
  return (
    <div className="flex gap-1.5" style={touch ? { opacity: c.opacity } : undefined}>
      {jump && (
        <button title={t("tools.jump")} aria-label={t("tools.jump")} onPointerDown={() => (input.jump = true)} className={`${hudIconButton} touch-none`}>
          <JumpIcon />
        </button>
      )}
      {crouch && (
        <button
          title={t("tools.crouch")}
          aria-label={t("tools.crouch")}
          aria-pressed={down}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            setTouchCrouch(true);
            setDown(true);
          }}
          onPointerUp={release}
          onPointerCancel={release}
          onContextMenu={(e) => e.preventDefault()}
          className={`${hudIconButton} touch-none`}
        >
          <CrouchIcon />
        </button>
      )}
      {c.showCamera && (
        <button
          title={`${t(firstPerson ? "tools.thirdPerson" : "tools.firstPerson")} (V)`}
          aria-label={t(firstPerson ? "tools.thirdPerson" : "tools.firstPerson")}
          aria-pressed={firstPerson}
          onClick={() => (input.toggleView = true)}
          className={hudIconButton}
        >
          {firstPerson ? <PersonIcon /> : <EyeIcon />}
        </button>
      )}
    </div>
  );
}

const svg = { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" } as const;

/** Esquinas hacia fuera (entrar) o hacia dentro (salir): no depende de que haya un emoji. */
function FullIcon({ exit }: { exit: boolean }) {
  const d = exit ? "M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" : "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5";
  return (
    <svg aria-hidden className="h-5 w-5" {...svg}>
      <path d={d} />
    </svg>
  );
}

function CameraIcon() {
  return (
    <svg aria-hidden className="h-5 w-5" {...svg}>
      <path d="M4 8h3l1.6-2.2h6.8L17 8h3v11H4z" />
      <circle cx="12" cy="13.2" r="3.3" />
    </svg>
  );
}
