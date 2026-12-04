/**
 * Iconos de línea del HUD (24 px, trazo de 1,75): blanco frío de base y cian cuando están
 * activos, como los de cámara y pantalla completa. Sin emojis: se ven igual en todos los equipos.
 */
const svg = { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.75, strokeLinecap: "round", strokeLinejoin: "round" } as const;

/** Mano saludando. */
export function WaveIcon() {
  return (
    <svg aria-hidden className="h-5 w-5" {...svg}>
      <path d="M8 13V6.5a1.5 1.5 0 0 1 3 0V12" />
      <path d="M11 11V4.5a1.5 1.5 0 0 1 3 0V11" />
      <path d="M14 11V6a1.5 1.5 0 0 1 3 0v7.5a6 6 0 0 1-6 6h-.6a5.5 5.5 0 0 1-4.3-2.1L3.6 14.2a1.5 1.5 0 0 1 2.2-2L8 14" />
      <path d="M19.5 3.5c.9.7 1.5 1.7 1.6 2.9M3 5.5c.4-1 1.1-1.8 2-2.3" />
    </svg>
  );
}

/** Nota musical (bailar). */
export function DanceIcon() {
  return (
    <svg aria-hidden className="h-5 w-5" {...svg}>
      <path d="M9 18V5l11-2v13" />
      <circle cx="6.5" cy="18" r="2.5" />
      <circle cx="17.5" cy="16" r="2.5" />
    </svg>
  );
}

/** Silla (sentarse). */
export function SitIcon() {
  return (
    <svg aria-hidden className="h-5 w-5" {...svg}>
      <path d="M7 3v18" />
      <path d="M7 13h10v8" />
      <path d="M7 8h3" />
    </svg>
  );
}

/** Destellos (celebrar). */
export function CheerIcon() {
  return (
    <svg aria-hidden className="h-5 w-5" {...svg}>
      <path d="M12 3l1.6 4.4L18 9l-4.4 1.6L12 15l-1.6-4.4L6 9l4.4-1.6z" />
      <path d="M18.5 15l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8zM5 15.5l.6 1.4 1.4.6-1.4.6L5 19.5l-.6-1.4-1.4-.6 1.4-.6z" />
    </svg>
  );
}

/** Ojo (ver en primera persona). */
export function EyeIcon() {
  return (
    <svg aria-hidden className="h-5 w-5" {...svg}>
      <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

/** Persona (volver a tercera persona). */
export function PersonIcon() {
  return (
    <svg aria-hidden className="h-5 w-5" {...svg}>
      <circle cx="12" cy="5" r="2.5" />
      <path d="M12 8v7M8 10.5l4-1.5 4 1.5M12 15l-3 6M12 15l3 6" />
    </svg>
  );
}

/** Flecha hacia arriba (saltar). */
export function JumpIcon() {
  return (
    <svg aria-hidden className="h-5 w-5" {...svg}>
      <path d="M12 20V7M6.5 12.5 12 7l5.5 5.5M5 4h14" />
    </svg>
  );
}

/** Agacharse (el parkour: deslizarse, soltarse y rodar): la flecha de saltar hacia el suelo. */
export function CrouchIcon() {
  return (
    <svg aria-hidden className="h-5 w-5" {...svg}>
      <path d="M12 4v13M6.5 11.5 12 17l5.5-5.5M5 20h14" />
    </svg>
  );
}

/** Coche visto de lado (conducir). */
export function CarIcon() {
  return (
    <svg aria-hidden className="h-5 w-5" {...svg}>
      <path d="M3 15.5v-3l2.2-1 2.3-3.3A2 2 0 0 1 9.1 7.5h5.4a2 2 0 0 1 1.5.7l2.8 3 2.2.8v3.5h-2" />
      <path d="M7 15.5h8" />
      <circle cx="5.5" cy="16" r="1.8" />
      <circle cx="17" cy="16" r="1.8" />
      <path d="M8.5 11h9" />
    </svg>
  );
}

/** Arreglar el coche (una llave inglesa). */
export function WrenchIcon() {
  return (
    <svg aria-hidden className="h-5 w-5" {...svg}>
      <path d="M14.7 6.3a4 4 0 0 0 4.9 5.2l-8.4 8.4a2 2 0 0 1-2.8-2.8l8.4-8.4a4 4 0 0 0-2.1-2.4z" />
      <path d="M17.5 3.5 15 6l3 3 2.5-2.5" />
    </svg>
  );
}

/** Acelerar (dos flechas hacia arriba). */
export function GasIcon() {
  return (
    <svg aria-hidden className="h-5 w-5" {...svg}>
      <path d="M6.5 12.5 12 7l5.5 5.5M6.5 18 12 12.5l5.5 5.5" />
    </svg>
  );
}

/** Frenar y marcha atrás (dos flechas hacia abajo). */
export function BrakeIcon() {
  return (
    <svg aria-hidden className="h-5 w-5" {...svg}>
      <path d="M6.5 6 12 11.5 17.5 6M6.5 11.5 12 17l5.5-5.5" />
    </svg>
  );
}

/** Freno de mano (una P en un círculo). */
export function HandbrakeIcon() {
  return (
    <svg aria-hidden className="h-5 w-5" {...svg}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M10 16.5v-9h2.6a2.7 2.7 0 0 1 0 5.4H10" />
    </svg>
  );
}

/** Volante (girar). */
export function SteerIcon() {
  return (
    <svg aria-hidden className="h-5 w-5" {...svg}>
      <circle cx="12" cy="12" r="8.5" />
      <circle cx="12" cy="12" r="2" />
      <path d="M3.6 10.5 10 12M20.4 10.5 14 12M12 14v6.5" />
    </svg>
  );
}

/** Estilo común de los botones de icono del HUD. */
export const hudIconButton =
  "grid h-11 w-11 place-items-center rounded-xl border border-cal/10 bg-noche/70 text-[#f4f7ff] backdrop-blur transition hover:border-neon/50 hover:text-neon aria-pressed:border-neon/60 aria-pressed:text-neon active:scale-95";

/** Altavoz: con ondas (sonido ambiente activo) o tachado. */
export function SoundIcon({ on }: { on: boolean }) {
  return (
    <svg aria-hidden className="h-5 w-5" {...svg}>
      <path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" />
      {on ? (
        <>
          <path d="M15.5 9a4 4 0 0 1 0 6" />
          <path d="M18 6.5a7.5 7.5 0 0 1 0 11" />
        </>
      ) : (
        <path d="M16 9.5l5 5M21 9.5l-5 5" />
      )}
    </svg>
  );
}

/** Nota musical (la música del grupo cerrado). */
export function MusicIcon({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg aria-hidden className={className} {...svg}>
      <path d="M9 18V5.5l11-2.5v12.5" />
      <circle cx="6.5" cy="18" r="2.5" />
      <circle cx="17.5" cy="15.5" r="2.5" />
    </svg>
  );
}

/** Bandera (denunciar). */
export function FlagIcon() {
  return (
    <svg aria-hidden className="h-4 w-4" {...svg}>
      <path d="M5 21V4" />
      <path d="M5 4.5c2.5-1.5 5-1.5 7 0s4.5 1.5 7 0v9c-2.5 1.5-5 1.5-7 0s-4.5-1.5-7 0" />
    </svg>
  );
}

/** Reproducir (ver la funda en movimiento). */
export function PlayIcon() {
  return (
    <svg aria-hidden className="h-4 w-4" {...svg}>
      <path d="M7 4.5v15l12-7.5z" />
    </svg>
  );
}

/** Dado (al azar). */
export function DiceIcon() {
  return (
    <svg aria-hidden className="h-5 w-5" {...svg}>
      <rect x="4" y="4" width="16" height="16" rx="3.5" />
      <path d="M8.5 8.5h.01M15.5 8.5h.01M12 12h.01M8.5 15.5h.01M15.5 15.5h.01" strokeWidth={2.4} />
    </svg>
  );
}

/** Flecha que vuelve (dejar como estaba). */
export function ResetIcon() {
  return (
    <svg aria-hidden className="h-5 w-5" {...svg}>
      <path d="M4.5 12a7.5 7.5 0 1 0 2.4-5.5" />
      <path d="M4 4.5v4h4" />
    </svg>
  );
}

/** Parar. */
export function StopIcon() {
  return (
    <svg aria-hidden className="h-4 w-4" {...svg}>
      <rect x="6" y="6" width="12" height="12" rx="1.5" />
    </svg>
  );
}

/** Mira (disparar: armas de Distrito Cero). */
export function AimIcon({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg aria-hidden className={className} {...svg}>
      <circle cx="12" cy="12" r="7" />
      <circle cx="12" cy="12" r="1.5" />
      <path d="M12 2v4M12 18v4M2 12h4M18 12h4" />
    </svg>
  );
}

/** Dos flechas en círculo (cambiar de arma). */
export function SwapIcon({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg aria-hidden className={className} {...svg}>
      <path d="M4 9a8 8 0 0 1 14.3-3.4M20 5v4h-4" />
      <path d="M20 15a8 8 0 0 1-14.3 3.4M4 19v-4h4" />
    </svg>
  );
}

/** Cofre (el botín de los niveles para tryhards de Vertical). */
export function ChestIcon({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg aria-hidden className={className} {...svg}>
      <path d="M3 10h18v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z" />
      <path d="M3 10V8a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4v2" />
      <path d="M10.5 10v3h3v-3" />
    </svg>
  );
}

/** Candado (un arma que aún no tienes). */
export function LockIcon({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg aria-hidden className={className} {...svg}>
      <rect x="5" y="11" width="14" height="9" rx="1.5" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </svg>
  );
}

/** Brújula: «Qué hacer aquí» (hud/GuideCard.tsx). */
export function GuideIcon({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg aria-hidden className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="9" />
      <path d="M15.6 8.4l-2.1 5.1-5.1 2.1 2.1-5.1z" />
    </svg>
  );
}

/** Compartir: tres puntos unidos. */
export function ShareIcon({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg aria-hidden className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <circle cx="6" cy="12" r="2.4" />
      <circle cx="18" cy="6" r="2.4" />
      <circle cx="18" cy="18" r="2.4" />
      <path d="M8.1 10.9l7.8-3.8M8.1 13.1l7.8 3.8" />
    </svg>
  );
}

/** Vídeo corto en vertical: un móvil con el triángulo de reproducir (la comunidad: TikTok). */
export function ShortVideoIcon({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg aria-hidden className={className} {...svg}>
      <rect x="6" y="2.5" width="12" height="19" rx="2.5" />
      <path d="M10.5 9.5v5l4-2.5z" />
    </svg>
  );
}

/** Cámara de fotos (la comunidad: Instagram). */
export function CameraIcon({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg aria-hidden className={className} {...svg}>
      <path d="M3 8.5A1.5 1.5 0 0 1 4.5 7h2.7l1.6-2.5h6.4L16.8 7h2.7A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z" />
      <circle cx="12" cy="13" r="3.5" />
    </svg>
  );
}

/** Pantalla con su pie y el triángulo de reproducir (la comunidad: YouTube). */
export function ScreenPlayIcon({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg aria-hidden className={className} {...svg}>
      <rect x="2.5" y="4" width="19" height="12.5" rx="1.5" />
      <path d="M8.5 20.5h7M12 16.5v4" />
      <path d="M10.5 7.75v5l4-2.5z" />
    </svg>
  );
}

/** Dos bocadillos de conversación (la comunidad: Discord). */
export function ChatIcon({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg aria-hidden className={className} {...svg}>
      <path d="M14.5 10.5V5A1.5 1.5 0 0 0 13 3.5H4.5A1.5 1.5 0 0 0 3 5v5.5A1.5 1.5 0 0 0 4.5 12H5v3l3.5-3H13a1.5 1.5 0 0 0 1.5-1.5z" />
      <path d="M17.5 8H19a1.5 1.5 0 0 1 1.5 1.5V15a1.5 1.5 0 0 1-1.5 1.5h-.5v3l-3.5-3H11a1.5 1.5 0 0 1-1.5-1.5v-.5" />
    </svg>
  );
}

/* Las pestañas del panel: el mismo trazo que el HUD (antes eran glifos de texto, cada uno de un grosor). */

/** Nexo: el centro y sus puertas alrededor. */
export function NexoIcon({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg aria-hidden className={className} {...svg}>
      <circle cx="12" cy="12" r="2.75" />
      <circle cx="12" cy="3.75" r="1.5" />
      <circle cx="20.25" cy="12" r="1.5" />
      <circle cx="12" cy="20.25" r="1.5" />
      <circle cx="3.75" cy="12" r="1.5" />
      <path d="M12 5.25v4M18.75 12h-4M12 18.75v-4M5.25 12h4" />
    </svg>
  );
}

/** Crear: un más en un recuadro. */
export function CreateIcon({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg aria-hidden className={className} {...svg}>
      <rect x="3.5" y="3.5" width="17" height="17" rx="4" />
      <path d="M12 8v8M8 12h8" />
    </svg>
  );
}

/** Proyectos: un mosaico de cuatro. */
export function ProjectsIcon({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg aria-hidden className={className} {...svg}>
      <rect x="3.5" y="3.5" width="7" height="7" rx="1.5" />
      <rect x="13.5" y="3.5" width="7" height="7" rx="1.5" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="1.5" />
      <rect x="13.5" y="13.5" width="7" height="7" rx="1.5" />
    </svg>
  );
}

/** Agentes: una cabeza de robot. */
export function AgentIcon({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg aria-hidden className={className} {...svg}>
      <rect x="4.5" y="7.5" width="15" height="12" rx="3" />
      <path d="M12 4.5v3M2.5 12.5v3M21.5 12.5v3" />
      <circle cx="12" cy="3.5" r="1" />
      <circle cx="9.25" cy="13.25" r="1.25" />
      <circle cx="14.75" cy="13.25" r="1.25" />
    </svg>
  );
}

/** Cuenta: una persona de busto. */
export function AccountIcon({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg aria-hidden className={className} {...svg}>
      <circle cx="12" cy="8.5" r="3.75" />
      <path d="M4.5 20.5a7.5 7.5 0 0 1 15 0" />
    </svg>
  );
}

/** Ajustes: dos deslizadores. */
export function SettingsIcon({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg aria-hidden className={className} {...svg}>
      <path d="M3.5 7h9.5M17 7h3.5M3.5 17h3.5M11 17h9.5" />
      <circle cx="15" cy="7" r="2" />
      <circle cx="9" cy="17" r="2" />
    </svg>
  );
}
